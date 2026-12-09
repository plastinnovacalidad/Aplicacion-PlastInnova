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
const inf = require('../data/informativo');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== REPORTE INFORMATIVO (MIGRACIÓN #76) ========================
// 03/12/2026, pedido por Julio: comunicados de Calidad (título, texto y
// hasta 4 fotos, MIGRACIÓN #77). Al guardar, la tablet arma una imagen con el título, la
// foto y el texto y la sube aquí (POST /informativo/:id/imagen):
//   - queda una copia en el servidor (uploads/evidencias/informativo), que
//     es la que se ve en el historial y la que se manda por WhatsApp;
//   - se copia a la carpeta 20.Reporte Informativo de Calidad como
//     "RI-AAAA-NNNN - Título.png" (si P: no está, se avisa y se puede
//     reintentar; el reporte queda guardado igual);
//   - el bot de la app la manda al WhatsApp de quien guardó (con el título).
// Permisos:
//   informativo.crear -> crear, editar y eliminar los propios, y ver todos
//   informativo.ver   -> solo consultar
const PERMISOS_MODULO = ['informativo.crear', 'informativo.ver'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);
const puedeCrear = requerirPermiso('informativo.crear');

const CARPETA_FOTOS = path.join(EVIDENCIAS_DIR, 'informativo', 'fotos');
const CARPETA_IMG_LOCAL = path.join(EVIDENCIAS_DIR, 'informativo', 'imagenes');
// Carpeta de Calidad (debe existir; no se crea). Se puede cambiar con
// CARPETA_INFORMATIVO_IMAGENES en el .env.
const CARPETA_IMAGENES = process.env.CARPETA_INFORMATIVO_IMAGENES
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\20.Reporte Informativo';
const MIMES_FOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

const esCreador = (r, u) => Number(r.creado_por) === Number(u.id);
const puedeEditarU = (r, u) => esCreador(r, u) && tienePermiso(u.rol_id, 'informativo.crear');
const textoLimpio = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, max);

function fechaHoraLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return { fecha: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hora: `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` };
}

function rutaLocal(r) { return path.join(CARPETA_IMG_LOCAL, `${r.consecutivo}.png`); }
// "RI-2026-0001 - Título del reporte.png" (sin caracteres que Windows no acepta).
function nombreEnCarpeta(r) {
  const t = String(r.titulo || '').normalize('NFC').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80);
  return t ? `${r.consecutivo} - ${t}.png` : `${r.consecutivo}.png`;
}
// Texto que acompaña la imagen en WhatsApp: solo el título (03/12/2026, Julio).
function pie(r) { return r.titulo; }

// Lo que ve la pantalla de cada reporte. fotos (solo en el detalle): [{ id }].
function vista(r, u, fotos) {
  const local = fs.existsSync(rutaLocal(r));
  const nFotos = fotos ? fotos.length : (Number(r.n_fotos) || (r.foto_archivo ? 1 : 0));
  return {
    id: r.id, consecutivo: r.consecutivo, fecha: r.fecha, hora: r.hora, titulo: r.titulo, texto: r.texto,
    tiene_foto: nFotos > 0, n_fotos: nFotos,
    fotos: fotos ? fotos.map(f => ({ id: f.id })) : undefined,
    creado_por: r.creado_por, creado_por_nombre: r.creado_por_nombre,
    creado_en: r.creado_en, actualizado_en: r.actualizado_en,
    tiene_imagen: local,
    img_nombre: r.img_nombre || null,
    // La carpeta queda pendiente si nunca se copió o si se editó después.
    carpeta_pendiente: !r.img_nombre || !r.img_generada_en || String(r.img_generada_en) < String(r.actualizado_en || ''),
    puedeEditar: puedeEditarU(r, u),
  };
}

async function cargar(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Id inválido' }); return null; }
  const r = await inf.buscar(id);
  if (!r) { res.status(404).json({ error: 'Reporte no encontrado' }); return null; }
  return r;
}

