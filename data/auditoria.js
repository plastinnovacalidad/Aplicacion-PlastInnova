const { getDb, esSqlServer } = require('../db/connection');
const { ahoraISO } = require('../utils/fechas');

// ======================== REGISTRO DE CAMBIOS (AUDITORÍA GLOBAL) ========================
// Bitácora única para todo el sistema (ver migración #8 en db/init.js).
// Antes de esto, cada módulo que quería guardar "quién cambió qué" tenía
// que crear su propia tabla (seguimiento_cambios, moldes_seguimiento_cambios,
// iso_historial_planes...). De ahora en adelante, cualquier ruta que cree,
// edite o elimine algo importante llama a registrarCambio() en vez de
// inventar una tabla nueva, y todo queda visible y filtrable en un solo
// lugar (pestaña "📜 Registro de Cambios" en Gestión).
//
// `entidad` es el nombre técnico de la tabla/concepto afectado (p. ej.
// 'defectos_iso', 'usuarios', 'garantias') — es la columna por la que se
// filtra. `modulo` agrupa varias entidades relacionadas para el filtro más
// general (p. ej. 'Catálogos' agrupa 'defectos_iso', 'areas_iso', etc.).
async function registrarCambio({ modulo, entidad, entidadId, accion, detalle, usuarioId, usuarioNombre }) {
  try {
    await getDb().run(
      `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [modulo, entidad, entidadId != null ? String(entidadId) : null, accion, detalle || null, usuarioId || null, usuarioNombre || null, ahoraISO()]
    );
  } catch (e) {
    // Un fallo al registrar la auditoría nunca debe tumbar la operación
    // real que la originó (crear/editar/eliminar ya se hizo con éxito) —
    // solo se deja constancia en consola para poder investigarlo después.
    console.error('⚠️ Error registrando cambio en auditoría:', e.message);
  }
}

function listarCambios(filtros = {}) {
  const condiciones = [];
  const params = [];
  if (filtros.modulo) { condiciones.push('rc.modulo = ?'); params.push(filtros.modulo); }
  if (filtros.entidad) { condiciones.push('rc.entidad = ?'); params.push(filtros.entidad); }
  if (filtros.accion) { condiciones.push('rc.accion = ?'); params.push(filtros.accion); }
  if (filtros.usuario) { condiciones.push('(rc.hecho_por_nombre LIKE ? OR u.nombre LIKE ?)'); params.push(`%${filtros.usuario}%`, `%${filtros.usuario}%`); }
  if (filtros.desde) {
    condiciones.push('rc.fecha >= ?');
    // FASE 2 (auditoría 17/12/2026): SQLite guarda UTC ISO terminado en Z; el
    // día local de Colombia (UTC-5) empieza a las 05:00 UTC. SQL Server guarda
    // hora local de Colombia, así que se compara contra la medianoche local.
    params.push(esSqlServer() ? `${filtros.desde} 00:00:00` : `${filtros.desde}T05:00:00.000Z`);
  }
  if (filtros.hasta) {
    condiciones.push('rc.fecha <= ?');
    if (esSqlServer()) {
      params.push(`${filtros.hasta} 23:59:59`);
    } else {
      let limite = `${filtros.hasta} 23:59:59`;
      const m = String(filtros.hasta).match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) {
        const siguiente = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1));
        limite = `${siguiente.toISOString().slice(0, 10)}T04:59:59.999Z`;
      }
      params.push(limite);
    }
  }
  if (filtros.q) { condiciones.push('(rc.detalle LIKE ? OR rc.entidad_id LIKE ?)'); params.push(`%${filtros.q}%`, `%${filtros.q}%`); }
  const where = condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : '';
  return getDb().all(
    `SELECT rc.*, COALESCE(rc.hecho_por_nombre, u.nombre, 'Sistema') as usuario_nombre
     FROM registro_cambios rc LEFT JOIN usuarios u ON rc.hecho_por = u.id
     ${where}
     ORDER BY rc.fecha DESC, rc.id DESC
     LIMIT 500`,
    params
  );
}

// Para llenar los filtros desplegables con solo los módulos/entidades que
// realmente tienen registros (en vez de una lista fija que se desactualiza).
function listarModulosYEntidades() {
  return getDb().all('SELECT DISTINCT modulo, entidad FROM registro_cambios ORDER BY modulo, entidad');
}

module.exports = { registrarCambio, listarCambios, listarModulosYEntidades };
