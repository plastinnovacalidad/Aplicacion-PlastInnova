const express = require('express');

const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const iso = require('../data/iso2859');
const { calcularPlan, evaluarDecision, sugerirPlan, normalizarNivel, NCA_VALIDOS, NIVELES, TIPOS_INSPECCION } = require('../utils/iso2859');
const { registrarCambio } = require('../data/auditoria');
const { generarImagenMuestreo, guardarImagenEnCarpeta } = require('../utils/imagenMuestreoIso');
const { moverArchivo } = require('../utils/archivos');

// Copia de la imagen del muestreo en la carpeta de formatos (5.Formato de
// muestreo\Aceptados|Rechazados, 24/11/2026). Nunca hace fallar el registro:
// devuelve { ok, ruta } o { ok: false, error } para avisar en pantalla.
async function archivarImagenMuestreo(idMuestreo) {
  try {
    const muestreo = await iso.obtenerMuestreoConLote(idMuestreo);
    if (!muestreo) return { ok: false, error: 'Muestreo no encontrado' };
    const defectos = await iso.obtenerDefectosDeMuestreo(idMuestreo);
    const ruta = await guardarImagenEnCarpeta(muestreo, defectos, moverArchivo);
    return { ok: true, ruta };
  } catch (e) {
    console.error('⚠️ No se pudo guardar la imagen del muestreo', idMuestreo, 'en la carpeta de formatos:', e.message);
    const ocupado = e.code === 'EBUSY' || e.code === 'EPERM';
    return {
      ok: false,
      error: ocupado
        ? 'La imagen está abierta en otro equipo o programa. Ciérrala y vuelve a intentar.'
        : `No se pudo guardar en la carpeta de formatos (${e.code || e.message}). Revisa que la unidad P: esté conectada.`,
    };
  }
}
const whatsappService = require('../whatsapp_bot_service');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== PERMISOS ========================
// Cualquier permiso del módulo alcanza para las consultas de solo lectura
// (catálogos, áreas, búsqueda/lista de lotes): son datos de apoyo que
// necesita cualquier pantalla del módulo, sin importar qué parte específica
// pueda usar la persona. Las acciones (crear lote, muestrear, cambiar plan,
// reportes) sí piden su permiso específico, con 'iso2859.gestion' siempre
// como interruptor maestro — mismo patrón que ya usa Metrología.
const CUALQUIER_ISO = ['iso2859.ver', 'iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.cambiar_plan', 'iso2859.reportes', 'iso2859.gestion'];
const puedeLeer = requerirPermisoAlternativo(CUALQUIER_ISO);
const puedeCrearLote = requerirPermisoAlternativo(['iso2859.crear_lote', 'iso2859.gestion']);
const puedeMuestrear = requerirPermisoAlternativo(['iso2859.muestrear', 'iso2859.gestion']);
const puedeCalcular = requerirPermisoAlternativo(['iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.gestion']);
const puedeCambiarPlan = requerirPermisoAlternativo(['iso2859.cambiar_plan', 'iso2859.gestion']);
const puedeSugerirPlan = requerirPermisoAlternativo(['iso2859.muestrear', 'iso2859.cambiar_plan', 'iso2859.gestion']);
const puedeVerReportes = requerirPermisoAlternativo(['iso2859.reportes', 'iso2859.gestion']);
// Administración de catálogos (pestaña "Catálogos" en Gestión): un permiso
// aparte de los de arriba porque no es una función operativa del módulo
// ISO 2859, sino de administración general del sistema (ver
// settings/permisos.js).
const puedeGestionarCatalogos = requerirPermiso('catalogos.gestionar');

// ======================== ÁREAS Y CATÁLOGOS ========================
router.get('/iso2859/areas', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.listarAreas(req.query.modulo));
}));

// 02/12/2026: la tabla única se revisa como máximo una vez por minuto y la
// búsqueda es en memoria (ver data/iso2859.js). Si no aparece nada, se
// revisa de una vez por si la referencia se acaba de cargar en la tabla única.
router.get('/iso2859/catalogos/referencias', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  await iso.sincronizarMaestroCadaMinuto();
  let refs = await iso.buscarReferencias(q);
  if (q && !refs.length) {
    const r = await iso.sincronizarMaestro();
    if (r && (r.agregadas || r.marcadas || r.renombradas)) refs = await iso.buscarReferencias(q);
  }
  res.json(refs);
}));

// Opciones válidas de la norma para los formularios (nivel, NCA y tipo de
// inspección), para que la pantalla no tenga que repetir la lista.
router.get('/iso2859/catalogos/opciones-plan', validarToken, puedeLeer, (req, res) => {
  res.json({ niveles: NIVELES, ncas: NCA_VALIDOS, tipos: TIPOS_INSPECCION });
});

// A diferencia de la de arriba (catálogo completo, para elegir referencia
// al CREAR un lote), estas dos alimentan el autocompletado de la pantalla
// de Reportes: solo referencias/lotes que YA tienen al menos un muestreo
// registrado, para no dejar pedir un reporte de algo que todavía no existe.
router.get('/iso2859/catalogos/referencias-con-muestreos', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.buscarReferenciasConMuestreos((req.query.q || '').trim()));
}));

router.get('/iso2859/catalogos/lotes-con-muestreos', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.buscarLotesConMuestreos((req.query.q || '').trim()));
}));

router.get('/iso2859/catalogos/defectos', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.buscarDefectos((req.query.q || '').trim()));
}));

router.get('/iso2859/catalogos/planes/:producto', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.obtenerPlanPorProducto(req.params.producto) || null);
}));

// ======================== ADMINISTRACIÓN DE CATÁLOGOS ========================
// Para la pestaña "📋 Catálogos" en Gestión (Public/gestion.html): a
// diferencia de los endpoints de arriba (que alimentan las pantallas
// operativas del día a día y solo traen los registros "Activo"), estos
// traen todo —incluidos los "Inactivo"— y permiten crear/editar/eliminar,
// para no tener que abrir la base de datos con un programa aparte.
router.get('/iso2859/catalogos/defectos/todos', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  res.json(await iso.listarDefectosCatalogo());
}));

