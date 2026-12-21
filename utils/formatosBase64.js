// ============ BASE64 DE FORMATOS: EXTRAER A ARCHIVOS (M-2, 18/12/2026) ============
// El data_json de formatos_registros trae firmas e imágenes como data URLs
// base64 (sigs.*, metodoImgs[].data): hasta ~340 KB de texto por formulario
// dentro de la base. Aquí esos payloads grandes se guardan como archivos en
// "<CARPETA_FORMATOS_ENTREGAS>/base64/" con nombre por hash del contenido
// (deduplica firmas repetidas) y en el JSON queda una marca corta:
//   "__archivo_b64__:<hash>.<ext>"
// Al leer, expandirObjeto() vuelve a poner la data URL original, así la
// tablet no cambia: recibe y manda exactamente el mismo formato de siempre.
// Las filas que no se han extraído (base64 inline) se leen igual que antes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CARPETA_FORMATOS = process.env.CARPETA_FORMATOS_ENTREGAS
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\4.Entregas de producto';
const MARCA = '__archivo_b64__:';
const UMBRAL = 2000; // solo se extraen data URLs de más de este tamaño (en caracteres base64)

const EXT_POR_MIME = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
};
const MIME_POR_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

function carpetaBase64() {
  return path.join(CARPETA_FORMATOS, 'base64');
}

// Recorre el objeto en profundidad; fn devuelve el valor reemplazado de cada texto.
async function recorrerValor(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = await recorrerValor(v[i], fn);
    return v;
  }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) v[k] = await recorrerValor(v[k], fn);
    return v;
  }
  return v;
}

// data_json (texto) -> texto con marcas, archivos escritos. Si no es JSON
// válido, se devuelve tal cual (no se pierde nada).
async function extraerDeDataJson(texto) {
  if (!texto || typeof texto !== 'string') return { texto, extraidos: 0, bytes: 0 };
  let obj;
  try { obj = JSON.parse(texto); } catch (e) { return { texto, extraidos: 0, bytes: 0 }; }
  let extraidos = 0, bytes = 0;
  await recorrerValor(obj, async (v) => {
    const m = v.match(/^data:([^;,]+);base64,([\s\S]+)$/);
    if (!m || m[2].trim().length < UMBRAL) return v;
    const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
    if (!buf.length) return v;
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);
    const nombre = `${hash}.${EXT_POR_MIME[m[1].trim().toLowerCase()] || 'bin'}`;
    await fs.promises.mkdir(carpetaBase64(), { recursive: true });
    try {
      await fs.promises.writeFile(path.join(carpetaBase64(), nombre), buf, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e; // mismo contenido ya guardado: se reutiliza
    }
    extraidos++;
    bytes += buf.length;
    return MARCA + nombre;
  });
  return { texto: JSON.stringify(obj), extraidos, bytes };
}

// Objeto ya parseado -> mismo objeto con las data URLs repuestas desde archivo.
async function expandirObjeto(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  return recorrerValor(obj, async (v) => {
    if (!v.startsWith(MARCA)) return v;
    const nombre = path.basename(v.slice(MARCA.length));
    const mime = MIME_POR_EXT[path.extname(nombre).toLowerCase()] || 'application/octet-stream';
    try {
      const buf = await fs.promises.readFile(path.join(carpetaBase64(), nombre));
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch (e) {
      console.error(`⚠️ No se pudo leer el archivo base64 ${nombre} del formulario:`, e.message);
      return v; // se deja la marca: visible en el log y sin inventar datos
    }
  });
}

async function expandirDeDataJson(texto) {
  if (!texto || typeof texto !== 'string') return texto;
  try { return JSON.stringify(await expandirObjeto(JSON.parse(texto))); }
  catch (e) { return texto; }
}

module.exports = {
  CARPETA_FORMATOS,
  MARCA,
  UMBRAL,
  carpetaBase64,
  extraerDeDataJson,
  expandirObjeto,
  expandirDeDataJson,
};
