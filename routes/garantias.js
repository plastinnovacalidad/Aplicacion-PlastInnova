const express = require('express');
const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { enTransaccion } = require('../db/connection');
const garData = require('../data/garantias');
const { registrarCambio } = require('../data/auditoria');
const { escribirCsvGarantias } = require('../utils/csvGarantias');
const multer = require('multer');
const { DB_PATH } = require('../settings/paths');
const { getDb, esSqlServer } = require('../db/connection');
const importarApp = require('../utils/importarGarantiasApp');
// 09/12/2026: "Reporte Garantias.xlsx" en Estadísticas se actualiza solo
// después de crear, editar, eliminar o importar garantías.
const reporteGarantias = require('../utils/reporteGarantias');

const router = express.Router();

// ======================== MÓDULO DE GARANTÍAS ========================
router.get('/clientes/buscar', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.crear', 'garantias.editar']), asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json([]);
  const clientes = await garData.buscarClientes(q);
  res.json(clientes);
}));

router.get('/referencias-pt/buscar', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.crear', 'garantias.editar']), asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json([]);
  const refs = await garData.buscarReferenciasPt(q);
  res.json(refs);
}));

router.get('/siguiente-garantia', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.crear']), asyncHandler(async (req, res) => {
  const siguiente = await garData.obtenerSiguienteNumeroGarantia();
  res.json({ siguiente });
}));

// ======================== CATÁLOGO DE CAUSALES (TIPIFICACIÓN) ========================
router.get('/garantias/problemas/buscar', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.crear', 'garantias.editar']), asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  res.json(await garData.buscarProblemasCatalogo(q));
}));

// Listado completo (incluye inactivos) y edición: para la pestaña de
// administración de catálogos, no para el autocompletar al registrar una
// garantía (ese usa /garantias/problemas/buscar, que solo trae 'Activo').
router.get('/garantias/problemas', validarToken, requerirPermiso('catalogos.gestionar'), asyncHandler(async (req, res) => {
  res.json(await garData.listarProblemasCatalogo());
}));

router.post('/garantias/problemas', validarToken, requerirPermiso('catalogos.gestionar'), asyncHandler(async (req, res) => {
  const codigo = (req.body.codigo || '').trim();
  const descripcion = (req.body.descripcion || '').trim();
  if (!codigo || !descripcion) return res.status(400).json({ error: 'Código y descripción son obligatorios' });
  try {
    const result = await garData.crearProblemaCatalogo(codigo, descripcion);
    await registrarCambio({
      modulo: 'Catálogos', entidad: 'causales_garantias', entidadId: result.lastID, accion: 'Creación',
      detalle: `Causal "${codigo}" (${descripcion}) creada.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true, id: result.lastID });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: `El código "${codigo}" ya existe en el catálogo` });
    throw e;
  }
}));

router.put('/garantias/problemas/:id', validarToken, requerirPermiso('catalogos.gestionar'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const codigo = (req.body.codigo || '').trim();
  const descripcion = (req.body.descripcion || '').trim();
  const estado = req.body.estado === 'Inactivo' ? 'Inactivo' : 'Activo';
  if (!codigo || !descripcion) return res.status(400).json({ error: 'Código y descripción son obligatorios' });
  try {
    await garData.actualizarProblemaCatalogo(id, codigo, descripcion, estado);
    await registrarCambio({
      modulo: 'Catálogos', entidad: 'causales_garantias', entidadId: id, accion: 'Edición',
      detalle: `Causal "${codigo}" (${descripcion}) editada. Estado: ${estado}.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: `El código "${codigo}" ya existe en el catálogo` });
    throw e;
  }
}));

