const fs = require('fs');
const path = require('path');
const express = require('express');
const FileType = require('file-type');
const sharp = require('sharp');

const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { upload } = require('../utils/upload');
const { moverArchivo, moverArchivoAsync } = require('../utils/archivos');
const { EVIDENCIAS_DIR } = require('../settings/paths');
const { registrarCambio } = require('../data/auditoria');
const nov = require('../data/novedades');
const sncDatos = require('../data/snc');
const cajaRoja = require('../data/cajaRoja');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== NOVEDADES DE PLANTA (MIGRACIÓN #68) ========================
// Permisos (pedido por Julio, 30/11/2026):
//   novedades.reportar -> entrar, reportar, compartir; editar o cambiar
//                         fotos de las que reportó él mismo.
//   novedades.gestion  -> además editar cualquiera que pueda ver y eliminar.
//   novedades.ver_todas -> ver las novedades de todos los roles. Sin él, la
//                         lista, el Análisis y el detalle muestran las que
//                         reportó la persona y las de quienes comparten su rol
//                         (MIGRACIÓN #100); una ajena responde "no encontrada".
// El seguimiento es solo en la app: WhatsApp solo se usa para compartir el
// mensaje desde el celular de quien reporta (no por el bot).
const PERMISOS_MODULO = ['novedades.reportar', 'novedades.gestion'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);
const CARPETA_FOTOS = path.join(EVIDENCIAS_DIR, 'novedades');
const MIMES_FOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
const MAX_FOTOS_POR_MOMENTO = 4;
// 11/12/2026 (pedido por Julio): 1.000 caracteres (antes 300) para la
// descripción y para "Qué se hizo de inmediato".
const MAX_DESCRIPCION = 1000;

// Imagen de cada novedad (MIGRACIÓN #75, 02/12/2026, pedido por Julio): el
// celular arma una imagen "solo texto" (la misma que se comparte por
// WhatsApp) y se guarda en la carpeta de No conformidades de Calidad con el
// nombre de la referencia ("/" y espacios cambiados por "_"); sin referencia,
// Novedad_<número>. Un archivo por novedad: otra con la misma referencia
// queda _2, _3...; al editarla se reemplaza la suya; si cambia la referencia
// o se elimina la novedad, la anterior pasa a _Eliminados. La carpeta base
// debe existir (no se crea si la unidad P: no está conectada). Se puede
// cambiar con CARPETA_NOVEDADES_IMAGENES en el .env.
const CARPETA_IMAGENES = process.env.CARPETA_NOVEDADES_IMAGENES
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\8.No conformidades';
const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

function errorPublico(mensaje, status) {
  const e = new Error(mensaje);
  e.status = status;
  e.publico = true;
  return e;
}
function baseNombreImagen(n) {
  let ref = String(n.referencia || '').normalize('NFC').trim().replace(/[\/\\\s]+/g, '_');
  ref = ref.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ._-]+/g, '_').replace(/^[._]+/, '').slice(0, 120);
  return ref || `Novedad_${n.id}`;
}
// ¿El archivo actual de la novedad es de esta base (base.png o base_N.png)?
function esDeLaBase(nombre, base) {
  if (!nombre) return false;
  if (nombre === `${base}.png`) return true;
  return nombre.startsWith(`${base}_`) && /^\d+\.png$/.test(nombre.slice(base.length + 1));
}
async function rutaLibre(dir, nombre) {
  const ext = path.extname(nombre);
  const base = nombre.slice(0, -ext.length);
  for (let i = 1; i <= 200; i++) {
    const candidato = i === 1 ? nombre : `${base}_${i}${ext}`;
    try { await fs.promises.access(path.join(dir, candidato)); } catch (e) {
      if (e.code === 'ENOENT') return candidato;
      throw e;
    }
  }
  throw errorPublico('Ya hay demasiadas imágenes con esa referencia en la carpeta', 409);
}
async function carpetaImagenes() {
  try {
    const st = await fs.promises.stat(CARPETA_IMAGENES);
    if (!st.isDirectory()) throw new Error('no es carpeta');
  } catch (e) {
    throw errorPublico('La carpeta 8.No conformidades no está disponible. Revisa que la unidad P: esté conectada.', 503);
  }
  return CARPETA_IMAGENES;
}
async function imagenAEliminados(nombre) {
  const origen = path.join(CARPETA_IMAGENES, path.basename(nombre));
  if (!fs.existsSync(origen)) return;
  const dir = path.join(CARPETA_IMAGENES, '_Eliminados');
  await fs.promises.mkdir(dir, { recursive: true });
  await moverArchivoAsync(origen, path.join(dir, await rutaLibre(dir, path.basename(nombre))));
}

