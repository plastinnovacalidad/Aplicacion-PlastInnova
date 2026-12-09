// ======================== INVENTARIO DE ALMACENES ========================
// 03/12/2026, pedido por Julio: consultar el inventario del Almacén 3 y del
// Almacén 15 como en "Consulta\Inventarios\inventario alm 3 y 15.xlsx", pero
// sin Power Query ni Excel: se leen directamente los dos libros que usaban
// esas consultas y se hace lo mismo que ellas.
//
//   Almacén 3  -> P:\9. Almacen3\Control2.xlsm, tabla "Inventario"
//                 (Codigo_Referencia, Referencia = familia, Categoria,
//                  (Und)_InventarioAlmacen3, (Caj)_InventarioAlmacen3)
//   Almacén 15 -> P:\21. Almacen15\Estandar_Inventario_Almacen 15.xlsx,
//                 tabla "TInventario" (Referencia_Inventario,
//                  Unidades_Inventario, CANASTA)
//
// Igual que la tabla dinámica del Excel: una fila por código con las
// unidades de cada almacén; la familia ("Ref-Familia") y la categoría salen
// de Control2. Además (pedido por Julio):
//   - canastas de cada almacén;
//   - los códigos de Almacén 15 que no existen en Control2 también se
//     muestran: la familia se deduce del número del código cuando se puede
//     (Iny/Ap0111 -> 0111) y si no quedan en "Sin familia";
//   - filtros por componente (Categoria de Control2) y por color (el código
//     de dos letras del código, ej. CIR/1035/AM/MUL -> AM).
// Los códigos se juntan sin importar mayúsculas ni espacios (Almacén 15
// escribe "Iny/Rep/0111/Am" y Control2 "INY/REP/0111/AM").
//
// Cómo lee cada libro: lo lee una sola vez a memoria (como una copia), nunca
// lo escribe ni lo bloquea, así que funciona aunque esté abierto en Excel
// (se ve lo último GUARDADO). Solo se vuelve a leer si cambió la fecha o el
// tamaño del archivo. Si un libro no se puede leer se conservan sus datos
// anteriores y se avisa; el otro almacén sigue funcionando.
// No escribe en ningún archivo ni en la base de datos.
const fs = require('fs');
const path = require('path');

let JSZip;
try { JSZip = require('jszip'); } catch (e) { JSZip = null; } // viene con exceljs

const FUENTES = [
  {
    id: 'alm3', nombre: 'Almacén 3',
    ruta: process.env.INVENTARIO_ALM3_XLSX || 'P:\\9. Almacen3\\Control2.xlsm',
    tabla: 'Inventario',
    mapa: { codigo: 'Codigo_Referencia', familia: 'Referencia', categoria: 'Categoria', unidades: '(Und)_InventarioAlmacen3', canastas: '(Caj)_InventarioAlmacen3' },
  },
  {
    id: 'alm15', nombre: 'Almacén 15',
    ruta: process.env.INVENTARIO_ALM15_XLSX || 'P:\\21. Almacen15\\Estandar_Inventario_Almacen 15.xlsx',
    tabla: 'TInventario',
    mapa: { codigo: 'Referencia_Inventario', unidades: 'Unidades_Inventario', canastas: 'CANASTA' },
  },
];
const SIN_FAMILIA = 'Sin familia';
const SIN_CATEGORIA = 'Sin categoría';
const MAX_SUGERENCIAS = 12;
const MAX_FILAS = 1500;

const porFuente = new Map();  // id -> { mtimeMs, size, registros: [{codigo, familia, categoria, unidades, canastas}], leidoEn, error }
let indice = null;            // { filas: [...], porFamilia: Map, familias: [], categorias: [], colores: [] }
let actualizando = null;
let ultimaActualizacion = null;

function clave(t) {
  return String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
}

