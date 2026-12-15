// ============ ÍNDICE DE FOTOS EN LAS CARPETAS (14/12/2026) ============
// Pedido por Julio: las fotos del circuito y de Forma de cablear se ponen A
// MANO en su carpeta, y desde la app solo se "señala" cuál usar. Para eso la
// pantalla necesita buscar por nombre entre las fotos que hay en las
// carpetas, con miniatura, desde el PC, la tablet o el celular.
//
//   - circuito: las carpetas de CARPETAS_FOTOS (.env), con subcarpetas.
//   - cableado: CARPETA_FOTOS_CABLEADO (.env), con subcarpetas.
//   - organizacion: CARPETA_FOTOS_ORGANIZACION_CANASTAS (.env), con subcarpetas.
//
// Recorrer las carpetas (sobre todo E:\ entera y P: por la red) es lento,
// así que la lista se guarda en memoria y se vuelve a armar sola si tiene
// más de TTL_MS (mientras tanto se responde con la que hay) o cuando se pide
// "Actualizar lista". El recorrido es asíncrono: no detiene el servidor.
// Cada foto tiene un id (hash de su ruta): la pantalla manda ese id y el
// servidor saca la ruta de aquí, así nunca se acepta una ruta escrita a mano.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { CARPETAS_FOTOS, CARPETA_FOTOS_CABLEADO, CARPETA_FOTOS_ORGANIZACION_CANASTAS } = require('../settings/paths');

const EXTENSIONES = /\.(jpe?g|png|gif|bmp|webp|tiff?)$/i;
const PROFUNDIDAD_MAXIMA = 6;
const TTL_MS = 5 * 60 * 1000;
const MAX_RESULTADOS = 120;
// Carpetas del sistema que no tienen fotos (sobre todo en E:\).
const CARPETAS_SALTAR = /^(\$recycle\.bin|system volume information|recycler|found\.\d+|windows|program files.*|node_modules)$/i;

const CARPETAS_POR_TIPO = {
  circuito: () => CARPETAS_FOTOS,
  cableado: () => [CARPETA_FOTOS_CABLEADO],
  organizacion: () => [CARPETA_FOTOS_ORGANIZACION_CANASTAS],
};
const TIPOS = Object.keys(CARPETAS_POR_TIPO);

// tipo -> { lista, porId, actualizado, armando }
const indices = {};

const idDeRuta = (ruta) => crypto.createHash('sha1').update(path.resolve(ruta).toLowerCase()).digest('hex').slice(0, 16);
const normalizar = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function entradaDe(ruta, raiz, st) {
  const nombre = path.basename(ruta);
  return {
    id: idDeRuta(ruta), nombre, ruta, carpeta: path.dirname(ruta), raiz,
    tamano: st ? st.size : null, fecha: st ? st.mtimeMs : null,
    clave: normalizar(nombre), base: normalizar(path.basename(nombre, path.extname(nombre))),
  };
}

async function recorrer(dir, raiz, profundidad, salida, visitadas) {
  if (profundidad > PROFUNDIDAD_MAXIMA) return;
  let real;
  try { real = (await fs.promises.realpath(dir)).toLowerCase(); } catch (e) { return; }
  if (visitadas.has(real)) return;
  visitadas.add(real);
  let entradas;
  try { entradas = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of entradas) {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!CARPETAS_SALTAR.test(e.name)) await recorrer(ruta, raiz, profundidad + 1, salida, visitadas);
      continue;
    }
    if (!e.isFile() || !EXTENSIONES.test(e.name)) continue;
    let st = null;
    try { st = await fs.promises.stat(ruta); } catch (err) { continue; }
    salida.push(entradaDe(ruta, raiz, st));
  }
}

function validarTipo(tipo) {
  if (!TIPOS.includes(tipo)) {
    const e = new Error('Tipo de foto inválido');
    e.status = 400;
    throw e;
  }
}

function armar(tipo) {
  const idx = indices[tipo] || (indices[tipo] = { lista: [], porId: new Map(), actualizado: 0, armando: null });
  if (idx.armando) return idx.armando;
  const inicio = Date.now();
  idx.armando = (async () => {
    const lista = [];
    const visitadas = new Set();
    for (const carpeta of CARPETAS_POR_TIPO[tipo]()) {
      if (carpeta) await recorrer(carpeta, carpeta, 0, lista, visitadas);
    }
    idx.lista = lista;
    idx.porId = new Map(lista.map(f => [f.id, f]));
    idx.actualizado = Date.now();
    console.log(`🖼️ Lista de fotos (${tipo}): ${lista.length} foto(s) en ${((Date.now() - inicio) / 1000).toFixed(1)} s.`);
    return idx;
  })().finally(() => { idx.armando = null; });
  return idx.armando;
}