async function auditar(req, r, accion, detalle) {
  await registrarCambio({
    modulo: 'Reporte informativo', entidad: 'informativos', entidadId: r.id, accion,
    detalle: `${r.consecutivo}: ${detalle} — por ${req.usuario.nombre}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
}

// Foto del formulario: se valida el contenido real, se endereza y se deja
// en JPG de máximo 1600 px. Devuelve el nombre del archivo guardado.
async function guardarFoto(file) {
  let tipo = null;
  try { tipo = await FileType.fromFile(file.path); } catch (e) { tipo = null; }
  if (!tipo || !MIMES_FOTO.includes(tipo.mime)) {
    const e = new Error('El archivo no es una foto válida.'); e.status = 400; e.publico = true; throw e;
  }
  await fs.promises.mkdir(CARPETA_FOTOS, { recursive: true });
  const nombre = `ri_${Date.now()}_${Math.round(Math.random() * 1e6)}.jpg`;
  await sharp(file.path).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toFile(path.join(CARPETA_FOTOS, nombre));
  return nombre;
}
// Borra los temporales de multer (una foto, varias o la imagen).
const borrarTmp = (req) => {
  const lista = [];
  if (req.file) lista.push(req.file);
  if (Array.isArray(req.files)) lista.push(...req.files);
  else if (req.files) Object.values(req.files).forEach(v => lista.push(...v));
  lista.forEach(f => { if (f && f.path) fs.promises.unlink(f.path).catch(() => {}); });
};
// Fotos que llegan en el formulario: 'fotos' (varias) y 'foto' (pantallas
// abiertas con la versión anterior).
const multerFotos = upload.fields([{ name: 'fotos', maxCount: inf.MAX_FOTOS }, { name: 'foto', maxCount: 1 }]);
// Más fotos de las permitidas (u otro error de la subida) -> 400 con mensaje.
function subirFotos(req, res, next) {
  multerFotos(req, res, (err) => {
    if (!err) return next();
    borrarTmp(req);
    const exceso = err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT';
    res.status(400).json({ error: exceso ? `Máximo ${inf.MAX_FOTOS} fotos por reporte` : 'No se pudieron recibir las fotos (máximo 20 MB cada una).' });
  });
}
const fotosRecibidas = (req) => [...((req.files && req.files.fotos) || []), ...((req.files && req.files.foto) || [])];

function validar(body) {
  const titulo = textoLimpio(body.titulo, inf.MAX_TITULO).replace(/\n+/g, ' ');
  const texto = textoLimpio(body.texto, inf.MAX_TEXTO);
  if (!titulo) return { error: 'Escribe el título' };
  if (!texto) return { error: 'Escribe el texto del reporte' };
  return { titulo, texto };
}

// Copia la imagen del servidor a la carpeta 20.Reporte Informativo.
// Nunca lanza: { ok, ruta } o { ok: false, error }.
async function copiarACarpeta(r) {
  try {
    try {
      const st = await fs.promises.stat(CARPETA_IMAGENES);
      if (!st.isDirectory()) throw new Error('no es carpeta');
    } catch (e) {
      return { ok: false, error: 'La carpeta 20.Reporte Informativo no está disponible. Revisa que la unidad P: esté conectada.' };
    }
    const nombre = nombreEnCarpeta(r);
    const destino = path.join(CARPETA_IMAGENES, nombre);
    const temporal = destino + '.tmp';
    await fs.promises.copyFile(rutaLocal(r), temporal);
    try { await moverArchivoAsync(temporal, destino); } catch (e) { await fs.promises.unlink(temporal).catch(() => {}); throw e; }
    // Si cambió el título, la imagen con el nombre anterior pasa a _Eliminados.
    if (r.img_nombre && r.img_nombre !== nombre) await aEliminados(r.img_nombre);
    await inf.guardarImagen(r.id, nombre);
    return { ok: true, ruta: nombre };
  } catch (e) {
    console.error('⚠️ No se pudo copiar la imagen del reporte informativo', r.consecutivo, 'a la carpeta:', e.message);
    const ocupado = e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES';
    return { ok: false, error: ocupado ? 'La imagen está abierta en otro equipo o programa. Ciérrala y vuelve a intentar.' : `No se pudo guardar en la carpeta (${e.code || e.message}).` };
  }
}

async function aEliminados(nombre) {
  try {
    const origen = path.join(CARPETA_IMAGENES, path.basename(nombre));
    if (!fs.existsSync(origen)) return;
    const dir = path.join(CARPETA_IMAGENES, '_Eliminados');
    await fs.promises.mkdir(dir, { recursive: true });
    const ext = path.extname(nombre);
    const base = path.basename(nombre, ext);
    let destino = path.join(dir, path.basename(nombre));
    for (let i = 2; fs.existsSync(destino) && i < 200; i++) destino = path.join(dir, `${base}_${i}${ext}`);
    await moverArchivoAsync(origen, destino);
  } catch (e) {
    console.error('⚠️ No se pudo mover a _Eliminados la imagen', nombre, e.message);
  }
}

// ---------------------------------------------------------------- catálogo
router.get('/informativo/catalogos', validarToken, puedeEntrar, (req, res) => {
  res.json({
    puedeCrear: tienePermiso(req.usuario.rol_id, 'informativo.crear'),
    maxTitulo: inf.MAX_TITULO, maxTexto: inf.MAX_TEXTO, maxFotos: inf.MAX_FOTOS,
    usuario: { id: req.usuario.id, nombre: req.usuario.nombre },
  });
});

// ---------------------------------------------------------------- lista y detalle
router.get('/informativo', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const fv = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const filas = await inf.listar({ desde: fv(req.query.desde), hasta: fv(req.query.hasta), q: textoLimpio(req.query.q, 100) || null });
  res.json({ reportes: filas.map(r => vista(r, req.usuario)) });
}));

router.get('/informativo/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  res.json(vista(r, req.usuario, await inf.fotosDe(r)));
}));

// Cada foto del reporte (id de informativos_fotos, o 'l' la de antes de #77).
router.get('/informativo/:id/fotos/:fid', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  const f = (await inf.fotosDe(r)).find(x => x.id === String(req.params.fid));
  const ruta = f ? path.join(CARPETA_FOTOS, path.basename(f.archivo)) : null;
  if (!ruta || !fs.existsSync(ruta)) return res.status(404).json({ error: 'Foto no encontrada' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(ruta);
}));

router.get('/informativo/:id/foto', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  const primera = (await inf.fotosDe(r))[0];
  const ruta = primera ? path.join(CARPETA_FOTOS, path.basename(primera.archivo)) : null;
  if (!ruta || !fs.existsSync(ruta)) return res.status(404).json({ error: 'Este reporte no tiene foto' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(ruta);
}));

router.get('/informativo/:id/imagen', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  const ruta = rutaLocal(r);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'Este reporte todavía no tiene imagen' });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(nombreEnCarpeta(r))}"`);
  res.type('png');
  res.sendFile(ruta);
}));

