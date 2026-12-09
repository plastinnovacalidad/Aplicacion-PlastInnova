const express = require('express');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const inventario = require('../utils/inventarioDirecto');

const router = express.Router();

// ======================== INVENTARIO DE ALMACENES ========================
// 03/12/2026, pedido por Julio: inventario del Almacén 3 y del Almacén 15
// leído directamente de sus libros (sin Power Query ni Excel). Solo lectura.
//   inventario.consultar  -> buscar
//   inventario.actualizar -> además, "Actualizar datos"
// Ver utils/inventarioDirecto.js.
const puedeEntrar = requerirPermisoAlternativo(['inventario.consultar', 'inventario.actualizar']);
const puedeActualizar = requerirPermiso('inventario.actualizar');
const texto = (v, max) => String(v == null ? '' : v).slice(0, max);

// La primera vez dispara la lectura por detrás para que la búsqueda esté lista.
router.get('/inventario/estado', validarToken, puedeEntrar, (req, res) => {
  inventario.listo().catch(() => { /* el error queda por almacén */ });
  res.json({ ...inventario.estado(), puedeActualizar: tienePermiso(req.usuario.rol_id, 'inventario.actualizar') });
});

router.get('/inventario/sugerencias', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ sugerencias: await inventario.sugerencias(texto(req.query.q, 60)) });
}));

router.get('/inventario/buscar', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const q = texto(req.query.q, 60).trim();
  const categoria = texto(req.query.categoria, 80).trim();
  const color = texto(req.query.color, 10).trim().toUpperCase();
  if (!q && !categoria && !color) return res.status(400).json({ error: 'Escribe una familia o un código, o elige un componente o un color' });
  const r = await inventario.buscar({ q, categoria, color });
  res.json({ q, ...r, estado: inventario.estado() });
}));

// "Actualizar datos": vuelve a leer solo el libro que cambió.
router.post('/inventario/actualizar', validarToken, puedeActualizar, asyncHandler(async (req, res) => {
  const estado = await inventario.actualizar();
  res.json({ success: true, estado });
}));

module.exports = router;
