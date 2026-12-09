const fs = require('fs');
const path = require('path');
const express = require('express');
const FileType = require('file-type');
const sharp = require('sharp');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { upload } = require('../utils/upload');
const { moverArchivoAsync } = require('../utils/archivos');
const { EVIDENCIAS_DIR } = require('../settings/paths');
const { registrarCambio } = require('../data/auditoria');
const ins = require('../data/inspecciones');
const { generarPdfInspeccion } = require('../utils/pdfInspeccion');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== INSPECCIÓN DE ALMACÉN (MIGRACIÓN #72) ========================
// Permisos (pedido por Julio, 01/12/2026):
//   inspecciones.registrar -> hacer inspecciones: agregar hallazgos, quitar
//                             los suyos mientras está en curso y cerrarla
//                             con la firma del responsable del almacén.
//   inspecciones.ver       -> consultar inspecciones e informes.
//   inspecciones.gestion   -> además reabrir, eliminar y trabajar en
//                             inspecciones de otros auditores.
// Las rutas de escritura usan el `uid` que genera el celular, porque la
// inspección puede crearse sin señal y llegar al servidor después.
const PERMISOS_MODULO = ['inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);
const puedeRegistrar = requerirPermisoAlternativo(['inspecciones.registrar', 'inspecciones.gestion']);

const CARPETA_FOTOS = path.join(EVIDENCIAS_DIR, 'inspecciones');
const CARPETA_FIRMAS = path.join(EVIDENCIAS_DIR, 'inspecciones', 'firmas');
const MIMES_FOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
const MAX_FOTOS = 6;
// Copia de cada informe (pedido por Julio). Se puede cambiar con
// CARPETA_PDF_INSPECCIONES en el .env. El nombre de la carpeta es el que
// dio Julio, tal cual.
const CARPETA_PDF = process.env.CARPETA_PDF_INSPECCIONES
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\6.Insepcciones';

const esGestion = (u) => tienePermiso(u.rol_id, 'inspecciones.gestion');
const puedeTrabajar = (i, u) => esGestion(u) || (Number(i.auditor_id) === Number(u.id) && tienePermiso(u.rol_id, 'inspecciones.registrar'));
const limpio = (v, max) => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max);
const uidValido = (v) => /^[A-Za-z0-9-]{8,64}$/.test(String(v || ''));
const isoValido = (v) => !isNaN(new Date(v).getTime()) && /^\d{4}-\d{2}-\d{2}T/.test(String(v || ''));

async function borrarTmp(archivos) {
  for (const f of archivos || []) await fs.promises.unlink(f.path).catch(() => {});
}

async function auditar(req, i, accion, detalle) {
  await registrarCambio({
    modulo: 'Inspección de almacén', entidad: 'inspecciones', entidadId: i.id, accion,
    detalle: `${i.consecutivo} (${i.almacen}): ${detalle} — por ${req.usuario.nombre}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
}

async function cargarPorId(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Id inválido' }); return null; }
  const i = await ins.buscar(id);
  if (!i) { res.status(404).json({ error: 'Inspección no encontrada' }); return null; }
  return i;
}

async function cargarPorUid(req, res) {
  if (!uidValido(req.params.uid)) { res.status(400).json({ error: 'Identificador inválido' }); return null; }
  const i = await ins.buscarPorUid(req.params.uid);
  if (!i) { res.status(404).json({ error: 'La inspección todavía no llega al servidor' }); return null; }
  return i;
}

// ---------------------------------------------------------------- consultas
router.get('/inspecciones/catalogos', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({
    almacenes: ins.ALMACENES, tipos: ins.TIPOS, categorias: ins.CATEGORIAS, criticidades: ins.CRITICIDADES, puntos: ins.PUNTOS,
    maxFotos: MAX_FOTOS,
    puedeRegistrar: tienePermiso(req.usuario.rol_id, 'inspecciones.registrar') || esGestion(req.usuario),
    esGestion: esGestion(req.usuario),
    usuario: { id: req.usuario.id, nombre: req.usuario.nombre },
  });
}));

router.get('/inspecciones/slots', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const almacen = ins.ALMACENES.includes(req.query.almacen) ? req.query.almacen : null;
  if (!almacen) return res.status(400).json({ error: 'Almacén inválido' });
  const filas = await ins.slotsDeAlmacen(almacen);
  res.json(filas.map(f => ({ slot: f.slot, veces: Number(f.veces), ultima: f.ultima })));
}));

router.get('/inspecciones', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await ins.listar({
    almacen: ins.ALMACENES.includes(req.query.almacen) ? req.query.almacen : null,
    estado: ['En curso', 'Cerrada'].includes(req.query.estado) ? req.query.estado : null,
  }));
}));

router.get('/inspecciones/:id(\\d+)', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  const c = await ins.obtenerCompleta(i.id);
  delete c.firma_archivo;
  c.hallazgos.forEach(h => { h.fotos = h.fotos.map(f => ({ id: f.id })); });
  res.json({
    ...c,
    tieneFirma: !!i.firma_archivo,
    puedeTrabajar: c.estado === 'En curso' && puedeTrabajar(i, req.usuario),
    esGestion: esGestion(req.usuario),
  });
}));

// ---------------------------------------------------------------- crear (por uid)
router.post('/inspecciones', validarToken, puedeRegistrar, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!uidValido(b.uid)) return res.status(400).json({ error: 'Identificador inválido' });
  if (!ins.ALMACENES.includes(b.almacen)) return res.status(400).json({ error: 'Elige el almacén' });
  if (!ins.TIPOS.includes(b.tipo)) return res.status(400).json({ error: 'Elige el tipo de inspección' });
  const acompanante = limpio(b.acompanante, 120);
  if (!acompanante) return res.status(400).json({ error: 'Escribe quién acompaña por parte del almacén' });
  const r = await ins.crear({
    uid: b.uid, almacen: b.almacen, tipo: b.tipo, acompanante,
    observacion: limpio(b.observacion, 500) || null,
    iniciada_en: isoValido(b.iniciada_en) ? b.iniciada_en : null,
  }, req.usuario);
  if (!r.yaExistia) await auditar(req, { id: r.id, consecutivo: r.consecutivo, almacen: b.almacen }, 'Creación', `inspección iniciada (${b.tipo}), acompaña ${acompanante}`);
  res.status(r.yaExistia ? 200 : 201).json({ id: r.id, consecutivo: r.consecutivo });
}));

// Hallazgo con sus fotos (al menos una). Si el uid ya llegó, no se duplica.
router.post('/inspecciones/u/:uid/hallazgos', validarToken, puedeRegistrar, upload.array('fotos', MAX_FOTOS), asyncHandler(async (req, res) => {
  const archivos = req.files || [];
  const i = await cargarPorUid(req, res);
  if (!i) { await borrarTmp(archivos); return; }
  let d;
  try { d = JSON.parse(req.body.datos || '{}'); } catch (e) { d = {}; }
  if (!uidValido(d.uid)) { await borrarTmp(archivos); return res.status(400).json({ error: 'Identificador del hallazgo inválido' }); }
  const ya = await ins.buscarHallazgoPorUid(d.uid);
  if (ya) { await borrarTmp(archivos); return res.json({ id: ya.id, yaExistia: true }); }
  if (i.estado !== 'En curso') { await borrarTmp(archivos); return res.status(409).json({ error: `La inspección ${i.consecutivo} ya está cerrada` }); }
  if (!puedeTrabajar(i, req.usuario)) { await borrarTmp(archivos); return res.status(403).json({ error: 'Solo el auditor de esta inspección (o Gestión) puede agregar hallazgos' }); }

  const slot = ins.normalizarSlot(d.slot);
  if (!slot) { await borrarTmp(archivos); return res.status(400).json({ error: 'Escribe el código del slot' }); }
  if (!ins.CATEGORIAS.includes(d.categoria)) { await borrarTmp(archivos); return res.status(400).json({ error: 'Elige la categoría' }); }
  if (!ins.CRITICIDADES.includes(d.criticidad)) { await borrarTmp(archivos); return res.status(400).json({ error: 'Elige la criticidad' }); }
  const descripcion = limpio(d.descripcion, 500);
  if (!descripcion) { await borrarTmp(archivos); return res.status(400).json({ error: 'Describe el hallazgo' }); }
  if (!archivos.length) return res.status(400).json({ error: 'Todo hallazgo necesita al menos una foto' });
  const cantidad = d.cantidad === '' || d.cantidad == null ? null : Number(d.cantidad);
  if (cantidad != null && (!Number.isInteger(cantidad) || cantidad < 0 || cantidad > 100000000)) {
    await borrarTmp(archivos); return res.status(400).json({ error: 'La cantidad no es válida' });
  }

  // Fotos: se revisa que de verdad sean imágenes y se guardan.
  await fs.promises.mkdir(CARPETA_FOTOS, { recursive: true });
  const guardadas = [];
  for (const f of archivos) {
    let tipo = null;
    try { tipo = await FileType.fromFile(f.path); } catch (e) { tipo = null; }
    if (!tipo || !MIMES_FOTO.includes(tipo.mime)) {
      await borrarTmp(archivos);
      for (const g of guardadas) await fs.promises.unlink(path.join(CARPETA_FOTOS, g.archivo)).catch(() => {});
      return res.status(400).json({ error: 'Una de las fotos no es una imagen válida' });
    }
    const nombre = `${i.consecutivo}_${slot.replace(/[^A-Z0-9-]+/g, '-')}_${Date.now()}-${Math.round(Math.random() * 1e6)}.${tipo.ext}`;
    await moverArchivoAsync(f.path, path.join(CARPETA_FOTOS, nombre));
    guardadas.push({ archivo: nombre, nombre_original: String(f.originalname || '').slice(0, 250) });
  }
  const id = await ins.agregarHallazgo(i.id, {
    uid: d.uid, slot, categoria: d.categoria, criticidad: d.criticidad, descripcion,
    referencia: limpio(d.referencia, 100).toUpperCase() || null,
    lote: limpio(d.lote, 100).toUpperCase() || null,
    cantidad,
    creado_en: isoValido(d.creado_en) ? d.creado_en : null,
  }, guardadas, req.usuario);
  res.status(201).json({ id });
}));

router.delete('/inspecciones/u/:uid/hallazgos/:huid', validarToken, puedeRegistrar, asyncHandler(async (req, res) => {
  const i = await cargarPorUid(req, res);
  if (!i) return;
  if (i.estado !== 'En curso') return res.status(409).json({ error: 'La inspección ya está cerrada' });
  if (!puedeTrabajar(i, req.usuario)) return res.status(403).json({ error: 'No puedes quitar hallazgos de esta inspección' });
  const h = await ins.buscarHallazgoPorUid(req.params.huid);
  if (!h || Number(h.inspeccion_id) !== Number(i.id)) return res.json({ success: true, noEstaba: true });
  await ins.eliminarHallazgo(i.id, h.id);
  res.json({ success: true });
}));

// Cierre: firma del responsable del almacén (PNG) y PDF a la carpeta.
router.post('/inspecciones/u/:uid/cerrar', validarToken, puedeRegistrar, upload.single('firma'), asyncHandler(async (req, res) => {
  const tmp = req.file ? [req.file] : [];
  const i = await cargarPorUid(req, res);
  if (!i) { await borrarTmp(tmp); return; }
  if (i.estado === 'Cerrada') { await borrarTmp(tmp); return res.json({ success: true, yaCerrada: true, id: i.id }); }
  if (!puedeTrabajar(i, req.usuario)) { await borrarTmp(tmp); return res.status(403).json({ error: 'Solo el auditor de esta inspección (o Gestión) puede cerrarla' }); }
  const firmaNombre = limpio(req.body.firma_nombre, 120);
  if (!firmaNombre) { await borrarTmp(tmp); return res.status(400).json({ error: 'Escribe el nombre del responsable del almacén' }); }
  if (!req.file) return res.status(400).json({ error: 'Falta la firma del responsable del almacén' });
  let tipo = null;
  try { tipo = await FileType.fromFile(req.file.path); } catch (e) { tipo = null; }
  if (!tipo || tipo.mime !== 'image/png') { await borrarTmp(tmp); return res.status(400).json({ error: 'La firma no es válida' }); }
  await fs.promises.mkdir(CARPETA_FIRMAS, { recursive: true });
  const archivo = `${i.consecutivo}_firma_${Date.now()}.png`;
  await moverArchivoAsync(req.file.path, path.join(CARPETA_FIRMAS, archivo));
  const indice = await ins.cerrar(i.id, {
    firma_nombre: firmaNombre, firma_archivo: archivo,
    observacion: limpio(req.body.observacion, 500) || null,
    terminada_en: isoValido(req.body.terminada_en) ? req.body.terminada_en : null,
  }, req.usuario);
  await auditar(req, i, 'Edición', `inspección cerrada (índice ${indice}), firmó ${firmaNombre}`);
  const carpeta = await archivarPdf(i.id);
  // 02/12/2026 (pedido por Julio): el bot manda el informe PDF, sin texto,
  // al WhatsApp de quien cerró la inspección. El PDF se arma por detrás.
  const whatsapp = await whatsappUsuario.enviarEnSegundoPlano(req.usuario, async () => {
    const { completa, buffer } = await pdfBuffer(i.id);
    return { buffer, mimetype: 'application/pdf', nombre: nombrePdf(completa) };
  }, null, `Inspección ${i.consecutivo}`);
  res.json({ success: true, id: i.id, indice, carpeta, whatsapp });
}));

router.post('/inspecciones/:id(\\d+)/reabrir', validarToken, requerirPermiso('inspecciones.gestion'), asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  await ins.reabrir(i.id);
  await auditar(req, i, 'Edición', 'reabierta');
  res.json({ success: true });
}));

router.delete('/inspecciones/:id(\\d+)', validarToken, requerirPermiso('inspecciones.gestion'), asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  await ins.eliminar(i.id, req.usuario);
  await auditar(req, i, 'Eliminación', `eliminada (${i.estado})`);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- fotos y firma
router.get('/inspecciones/:id(\\d+)/hallazgos/:hid(\\d+)/fotos/:fid(\\d+)', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  const h = await ins.buscarHallazgo(i.id, parseInt(req.params.hid, 10));
  if (!h) return res.status(404).json({ error: 'Hallazgo no encontrado' });
  const f = await ins.buscarFoto(h.id, parseInt(req.params.fid, 10));
  if (!f) return res.status(404).json({ error: 'Foto no encontrada' });
  const ruta = path.join(CARPETA_FOTOS, f.archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'La foto ya no está en el servidor' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  if (req.query.mini === '1') {
    const buf = await sharp(ruta).rotate().resize(360, 360, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer();
    res.type('jpeg');
    return res.send(buf);
  }
  res.sendFile(ruta);
}));

router.get('/inspecciones/:id(\\d+)/firma', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  if (!i.firma_archivo) return res.status(404).json({ error: 'Sin firma' });
  const ruta = path.join(CARPETA_FIRMAS, i.firma_archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'La firma ya no está en el servidor' });
  res.sendFile(ruta);
}));

// ---------------------------------------------------------------- PDF
const nombrePdf = (i) => `${i.consecutivo} - ${i.almacen}.pdf`;

async function pdfBuffer(id) {
  const completa = await ins.obtenerCompleta(id);
  const { PassThrough } = require('stream');
  const salida = new PassThrough();
  const chunks = [];
  salida.on('data', c => chunks.push(c));
  await generarPdfInspeccion(completa, { carpetaFotos: CARPETA_FOTOS, carpetaFirmas: CARPETA_FIRMAS, puntos: ins.PUNTOS }, salida);
  return { completa, buffer: Buffer.concat(chunks) };
}

// Igual que SNC: sin mkdir recursivo (con P: desconectada puede bloquear el
// servidor), todo asíncrono, temporal y luego renombre.
async function archivarPdf(id) {
  try {
    const { completa, buffer } = await pdfBuffer(id);
    const padre = path.dirname(CARPETA_PDF);
    try { await fs.promises.access(padre); } catch (e0) { const e = new Error(`No se encuentra ${padre}`); e.code = 'ENOENT'; throw e; }
    try { await fs.promises.mkdir(CARPETA_PDF); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const nombre = nombrePdf(completa);
    const destino = path.join(CARPETA_PDF, nombre);
    const temporal = destino + '.tmp';
    await fs.promises.writeFile(temporal, buffer);
    try { await moverArchivoAsync(temporal, destino); } catch (e) { await fs.promises.unlink(temporal).catch(() => {}); throw e; }
    await ins.marcarPdfGuardado(id);
    return { ok: true, ruta: nombre };
  } catch (e) {
    console.error('⚠️ No se pudo guardar el PDF de la inspección', id, 'en la carpeta:', e.message);
    const ocupado = e.code === 'EBUSY' || e.code === 'EPERM';
    return {
      ok: false,
      error: ocupado
        ? 'El PDF está abierto en otro equipo o programa. Ciérralo y vuelve a intentar.'
        : `No se pudo guardar en la carpeta de inspecciones (${e.code || e.message}). Revisa que la unidad P: esté conectada.`,
    };
  }
}

router.get('/inspecciones/:id(\\d+)/pdf', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  const { buffer } = await pdfBuffer(i.id);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(nombrePdf(i))}"`);
  res.set('Cache-Control', 'no-store');
  res.send(buffer);
}));

// "Enviar a mi WhatsApp" (02/12/2026): el informe PDF, sin texto, al
// teléfono de quien lo pide (Gestión -> Usuarios).
router.post('/inspecciones/:id(\\d+)/whatsapp', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  if (i.estado !== 'Cerrada') return res.status(400).json({ error: 'El informe se envía cuando la inspección está cerrada' });
  const { completa, buffer } = await pdfBuffer(i.id);
  const r = await whatsappUsuario.enviarAhora(req.usuario, { buffer, mimetype: 'application/pdf', nombre: nombrePdf(completa) }, null);
  if (!r.enviado) return res.status(r.sinTelefono ? 400 : 503).json({ error: r.motivo || 'No se pudo enviar por WhatsApp' });
  res.json({ success: true });
}));

router.post('/inspecciones/:id(\\d+)/archivar', validarToken, puedeRegistrar, asyncHandler(async (req, res) => {
  const i = await cargarPorId(req, res);
  if (!i) return;
  if (i.estado !== 'Cerrada') return res.status(400).json({ error: 'El informe se guarda al cerrar la inspección' });
  const r = await archivarPdf(i.id);
  if (!r.ok) return res.status(500).json({ error: r.error });
  res.json(r);
}));

module.exports = router;
