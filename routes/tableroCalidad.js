const express = require('express');

const { validarToken, requerirPermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const tablero = require('../utils/tableroCalidad');
const metasData = require('../data/tableroCalidadMetas');
const garantiasData = require('../data/tableroCalidadGarantias');
const flujoRechazos = require('../utils/flujoRechazos');
const prefijosData = require('../data/flujoRechazosPrefijos');
const { tienePermiso } = require('../middleware/auth');

const router = express.Router();

// ======================== TABLERO DE CALIDAD (PNC × PRODUCCIÓN) ========================
// 09/12/2026, pedido por Julio: cruce de Productos no conformes con
// Producción (por área y línea, color, motivos, tendencia y lotes). Solo
// lectura: usa los mismos datos en memoria de esos dos módulos.
//   tablero_calidad.ver -> todo el tablero (incluye "Actualizar datos", que
//                          solo vuelve a leer los archivos).
//   (09/12/2026) Incluye las garantías aprobadas (solo totales y problemas
//   más frecuentes en el Resumen; sin datos del cliente) con el mismo permiso de ver.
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

// 14/12/2026: se quitó la ruta /tablero-calidad/garantias (era de la pestaña
// Garantías). Las garantías solo van en el Resumen (/tablero-calidad/inicio).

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

// ======================== FLUJO DE RECHAZOS (14/12/2026, MIGRACIÓN #96) ========================
// Qué área detectó cada rechazo y a qué área origen le corresponde (Sankey).
// Ver utils/flujoRechazos.js. Verlo pide tablero_calidad.ver; editar la
// tabla de prefijos pide además tablero_calidad.prefijos.
const puedePrefijos = requerirPermiso('tablero_calidad.prefijos');
const lista = (v, max, largo) => String(v || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, max).map(x => x.slice(0, largo));
const filtrosFlujo = (q) => ({
  desde: corto(q.desde, 10), hasta: corto(q.hasta, 10),
  detecta: lista(q.detecta, 10, 10), origen: lista(q.origen, 60, 80),
});
async function calcularFlujo(q) {
  const { prefijos, umbral } = await prefijosData.listar();
  return flujoRechazos.flujo(filtrosFlujo(q), prefijos, umbral);
}

router.get('/tablero-calidad/flujo', validarToken, puede, asyncHandler(async (req, res) => {
  res.json({ ...(await calcularFlujo(req.query)), puedeEditarPrefijos: tienePermiso(req.usuario.rol_id, 'tablero_calidad.prefijos') });
}));

// Excel con la tabla de problemas y los flujos del periodo (mismos filtros).
router.get('/tablero-calidad/flujo/excel', validarToken, puede, asyncHandler(async (req, res) => {
  const ExcelJS = require('exceljs');
  const r = await calcularFlujo(req.query);
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Plast Innova - Tablero de calidad';
  const f = (iso) => { const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; };
  // Problemas: por código y área origen, con quién lo detectó.
  const prob = new Map();
  for (const x of r.detalle) {
    const k = `${x.codigo || x.nombre}|${x.origen}`;
    const p = prob.get(k) || { codigo: x.codigo, nombre: x.nombre, origen: x.origen, und: 0, ant: 0, detectan: {} };
    p.und += x.und; p.ant += x.ant; if (!p.nombre && x.nombre) p.nombre = x.nombre;
    if (x.und) p.detectan[x.detecta] = (p.detectan[x.detecta] || 0) + x.und;
    prob.set(k, p);
  }
  const h1 = libro.addWorksheet('Problemas');
  h1.columns = [
    { header: 'Código', key: 'codigo', width: 10 }, { header: 'Problema', key: 'nombre', width: 34 },
    { header: 'Área origen', key: 'origen', width: 24 }, { header: 'Quién lo detectó', key: 'detectan', width: 40 },
    { header: 'Unidades', key: 'und', width: 12 }, { header: 'Periodo anterior', key: 'ant', width: 16 }, { header: 'Variación %', key: 'var', width: 13 },
  ];
  [...prob.values()].filter(p => p.und > 0).sort((a, b) => b.und - a.und).forEach(p => h1.addRow({
    codigo: p.codigo || '—', nombre: p.nombre || '', origen: p.origen,
    detectan: Object.entries(p.detectan).sort((a, b) => b[1] - a[1]).map(([n, u]) => `${n} ${u}`).join(' · '),
    und: p.und, ant: p.ant, var: p.ant ? Math.round((p.und - p.ant) / p.ant * 1000) / 10 : (p.und ? 'nuevo' : ''),
  }));
  const h2 = libro.addWorksheet('Flujos');
  h2.columns = [{ header: 'Detecta', key: 'detecta', width: 16 }, { header: 'Área origen', key: 'origen', width: 24 },
    { header: 'Detectado en casa', key: 'casa', width: 18 }, { header: 'Unidades', key: 'und', width: 12 }, { header: 'Periodo anterior', key: 'ant', width: 16 }];
  const flu = new Map();
  for (const x of r.detalle) {
    const k = `${x.detecta}|${x.origen}`;
    const g = flu.get(k) || { detecta: x.detecta, origen: x.origen, casa: x.casa ? 'Sí' : 'No', und: 0, ant: 0 };
    g.und += x.und; g.ant += x.ant; flu.set(k, g);
  }
  [...flu.values()].filter(g => g.und > 0).sort((a, b) => b.und - a.und).forEach(g => h2.addRow(g));
  for (const h of [h1, h2]) { h.getRow(1).font = { bold: true }; h.views = [{ state: 'frozen', ySplit: 1 }]; }
  libro.addWorksheet('Periodo').addRows([['Desde', f(r.desde)], ['Hasta', f(r.hasta)], ['Comparado con', `${f(r.anterior.desde)} – ${f(r.anterior.hasta)}`],
    ['Total rechazado', r.totales.total], ['Devueltas por otras áreas', r.totales.devueltas], ['Detectadas en casa', r.totales.casa]]);
  const buf = await libro.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="flujo_rechazos_${r.desde}_${r.hasta}.xlsx"`);
  res.send(Buffer.from(buf));
}));

router.get('/tablero-calidad/flujo/prefijos', validarToken, puede, asyncHandler(async (req, res) => {
  res.json({ ...(await prefijosData.listar()), puedeEditar: tienePermiso(req.usuario.rol_id, 'tablero_calidad.prefijos'), detectaEspecial: flujoRechazos.ES_DETECTA });
}));

router.put('/tablero-calidad/flujo/prefijos', validarToken, puede, puedePrefijos, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const r = await prefijosData.guardar(b.prefijos, b.umbral, { id: req.usuario.id, nombre: req.usuario.nombre || req.usuario.usuario });
  res.json({ success: true, ...r });
}));

module.exports = router;