router.post('/iso2859/catalogos/defectos', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const { codigo, area, descripcion, severidad } = req.body;
  if (!codigo || !area || !descripcion || !severidad) {
    return res.status(400).json({ error: 'Código, área, descripción y severidad son obligatorios' });
  }
  try {
    const result = await iso.crearDefectoCatalogo(codigo.trim(), area.trim(), descripcion.trim(), severidad);
    await registrarCambio({
      modulo: 'Catálogos', entidad: 'defectos_iso', entidadId: result.lastID, accion: 'Creación',
      detalle: `Defecto "${codigo}" (${descripcion}) creado. Severidad: ${severidad}.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true, id: result.lastID });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: `El código "${codigo}" ya existe en el catálogo` });
    throw e;
  }
}));

router.put('/iso2859/catalogos/defectos/:id', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const { codigo, area, descripcion, severidad } = req.body;
  const estado = req.body.estado === 'Inactivo' ? 'Inactivo' : 'Activo';
  if (!codigo || !area || !descripcion || !severidad) {
    return res.status(400).json({ error: 'Código, área, descripción y severidad son obligatorios' });
  }
  try {
    await iso.actualizarDefectoCatalogo(id, codigo.trim(), area.trim(), descripcion.trim(), severidad, estado);
    await registrarCambio({
      modulo: 'Catálogos', entidad: 'defectos_iso', entidadId: id, accion: 'Edición',
      detalle: `Defecto "${codigo}" (${descripcion}) editado. Severidad: ${severidad}. Estado: ${estado}.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: `El código "${codigo}" ya existe en el catálogo` });
    throw e;
  }
}));

router.delete('/iso2859/catalogos/defectos/:id', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const defecto = await iso.listarDefectosCatalogo().then(lista => lista.find(d => d.id === id));
  if (!defecto) return res.status(404).json({ error: 'Defecto no encontrado' });

  const uso = await iso.contarUsosDeDefecto(id, defecto.codigo);
  if (uso.total > 0) {
    return res.status(409).json({
      error: `No se puede eliminar: hay ${uso.total} registro(s) que usan este defecto (${uso.detalle.map(d => d.tabla).join(', ')}). Desactívalo en vez de eliminarlo, para no perder esa relación en el historial.`
    });
  }

  await iso.eliminarDefectoCatalogo(id);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'defectos_iso', entidadId: id, accion: 'Eliminación',
    detalle: `Defecto "${defecto ? defecto.codigo : id}" eliminado.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

router.get('/iso2859/catalogos/areas/todas', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  res.json(await iso.listarAreasCatalogo());
}));

router.post('/iso2859/catalogos/areas', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const { nombre, modulo, encargado } = req.body;
  if (!nombre || !modulo) return res.status(400).json({ error: 'Nombre y módulo son obligatorios' });
  const encargadoLimpio = (encargado || '').trim() || null;
  const result = await iso.crearAreaCatalogo(nombre.trim(), modulo, encargadoLimpio);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'areas_iso', entidadId: result.lastID, accion: 'Creación',
    detalle: `Área "${nombre}" (${modulo}) creada.${encargadoLimpio ? ` Encargado: ${encargadoLimpio}.` : ''}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true, id: result.lastID });
}));

router.put('/iso2859/catalogos/areas/:id', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const { nombre, modulo, encargado } = req.body;
  const estado = req.body.estado === 'Inactivo' ? 'Inactivo' : 'Activo';
  if (!nombre || !modulo) return res.status(400).json({ error: 'Nombre y módulo son obligatorios' });
  const encargadoLimpio = (encargado || '').trim() || null;
  await iso.actualizarAreaCatalogo(id, nombre.trim(), modulo, estado, encargadoLimpio);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'areas_iso', entidadId: id, accion: 'Edición',
    detalle: `Área "${nombre}" (${modulo}) editada. Estado: ${estado}.${encargadoLimpio ? ` Encargado: ${encargadoLimpio}.` : ''}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

router.delete('/iso2859/catalogos/areas/:id', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'ID inválido' });
  const area = await iso.listarAreasCatalogo().then(lista => lista.find(a => a.id === id));
  if (!area) return res.status(404).json({ error: 'Área no encontrada' });

  const uso = await iso.contarUsosDeArea(id);
  if (uso.total > 0) {
    return res.status(409).json({
      error: `No se puede eliminar: hay ${uso.total} registro(s) que usan esta área (${uso.detalle.map(d => d.tabla).join(', ')}). Desactívala en vez de eliminarla, para no perder esa relación en el historial.`
    });
  }

  await iso.eliminarAreaCatalogo(id);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'areas_iso', entidadId: id, accion: 'Eliminación',
    detalle: `Área "${area ? area.nombre : id}" eliminada.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

// ---- Referencias ISO (MIGRACIÓN #58): las del maestro de Caja roja más las
// antiguas. Se listan de a 100 con filtros y se cambian en bloque (plan,
// tipo de inspección o estado), a una selección o a todo lo filtrado.
const FILTROS_REFERENCIAS = (q) => ({
  q: String(q.q || '').trim().slice(0, 100) || null,
  prefijo: ['LAM', 'CIR', 'SUP', 'INY'].includes(q.prefijo) ? q.prefijo : null,
  origen: ['maestro', 'otras'].includes(q.origen) ? q.origen : null,
  plan: q.plan ? String(q.plan).slice(0, 100) : null,
  tipo: TIPOS_INSPECCION.includes(q.tipo) ? q.tipo : null,
  estado: ['Activo', 'Inactivo'].includes(q.estado) ? q.estado : null,
});

router.get('/iso2859/catalogos/referencias/admin', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  await iso.sincronizarMaestro();
  res.json(await iso.listarReferenciasCatalogo({ ...FILTROS_REFERENCIAS(req.query), pagina: req.query.pagina }));
}));

