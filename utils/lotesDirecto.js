// ======================== CONSULTA DE LOTES ========================
// 03/12/2026, pedido por Julio: módulo Consulta de lotes que NO usa
// "Lotes General.xlsx" ni Excel (la versión que los usaba se retiró). Lee directamente los libros de la NAS que
// alimentan esas consultas de Power Query y hace lo mismo que ellas: de cada
// libro toma una tabla, deja unas columnas, les cambia el nombre, junta todo
// y quita las filas sin lote. Además (pedido por Julio): incluye Fábrica 2
// (su consulta existía pero no estaba en la unión) y agrega la columna
// "Origen". No se conecta con nada más ni guarda en la base de datos.
//
// Cómo lee cada libro (sin abrirlo en Excel):
//   - Lee el archivo una sola vez a memoria (como una copia). Nunca lo
//     escribe ni lo bloquea, así que funciona aunque alguien lo tenga
//     abierto (en "solo lectura" para los demás). Se ve lo último GUARDADO.
//   - Busca la tabla por su nombre (TEntregas, Lote_, Entregas, RECIBE) y lee
//     solo la hoja donde está.
//   - Si el libro se estaba guardando justo en ese momento (copia
//     incompleta), reintenta una vez; si sigue mal, se queda con los datos
//     anteriores de ESE origen y lo avisa. Los demás orígenes siguen.
//   - Solo se vuelve a leer un libro si cambió su fecha de modificación.
const fs = require('fs');
const path = require('path');
// 19/12/2026 (Fase 4): lo leído también se guarda en la tabla de lotes de la
// base (produccion_lotes). Ver utils/lotesBase.js.
const lotesBase = require('./lotesBase');

let JSZip;
try { JSZip = require('jszip'); } catch (e) { JSZip = null; } // viene con exceljs

// Raíz de la unidad (se puede cambiar con LOTES_DIRECTO_RAIZ en el .env).
const RAIZ = process.env.LOTES_DIRECTO_RAIZ || 'P:\\';

// Columnas finales (como Lotes General) + Origen al inicio.
const COLUMNAS = ['Origen', 'Fecha', 'Lote', 'Referencia', 'Cantidad', 'Linea', 'Proceso'];

