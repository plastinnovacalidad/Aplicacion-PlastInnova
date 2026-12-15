// ======================== PRODUCCIÓN ========================
// 05/12/2026, pedido por Julio: revisar desde la app lo producido en planta.
// Hace lo mismo que las consultas de Power Query de
// "Consulta\Produccion\Produccion.xlsx", pero leyendo directamente los 9
// libros de rendimiento (sin Excel ni base de datos). Misma forma de trabajar
// que Productos no conformes (utils/pncDirecto.js): cada libro se lee como una
// copia (no se bloquea aunque esté abierto), solo se vuelve a leer si cambió,
// y si uno falla se conservan sus datos anteriores y se avisa.
//
// Decisiones de Julio (05/12/2026):
//   - Lo producido se cuenta, por defecto, solo en la OPERACIÓN FINAL de cada
//     origen (en F1, F2, F4 y Cableado cada lote se registra en varias
//     operaciones y sumarlas todas multiplica la producción). Con el filtro
//     "Operación" se puede ver cualquier otra o todas.
//   - Cantidades escritas como texto ("20 mil", "500Kg") quedan sin cantidad.
//   - Pestaña "% No conforme": cruza con los PNC (utils/pncDirecto.js).
const fs = require('fs');
const path = require('path');
const { leerTabla, fechaDeSerie } = require('./tablaExcelDirecta');
const pnc = require('./pncDirecto');

const RAIZ = process.env.PRODUCCION_RAIZ || process.env.PNC_RAIZ || 'P:\\';

