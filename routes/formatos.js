const fs = require('fs');
const path = require('path');
const express = require('express');

const { validarToken, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler, responderError } = require('../middleware/errores');
const { upload } = require('../utils/upload');
const { moverArchivoAsync } = require('../utils/archivos');
const { registrarCambio } = require('../data/auditoria');
const fm = require('../data/formatos');
const { expandirObjeto } = require('../utils/formatosBase64');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== FORMULARIOS DIGITALES (MIGRACIÓN #73) ========================
// 01/12/2026 (pedido por Julio): solo SG-F-011 Control y Entrega de
// Producto Nuevo / Modificado (se quitaron SG-F-006 y Explicación de procesos).
// 02/12/2026 (pedido por Julio): los PDF van todos a la subcarpeta "PDF" y
// cada registro guarda además la imagen "Constancia de método" (PNG, la arma
// la tablet) en "Imagenes" (MIGRACIÓN #74).
// Mismos endpoints que usaba la app de formatos del puerto 3000
// (/api/formatos/historial y /api/formatos/pdf), ahora con sesión y permisos:
//   formatos.registrar -> llenar, generar PDF, ver los propios y editar los que creó
//   formatos.ver       -> ver los de todas las personas (sin editar)
//   formatos.gestion   -> editar y eliminar los de cualquier persona
// Quien creó un formulario puede eliminarlo mientras sea un borrador sin PDF.
const PERMISOS_MODULO = ['formatos.registrar', 'formatos.ver', 'formatos.gestion'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);
const MODULO_AUDITORIA = 'Formularios digitales';

// Carpeta de formatos de Calidad (pedido por Julio, 01/12/2026): una
// subcarpeta por formulario. Se puede cambiar con CARPETA_FORMATOS_ENTREGAS
// en el .env. La carpeta base debe existir (no se crea la ruta completa, para
// no armar carpetas sueltas si la unidad P: no está conectada); las
// subcarpetas sí se crean la primera vez.
const CARPETA_FORMATOS = process.env.CARPETA_FORMATOS_ENTREGAS
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\4.Entregas de producto';
// 01/12/2026: solo SG-F-011 (se quitaron SG-F-006 y Explicación de procesos).
// 02/12/2026: todos los PDF en "PDF"; "SG-F-011" queda solo para poder abrir
// los que se generaron el 01/12 en esa subcarpeta.
const SUBCARPETA_PDF = 'PDF';
const SUBCARPETA_IMAGENES = 'Imagenes';
const SUBCARPETAS_VALIDAS = [SUBCARPETA_PDF, 'SG-F-011'];
const ETIQUETA_FORMATO = {
  sgf011: 'SG-F-011 Control y Entrega',
};

// Un formulario con firmas e imágenes puede pesar varios MB: el cuerpo se
// manda como text/plain (el express.json() global solo acepta 100 kB).
const LIMITE_CUERPO = '40mb';
const MAX_DATA_JSON = 35 * 1024 * 1024;
const MAX_TEXTO_META = 300;
const ID_VALIDO = /^[A-Za-z0-9_-]{8,64}$/;

function veTodo(usuario) {
  return tienePermiso(usuario.rol_id, 'formatos.ver') || tienePermiso(usuario.rol_id, 'formatos.gestion');
}
function esCreador(reg, usuario) {
  return Number(reg.creado_por) === Number(usuario.id);
}
function puedeVer(reg, usuario) {
  return veTodo(usuario) || esCreador(reg, usuario);
}
function puedeEditar(reg, usuario) {
  if (tienePermiso(usuario.rol_id, 'formatos.gestion')) return true;
  return esCreador(reg, usuario) && tienePermiso(usuario.rol_id, 'formatos.registrar');
}
function puedeEliminar(reg, usuario) {
  if (tienePermiso(usuario.rol_id, 'formatos.gestion')) return true;
  return esCreador(reg, usuario) && tienePermiso(usuario.rol_id, 'formatos.registrar') && !reg.pdf_nombre;
}

function errorPublico(mensaje, status) {
  const e = new Error(mensaje);
  e.status = status;
  e.publico = true;
  return e;
}

// Fila de la base -> registro con la misma forma que usaba la app original.
// M-2 (18/12/2026): las imágenes extraídas a archivos (marca en data_json)
// se vuelven a poner como data URL para la tablet; asíncrona por eso.
async function aRegistro(fila, usuario, conData) {
  const r = {
    id: fila.id,
    formType: fila.form_type,
    status: fila.status,
    savedAt: fila.actualizado_en || fila.creado_en,
    meta: {
      referencia: fila.referencia || '',
      area: fila.area || '',
      fecha_lanzamiento: fila.fecha || '',
      estado: fila.estado || '',
      tipo: fila.tipo || '',
    },
    pdf: fila.pdf_nombre
      ? { nombre: fila.pdf_nombre, carpeta: fila.pdf_carpeta, url: `/api/formatos/historial/${encodeURIComponent(fila.id)}/pdf` }
      : null,
    imagen: fila.img_nombre
      ? { nombre: fila.img_nombre, carpeta: SUBCARPETA_IMAGENES, url: `/api/formatos/historial/${encodeURIComponent(fila.id)}/imagen` }
      : null,
    creadoPor: fila.creado_por_nombre || '',
    puedeEditar: puedeEditar(fila, usuario),
    puedeEliminar: puedeEliminar(fila, usuario),
  };
  if (conData) {
    try { r.data = fila.data_json ? await expandirObjeto(JSON.parse(fila.data_json)) : null; } catch (e) { r.data = null; }
  }
  return r;
}

function textoMeta(v) {
  return String(v == null ? '' : v).trim().slice(0, MAX_TEXTO_META);
}

// Valida el cuerpo del PUT (lo que manda saveToHistory en la tablet).
function normalizarRegistro(cuerpo, idRuta) {
  let b = cuerpo;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { throw errorPublico('El formulario no tiene un formato válido', 400); }
  }
  if (!b || typeof b !== 'object') throw errorPublico('El formulario no tiene un formato válido', 400);
  if (String(b.id || '') !== idRuta) throw errorPublico('El id del formulario no coincide', 400);
  if (!fm.TIPOS_FORMATO.includes(b.formType)) throw errorPublico('Tipo de formulario inválido', 400);
  if (!fm.ESTADOS.includes(b.status)) throw errorPublico('Estado inválido', 400);
  if (!b.data || typeof b.data !== 'object') throw errorPublico('El formulario no trae datos', 400);
  const dataJson = JSON.stringify(b.data);
  if (dataJson.length > MAX_DATA_JSON) throw errorPublico('El formulario es demasiado grande (revisa el número de imágenes)', 413);
  const meta = b.meta || {};
  return {
    id: idRuta,
    formType: b.formType,
    status: b.status,
    referencia: textoMeta(meta.referencia),
    area: textoMeta(meta.area),
    fecha: textoMeta(meta.fecha_lanzamiento).slice(0, 30),
    estado: textoMeta(meta.estado),
    tipo: textoMeta(meta.tipo).slice(0, 100),
    dataJson,
  };
}

