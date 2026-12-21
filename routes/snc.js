const fs = require('fs');
const path = require('path');
const express = require('express');
const FileType = require('file-type');
const sharp = require('sharp');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { upload } = require('../utils/upload');
const { moverArchivo, moverArchivoAsync } = require('../utils/archivos');
const { EVIDENCIAS_DIR, OBSOLETAS_DIR } = require('../settings/paths');
const { registrarCambio } = require('../data/auditoria');
const cajaRoja = require('../data/cajaRoja');
const snc = require('../data/snc');
const novedades = require('../data/novedades');
const { generarPdfSnc } = require('../utils/pdfSnc');
const { generarPdfReclamo } = require('../utils/pdfReclamoProveedor');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== SALIDAS NO CONFORMES (MIGRACIÓN #61) ========================
// Permisos:
//   snc.registrar -> registrar, editar el registro que creó y aportar al
//                    análisis (ideas, soluciones, acciones, verificación, firmas)
//   snc.ver       -> consultar todo (sin editar)
//   snc.gestion   -> editar cualquier registro, cerrar/reabrir y eliminar
// 02/12/2026 (pedido por Julio): cada persona ve solo las SNC que registró;
// quien tiene snc.gestion ve todas. Se revisa aquí en el servidor (cargar(),
// listado, seguimiento y pestañas), no solo en la pantalla.
const PERMISOS_MODULO = ['snc.registrar', 'snc.ver', 'snc.gestion'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);
const puedeAportar = requerirPermisoAlternativo(['snc.registrar', 'snc.gestion']);

const CARPETA_FOTOS = path.join(EVIDENCIAS_DIR, 'snc');
const CARPETA_FIRMAS = path.join(EVIDENCIAS_DIR, 'snc', 'firmas');
// Documentos que manda el proveedor con su respuesta (MIGRACIÓN #91).
const CARPETA_RESPUESTAS = path.join(EVIDENCIAS_DIR, 'snc', 'proveedores');
const MIMES_RESPUESTA = [...['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'], 'application/pdf'];
const MIMES_FOTO = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'];
const MAX_FOTOS = 10;

// Copia de cada PDF en la carpeta de formatos (pedido por Julio). Se puede
// cambiar con CARPETA_PDF_SNC en el .env.
const CARPETA_PDF = process.env.CARPETA_PDF_SNC
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\7.Salidas No Conformes';
// 11/12/2026 (pedido por Julio): dentro de "7.Salidas No Conformes" los PDFs
// se separan en dos carpetas: las SNC internas y los reclamos a proveedor.
const CARPETA_PDF_INTERNA = path.join(CARPETA_PDF, 'Salidas no conformes');
const CARPETA_PDF_PROVEEDOR = path.join(CARPETA_PDF, 'Reclamo a proveedores');
// La raíz también se revisa para los PDFs guardados antes de esta separación.
const CARPETAS_PDF = [CARPETA_PDF_INTERNA, CARPETA_PDF_PROVEEDOR, CARPETA_PDF];
const carpetaPdfDe = (s) => (snc.esProveedor(s) ? CARPETA_PDF_PROVEEDOR : CARPETA_PDF_INTERNA);

const esGestion = (u) => tienePermiso(u.rol_id, 'snc.gestion');
const esCreador = (s, u) => Number(s.reporta_id) === Number(u.id);
const puedeEditarRegistro = (s, u) => esGestion(u) || (esCreador(s, u) && tienePermiso(u.rol_id, 'snc.registrar'));
const puedeVerSnc = (s, u) => esGestion(u) || esCreador(s, u);
// null = todas (snc.gestion); si no, el id de quien registró.
const alcance = (u) => (esGestion(u) ? null : u.id);
const puedeAportarU = (u) => esGestion(u) || tienePermiso(u.rol_id, 'snc.registrar');

// Nombre del PDF: "SNC-2026-0014 - INY-AP1060.pdf" (la "/" de la referencia
// y demás caracteres que Windows no acepta pasan a "-").
function nombrePdf(s) {
  const ref = String(s.referencia || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  return ref ? `${s.consecutivo} - ${ref}.pdf` : `${s.consecutivo}.pdf`;
}
// Archivos de esta SNC en una carpeta (con cualquier referencia anterior).
function pdfsDeSnc(dir, consecutivo) {
  try {
    return fs.readdirSync(dir).filter(f => f === `${consecutivo}.pdf` || (f.startsWith(`${consecutivo} - `) && f.endsWith('.pdf')));
  } catch (e) { return []; }
}

const fechaValida = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const textoLimpio = (v, max) => String(v == null ? '' : v).trim().replace(/[ \t]+/g, ' ').slice(0, max);
const SI_NO = ['Si', 'No'];
const vacioTexto = (v) => v == null || String(v).trim() === '';

function fechaHoraLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return { fecha: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hora: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

// Carga la SNC de :id. Si `paraModificar`, además exige que no esté cerrada.
async function cargar(req, res, paraModificar = false) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Id inválido' }); return null; }
  const s = await snc.buscarSnc(id);
  if (!s) { res.status(404).json({ error: 'Salida no conforme no encontrada' }); return null; }
  // Una SNC de otra persona se responde como no encontrada (sin snc.gestion),
  // salvo que se la hayan compartido (MIGRACIÓN #81, "Es la misma").
  if (!puedeVerSnc(s, req.usuario) && !(await snc.estaCompartida(s.id, req.usuario.id))) { res.status(404).json({ error: 'Salida no conforme no encontrada' }); return null; }
  if (paraModificar && Number(s.cerrado) === 1) {
    res.status(409).json({ error: 'Esta salida no conforme está cerrada. Para cambiarla hay que reabrirla.' });
    return null;
  }
  return s;
}

async function auditar(req, s, accion, detalle) {
  await registrarCambio({
    modulo: 'Salidas no conformes', entidad: 'snc', entidadId: s.id, accion,
    detalle: `${s.consecutivo}: ${detalle} — por ${req.usuario.nombre}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
}

// ---------------------------------------------------------------- validación del registro
async function validarRegistro(b) {
  b = b || {};
  const areaId = parseInt(b.area_id, 10);
  if (!Number.isInteger(areaId)) return { error: 'Elige el área' };
  const area = await snc.buscarArea(areaId);
  if (!area) return { error: 'El área elegida no existe o está inactiva' };
  const referencia = textoLimpio(b.referencia, 100).toUpperCase();
  if (!referencia) return { error: 'Escribe la referencia' };
  const lote = textoLimpio(b.lote, 100).toUpperCase();
  // 05/12/2026 (pedido por Julio): para registrar solo se piden área y
  // referencia; lo demás se puede completar después ("Registro incompleto").
  // Lo que sí se escribe se sigue validando.
  const vacio = (v) => v == null || String(v).trim() === '';
  const producida = vacio(b.cantidad_producida) ? null : Number(b.cantidad_producida);
  const noConforme = vacio(b.cantidad_no_conforme) ? null : Number(b.cantidad_no_conforme);
  if (producida != null && (!Number.isInteger(producida) || producida < 1 || producida > 100000000)) return { error: 'La cantidad producida no es válida' };
  if (noConforme != null && (!Number.isInteger(noConforme) || noConforme < 1)) return { error: 'La cantidad no conforme no es válida' };
  if (producida != null && noConforme != null && noConforme > producida) return { error: 'La cantidad no conforme no puede ser mayor que la producida' };
  // 30/11/2026 (MIGRACIÓN #69): ya no se pide "Descripción de la SNC".
  // 01/12/2026: también se quitó "Contención inmediata" del registro (queda
  // solo el tratamiento); lo que ya tenían las SNC anteriores se conserva.
  // 11/12/2026 (pedido por Julio): vuelve una descripción libre del problema
  // (opcional), útil sobre todo en los reclamos a proveedor.
  const descripcion = textoLimpio(b.descripcion, 1000).replace(/\r\n?/g, '\n') || null;
  const respuestas = {};
  for (const c of ['chk_funcional', 'chk_visual', 'chk_retraso', 'chk_tolerancia']) {
    if (!vacio(b[c]) && !SI_NO.includes(b[c])) return { error: 'Las 4 preguntas se responden con Sí o No' };
    respuestas[c] = SI_NO.includes(b[c]) ? b[c] : null;
  }
  // Defecto: del catálogo si el código existe; si no, texto libre.
  let defectoCodigo = textoLimpio(b.defecto_codigo, 30) || null;
  let defectoDescripcion = textoLimpio(b.defecto_descripcion, 300) || null;
  if (defectoCodigo) {
    const d = await snc.buscarDefecto(defectoCodigo);
    if (d) {
      // El catálogo trae a veces el código repetido al inicio ("I27 - CON REBABA").
      defectoDescripcion = String(d.descripcion || '');
      if (defectoDescripcion.toUpperCase().startsWith(d.codigo.toUpperCase())) defectoDescripcion = defectoDescripcion.slice(d.codigo.length).replace(/^\s*[-:]\s*/, '');
      defectoDescripcion = defectoDescripcion || d.descripcion;
    } else defectoCodigo = null;
  }
  // 01/12/2026 (pedido por Julio): el color ya no se elige en el registro;
  // sale siempre de las 4 respuestas (sin definir si falta alguna).
  const severidad = snc.severidadSugerida(respuestas);

  // 30/11/2026 (tabla única de referencias): la descripción y el enlace
  // (maestro_id) salen de la tabla única, sin importar mayúsculas ni espacios
  // de sobra. Se permite una referencia que no esté (decisión de Julio): se
  // guarda sin enlazar y la pantalla avisa.
  const delMaestro = await cajaRoja.buscarEnMaestro(referencia);

  // Un solo tratamiento para toda la SNC (MIGRACIÓN #62); se puede elegir después.
  if (!vacio(b.tratamiento) && !snc.TRATAMIENTOS.includes(b.tratamiento)) return { error: 'Elige un tratamiento válido' };

  // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor. Para Proveedor se pide
  // el nombre del proveedor; OC o factura, lote del proveedor y fecha de
  // recibo son opcionales. La cantidad "producida" es la RECIBIDA.
  const origen = b.origen === 'Proveedor' ? 'Proveedor' : 'Interno';
  const prov = { proveedor: null, oc_factura: null, lote_proveedor: null, fecha_recibo: null };
  if (origen === 'Proveedor') {
    prov.proveedor = textoLimpio(b.proveedor, 200) || null;
    if (!prov.proveedor) return { error: 'Escribe el nombre del proveedor' };
    prov.oc_factura = textoLimpio(b.oc_factura, 100) || null;
    prov.lote_proveedor = textoLimpio(b.lote_proveedor, 100).toUpperCase() || null;
    if (!vacio(b.fecha_recibo) && !fechaValida(b.fecha_recibo)) return { error: 'La fecha de recibo no es válida' };
    prov.fecha_recibo = vacio(b.fecha_recibo) ? null : b.fecha_recibo;
  }

  return {
    registro: {
      area_id: area.id, area_nombre: area.nombre, referencia, descripcion_referencia: delMaestro ? (delMaestro.descripcion || null) : null,
      maestro_id: delMaestro ? delMaestro.id : null,
      lote: lote || null, cantidad_producida: producida, cantidad_no_conforme: noConforme,
      defecto_codigo: defectoCodigo, defecto_descripcion: defectoDescripcion, descripcion,
      ...respuestas,
      severidad, tratamiento: vacio(b.tratamiento) ? null : b.tratamiento,
      origen, ...prov,
    },
  };
}

// Pasos internos (6M, plan de acción, verificación por acción) que no aplican
// a un reclamo a proveedor (MIGRACIÓN #91).
function soloInterna(res, s) {
  if (!snc.esProveedor(s)) return false;
  res.status(400).json({ error: 'Esta SNC es un reclamo a proveedor: la causa y la acción las da el proveedor (paso "Reclamo al proveedor").' });
  return true;
}

// ---------------------------------------------------------------- catálogos
router.get('/snc/catalogos', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({
    areas: await snc.listarAreasActivas(),
    ramas: snc.RAMAS, estadosIdea: snc.ESTADOS_IDEA, tratamientos: snc.TRATAMIENTOS,
    tiposAccion: snc.TIPOS_ACCION, estadosAccion: snc.ESTADOS_ACCION, rolesFirma: snc.ROLES_FIRMA,
    severidades: snc.SEVERIDADES, estados: snc.ESTADOS_SNC, diasVerificacion: snc.DIAS_VERIFICACION,
    origenes: snc.ORIGENES, estadosReclamo: snc.ESTADOS_RECLAMO, diasRespuestaProveedor: snc.DIAS_RESPUESTA_PROVEEDOR,
    puedeRegistrar: puedeAportarU(req.usuario), esGestion: esGestion(req.usuario),
    veTodas: esGestion(req.usuario),
  });
}));

// 30/11/2026: la pantalla de SNC ya no descarga las referencias (las busca en
// /api/maestro/items mientras se escribe). Esta ruta queda por si una pestaña
// abierta con la versión anterior la pide; responde con la tabla única.
router.get('/snc/maestro', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const maestro = await cajaRoja.leerMaestroCentral();
  if (req.query.version && maestro.actualizado && req.query.version === maestro.actualizado) {
    return res.json({ sinCambios: true, actualizado: maestro.actualizado, total: maestro.total });
  }
  res.json({ actualizado: maestro.actualizado, total: maestro.total, items: maestro.items });
}));

router.get('/snc/defectos', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await snc.buscarDefectos(textoLimpio(req.query.q, 60)));
}));

// Proveedores ya usados, para autocompletar (MIGRACIÓN #91). Va antes de /snc/:id.
router.get('/snc/proveedores', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await snc.buscarProveedores(textoLimpio(req.query.q, 100)));
}));

// "Reclamo" desde un lote de proveedor rechazado en Muestreos ISO 2859-1
// (MIGRACIÓN #91): datos para llenar la SNC nueva.
router.get('/snc/desde-iso/:lote', validarToken, requerirPermiso('snc.registrar'), asyncHandler(async (req, res) => {
  const lote = await snc.datosLoteIso(String(req.params.lote || '').slice(0, 100));
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado en Muestreos ISO 2859-1' });
  if (lote.modulo !== 'Recepcion') return res.status(400).json({ error: 'El reclamo a proveedor se hace desde un lote de recepción (proveedor)' });
  if (lote.snc_id) {
    const s = await snc.buscarSnc(lote.snc_id);
    const ver = s && (puedeVerSnc(s, req.usuario) || await snc.estaCompartida(s.id, req.usuario.id));
    return res.json({ ...lote, snc_consecutivo: s ? s.consecutivo : null, snc_visible: !!ver });
  }
  res.json(lote);
}));

// ---------------------------------------------------------------- seguimiento
// Verificaciones de eficacia próximas o vencidas y acciones vencidas, para
// la tarjeta del portal (MIGRACIÓN #69). Va antes de /snc/:id.
router.get('/snc/seguimiento/resumen', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await snc.resumenSeguimiento(alcance(req.usuario)));
}));

// Pestañas Causas raíz / Soluciones y acciones / Verificaciones (02/12/2026).
router.get('/snc/seguimiento/panel', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await snc.panelSeguimiento({ reportaId: alcance(req.usuario) }));
}));

// ---------------------------------------------------------------- listado y detalle
router.get('/snc', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const areaId = parseInt(req.query.area_id, 10);
  res.json(await snc.listarSnc({
    desde: fechaValida(req.query.desde) ? req.query.desde : null,
    hasta: fechaValida(req.query.hasta) ? req.query.hasta : null,
    areaId: Number.isInteger(areaId) ? areaId : null,
    estado: snc.ESTADOS_SNC.includes(req.query.estado) ? req.query.estado : null,
    q: textoLimpio(req.query.q, 100) || null,
    origen: snc.ORIGENES.includes(req.query.origen) ? req.query.origen : null,
    proveedor: textoLimpio(req.query.proveedor, 100) || null,
    seguimiento: req.query.seguimiento === '1',
    reportaId: alcance(req.usuario),
  }));
}));

router.get('/snc/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const completa = await snc.obtenerSncCompleta(s.id);
  res.json({
    ...completa,
    fotos: completa.fotos.map(f => ({ id: f.id, nombre_original: f.nombre_original })),
    firmas: completa.firmas.map(({ archivo, ...f }) => f),
    puedeEditarRegistro: puedeEditarRegistro(s, req.usuario) && Number(s.cerrado) !== 1,
    compartidaConmigo: !puedeVerSnc(s, req.usuario),
    puedeAportar: puedeAportarU(req.usuario) && Number(s.cerrado) !== 1,
    esGestion: esGestion(req.usuario),
  });
}));

// ---------------------------------------------------------------- posibles repetidas (05/12/2026)
// Antes de registrar: SNC con la misma referencia y el mismo defecto
// (abiertas y cerradas en los últimos 90 días). Se muestra un resumen de
// todas, aunque las haya registrado otra persona, para que decida si es la
// misma. Va antes de /snc/:id.
const datosRepetida = (b) => ({
  referencia: textoLimpio((b || {}).referencia, 100).toUpperCase(),
  defecto_codigo: textoLimpio((b || {}).defecto_codigo, 30) || null,
  defecto_descripcion: textoLimpio((b || {}).defecto_descripcion, 300) || null,
});
router.post('/snc/repetidas', validarToken, requerirPermiso('snc.registrar'), asyncHandler(async (req, res) => {
  const lista = await snc.posiblesRepetidas(datosRepetida(req.body));
  const visibles = [];
  for (const x of lista) {
    visibles.push({
      id: x.id, consecutivo: x.consecutivo, fecha: x.fecha, reporta_nombre: x.reporta_nombre, area_nombre: x.area_nombre,
      referencia: x.referencia, lote: x.lote, defecto_codigo: x.defecto_codigo, defecto_descripcion: x.defecto_descripcion,
      cantidad_producida: x.cantidad_producida, cantidad_no_conforme: x.cantidad_no_conforme, estado: x.estado,
      causa_raiz: x.causa_raiz, acciones: x.acciones, cerrado: Number(x.cerrado) === 1,
      esMia: esCreador(x, req.usuario), yaLaVeo: puedeVerSnc(x, req.usuario) || await snc.estaCompartida(x.id, req.usuario.id),
    });
  }
  res.json({ repetidas: visibles });
}));

// "Es la misma, abrir esa": si no la puede ver, se le comparte. Solo si de
// verdad coincide (misma referencia y defecto) con lo que estaba registrando.
router.post('/snc/:id/unirme', validarToken, requerirPermiso('snc.registrar'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Id inválido' });
  const s = await snc.buscarSnc(id);
  if (!s) return res.status(404).json({ error: 'Salida no conforme no encontrada' });
  if (puedeVerSnc(s, req.usuario) || await snc.estaCompartida(s.id, req.usuario.id)) return res.json({ success: true, id: s.id });
  const coincide = (await snc.posiblesRepetidas(datosRepetida(req.body))).some(x => Number(x.id) === s.id);
  if (!coincide) return res.status(403).json({ error: 'Esa SNC no tiene la misma referencia y el mismo defecto' });
  await snc.compartirSnc(s.id, req.usuario);
  await auditar(req, s, 'Edición', `compartida con ${req.usuario.nombre} (registraba la misma referencia y defecto)`);
  res.json({ success: true, id: s.id, compartida: true });
}));

// ---------------------------------------------------------------- crear / editar registro
router.post('/snc', validarToken, requerirPermiso('snc.registrar'), asyncHandler(async (req, res) => {
  const datos = await validarRegistro(req.body);
  if (datos.error) return res.status(400).json({ error: datos.error });
  // Desde un lote de proveedor de Muestreos ISO 2859-1 (MIGRACIÓN #91): un
  // solo reclamo por lote.
  const idLote = textoLimpio((req.body || {}).iso_lote_id, 100);
  if (idLote) {
    const lote = await snc.datosLoteIso(idLote);
    if (!lote) return res.status(404).json({ error: 'El lote de Muestreos no existe' });
    if (lote.modulo !== 'Recepcion') return res.status(400).json({ error: 'El reclamo a proveedor se hace desde un lote de recepción (proveedor)' });
    if (lote.snc_id) return res.status(409).json({ error: 'Ese lote ya tiene un reclamo registrado', id: lote.snc_id });
    if (datos.registro.origen !== 'Proveedor') return res.status(400).json({ error: 'Un reclamo desde un lote de recepción debe ser de origen Proveedor' });
    datos.registro.iso_lote_id = lote.id_lote;
  }
  const { fecha, hora } = fechaHoraLocal();
  const creada = await snc.crearSnc({ ...datos, usuario: req.usuario, fecha, hora });
  const r = datos.registro;
  await auditar(req, creada, 'Creación', `${r.origen === 'Proveedor' ? `reclamo a proveedor ${r.proveedor}${r.iso_lote_id ? ` (lote ${r.iso_lote_id} de Muestreos)` : ''} · ` : ''}${r.referencia} · ${r.area_nombre} · ${r.cantidad_no_conforme != null ? r.cantidad_no_conforme + ' no conformes' : 'sin cantidades'} · ${r.tratamiento || 'sin tratamiento'}${snc.faltantesRegistro(r).length ? ' · registro incompleto' : ''}`);
  res.status(201).json(creada);
}));

// "Pasar a SNC" desde Novedades de planta (MIGRACIÓN #71, 01/12/2026): la
// pantalla crea la SNC con los datos de la novedad y luego llama aquí para
// copiar las fotos del hallazgo y dejar la novedad enlazada a la SNC.
router.post('/snc/:id/desde-novedad/:nid', validarToken, requerirPermiso('snc.registrar'), asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const n = await novedades.buscarNovedad(parseInt(req.params.nid, 10));
  // MIGRACIÓN #100: solo se puede pasar a SNC una novedad que la persona
  // pueda ver (las propias, las de su rol o todas con 'ver_todas').
  if (!novedades.puedeVerNovedad(n, req.usuario, tienePermiso(req.usuario.rol_id, 'novedades.ver_todas'))) {
    return res.status(404).json({ error: 'Novedad no encontrada' });
  }
  if (n.snc_id) return res.status(409).json({ error: 'Esa novedad ya está enlazada a otra SNC' });
  const origen = path.join(EVIDENCIAS_DIR, 'novedades');
  const fotos = await novedades.fotosDeNovedad(n.id, 'antes');
  let copiadas = 0;
  await fs.promises.mkdir(CARPETA_FOTOS, { recursive: true });
  for (const f of fotos.slice(0, MAX_FOTOS)) {
    try {
      const ext = path.extname(f.archivo) || '.jpg';
      const nombre = `${s.consecutivo}_N${n.id}_${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
      await fs.promises.copyFile(path.join(origen, f.archivo), path.join(CARPETA_FOTOS, nombre));
      await snc.agregarFoto(s.id, nombre, f.nombre_original || `Novedad #${n.id}`);
      copiadas++;
    } catch (e) {
      console.error('⚠️ No se pudo copiar una foto de la novedad', n.id, 'a', s.consecutivo, e.message);
    }
  }
  await novedades.vincularSnc(n.id, s.id, req.usuario);
  await auditar(req, s, 'Edición', `creada desde la novedad de planta #${n.id} (${copiadas} foto(s) copiadas)`);
  res.json({ success: true, fotos: copiadas });
}));

router.put('/snc/:id', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (!puedeEditarRegistro(s, req.usuario)) return res.status(403).json({ error: 'Solo quien registró esta SNC (o Calidad con permiso de gestión) puede editar el registro' });
  const datos = await validarRegistro(req.body);
  if (datos.error) return res.status(400).json({ error: datos.error });
  // Cambiar el origen (MIGRACIÓN #91) solo si no hay trabajo del otro tipo.
  const eraProveedor = snc.esProveedor(s);
  const seraProveedor = datos.registro.origen === 'Proveedor';
  if (eraProveedor !== seraProveedor) {
    const c = await snc.obtenerSncCompleta(s.id);
    if (seraProveedor && (c.ideas.length || c.acciones.length)) return res.status(400).json({ error: 'Esta SNC ya tiene análisis o acciones internas: no se puede pasar a reclamo a proveedor.' });
    if (!seraProveedor && (s.reclamo_enviado || c.respuestas.length)) return res.status(400).json({ error: 'El reclamo ya se envió al proveedor: no se puede pasar a origen Interno.' });
    if (!seraProveedor && s.iso_lote_id) return res.status(400).json({ error: 'Esta SNC se creó desde un lote de proveedor de Muestreos: debe seguir como reclamo a proveedor.' });
  }
  await snc.actualizarRegistro(s.id, { ...datos, usuario: req.usuario });
  await auditar(req, s, 'Edición', 'registro editado');
  res.json({ success: true });
}));