router.put('/iso2859/catalogos/referencias/admin', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const { nombres, filtro, cambios } = req.body || {};
  const c = {};
  if (cambios && cambios.tipo_producto) {
    const plan = await iso.obtenerPlanPorProducto(String(cambios.tipo_producto));
    if (!plan) return res.status(400).json({ error: 'Ese plan de muestreo no existe' });
    c.tipo_producto = plan.producto;
  }
  if (cambios && cambios.tipo_inspeccion) {
    if (!TIPOS_INSPECCION.includes(cambios.tipo_inspeccion)) return res.status(400).json({ error: 'Tipo de inspección inválido' });
    c.tipo_inspeccion = cambios.tipo_inspeccion;
  }
  if (cambios && cambios.estado) {
    if (!['Activo', 'Inactivo'].includes(cambios.estado)) return res.status(400).json({ error: 'Estado inválido' });
    c.estado = cambios.estado;
  }
  if (!Object.keys(c).length) return res.status(400).json({ error: 'No hay cambios para aplicar' });
  const lista = Array.isArray(nombres) ? nombres.map(String).filter(Boolean).slice(0, 30000) : null;
  if (!lista && !filtro) return res.status(400).json({ error: 'Elige las referencias a cambiar' });
  const cantidad = await iso.actualizarReferenciasCatalogo({ nombres: lista, filtro: lista ? null : FILTROS_REFERENCIAS(filtro || {}), cambios: c });
  iso.invalidarCacheReferencias();
  const que = Object.entries(c).map(([k, v]) => `${k === 'tipo_producto' ? 'plan' : k === 'tipo_inspeccion' ? 'tipo de inspección' : 'estado'} = ${v}`).join(', ');
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'iso_referencias', entidadId: lista && lista.length === 1 ? lista[0] : null, accion: 'Edición',
    detalle: `${cantidad} referencia(s) ISO cambiadas: ${que}.${lista ? (lista.length <= 5 ? ' ' + lista.join(', ') : '') : ' (todas las del filtro)'}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, cantidad });
}));

router.get('/iso2859/catalogos/planes/admin/todos', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  res.json(await iso.listarPlanesCatalogo());
}));

// MIGRACIÓN #58: el nivel y los NCA tienen que ser valores de la norma (son
// los que usa el cálculo). Críticos: tolerancia cero (siempre 0).
function validarValoresPlan(body) {
  const nivel = normalizarNivel(body.nivel_inspeccion);
  if (!body.nivel_inspeccion || !NIVELES.includes(nivel)) return { error: `Nivel de inspección inválido (${NIVELES.join(', ')})` };
  const may = Number(body.nca_mayores), men = Number(body.nca_menores);
  const valido = (v) => NCA_VALIDOS.some(x => Math.abs(x - v) < 1e-9);
  if (!valido(may) || !valido(men)) return { error: `Los NCA deben ser valores de la norma (${NCA_VALIDOS.join(', ')})` };
  return { nivel, may, men };
}

router.post('/iso2859/catalogos/planes', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const { producto } = req.body;
  if (!producto) return res.status(400).json({ error: 'El nombre del plan es obligatorio' });
  const v = validarValoresPlan(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const nivel_inspeccion = v.nivel;
  try {
    await iso.crearPlanCatalogo(producto.trim(), v.nivel, v.may, v.men, 0);
    await registrarCambio({
      modulo: 'Catálogos', entidad: 'planes_muestreo', entidadId: producto, accion: 'Creación',
      detalle: `Plan de muestreo "${producto}" creado (nivel ${nivel_inspeccion}, NCA mayores ${v.may}, menores ${v.men}, críticos tolerancia cero).`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: `Ya existe un plan para "${producto}"` });
    throw e;
  }
}));

router.put('/iso2859/catalogos/planes/:producto', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  const v = validarValoresPlan(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const nivel_inspeccion = v.nivel;
  await iso.actualizarPlanCatalogo(req.params.producto, v.nivel, v.may, v.men, 0);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'planes_muestreo', entidadId: req.params.producto, accion: 'Edición',
    detalle: `Plan de muestreo "${req.params.producto}" editado (nivel ${nivel_inspeccion}, NCA mayores ${v.may}, menores ${v.men}).`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

router.delete('/iso2859/catalogos/planes/:producto', validarToken, puedeGestionarCatalogos, asyncHandler(async (req, res) => {
  if (req.params.producto === 'General') return res.status(400).json({ error: 'El plan "General" no se puede eliminar: es el que reciben las referencias nuevas del maestro.' });
  const uso = await iso.contarUsosDePlan(req.params.producto);
  if (uso.total > 0) {
    return res.status(409).json({
      error: `No se puede eliminar: hay ${uso.total} referencia(s) asignadas a este plan de muestreo. Reasígnalas a otro plan antes de eliminarlo.`
    });
  }

  await iso.eliminarPlanCatalogo(req.params.producto);
  await registrarCambio({
    modulo: 'Catálogos', entidad: 'planes_muestreo', entidadId: req.params.producto, accion: 'Eliminación',
    detalle: `Plan de muestreo para "${req.params.producto}" eliminado.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ success: true });
}));

// ======================== LOTES ========================
router.post('/iso2859/lotes', validarToken, puedeCrearLote, asyncHandler(async (req, res) => {
  const { id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, id_revision, proveedor, oc_factura, maquina } = req.body;
  if (!id_lote || !referencia || !modulo || !cantidad_total) {
    return res.status(400).json({ error: 'id_lote, referencia, modulo y cantidad_total son obligatorios' });
  }
  const resultado = await iso.upsertLote({ id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, id_revision, proveedor, oc_factura, maquina });
  res.json(resultado);
}));

router.get('/iso2859/lotes/buscar', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.buscarLotes((req.query.q || '').trim(), req.query.modulo));
}));

router.get('/iso2859/lotes/dashboard/resumen', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardResumen(req.query.modulo || 'Recepcion'));
}));

router.get('/iso2859/lotes/dashboard/tendencias', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardTendencias(parseInt(req.query.dias, 10) || 7, req.query.modulo));
}));

router.get('/iso2859/lotes/dashboard/defectos-area', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardDefectosArea(parseInt(req.query.dias, 10) || 30));
}));

router.get('/iso2859/lotes/dashboard/bitacora', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardBitacora());
}));

// Dashboard único (MIGRACIÓN #59): auditorías finales, sin separar origen.
router.get('/iso2859/lotes/dashboard/general', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardGeneral());
}));

router.get('/iso2859/lotes/dashboard/lotes-activos', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.dashboardLotesActivos());
}));

router.get('/iso2859/lotes/:id', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const lote = await iso.obtenerLotePorId(req.params.id);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado' });
  res.json(lote);
}));