function idDeRuta(req, res) {
  const id = String(req.params.id || '');
  if (!ID_VALIDO.test(id)) { res.status(400).json({ error: 'Id inválido' }); return null; }
  return id;
}

// Nombre del PDF: el que arma la tablet, limpio (sin rutas ni caracteres
// raros) y siempre .pdf.
function limpiarNombrePdf(nombre) {
  let base = path.basename(String(nombre || '')).replace(/\.pdf$/i, '');
  base = base.normalize('NFC').replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ._ -]+/g, '_').replace(/^[.\s]+/, '').slice(0, 150).trim();
  return (base || 'formulario') + '.pdf';
}

// Ruta libre: si ya existe un PDF con ese nombre (dos el mismo día) se
// agrega _2, _3... en vez de reemplazarlo.
async function rutaLibre(dir, nombre) {
  const ext = path.extname(nombre);
  const base = nombre.slice(0, -ext.length);
  for (let i = 1; i <= 100; i++) {
    const candidato = i === 1 ? nombre : `${base}_${i}${ext}`;
    try {
      await fs.promises.access(path.join(dir, candidato));
    } catch (e) {
      if (e.code === 'ENOENT') return { ruta: path.join(dir, candidato), nombre: candidato };
      throw e;
    }
  }
  throw errorPublico('Ya hay demasiados PDF con ese nombre en la carpeta', 409);
}

