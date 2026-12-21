// ======================== TABLERO DE CALIDAD (PNC × PRODUCCIÓN) ========================
// 09/12/2026, pedido por Julio: cruza lo producido (utils/produccionDirecto.js)
// con los productos no conformes (utils/pncDirecto.js). No lee archivos por
// su cuenta: usa los mismos datos en memoria de esos dos módulos. Solo lectura.
//
// Reglas (revisadas con los archivos reales el 09/12/2026):
//   - Producido: solo la operación final de cada área (igual que Producción).
//   - No conforme: cantidad de los archivos de PNC.
//   - Nacional (producción) se cruza con el PNC de Locales. Fábrica 4 no
//     tiene archivo de PNC.
//   - Cruce por lote: F1 y F2 con el "Lote de producción" del PNC (99,7 %);
//     F3, Inyección y Cableado con el "Lote" (95–100 %). Locales trae la línea
//     en la columna Lote, e Internacional y Superficie no traen lote: esas
//     áreas entran por área, referencia, motivo y mes, no en la tabla de lotes.
//   - Color: del código de la referencia (AM, RO, AMAM...). Cuando el registro
//     de PNC cruza por lote, la referencia (y su color) se toma del lote de
//     producción, porque el PNC de F2/F3 no la trae completa.
//   - Fechas: no se cuentan las vacías (1900) ni las futuras; se avisa cuántas.
const pnc = require('./pncDirecto');
const prod = require('./produccionDirecto');

const AREAS = [
  { id: 'f1', nombre: 'Fábrica 1', prod: 'f1', pnc: 'f1', lote: 'kLoteProd' },
  { id: 'f2', nombre: 'Fábrica 2', prod: 'f2', pnc: 'f2', lote: 'kLoteProd' },
  { id: 'f3', nombre: 'Fábrica 3', prod: 'f3', pnc: 'f3', lote: 'kLote' },
  { id: 'f4', nombre: 'Fábrica 4', prod: 'f4', pnc: null, lote: null },
  { id: 'nac', nombre: 'Nacional (PNC de Locales)', prod: 'nac', pnc: 'loc', lote: null },
  { id: 'int', nombre: 'Internacional', prod: 'int', pnc: 'int', lote: null },
  { id: 'sup', nombre: 'Superficie', prod: 'sup', pnc: 'sup', lote: null },
  { id: 'cab', nombre: 'Cableado', prod: 'cab', pnc: 'cab', lote: 'kLote' },
  { id: 'iny', nombre: 'Inyección', prod: 'iny', pnc: 'iny', lote: 'kLote' },
];
const AREA_DE_PROD = Object.fromEntries(AREAS.map(a => [a.prod, a]));
const AREA_DE_PNC = Object.fromEntries(AREAS.filter(a => a.pnc).map(a => [a.pnc, a]));
const POR_ID = Object.fromEntries(AREAS.map(a => [a.id, a]));

// Colores (códigos dados por Julio, 09/12/2026). Las combinaciones se
// nombran por partes: AMRO = Amarillo/Rojo.
const COLORES = {
  AM: 'Amarillo', RO: 'Rojo', BL: 'Blanco', AZ: 'Azul', VE: 'Verde', AH: 'Azul hielo',
  PC: 'Pasta color', RS: 'Rosado', MO: 'Morado', CR: 'Cristal', FU: 'Fucsia', HU: 'Humo',
};
const COLOR_ESCRITO = Object.fromEntries(Object.values(COLORES).map(n => [n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ''), n]));
// Partes de una referencia que no son color aunque sean solo letras.
const NO_COLOR = new Set(['LAM', 'CIR', 'SUP', 'INY', 'REP', 'MUL', 'MULTI', 'BAS', 'REF', 'HAL', 'ARM', 'EMP', 'LEN', 'NULL', 'CRO', 'SOP', 'EXP', 'AP', 'SERV']);
// Códigos de color mal escritos en las referencias → código correcto.
const CORRECCION_COLOR = { AMOR: 'AMRO' };
const SIN_COLOR = 'Sin color';
const cacheColor = new Map();
function colorDe(referencia) {
  const ref = String(referencia || '').toUpperCase();
  if (cacheColor.has(ref)) return cacheColor.get(ref);
  let color = SIN_COLOR;
  for (const original of ref.split('/').map(s => s.trim())) {
    const parte = CORRECCION_COLOR[original] || original;
    if (NO_COLOR.has(parte) || !/^[A-Z]{2,10}$/.test(parte)) continue;
    if (!COLOR_ESCRITO[parte] && parte.length % 2) continue;
    // Algunas referencias traen el color escrito completo ("ROJO", "AMARILLO").
    if (COLOR_ESCRITO[parte]) { color = COLOR_ESCRITO[parte]; break; }
    const trozos = parte.match(/.{2}/g);
    const conocidos = trozos.filter(t => COLORES[t]).length;
    // Todos los trozos conocidos, o un código corto con alguno conocido (el
    // trozo que no esté en la lista se deja como código, para que se note).
    if (!(conocidos === trozos.length || (conocidos && trozos.length <= 2))) continue;
    color = trozos.map(t => COLORES[t] || t).join('/');
    break;
  }
  if (cacheColor.size > 50000) cacheColor.clear();
  cacheColor.set(ref, color);
  return color;
}

