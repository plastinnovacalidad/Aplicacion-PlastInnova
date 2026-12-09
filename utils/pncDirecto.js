// ======================== PRODUCTOS NO CONFORMES (PNC) ========================
// 04/12/2026, pedido por Julio: revisar desde la app los productos no
// conformes que se cargan en 8 archivos de calidad. Hace lo mismo que las
// consultas de Power Query de "Consulta\Archivos PNC\archivos PNC.xlsx",
// pero leyendo los archivos directamente (sin Excel ni base de datos).
//
// Cada archivo se lee como una copia (no se bloquea aunque esté abierto) y
// solo se vuelve a leer si cambió. Si uno no se puede leer se conservan sus
// datos anteriores y se avisa; los demás siguen. No escribe en ningún lado.
const fs = require('fs');
const path = require('path');
const { leerTabla, fechaDeSerie } = require('./tablaExcelDirecta');

const RAIZ = process.env.PNC_RAIZ || 'P:\\';

// Campos comunes. mapa: campo -> columna del archivo. Las columnas que no
// son esenciales van como opcionales (si un archivo las quita, no se cae).
const ESENCIALES = ['fecha', 'referencia', 'cantidad', 'motivo'];
const RECHAZOS = {
  fecha: 'Fecha_Rechazo', lote: 'Lote_Rechazo', loteProduccion: 'LoteProduccion_Rechazo',
  referencia: 'Referencia_Rechazo', cantidad: 'Cantidad_Rechazo', motivo: 'Motivo_Rechazo',
  linea: 'LineaOrg_Rechazo', proceso: 'ProcesoOrg_Rechazo', lineaReporta: 'LineaRep_Rechazo', procesoReporta: 'ProcesoRep_Rechazo',
};
const sin = (mapa, ...campos) => Object.fromEntries(Object.entries(mapa).filter(([c]) => !campos.includes(c)));
// Mismas columnas que toman las consultas de Power Query; cada archivo trae
// solo algunas (ej. Superficie no tiene lote).
const ORIGENES = [
  { id: 'f1', nombre: 'Fábrica 1', partes: ['3. Fabrica1', '3.4 Estandar', 'Calidad.xlsm'], tabla: 'TRechazos',
    mapa: { ...RECHAZOS, observaciones: 'Observaciones' } },
  { id: 'f2', nombre: 'Fábrica 2', partes: ['4. Fabrica2', '4.2 Estandar', 'Calidad.xlsm'], tabla: 'TRechazos',
    mapa: { ...RECHAZOS, observaciones: 'Observación' } },
  { id: 'f3', nombre: 'Fábrica 3', partes: ['5. Fabrica3', '5.4 Estandar', 'Calidad.xlsm'], tabla: 'TRechazos',
    mapa: { ...sin(RECHAZOS, 'lineaReporta'), observaciones: 'Observación' } },
  { id: 'loc', nombre: 'Locales', partes: ['23. Alistamiento Nacional', '23.2 Test', 'Estandar_Calidad.xlsm'], tabla: 'Tabla15',
    mapa: { fecha: 'Fecha', lote: 'Lote', referencia: 'Referencia', motivo: 'Pnc_Calidad', cantidad: 'Cantidad', cromadora: 'Cromadora' } },
  { id: 'int', nombre: 'Internacional', partes: ['24. Alistamiento Internacional', 'TestPedidos Internacionales2.xlsm'], tabla: 'Tabla17',
    mapa: { fecha: 'Fecha', lote: 'Lote', referencia: 'Referencia', motivo: 'Pnc_Calidad', cantidad: 'Cantidad', cromadora: 'Cromadora', operario: 'Operario' } },
  { id: 'iny', nombre: 'Inyección', partes: ['30. Inyeccion', '30.5 Inyección', '30.5.10 Estandar OEE', 'Calidad.xlsx'], tabla: 'TRechazos',
    mapa: { ...sin(RECHAZOS, 'loteProduccion'), estado: 'Estado' } },
  { id: 'cab', nombre: 'Cableado', partes: ['29. Cableado', '29.6 Estandar OEE', 'Calidad.xlsm'], tabla: 'TRechazos',
    mapa: sin(RECHAZOS, 'loteProduccion') },
  { id: 'sup', nombre: 'Superficie', partes: ['27. CircuitosSMD', '27.8 Estandar', 'Calidad.xlsx'], tabla: 'TRechazos',
    mapa: sin(RECHAZOS, 'lote', 'loteProduccion', 'lineaReporta') },
];
for (const o of ORIGENES) o.opcionales = Object.keys(o.mapa).filter(c => !ESENCIALES.includes(c));
const NOMBRE = Object.fromEntries(ORIGENES.map(o => [o.id, o.nombre]));