async function carpetaDeFormato(subcarpeta) {
  try {
    const st = await fs.promises.stat(CARPETA_FORMATOS);
    if (!st.isDirectory()) throw new Error('no es carpeta');
  } catch (e) {
    throw errorPublico('La carpeta de formatos no está disponible. Revisa que la unidad P: esté conectada.', 503);
  }
  const dir = path.join(CARPETA_FORMATOS, subcarpeta);
  try {
    await fs.promises.mkdir(dir);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  return dir;
}

async function leerInicio(ruta, n) {
  const fh = await fs.promises.open(ruta, 'r');
  try {
    const buf = Buffer.alloc(n);
    await fh.read(buf, 0, n, 0);
    return buf;
  } finally {
    await fh.close();
  }
}
async function esPdf(ruta) {
  return (await leerInicio(ruta, 5)).toString('latin1') === '%PDF-';
}
async function esPng(ruta) {
  return (await leerInicio(ruta, 8)).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
}

// Imagen "Constancia de método": SG-F-011_Metodo_<referencia>.png, con "/",
// "\" y espacios cambiados por "_" (pedido por Julio).
function baseNombreImagen(referencia) {
  let ref = String(referencia || '').normalize('NFC').trim().replace(/[\/\\\s]+/g, '_');
  ref = ref.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ._-]+/g, '_').replace(/^[._]+/, '').slice(0, 120);
  return `SG-F-011_Metodo_${ref || 'sin_referencia'}`;
}
// ¿El archivo actual del registro corresponde a esta base (base.png o base_N.png)?
function esDeLaBase(nombre, base) {
  if (!nombre) return false;
  if (nombre === `${base}.png`) return true;
  const resto = nombre.startsWith(`${base}_`) ? nombre.slice(base.length + 1) : '';
  return /^\d+\.png$/.test(resto);
}
async function moverAEliminados(dir, nombre) {
  const origen = path.join(dir, path.basename(nombre));
  if (!fs.existsSync(origen)) return;
  const destinoDir = path.join(dir, '_Eliminados');
  await fs.promises.mkdir(destinoDir, { recursive: true });
  const destino = await rutaLibre(destinoDir, path.basename(nombre));
  await moverArchivoAsync(origen, destino.ruta);
}

// ---------------------------------------------------------------- historial
router.get('/formatos/historial', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const filas = await fm.listarRegistros(veTodo(req.usuario) ? {} : { soloDe: req.usuario.id });
  res.json(await Promise.all(filas.map(f => aRegistro(f, req.usuario, false))));
}));

router.get('/formatos/historial/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const id = idDeRuta(req, res);
  if (!id) return;
  const fila = await fm.buscarRegistro(id);
  if (!fila || fila.eliminado || !fm.TIPOS_FORMATO.includes(fila.form_type)) return res.status(404).json({ error: 'Formulario no encontrado' });
  if (!puedeVer(fila, req.usuario)) return res.status(403).json({ error: 'No tienes permiso para ver este formulario' });
  res.json(await aRegistro(fila, req.usuario, true));
}));

router.put('/formatos/historial/:id', validarToken, requerirPermisoAlternativo(['formatos.registrar', 'formatos.gestion']),
  express.text({ type: 'text/plain', limit: LIMITE_CUERPO }), async (req, res) => {
    try {
      const id = idDeRuta(req, res);
      if (!id) return;
      const r = normalizarRegistro(req.body, id);
      const fila = await fm.buscarRegistro(id);
      if (fila && fila.eliminado) return res.status(410).json({ error: 'Este formulario fue eliminado' });
      if (fila && !fm.TIPOS_FORMATO.includes(fila.form_type)) return res.status(410).json({ error: 'Este formato ya no está disponible' });
      if (fila) {
        if (!puedeEditar(fila, req.usuario)) return res.status(403).json({ error: 'Solo quien creó este formulario puede editarlo' });
        r.formType = fila.form_type; // el tipo no cambia
        await fm.actualizarRegistro(r, req.usuario);
      } else {
        if (!tienePermiso(req.usuario.rol_id, 'formatos.registrar')) return res.status(403).json({ error: 'No tienes permiso para crear formularios' });
        await fm.crearRegistro(r, req.usuario);
        await registrarCambio({
          modulo: MODULO_AUDITORIA, entidad: 'formatos_registros', entidadId: id, accion: 'Creación',
          detalle: `${ETIQUETA_FORMATO[r.formType]} · ${r.referencia || '—'} · ${r.status}`,
          usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
        });
      }
      const nueva = await fm.buscarRegistro(id);
      res.json(await aRegistro(nueva, req.usuario, false));
    } catch (e) {
      responderError(req, res, e);
    }
  });