// ---------------------------------------------------------------- análisis (problema)
router.put('/snc/:id/analisis', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  await snc.actualizarAnalisis(s.id, { problema: textoLimpio(req.body.problema, 300), usuario: req.usuario });
  res.json({ success: true });
}));

// ---------------------------------------------------------------- ideas (espina de pescado)
router.post('/snc/:id/ideas', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (soloInterna(res, s)) return;
  const rama = req.body.rama;
  const texto = textoLimpio(req.body.texto, 500);
  if (!snc.CODIGOS_RAMA.includes(rama)) return res.status(400).json({ error: 'Rama no válida' });
  if (!texto) return res.status(400).json({ error: 'Escribe la idea' });
  const id = await snc.agregarIdea(s.id, { rama, texto, usuario: req.usuario });
  await snc.tocar(s.id, req.usuario);
  res.status(201).json({ id });
}));

router.put('/snc/:id/ideas/:iid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const idea = await snc.buscarIdea(s.id, parseInt(req.params.iid, 10));
  if (!idea) return res.status(404).json({ error: 'Idea no encontrada' });
  const cambios = {};
  if (req.body.texto != null) {
    cambios.texto = textoLimpio(req.body.texto, 500);
    if (!cambios.texto) return res.status(400).json({ error: 'La idea no puede quedar vacía' });
  }
  if (req.body.estado != null) {
    if (!snc.ESTADOS_IDEA.includes(req.body.estado)) return res.status(400).json({ error: 'Estado no válido' });
    // 07/12/2026 (pedido por Julio): una causa raíz que se verificó y no fue
    // eficaz queda descartada; no puede volver a ser la causa raíz.
    if (req.body.estado === 'Raiz' && idea.descartada_verif_en) {
      return res.status(400).json({ error: 'Esta causa ya se verificó y no fue eficaz. Elige otra causa raíz.' });
    }
    cambios.estado = req.body.estado;
  }
  if (req.body.rama != null) {
    if (!snc.CODIGOS_RAMA.includes(req.body.rama)) return res.status(400).json({ error: 'Rama no válida' });
    cambios.rama = req.body.rama;
  }
  await snc.actualizarIdea(s.id, idea.id, cambios);
  if (cambios.estado === 'Raiz') await auditar(req, s, 'Edición', `causa raíz: ${idea.texto}`);
  await snc.tocar(s.id, req.usuario);
  res.json({ success: true });
}));

