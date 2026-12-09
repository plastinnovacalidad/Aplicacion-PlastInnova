const express = require('express');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const lotesDirecto = require('../utils/lotesDirecto');

const router = express.Router();

// ======================== CONSULTA DE LOTES ========================
// 03/12/2026, pedido por Julio: lee directamente los libros de producción
// de la NAS (sin Excel ni Lotes General.xlsx), con Fábrica 2 y la columna
// Origen. Es la única versión del módulo (la de Lotes General + Excel se
// retiró el 03/12/2026).
//   lotes.consultar  -> buscar
//   lotes.actualizar -> además, "Actualizar datos"
// Ver utils/lotesDirecto.js.
const puedeEntrar = requerirPermisoAlternativo(['lotes.consultar', 'lotes.actualizar']);
const puedeActualizar = requerirPermiso('lotes.actualizar');

// La primera vez dispara la lectura por detrás para que la búsqueda esté lista.
router.get('/consulta-lotes-directo/estado', validarToken, puedeEntrar, (req, res) => {
  lotesDirecto.listo().catch(() => { /* el error queda por origen */ });
  res.json({ ...lotesDirecto.estado(), puedeActualizar: tienePermiso(req.usuario.rol_id, 'lotes.actualizar') });
});

router.get('/consulta-lotes-directo/sugerencias', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ sugerencias: await lotesDirecto.sugerencias(String(req.query.q || '').slice(0, 60)) });
}));

router.get('/consulta-lotes-directo/buscar', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const lote = lotesDirecto.clave(String(req.query.lote || '').slice(0, 60));
  if (!lote) return res.status(400).json({ error: 'Escribe el lote' });
  const r = await lotesDirecto.buscar(lote);
  res.json({ lote, columnas: r.columnas, filas: r.filas, estado: lotesDirecto.estado() });
}));

// "Actualizar datos": vuelve a leer solo los libros que cambiaron (segundos).
router.post('/consulta-lotes-directo/actualizar', validarToken, puedeActualizar, asyncHandler(async (req, res) => {
  const estado = await lotesDirecto.actualizar();
  res.json({ success: true, estado });
}));

module.exports = router;