// Mismo mapeo que las consultas de Power Query de Lotes General.xlsx.
// mapa: columna final -> columna del libro.
const ORIGENES = [
  { id: 'f1', nombre: 'Fábrica 1', partes: ['3. Fabrica1', '3.4 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Referencia_Entrega', Cantidad: 'CantidadReal_Entrega' } },
  { id: 'f2', nombre: 'Fábrica 2', partes: ['4. Fabrica2', '4.2 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Referencia_Entrega', Cantidad: 'CantidadReal_Entrega' } },
  { id: 'f3', nombre: 'Fábrica 3', partes: ['5. Fabrica3', '5.4 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Referencia_Entrega', Cantidad: 'CantidadReal_Entrega', Linea: 'Linea_Entrega', Proceso: 'Operacion_Entrega' } },
  { id: 'f4', nombre: 'Fábrica 4', partes: ['6. Fabrica4', 'Asignacion_Lote.xlsx'], tabla: 'Lote_',
    mapa: { Fecha: 'FecPro_Lote', Lote: 'No_Lote', Referencia: 'Codigo_Lote', Cantidad: 'Cantidad_Lote' } },
  { id: 'iny', nombre: 'Inyección', partes: ['30. Inyeccion', '30.5 Inyección', '30.5.10 Estandar OEE', 'Rendimiento.xlsx'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Referencia_Entrega', Cantidad: 'CantidadReal_Entrega', Linea: 'Nombre_Entrega', Proceso: 'Linea_Entrega' } },
  // 14/12/2026 (Julio): se lee "27.3 Orden_Produccion\Estandar_Superficie.xlsm" (tabla
  // TEntregas, una fila por lote desde enero de 2025, entregados y pendientes),
  // más al día que "Rendimiento Superficie.xlsm". Línea = responsable, igual
  // que antes (antes era el operario).
  { id: 'smd', nombre: 'Superficie SMD', partes: ['27. CircuitosSMD', '27.3 Orden_Produccion', 'Estandar_Superficie.xlsm'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Codigo_Entrega', Cantidad: 'Cantidad_Entrega', Linea: 'Responsable_Entrega' } },
  { id: 'cab', nombre: 'Cableado', partes: ['29. Cableado', '29.6 Estandar OEE', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: { Fecha: 'Fecha_Entrega', Lote: 'Lote_Entrega', Referencia: 'Referencia_Entrega', Cantidad: 'CantidadReal_Entrega', Linea: 'Linea_Entrega', Proceso: 'Operacion_Entrega' } },
  { id: 'cro', nombre: 'Cromado', partes: ['31. Cromado', '31.8 Produccion', 'Movimientos de Produccion 2026 1.xlsm'], tabla: 'RECIBE',
    mapa: { Fecha: 'Fecha_Salida', Lote: 'Lote_Salida', Referencia: 'Referencia_Salida', Cantidad: 'Cantidad_Salida' } },
];
const MAX_SUGERENCIAS = 10;

// Estado por origen: { mtimeMs, size, filas: [[...COLUMNAS]], leidoEn, error, avisoEn }
const porOrigen = new Map();
let indice = null;           // { porLote: Map, lotes: [] } armado con todos los orígenes
let actualizando = null;     // promesa en curso
let ultimaActualizacion = null;

const rutaDe = (o) => path.join(RAIZ, ...o.partes);
function clave(t) {
  return String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
}

// ---------------------------------------------------------------- lectura de un libro
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodificar(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTIDADES[e];
  });
}
function textoDe(xml) {
  // <t>…</t> (y rich text con varios <t>), sin la fonética <rPh>.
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
  // Target relativo a la carpeta de base (ej. "../tables/table1.xml") o absoluto ("/xl/...").
  if (destino.startsWith('/')) return destino.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(base), destino));
}
// Número de serie de Excel -> 'AAAA-MM-DD'.
function fechaDeSerie(n, es1904) {
  const dias = Math.floor(n) + (es1904 ? 1462 : 0);
  const ms = Date.UTC(1899, 11, 30) + dias * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

async function leerLibro(o) {
  if (!JSZip) throw new Error('Falta la librería jszip en el servidor.');
  const buffer = await fs.promises.readFile(rutaDe(o));       // solo lectura; no bloquea el archivo
  const zip = await JSZip.loadAsync(buffer);
  const leer = async (p) => { const f = zip.file(p); return f ? f.async('string') : null; };

  const wb = await leer('xl/workbook.xml');
  const relsWb = await leer('xl/_rels/workbook.xml.rels');
  if (!wb || !relsWb) throw new Error('El archivo no es un libro de Excel válido.');
  const es1904 = /date1904="(1|true)"/.test(wb);
  const rels = {};
  for (const m of relsWb.matchAll(/<Relationship\b[^>]*>/g)) rels[atributo(m[0], 'Id')] = atributo(m[0], 'Target');

  // Hoja donde está la tabla.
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
      if (x && (atributo(x, 'displayName') === o.tabla || atributo(x, 'name') === o.tabla)) { hoja = pHoja; tablaXml = x; break; }
    }
    if (hoja) break;
  }
  if (!hoja) throw new Error(`No se encontró la tabla "${o.tabla}" en el libro.`);

  const rango = refARango(atributo(tablaXml.match(/<table\b[^>]*>/)[0], 'ref'));
  const nombresTabla = [...tablaXml.matchAll(/<tableColumn\b[^>]*>/g)].map(m => decodificar(atributo(m[0], 'name') || ''));
  // Columna de Excel (número) de cada columna final.
  const colDe = {};
  for (const [final, origen] of Object.entries(o.mapa)) {
    const i = nombresTabla.indexOf(origen);
    if (i < 0) throw new Error(`No se encontró la columna "${origen}" en la tabla ${o.tabla}.`);
    colDe[final] = rango.c1 + i;
  }

  const ssXml = await leer('xl/sharedStrings.xml');
  const compartidos = ssXml ? [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textoDe(m[1])) : [];
  const xml = await leer(hoja);
  if (!xml) throw new Error('No se pudo leer la hoja de la tabla.');

  const queCol = new Map(Object.entries(colDe).map(([k, v]) => [v, k]));
  const filas = [];
  const reFila = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const reCelda = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = reFila.exec(xml))) {
    const nFila = Number(atributo(m[1], 'r'));
    if (!nFila || nFila <= rango.f1 || nFila > rango.f2 || !m[2]) continue;   // encabezado y fuera de la tabla
    const reg = {};
    let c;
    reCelda.lastIndex = 0;
    while ((c = reCelda.exec(m[2]))) {
      const ref = atributo(c[1], 'r');
      const col = ref ? columnaANumero(ref.replace(/\d+/g, '')) : null;
      const final = queCol.get(col);
      if (!final || c[2] == null) continue;
      const tipo = atributo(c[1], 't');
      let v = null;
      if (tipo === 'inlineStr') v = textoDe(c[2]);
      else {
        const vm = c[2].match(/<v>([\s\S]*?)<\/v>/);
        if (vm) {
          if (tipo === 's') v = compartidos[Number(vm[1])];
          else if (tipo === 'str') v = decodificar(vm[1]);
          else if (tipo === 'b') v = vm[1] === '1';
          else if (tipo === 'e') v = null;
          else v = Number(vm[1]);
        }
      }
      reg[final] = v;
    }
    // Tipos como en Power Query: Fecha -> fecha, Lote/Referencia/Linea/Proceso -> texto.
    let lote = reg.Lote;
    if (lote == null || String(lote).trim() === '') continue;
    lote = String(lote).trim();
    let fecha = reg.Fecha;
    if (typeof fecha === 'number' && isFinite(fecha)) fecha = fechaDeSerie(fecha, es1904);
    else if (typeof fecha === 'string' && /^\d{4}-\d{2}-\d{2}/.test(fecha)) fecha = fecha.slice(0, 10);
    else if (fecha != null) fecha = String(fecha);
    const texto = (x) => (x == null || x === '' ? null : String(x).trim());
    const cant = typeof reg.Cantidad === 'number' ? reg.Cantidad : (reg.Cantidad == null || reg.Cantidad === '' ? null : Number(String(reg.Cantidad).replace(',', '.')));
    filas.push([o.nombre, fecha || null, lote, texto(reg.Referencia), Number.isFinite(cant) ? cant : null, texto(reg.Linea), texto(reg.Proceso)]);
  }
  return filas;
}