router.delete('/snc/:id/ideas/:iid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const idea = await snc.buscarIdea(s.id, parseInt(req.params.iid, 10));
  if (!idea) return res.status(404).json({ error: 'Idea no encontrada' });
  // 07/12/2026: la causa descartada por una verificación queda como historia.
  if (idea.descartada_verif_en) return res.status(400).json({ error: 'Esta causa ya se verificó y no fue eficaz: se conserva en el análisis como historia.' });
  await snc.eliminarIdea(s.id, idea.id);
  await snc.tocar(s.id, req.usuario);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- soluciones
router.post('/snc/:id/ideas/:iid/soluciones', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (soloInterna(res, s)) return;
  const idea = await snc.buscarIdea(s.id, parseInt(req.params.iid, 10));
  if (!idea) return res.status(404).json({ error: 'Idea no encontrada' });
  const texto = textoLimpio(req.body.texto, 500);
  if (!texto) return res.status(400).json({ error: 'Escribe la posible solución' });
  const id = await snc.agregarSolucion(s.id, idea.id, { texto, usuario: req.usuario });
  await snc.tocar(s.id, req.usuario);
  res.status(201).json({ id });
}));

router.delete('/snc/:id/soluciones/:sid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const sol = await snc.buscarSolucion(s.id, parseInt(req.params.sid, 10));
  if (!sol) return res.status(404).json({ error: 'Solución no encontrada' });
  await snc.eliminarSolucion(s.id, sol.id);
  await snc.tocar(s.id, req.usuario);
  res.json({ success: true });
}));

