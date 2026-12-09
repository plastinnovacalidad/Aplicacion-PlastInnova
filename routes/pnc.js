const express = require('express');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const pnc = require('../utils/pncDirecto');

const router = express.Router();

// ======================== PRODUCTOS NO CONFORMES (PNC) ========================
// 04/12/2026, pedido por Julio: PNC de 8 archivos de calidad (Fábricas 1-3,
// Locales, Internacional, Inyección, Cableado y Superficie) leídos
// directamente, sin Excel ni base de datos. Solo lectura.
//   pnc.consultar  -> consulta y análisis
//   pnc.actualizar -> además, "Actualizar datos"
// Ver utils/pncDirecto.js.
const puedeEntrar = requerirPermisoAlternativo(['pnc.consultar', 'pnc.actualizar']);
const puedeActualizar = requerirPermiso('pnc.actualizar');
const corto = (v, max) => String(v == null ? '' : v).slice(0, max).trim();
const filtros = (q) => ({
  q: corto(q.q, 60), origen: corto(q.origen, 60), motivo: corto(q.motivo, 150),
  proceso: corto(q.proceso, 100), linea: corto(q.linea, 100), lado: corto(q.lado, 10),
  desde: corto(q.desde, 10), hasta: corto(q.hasta, 10), pagina: corto(q.pagina, 6),
  metrica: corto(q.metrica, 10), filas: corto(q.filas, 12), columnas: corto(q.columnas, 12),
});

// La primera vez dispara la lectura por detrás para que la consulta esté lista.
router.get('/pnc/estado', validarToken, puedeEntrar, (req, res) => {
  pnc.listo().catch(() => { /* el error queda por origen */ });
  res.json({ ...pnc.estado(), ...pnc.opciones(), puedeActualizar: tienePermiso(req.usuario.rol_id, 'pnc.actualizar') });
});

router.get('/pnc/sugerencias', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ sugerencias: await pnc.sugerencias(corto(req.query.q, 60)) });
}));

router.get('/pnc/buscar', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({ ...(await pnc.buscar(filtros(req.query))), estado: pnc.estado() });
}));

// Resumen y rankings (origen, motivo, referencia, proceso, línea y lote).
router.get('/pnc/analisis', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await pnc.analisis(filtros(req.query)));
}));

// Tabla dinámica: filas = una dimensión, columnas = ninguna, origen o mes.
router.get('/pnc/tabla', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await pnc.tabla(filtros(req.query)));
}));

// "Actualizar datos": vuelve a leer solo los archivos que cambiaron.
router.post('/pnc/actualizar', validarToken, puedeActualizar, asyncHandler(async (req, res) => {
  const estado = await pnc.actualizar();
  res.json({ success: true, estado: { ...estado, ...pnc.opciones() } });
}));

module.exports = router;