const esGestion = (u) => tienePermiso(u.rol_id, 'novedades.gestion');
const esQuienReporto = (n, u) => Number(n.reportado_por) === Number(u.id);
// MIGRACIÓN #100: la visibilidad es por rol. Quien tiene 'ver_todas' ve
// todas; los demás ven las propias y las de su mismo rol. El alcance que
// se pasa a las consultas es { rolId, usuarioId } o null (sin filtro).
const veTodas = (u) => tienePermiso(u.rol_id, 'novedades.ver_todas');
const alcanceDe = (u) => (veTodas(u) ? null : { rolId: u.rol_id == null ? null : Number(u.rol_id), usuarioId: Number(u.id) });
const puedeVer = (n, u) => nov.puedeVerNovedad(n, u, veTodas(u));
// 01/12/2026 (pedido por Julio): Novedades queda como REGISTRO. Se quitaron
// corregir / verificar / reabrir; quien la reportó puede editarla siempre y
// Gestión edita cualquiera y elimina. El seguimiento va por "Pasar a SNC".
const puedeEditar = (n, u) => esGestion(u) || (esQuienReporto(n, u) && tienePermiso(u.rol_id, 'novedades.reportar'));

function acciones(n, u) {
  return {
    puedeEditar: puedeEditar(n, u),
    puedeEliminar: esGestion(u),
  };
}

async function cargar(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Id inválido' }); return null; }
  const n = await nov.buscarNovedad(id);
  // MIGRACIÓN #100: una novedad de otro rol, sin 'Ver todas', es como si no existiera.
  if (!puedeVer(n, req.usuario)) { res.status(404).json({ error: 'Novedad no encontrada' }); return null; }
  return n;
}