function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const fechaValida = (f, hoy) => !!f && f >= '2000-01-01' && f <= hoy;
const pct = (p, c) => (c > 0 ? p / c * 100 : null);
const clave = pnc.clave;

// ------------------------------------------------------------ índice de lotes
// Por lote de producción (operación final): área, referencia principal
// (la de más cantidad), color, línea, primera fecha y producido total. Se
// rehace solo cuando cambian los datos de producción.
let indice = { base: null, lotes: new Map() };
function indiceLotes(listaProd) {
  if (indice.base === listaProd) return indice.lotes;
  const lotes = new Map();
  for (const x of listaProd) {
    if (!x.kLote || !x.final) continue;
    const area = AREA_DE_PROD[x.origen];
    if (!area || !area.lote) continue;
    let l = lotes.get(x.kLote);
    if (!l) { l = { lote: x.lote, kLote: x.kLote, area: area.id, refs: new Map(), lineas: new Map(), fecha: null, producido: 0 }; lotes.set(x.kLote, l); }
    l.producido += x.cantidad || 0;
    if (x.kRef) { const r = l.refs.get(x.kRef) || { referencia: x.referencia, cantidad: 0 }; r.cantidad += x.cantidad || 0; l.refs.set(x.kRef, r); }
    if (x.linea) l.lineas.set(x.linea, (l.lineas.get(x.linea) || 0) + (x.cantidad || 0));
    if (x.fecha && (!l.fecha || x.fecha < l.fecha)) l.fecha = x.fecha;
  }
  for (const l of lotes.values()) {
    const refs = [...l.refs.values()].sort((a, b) => b.cantidad - a.cantidad);
    l.referencia = refs[0] ? refs[0].referencia : null;
    l.variasReferencias = refs.length > 1;
    l.color = colorDe(l.referencia);
    l.linea = [...l.lineas.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0])[0] || null;
    delete l.refs; delete l.lineas;
  }
  indice = { base: listaProd, lotes };
  return lotes;
}

// Lote de producción con el que cruza un registro de PNC (o null).
function loteDePnc(x, lotes) {
  const area = AREA_DE_PNC[x.origen];
  if (!area || !area.lote) return null;
  const k = x[area.lote];
  const l = k ? lotes.get(k) : null;
  return l && l.area === area.id ? l : null;
}

// ------------------------------------------------------------ datos filtrados
// Filtros: desde/hasta (AAAA-MM-DD), area (id), color (nombre), q (referencia
// o lote; contiene).
async function datos(f) {
  const [listaProd, listaPnc] = await Promise.all([prod.listo(), pnc.listo()]);
  const lotes = indiceLotes(listaProd);
  const hoy = hoyLocal();
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f.desde || '') ? f.desde : null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : null;
  const area = f.area && POR_ID[f.area] ? POR_ID[f.area] : null;
  const color = f.color || '';
  const q = clave(f.q);
  const enPeriodo = (fecha) => (!desde || fecha >= desde) && (!hasta || fecha <= hasta);

  let fechasInvalidasProd = 0, fechasInvalidasPnc = 0;
  const P = [];
  for (const x of listaProd) {
    if (!x.final) continue;
    const a = AREA_DE_PROD[x.origen];
    if (!a) continue;
    if (!fechaValida(x.fecha, hoy)) { fechasInvalidasProd++; continue; }
    if (!enPeriodo(x.fecha)) continue;
    if (area && a.id !== area.id) continue;
    const c = colorDe(x.referencia);
    if (color && c !== color) continue;
    if (q && !(x.kRef.includes(q) || x.kLote.includes(q))) continue;
    P.push({ x, area: a, color: c });
  }
  const N = [];
  for (const x of listaPnc) {
    const a = AREA_DE_PNC[x.origen];
    if (!a) continue;
    if (!fechaValida(x.fecha, hoy)) { fechasInvalidasPnc++; continue; }
    if (!enPeriodo(x.fecha)) continue;
    if (area && a.id !== area.id) continue;
    const l = loteDePnc(x, lotes);
    const referencia = l && l.referencia ? l.referencia : x.referencia;
    const c = l ? l.color : colorDe(x.referencia);
    if (color && c !== color) continue;
    if (q && !(x.kRef.includes(q) || x.kLote.includes(q) || x.kLoteProd.includes(q) || (l && (clave(l.referencia).includes(q) || l.kLote.includes(q))))) continue;
    N.push({ x, area: a, color: c, lote: l, referencia, linea: (l && l.linea) || x.linea || null });
  }
  return { P, N, lotes, desde, hasta, hoy, avisos: { fechasInvalidasProd, fechasInvalidasPnc } };
}