router.delete('/formatos/historial/:id', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const id = idDeRuta(req, res);
  if (!id) return;
  const fila = await fm.buscarRegistro(id);
  if (!fila || fila.eliminado) return res.status(404).json({ error: 'Formulario no encontrado' });
  if (!puedeEliminar(fila, req.usuario)) {
    return res.status(403).json({ error: fila.pdf_nombre && esCreador(fila, req.usuario)
      ? 'Este formulario ya tiene PDF: solo alguien con gestión de formularios lo puede eliminar'
      : 'No tienes permiso para eliminar este formulario' });
  }
  await fm.eliminarRegistro(id, req.usuario);
  // El PDF de la carpeta no se borra: se pasa a "_Eliminados".
  if (fila.pdf_nombre && SUBCARPETAS_VALIDAS.includes(fila.pdf_carpeta)) {
    try {
      const dir = path.join(CARPETA_FORMATOS, fila.pdf_carpeta);
      const origen = path.join(dir, path.basename(fila.pdf_nombre));
      if (fs.existsSync(origen)) {
        const destinoDir = path.join(dir, '_Eliminados');
        await fs.promises.mkdir(destinoDir, { recursive: true });
        const destino = await rutaLibre(destinoDir, path.basename(fila.pdf_nombre));
        await moverArchivoAsync(origen, destino.ruta);
      }
    } catch (e) {
      console.error('⚠️ No se pudo mover a _Eliminados el PDF del formulario', id, e.message);
    }
  }
  if (fila.img_nombre) {
    try {
      await moverAEliminados(path.join(CARPETA_FORMATOS, SUBCARPETA_IMAGENES), fila.img_nombre);
    } catch (e) {
      console.error('⚠️ No se pudo mover a _Eliminados la imagen del formulario', id, e.message);
    }
  }
  await registrarCambio({
    modulo: MODULO_AUDITORIA, entidad: 'formatos_registros', entidadId: id, accion: 'Eliminación',
    detalle: `${ETIQUETA_FORMATO[fila.form_type] || fila.form_type} · ${fila.referencia || '—'} (creado por ${fila.creado_por_nombre || '—'})`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true });
}));