function validarDatosAccion(b, conTexto) {
  const d = {
    tipo: snc.TIPOS_ACCION.includes(b.tipo) ? b.tipo : null,
    responsable: textoLimpio(b.responsable, 200) || null,
    area_nombre: textoLimpio(b.area_nombre, 200) || null,
    fecha_compromiso: fechaValida(b.fecha_compromiso) ? b.fecha_compromiso : null,
  };
  if (!d.tipo) return { error: 'Elige el tipo de acción' };
  if (conTexto) {
    d.texto = textoLimpio(b.texto, 500);
    if (!d.texto) return { error: 'Describe la acción' };
  }
  return d;
}

router.post('/snc/:id/soluciones/:sid/accion', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (soloInterna(res, s)) return;
  const sol = await snc.buscarSolucion(s.id, parseInt(req.params.sid, 10));
  if (!sol) return res.status(404).json({ error: 'Solución no encontrada' });
  if (sol.accion_id) return res.status(409).json({ error: 'Esta solución ya está en el plan de acción' });
  // 30/11/2026 (pedido por Julio): toda acción sale de la causa raíz.
  const idea = await snc.buscarIdea(s.id, sol.idea_id);
  if (!idea || idea.estado !== 'Raiz') return res.status(400).json({ error: 'Solo las soluciones de la causa raíz pasan al plan de acción. Marca primero la causa raíz en el paso 2.' });
  const d = validarDatosAccion(req.body || {}, false);
  if (d.error) return res.status(400).json({ error: d.error });
  if (d.tipo === 'Contención') return res.status(400).json({ error: 'La contención se registra en el paso 1 (Registro). Elige Correctiva o Preventiva.' });
  const id = await snc.pasarSolucionAAccion(s.id, sol, d, req.usuario);
  // 05/12/2026 (MIGRACIÓN #81): la verificación se programa desde que hay acciones.
  await snc.programarVerificacion(s.id);
  await snc.tocar(s.id, req.usuario);
  res.status(201).json({ id });
}));

// ---------------------------------------------------------------- acciones
// 30/11/2026 (pedido por Julio): se quitó la "acción directa". Toda acción
// sale de una solución de la causa raíz (POST /snc/:id/soluciones/:sid/accion)
// y la contención va en el registro. Se responde con un aviso por si una
// pantalla abierta con la versión anterior la pide.
router.post('/snc/:id/acciones', validarToken, puedeAportar, (req, res) => {
  res.status(400).json({ error: 'Las acciones salen de una solución de la causa raíz (paso 3). Recarga la página.' });
});