const sumarP = (L) => L.reduce((t, r) => t + (r.x.cantidad || 0), 0);

// Periodo con el que se compara: si empieza el 1.º de enero, el mismo tramo
// del año anterior; si empieza el 1.º de un mes y termina en ese mes, el
// mismo tramo del mes anterior; si no, los días inmediatamente anteriores.
function periodoAnterior(desde, hasta, hoy) {
  if (!desde) return null;
  const h = hasta || hoy;
  const [a1, m1, dia1] = desde.split('-').map(Number);
  const [a2, m2, dia2] = h.split('-').map(Number);
  const iso2 = (a, m, d) => `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const ultimoDia = (a, m) => new Date(Date.UTC(a, m, 0)).getUTCDate();
  if (dia1 === 1 && m1 === 1 && a2 === a1) {
    return { desde: iso2(a1 - 1, 1, 1), hasta: iso2(a1 - 1, m2, Math.min(dia2, ultimoDia(a1 - 1, m2))) };
  }
  if (dia1 === 1 && a2 === a1 && m2 === m1) {
    const am = m1 === 1 ? a1 - 1 : a1, mm = m1 === 1 ? 12 : m1 - 1;
    return { desde: iso2(am, mm, 1), hasta: iso2(am, mm, Math.min(dia2, ultimoDia(am, mm))) };
  }
  const d0 = Date.parse(desde + 'T00:00:00Z'), d1 = Date.parse(h + 'T00:00:00Z');
  if (!(d1 >= d0)) return null;
  const dias = Math.round((d1 - d0) / 86400000) + 1;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { desde: iso(d0 - dias * 86400000), hasta: iso(d0 - 86400000) };
}

function semanaIso(fecha) {
  const d = new Date(fecha + 'T00:00:00Z');
  const dia = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dia + 3);
  const primero = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const n = 1 + Math.round(((d - primero) / 86400000 - 3 + ((primero.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-S${String(n).padStart(2, '0')}`;
}

// ------------------------------------------------------------ resumen
async function resumen(f) {
  const d = await datos(f);
  const producido = sumarP(d.P), noConforme = sumarP(d.N);

  let anterior = null;
  const pa = periodoAnterior(d.desde, d.hasta, d.hoy);
  if (pa) {
    const a = await datos({ ...f, desde: pa.desde, hasta: pa.hasta });
    const p = sumarP(a.P), n = sumarP(a.N);
    // Sin producción (o casi) en el periodo anterior no se compara: pasa en
    // 2025, cuando los libros de rendimiento casi no tienen registros pero
    // los de PNC sí, y el % daría valores sin sentido (más de 800 %).
    anterior = p > 0 && p >= producido * 0.1 ? { ...pa, producido: p, pnc: n, pct: pct(n, p) } : { ...pa, sinDatos: true };
  }

  // Por área y, dentro, por línea.
  const areas = new Map(AREAS.map(a => [a.id, { id: a.id, nombre: a.nombre, sinPnc: !a.pnc, producido: 0, pnc: 0, lineas: new Map() }]));
  const linea = (g, nombre) => {
    const k = clave(nombre) || '—';
    if (!g.lineas.has(k)) g.lineas.set(k, { nombre: nombre || 'Sin línea', producido: 0, pnc: 0 });
    return g.lineas.get(k);
  };
  for (const r of d.P) { const g = areas.get(r.area.id); g.producido += r.x.cantidad || 0; linea(g, r.x.linea).producido += r.x.cantidad || 0; }
  for (const r of d.N) { const g = areas.get(r.area.id); g.pnc += r.x.cantidad || 0; linea(g, r.linea).pnc += r.x.cantidad || 0; }
  const porArea = [...areas.values()].filter(g => g.producido || g.pnc).map(g => ({
    id: g.id, nombre: g.nombre, sinPnc: g.sinPnc, producido: g.producido, pnc: g.pnc, pct: pct(g.pnc, g.producido),
    lineas: [...g.lineas.values()].map(l => ({ ...l, pct: pct(l.pnc, l.producido) })).sort((a, b) => b.pnc - a.pnc || b.producido - a.producido),
  })).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));

  // Por color.
  const colores = new Map();
  const col = (c) => { if (!colores.has(c)) colores.set(c, { color: c, producido: 0, pnc: 0 }); return colores.get(c); };
  for (const r of d.P) col(r.color).producido += r.x.cantidad || 0;
  for (const r of d.N) col(r.color).pnc += r.x.cantidad || 0;
  const porColor = [...colores.values()].map(c => ({ ...c, pct: pct(c.pnc, c.producido) })).sort((a, b) => b.pnc - a.pnc || b.producido - a.producido);

  // Motivos.
  const motivos = new Map();
  for (const r of d.N) {
    const k = r.x.kMotivo || '—';
    const m = motivos.get(k) || { motivo: r.x.motivo || 'Sin motivo', cantidad: 0, registros: 0 };
    m.cantidad += r.x.cantidad || 0; m.registros++;
    motivos.set(k, m);
  }
  const listaMotivos = [...motivos.values()].sort((a, b) => b.cantidad - a.cantidad);
  const top = listaMotivos.slice(0, 15);
  const otros = listaMotivos.slice(15);
  if (otros.length) top.push({ motivo: `Otros (${otros.length} motivos)`, cantidad: otros.reduce((t, m) => t + m.cantidad, 0), registros: otros.reduce((t, m) => t + m.registros, 0), otros: true });

  // Tendencia: por semana si el periodo es corto (hasta 92 días), si no por mes.
  const fechas = [...d.P, ...d.N].map(r => r.x.fecha);
  const minF = d.desde || fechas.reduce((m, x) => (x < m ? x : m), d.hoy);
  const maxF = d.hasta || d.hoy;
  const porSemana = (Date.parse(maxF) - Date.parse(minF)) / 86400000 <= 92;
  const grupo = (fecha) => (porSemana ? semanaIso(fecha) : fecha.slice(0, 7));
  const tend = new Map();
  const t = (k) => { if (!tend.has(k)) tend.set(k, { periodo: k, producido: 0, pnc: 0 }); return tend.get(k); };
  for (const r of d.P) t(grupo(r.x.fecha)).producido += r.x.cantidad || 0;
  for (const r of d.N) t(grupo(r.x.fecha)).pnc += r.x.cantidad || 0;
  const tendencia = [...tend.values()].sort((a, b) => a.periodo.localeCompare(b.periodo)).slice(-26).map(x => ({ ...x, pct: pct(x.pnc, x.producido) }));

  const cruzados = d.N.filter(r => r.lote).length;
  const conLoteArea = d.N.filter(r => r.area.lote).length;
  return {
    desde: d.desde, hasta: d.hasta,
    producido, pnc: noConforme, pct: pct(noConforme, producido), anterior,
    registrosPnc: d.N.length, registrosProd: d.P.length,
    porArea, porColor, motivos: top, tendencia, tendenciaPor: porSemana ? 'semana' : 'mes',
    cruceLotes: { cruzados, deAreasConLote: conLoteArea },
    avisos: d.avisos,
  };
}