// ---------------------------------------------------------------- actualizar
async function actualizarOrigen(o) {
  const ruta = rutaDe(o);
  const previo = porOrigen.get(o.id);
  let st;
  try { st = await fs.promises.stat(ruta); } catch (e) {
    porOrigen.set(o.id, { ...(previo || { filas: [] }), error: 'No se encontró el archivo (¿unidad P: conectada o archivo movido?).', avisoEn: new Date().toISOString() });
    return;
  }
  if (previo && !previo.error && previo.mtimeMs === st.mtimeMs && previo.size === st.size) return false;  // sin cambios
  let filas = null, error = null;
  for (let intento = 1; intento <= 2 && !filas; intento++) {
    try { filas = await leerLibro(o); } catch (e) {
      error = e.message;
      if (intento === 1) await new Promise(r => setTimeout(r, 1500));   // por si se estaba guardando
    }
  }
  if (filas) {
    porOrigen.set(o.id, { mtimeMs: st.mtimeMs, size: st.size, filas, leidoEn: new Date().toISOString(), error: null });
    return true;
  } else {
    console.error(`⚠️ Consulta de lotes (directo): no se pudo leer ${o.nombre}:`, error);
    const motivo = /zip|central directory|end of data/i.test(String(error))
      ? 'el archivo está incompleto (puede que se estuviera guardando). Vuelve a tocar "Actualizar datos" en un momento.'
      : error;
    porOrigen.set(o.id, { ...(previo || { filas: [] }), error: `No se pudo leer: ${motivo}`, avisoEn: new Date().toISOString() });
  }
}

