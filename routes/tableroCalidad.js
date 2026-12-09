const express = require('express');

const { validarToken, requerirPermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const tablero = require('../utils/tableroCalidad');
const metasData = require('../data/tableroCalidadMetas');
const garantiasData = require('../data/tableroCalidadGarantias');

const router = express.Router();

// ======================== TABLERO DE CALIDAD (PNC × PRODUCCIÓN) ========================
// 09/12/2026, pedido por Julio: cruce de Productos no conformes con
// Producción (por área y línea, color, motivos, tendencia y lotes). Solo
// lectura: usa los mismos datos en memoria de esos dos módulos.
//   tablero_calidad.ver -> todo el tablero (incluye "Actualizar datos", que
//                          solo vuelve a leer los archivos).
//   (09/12/2026) Incluye las garantías aprobadas (solo totales, referencias
//   y problemas; sin datos del cliente) con el mismo permiso de ver.
//   tablero_calidad.metas -> además, cambiar las metas de % no conforme
//                          (MIGRACIÓN #90). Verlas solo pide tablero_calidad.ver.
// Ver utils/tableroCalidad.js.
const puede = requerirPermiso('tablero_calidad.ver');
const puedeMetas = requerirPermiso('tablero_calidad.metas');
const corto = (v, max) => String(v == null ? '' : v).slice(0, max).trim();
const filtros = (q) => ({
  desde: corto(q.desde, 10), hasta: corto(q.hasta, 10), area: corto(q.area, 10),
  color: corto(q.color, 60), q: corto(q.q, 60),
});

router.get('/tablero-calidad/estado', validarToken, puede, asyncHandler(async (req, res) => {
  res.json(await tablero.estado());
}));

router.get('/tablero-calidad/resumen', validarToken, puede, asyncHandler(async (req, res) => {
  res.json(await tablero.resumen(filtros(req.query)));
}));

// 09/12/2026: pestaña "Resumen" (inicio del tablero, estilo Power BI).
router.get('/tablero-calidad/inicio', validarToken, puede, asyncHandler(async (req, res) => {
  const [{ metas }, garantias] = await Promise.all([metasData.listarMetas(), garantiasData.listarAprobadas()]);
  res.json(await tablero.inicio(filtros(req.query), metas, garantias));
}));

// 09/12/2026: pestaña "Ranking" (referencias, colores, motivos y lotes).
router.get('/tablero-calidad/ranking', validarToken, puede, asyncHandler(async (req, res) => {
  res.json(await tablero.ranking(filtros(req.query), corto(req.query.criterio, 10)));
}));

// 09/12/2026: pestaña "Garantías" (garantías aprobadas).
router.get('/tablero-calidad/garantias', validarToken, puede, asyncHandler(async (req, res) => {
  res.json(tablero.garantias(await garantiasData.listarAprobadas(), filtros(req.query)));
}));

// 09/12/2026 (MIGRACIÓN #90): metas fijas de % no conforme.
router.get('/tablero-calidad/metas', validarToken, puede, asyncHandler(async (req, res) => {
  const r = await metasData.listarMetas();
  res.json({ ...r, areas: tablero.AREAS.filter(a => a.pnc).map(a => ({ id: a.id, nombre: a.nombre })) });
}));

router.put('/tablero-calidad/metas', validarToken, puede, puedeMetas, asyncHandler(async (req, res) => {
  const cuerpo = req.body && typeof req.body.metas === 'object' && req.body.metas ? req.body.metas : null;
  if (!cuerpo) return res.status(400).json({ error: 'No llegaron las metas.' });
  const r = await metasData.guardarMetas(cuerpo, tablero.AREAS, { id: req.usuario.id, nombre: req.usuario.nombre || req.usuario.usuario });
  res.json({ success: true, ...r });
}));

router.get('/tablero-calidad/lotes', validarToken, puede, asyncHandler(async (req, res) => {
  res.json(await tablero.lotes(filtros(req.query)));
}));

router.get('/tablero-calidad/lote', validarToken, puede, asyncHandler(async (req, res) => {
  const d = await tablero.detalleLote(corto(req.query.lote, 60));
  if (!d) return res.status(404).json({ error: 'No se encontró ese lote en producción.' });
  res.json(d);
}));

router.post('/tablero-calidad/actualizar', validarToken, puede, asyncHandler(async (req, res) => {
  res.json({ success: true, estado: await tablero.actualizar() });
}));

module.exports = router;
