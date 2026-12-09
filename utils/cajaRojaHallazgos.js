// ======================== CAJA ROJA: TENDENCIA Y "QUÉ CAMBIÓ" ========================
// Pedido por Julio (27/11/2026): que el reporte semanal se lea como lo leería
// un analista de calidad. Este archivo arma, a partir de los resúmenes que ya
// calcula data/cajaRoja.js:
//   - la tendencia de piezas de las últimas 8 semanas (lunes a domingo);
//   - el promedio de las semanas anteriores que sí tuvieron registros;
//   - frases cortas con lo que cambió frente a la semana anterior.
// Lo usan la pestaña "Reporte semanal" (GET /api/caja-roja/resumen) y el PDF
// (utils/pdfCajaRoja.js), para que la pantalla y el documento digan lo mismo.
// Solo hace cálculos: no lee ni escribe la base de datos.

const DIA_MS = 24 * 60 * 60 * 1000;
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const SEMANAS_TENDENCIA = 8;

const fechaUTC = (txt) => new Date(txt + 'T00:00:00Z');
const textoFecha = (d) => d.toISOString().slice(0, 10);
const sumarDias = (txt, n) => textoFecha(new Date(fechaUTC(txt).getTime() + n * DIA_MS));
const num = (n) => Number(n || 0).toLocaleString('es-CO');
const ddmm = (txt) => { const [, m, d] = txt.split('-'); return `${d}/${m}`; };

function pct(parte, total) {
  if (!total) return '0 %';
  const v = Math.abs((parte / total) * 100);
  return `${(v < 10 ? v.toFixed(1) : Math.round(v)).toString().replace('.', ',')} %`;
}

function semanaIso(txt) {
  const t = fechaUTC(txt);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const inicio = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - inicio) / DIA_MS + 1) / 7);
}

// Primer día del rango de la tendencia: 7 semanas antes del lunes pedido.
function inicioTendencia(desde) {
  return sumarDias(desde, -7 * (SEMANAS_TENDENCIA - 1));
}

// filasPorFecha: [{ fecha, piezas, registros }] de data/cajaRoja.piezasPorFecha.
// Devuelve 8 semanas, de la más antigua a la pedida (la última).
function armarTendencia(desde, filasPorFecha) {
  const ini = inicioTendencia(desde);
  return Array.from({ length: SEMANAS_TENDENCIA }, (_, k) => {
    const d = sumarDias(ini, 7 * k);
    const h = sumarDias(d, 6);
    let piezas = 0, registros = 0;
    for (const f of filasPorFecha) {
      if (f.fecha >= d && f.fecha <= h) { piezas += f.piezas; registros += f.registros; }
    }
    return { desde: d, hasta: h, semana: semanaIso(d), piezas, registros };
  });
}

// Promedio de piezas de hasta 4 semanas anteriores a la pedida, contando
// solo las que tuvieron registros (las semanas antes de que se empezara a
// usar Caja roja no deben bajar el promedio). null si no hay ninguna.
function promedioAnterior(tendencia) {
  if (!Array.isArray(tendencia) || tendencia.length < 2) return null;
  const previas = tendencia.slice(0, -1).slice(-4).filter(s => s.registros > 0);
  if (!previas.length) return null;
  const total = previas.reduce((s, x) => s + x.piezas, 0);
  return { piezas: Math.round(total / previas.length), semanas: previas.length };
}