// ---------------------------------------------------------------- lectura de una tabla de Excel
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodificar(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTIDADES[e];
  });
}
function textoDe(xml) {
  return decodificar([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
}
function columnaANumero(letras) {
  let n = 0;
  for (const ch of letras) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function refARango(ref) {
  const m = String(ref).match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) throw new Error('Rango de tabla inválido: ' + ref);
  return { c1: columnaANumero(m[1]), f1: Number(m[2]), c2: columnaANumero(m[3] || m[1]), f2: Number(m[4] || m[2]) };
}
const atributo = (tag, nombre) => { const m = tag.match(new RegExp(`\\b${nombre}="([^"]*)"`)); return m ? m[1] : null; };
function rutaZip(base, destino) {
  if (destino.startsWith('/')) return destino.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(base), destino));
}

// Devuelve [{ campo: valor }] con los campos de f.mapa (valores crudos).
async function leerTabla(f) {
  if (!JSZip) throw new Error('Falta la librería jszip en el servidor.');
  const buffer = await fs.promises.readFile(f.ruta);        // solo lectura; no bloquea el archivo
  const zip = await JSZip.loadAsync(buffer);
  const leer = async (p) => { const x = zip.file(p); return x ? x.async('string') : null; };

  const wb = await leer('xl/workbook.xml');
  const relsWb = await leer('xl/_rels/workbook.xml.rels');
  if (!wb || !relsWb) throw new Error('El archivo no es un libro de Excel válido.');
  const rels = {};
  for (const m of relsWb.matchAll(/<Relationship\b[^>]*>/g)) rels[atributo(m[0], 'Id')] = atributo(m[0], 'Target');

  let hoja = null, tablaXml = null;
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const destino = rels[atributo(m[0], 'r:id')];
    if (!destino) continue;
    const pHoja = rutaZip('xl/workbook.xml', destino);
    const relsHoja = await leer(path.posix.join(path.posix.dirname(pHoja), '_rels', path.posix.basename(pHoja) + '.rels'));
    if (!relsHoja) continue;
    for (const r of relsHoja.matchAll(/<Relationship\b[^>]*>/g)) {
      const t = atributo(r[0], 'Target');
      if (!t || !/tables\//.test(t)) continue;
      const x = await leer(rutaZip(pHoja, t));
      if (x && (atributo(x, 'displayName') === f.tabla || atributo(x, 'name') === f.tabla)) { hoja = pHoja; tablaXml = x; break; }
    }
    if (hoja) break;
  }
  if (!hoja) throw new Error(`No se encontró la tabla "${f.tabla}" en el libro.`);

  const rango = refARango(atributo(tablaXml.match(/<table\b[^>]*>/)[0], 'ref'));
  const nombresTabla = [...tablaXml.matchAll(/<tableColumn\b[^>]*>/g)].map(m => decodificar(atributo(m[0], 'name') || ''));
  const queCampo = new Map();
  for (const [campo, columna] of Object.entries(f.mapa)) {
    const i = nombresTabla.indexOf(columna);
    if (i < 0) throw new Error(`No se encontró la columna "${columna}" en la tabla ${f.tabla}.`);
    queCampo.set(rango.c1 + i, campo);
  }

  const ssXml = await leer('xl/sharedStrings.xml');
  const compartidos = ssXml ? [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textoDe(m[1])) : [];
  const xml = await leer(hoja);
  if (!xml) throw new Error('No se pudo leer la hoja de la tabla.');

  const salida = [];
  const reFila = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const reCelda = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = reFila.exec(xml))) {
    const nFila = Number(atributo(m[1], 'r'));
    if (!nFila || nFila <= rango.f1 || nFila > rango.f2 || !m[2]) continue;
    const reg = {};
    let c;
    reCelda.lastIndex = 0;
    while ((c = reCelda.exec(m[2]))) {
      const ref = atributo(c[1], 'r');
      const campo = ref ? queCampo.get(columnaANumero(ref.replace(/\d+/g, ''))) : null;
      if (!campo || c[2] == null) continue;
      const tipo = atributo(c[1], 't');
      let v = null;
      if (tipo === 'inlineStr') v = textoDe(c[2]);
      else {
        const vm = c[2].match(/<v>([\s\S]*?)<\/v>/);
        if (vm) {
          if (tipo === 's') v = compartidos[Number(vm[1])];
          else if (tipo === 'str') v = decodificar(vm[1]);
          else if (tipo === 'b' || tipo === 'e') v = null;
          else v = Number(vm[1]);
        }
      }
      reg[campo] = v;
    }
    salida.push(reg);
  }
  return salida;
}