// ------------------------------------------------------------ tabla de lotes
// Lotes (F1, F2, F3, Inyección y Cableado) con producción o PNC en el
// periodo. Producido y PNC del lote completo (todas sus fechas), para que el
// % no dependa de en qué día cayó cada registro.
async function lotes(f) {
  const d = await datos(f);
  const [listaPnc] = await Promise.all([pnc.listo()]);
  const enTabla = new Map();
  for (const r of d.P) { const l = d.lotes.get(r.x.kLote); if (l) enTabla.set(l.kLote, l); }
  for (const r of d.N) if (r.lote) enTabla.set(r.lote.kLote, r.lote);
  // PNC total por lote (todas las fechas válidas) y sus motivos.
  const hoy = d.hoy;
  const pncPorLote = new Map();
  for (const x of listaPnc) {
    if (!fechaValida(x.fecha, hoy)) continue;
    const l = loteDePnc(x, d.lotes);
    if (!l || !enTabla.has(l.kLote)) continue;
    const g = pncPorLote.get(l.kLote) || { pnc: 0, registros: 0, motivos: new Map() };
    g.pnc += x.cantidad || 0; g.registros++;
    const k = x.motivo || 'Sin motivo';
    g.motivos.set(k, (g.motivos.get(k) || 0) + (x.cantidad || 0));
    pncPorLote.set(l.kLote, g);
  }
  const filas = [...enTabla.values()].map(l => {
    const g = pncPorLote.get(l.kLote) || { pnc: 0, registros: 0, motivos: new Map() };
    return {
      lote: l.lote, area: POR_ID[l.area].nombre, idArea: l.area, fecha: l.fecha, linea: l.linea,
      referencia: l.referencia, variasReferencias: l.variasReferencias, color: l.color,
      producido: l.producido, pnc: g.pnc, registrosPnc: g.registros, pct: pct(g.pnc, l.producido),
      motivos: [...g.motivos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([motivo, cantidad]) => ({ motivo, cantidad })),
    };
  }).sort((a, b) => b.pnc - a.pnc || (b.pct ?? -1) - (a.pct ?? -1));
  const MAX = 1000;
  return { total: filas.length, conPnc: filas.filter(x => x.pnc > 0).length, filas: filas.slice(0, MAX), recortado: filas.length > MAX };
}