function armarIndice() {
  const porLote = new Map();
  for (const o of ORIGENES) {
    const d = porOrigen.get(o.id);
    if (!d) continue;
    for (const f of d.filas) {
      const k = clave(f[2]);
      const lista = porLote.get(k);
      if (lista) lista.push(f); else porLote.set(k, [f]);
    }
  }
  for (const lista of porLote.values()) lista.sort((a, b) => String(a[1] || '').localeCompare(String(b[1] || '')));
  indice = { porLote, lotes: [...porLote.keys()].sort() };
}

// Revisa los 8 libros y vuelve a leer los que cambiaron. Uno a la vez.
function actualizar() {
  if (actualizando) return actualizando;
  const t = Date.now();
  actualizando = (async () => {
    const leidos = [];
    for (const o of ORIGENES) if (await actualizarOrigen(o)) leidos.push({ nombre: o.nombre, filas: porOrigen.get(o.id).filas });
    armarIndice();
    // Fase 4: los libros que se acaban de leer bien pasan a la tabla de lotes.
    // Si falla, la consulta sigue funcionando igual (el error queda en el estado).
    // Si la base nunca se llenó o la última vez falló, se pasan todos los
    // libros que tengan datos (así el botón reintenta aunque no cambien).
    const eb = lotesBase.estado();
    const paraBase = (!eb.guardadoEn || eb.error)
      ? ORIGENES.filter(o => porOrigen.get(o.id) && porOrigen.get(o.id).filas.length).map(o => ({ nombre: o.nombre, filas: porOrigen.get(o.id).filas }))
      : leidos;
    if (paraBase.length) await lotesBase.guardar(paraBase);
    ultimaActualizacion = new Date().toISOString();
    const filas = [...porOrigen.values()].reduce((s, d) => s + d.filas.length, 0);
    console.log(`📄 Consulta de lotes (directo): ${indice.lotes.length} lotes, ${filas} registros en ${Math.round((Date.now() - t) / 100) / 10} s.`);
    return estado();
  })().finally(() => { actualizando = null; });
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
    lotes: indice ? indice.lotes.length : 0,
    base: lotesBase.estado(),
    origenes: ORIGENES.map((o) => {
      const d = porOrigen.get(o.id) || {};
      return {
        id: o.id, nombre: o.nombre, archivo: path.join(...o.partes),
        registros: d.filas ? d.filas.length : 0,
        modificado: d.mtimeMs ? new Date(d.mtimeMs).toISOString() : null,
        leidoEn: d.leidoEn || null, error: d.error || null,
      };
    }),
  };
}

async function buscar(lote) {
  const ix = await listo();
  return { columnas: COLUMNAS, filas: ix.porLote.get(clave(lote)) || [] };
}

async function sugerencias(q) {
  const t = clave(q);
  if (t.length < 3) return [];
  const ix = await listo();
  const empiezan = [], contienen = [];
  for (const l of ix.lotes) {
    if (l.startsWith(t)) { if (empiezan.length < MAX_SUGERENCIAS) empiezan.push(l); }
    else if (contienen.length < MAX_SUGERENCIAS && l.includes(t)) contienen.push(l);
    if (empiezan.length >= MAX_SUGERENCIAS) break;
  }
  return [...empiezan, ...contienen].slice(0, MAX_SUGERENCIAS).map((l) => {
    const filas = ix.porLote.get(l);
    return { lote: l, referencia: filas[0][3], registros: filas.length, origenes: [...new Set(filas.map(f => f[0]))] };
  });
}

module.exports = { COLUMNAS, ORIGENES, clave, actualizar, estado, buscar, sugerencias, listo, _leerLibro: leerLibro };