// Cierre manual: para cuando la producción/recepción de un lote ya terminó
// en la práctica pero nunca llegó a tener una Auditoría Final. Mismo
// permiso que crear un muestreo (iso2859.muestrear/gestion) — quien puede
// muestrear un lote también puede decidir que ya no se le va a muestrear
// más. Solo se puede cerrar un lote que sigue "Pendiente": uno que ya tiene
// un veredicto real (Aceptado/Rechazado) no se toca por esta vía.
router.post('/iso2859/lotes/:id/cerrar', validarToken, puedeMuestrear, asyncHandler(async (req, res) => {
  const lote = await iso.obtenerLotePorId(req.params.id);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado' });
  if (lote.estado_final !== 'Pendiente') {
    return res.status(400).json({ error: `Este lote ya tiene un estado final (${lote.estado_final}); no se puede cerrar por esta vía.` });
  }
  const analista = req.usuario.nombre || req.usuario.usuario;
  await iso.cerrarLoteManual({ id_lote: req.params.id, analista, motivo: req.body.motivo });
  await registrarCambio({
    modulo: 'Muestreos ISO 2859', entidad: 'iso_lotes', entidadId: req.params.id, accion: 'Edición',
    detalle: `Lote ${req.params.id} cerrado manualmente sin auditoría final.${req.body.motivo ? ' Motivo: ' + req.body.motivo : ''}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ ok: true, estado_final: 'Cerrado_sin_auditoria' });
}));

// Cambio de tratamiento manual: cuando un lote sale Rechazado en la
// Auditoría Final, Calidad puede decidir no desecharlo sino reclasificarlo
// (usarlo en otra referencia o para otro fin) o mandarlo a reparación. El
// motivo es obligatorio porque, a diferencia del cierre sin auditoría,
// esto cambia el destino real de un lote que ya tiene un veredicto formal
// — conviene que quede claro por qué. El veredicto Aceptado/Rechazado
// calculado por la fórmula de AQL no se toca: sigue existiendo en el
// muestreo "Final" tal cual se calculó, esto solo agrega qué se hizo con
// el lote después.
const TRATAMIENTOS_VALIDOS = ['Reclasificado', 'Reparacion'];
router.post('/iso2859/lotes/:id/tratamiento', validarToken, puedeMuestrear, asyncHandler(async (req, res) => {
  const lote = await iso.obtenerLotePorId(req.params.id);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado' });
  if (lote.estado_final !== 'Rechazado') {
    return res.status(400).json({ error: `Solo se puede cambiar el tratamiento de un lote Rechazado (este está en estado: ${lote.estado_final}).` });
  }
  const tratamiento = req.body.tratamiento;
  if (!TRATAMIENTOS_VALIDOS.includes(tratamiento)) {
    return res.status(400).json({ error: `Tratamiento inválido. Debe ser uno de: ${TRATAMIENTOS_VALIDOS.join(', ')}.` });
  }
  if (!req.body.motivo || !req.body.motivo.trim()) {
    return res.status(400).json({ error: 'El motivo es obligatorio.' });
  }
  const analista = req.usuario.nombre || req.usuario.usuario;
  await iso.cambiarTratamientoLote({ id_lote: req.params.id, analista, motivo: req.body.motivo.trim(), tratamiento });
  await registrarCambio({
    modulo: 'Muestreos ISO 2859', entidad: 'iso_lotes', entidadId: req.params.id, accion: 'Edición',
    detalle: `Lote ${req.params.id} cambiado a "${tratamiento}" (venía Rechazado). Motivo: ${req.body.motivo.trim()}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  // La imagen de la última auditoría del lote se vuelve a generar con el
  // tratamiento y se renombra en la carpeta de formatos.
  const ultimo = await iso.ultimoMuestreoFinal(req.params.id);
  const carpeta = ultimo ? await archivarImagenMuestreo(ultimo) : null;
  res.json({ ok: true, estado_final: tratamiento, carpeta });
}));

router.get('/iso2859/lotes', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.listarLotes(req.query));
}));