// Detalle de un lote: sus registros de producción (todas las operaciones) y de PNC.
async function detalleLote(lote) {
  const k = clave(lote);
  if (!k) return null;
  const [listaProd, listaPnc] = await Promise.all([prod.listo(), pnc.listo()]);
  const lotesIdx = indiceLotes(listaProd);
  const info = lotesIdx.get(k);
  if (!info) return null;
  const area = POR_ID[info.area];
  const produccion = listaProd.filter(x => x.kLote === k && AREA_DE_PROD[x.origen] === area)
    .map(x => ({ fecha: x.fecha, referencia: x.referencia, cantidad: x.cantidad, linea: x.linea, operacion: x.operacion, final: x.final, op: x.op, operario: x.operario }));
  const noConf = listaPnc.filter(x => loteDePnc(x, lotesIdx) === info)
    .map(x => ({ fecha: x.fecha, referencia: x.referencia, cantidad: x.cantidad, motivo: x.motivo, linea: x.linea, proceso: x.proceso, observaciones: x.observaciones }));
  const pncTotal = noConf.reduce((t, x) => t + (x.cantidad || 0), 0);
  return {
    lote: info.lote, area: area.nombre, referencia: info.referencia, variasReferencias: info.variasReferencias, color: info.color,
    linea: info.linea, fecha: info.fecha, producido: info.producido, pnc: pncTotal, pct: pct(pncTotal, info.producido),
    produccion: produccion.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))),
    noConforme: noConf.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))),
  };
}

// ------------------------------------------------------------ inicio (Resumen)
// 09/12/2026 (pedido por Julio, maqueta aprobada): pestaña "Resumen" estilo
// Power BI. Con los mismos filtros:
//   - % no conforme del periodo vs. periodo anterior;
//   - medidor: % del periodo frente a la REFERENCIA = promedio del % mensual
//     de los últimos 12 meses (sin el mes en curso y sin meses con muy poca
//     producción, como los de 2025);
//   - % por área, reparto del no conforme por área;
//   - cinco tarjetas (producido, no conforme, lotes con no conformes, color
//     con mayor %, motivo principal) y sus series de los últimos 6 meses.
// "Lotes con no conformes" = lotes de producción distintos que tienen al
// menos un registro de PNC en el periodo (solo áreas con cruce por lote).
function porMes(d) {
  const m = new Map();
  const g = (k) => { if (!m.has(k)) m.set(k, { mes: k, producido: 0, pnc: 0, lotes: new Set() }); return m.get(k); };
  for (const r of d.P) g(r.x.fecha.slice(0, 7)).producido += r.x.cantidad || 0;
  for (const r of d.N) { const x = g(r.x.fecha.slice(0, 7)); x.pnc += r.x.cantidad || 0; if (r.lote) x.lotes.add(r.lote.kLote); }
  return m;
}
function colorMayor(d, producidoTotal) {
  const c = new Map();
  const g = (k) => { if (!c.has(k)) c.set(k, { color: k, producido: 0, pnc: 0 }); return c.get(k); };
  for (const r of d.P) g(r.color).producido += r.x.cantidad || 0;
  for (const r of d.N) g(r.color).pnc += r.x.cantidad || 0;
  // Solo colores con producción suficiente para que el % tenga sentido.
  const minimo = Math.max(1000, producidoTotal * 0.01);
  return [...c.values()].filter(x => x.color !== SIN_COLOR && x.producido >= minimo)
    .map(x => ({ ...x, pct: pct(x.pnc, x.producido) })).sort((a, b) => b.pct - a.pct)[0] || null;
}
function motivoPrincipal(d) {
  const m = new Map();
  for (const r of d.N) { const k = r.x.kMotivo || '—'; const x = m.get(k) || { motivo: r.x.motivo || 'Sin motivo', cantidad: 0 }; x.cantidad += r.x.cantidad || 0; m.set(k, x); }
  return [...m.values()].sort((a, b) => b.cantidad - a.cantidad);
}
const isoMes = (a, m) => `${a}-${String(m).padStart(2, '0')}`;
function mesesAtras(mesFin, n) {
  let [a, m] = mesFin.split('-').map(Number);
  const lista = [];
  for (let i = 0; i < n; i++) { lista.unshift(isoMes(a, m)); m--; if (!m) { m = 12; a--; } }
  return lista;
}
const finDeMes = (mes) => { const [a, m] = mes.split('-').map(Number); return `${mes}-${String(new Date(Date.UTC(a, m, 0)).getUTCDate()).padStart(2, '0')}`; };