const POR_PAGINA = 200;
const MAX_SUGERENCIAS = 10;
const TOP = 10;

const porOrigen = new Map();   // id -> { mtimeMs, size, filas, error, faltantes }
let todos = null;              // registros de todos los orígenes, fecha descendente
let actualizando = null;
let ultimaActualizacion = null;

const rutaDe = (o) => path.join(RAIZ, ...o.partes);
// Clave para comparar y agrupar: sin importar mayúsculas, tildes ni los
// espacios alrededor del guion ("S1 -Serie" = "S1 - SERIE", "Máquina" = "Maquina").
function clave(t) {
  return String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').toUpperCase();
}
const texto = (v) => {
  if (v == null) return null;
  const s = String(v).trim().replace(/\s+/g, ' ');
  return s === '' ? null : s;
};
function fechaDe(v, es1904) {
  if (typeof v === 'number' && isFinite(v) && v > 0) return fechaDeSerie(v, es1904);
  if (typeof v === 'string') {
    const s = v.trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return null;
}
function numero(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

async function leerOrigen(o) {
  const { filas, es1904, faltantes } = await leerTabla({ ruta: rutaDe(o), tabla: o.tabla, mapa: o.mapa, opcionales: o.opcionales });
  const salida = [];
  for (const r of filas) {
    const reg = {
      origen: o.id,
      fecha: fechaDe(r.fecha, es1904),
      lote: texto(r.lote), loteProduccion: texto(r.loteProduccion),
      referencia: texto(r.referencia), cantidad: numero(r.cantidad), motivo: texto(r.motivo),
      linea: texto(r.linea), proceso: texto(r.proceso),
      lineaReporta: texto(r.lineaReporta), procesoReporta: texto(r.procesoReporta),
      observaciones: texto(r.observaciones), operario: texto(r.operario), cromadora: texto(r.cromadora), estado: texto(r.estado),
    };
    // Filas vacías de la tabla (sin referencia, motivo ni cantidad): se ignoran.
    if (!reg.referencia && !reg.motivo && reg.cantidad == null) continue;
    reg.kRef = clave(reg.referencia);
    reg.kLote = clave(reg.lote);
    reg.kLoteProd = clave(reg.loteProduccion);
    reg.kMotivo = clave(reg.motivo);
    reg.kLinea = clave(reg.linea);
    reg.kProceso = clave(reg.proceso);
    reg.kLineaRep = clave(reg.lineaReporta);
    reg.kProcesoRep = clave(reg.procesoReporta);
    salida.push(reg);
  }
  return { filas: salida, faltantes };
}

async function actualizarOrigen(o) {
  const previo = porOrigen.get(o.id);
  let st;
  try { st = await fs.promises.stat(rutaDe(o)); } catch (e) {
    porOrigen.set(o.id, { ...(previo || { filas: [] }), error: 'No se encontró el archivo (¿unidad P: conectada o archivo movido?).' });
    return;
  }
  if (previo && !previo.error && previo.mtimeMs === st.mtimeMs && previo.size === st.size) return;
  let r = null, error = null;
  for (let intento = 1; intento <= 2 && !r; intento++) {
    try { r = await leerOrigen(o); } catch (e) {
      error = e.message;
      if (intento === 1) await new Promise(res => setTimeout(res, 1500));   // por si se estaba guardando
    }
  }
  if (r) {
    porOrigen.set(o.id, { mtimeMs: st.mtimeMs, size: st.size, filas: r.filas, faltantes: r.faltantes, leidoEn: new Date().toISOString(), error: null });
  } else {
    console.error(`⚠️ Productos no conformes: no se pudo leer ${o.nombre}:`, error);
    const motivo = /zip|central directory|end of data/i.test(String(error))
      ? 'el archivo está incompleto (puede que se estuviera guardando). Vuelve a tocar "Actualizar datos" en un momento.'
      : error;
    porOrigen.set(o.id, { ...(previo || { filas: [] }), error: `No se pudo leer: ${motivo}` });
  }
}

function armar() {
  const lista = [];
  for (const o of ORIGENES) for (const f of ((porOrigen.get(o.id) || {}).filas || [])) lista.push(f);
  lista.sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
  todos = lista;
}

function actualizar() {
  if (actualizando) return actualizando;
  const t = Date.now();
  actualizando = (async () => {
    for (const o of ORIGENES) await actualizarOrigen(o);
    armar();
    ultimaActualizacion = new Date().toISOString();
    console.log(`🚫 Productos no conformes: ${todos.length} registros en ${Math.round((Date.now() - t) / 100) / 10} s.`);
  })().finally(() => { actualizando = null; }).then(() => estado());
  return actualizando;
}

async function listo() {
  if (!todos) await actualizar();
  return todos;
}

// ---------------------------------------------------------------- dimensiones
// Cada dimensión devuelve [clave, texto] de un registro (o null si no aplica).
// Proceso y Línea tienen dos lados: donde se originó el PNC ('origen', por
// defecto) y quién lo reporta ('reporta').
// Lote: el lote de producción cuando existe, si no el lote. Locales queda
// fuera porque en ese archivo la columna "Lote" trae la línea.
function dimension(nombre, lado) {
  const rep = lado === 'reporta';
  switch (nombre) {
    case 'origen': return x => [x.origen, NOMBRE[x.origen]];
    case 'motivo': return x => (x.kMotivo ? [x.kMotivo, x.motivo] : null);
    case 'referencia': return x => (x.kRef ? [x.kRef, x.referencia] : null);
    case 'proceso': return rep ? (x => (x.kProcesoRep ? [x.kProcesoRep, x.procesoReporta] : null)) : (x => (x.kProceso ? [x.kProceso, x.proceso] : null));
    case 'linea': return rep ? (x => (x.kLineaRep ? [x.kLineaRep, x.lineaReporta] : null)) : (x => (x.kLinea ? [x.kLinea, x.linea] : null));
    case 'lote': return x => {
      if (x.origen === 'loc') return null;
      if (x.kLoteProd) return [x.kLoteProd, x.loteProduccion];
      return x.kLote ? [x.kLote, x.lote] : null;
    };
    case 'mes': return x => (x.fecha ? [x.fecha.slice(0, 7), x.fecha.slice(0, 7)] : null);
    default: return null;
  }
}
const DIMENSIONES = ['origen', 'motivo', 'referencia', 'proceso', 'linea', 'lote', 'mes'];

// Valores de una dimensión para los filtros: el texto más usado de cada
// valor (sin importar mayúsculas), ordenados por cantidad de registros.
function valores(nombre, lado) {
  if (!todos) return [];
  const dim = dimension(nombre, lado);
  const m = new Map();
  for (const f of todos) {
    const d = dim(f);
    if (!d) continue;
    const x = m.get(d[0]) || { n: 0, textos: new Map() };
    x.n++;
    x.textos.set(d[1], (x.textos.get(d[1]) || 0) + 1);
    m.set(d[0], x);
  }
  return [...m.values()].sort((a, b) => b.n - a.n)
    .map(x => ({ valor: [...x.textos.entries()].sort((a, b) => b[1] - a[1])[0][0], registros: x.n }));
}
const motivos = () => valores('motivo');
// Años con datos, para el selector "Año" (los de fechas mal digitadas a
// futuro o anteriores a 2000 no se ofrecen).
function anios() {
  const hoy = new Date().getFullYear();
  const c = new Map();
  for (const f of todos || []) {
    if (!f.fecha) continue;
    const a = Number(f.fecha.slice(0, 4));
    if (a >= 2000 && a <= hoy) c.set(a, (c.get(a) || 0) + 1);
  }
  return [...c.keys()].sort((x, y) => y - x);
}
function opciones() {
  return {
    anios: anios(),
    motivos: valores('motivo'),
    procesos: { origen: valores('proceso', 'origen'), reporta: valores('proceso', 'reporta') },
    lineas: { origen: valores('linea', 'origen'), reporta: valores('linea', 'reporta') },
  };
}

function estado() {
  let min = null, max = null;
  for (const f of todos || []) {
    if (!f.fecha) continue;
    if (!min || f.fecha < min) min = f.fecha;
    if (!max || f.fecha > max) max = f.fecha;
  }
  return {
    actualizado: ultimaActualizacion,
    actualizando: !!actualizando,
    registros: todos ? todos.length : 0,
    fechaMin: min, fechaMax: max,
    origenes: ORIGENES.map((o) => {
      const d = porOrigen.get(o.id) || {};
      return {
        id: o.id, nombre: o.nombre, archivo: path.join(...o.partes),
        registros: d.filas ? d.filas.length : 0,
        modificado: d.mtimeMs ? new Date(d.mtimeMs).toISOString() : null,
        error: d.error || null,
        faltantes: d.faltantes && d.faltantes.length ? d.faltantes : undefined,
      };
    }),
  };
}

// Filtros: q (lote, lote de producción o referencia; contiene), origen
// (id o lista separada por comas), desde/hasta (AAAA-MM-DD), motivo,
// proceso y linea (exactos, del lado f.lado: 'origen' o 'reporta').
function filtrar(lista, f) {
  const q = clave(f.q);
  const origenes = f.origen ? new Set(String(f.origen).split(',').map(s => s.trim()).filter(Boolean)) : null;
  const motivo = clave(f.motivo);
  const proceso = clave(f.proceso);
  const linea = clave(f.linea);
  const rep = f.lado === 'reporta';
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f.desde || '') ? f.desde : null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : null;
  return lista.filter(x => {
    if (origenes && !origenes.has(x.origen)) return false;
    if (motivo && x.kMotivo !== motivo) return false;
    if (proceso && (rep ? x.kProcesoRep : x.kProceso) !== proceso) return false;
    if (linea && (rep ? x.kLineaRep : x.kLinea) !== linea) return false;
    if (desde && (!x.fecha || x.fecha < desde)) return false;
    if (hasta && (!x.fecha || x.fecha > hasta)) return false;
    if (q && !(x.kRef.includes(q) || x.kLote.includes(q) || x.kLoteProd.includes(q))) return false;
    return true;
  });
}

const publico = (x) => ({
  origen: NOMBRE[x.origen], fecha: x.fecha, lote: x.lote, loteProduccion: x.loteProduccion, referencia: x.referencia,
  cantidad: x.cantidad, motivo: x.motivo, linea: x.linea, proceso: x.proceso, lineaReporta: x.lineaReporta,
  procesoReporta: x.procesoReporta, observaciones: x.observaciones, operario: x.operario, cromadora: x.cromadora, estado: x.estado,
});

async function buscar(f) {
  const lista = filtrar(await listo(), f);
  const pagina = Math.max(1, parseInt(f.pagina, 10) || 1);
  const cantidad = lista.reduce((t, x) => t + (x.cantidad || 0), 0);
  return {
    total: lista.length, cantidad, pagina, porPagina: POR_PAGINA,
    filas: lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA).map(publico),
  };
}