const ESENCIALES = ['fecha', 'referencia', 'cantidad'];
const ENTREGAS = {
  fecha: 'Fecha_Entrega', lote: 'Lote_Entrega', referencia: 'Referencia_Entrega', cantidad: 'CantidadReal_Entrega',
  buenas: 'CantidadBuenas_Entrega', linea: 'Linea_Entrega', operacion: 'Operacion_Entrega', op: 'Op_Entrega',
};
const sin = (mapa, ...campos) => Object.fromEntries(Object.entries(mapa).filter(([c]) => !campos.includes(c)));
// final: operaciones que cuentan como "producido" (null = todas, porque ese
// origen registra una sola etapa). pnc: id del origen en Productos no
// conformes (para el cruce). refPnc: los códigos de referencia coinciden con
// los del archivo de PNC (revisado el 05/12/2026), así que el % por
// referencia es confiable.
const ORIGENES = [
  { id: 'f1', nombre: 'Fábrica 1', partes: ['3. Fabrica1', '3.4 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: ENTREGAS, final: ['CALIDAD'], pnc: 'f1', refPnc: true },
  { id: 'f2', nombre: 'Fábrica 2', partes: ['4. Fabrica2', '4.2 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: ENTREGAS, final: ['CALIDAD'], pnc: 'f2' },
  { id: 'f3', nombre: 'Fábrica 3', partes: ['5. Fabrica3', '5.4 Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: ENTREGAS, final: ['ENSAMBLAR', 'ARMAR'], pnc: 'f3' },
  { id: 'f4', nombre: 'Fábrica 4', partes: ['6. Fabrica4', 'Estandar', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: ENTREGAS, final: ['ENSAMBLE'], pnc: null },
  { id: 'nac', nombre: 'Nacional', partes: ['23. Alistamiento Nacional', 'Eficiencia', 'Rendimiento.xlsx'], tabla: 'Entregas',
    mapa: { fecha: 'Fecha_Entrega', referencia: 'Referencia_Entrega', cantidad: 'Cantidad_Entrega', linea: 'Linea_Entrega' }, final: null, pnc: 'loc' },
  { id: 'int', nombre: 'Internacional', partes: ['24. Alistamiento Internacional', 'AvancePedidos - Rendimiento.xlsx'], tabla: 'Entregas',
    mapa: { fecha: 'LinPed_FechaEntrega', referencia: 'LinPed_CodPT', cantidad: 'LinPed_CantPedido', linea: 'LinPed_LineaEntrega', op: 'LinPed_NumPedido' }, final: null, pnc: 'int' },
  // 14/12/2026 (Julio): Superficie se lee de "27.3 Orden_Produccion\Estandar_Superficie.xlsm"
  // (tabla TEntregas), que está más al día que "Rendimiento Superficie.xlsm".
  // Trae UNA fila por lote con la cantidad del lote (desde enero de 2025), en
  // vez de una fila por operario. Se cuentan todos los lotes, entregados o
  // pendientes por entregar.
  { id: 'sup', nombre: 'Superficie', partes: ['27. CircuitosSMD', '27.3 Orden_Produccion', 'Estandar_Superficie.xlsm'], tabla: 'TEntregas',
    mapa: { fecha: 'Fecha_Entrega', lote: 'Lote_Entrega', referencia: 'Codigo_Entrega', cantidad: 'Cantidad_Entrega',
      linea: '# Maquina', op: 'No_OrdenProduccion', operario: 'Responsable_Entrega' }, final: null, pnc: 'sup', refPnc: true },
  { id: 'cab', nombre: 'Cableado', partes: ['29. Cableado', '29.6 Estandar OEE', 'Rendimiento.xlsm'], tabla: 'TEntregas',
    mapa: ENTREGAS, final: ['REVISAR'], pnc: 'cab', refPnc: true },
  { id: 'iny', nombre: 'Inyección', partes: ['30. Inyeccion', '30.5 Inyección', '30.5.10 Estandar OEE', 'Rendimiento.xlsx'], tabla: 'TEntregas',
    // "Buenas" de Inyección no se usa: casi nunca se llena (daba ~4 % de buenas).
    // 09/12/2026 (Julio): el libro quedó como "Copia de Rendimiento.xlsx"; se
    // lee ese si no está "Rendimiento.xlsx" (ver rutaDe).
    mapa: { ...sin(ENTREGAS, 'buenas'), operario: 'Nombre_Entrega' }, final: null, pnc: 'iny', refPnc: true,
    alternativas: ['Copia de Rendimiento.xlsx'] },
];
for (const o of ORIGENES) o.opcionales = Object.keys(o.mapa).filter(c => !ESENCIALES.includes(c));
const NOMBRE = Object.fromEntries(ORIGENES.map(o => [o.id, o.nombre]));
const POR_ID = Object.fromEntries(ORIGENES.map(o => [o.id, o]));

const POR_PAGINA = 200;
const MAX_SUGERENCIAS = 10;
const TOP = 10;
const MAX_FILAS_TABLA = 500;

const porOrigen = new Map();
let todos = null;
let actualizando = null;
let ultimaActualizacion = null;

// 09/12/2026: si el archivo no está con su nombre, se prueba con los nombres
// alternativos del origen (en la misma carpeta). Si no hay ninguno, queda la
// ruta normal y se avisa "No se encontró el archivo" como siempre.
function rutaDe(o) {
  const principal = path.join(RAIZ, ...o.partes);
  if (!o.alternativas || fs.existsSync(principal)) return principal;
  for (const nombre of o.alternativas) {
    const ruta = path.join(RAIZ, ...o.partes.slice(0, -1), nombre);
    if (fs.existsSync(ruta)) return ruta;
  }
  return principal;
}
// Misma clave que Productos no conformes: sin mayúsculas, tildes ni espacios
// alrededor del guion.
function clave(t) {
  return String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').toUpperCase();
}
// En el archivo de Superficie el color AM representa el color AB de Valores
// y Cableado. Esta clave se usa solo para cruzar esas dos fuentes; el texto
// original de cada una se conserva para mostrarlo y guardarlo como llegó.
function claveReferenciaSuperficie(t) {
  const partes = clave(t).split('/');
  if (partes.length === 4 && partes[0] === 'SUP' && partes[2] === 'AB') partes[2] = 'AM';
  return partes.join('/');
}
// 15/12/2026 (pedido por Julio): en Superficie algunas producciones se
// registran sin color, ya sea sin el segmento (ej. "SUP/1054/MUL" para la
// ficha "SUP/1054/AM/MUL") o con una palabra que no es un color en ese
// lugar (ej. "SUP/1075/SENCILLA/MUL", "BICOLOR", "ESPECIAL"). Devuelve
// true solo cuando la referencia de Superficie tiene la misma base y el
// mismo sufijo que la ficha, pero sin un color real. Si la de Superficie
// trae otro color (o es otra referencia) devuelve false.
const SEGMENTOS_SIN_COLOR_SUPERFICIE = new Set([
  'SENCILLA', 'BICOLOR', 'ESPECIAL', 'SINCOLOR', 'SIN COLOR', 'SIN COLORES',
  'NINGUNO', 'NINGUNA', 'NO APLICA', 'N/A', 'NA', 'S/C', 'ESTANDAR', 'NORMAL',
]);
function referenciaSuperficieSinColor(referenciaSuperficie, referenciaFicha) {
  const s = claveReferenciaSuperficie(referenciaSuperficie).split('/').map(p => p.trim());
  const f = claveReferenciaSuperficie(referenciaFicha).split('/').map(p => p.trim());
  if (s.length < 3 || f.length < 4) return false;
  if (!s[0] || !s[1] || !s[s.length - 1]) return false;
  if (s[0] !== f[0] || s[1] !== f[1] || s[s.length - 1] !== f[f.length - 1]) return false;
  const medios = s.slice(2, -1);
  return medios.every(seg => SEGMENTOS_SIN_COLOR_SUPERFICIE.has(seg));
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
// Solo números: los textos ("20 mil", "500Kg") quedan sin cantidad.
const numero = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function leerOrigen(o) {
  const { filas, es1904, faltantes } = await leerTabla({ ruta: rutaDe(o), tabla: o.tabla, mapa: o.mapa, opcionales: o.opcionales });
  const salida = [];
  let sinCantidad = 0;
  const finales = o.final ? new Set(o.final) : null;
  for (const r of filas) {
    const reg = {
      origen: o.id,
      fecha: fechaDe(r.fecha, es1904),
      lote: texto(r.lote), referencia: texto(r.referencia),
      cantidad: numero(r.cantidad), buenas: 'buenas' in o.mapa ? numero(r.buenas) : null,
      linea: texto(r.linea), operacion: texto(r.operacion), op: texto(r.op), operario: texto(r.operario),
    };
    if (!reg.referencia && reg.cantidad == null && r.cantidad == null) continue;   // filas vacías
    if (reg.cantidad == null && r.cantidad != null && String(r.cantidad).trim() !== '') sinCantidad++;
    reg.kRef = clave(reg.referencia);
    reg.kLote = clave(reg.lote);
    reg.kLinea = clave(reg.linea);
    reg.kOperacion = clave(reg.operacion);
    reg.final = !finales || finales.has(reg.kOperacion);
    salida.push(reg);
  }
  return { filas: salida, faltantes, sinCantidad };
}

async function actualizarOrigen(o) {
  const previo = porOrigen.get(o.id);
  const ruta = rutaDe(o);
  let st;
  try { st = await fs.promises.stat(ruta); } catch (e) {
    porOrigen.set(o.id, { ...(previo || { filas: [] }), error: 'No se encontró el archivo (¿unidad P: conectada o archivo movido?).' });
    return;
  }
  if (previo && !previo.error && previo.mtimeMs === st.mtimeMs && previo.size === st.size) return;
  let r = null, error = null;
  for (let intento = 1; intento <= 2 && !r; intento++) {
    try { r = await leerOrigen(o); } catch (e) {
      error = e.message;
      if (intento === 1) await new Promise(res => setTimeout(res, 1500));
    }
  }
  if (r) {
    porOrigen.set(o.id, { mtimeMs: st.mtimeMs, size: st.size, filas: r.filas, faltantes: r.faltantes, sinCantidad: r.sinCantidad, leidoEn: new Date().toISOString(), error: null, ruta });
  } else {
    console.error(`⚠️ Producción: no se pudo leer ${o.nombre}:`, error);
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
    console.log(`🏭 Producción: ${todos.length} registros en ${Math.round((Date.now() - t) / 100) / 10} s.`);
  })().finally(() => { actualizando = null; }).then(() => estado());
  return actualizando;
}

async function listo() {
  if (!todos) await actualizar();
  return todos;
}

// ---------------------------------------------------------------- dimensiones
function dimension(nombre) {
  switch (nombre) {
    case 'origen': return x => [x.origen, NOMBRE[x.origen]];
    case 'referencia': return x => (x.kRef ? [x.kRef, x.referencia] : null);
    case 'linea': return x => (x.kLinea ? [x.kLinea, x.linea] : null);
    case 'operacion': return x => (x.kOperacion ? [x.kOperacion, x.operacion] : null);
    case 'lote': return x => (x.kLote ? [x.kLote, x.lote] : null);
    case 'mes': return x => (x.fecha ? [x.fecha.slice(0, 7), x.fecha.slice(0, 7)] : null);
    default: return null;
  }
}
const DIMENSIONES = ['origen', 'referencia', 'linea', 'operacion', 'lote', 'mes'];

function valores(nombre) {
  if (!todos) return [];
  const dim = dimension(nombre);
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
function anios() {
  const hoy = new Date().getFullYear();
  const c = new Set();
  for (const f of todos || []) {
    if (!f.fecha) continue;
    const a = Number(f.fecha.slice(0, 4));
    if (a >= 2000 && a <= hoy) c.add(a);
  }
  return [...c].sort((x, y) => y - x);
}
function opciones() {
  return {
    anios: anios(), lineas: valores('linea'), operaciones: valores('operacion'),
    finales: ORIGENES.map(o => ({ id: o.id, nombre: o.nombre, final: o.final ? o.final.map(f => f[0] + f.slice(1).toLowerCase()) : null })),
  };
}

function estado() {
  return {
    actualizado: ultimaActualizacion,
    actualizando: !!actualizando,
    registros: todos ? todos.length : 0,
    origenes: ORIGENES.map((o) => {
      const d = porOrigen.get(o.id) || {};
      return {
        id: o.id, nombre: o.nombre, archivo: d.ruta ? path.relative(RAIZ, d.ruta) : path.join(...o.partes),
        registros: d.filas ? d.filas.length : 0,
        modificado: d.mtimeMs ? new Date(d.mtimeMs).toISOString() : null,
        error: d.error || null, sinCantidad: d.sinCantidad || 0,
        faltantes: d.faltantes && d.faltantes.length ? d.faltantes : undefined,
      };
    }),
  };
}

// Filtros: q (lote o referencia; contiene), origen (id o lista), linea,
// operacion ('' = operación final de cada origen, '*' = todas, o una
// operación), desde/hasta (AAAA-MM-DD).
function filtrar(lista, f) {
  const q = clave(f.q);
  const origenes = f.origen ? new Set(String(f.origen).split(',').map(s => s.trim()).filter(Boolean)) : null;
  const linea = clave(f.linea);
  const op = f.operacion === '*' ? '*' : clave(f.operacion);
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f.desde || '') ? f.desde : null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : null;
  return lista.filter(x => {
    if (origenes && !origenes.has(x.origen)) return false;
    if (!op) { if (!x.final) return false; } else if (op !== '*' && x.kOperacion !== op) return false;
    if (linea && x.kLinea !== linea) return false;
    if (desde && (!x.fecha || x.fecha < desde)) return false;
    if (hasta && (!x.fecha || x.fecha > hasta)) return false;
    if (q && !(x.kRef.includes(q) || x.kLote.includes(q))) return false;
    return true;
  });
}

const publico = (x) => ({
  origen: NOMBRE[x.origen], fecha: x.fecha, lote: x.lote, referencia: x.referencia, cantidad: x.cantidad, buenas: x.buenas,
  linea: x.linea, operacion: x.operacion, op: x.op, operario: x.operario,
});
const sumar = (lista, k = 'cantidad') => lista.reduce((t, x) => t + (x[k] || 0), 0);
// Buenas: solo de los registros cuyo origen trae esa columna (para el % de buenas).
function buenasDe(lista) {
  let real = 0, buenas = 0;
  for (const x of lista) if (x.buenas != null && x.cantidad != null) { real += x.cantidad; buenas += x.buenas; }
  return { real, buenas, pct: real ? buenas / real * 100 : null };
}

// 14/12/2026 (MIGRACIÓN #97, pedido por Julio): buscar UN lote en el libro de
// Superficie para el muestreo de Valores y Cableado. A diferencia de
// buscar(), no carga los 9 libros ni arma la lista general: lee solo
// Superficie y reutiliza su caché por fecha/tamaño del archivo (si nadie
// tocó el libro, la segunda búsqueda no vuelve a leerlo). Devuelve null si
// el lote no está; si el archivo no se puede leer, lanza el error con
// status 503 para que la pantalla ofrezca el registro manual.
async function buscarLoteSuperficie(lote) {
  const o = POR_ID.sup;
  const k = clave(lote);
  if (!k) return null;
  await actualizarOrigen(o);
  const d = porOrigen.get(o.id) || {};
  if (d.error) {
    const e = new Error(d.error);
    e.status = 503;
    throw e;
  }
  const f = (d.filas || []).find(x => x.kLote === k);
  return f ? { ...publico(f), kRef: f.kRef, kLote: f.kLote } : null;
}

// Últimos lotes de Superficie de UNA referencia (mismo origen y caché que
// buscarLoteSuperficie): para que en Valores y Cableado el inspector elija el
// lote con un clic en vez de teclearlo. Son los últimos renglones de esa
// referencia TAL COMO SALEN EN EL ARCHIVO (de abajo hacia arriba), sin
// repetir el mismo lote. Si el archivo no se puede leer, lanza el error
// (503) igual que buscarLoteSuperficie, para que la pantalla ofrezca el
// registro manual.
async function listarUltimosLotesSuperficie(referencia, limite) {
  const o = POR_ID.sup;
  const k = claveReferenciaSuperficie(referencia);
  if (!k) return [];
  const lim = Math.min(10, Math.max(1, parseInt(limite, 10) || 10));
  await actualizarOrigen(o);
  const d = porOrigen.get(o.id) || {};
  if (d.error) {
    const e = new Error(d.error);
    e.status = 503;
    throw e;
  }
  const ordenadas = (d.filas || [])
    .map((x, i) => [x, i])
    .filter(([x]) => claveReferenciaSuperficie(x.referencia) === k && x.kLote)
    .sort((a, b) => b[1] - a[1])
    .map(([x]) => x);
  const vistos = new Set();
  const salida = [];
  for (const f of ordenadas) {
    if (vistos.has(f.kLote)) continue;
    vistos.add(f.kLote);
    salida.push({ ...publico(f), kRef: f.kRef, kLote: f.kLote });
    if (salida.length >= lim) break;
  }
  return salida;
}

async function buscar(f) {
  const lista = filtrar(await listo(), f);
  const pagina = Math.max(1, parseInt(f.pagina, 10) || 1);
  return {
    total: lista.length, cantidad: sumar(lista), buenas: buenasDe(lista), pagina, porPagina: POR_PAGINA,
    filas: lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA).map(publico),
  };
}

function agrupar(lista, dim) {
  const m = new Map();
  for (const x of lista) {
    const d = dim(x);
    if (!d) continue;
    const g = m.get(d[0]) || { clave: d[0], nombre: d[1], registros: 0, cantidad: 0, buenas: 0, realConBuenas: 0 };
    g.registros++;
    g.cantidad += x.cantidad || 0;
    if (x.buenas != null && x.cantidad != null) { g.buenas += x.buenas; g.realConBuenas += x.cantidad; }
    m.set(d[0], g);
  }
  return [...m.values()].map(g => ({ ...g, pctBuenas: g.realConBuenas ? g.buenas / g.realConBuenas * 100 : null }))
    .sort((a, b) => b.cantidad - a.cantidad || b.registros - a.registros);
}

function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function periodoAnterior(f) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.desde || '')) return null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : hoyLocal();
  const d0 = Date.parse(f.desde + 'T00:00:00Z'), d1 = Date.parse(hasta + 'T00:00:00Z');
  if (!(d1 >= d0)) return null;
  const dias = Math.round((d1 - d0) / 86400000) + 1;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { desde: iso(d0 - dias * 86400000), hasta: iso(d0 - 86400000), dias };
}

async function analisis(f) {
  const base = await listo();
  const lista = filtrar(base, f);
  const cantidad = sumar(lista);
  let anterior = null;
  const pa = periodoAnterior(f);
  if (pa) {
    const l = filtrar(base, { ...f, desde: pa.desde, hasta: pa.hasta });
    anterior = { ...pa, registros: l.length, cantidad: sumar(l), buenas: buenasDe(l) };
  }
  const meses = new Map();
  for (const x of lista) {
    if (!x.fecha) continue;
    const mes = x.fecha.slice(0, 7);
    const g = meses.get(mes) || { mes, registros: 0, cantidad: 0, porOrigen: {} };
    g.registros++;
    g.cantidad += x.cantidad || 0;
    g.porOrigen[x.origen] = (g.porOrigen[x.origen] || 0) + (x.cantidad || 0);
    meses.set(mes, g);
  }
  const porMes = [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes)).slice(-12);

  const refs = agrupar(lista, dimension('referencia'));
  let acum = 0;
  const pareto = refs.slice(0, 10).map(g => { acum += g.cantidad; return { ...g, acumulado: cantidad ? acum / cantidad * 100 : 0 }; });
  const resto = refs.slice(10);
  if (resto.length) {
    const r = { clave: null, nombre: `Otras (${resto.length})`, registros: 0, cantidad: 0 };
    for (const g of resto) { r.registros += g.registros; r.cantidad += g.cantidad; }
    pareto.push({ ...r, acumulado: 100, otros: true });
  }
  const rankings = {};
  for (const d of ['referencia', 'origen', 'linea', 'operacion', 'lote', 'mes']) {
    const g = agrupar(lista, dimension(d));
    rankings[d] = { top: (d === 'mes' ? g.sort((a, b) => b.cantidad - a.cantidad) : g).slice(0, TOP), total: g.length };
  }
  return {
    registros: lista.length, cantidad, buenas: buenasDe(lista), sinFecha: lista.filter(x => !x.fecha).length,
    sinCantidad: lista.filter(x => x.cantidad == null).length,
    anterior, porMes, pareto, rankings,
  };
}

async function tabla(f) {
  const lista = filtrar(await listo(), f);
  const nomFilas = DIMENSIONES.includes(f.filas) ? f.filas : 'referencia';
  const nomCols = ['origen', 'mes'].includes(f.columnas) && f.columnas !== nomFilas ? f.columnas : null;
  const dimF = dimension(nomFilas);
  const dimC = nomCols ? dimension(nomCols) : null;
  const grupos = agrupar(lista, dimF);
  let columnas = [];
  if (dimC) {
    const cols = agrupar(lista, dimC);
    columnas = (nomCols === 'mes' ? cols.sort((a, b) => a.clave.localeCompare(b.clave)).slice(-12) : cols).map(c => ({ clave: c.clave, nombre: c.nombre }));
    const indice = new Map(grupos.map(g => [g.clave, g]));
    for (const g of grupos) g.celdas = {};
    for (const x of lista) {
      const a = dimF(x), b = dimC(x);
      if (!a || !b) continue;
      const g = indice.get(a[0]);
      g.celdas[b[0]] = (g.celdas[b[0]] || 0) + (x.cantidad || 0);
    }
  }
  const total = grupos.reduce((t, g) => t + g.cantidad, 0);
  let acum = 0;
  const filas = grupos.map(g => { acum += g.cantidad; return { ...g, porcentaje: total ? g.cantidad / total * 100 : 0, acumulado: total ? acum / total * 100 : 0 }; });
  const totalesCol = {};
  for (const g of filas) for (const [k, v] of Object.entries(g.celdas || {})) totalesCol[k] = (totalesCol[k] || 0) + v;
  return {
    filasDe: nomFilas, columnasDe: nomCols, columnas, totalesCol,
    total, registros: lista.length, cantidad: sumar(lista), totalFilas: filas.length,
    sinDato: lista.length - grupos.reduce((t, g) => t + g.registros, 0),
    filas: filas.slice(0, MAX_FILAS_TABLA), recortado: filas.length > MAX_FILAS_TABLA,
  };
}

// ---------------------------------------------------------------- % no conforme
// PNC ÷ producido. Producción: con los mismos filtros (por defecto, operación
// final). PNC: mismo periodo, mismos orígenes (Nacional = Locales) y misma
// búsqueda. Por referencia solo en los orígenes cuyos códigos coinciden.
async function noConforme(f) {
  const prod = filtrar(await listo(), f).filter(x => POR_ID[x.origen].pnc);
  const origenesProd = f.origen ? new Set(String(f.origen).split(',').map(s => s.trim()).filter(Boolean)) : null;
  const mapaPnc = Object.fromEntries(ORIGENES.filter(o => o.pnc).map(o => [o.pnc, o.id]));
  const origenesPnc = Object.keys(mapaPnc).filter(p => !origenesProd || origenesProd.has(mapaPnc[p]));
  const pncLista = origenesPnc.length
    ? await pnc.filtrados({ q: f.q, desde: f.desde, hasta: f.hasta, origen: origenesPnc.join(',') })
    : [];
  const pct = (p, c) => (c > 0 ? p / c * 100 : null);

  const porOrigen = ORIGENES.filter(o => o.pnc && (!origenesProd || origenesProd.has(o.id))).map(o => {
    const producido = sumar(prod.filter(x => x.origen === o.id));
    const nc = pncLista.filter(x => x.origen === o.pnc).reduce((t, x) => t + (x.cantidad || 0), 0);
    return { id: o.id, nombre: o.nombre + (o.pnc === 'loc' ? ' (PNC de Locales)' : ''), producido, pnc: nc, pct: pct(nc, producido) };
  }).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));

  const meses = new Map();
  const mes = (k) => { if (!meses.has(k)) meses.set(k, { mes: k, producido: 0, pnc: 0 }); return meses.get(k); };
  for (const x of prod) if (x.fecha) mes(x.fecha.slice(0, 7)).producido += x.cantidad || 0;
  for (const x of pncLista) if (x.fecha) mes(x.fecha.slice(0, 7)).pnc += x.cantidad || 0;
  const porMes = [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes)).slice(-12).map(m => ({ ...m, pct: pct(m.pnc, m.producido) }));

  // Por referencia: solo orígenes con códigos compatibles.
  const compatibles = ORIGENES.filter(o => o.refPnc && (!origenesProd || origenesProd.has(o.id)));
  const pncDe = new Set(compatibles.map(o => o.pnc));
  const refs = new Map();
  const ref = (k, nombre, origen) => {
    const id = origen + '|' + k;
    if (!refs.has(id)) refs.set(id, { clave: k, nombre, origen: NOMBRE[origen], idOrigen: origen, producido: 0, pnc: 0 });
    return refs.get(id);
  };
  for (const x of prod) if (x.kRef && POR_ID[x.origen].refPnc) ref(x.kRef, x.referencia, x.origen).producido += x.cantidad || 0;
  for (const x of pncLista) if (x.kRef && pncDe.has(x.origen)) ref(x.kRef, x.referencia, mapaPnc[x.origen]).pnc += x.cantidad || 0;
  const porReferencia = [...refs.values()].filter(r => r.pnc > 0)
    .map(r => ({ ...r, pct: pct(r.pnc, r.producido) }))
    .sort((a, b) => b.pnc - a.pnc).slice(0, 300);

  const totalProd = sumar(prod), totalPnc = pncLista.reduce((t, x) => t + (x.cantidad || 0), 0);
  return {
    producido: totalProd, pnc: totalPnc, pct: pct(totalPnc, totalProd),
    porOrigen, porMes, porReferencia,
    origenesReferencia: compatibles.map(o => o.nombre),
    sinArchivoPnc: ORIGENES.filter(o => !o.pnc).map(o => o.nombre),
  };
}

async function sugerencias(q) {
  const t = clave(q);
  if (t.length < 3) return [];
  const lista = await listo();
  const vistos = new Map();
  for (const x of lista) {
    for (const [tipo, k, valor] of [['Referencia', x.kRef, x.referencia], ['Lote', x.kLote, x.lote]]) {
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

module.exports = { ORIGENES, DIMENSIONES, clave, claveReferenciaSuperficie, referenciaSuperficieSinColor, actualizar, listo, estado, opciones, buscar, buscarLoteSuperficie, listarUltimosLotesSuperficie, analisis, tabla, noConforme, sugerencias };