async function inicio(f, metas, listaGarantias) {
  metas = metas || {};
  const r = await resumen(f);
  const d = await datos(f);
  const hoy = d.hoy;
  const fin = d.hasta || hoy;
  const lotesPeriodo = new Set(d.N.filter(x => x.lote).map(x => x.lote.kLote)).size;

  let ant = null;
  if (r.anterior && !r.anterior.sinDatos) {
    const da = await datos({ ...f, desde: r.anterior.desde, hasta: r.anterior.hasta });
    ant = {
      ...r.anterior,
      lotes: new Set(da.N.filter(x => x.lote).map(x => x.lote.kLote)).size,
      color: colorMayor(da, r.anterior.producido),
      motivo: motivoPrincipal(da)[0] || null,
    };
  }

  // Últimos 6 meses hasta el mes del final del periodo (el último puede ir a medias).
  const mesFin = fin.slice(0, 7);
  const seis = mesesAtras(mesFin, 6);
  const d6 = await datos({ ...f, desde: seis[0] + '-01', hasta: fin });
  const m6 = porMes(d6);
  const serie = seis.map(mes => {
    const x = m6.get(mes) || { producido: 0, pnc: 0, lotes: new Set() };
    return { mes, parcial: mes === mesFin && fin < finDeMes(mes), producido: x.producido, pnc: x.pnc, pct: pct(x.pnc, x.producido), lotes: x.lotes.size };
  });

  // Referencia: promedio del % mensual de los 12 meses anteriores al mes en curso.
  const [aH, mH] = hoy.split('-').map(Number);
  const mesPrevio = mH === 1 ? isoMes(aH - 1, 12) : isoMes(aH, mH - 1);
  const doce = mesesAtras(mesPrevio, 12);
  const d12 = await datos({ ...f, desde: doce[0] + '-01', hasta: finDeMes(doce[11]) });
  const m12 = porMes(d12);
  const conDatos = doce.map(mes => m12.get(mes)).filter(x => x && x.producido > 0);
  const promedioProd = conDatos.reduce((t, x) => t + x.producido, 0) / (conDatos.length || 1);
  const validos = conDatos.filter(x => x.producido >= promedioProd * 0.1 && x.producido > 0);
  const referencia = validos.length ? validos.reduce((t, x) => t + x.pnc / x.producido * 100, 0) / validos.length : null;

  // 09/12/2026 (MIGRACIÓN #90): meta fija. Con filtro de área se usa la meta
  // de esa área; sin filtro, la general. Sin meta, el medidor sigue con el
  // promedio de 12 meses.
  const areaF = f.area && POR_ID[f.area] ? f.area : null;
  const meta = areaF ? (metas[areaF] ?? null) : (metas.general ?? null);

  const motivos = motivoPrincipal(d);
  return {
    desde: r.desde, hasta: r.hasta, hoy,
    producido: r.producido, pnc: r.pnc, pct: r.pct, anterior: ant,
    sinAnterior: r.anterior && r.anterior.sinDatos ? { desde: r.anterior.desde, hasta: r.anterior.hasta } : null,
    referencia, mesesReferencia: validos.length,
    meta, metaDe: meta == null ? null : (areaF ? POR_ID[areaF].nombre : 'general'),
    porArea: r.porArea.map(a => ({ id: a.id, nombre: a.nombre, producido: a.producido, pnc: a.pnc, pct: a.pct, sinPnc: a.sinPnc, meta: metas[a.id] ?? null })),
    lotes: lotesPeriodo,
    color: colorMayor(d, r.producido),
    motivo: motivos[0] || null,
    motivos: motivos.slice(0, 5),
    serie,
    garantias: listaGarantias ? garantiasInicio(listaGarantias, f, seis, mesFin, fin) : null,
    avisos: r.avisos,
  };
}

// ------------------------------------------------------------ garantías
// 09/12/2026 (pedido por Julio): garantías APROBADAS (Garantía, Cambio y
// Devolución) de la tabla de Garantías, solo lectura (ver
// data/tableroCalidadGarantias.js). Cantidades, sin %: una garantía llega
// meses después de producir. Filtros: periodo, color (del código de la
// referencia) y referencia; NO por área (las garantías no la traen).
// fecha_reporte viene como D/M/AAAA (registros viejos, de Excel) o
// AAAA-MM-DD (importados); las que no se pueden leer o son imposibles no se
// cuentan y se avisa cuántas.
function fechaGarantia(texto) {
  const t = String(texto == null ? '' : texto).trim();
  let a, m, d, x;
  if ((x = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) { a = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/))) { d = +x[1]; m = +x[2]; a = x[3].length === 2 ? 2000 + +x[3] : +x[3]; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(a, m, 0)).getUTCDate()) return null;
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const TIPOS_GARANTIA = { GARANTIA: 'Garantía', CAMBIO: 'Cambio', DEVOLUCION: 'Devolución' };
function filtrarGarantias(lista, f, desde, hasta) {
  const hoy = hoyLocal();
  const color = f.color || '';
  const q = clave(f.q);
  let invalidas = 0;
  const G = [];
  for (const g of lista) {
    // FASE 2 (auditoria 17/12/2026): fecha_reporte_iso es la fecha ya
    // normalizada (AAAA-MM-DD) que mantiene la base; si falta (base vieja o
    // fecha mal escrita) se usa el texto original como antes.
    const iso = String(g.fecha_reporte_iso || '').trim();
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : fechaGarantia(g.fecha_reporte);
    if (!fecha || !fechaValida(fecha, hoy)) { invalidas++; continue; }
    if ((desde && fecha < desde) || (hasta && fecha > hasta)) continue;
    const c = colorDe(g.referencia);
    if (color && c !== color) continue;
    if (q && !clave(g.referencia).includes(q)) continue;
    const tipo = String(g.tipo_solicitud || '').trim().toUpperCase();
    G.push({ fecha, referencia: String(g.referencia || '').trim(), color: c, problema: String(g.problema || '').trim() || 'Sin problema', tipo: TIPOS_GARANTIA[tipo] || 'Otro', unidades: Number(g.cantidad) || 0 });
  }
  return { G, invalidas };
}
const sumaG = (G) => G.reduce((t, g) => t + g.unidades, 0);
function agruparG(G, clave_, nombre) {
  const m = new Map();
  for (const g of G) {
    const k = clave_(g);
    const x = m.get(k) || { ...nombre(g), solicitudes: 0, unidades: 0 };
    x.solicitudes++; x.unidades += g.unidades;
    m.set(k, x);
  }
  return [...m.values()].sort((a, b) => b.unidades - a.unidades || b.solicitudes - a.solicitudes);
}
function porMesG(G) {
  const m = new Map();
  for (const g of G) { const k = g.fecha.slice(0, 7); const x = m.get(k) || { solicitudes: 0, unidades: 0 }; x.solicitudes++; x.unidades += g.unidades; m.set(k, x); }
  return m;
}