router.delete('/garantias/problemas/:id', validarToken, requerirPermiso('catalogos.gestionar'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const problema = await garData.listarProblemasCatalogo().then(lista => lista.find(p => p.id === id));

  const uso = await garData.contarGarantiasDeProblema(id);
  if (uso.total > 0) {
    return res.status(409).json({
      error: `No se puede eliminar: hay ${uso.total} garantía(s) con esta causal. Desactívala en vez de eliminarla, para no perder esa relación en el historial.`
    });
  }

  await garData.eliminarProblemaCatalogo(id);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'causales_garantias', entidadId: id, accion: 'Eliminación',
    detalle: `Causal "${problema ? problema.codigo : id}" eliminada.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

// 'garantias.dashboard' también da acceso a esta lista: sin esto, alguien
// con permiso solo para ver el tablero analítico (sin 'garantias.ver')
// vería la pantalla del dashboard pero la carga de datos le fallaría con
// "sin permiso", porque es este mismo endpoint el que la alimenta.
// 04/12/2026: también con editar o eliminar (para corregir o borrar una
// garantía hay que poder verla en la lista de Cargar garantías).
router.get('/garantias', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.dashboard', 'garantias.editar', 'garantias.eliminar']), asyncHandler(async (req, res) => {
  // Rendimiento (Fase 1, auditoría 10/12/2026): el Tablero pide esta lista
  // completa cada 60 s (hoy ~2,4 MB). Con "no-cache" el navegador la guarda
  // y revalida con el ETag que agrega Express: si nada cambió responde 304
  // y no se vuelven a bajar los 2,4 MB. La respuesta es privada (lleva
  // token), por eso no se permite que la guarde un caché compartido.
  res.set('Cache-Control', 'private, no-cache');
  const garantias = await garData.listarGarantias();
  res.json(garantias);
}));

// Botón "Actualizar archivo CSV" del Tablero de Garantías (pedido por Julio,
// 17/11/2026): escribe todas las garantías en garantias.csv en la carpeta de
// Estadísticas (ver utils/csvGarantias.js), sobrescribiendo el anterior, para
// hacer reportes en Excel. Mismo permiso que ver el tablero.
router.post('/garantias/exportar-csv', validarToken, requerirPermisoAlternativo(['garantias.ver', 'garantias.dashboard']), asyncHandler(async (req, res) => {
  const garantias = await garData.listarGarantias();
  const resultado = escribirCsvGarantias(garantias);
  console.log(`📄 garantias.csv actualizado por ${req.usuario.nombre}: ${resultado.filas} filas → ${resultado.ruta}`);
  res.json({ success: true, ...resultado });
}));

router.post('/garantias', validarToken, requerirPermiso('garantias.crear'), asyncHandler(async (req, res) => {
  const {
    fecha_reporte, nit_cliente, cliente, ciudad,
    responsable, vendedor_distribuidor, remision,
    tipo_solicitud, estado, fecha_revision,
    quien_aprobo_rechazo, observaciones_general, items,
    referencia, cantidad, lote_fecha, problema, observaciones
  } = req.body;

  if (!nit_cliente) {
    return res.status(400).json({ error: 'NIT del cliente es obligatorio' });
  }

  const listaItems = items && Array.isArray(items) && items.length > 0
    ? items
    : [{ referencia, cantidad, lote_fecha, problema, observaciones }];

  if (listaItems.length === 0 || !listaItems[0].referencia) {
    return res.status(400).json({ error: 'Debe agregar al menos una referencia de producto' });
  }

  const usuarioLogeado = req.usuario.nombre || req.usuario.usuario || 'Sistema';
  const fechaRep = fecha_reporte || new Date().toISOString().split('T')[0];
  const fechaRev = fecha_revision || new Date().toISOString().split('T')[0];

  // Todo en una sola transacción: si al crear el registro 3 de 5 algo
  // falla, se deshacen también los 2 que ya se habían guardado, en vez de
  // dejar la remisión a medias con un número de garantía incompleto. Además,
  // al calcular "el siguiente número" dentro de la misma transacción, dos
  // personas guardando garantías al mismo tiempo ya no pueden terminar con
  // el mismo número.
  const { numGarantia, insertedIds } = await enTransaccion(async () => {
    const numGarantia = await garData.obtenerSiguienteNumeroGarantia();
    const insertedIds = [];

    for (const item of listaItems) {
      if (!item.referencia) continue;

      const result = await garData.crearGarantia(
        numGarantia, fechaRep, responsable, vendedor_distribuidor, cliente, nit_cliente,
        ciudad, remision, item, tipo_solicitud, observaciones_general, fechaRev, estado,
        quien_aprobo_rechazo || usuarioLogeado
      );
      insertedIds.push({ id: result.lastID, no_garantia: numGarantia });
    }
    return { numGarantia, insertedIds };
  });

  await registrarCambio({
    modulo: 'Garantías', entidad: 'garantias', entidadId: numGarantia, accion: 'Creación',
    detalle: `Garantía ${numGarantia} creada para "${cliente || nit_cliente}" (${insertedIds.length} ítem(s)).`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  reporteGarantias.programar();
  res.json({ success: true, count: insertedIds.length, registros: insertedIds });
}));

router.put('/garantias/:id', validarToken, requerirPermiso('garantias.editar'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const {
    estado, tipo_solicitud, cantidad, referencia, lote_fecha,
    problema, observaciones, remision, quien_aprobo_rechazo
  } = req.body;
  await garData.actualizarGarantia(id, estado, tipo_solicitud, cantidad, referencia, lote_fecha, problema, observaciones, remision, quien_aprobo_rechazo);
  const garantia = await garData.buscarGarantiaPorId(id);
  await registrarCambio({
    modulo: 'Garantías', entidad: 'garantias', entidadId: id, accion: 'Edición',
    detalle: `Garantía ${garantia ? garantia.no_garantia : id} editada. Estado: ${estado || 'sin cambio'}.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  reporteGarantias.programar();
  res.json({ success: true });
}));

