// ======================== MAPA DE FLUJO DE RECHAZOS (TABLERO DE CALIDAD) ========================
// 14/12/2026, pedido por Julio: qué área DETECTÓ cada rechazo y a qué ÁREA
// ORIGEN le corresponde (diagrama Sankey). Solo lectura: usa los mismos datos
// en memoria de utils/pncDirecto.js (no conformes) y utils/produccionDirecto.js
// (producción, para el % sobre lo producido del área origen).
//
// Reglas (las dio Julio; la tabla de prefijos vive en la base de datos,
// tablero_calidad_prefijos, MIGRACIÓN #96, y se edita en el tablero):
//   1. Las letras al inicio del código del motivo ("S5 - Falta Estaño",
//      "PT16-PISTA UNIDA", "Tr1 - Mal Troquelado") son el prefijo. Se busca el
//      prefijo COMPLETO en la tabla (así "PT" no se confunde con "P" ni "TR"
//      con "T": cada prefijo se compara entero y el más largo gana).
//   2. Un prefijo con área "=DETECTA" (M, mala manipulación) es del área que
//      lo detectó: cuenta como detectado en casa.
//   3. Lo que detectan las cromadoras (Locales, Internacional y, cuando
//      exista, Tapatuerca) es de Cromo, sin importar la letra, y cuenta como
//      detectado en casa. En el diagrama se agrupan en un nodo "Cromo".
//   4. K detectado en Cableado es de Cableado (sale solo de la regla 6,
//      porque K = Cableado en la tabla).
//   5. Prefijo que no está en la tabla: "Sin asignar (PREFIJO)". Sin motivo:
//      "Sin motivo".
//   6. Detectado en casa = el área origen es la misma que lo detectó.
//
// Datos excluidos: filas sin fecha o con fecha fuera de rango (antes de 2020
// o futura) y, dentro del periodo, filas sin cantidad. Se cuentan y se
// muestran.

const pnc = require('./pncDirecto');
const prod = require('./produccionDirecto');

// Áreas que detectan, en el orden del diagrama. "Cromo" agrupa las cromadoras.
const DETECTAN = [
  { id: 'f1', nombre: 'Fábrica 1', origenes: ['f1'] },
  { id: 'f2', nombre: 'Fábrica 2', origenes: ['f2'] },
  { id: 'f3', nombre: 'Fábrica 3', origenes: ['f3'] },
  { id: 'f4', nombre: 'Fábrica 4', origenes: [] },          // todavía sin archivo de no conformes
  { id: 'cab', nombre: 'Cableado', origenes: ['cab'] },
  { id: 'sup', nombre: 'Superficie', origenes: ['sup'] },
  { id: 'iny', nombre: 'Inyección', origenes: ['iny'] },
  { id: 'cromo', nombre: 'Cromo', origenes: ['loc', 'int', 'tap'], cromadora: true },
];
const DETECTA_DE_ORIGEN = {};
for (const d of DETECTAN) for (const o of d.origenes) DETECTA_DE_ORIGEN[o] = d;
const NOMBRE_CROMADORA = { loc: 'Locales', int: 'Internacionales', tap: 'Tapatuerca' };
const AREA_CROMO = 'Cromo';
const SIN_MOTIVO = 'Sin motivo';
const ES_DETECTA = '=DETECTA';

// Áreas origen con producción propia (para el % sobre lo producido).
const PRODUCCION_DE_AREA = { 'Inyección': 'iny', 'Superficie': 'sup', 'Cableado': 'cab' };