router.put('/snc/:id/acciones/:aid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const b = req.body || {};
  const d = {};
  if (b.texto != null) { d.texto = textoLimpio(b.texto, 500); if (!d.texto) return res.status(400).json({ error: 'Describe la acción' }); }
  if (b.tipo != null) { if (!snc.TIPOS_ACCION.includes(b.tipo)) return res.status(400).json({ error: 'Tipo no válido' }); d.tipo = b.tipo; }
  if (b.responsable != null) d.responsable = textoLimpio(b.responsable, 200);
  if (b.area_nombre != null) d.area_nombre = textoLimpio(b.area_nombre, 200);
  if (b.fecha_compromiso != null) d.fecha_compromiso = fechaValida(b.fecha_compromiso) ? b.fecha_compromiso : null;
  if (b.que_se_hizo != null) d.que_se_hizo = textoLimpio(b.que_se_hizo, 2000);
  if (b.estado != null) {
    if (!snc.ESTADOS_ACCION.includes(b.estado)) return res.status(400).json({ error: 'Estado no válido' });
    d.estado = b.estado;
  }
  // 07/12/2026 (MIGRACIÓN #84): una acción ya verificada no vuelve a
  // pendiente ni en curso (su verificación quedaría sin sentido).
  if (d.estado && d.estado !== 'Cerrada') {
    const c0 = await snc.obtenerSncCompleta(s.id);
    const a0 = c0.acciones.find(x => Number(x.id) === parseInt(req.params.aid, 10));
    if (a0 && a0.verif_resultado && !a0.verif_general) return res.status(400).json({ error: 'Esta acción ya se verificó: no puede volver a pendiente ni en curso. Si hace falta algo más, agrega otra acción.' });
  }
  if (d.estado === 'Cerrada') {
    const actual = await snc.buscarAccion(s.id, parseInt(req.params.aid, 10));
    const queSeHizo = d.que_se_hizo != null ? d.que_se_hizo : (actual && actual.que_se_hizo);
    if (!queSeHizo) return res.status(400).json({ error: 'Para marcar la acción como realizada escribe qué se hizo' });
  }
  const ok = await snc.actualizarAccion(s.id, parseInt(req.params.aid, 10), d);
  if (!ok) return res.status(404).json({ error: 'Acción no encontrada' });
  await snc.programarVerificacion(s.id);
  await snc.tocar(s.id, req.usuario);
  // 07/12/2026: la fecha para verificar ESTA acción (si quedó realizada).
  const cd = await snc.obtenerSncCompleta(s.id);
  const ad = cd.acciones.find(x => Number(x.id) === parseInt(req.params.aid, 10));
  res.json({ success: true, programada: ad && ad.por_verificar ? ad.verif_programada : null });
}));

router.delete('/snc/:id/acciones/:aid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const a = await snc.buscarAccion(s.id, parseInt(req.params.aid, 10));
  if (!a) return res.status(404).json({ error: 'Acción no encontrada' });
  // 07/12/2026 (MIGRACIÓN #84): la acción verificada se conserva como historia.
  const cv0 = await snc.obtenerSncCompleta(s.id);
  const av0 = cv0.acciones.find(x => Number(x.id) === a.id);
  if (av0 && av0.verif_resultado && !av0.verif_general) return res.status(400).json({ error: 'Esta acción ya se verificó: se conserva en el plan como historia.' });
  await snc.eliminarAccion(s.id, a.id);
  await snc.programarVerificacion(s.id);
  await snc.tocar(s.id, req.usuario);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- verificación, cierre
// Cada verificación queda en el historial (MIGRACIÓN #69). Si sale "No", la
// SNC vuelve a Acciones (estado calculado en data/snc.js).
router.put('/snc/:id/verificacion', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (soloInterna(res, s)) return;
  const b = req.body || {};
  // 07/12/2026 (pedido por Julio, MIGRACIÓN #84): se verifica UNA acción
  // realizada. Si sale "No", la acción queda no eficaz y la causa raíz sigue
  // igual: hay que agregarle otra acción.
  const accionId = parseInt(b.accion_id, 10);
  if (!Number.isInteger(accionId)) return res.status(400).json({ error: 'Elige la acción que vas a verificar' });
  if (!SI_NO.includes(b.eficaz)) return res.status(400).json({ error: 'Indica si la acción fue eficaz (Sí o No)' });
  const resultado = textoLimpio(b.resultado, 2000);
  if (!resultado) return res.status(400).json({ error: 'Escribe qué se revisó y qué se encontró' });
  const c = await snc.obtenerSncCompleta(s.id);
  const accion = c.acciones.find(a => Number(a.id) === accionId);
  if (!accion) return res.status(404).json({ error: 'Acción no encontrada' });
  if (accion.estado !== 'Cerrada') return res.status(400).json({ error: 'La acción se verifica cuando está realizada' });
  if (!accion.por_verificar) return res.status(400).json({ error: 'Esta acción ya se verificó' });
  const fecha = fechaValida(b.fecha) ? b.fecha : snc.hoyLocal();
  await snc.registrarVerificacion(s.id, { accionId, fecha, resultado, eficaz: b.eficaz, usuario: req.usuario });
  await auditar(req, s, 'Edición', `verificación de eficacia de la acción "${accion.texto}": ${b.eficaz === 'Si' ? 'eficaz' : 'NO eficaz (hay que agregar otra acción)'} — ${resultado}`);
  const despues = await snc.obtenerSncCompleta(s.id);
  res.json({ success: true, eficaz: b.eficaz, necesitaOtraAccion: b.eficaz === 'No' && !despues.acciones.some(a => a.por_verificar || a.estado !== 'Cerrada' || a.verif_resultado === 'Si') });
}));

// Fecha programada de la verificación (se pone sola desde que hay acciones,
// MIGRACIÓN #81; aquí se cambia a mano y queda fija). Sin fecha (vacía),
// vuelve a calcularse con las acciones.
// 07/12/2026 (MIGRACIÓN #84): la fecha ahora es de cada acción (ruta de abajo).
router.put('/snc/:id/verificacion-programada', validarToken, puedeAportar, (req, res) => {
  res.status(400).json({ error: 'Ahora la fecha para verificar se cambia en cada acción (paso 4). Recarga la página.' });
});

// Fecha para verificar UNA acción, puesta a mano. Vacía: vuelve a calcularse
// (fecha de compromiso + 30 días).
router.put('/snc/:id/acciones/:aid/verificacion-programada', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const fecha = (req.body || {}).fecha;
  if (fecha && !fechaValida(fecha)) return res.status(400).json({ error: 'Elige una fecha válida' });
  const ok = await snc.cambiarProgramadaAccion(s.id, parseInt(req.params.aid, 10), fecha || null, req.usuario);
  if (!ok) return res.status(404).json({ error: 'Acción no encontrada' });
  res.json({ success: true });
}));