// Agrupa por una dimensión: [{ clave, nombre, registros, cantidad }],
// ordenado por la métrica pedida ('cantidad' o 'registros').
function agrupar(lista, dim, metrica) {
  const m = new Map();
  for (const x of lista) {
    const d = dim(x);
    if (!d) continue;
    const g = m.get(d[0]) || { clave: d[0], nombre: d[1], registros: 0, cantidad: 0 };
    g.registros++;
    g.cantidad += x.cantidad || 0;
    m.set(d[0], g);
  }
  const k = metrica === 'registros' ? 'registros' : 'cantidad';
  const otro = k === 'cantidad' ? 'registros' : 'cantidad';
  return [...m.values()].sort((a, b) => b[k] - a[k] || b[otro] - a[otro]);
}
const sumar = (lista) => lista.reduce((t, x) => t + (x.cantidad || 0), 0);

function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Mismo largo de periodo, justo antes (para comparar). Solo si hay "desde".
function periodoAnterior(f) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.desde || '')) return null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : hoyLocal();
  const d0 = Date.parse(f.desde + 'T00:00:00Z'), d1 = Date.parse(hasta + 'T00:00:00Z');
  if (!(d1 >= d0)) return null;
  const dias = Math.round((d1 - d0) / 86400000) + 1;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { desde: iso(d0 - dias * 86400000), hasta: iso(d0 - 86400000), dias };
}