async function validar(body) {
  const b = body || {};
  const areaId = parseInt(b.area_id, 10);
  if (!Number.isInteger(areaId)) return { error: 'Elige el área' };
  const area = await nov.buscarArea(areaId);
  if (!area) return { error: 'El área elegida no existe o está inactiva' };
  if (!nov.TIPOS.includes(b.tipo)) return { error: 'Elige el tipo de novedad' };
  if (!Object.keys(nov.PRIORIDADES).includes(b.prioridad)) return { error: 'Elige la prioridad' };
  const descripcion = String(b.descripcion || '').trim().replace(/\s+/g, ' ');
  if (!descripcion) return { error: 'Escribe la descripción del problema' };
  if (descripcion.length > MAX_DESCRIPCION) return { error: `La descripción pasa de ${MAX_DESCRIPCION} caracteres` };
  const limpio = (v, max) => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max);
  const lugar = limpio(b.lugar, 100) || null;
  const responsable = limpio(b.responsable, 100) || null;

  // 01/12/2026 (MIGRACIÓN #71): referencia (opcional) enlazada a la tabla
  // única; si no está, se guarda igual sin enlazar (como en SNC).
  const referencia = limpio(b.referencia, 100).toUpperCase() || null;
  const delMaestro = referencia ? await cajaRoja.buscarEnMaestro(referencia) : null;
  // Lote y cantidades: solo si se marcó su casilla.
  let lote = null;
  if (b.tiene_lote) {
    lote = limpio(b.lote, 100).toUpperCase();
    if (!lote) return { error: 'Escribe el lote (o desmarca "Tiene lote")' };
  }
  let producida = null, noConforme = null;
  if (b.tiene_cantidades) {
    producida = Number(b.cantidad_producida);
    noConforme = Number(b.cantidad_no_conforme);
    if (!Number.isInteger(producida) || producida < 1 || producida > 100000000) return { error: 'La cantidad producida no es válida' };
    if (!Number.isInteger(noConforme) || noConforme < 1) return { error: 'La cantidad no conforme no es válida' };
    if (noConforme > producida) return { error: 'La cantidad no conforme no puede ser mayor que la producida' };
  }
  // Defecto (opcional): del catálogo si el código existe; si no, texto libre.
  let defectoCodigo = limpio(b.defecto_codigo, 30) || null;
  let defectoDescripcion = limpio(b.defecto_descripcion, 300) || null;
  if (defectoCodigo) {
    const d = await sncDatos.buscarDefecto(defectoCodigo);
    if (d) {
      let t = String(d.descripcion || '');
      if (t.toUpperCase().startsWith(d.codigo.toUpperCase())) t = t.slice(d.codigo.length).replace(/^\s*[-:]\s*/, '');
      defectoDescripcion = t || d.descripcion;
    } else defectoCodigo = null;
  }
  const accionInmediata = limpio(b.accion_inmediata, MAX_DESCRIPCION) || null;
  return {
    datos: {
      area_id: area.id, area_nombre: area.nombre, lugar, tipo: b.tipo, descripcion, prioridad: b.prioridad, responsable,
      referencia, descripcion_referencia: delMaestro ? (delMaestro.descripcion || null) : null, maestro_id: delMaestro ? delMaestro.id : null,
      lote, cantidad_producida: producida, cantidad_no_conforme: noConforme,
      defecto_codigo: defectoCodigo, defecto_descripcion: defectoDescripcion, accion_inmediata: accionInmediata,
    },
  };
}

const resumenTexto = (n) => `#${n.id} · ${n.area_nombre}${n.lugar ? ' · ' + n.lugar : ''}${n.referencia ? ' · Ref. ' + n.referencia : ''} · ${n.tipo}: ${n.descripcion}`;

// ---------------------------------------------------------------- consultas
router.get('/novedades/catalogos', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json({
    areas: await nov.listarAreasActivas(),
    tipos: nov.TIPOS,
    prioridades: nov.PRIORIDADES,
    maxFotos: MAX_FOTOS_POR_MOMENTO,
    maxDescripcion: MAX_DESCRIPCION,
    puedeReportar: tienePermiso(req.usuario.rol_id, 'novedades.reportar') || esGestion(req.usuario),
    esGestion: esGestion(req.usuario),
    usuario: { id: req.usuario.id, nombre: req.usuario.nombre },
    diasRepeticion: nov.DIAS_REPETICION,
    puedePasarSnc: tienePermiso(req.usuario.rol_id, 'snc.registrar'),
    soloDeMiRol: !veTodas(req.usuario),
  });
}));

// Catálogo de defectos (el mismo de SNC e ISO 2859), para autocompletar.
router.get('/novedades/defectos', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await sncDatos.buscarDefectos(String(req.query.q || '').trim().slice(0, 60)));
}));

router.get('/novedades', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const fv = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const areaId = parseInt(req.query.area_id, 10);
  const lista = await nov.listarNovedades({
    areaId: Number.isInteger(areaId) ? areaId : null,
    tipo: nov.TIPOS.includes(req.query.tipo) ? req.query.tipo : null,
    desde: fv(req.query.desde),
    hasta: fv(req.query.hasta),
    q: String(req.query.q || '').trim().slice(0, 100) || null,
    referencia: String(req.query.referencia || '').trim().slice(0, 100) || null,
    defectoCodigo: String(req.query.defecto_codigo || '').trim().slice(0, 60) || null,
    defectoTexto: String(req.query.defecto_texto || '').trim().slice(0, 300) || null,
    alcance: alcanceDe(req.usuario),
  });
  res.json({ novedades: lista });
}));