router.post('/snc/:id/cerrar', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const c = await snc.obtenerSncCompleta(s.id);
  const faltan = [];
  if (c.faltantes_registro.length) faltan.push('completar el registro (' + c.faltantes_registro.join(', ') + ')');
  if (c.reclamo) {
    // Reclamo a proveedor (MIGRACIÓN #91): enviado, con respuesta del
    // proveedor y esa respuesta verificada como eficaz.
    if (c.reclamo.estado === 'Por enviar') faltan.push('enviar el reclamo al proveedor');
    else if (c.reclamo.estado === 'Esperando respuesta') faltan.push('registrar la respuesta del proveedor');
    else if (c.reclamo.estado === 'Por verificar') faltan.push('verificar la eficacia de la respuesta del proveedor');
  } else {
    if (!c.ideas.some(i => i.estado === 'Raiz')) faltan.push('marcar la causa raíz');
    if (!c.acciones.length) faltan.push('tener al menos una acción');
    if (c.acciones.some(a => a.estado !== 'Cerrada')) faltan.push('que ninguna acción quede pendiente o en curso');
    if (!c.hay_eficaz_para_cerrar) faltan.push('al menos una acción de la causa raíz verificada como eficaz');
  }
  if (!c.firmas.some(f => f.rol === 'Calidad')) faltan.push('la firma de Calidad');
  if (faltan.length) return res.status(400).json({ error: 'Para cerrar falta: ' + faltan.join(', ') + '.' });
  await snc.cerrarSnc(s.id, req.usuario);
  await auditar(req, s, 'Edición', 'cerrada');
  const carpeta = await archivarPdf(s.id);
  // 02/12/2026: el PDF de la SNC cerrada se le manda por WhatsApp a quien la cerró.
  const whatsapp = await enviarPdfWhatsappFondo(req.usuario, s.id);
  res.json({ success: true, carpeta, whatsapp });
}));

router.post('/snc/:id/reabrir', validarToken, requerirPermiso('snc.gestion'), asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await snc.reabrirSnc(s.id, req.usuario);
  await auditar(req, s, 'Edición', 'reabierta');
  res.json({ success: true });
}));

router.delete('/snc/:id', validarToken, requerirPermiso('snc.gestion'), asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await snc.eliminarSnc(s.id, req.usuario);
  await auditar(req, s, 'Eliminación', 'eliminada');
  // El PDF de la carpeta de formatos pasa a _Eliminados (no se borra).
  // 11/12/2026: se busca en la carpeta interna, la de proveedores y la raíz.
  try {
    const dir = path.join(CARPETA_PDF, '_Eliminados');
    for (const carpeta of CARPETAS_PDF) {
      const archivos = fs.existsSync(carpeta) ? pdfsDeSnc(carpeta, s.consecutivo) : [];
      if (!archivos.length) continue;
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      archivos.forEach(f => moverArchivo(path.join(carpeta, f), path.join(dir, f)));
    }
  } catch (e) {
    console.error('⚠️ No se pudo mover a _Eliminados el PDF de', s.consecutivo, e.message);
  }
  res.json({ success: true });
}));

// ---------------------------------------------------------------- reclamo a proveedor (MIGRACIÓN #91)
// Pasos: enviar el reclamo (con su PDF) -> registrar la respuesta del
// proveedor (causa, acción, fecha y documento) -> verificar su eficacia. Si
// no fue eficaz, el proveedor debe responder otra vez (nueva fecha límite).
async function cargarReclamo(req, res) {
  const s = await cargar(req, res, true);
  if (!s) return null;
  if (!snc.esProveedor(s)) { res.status(400).json({ error: 'Esta SNC no es un reclamo a proveedor' }); return null; }
  return s;
}

router.post('/snc/:id/reclamo/enviar', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargarReclamo(req, res);
  if (!s) return;
  if (s.reclamo_enviado) return res.status(409).json({ error: 'El reclamo ya está marcado como enviado' });
  const faltan = snc.faltantesRegistro(s);
  if (faltan.length) return res.status(400).json({ error: `Antes de enviar el reclamo completa el registro (falta: ${faltan.join(', ')}).` });
  const b = req.body || {};
  const fecha = fechaValida(b.fecha) ? b.fecha : snc.hoyLocal();
  const limite = fechaValida(b.limite) ? b.limite : snc.sumarDias(fecha, snc.DIAS_RESPUESTA_PROVEEDOR);
  if (limite < fecha) return res.status(400).json({ error: 'La fecha límite no puede ser antes del envío' });
  await snc.marcarReclamoEnviado(s.id, { fecha, limite, usuario: req.usuario });
  await auditar(req, s, 'Edición', `reclamo enviado al proveedor ${s.proveedor} el ${fecha} (responder a más tardar el ${limite})`);
  res.json({ success: true, limite });
}));

router.delete('/snc/:id/reclamo/enviar', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargarReclamo(req, res);
  if (!s) return;
  const c = await snc.obtenerSncCompleta(s.id);
  if (c.respuestas.length) return res.status(400).json({ error: 'Ya hay respuestas del proveedor: el envío no se puede deshacer' });
  await snc.quitarEnvioReclamo(s.id, req.usuario);
  await auditar(req, s, 'Edición', 'se deshizo el envío del reclamo');
  res.json({ success: true });
}));

router.put('/snc/:id/reclamo/limite', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargarReclamo(req, res);
  if (!s) return;
  if (!s.reclamo_enviado) return res.status(400).json({ error: 'Primero marca el reclamo como enviado' });
  const limite = (req.body || {}).limite;
  if (!fechaValida(limite)) return res.status(400).json({ error: 'Elige una fecha límite válida' });
  await snc.cambiarLimiteReclamo(s.id, limite, req.usuario);
  await auditar(req, s, 'Edición', `fecha límite de respuesta del proveedor: ${limite}`);
  res.json({ success: true });
}));

// Respuesta del proveedor: causa y acción obligatorias; documento opcional
// (PDF o foto, como llegó por correo).
router.post('/snc/:id/reclamo/respuestas', validarToken, puedeAportar, upload.single('archivo'), asyncHandler(async (req, res) => {
  const borrarTmp = () => { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); };
  const s = await cargarReclamo(req, res);
  if (!s) { borrarTmp(); return; }
  const c = await snc.obtenerSncCompleta(s.id);
  if (c.reclamo.estado === 'Por enviar') { borrarTmp(); return res.status(400).json({ error: 'Primero marca el reclamo como enviado' }); }
  if (c.reclamo.estado !== 'Esperando respuesta') { borrarTmp(); return res.status(400).json({ error: 'La última respuesta del proveedor aún no se ha verificado (o ya fue eficaz)' }); }
  const b = req.body || {};
  const causa = textoLimpio(b.causa, 2000);
  const accion = textoLimpio(b.accion, 2000);
  if (!causa) { borrarTmp(); return res.status(400).json({ error: 'Escribe la causa que encontró el proveedor' }); }
  if (!accion) { borrarTmp(); return res.status(400).json({ error: 'Escribe la acción que tomó el proveedor' }); }
  if (!vacioTexto(b.fecha_accion) && !fechaValida(b.fecha_accion)) { borrarTmp(); return res.status(400).json({ error: 'La fecha de la acción no es válida' }); }
  const fechaRespuesta = fechaValida(b.fecha_respuesta) ? b.fecha_respuesta : snc.hoyLocal();
  let archivo = null, nombreOriginal = null;
  if (req.file) {
    let tipo = null;
    try { tipo = await FileType.fromFile(req.file.path); } catch (e) { tipo = null; }
    if (!tipo || !MIMES_RESPUESTA.includes(tipo.mime)) { borrarTmp(); return res.status(400).json({ error: 'El documento debe ser un PDF o una foto' }); }
    if (!fs.existsSync(CARPETA_RESPUESTAS)) fs.mkdirSync(CARPETA_RESPUESTAS, { recursive: true });
    archivo = `${s.consecutivo}_respuesta_${Date.now()}-${Math.round(Math.random() * 1e6)}.${tipo.ext}`;
    moverArchivo(req.file.path, path.join(CARPETA_RESPUESTAS, archivo));
    nombreOriginal = String(req.file.originalname || '').slice(0, 250);
  }
  const id = await snc.agregarRespuesta(s.id, { fecha_respuesta: fechaRespuesta, causa, accion, fecha_accion: vacioTexto(b.fecha_accion) ? null : b.fecha_accion, archivo, nombre_original: nombreOriginal }, req.usuario);
  await auditar(req, s, 'Edición', `respuesta del proveedor ${s.proveedor} (${fechaRespuesta}): causa "${causa}" · acción "${accion}"`);
  res.status(201).json({ id });
}));