// Devuelve el índice: si no existe o se pide forzar, espera a armarlo; si
// solo está viejo, responde con el actual y lo rearma por detrás.
async function obtener(tipo, { forzar = false } = {}) {
  validarTipo(tipo);
  const idx = indices[tipo];
  if (!idx || !idx.actualizado || forzar) return armar(tipo);
  if (Date.now() - idx.actualizado > TTL_MS) armar(tipo).catch(() => {});
  return idx;
}

// Busca por nombre (todas las palabras escritas deben aparecer en el nombre
// del archivo). Primero los nombres iguales a lo buscado, luego los que
// empiezan igual y luego el resto; dentro de cada grupo, los más recientes.
async function buscar(tipo, texto, { forzar = false } = {}) {
  const idx = await obtener(tipo, { forzar });
  const q = normalizar(texto).trim();
  const palabras = q.split(/\s+/).filter(Boolean);
  let lista = palabras.length ? idx.lista.filter(f => palabras.every(p => f.clave.includes(p))) : idx.lista.slice();
  const grupo = (f) => (!q ? 2 : f.base === q ? 0 : f.clave.startsWith(q) ? 1 : 2);
  lista.sort((a, b) => grupo(a) - grupo(b) || (b.fecha || 0) - (a.fecha || 0));
  const total = lista.length;
  lista = lista.slice(0, MAX_RESULTADOS);
  return {
    total,
    fotos: lista.map(f => ({ id: f.id, nombre: f.nombre, carpeta: f.carpeta, fecha: f.fecha, tamano: f.tamano })),
    actualizado: idx.actualizado,
    armando: !!(indices[tipo] && indices[tipo].armando),
  };
}

// Foto por id (la que la persona señaló). Si no está en la lista (se puso
// en la carpeta hace poco), se rearma una vez. Se confirma que exista.
async function porId(tipo, id) {
  validarTipo(tipo);
  if (!/^[0-9a-f]{16}$/.test(String(id || ''))) return null;
  let idx = await obtener(tipo);
  let f = idx.porId.get(id);
  if (!f) {
    idx = await obtener(tipo, { forzar: true });
    f = idx.porId.get(id);
  }
  if (!f) return null;
  try { await fs.promises.access(f.ruta); } catch (e) { return null; }
  return f;
}

// Una foto que la app misma acaba de guardar (opción "subirla") entra de una
// vez a la lista, sin esperar a que se rearme.
function agregar(tipo, ruta) {
  const idx = indices[tipo];
  if (!idx || !idx.actualizado) return;
  let st = null;
  try { st = fs.statSync(ruta); } catch (e) { return; }
  const raiz = CARPETAS_POR_TIPO[tipo]().find(c => c && path.resolve(ruta).toLowerCase().startsWith(path.resolve(c).toLowerCase())) || path.dirname(ruta);
  const f = entradaDe(ruta, raiz, st);
  const previa = idx.porId.get(f.id);
  if (previa) idx.lista.splice(idx.lista.indexOf(previa), 1);
  idx.lista.push(f);
  idx.porId.set(f.id, f);
}

// Miniaturas en memoria (las últimas MAX_MINIATURAS), para no volver a leer
// la foto por la red cada vez que se abre el buscador.
const MAX_MINIATURAS = 400;
const miniaturas = new Map();
async function miniatura(tipo, id, grande = false) {
  const f = await porId(tipo, id);
  if (!f) return null;
  const clave = `${tipo}:${id}:${grande ? 'g' : 'p'}:${f.fecha || ''}`;
  if (miniaturas.has(clave)) {
    const buf = miniaturas.get(clave);
    miniaturas.delete(clave);
    miniaturas.set(clave, buf);
    return buf;
  }
  const lado = grande ? 1000 : 260;
  const buf = await sharp(f.ruta, { failOn: 'none' })
    .rotate()
    .resize({ width: lado, height: lado, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: grande ? 80 : 65 })
    .toBuffer();
  miniaturas.set(clave, buf);
  if (miniaturas.size > MAX_MINIATURAS) miniaturas.delete(miniaturas.keys().next().value);
  return buf;
}

// Se arma la lista de las dos carpetas un rato después de arrancar, para
// que la primera búsqueda no tenga que esperar el recorrido completo.
function precalentar(esperaMs = 90 * 1000) {
  const t = setTimeout(() => {
    (async () => {
      for (const tipo of TIPOS) {
        try { await armar(tipo); } catch (e) { console.error(`⚠️ Lista de fotos (${tipo}):`, e.message); }
      }
    })();
  }, esperaMs);
  if (t.unref) t.unref();
}

module.exports = { TIPOS, buscar, porId, agregar, miniatura, precalentar, idDeRuta };