function numero(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

async function leerFuente(f) {
  const filas = await leerTabla(f);
  const registros = [];
  for (const r of filas) {
    const codigo = clave(r.codigo);
    if (!codigo) continue;   // filas vacías de la tabla
    registros.push({
      codigo,
      familia: r.familia == null || String(r.familia).trim() === '' ? null : clave(r.familia),
      categoria: r.categoria == null || String(r.categoria).trim() === '' ? null : String(r.categoria).trim(),
      unidades: numero(r.unidades),
      canastas: numero(r.canastas),
    });
  }
  return registros;
}

// ---------------------------------------------------------------- actualizar
async function actualizarFuente(f) {
  const previo = porFuente.get(f.id);
  let st;
  try { st = await fs.promises.stat(f.ruta); } catch (e) {
    porFuente.set(f.id, { ...(previo || { registros: [] }), error: 'No se encontró el archivo (¿unidad P: conectada o archivo movido?).' });
    return;
  }
  if (previo && !previo.error && previo.mtimeMs === st.mtimeMs && previo.size === st.size) return;  // sin cambios
  let registros = null, error = null;
  for (let intento = 1; intento <= 2 && !registros; intento++) {
    try { registros = await leerFuente(f); } catch (e) {
      error = e.message;
      if (intento === 1) await new Promise(r => setTimeout(r, 1500));   // por si se estaba guardando
    }
  }
  if (registros) {
    porFuente.set(f.id, { mtimeMs: st.mtimeMs, size: st.size, registros, leidoEn: new Date().toISOString(), error: null });
  } else {
    console.error(`⚠️ Inventario de almacenes: no se pudo leer ${f.nombre}:`, error);
    const motivo = /zip|central directory|end of data/i.test(String(error))
      ? 'el archivo está incompleto (puede que se estuviera guardando). Vuelve a tocar "Actualizar datos" en un momento.'
      : error;
    porFuente.set(f.id, { ...(previo || { registros: [] }), error: `No se pudo leer: ${motivo}` });
  }
}

// Color: código de dos letras después de la primera parte del código
// (CIR/1035/AM/MUL -> AM, INY/REP/1035/CR -> CR). Sin color -> null.
function colorDe(codigo) {
  const partes = codigo.split('/');
  for (let i = 2; i < partes.length; i++) if (/^[A-Z]{2}$/.test(partes[i])) return partes[i];
  return null;
}

// Familia de un código que no está en Control2: el primer número del código
// que coincida con una familia conocida (Iny/Ap1001P -> 1001P, si no 1001).
function deducirFamilia(codigo, familias) {
  for (const t of codigo.match(/\d{3,4}[A-Z]*/g) || []) {
    if (familias.has(t)) return t;
    const solo = t.replace(/[A-Z]+$/, '');
    if (familias.has(solo)) return solo;
  }
  return null;
}

function armarIndice() {
  const a3 = (porFuente.get('alm3') || {}).registros || [];
  const a15 = (porFuente.get('alm15') || {}).registros || [];
  const porCodigo = new Map();
  const fila = (codigo) => {
    let x = porCodigo.get(codigo);
    if (!x) {
      x = { codigo, familia: null, categoria: null, color: colorDe(codigo), enControl2: false, a15u: null, a15c: null, a3u: null, a3c: null };
      porCodigo.set(codigo, x);
    }
    return x;
  };
  const sumar = (a, b) => (b == null ? a : (a == null ? b : a + b));
  for (const r of a3) {
    const x = fila(r.codigo);
    x.enControl2 = true;
    if (!x.familia && r.familia) x.familia = r.familia;
    if (!x.categoria && r.categoria) x.categoria = r.categoria;
    x.a3u = sumar(x.a3u, r.unidades == null ? 0 : r.unidades);
    x.a3c = sumar(x.a3c, r.canastas == null ? 0 : r.canastas);
  }
  for (const r of a15) {
    const x = fila(r.codigo);
    x.a15u = sumar(x.a15u, r.unidades == null ? 0 : r.unidades);
    x.a15c = sumar(x.a15c, r.canastas == null ? 0 : r.canastas);
  }
  const conocidas = new Set(a3.map(r => r.familia).filter(Boolean));
  for (const x of porCodigo.values()) {
    if (!x.familia) x.familia = deducirFamilia(x.codigo, conocidas) || SIN_FAMILIA;
    if (!x.categoria) x.categoria = SIN_CATEGORIA;
  }
  const filas = [...porCodigo.values()].sort((a, b) => a.codigo.localeCompare(b.codigo));
  const porFamilia = new Map();
  for (const x of filas) {
    const l = porFamilia.get(x.familia);
    if (l) l.push(x); else porFamilia.set(x.familia, [x]);
  }
  const ordenar = (lista, ultimo) => lista.sort((a, b) => (a === ultimo) - (b === ultimo) || a.localeCompare(b, 'es', { numeric: true }));
  indice = {
    filas, porFamilia,
    familias: ordenar([...porFamilia.keys()], SIN_FAMILIA),
    categorias: ordenar([...new Set(filas.map(x => x.categoria))], SIN_CATEGORIA),
    colores: [...new Set(filas.map(x => x.color).filter(Boolean))].sort(),
  };
}

function actualizar() {
  if (actualizando) return actualizando;
  const t = Date.now();
  actualizando = (async () => {
    for (const f of FUENTES) await actualizarFuente(f);
    armarIndice();
    ultimaActualizacion = new Date().toISOString();
    console.log(`📦 Inventario de almacenes: ${indice.filas.length} códigos en ${Math.round((Date.now() - t) / 100) / 10} s.`);
  })().finally(() => { actualizando = null; }).then(() => estado());
  return actualizando;
}

async function listo() {
  if (!indice) await actualizar();
  return indice;
}

function estado() {
  return {
    actualizado: ultimaActualizacion,
    actualizando: !!actualizando,
    codigos: indice ? indice.filas.length : 0,
    categorias: indice ? indice.categorias : [],
    colores: indice ? indice.colores : [],
    fuentes: FUENTES.map((f) => {
      const d = porFuente.get(f.id) || {};
      return {
        id: f.id, nombre: f.nombre, archivo: path.basename(f.ruta),
        registros: d.registros ? d.registros.length : 0,
        modificado: d.mtimeMs ? new Date(d.mtimeMs).toISOString() : null,
        error: d.error || null,
      };
    }),
  };
}

// Búsqueda: q = familia exacta (1035) o parte de un código; categoria y
// color filtran. Sin q hace falta al menos un filtro.
async function buscar({ q, categoria, color }) {
  const ix = await listo();
  let t = clave(q);
  if (t === clave(SIN_FAMILIA)) t = SIN_FAMILIA;
  let base, modo;
  if (t && ix.porFamilia.has(t)) { base = ix.porFamilia.get(t); modo = 'familia'; }
  else if (t) { base = ix.filas.filter(x => x.codigo.includes(t)); modo = 'codigo'; }
  else { base = ix.filas; modo = 'todo'; }
  let filas = base;
  if (categoria) filas = filas.filter(x => x.categoria === categoria);
  if (color) filas = filas.filter(x => x.color === color);
  const total = filas.length;
  return { modo, total, recortado: total > MAX_FILAS, filas: filas.slice(0, MAX_FILAS) };
}

async function sugerencias(q) {
  const t = clave(q);
  if (!t) return [];
  const ix = await listo();
  const fam = ix.familias.filter(f => clave(f).startsWith(t)).slice(0, MAX_SUGERENCIAS)
    .map(f => ({ tipo: 'familia', valor: f, codigos: ix.porFamilia.get(f).length }));
  const cod = t.length < 3 ? [] : ix.filas.filter(x => x.codigo.includes(t)).slice(0, MAX_SUGERENCIAS - fam.length)
    .map(x => ({ tipo: 'codigo', valor: x.codigo, familia: x.familia }));
  return [...fam, ...cod].slice(0, MAX_SUGERENCIAS);
}

module.exports = { FUENTES, SIN_FAMILIA, SIN_CATEGORIA, clave, actualizar, estado, buscar, sugerencias, listo, _colorDe: colorDe, _deducirFamilia: deducirFamilia };