router.get('/snc/:id/reclamo/respuestas/:rid/archivo', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const r = await snc.buscarRespuesta(s.id, parseInt(req.params.rid, 10));
  if (!r || !r.archivo) return res.status(404).json({ error: 'Documento no encontrado' });
  const ruta = path.join(CARPETA_RESPUESTAS, r.archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'El documento ya no está disponible en el servidor.' });
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(r.nombre_original || r.archivo)}"`);
  res.sendFile(ruta);
}));

router.delete('/snc/:id/reclamo/respuestas/:rid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargarReclamo(req, res);
  if (!s) return;
  const r = await snc.buscarRespuesta(s.id, parseInt(req.params.rid, 10));
  if (!r) return res.status(404).json({ error: 'Respuesta no encontrada' });
  if (r.verif_eficaz) return res.status(400).json({ error: 'Esta respuesta ya se verificó: se conserva como historia.' });
  if (!esGestion(req.usuario) && Number(r.registrado_por_id) !== Number(req.usuario.id)) return res.status(403).json({ error: 'Solo quien registró la respuesta (o gestión) la puede quitar' });
  await snc.eliminarRespuesta(s.id, r.id, req.usuario);
  if (r.archivo) {
    try {
      const origen = path.join(CARPETA_RESPUESTAS, r.archivo);
      if (fs.existsSync(origen)) {
        const dir = path.join(OBSOLETAS_DIR, 'snc');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        moverArchivo(origen, path.join(dir, r.archivo));
      }
    } catch (e) { console.error('⚠️ No se pudo mover a obsoletas el documento', r.archivo, e.message); }
  }
  await auditar(req, s, 'Edición', `respuesta del proveedor quitada (${r.fecha_respuesta})`);
  res.json({ success: true });
}));

router.put('/snc/:id/reclamo/respuestas/:rid/verificacion', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargarReclamo(req, res);
  if (!s) return;
  const c = await snc.obtenerSncCompleta(s.id);
  const rid = parseInt(req.params.rid, 10);
  const r = c.respuestas.find(x => Number(x.id) === rid);
  if (!r) return res.status(404).json({ error: 'Respuesta no encontrada' });
  if (Number(c.reclamo.ultima_id) !== rid) return res.status(400).json({ error: 'Solo se verifica la última respuesta del proveedor' });
  if (r.verif_eficaz) return res.status(400).json({ error: 'Esta respuesta ya se verificó' });
  const b = req.body || {};
  if (!SI_NO.includes(b.eficaz)) return res.status(400).json({ error: 'Indica si la acción del proveedor fue eficaz (Sí o No)' });
  const resultado = textoLimpio(b.resultado, 2000);
  if (!resultado) return res.status(400).json({ error: 'Escribe qué se revisó y qué se encontró' });
  const fecha = fechaValida(b.fecha) ? b.fecha : snc.hoyLocal();
  await snc.verificarRespuesta(s.id, rid, { fecha, resultado, eficaz: b.eficaz, usuario: req.usuario });
  await auditar(req, s, 'Edición', `verificación de la respuesta del proveedor: ${b.eficaz === 'Si' ? 'eficaz' : 'NO eficaz (el proveedor debe responder otra vez)'} — ${resultado}`);
  const d = await snc.obtenerSncCompleta(s.id);
  res.json({ success: true, eficaz: b.eficaz, limite: d.reclamo.limite });
}));

// PDF "Reclamo al proveedor": lo que se le envía (sin el análisis ni el plan
// de acción internos de Plast Innova).
function nombrePdfReclamo(s) {
  const prov = String(s.proveedor || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `Reclamo ${s.consecutivo}${prov ? ' - ' + prov : ''}.pdf`;
}
router.get('/snc/:id/pdf-proveedor', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  if (!snc.esProveedor(s)) return res.status(400).json({ error: 'Esta SNC no es un reclamo a proveedor' });
  const completa = await snc.obtenerSncCompleta(s.id);
  const chunks = [];
  const { PassThrough } = require('stream');
  const salida = new PassThrough();
  salida.on('data', c => chunks.push(c));
  await generarPdfReclamo(completa, { carpetaFotos: CARPETA_FOTOS }, salida);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(nombrePdfReclamo(s))}"`);
  res.set('Cache-Control', 'no-store');
  res.send(Buffer.concat(chunks));
}));

// ---------------------------------------------------------------- fotos
router.post('/snc/:id/fotos', validarToken, puedeAportar, upload.single('foto'), asyncHandler(async (req, res) => {
  const borrarTmp = () => { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); };
  if (!req.file) return res.status(400).json({ error: 'Sube una foto (JPG, PNG, WEBP, GIF o BMP de máximo 20 MB).' });
  const s = await cargar(req, res, true);
  if (!s) { borrarTmp(); return; }
  if (!puedeEditarRegistro(s, req.usuario)) { borrarTmp(); return res.status(403).json({ error: 'Solo quien registró esta SNC (o gestión) puede cambiar sus fotos' }); }
  const { n } = await snc.contarFotos(s.id);
  if (Number(n) >= MAX_FOTOS) { borrarTmp(); return res.status(400).json({ error: `Máximo ${MAX_FOTOS} fotos por SNC` }); }
  let tipo = null;
  try { tipo = await FileType.fromFile(req.file.path); } catch (e) { tipo = null; }
  if (!tipo || !MIMES_FOTO.includes(tipo.mime)) { borrarTmp(); return res.status(400).json({ error: 'El archivo no es una foto válida.' }); }
  if (!fs.existsSync(CARPETA_FOTOS)) fs.mkdirSync(CARPETA_FOTOS, { recursive: true });
  const nombre = `${s.consecutivo}_${Date.now()}-${Math.round(Math.random() * 1e6)}.${tipo.ext}`;
  moverArchivo(req.file.path, path.join(CARPETA_FOTOS, nombre));
  const id = await snc.agregarFoto(s.id, nombre, String(req.file.originalname || '').slice(0, 250));
  await snc.tocar(s.id, req.usuario);
  res.status(201).json({ id });
}));

router.get('/snc/:id/fotos/:fid', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const foto = await snc.buscarFoto(s.id, parseInt(req.params.fid, 10));
  if (!foto) return res.status(404).json({ error: 'Foto no encontrada' });
  const ruta = path.join(CARPETA_FOTOS, foto.archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'La foto ya no está disponible en el servidor.' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  if (req.query.mini === '1') {
    const buffer = await sharp(ruta).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    res.type('jpeg');
    return res.send(buffer);
  }
  res.sendFile(ruta);
}));

router.delete('/snc/:id/fotos/:fid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  if (!puedeEditarRegistro(s, req.usuario)) return res.status(403).json({ error: 'Solo quien registró esta SNC (o gestión) puede cambiar sus fotos' });
  const foto = await snc.buscarFoto(s.id, parseInt(req.params.fid, 10));
  if (!foto) return res.status(404).json({ error: 'Foto no encontrada' });
  await snc.eliminarFoto(s.id, foto.id);
  try {
    const origen = path.join(CARPETA_FOTOS, foto.archivo);
    if (fs.existsSync(origen)) {
      const dir = path.join(OBSOLETAS_DIR, 'snc');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      moverArchivo(origen, path.join(dir, foto.archivo));
    }
  } catch (e) { console.error('⚠️ No se pudo mover a obsoletas la foto', foto.archivo, e.message); }
  res.json({ success: true });
}));