// ======================== MUESTREOS ========================
router.post('/iso2859/muestreos', validarToken, puedeMuestrear, asyncHandler(async (req, res) => {
  const { id_lote, tipo, cantidad_muestreada, observaciones, defectos, turno, area, operario, piezas_reclasificadas, piezas_reparadas, piezas_rechazadas } = req.body;
  if (!id_lote || !tipo || !cantidad_muestreada) {
    return res.status(400).json({ error: 'id_lote, tipo y cantidad_muestreada son obligatorios' });
  }
  // MIGRACIÓN #59 (24/11/2026, pedido por Julio): solo hay un tipo de
  // muestreo, la Auditoría Final ISO 2859-1. Primera pieza y En proceso ya
  // no se registran (los viejos eran de prueba y se borraron en la #60).
  if (tipo !== 'Final') {
    return res.status(400).json({ error: 'Solo se registran auditorías finales ISO 2859-1' });
  }

  // "En Proceso" es el único tipo que pregunta qué se hizo con las piezas
  // defectuosas (reclasificarlas/repararlas/rechazarlas) — Julio pidió que
  // las 3 sumen exactamente el total de hallazgos, para que no se pueda
  // guardar un muestreo donde esas piezas "desaparecen" (o sobran) contra
  // lo que de verdad se encontró. El frontend (muestreo.js) ya valida esto
  // antes de mandar la petición, pero se vuelve a validar acá para no
  // confiar solo en el frontend (una llamada directa a la API, o un bug en
  // pantalla, no debería poder guardar un muestreo inconsistente).
  if (tipo === 'En_Proceso') {
    const totalHallazgos = (defectos || []).reduce((suma, d) => suma + (parseInt(d.cantidad, 10) || 0), 0);
    const totalPiezas = (parseInt(piezas_reclasificadas, 10) || 0) + (parseInt(piezas_reparadas, 10) || 0) + (parseInt(piezas_rechazadas, 10) || 0);
    if (totalPiezas !== totalHallazgos) {
      return res.status(400).json({
        error: `La suma de piezas reclasificadas + reparadas + rechazadas (${totalPiezas}) debe ser igual al total de hallazgos (${totalHallazgos}).`
      });
    }
  }

  const lote = await iso.obtenerLotePorId(id_lote);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado' });

  // El analista/operario ya NO viene del formulario (antes era un texto
  // libre que cualquiera podía escribir): se toma del usuario que inició
  // sesión, igual que en Garantías y Metrología, para que quede registrado
  // quién hizo realmente el muestreo.
  const analista = req.usuario.nombre || req.usuario.usuario;

  let decisionFinal;
  let planUsado = null;
  if (tipo === 'Final') {
    // MIGRACIÓN #58: plan de la norma según la referencia (nivel, NCA y tipo
    // de inspección). Se guarda con el muestreo.
    planUsado = calcularPlan(lote.cantidad_total, await iso.planDeReferencia(lote.referencia));
    if (defectos && defectos.length > 0) {
      // La severidad que cuenta aquí es la que declaró el formulario de
      // Auditoría Final (en qué columna —Críticos/Mayores/Menores— el
      // inspector anotó el hallazgo), NO la que tenga guardada el catálogo
      // de tipificación de defectos (iso_tipificacion_defectos).
      //
      // Esto es a propósito: el catálogo que se migró de la app anterior
      // tiene 302 de sus 303 códigos marcados como "Menor" —un error del
      // script de importación original (seed.js), que ignoraba la
      // severidad real y guardaba todo como Menor—. Si esta decisión
      // confiara en ese catálogo, un lote con un defecto que el inspector
      // clasificó como Crítico en el momento de la auditoría podía terminar
      // Aceptado, porque el catálogo decía "Menor" para ese código. Se
      // sigue guardando el código tal cual para el reporte (que sí muestra
      // la descripción del catálogo), pero la severidad para decidir
      // Aceptar/Rechazar es siempre la que el inspector marcó en pantalla.
      // Respaldo por si algún hallazgo llega sin severidad declarada (por
      // ejemplo, una llamada directa a la API en vez del formulario): se
      // busca en el catálogo como último recurso, en vez de fallar.
      const sinSeveridad = defectos.filter(d => !d.severidad).map(d => d.codigo);
      const sevCatalogo = {};
      if (sinSeveridad.length > 0) {
        (await iso.obtenerSeveridadesDefectos(sinSeveridad)).forEach((d) => { sevCatalogo[d.codigo] = d.severidad; });
      }

      let crit = 0, may = 0, men = 0;
      defectos.forEach(d => {
        const cant = parseInt(d.cantidad, 10) || 1;
        const sev = d.severidad || sevCatalogo[d.codigo] || 'Menor';
        if (sev === 'Crítico') crit += cant;
        else if (sev === 'Mayor') may += cant;
        else men += cant;
      });

      decisionFinal = evaluarDecision(crit, may, men, planUsado);
    } else {
      decisionFinal = 'Aceptado';
    }
  } else {
    // Primera_Pieza y En_Proceso: la decisión la manda el frontend
    // (Aprobado/Rechazado, o Seguir/Alerta/Parar).
    decisionFinal = req.body.decision || 'Aceptado';
  }

  // piezas_reclasificadas/piezas_reparadas/piezas_rechazadas solo aplican
  // de verdad a "En_Proceso" (qué se hizo con las piezas defectuosas
  // encontradas en ese muestreo, ya validado arriba que sumen el total de
  // hallazgos), pero se guardan tal cual vengan — si no vienen,
  // crearMuestreo ya las deja en 0 por defecto.
  // No conformes y criticidad (la más alta de los defectos), para el
  // historial con el formato de Julio.
  const listaDef = defectos || [];
  const noConformes = listaDef.reduce((s, d) => s + (parseInt(d.cantidad, 10) || 1), 0);
  let criticidad = null;
  if (listaDef.length) {
    const sinSev = listaDef.filter(d => !d.severidad).map(d => d.codigo);
    const sevCat = {};
    if (sinSev.length) (await iso.obtenerSeveridadesDefectos(sinSev)).forEach(d => { sevCat[d.codigo] = d.severidad; });
    const sevs = listaDef.map(d => d.severidad || sevCat[d.codigo] || 'Menor');
    criticidad = sevs.includes('Crítico') ? 'Crítico' : sevs.includes('Mayor') ? 'Mayor' : 'Menor';
  }

  const idMuestreo = await iso.crearMuestreo({
    id_lote, tipo, analista, cantidad_muestreada, decision: decisionFinal,
    observaciones, turno, area, operario, defectos,
    plan: planUsado,
    resumen: { no_conformes: noConformes, criticidad },
    cantidad_lote: lote.cantidad_total,
    piezas_reclasificadas: parseInt(piezas_reclasificadas, 10) || 0,
    piezas_reparadas: parseInt(piezas_reparadas, 10) || 0,
    piezas_rechazadas: parseInt(piezas_rechazadas, 10) || 0,
  });

  if (tipo === 'Final') {
    let estado = decisionFinal;
    // Antes esto solo se revisaba en Recepción, que nunca tiene muestreos En
    // Proceso (MIGRACIÓN #58): ahora aplica a cualquier lote con alertas.
    if (decisionFinal === 'Aceptado') {
      const { alertas } = await iso.contarAlertasEnProceso(id_lote);
      if (alertas > 0) estado = 'Aceptado_con_obs';
    }
    await iso.actualizarEstadoFinalLote(id_lote, estado);

    // Alerta de WhatsApp: lote rechazado en Auditoría Final. Se manda apenas
    // se guarda el veredicto, antes de que alguien elija un tratamiento
    // (Reclasificar/Reparar/Dejarlo Rechazado) — es la señal más "dura" de
    // todo el módulo, porque ya es un resultado estadístico definitivo.
    if (estado === 'Rechazado') {
      whatsappService.enviarAlerta('lote_rechazado_final',
        `❌ *LOTE RECHAZADO — Auditoría Final*\n\nLote: *${id_lote}*\nReferencia: *${lote.referencia}*\nAnalista: ${analista}\n\nQueda pendiente de tratamiento (Reclasificar / Reparar / Dejarlo Rechazado) en el módulo de Muestreos ISO 2859.`
      );
    }
  } else if (tipo === 'Primera_Pieza' && decisionFinal === 'Rechazar') {
    whatsappService.enviarAlerta('primera_pieza_rechazada',
      `⚠️ *PRIMERA PIEZA RECHAZADA*\n\nLote: *${id_lote}*\nReferencia: *${lote.referencia}*\nAnalista: ${analista}\n\nHay que repetir la Primera Pieza de este lote hasta que salga Liberada.`
    );
  } else if (tipo === 'En_Proceso' && decisionFinal === 'Parar') {
    whatsappService.enviarAlerta('muestreo_parar',
      `🛑 *MUESTREO EN PROCESO: PARAR*\n\nLote: *${id_lote}*\nReferencia: *${lote.referencia}*\nAnalista: ${analista}${area ? `\nÁrea: ${area}` : ''}\n\nSe decidió detener la máquina/proceso.`
    );
  }

  const carpeta = await archivarImagenMuestreo(idMuestreo);
  // 02/12/2026: la imagen del muestreo se le manda por WhatsApp a quien lo
  // guardó (por detrás; el registro no depende de esto).
  const whatsapp = await whatsappUsuario.enviarEnSegundoPlano(req.usuario, () => archivoImagenMuestreo(idMuestreo),
    pieMuestreo({ referencia: lote.referencia, id_lote }, decisionFinal), `Imagen del muestreo ${idMuestreo}`);
  res.json({ id_muestreo: idMuestreo, decision: decisionFinal, carpeta, whatsapp });
}));

// ---- WhatsApp (02/12/2026) ----
// Pie: "REFERENCIA - Lote X - ACEPTADO".
function pieMuestreo(m, decision) {
  return [m.referencia, m.id_lote != null ? `Lote ${m.id_lote}` : '', decision ? String(decision).toUpperCase() : ''].filter(Boolean).join(' - ');
}
async function archivoImagenMuestreo(id) {
  const muestreo = await iso.obtenerMuestreoConLote(id);
  if (!muestreo) throw new Error('Muestreo no encontrado');
  const defectos = await iso.obtenerDefectosDeMuestreo(id);
  const buffer = await generarImagenMuestreo(muestreo, defectos);
  const nombre = `muestreo_${String(muestreo.id_lote).replace(/[^A-Za-z0-9_-]+/g, '_')}_${id}.png`;
  return { buffer, mimetype: 'image/png', nombre, muestreo };
}