// ---------------------------------------------------------------- crear / editar / eliminar
router.post('/informativo', validarToken, puedeCrear, subirFotos, asyncHandler(async (req, res) => {
  try {
    const d = validar(req.body || {});
    if (d.error) { borrarTmp(req); return res.status(400).json({ error: d.error }); }
    const recibidas = fotosRecibidas(req);
    if (recibidas.length > inf.MAX_FOTOS) { borrarTmp(req); return res.status(400).json({ error: `Máximo ${inf.MAX_FOTOS} fotos por reporte` }); }
    const fotos = [];
    for (const f of recibidas) fotos.push(await guardarFoto(f));
    borrarTmp(req);
    const { fecha, hora } = fechaHoraLocal();
    const creado = await inf.crear({ ...d, fotos, usuario: req.usuario, fecha, hora });
    const r = await inf.buscar(creado.id);
    await auditar(req, r, 'Creación', `${d.titulo}${fotos.length ? ` · ${fotos.length} foto(s)` : ''}`);
    res.status(201).json(vista(r, req.usuario, await inf.fotosDe(r)));
  } catch (e) {
    borrarTmp(req);
    if (e.publico) return res.status(e.status || 400).json({ error: e.message });
    throw e;
  }
}));

// conservar: JSON con los id de las fotos que se dejan, en orden (las nuevas
// van después). Sin 'conservar' se dejan todas (quitar_foto=1: ninguna).
router.put('/informativo/:id', validarToken, puedeCrear, subirFotos, asyncHandler(async (req, res) => {
  try {
    const r = await cargar(req, res);
    if (!r) { borrarTmp(req); return; }
    if (!puedeEditarU(r, req.usuario)) { borrarTmp(req); return res.status(403).json({ error: 'Solo quien creó el reporte lo puede editar' }); }
    const d = validar(req.body || {});
    if (d.error) { borrarTmp(req); return res.status(400).json({ error: d.error }); }
    const actuales = await inf.fotosDe(r);
    const body = req.body || {};
    let conservar = actuales;
    if (body.conservar != null) {
      let ids = [];
      try { ids = JSON.parse(body.conservar); } catch (e) { ids = []; }
      ids = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
      conservar = ids.map(id => actuales.find(f => f.id === id)).filter(Boolean);
    } else if (String(body.quitar_foto) === '1') conservar = [];
    const recibidas = fotosRecibidas(req);
    // Pantalla anterior (un solo campo 'foto'): la foto nueva reemplaza.
    if (body.conservar == null && req.files && req.files.foto && req.files.foto.length) conservar = [];
    if (conservar.length + recibidas.length > inf.MAX_FOTOS) { borrarTmp(req); return res.status(400).json({ error: `Máximo ${inf.MAX_FOTOS} fotos por reporte` }); }
    const fotos = conservar.map(f => f.archivo);
    for (const f of recibidas) fotos.push(await guardarFoto(f));
    borrarTmp(req);
    await inf.actualizar(r.id, { ...d, fotos, usuario: req.usuario });
    const nuevo = await inf.buscar(r.id);
    await auditar(req, nuevo, 'Edición', `${d.titulo} · ${fotos.length} foto(s)`);
    res.json(vista(nuevo, req.usuario, await inf.fotosDe(nuevo)));
  } catch (e) {
    borrarTmp(req);
    if (e.publico) return res.status(e.status || 400).json({ error: e.message });
    throw e;
  }
}));