// ---------------------------------------------------------------- firmas
// La firma llega como PNG (dibujada con el dedo en la tablet).
router.post('/snc/:id/firmas', validarToken, puedeAportar, upload.single('firma'), asyncHandler(async (req, res) => {
  const borrarTmp = () => { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); };
  if (!req.file) return res.status(400).json({ error: 'Falta la firma' });
  const s = await cargar(req, res, true);
  if (!s) { borrarTmp(); return; }
  const rol = req.body.rol;
  const nombre = textoLimpio(req.body.nombre, 200);
  const cargo = textoLimpio(req.body.cargo, 200);
  if (!snc.ROLES_FIRMA.includes(rol)) { borrarTmp(); return res.status(400).json({ error: 'Rol de firma no válido' }); }
  if (!nombre) { borrarTmp(); return res.status(400).json({ error: 'Escribe el nombre de quien firma' }); }
  let tipo = null;
  try { tipo = await FileType.fromFile(req.file.path); } catch (e) { tipo = null; }
  if (!tipo || tipo.mime !== 'image/png') { borrarTmp(); return res.status(400).json({ error: 'La firma no es válida' }); }
  if (!fs.existsSync(CARPETA_FIRMAS)) fs.mkdirSync(CARPETA_FIRMAS, { recursive: true });
  const archivo = `${s.consecutivo}_firma_${Date.now()}-${Math.round(Math.random() * 1e6)}.png`;
  moverArchivo(req.file.path, path.join(CARPETA_FIRMAS, archivo));
  const id = await snc.agregarFirma(s.id, { rol, nombre, cargo, archivo, usuario: req.usuario });
  await auditar(req, s, 'Edición', `firma de ${rol}: ${nombre}`);
  res.status(201).json({ id });
}));

router.get('/snc/:id/firmas/:fid', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const firma = await snc.buscarFirma(s.id, parseInt(req.params.fid, 10));
  if (!firma) return res.status(404).json({ error: 'Firma no encontrada' });
  const ruta = path.join(CARPETA_FIRMAS, firma.archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'La firma ya no está disponible' });
  res.sendFile(ruta);
}));

router.delete('/snc/:id/firmas/:fid', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res, true);
  if (!s) return;
  const firma = await snc.buscarFirma(s.id, parseInt(req.params.fid, 10));
  if (!firma) return res.status(404).json({ error: 'Firma no encontrada' });
  if (!esGestion(req.usuario) && Number(firma.registrado_por_id) !== Number(req.usuario.id)) {
    return res.status(403).json({ error: 'Solo quien registró esta firma (o gestión) la puede quitar' });
  }
  await snc.eliminarFirma(s.id, firma.id);
  await auditar(req, s, 'Edición', `firma quitada: ${firma.nombre}`);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- PDF
async function pdfBuffer(id) {
  const completa = await snc.obtenerSncCompleta(id);
  const chunks = [];
  const { PassThrough } = require('stream');
  const salida = new PassThrough();
  salida.on('data', c => chunks.push(c));
  await generarPdfSnc(completa, { carpetaFotos: CARPETA_FOTOS, carpetaFirmas: CARPETA_FIRMAS, ramas: snc.RAMAS }, salida);
  return { completa, buffer: Buffer.concat(chunks) };
}

// Escribe el PDF en la carpeta de formatos (temporal y luego renombre). Sin
// mkdir recursivo (con P: desconectada puede bloquear el servidor).
// Rendimiento (01/12/2026): todo con operaciones asíncronas, para que la
// escritura en la NAS no detenga el servidor. Mismo resultado y mensajes.
async function archivarPdf(id) {
  try {
    const { completa, buffer } = await pdfBuffer(id);
    const padre = path.dirname(CARPETA_PDF);
    try { await fs.promises.access(padre); } catch (e0) { const e = new Error(`No se encuentra ${padre}`); e.code = 'ENOENT'; throw e; }
    try { await fs.promises.mkdir(CARPETA_PDF); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // Reclamo a proveedor -> "Reclamo a proveedores"; SNC interna -> "Salidas
    // no conformes". La carpeta se crea si todavía no existe.
    const carpeta = carpetaPdfDe(completa);
    try { await fs.promises.mkdir(carpeta); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const nombre = nombrePdf(completa);
    const destino = path.join(carpeta, nombre);
    const temporal = destino + '.tmp';
    await fs.promises.writeFile(temporal, buffer);
    try { await moverArchivoAsync(temporal, destino); } catch (e) { await fs.promises.unlink(temporal).catch(() => { /* nada */ }); throw e; }
    // Si la referencia u origen cambió, se borra el PDF con el nombre anterior
    // en cualquiera de las carpetas (incluida la raíz, por los PDFs antiguos).
    for (const dir of CARPETAS_PDF) {
      let enCarpeta = [];
      try { enCarpeta = await fs.promises.readdir(dir); } catch (e) { enCarpeta = []; }
      const anteriores = enCarpeta.filter(f => f !== nombre && (f === `${completa.consecutivo}.pdf` || (f.startsWith(`${completa.consecutivo} - `) && f.endsWith('.pdf'))));
      for (const f of anteriores) {
        try { await fs.promises.unlink(path.join(dir, f)); } catch (e) { console.error('⚠️ No se pudo borrar el PDF anterior', f, e.message); }
      }
    }
    await snc.marcarPdfGuardado(id);
    return { ok: true, ruta: path.join(path.basename(carpeta), nombre) };
  } catch (e) {
    console.error('⚠️ No se pudo guardar el PDF de la SNC', id, 'en la carpeta de formatos:', e.message);
    const ocupado = e.code === 'EBUSY' || e.code === 'EPERM';
    return {
      ok: false,
      error: ocupado
        ? 'El PDF está abierto en otro equipo o programa. Ciérralo y vuelve a intentar.'
        : `No se pudo guardar en la carpeta de formatos (${e.code || e.message}). Revisa que la unidad P: esté conectada.`,
    };
  }
}

router.get('/snc/:id/pdf', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const { buffer } = await pdfBuffer(s.id);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(nombrePdf(s))}"`);
  res.set('Cache-Control', 'no-store');
  res.send(buffer);
}));

// ---------------------------------------------------------------- WhatsApp (02/12/2026)
// Pedido por Julio: al registrar (después de subir las fotos) y al cerrar, el
// bot de la app le manda el PDF de la SNC al WhatsApp de quien guardó
// (teléfono de su usuario). El guardado nunca depende de esto.
function pieSnc(s) {
  return [s.consecutivo, s.referencia].filter(Boolean).join(' - ');
}
async function enviarPdfWhatsappFondo(usuario, id) {
  const s = await snc.buscarSnc(id);
  return whatsappUsuario.enviarEnSegundoPlano(usuario, async () => {
    const { completa, buffer } = await pdfBuffer(id);
    return { buffer, mimetype: 'application/pdf', nombre: nombrePdf(completa) };
  }, pieSnc(s || {}), `PDF de ${(s && s.consecutivo) || 'la SNC'}`);
}

// POST /snc/:id/whatsapp -> botón "Enviar a mi WhatsApp" (espera el
// resultado). Con ?fondo=1 (al terminar de registrar) responde de una y
// manda por detrás.
router.post('/snc/:id/whatsapp', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  if (req.query.fondo === '1') {
    const r = await enviarPdfWhatsappFondo(req.usuario, s.id);
    return res.json({ whatsapp: r });
  }
  const { completa, buffer } = await pdfBuffer(s.id);
  const r = await whatsappUsuario.enviarAhora(req.usuario, { buffer, mimetype: 'application/pdf', nombre: nombrePdf(completa) }, pieSnc(s));
  if (!r || !r.enviado) return res.status(r && r.sinTelefono ? 400 : 503).json({ error: (r && r.motivo) || 'No se pudo enviar por WhatsApp' });
  res.json({ success: true });
}));

router.post('/snc/:id/archivar', validarToken, puedeAportar, asyncHandler(async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const r = await archivarPdf(s.id);
  if (!r.ok) return res.status(500).json({ error: r.error });
  res.json({ success: true, ruta: r.ruta });
}));

module.exports = router;