// Franja de garantías del Resumen.
function garantiasInicio(lista, f, seis, mesFin, fin) {
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f.desde || '') ? f.desde : null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : null;
  const { G, invalidas } = filtrarGarantias(lista, f, desde, hasta);
  const pa = periodoAnterior(desde, hasta, hoyLocal());
  const A = pa ? filtrarGarantias(lista, f, pa.desde, pa.hasta).G : null;
  const m6 = porMesG(filtrarGarantias(lista, f, seis[0] + '-01', fin).G);
  return {
    solicitudes: G.length, unidades: sumaG(G), invalidas, porArea: !!f.area,
    anterior: A ? { ...pa, solicitudes: A.length, unidades: sumaG(A) } : null,
    serie: seis.map(mes => { const x = m6.get(mes) || { solicitudes: 0, unidades: 0 }; return { mes, parcial: mes === mesFin && fin < finDeMes(mes), ...x }; }),
    problemas: agruparG(G, g => clave(g.problema), g => ({ problema: g.problema })).sort((x, y) => y.solicitudes - x.solicitudes || y.unidades - x.unidades).slice(0, 3),
  };
}

// Pestaña "Garantías".
const MAX_G = 50;
function garantias(lista, f) {
  const hoy = hoyLocal();
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f.desde || '') ? f.desde : null;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(f.hasta || '') ? f.hasta : null;
  const { G, invalidas } = filtrarGarantias(lista, f, desde, hasta);
  const pa = periodoAnterior(desde, hasta, hoy);
  const A = pa ? filtrarGarantias(lista, f, pa.desde, pa.hasta).G : null;
  const fin = hasta || hoy, mesFin = fin.slice(0, 7);
  const doce = mesesAtras(mesFin, 12);
  const m12 = porMesG(filtrarGarantias(lista, f, doce[0] + '-01', fin).G);
  const lista_ = (L) => ({ total: L.length, filas: L.slice(0, MAX_G) });
  return {
    desde, hasta, porArea: !!f.area, invalidas,
    solicitudes: G.length, unidades: sumaG(G),
    anterior: A ? { ...pa, solicitudes: A.length, unidades: sumaG(A) } : null,
    porTipo: Object.values(TIPOS_GARANTIA).concat('Otro').map(t => { const L = G.filter(g => g.tipo === t); return { tipo: t, solicitudes: L.length, unidades: sumaG(L) }; }).filter(x => x.solicitudes || x.tipo !== 'Otro'),
    serie: doce.map(mes => { const x = m12.get(mes) || { solicitudes: 0, unidades: 0 }; return { mes, parcial: mes === mesFin && fin < finDeMes(mes), ...x }; }),
    referencias: lista_(agruparG(G, g => clave(g.referencia) || '—', g => ({ referencia: g.referencia || 'Sin referencia', color: g.color }))),
    problemas: lista_(agruparG(G, g => clave(g.problema), g => ({ problema: g.problema }))),
    colores: lista_(agruparG(G, g => g.color, g => ({ color: g.color }))),
  };
}