// ---------------------------------------------------------------- PDF
// La tablet arma el PDF (jsPDF) y lo sube aquí junto con el id del
// formulario; el servidor lo guarda en la subcarpeta del formato y lo
// enlaza al registro. Si el registro aún no existe se crea como borrador
// (el PUT que la tablet hace enseguida completa los datos).
router.post('/formatos/pdf', validarToken, requerirPermisoAlternativo(['formatos.registrar', 'formatos.gestion']),
  upload.fields([{ name: 'archivo', maxCount: 1 }, { name: 'imagen', maxCount: 1 }]), async (req, res) => {
    const archivoPdf = req.files && req.files.archivo && req.files.archivo[0];
    const archivoImg = req.files && req.files.imagen && req.files.imagen[0];
    const tmp = archivoPdf && archivoPdf.path;
    let tmpImg = archivoImg && archivoImg.path;
    const limpiarTmp = () => {
      if (tmp) fs.promises.unlink(tmp).catch(() => {});
      if (tmpImg) fs.promises.unlink(tmpImg).catch(() => {});
    };
    try {
      if (!archivoPdf) throw errorPublico('No llegó el PDF', 400);
      const formType = String(req.body.formato || '');
      if (!fm.TIPOS_FORMATO.includes(formType)) throw errorPublico('Tipo de formulario inválido', 400);
      const id = String(req.body.id || '');
      if (!ID_VALIDO.test(id)) throw errorPublico('Id inválido', 400);
      if (!(await esPdf(tmp))) throw errorPublico('El archivo no es un PDF', 400);
      if (tmpImg && !(await esPng(tmpImg))) throw errorPublico('La imagen no es un PNG', 400);

      const fila = await fm.buscarRegistro(id);
      if (fila && fila.eliminado) throw errorPublico('Este formulario fue eliminado', 410);
      if (fila && !fm.TIPOS_FORMATO.includes(fila.form_type)) throw errorPublico('Este formato ya no está disponible', 410);
      if (fila && !puedeEditar(fila, req.usuario)) throw errorPublico('Solo quien creó este formulario puede generar su PDF', 403);
      if (!fila && !tienePermiso(req.usuario.rol_id, 'formatos.registrar')) throw errorPublico('No tienes permiso para crear formularios', 403);
      const tipo = fila ? fila.form_type : formType;

      const subcarpeta = SUBCARPETA_PDF;
      const dir = await carpetaDeFormato(subcarpeta);
      const destino = await rutaLibre(dir, limpiarNombrePdf(req.body.nombre));
      await moverArchivoAsync(tmp, destino.ruta);

      if (!fila) {
        await fm.crearRegistro({
          id, formType: tipo, status: 'Borrador', referencia: '', area: '', fecha: '', estado: '', tipo: '',
          dataJson: null, pdfNombre: destino.nombre, pdfCarpeta: subcarpeta,
        }, req.usuario);
      } else {
        await fm.guardarPdf(id, destino.nombre, subcarpeta, req.usuario);
      }

      // Imagen del método: un archivo por registro. Si el registro ya tiene
      // una de la misma referencia, se reemplaza; si cambió la referencia,
      // la anterior pasa a _Eliminados; si es nueva, nombre libre (_2, _3...).
      let imagen = null;
      if (tmpImg) {
        const dirImg = await carpetaDeFormato(SUBCARPETA_IMAGENES);
        const base = baseNombreImagen(req.body.referencia);
        const anterior = fila && fila.img_nombre ? path.basename(fila.img_nombre) : null;
        let nombreImg;
        if (anterior && esDeLaBase(anterior, base)) {
          nombreImg = anterior;
        } else {
          if (anterior) {
            try { await moverAEliminados(dirImg, anterior); } catch (e) { console.error('⚠️ No se pudo mover a _Eliminados la imagen anterior de', id, e.message); }
          }
          nombreImg = (await rutaLibre(dirImg, `${base}.png`)).nombre;
        }
        await moverArchivoAsync(tmpImg, path.join(dirImg, nombreImg));
        tmpImg = null;
        await fm.guardarImagen(id, nombreImg);
        imagen = { nombre: nombreImg, carpeta: SUBCARPETA_IMAGENES, url: `/api/formatos/historial/${encodeURIComponent(id)}/imagen` };
      }
      await registrarCambio({
        modulo: MODULO_AUDITORIA, entidad: 'formatos_registros', entidadId: id, accion: 'Edición', // registro_cambios solo acepta Creación/Edición/Eliminación
        detalle: `PDF generado · ${ETIQUETA_FORMATO[tipo]} · ${subcarpeta}/${destino.nombre}${imagen ? ` · ${SUBCARPETA_IMAGENES}/${imagen.nombre}` : ''}`,
        usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
      });
      // 02/12/2026 (pedido por Julio): el bot manda SOLO la imagen "Constancia
      // de método" al WhatsApp de quien generó el PDF (el PDF queda en la carpeta).
      let whatsapp = null;
      if (imagen) {
        whatsapp = await whatsappUsuario.enviarEnSegundoPlano(req.usuario,
          { ruta: path.join(CARPETA_FORMATOS, SUBCARPETA_IMAGENES, imagen.nombre) },
          pieDeFormato(req.body.referencia), `Constancia de método ${imagen.nombre}`);
      }
      res.json({ nombre: destino.nombre, carpeta: subcarpeta, url: `/api/formatos/historial/${encodeURIComponent(id)}/pdf`, imagen, whatsapp });
    } catch (e) {
      limpiarTmp();
      if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
        e.message = 'No se pudo guardar el PDF o la imagen en la carpeta de formatos (archivo ocupado o sin permiso). Si la imagen está abierta en otro equipo, ciérrala e intenta de nuevo.';
        e.publico = true;
      }
      responderError(req, res, e);
    }
  });

