// ======================== LISTADO Y ESTADÍSTICAS DE MUESTREOS (VALORES Y CABLEADO) ========================
// 15/12/2026 (pedido por Julio): módulo nuevo en Electrónica que muestra
// solo los muestreos hechos desde Valores y Cableado (lotes con fila en
// valores_muestreo_lotes), con filtros por referencia y persona, tiempos
// (entre muestreos y por circuito revisado) y estadísticas de eficiencia.
//
// Tiempo de cada muestreo ("Ambas" opciones elegidas por Julio):
//   1. Si el muestreo tiene duracion_segundos (medido en pantalla desde
//      MIGRACIÓN #98), se usa ese tiempo real.
//   2. Si no lo tiene (históricos), se usa la diferencia de tiempo con el
//      muestreo anterior de la misma persona.
// El tiempo por circuito = tiempo / cantidad_muestreada (circuitos revisados).
const { getDb } = require('../db/connection');

function texto(valor, max = 200) {
  const s = String(valor == null ? '' : valor).trim().replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max) : s;
}

function fechaValida(valor) {
  const s = texto(valor, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parsearFecha(s) {
  if (!s) return null;
  const t = new Date(String(s).trim().replace(' ', 'T'));
  return Number.isNaN(t.getTime()) ? null : t;
}

function normalizar(v) {
  return texto(v, 200).toLocaleLowerCase('es-CO');
}

function sumar(filas, fn) {
  return filas.reduce((acc, f) => acc + (Number(fn(f)) || 0), 0);
}

// Trae todos los muestreos de Valores y Cableado en orden cronológico y
// calcula el intervalo con el muestreo anterior de la misma persona.
async function cargarMuestreosConTiempos() {
  const db = getDb();
  const filas = await db.all(
    `SELECT m.id_muestreo, m.id_lote, m.fecha_hora, m.analista, m.cantidad_muestreada,
            m.decision, m.no_conformes, m.criticidad, m.cantidad_lote, m.duracion_segundos,
            l.referencia, l.cantidad_total,
            v.referencia_superficie, v.origen, v.maquina, v.op, v.operario, v.fecha_entrega
       FROM iso_muestreos m
       JOIN iso_lotes l ON l.id_lote = m.id_lote
       JOIN valores_muestreo_lotes v ON v.id_lote = m.id_lote
      WHERE m.tipo = 'Final'
      ORDER BY m.fecha_hora ASC, m.id_muestreo ASC`
  );

  const ultimoPorPersona = new Map();
  for (const f of filas) {
    const analista = texto(f.analista, 200) || 'Sin nombre';
    const key = normalizar(analista);
    const t = parsearFecha(f.fecha_hora);
    const prev = ultimoPorPersona.get(key);
    f.analista = analista;
    f.referencia = texto(f.referencia, 100) || 'Sin referencia';
    f.origen = texto(f.origen, 30) || 'Manual';

    const realNum = Number(f.duracion_segundos);
    f.duracion_segundos = Number.isFinite(realNum) && realNum > 0 ? Math.round(realNum) : null;

    f.intervalo_segundos = (prev && t && prev.t && t.getTime() > prev.t.getTime())
      ? Math.round((t.getTime() - prev.t.getTime()) / 1000)
      : null;

    if (f.duracion_segundos != null) {
      f.tiempo_segundos = f.duracion_segundos;
      f.tiempo_origen = 'real';
    } else if (f.intervalo_segundos != null) {
      f.tiempo_segundos = f.intervalo_segundos;
      f.tiempo_origen = 'intervalo';
    } else {
      f.tiempo_segundos = null;
      f.tiempo_origen = null;
    }

    const circ = Number(f.cantidad_muestreada);
    f.segundos_por_circuito = (f.tiempo_segundos != null && Number.isFinite(circ) && circ > 0)
      ? f.tiempo_segundos / circ
      : null;

    if (t) ultimoPorPersona.set(key, { t });
  }
  return filas;
}

function aplicarFiltros(filas, { referencia, persona, desde, hasta }) {
  const refNorm = normalizar(referencia);
  const perNorm = normalizar(persona);
  const d = fechaValida(desde);
  const h = fechaValida(hasta);
  return filas.filter(f => {
    if (refNorm && normalizar(f.referencia) !== refNorm) return false;
    if (perNorm && normalizar(f.analista) !== perNorm) return false;
    const dia = String(f.fecha_hora || '').slice(0, 10);
    if (d && dia < d) return false;
    if (h && dia > h) return false;
    return true;
  });
}

function calcularResumen(filas) {
  const total = filas.length;
  const aceptados = filas.filter(f => f.decision === 'Aceptado').length;
  const rechazados = filas.filter(f => f.decision === 'Rechazado').length;
  const circuitos = sumar(filas, f => f.cantidad_muestreada);
  const conTiempo = filas.filter(f => f.tiempo_segundos != null);
  const conReal = filas.filter(f => f.duracion_segundos != null);
  const conIntervalo = filas.filter(f => f.intervalo_segundos != null);
  const sumaTiempo = sumar(conTiempo, f => f.tiempo_segundos);
  const circuitosConTiempo = sumar(conTiempo, f => f.cantidad_muestreada);
  const sumaTiempoReal = sumar(conReal, f => f.duracion_segundos);
  const circuitosConReal = sumar(conReal, f => f.cantidad_muestreada);

  return {
    total,
    aceptados,
    rechazados,
    eficiencia_pct: total ? (aceptados / total) * 100 : null,
    circuitos_revisados: circuitos,
    con_tiempo: conTiempo.length,
    con_duracion_real: conReal.length,
    no_conformes: sumar(filas, f => f.no_conformes),
    promedio_tiempo_segundos: conTiempo.length ? sumaTiempo / conTiempo.length : null,
    promedio_duracion_real_segundos: conReal.length ? sumaTiempoReal / conReal.length : null,
    promedio_intervalo_segundos: conIntervalo.length
      ? sumar(conIntervalo, f => f.intervalo_segundos) / conIntervalo.length
      : null,
    promedio_segundos_por_circuito: circuitosConTiempo ? sumaTiempo / circuitosConTiempo : null,
    promedio_segundos_por_circuito_real: circuitosConReal ? sumaTiempoReal / circuitosConReal : null,
  };
}

function agrupar(filas, campo) {
  const grupos = new Map();
  for (const f of filas) {
    const clave = f[campo] || 'Sin dato';
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(f);
  }
  return [...grupos.entries()]
    .map(([nombre, lista]) => ({ nombre, ...calcularResumen(lista) }))
    .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es-CO'));
}

function opcionesFiltro(filas) {
  const refs = new Set();
  const personas = new Set();
  for (const f of filas) {
    if (f.referencia) refs.add(f.referencia);
    if (f.analista) personas.add(f.analista);
  }
  const orden = (a, b) => a.localeCompare(b, 'es-CO', { numeric: true, sensitivity: 'base' });
  return {
    referencias: [...refs].sort(orden),
    personas: [...personas].sort(orden),
  };
}

// Devuelve todo lo que necesita la pantalla del módulo: listado paginado,
// opciones de filtro, resumen y comparativos por persona/referencia/origen.
async function panelMuestreos({ referencia, persona, desde, hasta, limit, offset } = {}) {
  const todas = await cargarMuestreosConTiempos();
  const filtros = opcionesFiltro(todas);
  const filtradas = aplicarFiltros(todas, { referencia, persona, desde, hasta });

  const lim = Math.min(1000, Math.max(1, parseInt(limit, 10) || 300));
  const off = Math.max(0, parseInt(offset, 10) || 0);
  const data = filtradas.slice().reverse().slice(off, off + lim);

  return {
    data,
    total: filtradas.length,
    limit: lim,
    offset: off,
    filtros,
    resumen: calcularResumen(filtradas),
    por_persona: agrupar(filtradas, 'analista'),
    por_referencia: agrupar(filtradas, 'referencia'),
    por_origen: agrupar(filtradas, 'origen'),
  };
}

module.exports = { panelMuestreos };
