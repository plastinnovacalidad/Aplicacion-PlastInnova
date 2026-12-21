const { getDb, enTransaccion } = require('../db/connection');
const { ahoraISO } = require('../utils/fechas');
const { registrarCambio } = require('./auditoria');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111

// ======================== METAS DEL TABLERO DE CALIDAD ========================
// 09/12/2026 (pedido por Julio, MIGRACIÓN #90): metas fijas de % no conforme,
// una general y una por área con archivo de PNC. Meta vacía (NULL) = sin
// meta: el tablero usa el promedio de los últimos 12 meses. Las cambia solo
// quien tenga 'tablero_calidad.metas' (ver routes/tableroCalidad.js).

// Claves válidas: 'general' y las áreas que tienen archivo de PNC
// (Fábrica 4 no tiene, así que no lleva meta).
function clavesValidas(areas) {
  return ['general', ...areas.filter(a => a.pnc).map(a => a.id)];
}

// MIGRACIÓN #110: en esta tabla también vive el umbral de "Otros" del flujo
// de rechazos (clave 'flujo_umbral_otros', ver data/flujoRechazosPrefijos.js);
// las claves 'flujo_*' no son metas y no se listan aquí.
async function listarMetas() {
  const filas = (await getDb().all('SELECT clave, meta, actualizado_en, actualizado_por FROM tablero_calidad_metas'))
    .filter(f => !String(f.clave).startsWith('flujo_'));
  const metas = {};
  let ultimo = null;
  for (const f of filas) {
    if (f.meta != null && Number.isFinite(Number(f.meta))) metas[f.clave] = Number(f.meta);
    if (f.actualizado_en && (!ultimo || String(f.actualizado_en) > String(ultimo.en))) ultimo = { en: f.actualizado_en, por: f.actualizado_por || null };
  }
  return { metas, actualizado: ultimo };
}

// nuevas: { clave: número | null }. Solo se guardan las que cambiaron.
async function guardarMetas(nuevas, areas, usuario) {
  const validas = clavesValidas(areas);
  const nombre = (k) => (k === 'general' ? 'General' : (areas.find(a => a.id === k) || {}).nombre || k);
  const limpias = {};
  for (const k of validas) {
    if (!(k in nuevas)) continue;
    const v = nuevas[k];
    if (v === null || v === '' || v === undefined) { limpias[k] = null; continue; }
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      const e = new Error(`La meta de ${nombre(k)} debe ser un % mayor que 0 y hasta 100.`); e.status = 400; throw e;
    }
    limpias[k] = Math.round(n * 100) / 100;
  }
  const ahora = ahoraISO();
  const quien = (usuario && usuario.nombre) || null;
  const cambios = await enTransaccion(async (db) => {
    const actuales = new Map((await db.all('SELECT clave, meta FROM tablero_calidad_metas')).map(f => [f.clave, f.meta == null ? null : Number(f.meta)]));
    const lista = [];
    for (const [k, v] of Object.entries(limpias)) {
      const antes = actuales.has(k) ? actuales.get(k) : null;
      if (antes === v) continue;
      if (actuales.has(k)) await db.run('UPDATE tablero_calidad_metas SET meta = ?, actualizado_en = ?, actualizado_por = ? WHERE clave = ?', [v, ahora, quien, k]);
      else await db.run('INSERT INTO tablero_calidad_metas (clave, meta, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?)', [k, v, ahora, quien]);
      await completarIds('tablero_calidad_metas', k, db); // MIGRACIÓN #111: area_id de la meta
      lista.push({ k, antes, v });
    }
    return lista;
  });
  if (cambios.length) {
    const t = (x) => (x == null ? 'sin meta' : `${String(x).replace('.', ',')} %`);
    await registrarCambio({
      modulo: 'Tablero de calidad', entidad: 'tablero_calidad_metas', entidadId: 'metas', accion: 'Edición',
      detalle: 'Metas de % no conforme: ' + cambios.map(c => `${nombre(c.k)} ${t(c.antes)} → ${t(c.v)}`).join('; '),
      usuarioId: usuario ? usuario.id : null,
      usuarioNombre: quien,
    });
  }
  return { cambios: cambios.length, ...(await listarMetas()) };
}

module.exports = { listarMetas, guardarMetas, clavesValidas };