// Tabla por defecto (la siembra la MIGRACIÓN #96; después manda la base).
const PREFIJOS_POR_DEFECTO = [
  ['C', 'Cromo', '#8b5cf6'],
  ['I', 'Inyección', '#2a6fd6'],
  ['S', 'Superficie', '#e8692e'],
  ['A', 'Aros metálicos', '#9aa6b4'],
  ['AWG', 'Problemas de cable', '#c2416b'],
  ['D', 'Circuitos THT', '#9aa6b4'],
  ['E', 'Ensamble', '#9aa6b4'],
  ['G', 'Garantías', '#9aa6b4'],
  ['K', 'Cableado', '#3aa0c8'],
  ['M', ES_DETECTA, '#9aa6b4'],
  ['O', 'Control y calidad', '#9aa6b4'],
  ['PE', 'Pre ensamble', '#9aa6b4'],
  ['PL', 'Proveedor led', '#9aa6b4'],
  ['PR', 'Proveedor tornillos', '#9aa6b4'],
  ['PT', 'Proveedor tarjetas', '#0f9d8a'],
  ['R', 'Resina', '#d4a017'],
  ['T', 'Metalizado', '#9aa6b4'],
].map(([prefijo, area, color]) => ({ prefijo, area, color }));
const UMBRAL_OTROS_POR_DEFECTO = 40;
const COLOR_SIN_ASIGNAR = '#7a8899';
const COLOR_RESTO = '#9aa6b4';

// ------------------------------------------------------------ motivo
// "S5 - Falta Estaño" -> { prefijo: 'S', codigo: 'S5', nombre: 'Falta Estaño' }
// "PT16-PISTA UNIDA" -> { prefijo: 'PT', codigo: 'PT16', nombre: 'PISTA UNIDA' }
function partirMotivo(motivo) {
  const t = String(motivo == null ? '' : motivo).trim().replace(/\s+/g, ' ');
  if (!t) return { prefijo: '', codigo: '', nombre: '' };
  const m = t.match(/^([A-Za-zÑñ]+)\s*(\d*)\s*(?:[-–:.]\s*)?(.*)$/);
  if (!m) return { prefijo: '', codigo: '', nombre: t };
  const prefijo = m[1].toUpperCase();
  const codigo = prefijo + (m[2] || '');
  return { prefijo, codigo, nombre: (m[3] || '').trim() };
}

// Índice de la tabla de prefijos: prefijo en mayúsculas -> { area, color }.
function indicePrefijos(prefijos) {
  const idx = new Map();
  for (const p of prefijos || []) {
    const k = String(p.prefijo || '').trim().toUpperCase();
    if (k) idx.set(k, { area: String(p.area || '').trim(), color: p.color || COLOR_RESTO });
  }
  return idx;
}

// Asigna el área origen de UN rechazo.
//   motivo: texto del motivo; origenArchivo: id del archivo (f1, f2, ..., loc, int)
//   idx: indicePrefijos(...)
// Devuelve { detecta, origen, casa, prefijo, codigo, nombre, sinAsignar }.
function asignarAreaOrigen(motivo, origenArchivo, idx) {
  const det = DETECTA_DE_ORIGEN[origenArchivo];
  const detecta = det ? det.nombre : String(origenArchivo || '');
  const p = partirMotivo(motivo);
  const base = { detecta, prefijo: p.prefijo, codigo: p.codigo, nombre: p.nombre, sinAsignar: false };
  // Regla 3: las cromadoras -> Cromo, en casa.
  if (det && det.cromadora) return { ...base, origen: AREA_CROMO, casa: true };
  if (!p.prefijo) return { ...base, origen: SIN_MOTIVO, casa: false, sinAsignar: true };
  const fila = idx.get(p.prefijo);
  if (!fila || !fila.area) return { ...base, origen: `Sin asignar (${p.prefijo})`, casa: false, sinAsignar: true };
  // Regla 2: mala manipulación (=DETECTA) es del área que lo detectó.
  if (fila.area === ES_DETECTA) return { ...base, origen: detecta, casa: true };
  // Reglas 4 y 6.
  return { ...base, origen: fila.area, casa: fila.area === detecta };
}

// Color fijo de cada área origen (la primera fila de la tabla con esa área).
function coloresDeAreas(prefijos) {
  const c = {};
  for (const p of prefijos || []) if (p.area && p.area !== ES_DETECTA && !c[p.area]) c[p.area] = p.color || COLOR_RESTO;
  return c;
}