function corto(texto, max) {
  const t = String(texto || '').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

function nombreRef(r) {
  return r.descripcion ? `${r.referencia} (${corto(r.descripcion, 40)})` : r.referencia;
}

// actual / anterior: resultados de data/cajaRoja.resumenRegistros.
// Devuelve [{ tipo: 'alerta' | 'mejora' | 'dato', texto }].
function calcularHallazgos({ actual, anterior, tendencia, area }) {
  const out = [];
  const t = actual.totales;
  const ta = (anterior && anterior.totales) || { piezas: 0, registros: 0 };

  if (!t.piezas) {
    out.push({ tipo: 'dato', texto: `No hubo registros de caja roja en esta semana${ta.piezas ? ` (la semana anterior fueron ${num(ta.piezas)} piezas)` : ''}.` });
    return out;
  }

  // 1) Total contra la semana anterior
  if (!ta.piezas) {
    out.push({ tipo: 'dato', texto: `Esta semana fueron ${num(t.piezas)} piezas a caja roja. La semana anterior no hubo registros para comparar.` });
  } else {
    const dif = t.piezas - ta.piezas;
    if (dif === 0) out.push({ tipo: 'dato', texto: `El total quedó igual que la semana anterior: ${num(t.piezas)} piezas.` });
    else out.push({
      tipo: dif > 0 ? 'alerta' : 'mejora',
      texto: `El total ${dif > 0 ? 'subió' : 'bajó'} de ${num(ta.piezas)} a ${num(t.piezas)} piezas (${dif > 0 ? '+' : '-'}${pct(dif, ta.piezas)}) frente a la semana anterior.`,
    });
  }

  // 2) Contra el promedio de las semanas anteriores
  const prom = promedioAnterior(tendencia);
  if (prom && prom.semanas >= 2 && prom.piezas > 0) {
    const p = ((t.piezas - prom.piezas) / prom.piezas) * 100;
    const base = `promedio de las ${prom.semanas} semanas anteriores (${num(prom.piezas)} piezas)`;
    if (Math.abs(p) < 10) out.push({ tipo: 'dato', texto: `La semana está en línea con el ${base}.` });
    else out.push({ tipo: p > 0 ? 'alerta' : 'mejora', texto: `La semana quedó ${pct(p, 100)} ${p > 0 ? 'por encima' : 'por debajo'} del ${base}.` });
  }

  // 3) Fábricas (solo cuando se ven todas)
  if (!area && anterior) {
    const ant = new Map((anterior.porArea || []).map(a => [a.area, a.piezas]));
    const filas = (actual.porArea || []).map(a => ({ area: a.area, cur: a.piezas, ant: ant.get(a.area) || 0 }));
    for (const [nombre, piezasAnt] of ant) if (!filas.some(f => f.area === nombre)) filas.push({ area: nombre, cur: 0, ant: piezasAnt });
    const comparables = filas.filter(f => f.ant > 0).map(f => ({ ...f, dif: f.cur - f.ant }));
    const sube = comparables.filter(f => f.dif > 0).sort((a, b) => b.dif - a.dif)[0];
    const baja = comparables.filter(f => f.dif < 0).sort((a, b) => a.dif - b.dif)[0];
    if (sube) out.push({ tipo: 'alerta', texto: `${sube.area} es la que más subió: de ${num(sube.ant)} a ${num(sube.cur)} piezas (+${pct(sube.dif, sube.ant)}).` });
    if (baja) out.push({ tipo: 'mejora', texto: `${baja.area} es la que más bajó: de ${num(baja.ant)} a ${num(baja.cur)} piezas (-${pct(baja.dif, baja.ant)}).` });
    if (ta.piezas) {
      filas.filter(f => f.cur > 0 && !f.ant).forEach(f => out.push({ tipo: 'dato', texto: `${f.area} registró ${num(f.cur)} piezas; la semana anterior no tuvo registros.` }));
    }
  }

  // 4) Referencias: la que más subió y las que aparecen por primera vez
  const refs = actual.porReferencia || [];
  if (anterior && ta.piezas) {
    const ant = new Map((anterior.porReferencia || []).map(r => [r.referencia, r.piezas]));
    const sube = refs.filter(r => ant.get(r.referencia) > 0 && r.piezas > ant.get(r.referencia))
      .map(r => ({ r, a: ant.get(r.referencia), dif: r.piezas - ant.get(r.referencia) }))
      .sort((x, y) => y.dif - x.dif)[0];
    if (sube) out.push({ tipo: 'alerta', texto: `${nombreRef(sube.r)} pasó de ${num(sube.a)} a ${num(sube.r.piezas)} piezas (+${pct(sube.dif, sube.a)}). Es la referencia que más subió.` });
    const nuevas = refs.filter(r => !ant.has(r.referencia)).sort((x, y) => y.piezas - x.piezas);
    if (nuevas.length === 1) out.push({ tipo: 'alerta', texto: `${nombreRef(nuevas[0])} llegó a caja roja con ${num(nuevas[0].piezas)} piezas y la semana anterior no tenía registros.` });
    else if (nuevas.length > 1) out.push({ tipo: 'alerta', texto: `${nuevas.length} referencias no tenían registros la semana anterior. La de más piezas es ${nombreRef(nuevas[0])} con ${num(nuevas[0].piezas)}.` });
  }

  // 5) Concentración (Pareto)
  if (refs.length > 3) {
    const orden = [...refs].sort((x, y) => y.piezas - x.piezas);
    const top3 = orden.slice(0, 3).reduce((s, r) => s + r.piezas, 0);
    let acum = 0, n80 = 0;
    for (const r of orden) { acum += r.piezas; n80++; if (acum >= t.piezas * 0.8) break; }
    out.push({ tipo: 'dato', texto: `Las 3 referencias con más piezas suman ${pct(top3, t.piezas)} del total; ${n80} de ${refs.length} referencias explican el 80 %.` });
  }

  // 6) Día pico
  const porDia = new Map();
  for (const f of actual.porFechaArea || []) {
    const fecha = f.fecha instanceof Date ? textoFecha(f.fecha) : String(f.fecha).slice(0, 10);
    porDia.set(fecha, (porDia.get(fecha) || 0) + f.piezas);
  }
  const pico = [...porDia.entries()].sort((a, b) => b[1] - a[1])[0];
  if (pico && porDia.size > 1) {
    out.push({ tipo: 'dato', texto: `El día con más piezas fue el ${DIAS[fechaUTC(pico[0]).getUTCDay()].toLowerCase()} ${ddmm(pico[0])}: ${num(pico[1])} piezas (${pct(pico[1], t.piezas)} de la semana).` });
  }

  return out;
}

module.exports = { SEMANAS_TENDENCIA, inicioTendencia, armarTendencia, promedioAnterior, calcularHallazgos };