router.delete('/informativo/:id', validarToken, puedeCrear, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  if (!puedeEditarU(r, req.usuario)) return res.status(403).json({ error: 'Solo quien creó el reporte lo puede eliminar' });
  await inf.eliminar(r.id, req.usuario);
  if (r.img_nombre) await aEliminados(r.img_nombre);
  await auditar(req, r, 'Eliminación', r.titulo);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- imagen
// La tablet sube la imagen (PNG) después de guardar o editar. ?enviar=1:
// además el bot la manda al WhatsApp de quien guardó (por detrás).
router.post('/informativo/:id/imagen', validarToken, puedeCrear, upload.single('imagen'), asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) { borrarTmp(req); return; }
  if (!puedeEditarU(r, req.usuario)) { borrarTmp(req); return res.status(403).json({ error: 'Solo quien creó el reporte puede cambiar su imagen' }); }
  if (!req.file) return res.status(400).json({ error: 'No llegó la imagen' });
  const fh = await fs.promises.open(req.file.path, 'r');
  const cabecera = Buffer.alloc(8);
  try { await fh.read(cabecera, 0, 8, 0); } finally { await fh.close(); }
  if (!cabecera.equals(FIRMA_PNG)) { borrarTmp(req); return res.status(400).json({ error: 'La imagen no es un PNG' }); }
  await fs.promises.mkdir(CARPETA_IMG_LOCAL, { recursive: true });
  await moverArchivoAsync(req.file.path, rutaLocal(r));
  const carpeta = await copiarACarpeta(r);
  let whatsapp = null;
  if (req.query.enviar === '1') {
    whatsapp = await whatsappUsuario.enviarEnSegundoPlano(req.usuario, { ruta: rutaLocal(r) }, pie(r), `Reporte informativo ${r.consecutivo}`);
  }
  res.json({ carpeta, whatsapp });
}));

// Reintento de la copia en la carpeta (si P: estaba desconectada).
router.post('/informativo/:id/carpeta', validarToken, puedeCrear, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  if (!puedeEditarU(r, req.usuario)) return res.status(403).json({ error: 'Solo quien creó el reporte lo puede guardar en la carpeta' });
  if (!fs.existsSync(rutaLocal(r))) return res.status(409).json({ error: 'El reporte todavía no tiene imagen. Ábrelo y guárdalo de nuevo.' });
  const carpeta = await copiarACarpeta(r);
  if (!carpeta.ok) return res.status(503).json({ error: carpeta.error });
  res.json({ success: true, ruta: carpeta.ruta });
}));

// Botón "Enviar a mi WhatsApp" (espera el resultado).
router.post('/informativo/:id/whatsapp', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const r = await cargar(req, res);
  if (!r) return;
  if (!fs.existsSync(rutaLocal(r))) return res.status(409).json({ error: 'El reporte todavía no tiene imagen' });
  const w = await whatsappUsuario.enviarAhora(req.usuario, { ruta: rutaLocal(r) }, pie(r));
  if (!w.enviado) return res.status(w.sinTelefono ? 400 : 503).json({ error: w.motivo || 'No se pudo enviar por WhatsApp' });
  res.json({ success: true });
}));

module.exports = router;