// Pestaña Análisis (02/12/2026, pedido por Julio): tops de áreas/fábricas,
// problemas y referencias del período. Solo lectura, mismo permiso del módulo.
router.get('/novedades/estadisticas', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const fv = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const areaId = parseInt(req.query.area_id, 10);
  res.json(await nov.estadisticas({
    desde: fv(req.query.desde),
    hasta: fv(req.query.hasta),
    tipo: nov.TIPOS.includes(req.query.tipo) ? req.query.tipo : null,
    areaId: Number.isInteger(areaId) ? areaId : null,
    alcance: alcanceDe(req.usuario),
  }));
}));

router.get('/novedades/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  const completa = await nov.obtenerCompleta(n.id, alcanceDe(req.usuario));
  res.json({ ...completa, ...acciones(completa, req.usuario) });
}));

// ---------------------------------------------------------------- crear / editar
router.post('/novedades', validarToken, requerirPermisoAlternativo(PERMISOS_MODULO), asyncHandler(async (req, res) => {
  if (!tienePermiso(req.usuario.rol_id, 'novedades.reportar') && !esGestion(req.usuario)) {
    return res.status(403).json({ error: 'No tienes permiso para reportar novedades' });
  }
  const v = await validar(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const id = await nov.crearNovedad(v.datos, req.usuario);
  const n = await nov.buscarNovedad(id);
  await registrarCambio({
    modulo: 'Novedades de planta', entidad: 'novedades', entidadId: id, accion: 'Creación',
    detalle: `Novedad ${resumenTexto(n)} (${n.prioridad}: ${nov.PRIORIDADES[n.prioridad]}) — reportó ${req.usuario.nombre}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.status(201).json({ id });
}));

router.put('/novedades/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  if (!puedeEditar(n, req.usuario)) {
    return res.status(403).json({ error: 'Solo quien la reportó (mientras siga abierta) o Gestión pueden editarla' });
  }
  const v = await validar(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const nombres = { area_nombre: 'Área', lugar: 'Lugar', tipo: 'Tipo', descripcion: 'Descripción', prioridad: 'Prioridad', responsable: 'Responsable',
    referencia: 'Referencia', lote: 'Lote', cantidad_producida: 'Cantidad producida', cantidad_no_conforme: 'Cantidad no conforme',
    defecto_descripcion: 'Defecto', accion_inmediata: 'Qué se hizo de inmediato' };
  const cambios = Object.keys(nombres).filter(k => String(n[k] || '') !== String(v.datos[k] || ''))
    .map(k => `${nombres[k]}: ${n[k] || '(vacío)'} → ${v.datos[k] || '(vacío)'}`);
  if (!cambios.length) return res.json({ success: true, sinCambios: true });
  await nov.actualizarNovedad(n.id, { ...v.datos, cambios: cambios.join('; ') }, req.usuario);
  await registrarCambio({
    modulo: 'Novedades de planta', entidad: 'novedades', entidadId: n.id, accion: 'Edición',
    detalle: `Novedad #${n.id}: ${cambios.join('; ')}`, usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true });
}));

router.delete('/novedades/:id', validarToken, requerirPermiso('novedades.gestion'), asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  await nov.eliminarNovedad(n.id, req.usuario);
  if (n.img_nombre) {
    try { await imagenAEliminados(n.img_nombre); } catch (e) { console.error('⚠️ No se pudo mover a _Eliminados la imagen de la novedad', n.id, e.message); }
  }
  await registrarCambio({
    modulo: 'Novedades de planta', entidad: 'novedades', entidadId: n.id, accion: 'Eliminación',
    detalle: `Novedad ${resumenTexto(n)} (reportó ${n.reportado_por_nombre || '—'})`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true });
}));

// ---------------------------------------------------------------- fotos
// Desde el 01/12/2026 solo se suben fotos del hallazgo ('antes'); las
// 'despues' que ya existían (de cuando se marcaba corregida) se conservan.
router.post('/novedades/:id/fotos', validarToken, puedeEntrar, upload.single('foto'), asyncHandler(async (req, res) => {
  const borrarTmp = () => { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); };
  if (!req.file) return res.status(400).json({ error: 'Sube una foto (JPG, PNG o WEBP de máximo 20 MB).' });
  const n = await cargar(req, res);
  if (!n) { borrarTmp(); return; }
  const momento = 'antes';
  // Fotos del "antes": quien la reportó mientras esté abierta, o Gestión.
  // Fotos del "después": quien la corrige (estando abierta) o Gestión.
  const a = acciones(n, req.usuario);
  const permitido = a.puedeEditar;
  if (!permitido) { borrarTmp(); return res.status(403).json({ error: 'No puedes agregar fotos a esta novedad' }); }
  const c = await nov.contarFotos(n.id, momento);
  if (Number(c.n) >= MAX_FOTOS_POR_MOMENTO) { borrarTmp(); return res.status(400).json({ error: `Máximo ${MAX_FOTOS_POR_MOMENTO} fotos` }); }

  let tipo = null;
  try { tipo = await FileType.fromFile(req.file.path); } catch (e) { tipo = null; }
  if (!tipo || !MIMES_FOTO.includes(tipo.mime)) { borrarTmp(); return res.status(400).json({ error: 'El archivo no es una foto válida.' }); }

  if (!fs.existsSync(CARPETA_FOTOS)) fs.mkdirSync(CARPETA_FOTOS, { recursive: true });
  const nombre = `N${n.id}_${momento}_${Date.now()}-${Math.round(Math.random() * 1e6)}.${tipo.ext}`;
  moverArchivo(req.file.path, path.join(CARPETA_FOTOS, nombre));
  const fotoId = await nov.agregarFoto(n.id, momento, nombre, String(req.file.originalname || '').slice(0, 250), req.usuario);
  res.status(201).json({ id: fotoId });
}));

