const express = require('express');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const produccion = require('../utils/produccionDirecto');

const router = express.Router();

// ======================== PRODUCCIÓN ========================
// 05/12/2026, pedido por Julio: lo producido en planta, leído directamente de
// los 9 libros de rendimiento (sin Excel ni base de datos). Solo lectura.
// Reemplaza el nombre del módulo anterior "Producción por Fábrica", que se
// eliminó con sus tablas (MIGRACIÓN #79); no comparte nada con él.
//   produccion.consultar  -> consulta, análisis y % no conforme
//   produccion.actualizar -> además, "Actualizar datos"
// La pestaña "% No conforme" muestra datos de Productos no conformes, así que
// además pide permiso de ese módulo (pnc.consultar o pnc.actualizar).
// Ver utils/produccionDirecto.js.
const puedeEntrar = requerirPermisoAlternativo(['produccion.consultar', 'produccion.actualizar']);
const puedeActualizar = requerirPermiso('produccion.actualizar');
const puedeVerPnc = (u) => tienePermiso(u.rol_id, 'pnc.consultar') || tienePermiso(u.rol_id, 'pnc.actualizar');
const corto = (v, max) => String(v == null ? '' : v).slice(0, max).trim();
const filtros = (q) => ({
  q: corto(q.q, 60), origen: corto(q.origen, 60), linea: corto(q.linea, 100), operacion: corto(q.operacion, 100),
  desde: corto(q.desde, 10), hasta: corto(q.hasta, 10), pagina: corto(q.pagina, 6),
  filas: corto(q.filas, 12), columnas: corto(q.columnas, 12),
});

router.get('/produccion/estado', validarToken, puedeEntrar, (req, res) => {
  produccion.listo().catch(() => { /* el error queda por origen */ });
  res.json({ ...produccion.estado(), ...produccion.opciones(), puedeActualizar: tienePermiso(req.usuario.rol_id, 'produccion.actualizar'), puedeVerPnc: puedeVerPnc(req.usuario) });
});

router.get('/produccion/sugerencias', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ sugerencias: await produccion.sugerencias(corto(req.query.q, 60)) });
}));

router.get('/produccion/buscar', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ ...(await produccion.buscar(filtros(req.query))), estado: produccion.estado() });
}));

router.get('/produccion/analisis', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await produccion.analisis(filtros(req.query)));
}));

router.get('/produccion/tabla', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await produccion.tabla(filtros(req.query)));
}));

// % no conforme: PNC ÷ producido (cruza con Productos no conformes).
router.get('/produccion/no-conforme', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  if (!puedeVerPnc(req.usuario)) return res.status(403).json({ error: 'Para ver el % no conforme necesitas también permiso del módulo Productos no conformes.' });
  res.json(await produccion.noConforme(filtros(req.query)));
}));

router.post('/produccion/actualizar', validarToken, puedeActualizar, asyncHandler(async (req, res) => {
  const estado = await produccion.actualizar();
  res.json({ success: true, estado: { ...estado, ...produccion.opciones() } });
}));

module.exports = router;