// ------------------------------------------------------------ ranking
// 09/12/2026 (pedido por Julio): pestaña "Ranking" con referencias, colores,
// motivos y lotes. criterio 'pct' (% no conforme; solo filas con producción
// mínima para que un lote o una referencia pequeña no encabece la lista) o
// 'cantidad' (unidades no conformes). Los motivos no tienen producción
// propia: siempre van por cantidad, con su parte del no conforme total.
const MAX_RANKING = 50;
function ordenar(lista, criterio, minimo) {
  const conPnc = lista.filter(x => x.pnc > 0);
  if (criterio === 'pct') {
    return conPnc.filter(x => x.producido >= minimo).map(x => ({ ...x, pct: pct(x.pnc, x.producido) }))
      .sort((a, b) => b.pct - a.pct || b.pnc - a.pnc);
  }
  return conPnc.map(x => ({ ...x, pct: pct(x.pnc, x.producido) })).sort((a, b) => b.pnc - a.pnc || (b.pct ?? -1) - (a.pct ?? -1));
}
function recortar(lista) { return { total: lista.length, filas: lista.slice(0, MAX_RANKING) }; }

async function ranking(f, criterio) {
  criterio = criterio === 'cantidad' ? 'cantidad' : 'pct';
  const d = await datos(f);
  const producidoTotal = sumarP(d.P), pncTotal = sumarP(d.N);
  // Colores: misma regla que el "color con mayor %" del Resumen. Referencias
  // y lotes: 1.000 unidades (con el 1 % del total casi ninguna referencia
  // alcanzaba: 4 en todo 2026).
  const minimo = Math.max(1000, producidoTotal * 0.01);
  const minimoRef = 1000, minimoLote = 1000;

  // Referencias: producido de producción y no conforme (con la referencia del
  // lote cuando el PNC cruza por lote).
  const refs = new Map();
  const ref = (nombre) => { const k = clave(nombre) || '—'; if (!refs.has(k)) refs.set(k, { referencia: nombre || 'Sin referencia', clave: k, producido: 0, pnc: 0, color: colorDe(nombre) }); return refs.get(k); };
  for (const r of d.P) ref(r.x.referencia).producido += r.x.cantidad || 0;
  for (const r of d.N) ref(r.referencia).pnc += r.x.cantidad || 0;

  const colores = new Map();
  const col = (c) => { if (!colores.has(c)) colores.set(c, { color: c, producido: 0, pnc: 0 }); return colores.get(c); };
  for (const r of d.P) col(r.color).producido += r.x.cantidad || 0;
  for (const r of d.N) col(r.color).pnc += r.x.cantidad || 0;

  const motivos = new Map();
  for (const r of d.N) {
    const k = r.x.kMotivo || '—';
    const m = motivos.get(k) || { motivo: r.x.motivo || 'Sin motivo', pnc: 0, registros: 0 };
    m.pnc += r.x.cantidad || 0; m.registros++;
    motivos.set(k, m);
  }
  const listaMotivos = [...motivos.values()].filter(m => m.pnc > 0).map(m => ({ ...m, parte: pct(m.pnc, pncTotal) })).sort((a, b) => b.pnc - a.pnc);

  const l = await lotes(f);
  const listaLotes = l.filas.map(x => ({ lote: x.lote, area: x.area, referencia: x.referencia, color: x.color, producido: x.producido, pnc: x.pnc, motivo: x.motivos[0] ? x.motivos[0].motivo : null }));

  return {
    desde: d.desde, hasta: d.hasta, criterio, minimo, minimoRef, minimoLote, producido: producidoTotal, pnc: pncTotal,
    referencias: recortar(ordenar([...refs.values()].filter(x => x.clave !== '—'), criterio, minimoRef)),
    colores: recortar(ordenar([...colores.values()], criterio, minimo)),
    motivos: recortar(listaMotivos),
    lotes: recortar(ordenar(listaLotes, criterio, minimoLote)),
  };
}

// Opciones de los filtros y estado de los archivos.
async function estado() {
  const [listaProd] = await Promise.all([prod.listo(), pnc.listo()]);
  const colores = new Set();
  for (const x of listaProd) if (x.final) colores.add(colorDe(x.referencia));
  const ep = prod.estado(), en = pnc.estado();
  const errores = [
    ...ep.origenes.filter(o => o.error).map(o => `Producción ${o.nombre}: ${o.error}`),
    ...en.origenes.filter(o => o.error).map(o => `PNC ${o.nombre}: ${o.error}`),
  ];
  return {
    areas: AREAS.map(a => ({ id: a.id, nombre: a.nombre, conLote: !!a.lote, sinPnc: !a.pnc })),
    colores: [...colores].filter(c => c !== SIN_COLOR).sort((a, b) => a.localeCompare(b, 'es')).concat([SIN_COLOR]),
    actualizadoProduccion: ep.actualizado, actualizadoPnc: en.actualizado,
    errores,
  };
}

async function actualizar() {
  await Promise.all([prod.actualizar(), pnc.actualizar()]);
  return estado();
}

module.exports = { AREAS, COLORES, colorDe, resumen, inicio, ranking, garantias, lotes, detalleLote, estado, actualizar };