router.delete('/garantias/:id', validarToken, requerirPermiso('garantias.eliminar'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const garantia = await garData.buscarGarantiaPorId(id);
  await garData.eliminarGarantia(id);
  await registrarCambio({
    modulo: 'Garantías', entidad: 'garantias', entidadId: id, accion: 'Eliminación',
    detalle: `Garantía ${garantia ? garantia.no_garantia : id} (${garantia ? garantia.cliente : ''}) eliminada.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  reporteGarantias.programar();
  res.json({ success: true });
}));

// ============ IMPORTAR DESDE LA APP DE GARANTÍAS (botón) ============
// 09/12/2026 (pedido por Julio): lo mismo que scripts/importar_garantias_app.js
// pero desde Cargar Garantías. Se sube el respaldo-garantias-....json (se lee
// en memoria, no se guarda). Primero /simular (no cambia nada) y después
// /aplicar (copia de la base + carga). Solo con 'garantias.importar'.
// La lógica es la misma de la consola: utils/importarGarantiasApp.js.
const subirRespaldo = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
function recibirRespaldo(req, res, next) {
  subirRespaldo.single('archivo')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo pasa de 25 MB.' : 'No se pudo recibir el archivo.';
      return res.status(400).json({ error: msg });
    }
    next();
  });
}
// Lee y valida el archivo subido. Devuelve { respaldo } o { error }.
function leerRespaldoSubido(req) {
  if (esSqlServer()) return { error: 'La importación solo funciona con la base SQLite.' };
  if (!req.file || !req.file.buffer || !req.file.buffer.length) return { error: 'Elige el archivo de respaldo (.json) de la app de Garantías.' };
  let json;
  try { json = JSON.parse(req.file.buffer.toString('utf-8')); } catch (e) { return { error: 'El archivo no es un JSON válido.' }; }
  let respaldo;
  try { respaldo = importarApp.leerRespaldoJson(json); } catch (e) { return { error: e.message }; }
  if (respaldo.info.proyecto !== importarApp.PROYECTO_APP) {
    return { error: `El respaldo es de otro proyecto (${respaldo.info.proyecto || 'sin nombre'}); se esperaba ${importarApp.PROYECTO_APP}.` };
  }
  return { respaldo };
}
// Resumen del plan para la pantalla (sin los datos internos de cada ítem).
async function resumenPlan(db, respaldo, resultado, archivo) {
  let numero = await importarApp.siguienteNumeroGarantia(db);
  return {
    archivo,
    respaldo: { proyecto: respaldo.info.proyecto, fecha: respaldo.info.fecha, remisiones: respaldo.remisiones.length },
    filas: resultado.plan.map(p => ({
      codigo: p.codigo, cliente: p.cliente, estadoApp: p.estadoApp,
      nuevos: p.nuevos.length, yaCargados: p.yaCargados, sinRevisar: p.sinRevisar,
      garantia: p.noGarantia || (p.nuevos.length ? `G${numero++}` : ''),
      garantiaAprox: !p.noGarantia && p.nuevos.length > 0,
    })),
    totales: resultado.totales,
    sinEnlazar: [...resultado.sinEnlazar].map(([referencia, cantidad]) => ({ referencia, cantidad })),
    motivosSinCausal: [...resultado.motivosSinCausal].map(([motivo, cantidad]) => ({ motivo, cantidad })),
    cambios: resultado.plan.flatMap(p => p.cambiosEstado.map(c => ({ id: c.id, referencia: c.ref, remision: p.codigo, de: c.de, a: c.a }))),
  };
}

router.post('/garantias/importar-app/simular', validarToken, requerirPermiso('garantias.importar'), recibirRespaldo, asyncHandler(async (req, res) => {
  const { respaldo, error } = leerRespaldoSubido(req);
  if (error) return res.status(400).json({ error });
  const db = getDb();
  const resultado = await importarApp.planificar(db, respaldo);
  res.json(await resumenPlan(db, respaldo, resultado, req.file.originalname));
}));

router.post('/garantias/importar-app/aplicar', validarToken, requerirPermiso('garantias.importar'), recibirRespaldo, asyncHandler(async (req, res) => {
  const { respaldo, error } = leerRespaldoSubido(req);
  if (error) return res.status(400).json({ error });
  const actualizarEstados = String((req.body && req.body.actualizarEstados) || '') === '1';
  const db = getDb();
  const previo = await importarApp.planificar(db, respaldo);
  if (!previo.totales.nuevos && !(actualizarEstados && previo.totales.cambios)) {
    return res.json({ success: true, nadaNuevo: true, cargadas: [], estadosActualizados: 0 });
  }
  // Copia de la base antes de escribir (fuera de la transacción). Sin copia no se carga.
  let copia;
  try {
    copia = await importarApp.copiaDeSeguridad(db, DB_PATH);
  } catch (e) {
    return res.status(500).json({ error: 'No se pudo hacer la copia de seguridad de la base; no se cargó nada.' });
  }
  // El plan se vuelve a armar dentro de la transacción: si alguien cargó
  // algo entre la simulación y este momento, no se duplica.
  const r = await enTransaccion(async (dbTx) => {
    const plan = await importarApp.planificar(dbTx, respaldo);
    return importarApp.aplicarPlan(dbTx, plan, { actualizarEstados, quienId: req.usuario.id, quienNombre: req.usuario.nombre });
  });
  reporteGarantias.programar();
  res.json({ success: true, copia: require('path').basename(copia), ...r });
}));

module.exports = router;