router.get('/formatos/historial/:id/pdf', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const id = idDeRuta(req, res);
  if (!id) return;
  const fila = await fm.buscarRegistro(id);
  if (!fila || fila.eliminado) return res.status(404).json({ error: 'Formulario no encontrado' });
  if (!puedeVer(fila, req.usuario)) return res.status(403).json({ error: 'No tienes permiso para ver este formulario' });
  if (!fila.pdf_nombre || !SUBCARPETAS_VALIDAS.includes(fila.pdf_carpeta)) return res.status(404).json({ error: 'Este formulario no tiene PDF' });
  const nombre = path.basename(fila.pdf_nombre);
  const ruta = path.join(CARPETA_FORMATOS, fila.pdf_carpeta, nombre);
  try {
    await fs.promises.access(ruta);
  } catch (e) {
    return res.status(404).json({ error: 'No se encontró el PDF en la carpeta de formatos (revisa la unidad P:)' });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  fs.createReadStream(ruta).on('error', (e) => {
    console.error('⚠️ Error leyendo el PDF del formulario', id, e.message);
    if (!res.headersSent) res.status(500).end(); else res.destroy();
  }).pipe(res);
}));

router.get('/formatos/historial/:id/imagen', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const id = idDeRuta(req, res);
  if (!id) return;
  const fila = await fm.buscarRegistro(id);
  if (!fila || fila.eliminado || !fm.TIPOS_FORMATO.includes(fila.form_type)) return res.status(404).json({ error: 'Formulario no encontrado' });
  if (!puedeVer(fila, req.usuario)) return res.status(403).json({ error: 'No tienes permiso para ver este formulario' });
  if (!fila.img_nombre) return res.status(404).json({ error: 'Este formulario no tiene imagen' });
  const nombre = path.basename(fila.img_nombre);
  const ruta = path.join(CARPETA_FORMATOS, SUBCARPETA_IMAGENES, nombre);
  try {
    await fs.promises.access(ruta);
  } catch (e) {
    return res.status(404).json({ error: 'No se encontró la imagen en la carpeta de formatos (revisa la unidad P:)' });
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  fs.createReadStream(ruta).on('error', (e) => {
    console.error('⚠️ Error leyendo la imagen del formulario', id, e.message);
    if (!res.headersSent) res.status(500).end(); else res.destroy();
  }).pipe(res);
}));

// ---------------------------------------------------------------- WhatsApp
// Pie de la imagen: "SG-F-011 · <referencia>".
function pieDeFormato(referencia) {
  const ref = String(referencia || '').trim();
  return ref ? `SG-F-011 · ${ref}` : 'SG-F-011';
}

// "Enviar a mi WhatsApp" (02/12/2026): la imagen "Constancia de método" del
// formulario guardado, al teléfono de quien lo pide (Gestión -> Usuarios).
router.post('/formatos/historial/:id/whatsapp', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const id = idDeRuta(req, res);
  if (!id) return;
  const fila = await fm.buscarRegistro(id);
  if (!fila || fila.eliminado || !fm.TIPOS_FORMATO.includes(fila.form_type)) return res.status(404).json({ error: 'Formulario no encontrado' });
  if (!puedeVer(fila, req.usuario)) return res.status(403).json({ error: 'No tienes permiso para ver este formulario' });
  if (!fila.img_nombre) return res.status(404).json({ error: 'Este formulario no tiene imagen: genera el PDF primero' });
  const ruta = path.join(CARPETA_FORMATOS, SUBCARPETA_IMAGENES, path.basename(fila.img_nombre));
  try { await fs.promises.access(ruta); } catch (e) {
    return res.status(404).json({ error: 'No se encontró la imagen en la carpeta de formatos (revisa la unidad P:)' });
  }
  const r = await whatsappUsuario.enviarAhora(req.usuario, { ruta }, pieDeFormato(fila.referencia));
  if (!r.enviado) return res.status(r.sinTelefono ? 400 : 503).json({ error: r.motivo || 'No se pudo enviar por WhatsApp' });
  res.json({ success: true });
}));

module.exports = router;