// ------------------------------------------------------------ fechas
function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const FECHA_MINIMA = '2020-01-01';
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''));
const msDia = 86400000;
const isoDe = (ms) => new Date(ms).toISOString().slice(0, 10);
// Periodo anterior: los mismos días inmediatamente antes (una semana -> la anterior).
function periodoAnterior(desde, hasta) {
  const d0 = Date.parse(desde + 'T00:00:00Z'), d1 = Date.parse(hasta + 'T00:00:00Z');
  const dias = Math.round((d1 - d0) / msDia) + 1;
  return { desde: isoDe(d0 - dias * msDia), hasta: isoDe(d0 - msDia) };
}
// Semana anterior completa (lunes a domingo) respecto de hoy.
function semanaAnterior(hoy) {
  const h = Date.parse((hoy || hoyLocal()) + 'T00:00:00Z');
  const dia = (new Date(h).getUTCDay() + 6) % 7; // 0 = lunes
  const lunesActual = h - dia * msDia;
  return { desde: isoDe(lunesActual - 7 * msDia), hasta: isoDe(lunesActual - msDia) };
}

// ------------------------------------------------------------ cálculo
// Rechazos asignados de un periodo. f: { desde, hasta, detecta: [ids], origen: [nombres] }
function asignarPeriodo(lista, desde, hasta, idx, f) {
  const hoy = hoyLocal();
  const filas = [];
  let sinCantidad = 0;
  for (const x of lista) {
    if (!esFecha(x.fecha) || x.fecha < FECHA_MINIMA || x.fecha > hoy) continue;
    if (x.fecha < desde || x.fecha > hasta) continue;
    if (!DETECTA_DE_ORIGEN[x.origen]) continue;
    const und = Number(x.cantidad);
    if (!Number.isFinite(und) || und <= 0) { sinCantidad++; continue; }
    const a = asignarAreaOrigen(x.motivo, x.origen, idx);
    const det = DETECTA_DE_ORIGEN[x.origen];
    if (f.detecta && f.detecta.length && !f.detecta.includes(det.id)) continue;
    if (f.origen && f.origen.length && !f.origen.includes(a.origen)) continue;
    filas.push({ ...a, detectaId: det.id, cromadora: det.cromadora ? (NOMBRE_CROMADORA[x.origen] || x.origen) : null, und });
  }
  return { filas, sinCantidad };
}

function totales(filas) {
  const total = filas.reduce((t, r) => t + r.und, 0);
  const casa = filas.filter(r => r.casa).reduce((t, r) => t + r.und, 0);
  return { total, casa, devueltas: total - casa, pctDevueltas: total ? (total - casa) / total * 100 : null };
}

function claveProblema(r) { return `${r.codigo || r.nombre || r.origen}|${r.origen}|${r.detecta}`; }

// Detalle agregado por (código, área origen, área que detecta), con la
// semana anterior. Es lo que usa la pantalla para la tabla, el detalle al
// pasar el cursor y el filtro al hacer clic.
function detalle(filas, filasAnt) {
  const m = new Map();
  const g = (r) => {
    const k = claveProblema(r);
    if (!m.has(k)) m.set(k, { codigo: r.codigo, nombre: r.nombre, origen: r.origen, detecta: r.detecta, casa: r.casa, und: 0, ant: 0, cromadoras: {} });
    return m.get(k);
  };
  for (const r of filas) {
    const x = g(r); x.und += r.und;
    if (!x.nombre && r.nombre) x.nombre = r.nombre;
    if (r.cromadora) x.cromadoras[r.cromadora] = (x.cromadoras[r.cromadora] || 0) + r.und;
  }
  for (const r of filasAnt) { const x = g(r); x.ant += r.und; if (!x.nombre && r.nombre) x.nombre = r.nombre; }
  return [...m.values()];
}

