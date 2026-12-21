const { getDb } = require('../db/connection');

// ======================== GARANTÍAS PARA EL TABLERO DE CALIDAD ========================
// 09/12/2026 (pedido por Julio): el Tablero de calidad muestra las garantías
// APROBADAS (Garantía, Cambio y Devolución). Solo lectura y solo los campos
// que necesita: sin cliente, NIT, vendedor ni observaciones. Los cálculos
// están en utils/tableroCalidad.js (garantias y garantiasInicio).
function listarAprobadas() {
  return getDb().all(
    "SELECT fecha_reporte, fecha_reporte_iso, referencia, cantidad, problema, tipo_solicitud FROM garantias WHERE UPPER(estado) = 'APROBADA'");
}

module.exports = { listarAprobadas };