// Botón "Enviar a mi WhatsApp" de la imagen del muestreo (resultado e
// Historial). Lo puede usar cualquiera con acceso al módulo (como la imagen).
router.post('/iso2859/muestreos/:id/whatsapp', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Muestreo inválido' });
  let archivo;
  try { archivo = await archivoImagenMuestreo(id); } catch (e) { return res.status(404).json({ error: 'Muestreo no encontrado' }); }
  const m = archivo.muestreo;
  const r = await whatsappUsuario.enviarAhora(req.usuario, { buffer: archivo.buffer, mimetype: archivo.mimetype, nombre: archivo.nombre },
    pieMuestreo(m, m.decision));
  if (!r.enviado) return res.status(r.sinTelefono ? 400 : 503).json({ error: r.motivo || 'No se pudo enviar por WhatsApp' });
  res.json({ success: true });
}));

// Reintento manual de la copia en la carpeta de formatos (si P: estaba
// desconectada o el archivo abierto).
router.post('/iso2859/muestreos/:id/guardar-imagen', validarToken, puedeMuestrear, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Muestreo inválido' });
  const r = await archivarImagenMuestreo(id);
  if (!r.ok) return res.status(r.error === 'Muestreo no encontrado' ? 404 : 500).json({ error: r.error });
  res.json({ success: true, ruta: r.ruta });
}));

// Con `referencia`, usa el plan de esa referencia (nivel, NCA y tipo de
// inspección); sin ella, el plan 'General'.
router.post('/iso2859/muestreos/calcular-iso', validarToken, puedeCalcular, asyncHandler(async (req, res) => {
  const cantidadLote = parseInt(req.body.cantidad_lote, 10);
  if (!cantidadLote || cantidadLote <= 0) return res.status(400).json({ error: 'cantidad_lote inválida' });
  const ref = String(req.body.referencia || '').trim();
  const planRef = await iso.planDeReferencia(ref);
  res.json({ ...calcularPlan(cantidadLote, planRef), plan: planRef.plan, referencia: ref || null });
}));

// Historial con el formato de Julio (un renglón por muestreo).
router.get('/iso2859/muestreos/historial', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const fecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  res.json(await iso.listarMuestreosHistorial({
    modulo: req.query.modulo, tipo: ['Primera_Pieza', 'En_Proceso', 'Final'].includes(req.query.tipo) ? req.query.tipo : null,
    desde: fecha(req.query.desde), hasta: fecha(req.query.hasta), q: String(req.query.q || '').trim().slice(0, 100) || null,
    limit: req.query.limit,
  }));
}));

router.get('/iso2859/muestreos/sugerencia-plan/:referencia', validarToken, puedeSugerirPlan, asyncHandler(async (req, res) => {
  const sugerencia = await sugerirPlan(require('../db/connection').getDb(), req.params.referencia, req.query.plan_actual || 'Normal');
  res.json(sugerencia);
}));