// Resumen + rankings. metrica: 'cantidad' (por defecto) o 'registros'.
async function analisis(f) {
  const base = await listo();
  const lista = filtrar(base, f);
  const metrica = f.metrica === 'registros' ? 'registros' : 'cantidad';
  const lado = f.lado === 'reporta' ? 'reporta' : 'origen';
  const cantidad = sumar(lista);

  let anterior = null;
  const pa = periodoAnterior(f);
  if (pa) {
    const l = filtrar(base, { ...f, desde: pa.desde, hasta: pa.hasta });
    anterior = { ...pa, registros: l.length, cantidad: sumar(l) };
  }

  // Tendencia por mes (últimos 12 del filtro), con el detalle por origen.
  const meses = new Map();
  for (const x of lista) {
    if (!x.fecha) continue;
    const mes = x.fecha.slice(0, 7);
    const g = meses.get(mes) || { mes, registros: 0, cantidad: 0, porOrigen: {} };
    g.registros++;
    g.cantidad += x.cantidad || 0;
    g.porOrigen[x.origen] = (g.porOrigen[x.origen] || 0) + (metrica === 'registros' ? 1 : (x.cantidad || 0));
    meses.set(mes, g);
  }
  const porMes = [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes)).slice(-12);

  // Pareto de motivos: top 10 + "Otros", con % acumulado.
  const todosMotivos = agrupar(lista, dimension('motivo'), metrica);
  const totalMetrica = metrica === 'registros' ? lista.length : cantidad;
  let acum = 0;
  const pareto = todosMotivos.slice(0, 10).map(g => {
    acum += g[metrica];
    return { ...g, acumulado: totalMetrica ? acum / totalMetrica * 100 : 0 };
  });
  const resto = todosMotivos.slice(10);
  if (resto.length) {
    const r = { clave: null, nombre: `Otros (${resto.length})`, registros: 0, cantidad: 0 };
    for (const g of resto) { r.registros += g.registros; r.cantidad += g.cantidad; }
    acum += r[metrica];
    pareto.push({ ...r, acumulado: 100, otros: true });
  }

  const rankings = {};
  for (const d of ['origen', 'motivo', 'referencia', 'proceso', 'linea', 'lote']) {
    const g = agrupar(lista, dimension(d, lado), metrica);
    rankings[d] = { top: g.slice(0, 10), total: g.length };
  }

  return {
    metrica, lado,
    registros: lista.length, cantidad, sinFecha: lista.filter(x => !x.fecha).length,
    anterior, porMes, pareto, rankings,
  };
}