router.get('/novedades/:id/fotos/:fid', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  const foto = await nov.buscarFoto(n.id, parseInt(req.params.fid, 10));
  if (!foto) return res.status(404).json({ error: 'Foto no encontrada' });
  const ruta = path.join(CARPETA_FOTOS, foto.archivo);
  if (!fs.existsSync(ruta)) return res.status(404).json({ error: 'La foto ya no está disponible en el servidor.' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  if (req.query.mini === '1') {
    const buffer = await sharp(ruta).rotate().resize(480, 480, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer();
    res.type('jpeg');
    return res.send(buffer);
  }
  res.sendFile(ruta);
}));

router.delete('/novedades/:id/fotos/:fid', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  const foto = await nov.buscarFoto(n.id, parseInt(req.params.fid, 10));
  if (!foto) return res.status(404).json({ error: 'Foto no encontrada' });
  const a = acciones(n, req.usuario);
  const permitido = esGestion(req.usuario) || (foto.momento === 'antes' && a.puedeEditar);
  if (!permitido) return res.status(403).json({ error: 'No puedes quitar esta foto' });
  await nov.eliminarFoto(n.id, foto.id);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- imagen
router.post('/novedades/:id/imagen', validarToken, puedeEntrar, upload.single('imagen'), asyncHandler(async (req, res) => {
  const tmp = req.file && req.file.path;
  const borrarTmp = () => { if (tmp) fs.promises.unlink(tmp).catch(() => {}); };
  try {
    if (!req.file) throw errorPublico('No llegó la imagen', 400);
    const n = await cargar(req, res);
    if (!n) { borrarTmp(); return; }
    if (!acciones(n, req.usuario).puedeEditar) throw errorPublico('No puedes actualizar la imagen de esta novedad', 403);
    const fh = await fs.promises.open(tmp, 'r');
    const cabecera = Buffer.alloc(8);
    try { await fh.read(cabecera, 0, 8, 0); } finally { await fh.close(); }
    if (!cabecera.equals(FIRMA_PNG)) throw errorPublico('La imagen no es un PNG', 400);

    const dir = await carpetaImagenes();
    const base = baseNombreImagen(n);
    const anterior = n.img_nombre ? path.basename(n.img_nombre) : null;
    let nombre;
    if (anterior && esDeLaBase(anterior, base)) {
      nombre = anterior;                       // misma novedad, misma referencia: se reemplaza
    } else {
      if (anterior) {
        try { await imagenAEliminados(anterior); } catch (e) { console.error('⚠️ No se pudo mover a _Eliminados la imagen anterior de la novedad', n.id, e.message); }
      }
      nombre = await rutaLibre(dir, `${base}.png`);
    }
    await moverArchivoAsync(tmp, path.join(dir, nombre));
    await nov.guardarImagen(n.id, nombre);
    // Al guardar la novedad (?enviar=1) el bot le manda la imagen a quien
    // guardó (02/12/2026). El botón "Enviar a mi WhatsApp" sube sin enviar.
    let whatsapp = null;
    if (req.query.enviar === '1') {
      // Primero la imagen del reporte (con el pie) y luego las fotos adjuntas.
      const archivos = [{ ruta: path.join(dir, nombre) }, ...(await imagenesAdjuntas(n.id))];
      whatsapp = await whatsappUsuario.enviarEnSegundoPlano(req.usuario, archivos, pieDeNovedad(n), `Novedad #${n.id}`);
    }
    res.json({ nombre, whatsapp });
  } catch (e) {
    borrarTmp();
    if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
      throw errorPublico('No se pudo guardar la imagen en la carpeta (archivo abierto en otro equipo o sin permiso). Intenta de nuevo.', 500);
    }
    throw e;
  }
}));

// ---------------------------------------------------------------- WhatsApp (bot)
// Pedido por Julio (02/12/2026): el bot de la app manda la imagen de la
// novedad (la de la carpeta 8.No conformidades) con el pie
// "REFERENCIA - PROBLEMA" al teléfono del usuario (Gestión -> Usuarios):
// solo al guardar (ver /imagen?enviar=1) y con "Enviar a mi WhatsApp". Llega
// sin abrir WhatsApp en la tablet, aunque la app esté en http://.
// 11/12/2026 (pedido por Julio): además de la imagen del texto, se mandan las
// fotos que se adjuntaron a la novedad.
async function imagenesAdjuntas(novedadId) {
  try {
    const fotos = await nov.fotosDeNovedad(novedadId, 'antes');
    return fotos
      .map(f => ({ ruta: path.join(CARPETA_FOTOS, f.archivo) }))
      .filter(a => fs.existsSync(a.ruta));
  } catch (e) {
    console.error('⚠️ No se pudieron leer las fotos de la novedad', novedadId, e.message);
    return [];
  }
}
function pieDeNovedad(n) {
  const quien = String(n.referencia || '').trim() || `Novedad #${n.id}`;
  let problema = '';
  if (n.defecto_descripcion) {
    problema = String(n.defecto_descripcion);
    const cod = n.defecto_codigo ? String(n.defecto_codigo) : '';
    if (cod && problema.toUpperCase().startsWith(cod.toUpperCase())) problema = problema.slice(cod.length).replace(/^\s*[-:·]\s*/, '');
  } else {
    problema = String(n.descripcion || '');
  }
  problema = problema.trim();
  return problema ? `${quien} - ${problema}` : quien;
}

router.post('/novedades/:id/whatsapp', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const n = await cargar(req, res);
  if (!n) return;
  if (!n.img_nombre) return res.status(409).json({ error: 'La novedad todavía no tiene imagen', sinImagen: true });
  const ruta = path.join(CARPETA_IMAGENES, path.basename(n.img_nombre));
  if (!fs.existsSync(ruta)) return res.status(409).json({ error: 'No se encontró la imagen en la carpeta 8.No conformidades', sinImagen: true });
  // Primero la imagen del reporte (con el pie) y luego las fotos adjuntas.
  const archivos = [{ ruta }, ...(await imagenesAdjuntas(n.id))];
  const r = await whatsappUsuario.enviarAhora(req.usuario, archivos, pieDeNovedad(n));
  if (!r.enviado) return res.status(r.sinTelefono ? 400 : 503).json({ error: r.motivo || 'No se pudo enviar por WhatsApp' });
  console.log(`📲 Novedad #${n.id} enviada por WhatsApp a ${req.usuario.nombre}.`);
  res.json({ success: true });
}));

module.exports = router;