router.post('/iso2859/muestreos/cambiar-plan', validarToken, puedeCambiarPlan, asyncHandler(async (req, res) => {
  const { referencia, plan_nuevo, justificacion } = req.body;
  if (!referencia || !plan_nuevo || !justificacion) {
    return res.status(400).json({ error: 'referencia, plan_nuevo y justificacion son obligatorios' });
  }
  if (!TIPOS_INSPECCION.includes(plan_nuevo)) return res.status(400).json({ error: 'Tipo de inspección inválido' });
  const analista = req.usuario.nombre || req.usuario.usuario;
  const resultado = await iso.cambiarPlan({ referencia, plan_nuevo, justificacion, analista });
  await registrarCambio({
    modulo: 'Muestreos ISO 2859', entidad: 'iso_planes_muestreo (por referencia)', entidadId: referencia, accion: 'Edición',
    detalle: `Tipo de inspección de "${referencia}" cambiado de "${resultado.plan_anterior}" a "${resultado.plan_nuevo}". Justificación: ${justificacion}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
  });
  res.json({ ok: true, ...resultado });
}));

// ======================== REVISIONES ========================
router.post('/iso2859/revisiones', validarToken, puedeCrearLote, asyncHandler(async (req, res) => {
  const { referencia, cantidad_programada, maquina } = req.body;
  if (!referencia) return res.status(400).json({ error: 'referencia es obligatoria' });
  res.json(await iso.crearRevision({ referencia, cantidad_programada, maquina }));
}));

router.get('/iso2859/revisiones', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  res.json(await iso.listarRevisiones());
}));

router.get('/iso2859/revisiones/:id', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const rev = await iso.obtenerRevisionPorId(req.params.id);
  if (!rev) return res.status(404).json({ error: 'Revisión no encontrada' });
  res.json(rev);
}));

// ======================== REPORTES (PDF) ========================
// El dibujo (encabezado con logo, panel de datos en tarjeta, insignias de
// color, tarjetas de resumen y tablas) vive en utils/pdfIso2859.js, para que
// los tres reportes de aquí abajo se vean como parte del mismo documento
// institucional en vez de folios de texto plano armados cada uno a su manera.
const pdf = require('../utils/pdfIso2859');

function calcularCriticidad(muestreo, defectos) {
  let criticidad = 'Ninguna', totalDefectos = 0;
  if (defectos && defectos.length > 0) {
    const severidades = defectos.map(d => d.severidad);
    if (severidades.includes('Crítico')) criticidad = 'CRITICO';
    else if (severidades.includes('Mayor')) criticidad = 'MAYOR';
    else criticidad = 'MENOR';
    totalDefectos = defectos.reduce((sum, d) => sum + (d.cantidad || 1), 0);
  } else if (muestreo.decision === 'Rechazado' || muestreo.decision === 'Parar') {
    criticidad = 'RECHAZADO';
  }
  return { criticidad, totalDefectos };
}

// Imagen para compartir (PNG vertical 1080 px, opción A, 24/11/2026). La
// puede sacar cualquiera con acceso al módulo (también el inspector que
// acaba de hacer el muestreo, que no siempre tiene permiso de Reportes).
router.get('/iso2859/reportes/imagen/:id', validarToken, puedeLeer, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Muestreo inválido' });
  const muestreo = await iso.obtenerMuestreoConLote(id);
  if (!muestreo) return res.status(404).json({ error: 'Muestreo no encontrado' });
  const defectos = await iso.obtenerDefectosDeMuestreo(id);
  const png = await generarImagenMuestreo(muestreo, defectos);
  const nombre = `muestreo_${String(muestreo.id_lote).replace(/[^A-Za-z0-9_-]+/g, '_')}_${id}.png`;
  res.set('Content-Type', 'image/png');
  res.set('Content-Disposition', `inline; filename="${nombre}"`);
  res.set('Cache-Control', 'no-store');
  res.send(png);
}));

router.get('/iso2859/reportes/operativo/:id', validarToken, puedeVerReportes, asyncHandler(async (req, res) => {
  const id = req.params.id;
  const muestreo = await iso.obtenerMuestreoConLote(id);
  if (!muestreo) return res.status(404).json({ error: 'Muestreo no encontrado' });
  const defectos = await iso.obtenerDefectosDeMuestreo(id);
  const { criticidad, totalDefectos } = calcularCriticidad(muestreo, defectos);
  const porcentaje = muestreo.cantidad_muestreada > 0
    ? ((totalDefectos / muestreo.cantidad_muestreada) * 100).toFixed(2) + '%'
    : '0%';

  const doc = pdf.crearDocumento(res, `reporte-muestreo-${id}.pdf`);
  const subtitulo = 'Reporte de Muestreo · ISO 2859-1';
  pdf.dibujarPie(doc);
  doc.on('pageAdded', () => pdf.dibujarPie(doc));

  let y = pdf.dibujarEncabezado(doc, subtitulo);
  const obsTexto = muestreo.observaciones || 'Sin observaciones';

  // OJO (bug encontrado y corregido 08/09 al construir el Reporte de
  // Problema, ver routes/problemas.js): doc.heightOfString(texto, {width,
  // font, fontSize}) IGNORA el font/fontSize que se le pase por options --
  // mide con lo que esté ACTIVO en el doc en ese momento. Justo antes de
  // esta línea, dibujarEncabezado() deja activo Helvetica a 8pt (por el
  // texto "Generado: ..."), así que sin este fix se media el texto como si
  // fuera de 8pt aunque acá se pida 9pt -- con un texto largo, la última
  // línea podía quedar cortada por el borde inferior de la fila. El fix es
  // fijar explícitamente la fuente/tamaño ANTES de medir, con los MISMOS
  // valores que ya se le pasaban en options (que antes se ignoraban).
  doc.font('Helvetica').fontSize(9);
  y = pdf.dibujarPanelInfo(doc, y, [
    { label: 'Criticidad', value: criticidad, badge: true },
    { label: 'Lote', value: muestreo.id_lote },
    { label: 'Referencia', value: muestreo.referencia },
    { label: 'Tipo de Muestreo', value: (muestreo.tipo || '').replace('_', ' ') },
    { label: 'Cantidad Lote', value: muestreo.cantidad_lote != null ? muestreo.cantidad_lote : muestreo.cantidad_total },
    ...(muestreo.letra ? [
      { label: 'Plan / Tipo inspección', value: `${muestreo.plan_muestreo || 'Simple'}  ·  ${muestreo.tipo_inspeccion || 'Normal'}` },
      { label: 'Nivel / Letra / Muestra', value: `${muestreo.nivel_inspeccion || '-'}  ·  ${muestreo.letra}  ·  n = ${muestreo.muestra_tabla}` },
      { label: 'NCA (crít. / may. / men.)', value: `Tolerancia cero  ·  ${Number(muestreo.nca_mayores).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 3 })}  ·  ${Number(muestreo.nca_menores).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 3 })}` },
      { label: 'Ac / Re', value: `Crít. ${muestreo.ac_critico}/${muestreo.re_critico}  ·  May. ${muestreo.ac_mayor}/${muestreo.re_mayor}  ·  Men. ${muestreo.ac_menor}/${muestreo.re_menor}` },
    ] : []),
    { label: 'Cantidad Muestra', value: muestreo.cantidad_muestreada },
    { label: 'Cantidad No Conforme', value: totalDefectos },
    { label: '% No Conforme', value: porcentaje },
    { label: 'Proveedor / Máquina', value: muestreo.proveedor || muestreo.maquina || '-' },
    { label: 'Inspector', value: muestreo.analista },
    { label: 'Turno / Área', value: [muestreo.turno, muestreo.area].filter(Boolean).join('  ·  ') || '-' },
    { label: 'Decisión', value: muestreo.decision || 'Pendiente', badge: true },
    {
      label: 'Observación', value: obsTexto,
      alturaExtra: Math.max(22, doc.heightOfString(obsTexto, { width: pdf.anchoUtil(doc) - 170, font: 'Helvetica', fontSize: 9 }) + 14),
    },
  ]);

  if (defectos && defectos.length > 0) {
    y = pdf.saltoPaginaSiNecesario(doc, y, 60, (doc2) => pdf.dibujarEncabezado(doc2, `${subtitulo} (continuación)`));
    y = pdf.dibujarTituloSeccion(doc, y, 'Defectos Encontrados');
    const columnas = [
      { label: 'CÓDIGO', ancho: 70 },
      { label: 'DESCRIPCIÓN', ancho: 235 },
      { label: 'SEVERIDAD', ancho: 105, badge: true },
      { label: 'CANTIDAD', ancho: 65, align: 'right' },
    ];
    y = pdf.dibujarTablaEncabezado(doc, y, columnas);
    defectos.forEach((d, i) => {
      y = pdf.saltoPaginaSiNecesario(doc, y, 20, (doc2) => {
        const yy = pdf.dibujarEncabezado(doc2, `${subtitulo} (continuación)`);
        return pdf.dibujarTablaEncabezado(doc2, yy, columnas);
      });
      y = pdf.dibujarTablaFila(doc, y, columnas, [d.codigo_defecto, d.descripcion || '-', d.severidad, `x${d.cantidad}`], i);
    });
  }

  doc.end();
}));

router.get('/iso2859/reportes/lote/:id', validarToken, puedeVerReportes, asyncHandler(async (req, res) => {
  const lote = await iso.obtenerLotePorId(req.params.id);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado' });

  const doc = pdf.crearDocumento(res, `lote-${lote.id_lote}.pdf`);
  const subtitulo = 'Informe de Lote · ISO 2859-1';
  pdf.dibujarPie(doc);
  doc.on('pageAdded', () => pdf.dibujarPie(doc));

  let y = pdf.dibujarEncabezado(doc, subtitulo);

  y = pdf.dibujarPanelInfo(doc, y, [
    { label: 'Lote', value: lote.id_lote },
    { label: 'Referencia', value: lote.referencia },
    { label: 'Módulo', value: lote.modulo },
    { label: 'Cantidad Total', value: lote.cantidad_total },
    { label: 'Plan Actual', value: lote.plan_actual || 'Normal' },
    { label: 'Estado', value: lote.estado_final || 'Pendiente', badge: true },
    { label: 'Proveedor / Máquina', value: lote.proveedor || lote.maquina || '-' },
    { label: 'OC / Factura', value: lote.oc_factura || '-' },
    { label: 'Fecha de Creación', value: lote.fecha_creacion },
  ]);

  const muestreos = lote.muestreos || [];
  y = pdf.saltoPaginaSiNecesario(doc, y, 60, (doc2) => pdf.dibujarEncabezado(doc2, `${subtitulo} (continuación)`));
  y = pdf.dibujarTituloSeccion(doc, y, `Muestreos Realizados (${muestreos.length})`);

  if (muestreos.length > 0) {
    const columnas = [
      { label: 'TIPO', ancho: 95 },
      { label: 'FECHA', ancho: 105 },
      { label: 'INSPECTOR', ancho: 130 },
      { label: 'MUESTRA', ancho: 60, align: 'right' },
      { label: 'DECISIÓN', ancho: 85, badge: true },
    ];
    y = pdf.dibujarTablaEncabezado(doc, y, columnas);
    muestreos.forEach((m, i) => {
      y = pdf.saltoPaginaSiNecesario(doc, y, 20, (doc2) => {
        const yy = pdf.dibujarEncabezado(doc2, `${subtitulo} (continuación)`);
        return pdf.dibujarTablaEncabezado(doc2, yy, columnas);
      });
      y = pdf.dibujarTablaFila(doc, y, columnas, [
        (m.tipo || '').replace('_', ' '), m.fecha_hora, m.analista, m.cantidad_muestreada, m.decision || 'Pendiente',
      ], i);
    });
  } else {
    doc.font('Helvetica').fontSize(9.5).fillColor(pdf.COLORES.gris).text('Sin muestreos registrados todavía.', pdf.MARGEN, y);
  }

  doc.end();
}));

router.get('/iso2859/reportes/trazabilidad/:referencia', validarToken, puedeVerReportes, asyncHandler(async (req, res) => {
  const ref = req.params.referencia;
  const lotes = await iso.obtenerLotesPorReferencia(ref);
  if (!lotes || lotes.length === 0) return res.status(404).json({ error: 'Sin datos para esta referencia' });

  const totales = {
    total: lotes.length,
    aceptados: lotes.filter(l => l.estado_final === 'Aceptado' || l.estado_final === 'Aceptado_con_obs').length,
    rechazados: lotes.filter(l => l.estado_final === 'Rechazado').length,
    // "Cerrado sin auditoría" se cuenta aparte de Pendientes: uno sigue
    // esperando su Auditoría Final, el otro ya se dejó de trabajar sin
    // llegar a tenerla — mezclarlos haría parecer más lotes "en cola" de
    // los que realmente hay.
    cerrados: lotes.filter(l => l.estado_final === 'Cerrado_sin_auditoria').length,
    pendientes: lotes.filter(l => !l.estado_final || l.estado_final === 'Pendiente').length,
  };

  const doc = pdf.crearDocumento(res, `trazabilidad-${ref}.pdf`);
  const subtitulo = `Trazabilidad · ${ref}`;
  pdf.dibujarPie(doc);
  doc.on('pageAdded', () => pdf.dibujarPie(doc));

  let y = pdf.dibujarEncabezado(doc, subtitulo);

  y = pdf.dibujarTarjetasResumen(doc, y, [
    { etiqueta: 'TOTALES', valor: totales.total, color: pdf.COLORES.azul },
    { etiqueta: 'ACEPTADOS', valor: totales.aceptados, color: pdf.COLORES.verde },
    { etiqueta: 'RECHAZADOS', valor: totales.rechazados, color: pdf.COLORES.rojo },
    { etiqueta: 'PENDIENTES', valor: totales.pendientes, color: pdf.COLORES.azulOscuro },
    { etiqueta: 'CERRADOS', valor: totales.cerrados, color: pdf.COLORES.grisEstado },
  ]);

  // Julio pidió que acá se listen TODOS los muestreos hechos a esta
  // referencia sin importar en qué lote, mostrando a cuál lote pertenece
  // cada uno -- antes esta sección listaba un resumen por LOTE (una fila por
  // lote, sin desglosar), y un lote con varios muestreos aparecía como una
  // sola fila.
  const muestreos = await iso.obtenerMuestreosPorReferencia(ref);
  y = pdf.dibujarTituloSeccion(doc, y, `Muestreos Realizados (${muestreos.length})`);
  if (muestreos.length > 0) {
    const columnas = [
      { label: 'LOTE', ancho: 85 },
      { label: 'TIPO', ancho: 70 },
      { label: 'FECHA', ancho: 100 },
      { label: 'INSPECTOR', ancho: 100 },
      { label: 'MUESTRA', ancho: 50, align: 'right' },
      { label: 'DECISIÓN', ancho: 70, badge: true },
    ];
    y = pdf.dibujarTablaEncabezado(doc, y, columnas);
    muestreos.forEach((m, i) => {
      y = pdf.saltoPaginaSiNecesario(doc, y, 20, (doc2) => {
        const yy = pdf.dibujarEncabezado(doc2, `${subtitulo} (continuación)`);
        return pdf.dibujarTablaEncabezado(doc2, yy, columnas);
      });
      y = pdf.dibujarTablaFila(doc, y, columnas, [
        m.id_lote, (m.tipo || '').replace('_', ' '), m.fecha_hora, m.analista, m.cantidad_muestreada, m.decision || 'Pendiente',
      ], i);
    });
  } else {
    doc.font('Helvetica').fontSize(9.5).fillColor(pdf.COLORES.gris).text('Sin muestreos registrados todavía.', pdf.MARGEN, y);
  }

  doc.end();
}));

router.get('/iso2859/reportes/preview/:id', validarToken, puedeVerReportes, asyncHandler(async (req, res) => {
  const id = req.params.id;
  const muestreo = await iso.obtenerMuestreoConLote(id);
  if (!muestreo) return res.status(404).json({ error: 'Muestreo no encontrado' });
  const defectos = await iso.obtenerDefectosDeMuestreo(id);
  const { criticidad, totalDefectos } = calcularCriticidad(muestreo, defectos);
  const porcentaje = muestreo.cantidad_muestreada > 0
    ? ((totalDefectos / muestreo.cantidad_muestreada) * 100).toFixed(2) + '%'
    : '0%';
  res.json({ muestreo, defectos, criticidad, totalDefectos, porcentaje });
}));

module.exports = router;