// Tabla dinámica: filas = una dimensión; columnas = ninguna, 'origen' o 'mes'.
const MAX_FILAS_TABLA = 500;
async function tabla(f) {
  const lista = filtrar(await listo(), f);
  const lado = f.lado === 'reporta' ? 'reporta' : 'origen';
  const metrica = f.metrica === 'registros' ? 'registros' : 'cantidad';
  const nomFilas = DIMENSIONES.includes(f.filas) ? f.filas : 'motivo';
  const nomCols = ['origen', 'mes'].includes(f.columnas) && f.columnas !== nomFilas ? f.columnas : null;
  const dimF = dimension(nomFilas, lado);
  const dimC = nomCols ? dimension(nomCols, lado) : null;
  const grupos = agrupar(lista, dimF, metrica);
  let columnas = [];
  if (dimC) {
    const cols = agrupar(lista, dimC, metrica);
    columnas = (nomCols === 'mes' ? cols.sort((a, b) => a.clave.localeCompare(b.clave)).slice(-12) : cols)
      .map(c => ({ clave: c.clave, nombre: c.nombre }));
    const indice = new Map(grupos.map(g => [g.clave, g]));
    for (const g of grupos) g.celdas = {};
    for (const x of lista) {
      const a = dimF(x), b = dimC(x);
      if (!a || !b) continue;
      const g = indice.get(a[0]);
      g.celdas[b[0]] = (g.celdas[b[0]] || 0) + (metrica === 'registros' ? 1 : (x.cantidad || 0));
    }
  }
  const total = metrica === 'registros' ? grupos.reduce((t, g) => t + g.registros, 0) : grupos.reduce((t, g) => t + g.cantidad, 0);
  let acum = 0;
  const filas = grupos.map(g => {
    acum += g[metrica];
    return { ...g, porcentaje: total ? g[metrica] / total * 100 : 0, acumulado: total ? acum / total * 100 : 0 };
  });
  const totalesCol = {};
  for (const g of filas) for (const [k, v] of Object.entries(g.celdas || {})) totalesCol[k] = (totalesCol[k] || 0) + v;
  return {
    filasDe: nomFilas, columnasDe: nomCols, metrica, lado, columnas, totalesCol,
    total, registros: lista.length, cantidad: sumar(lista), totalFilas: filas.length,
    sinDato: lista.length - grupos.reduce((t, g) => t + g.registros, 0),
    filas: filas.slice(0, MAX_FILAS_TABLA), recortado: filas.length > MAX_FILAS_TABLA,
  };
}

async function sugerencias(q) {
  const t = clave(q);
  if (t.length < 3) return [];
  const lista = await listo();
  const vistos = new Map();
  for (const x of lista) {
    for (const [tipo, k, valor] of [['Referencia', x.kRef, x.referencia], ['Lote', x.kLote, x.lote], ['Lote de producción', x.kLoteProd, x.loteProduccion]]) {
      if (!k || !k.includes(t)) continue;
      const id = tipo + '|' + k;
      const v = vistos.get(id) || { tipo, valor, registros: 0, empieza: k.startsWith(t) };
      v.registros++;
      vistos.set(id, v);
    }
  }
  return [...vistos.values()].sort((a, b) => (b.empieza - a.empieza) || (b.registros - a.registros)).slice(0, MAX_SUGERENCIAS)
    .map(({ tipo, valor, registros }) => ({ tipo, valor, registros }));
}

// Registros ya filtrados (los usa Producción para el % no conforme).
async function filtrados(f) {
  return filtrar(await listo(), f || {});
}

module.exports = { ORIGENES, DIMENSIONES, clave, actualizar, listo, estado, motivos, opciones, buscar, analisis, tabla, sugerencias, filtrados };
