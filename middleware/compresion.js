'use strict';

// ======================== COMPRESIÓN HTTP (gzip / brotli) ========================
// Rendimiento (Fase 1, auditoría 10/12/2026): la app enviaba todo sin
// comprimir (HTML, JS, CSS y las respuestas JSON). En la red de planta eso
// son varios MB por carga de página y ~2,4 MB cada minuto en el Tablero de
// Garantías. Este middleware comprime al vuelo las respuestas de texto
// usando zlib, que ya viene incluido con Node: no agrega dependencias.
//
// Cómo funciona: cuando el tipo de respuesta es comprimible (HTML, texto,
// JSON, JS, CSS, SVG), junta el cuerpo en memoria y al terminar lo comprime
// y lo envía. Si la respuesta es binaria (imágenes, PDFs, Excel) o supera
// MAX_BUFFER, deja de interceptar y pasa los datos tal cual, sin copiarlos.
//
// No comprime: peticiones HEAD o con Range, respuestas que ya vienen
// codificadas, 204/304/205, ni respuestas con Cache-Control: no-transform.
// Si la compresión falla, la respuesta se envía sin comprimir: nunca se
// rompe una petición por este middleware.

const zlib = require('zlib');

const MAX_BUFFER = 8 * 1024 * 1024; // 8 MB: por encima de eso se envía sin comprimir
const MINIMO = 1024;                // menos de 1 KB no vale la pena comprimir

// Tipos que sí se comprimen (el resto se deja pasar sin tocar).
const COMPRIMIBLE = /^(?:text\/|application\/(?:json|javascript|ecmascript|xml|xhtml\+xml|rss\+xml|atom\+xml|manifest\+json|ld\+json)|image\/svg\+xml)/i;

// Devuelve las codificaciones que el navegador acepta, respetando q=0.
function codificacionesPedidas(encabezado) {
  const lista = [];
  for (const parte of String(encabezado || '').split(',')) {
    const trozos = parte.split(';');
    const nombre = trozos[0].trim().toLowerCase();
    if (!nombre || nombre === 'identity' || nombre === '*') continue;
    let q = 1;
    for (let i = 1; i < trozos.length; i++) {
      const m = trozos[i].trim().match(/^q=([0-9.]+)$/i);
      if (m) q = parseFloat(m[1]);
    }
    if (q > 0) lista.push(nombre);
  }
  return lista;
}

function comprimir(buffer, codificacion) {
  return new Promise((resolve, reject) => {
    const listo = (err, datos) => (err ? reject(err) : resolve(datos));
    if (codificacion === 'br') {
      zlib.brotliCompress(buffer, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
        },
      }, listo);
    } else if (codificacion === 'deflate') {
      zlib.deflate(buffer, listo);
    } else {
      zlib.gzip(buffer, listo);
    }
  });
}

module.exports = function comprimirRespuestas() {
  return function (req, res, next) {
    if (req.method === 'HEAD' || req.headers.range) return next();

    const pedidas = codificacionesPedidas(req.headers['accept-encoding']);
    const codificacion = pedidas.includes('br') ? 'br'
      : pedidas.includes('gzip') ? 'gzip'
      : pedidas.includes('deflate') ? 'deflate'
      : null;
    if (!codificacion) return next();

    const escribirOriginal = res.write;
    const terminarOriginal = res.end;
    let partes = [];
    let total = 0;
    let modo = 'indefinido'; // 'indefinido' | 'buffer' | 'directo'
    let terminado = false;

    // Deja de juntar bytes y pasa lo acumulado tal cual, sin comprimir.
    function pasarDirecto() {
      modo = 'directo';
      if (partes.length) {
        for (const trozo of partes) escribirOriginal.call(res, trozo);
        partes = [];
      }
    }

    function decidir() {
      if (modo !== 'indefinido') return;
      const tipo = String(res.getHeader('Content-Type') || '');
      const yaCodificado = !!res.getHeader('Content-Encoding');
      const sinTransformar = /no-transform/i.test(String(res.getHeader('Cache-Control') || ''));
      const estado = res.statusCode;
      const vale = COMPRIMIBLE.test(tipo) && !yaCodificado && !sinTransformar
        && estado !== 204 && estado !== 304 && estado !== 205;
      if (!vale) { pasarDirecto(); return; }
      modo = 'buffer';
      res.setHeader('Vary', 'Accept-Encoding');
    }

    res.write = function (chunk, encoding, callback) {
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
      if (terminado || chunk == null) return true;
      decidir();
      if (modo === 'directo') return escribirOriginal.call(res, chunk, encoding, callback);
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8');
      if (total + buffer.length > MAX_BUFFER) {
        pasarDirecto();
        return escribirOriginal.call(res, buffer, undefined, callback);
      }
      partes.push(buffer);
      total += buffer.length;
      if (typeof callback === 'function') process.nextTick(callback);
      return true;
    };

    res.end = function (chunk, encoding, callback) {
      if (typeof chunk === 'function') { callback = chunk; chunk = undefined; encoding = undefined; }
      else if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
      if (terminado) return res;
      terminado = true;
      decidir();

      if (chunk != null) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8');
        if (modo === 'directo') return terminarOriginal.call(res, buffer, undefined, callback);
        if (total + buffer.length > MAX_BUFFER) {
          pasarDirecto();
          return terminarOriginal.call(res, buffer, undefined, callback);
        }
        partes.push(buffer);
        total += buffer.length;
      }
      if (modo === 'directo') return terminarOriginal.call(res, undefined, undefined, callback);

      const cuerpo = partes.length === 1 ? partes[0] : Buffer.concat(partes, total);
      partes = [];
      const sinCuerpo = total < MINIMO || res.statusCode === 204 || res.statusCode === 304 || res.statusCode === 205;
      if (sinCuerpo) return terminarOriginal.call(res, total ? cuerpo : undefined, undefined, callback);

      comprimir(cuerpo, codificacion).then((comprimido) => {
        // Si alguien ya mandó los encabezados (por ejemplo con writeHead o
        // flushHeaders), no se puede agregar Content-Encoding: se envía tal cual.
        if (res.headersSent) return terminarOriginal.call(res, cuerpo, undefined, callback);
        // La longitud original ya no aplica: se reemplaza por la comprimida.
        res.setHeader('Content-Encoding', codificacion);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(comprimido.length));
        terminarOriginal.call(res, comprimido, undefined, callback);
      }).catch(() => {
        // Nunca se rompe la respuesta: si falla, va sin comprimir.
        try {
          res.removeHeader('Content-Encoding');
          res.setHeader('Content-Length', String(cuerpo.length));
        } catch (e) { /* los encabezados ya se enviaron */ }
        terminarOriginal.call(res, cuerpo, undefined, callback);
      });
      return res;
    };

    // Si el cliente corta la conexión, se libera lo que se alcanzó a juntar.
    res.on('close', () => { partes = []; });

    next();
  };
};