async function flujo(f, prefijos, umbral) {
  const [lista, listaProd] = await Promise.all([pnc.listo(), prod.listo()]);
  const idx = indicePrefijos(prefijos);
  const colores = coloresDeAreas(prefijos);
  const hoy = hoyLocal();
  let desde = esFecha(f.desde) ? f.desde : null, hasta = esFecha(f.hasta) ? f.hasta : null;
  if (!desde || !hasta || desde > hasta) ({ desde, hasta } = semanaAnterior(hoy));
  const ant = periodoAnterior(desde, hasta);

  // Filas excluidas de los archivos (sin fecha o fecha fuera de rango).
  let fechaInvalida = 0;
  for (const x of lista) if (DETECTA_DE_ORIGEN[x.origen] && (!esFecha(x.fecha) || x.fecha < FECHA_MINIMA || x.fecha > hoy)) fechaInvalida++;

  const act = asignarPeriodo(lista, desde, hasta, idx, f);
  const prev = asignarPeriodo(lista, ant.desde, ant.hasta, idx, f);

  // Producción del periodo de las áreas origen que tienen producción.
  const producido = {};
  for (const x of listaProd) {
    if (!x.final || !esFecha(x.fecha) || x.fecha < desde || x.fecha > hasta) continue;
    for (const [area, id] of Object.entries(PRODUCCION_DE_AREA)) if (x.origen === id) producido[area] = (producido[area] || 0) + (x.cantidad || 0);
  }

  // Nodos de la izquierda (detectan): en el orden fijo.
  const nodosDetecta = DETECTAN.map(d => {
    const fil = act.filas.filter(r => r.detectaId === d.id);
    const desglose = {};
    for (const r of fil) if (r.cromadora) desglose[r.cromadora] = (desglose[r.cromadora] || 0) + r.und;
    return { id: d.id, nombre: d.nombre, total: fil.reduce((t, r) => t + r.und, 0), sinArchivo: !d.origenes.some(o => pnc.ORIGENES.some(x => x.id === o)), desglose: d.cromadora ? desglose : null };
  });

  // Nodos de la derecha (origen), de mayor a menor; los chicos van a "Otros".
  const porOrigen = new Map();
  for (const r of act.filas) {
    const o = porOrigen.get(r.origen) || { nombre: r.origen, total: 0, casa: 0 };
    o.total += r.und; if (r.casa) o.casa += r.und;
    porOrigen.set(r.origen, o);
  }
  const antPorOrigen = {};
  for (const r of prev.filas) antPorOrigen[r.origen] = (antPorOrigen[r.origen] || 0) + r.und;
  const colorDe = (nombre) => (nombre.startsWith('Sin asignar') || nombre === SIN_MOTIVO ? COLOR_SIN_ASIGNAR : (colores[nombre] || COLOR_RESTO));
  const origenes = [...porOrigen.values()].map(o => ({
    ...o, devueltas: o.total - o.casa, color: colorDe(o.nombre), ant: antPorOrigen[o.nombre] || 0,
    producido: producido[o.nombre] ?? null,
    pctProducido: producido[o.nombre] ? o.total / producido[o.nombre] * 100 : null,
  })).sort((a, b) => b.total - a.total);
  const umbralOtros = Number.isFinite(Number(umbral)) && Number(umbral) >= 0 ? Number(umbral) : UMBRAL_OTROS_POR_DEFECTO;

  // Todas las áreas origen posibles (para el filtro).
  const areasOrigen = [...new Set([...Object.keys(colores), AREA_CROMO, ...origenes.map(o => o.nombre)])]
    .sort((a, b) => a.localeCompare(b, 'es'));

  return {
    desde, hasta, anterior: ant, hoy,
    totales: totales(act.filas), totalesAnt: totales(prev.filas),
    excluidas: { fechaInvalida, sinCantidad: act.sinCantidad },
    nodosDetecta, origenes, umbralOtros,
    colores: { ...colores, sinAsignar: COLOR_SIN_ASIGNAR, resto: COLOR_RESTO },
    detalle: detalle(act.filas, prev.filas),
    areasDetecta: DETECTAN.map(d => ({ id: d.id, nombre: d.nombre })),
    areasOrigen,
  };
}

module.exports = {
  DETECTAN, ES_DETECTA, PREFIJOS_POR_DEFECTO, UMBRAL_OTROS_POR_DEFECTO, COLOR_SIN_ASIGNAR, COLOR_RESTO,
  partirMotivo, indicePrefijos, asignarAreaOrigen, semanaAnterior, periodoAnterior, flujo,
};
