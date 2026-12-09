const fs = require('fs');
const path = require('path');
const express = require('express');
const { validarToken, requerirPermiso, tienePermiso } = require('../middleware/auth');
const { asyncHandler, responderError } = require('../middleware/errores');
const { buscarArchivoRecursivo, moverArchivo } = require('../utils/archivos');
const { aplicarMarcaDeAgua } = require('../utils/logo');
const { upload } = require('../utils/upload');
const { contenidoImagenValido } = require('../utils/validarArchivo');
const { CARPETA_FOTOS_CABLEADO, CARPETAS_FOTOS, OBSOLETAS_DIR } = require('../settings/paths');
const valoresData = require('../data/valoresCableado');
const refData = require('../data/referencias');
const { registrarCambio } = require('../data/auditoria');

const router = express.Router();

// Nombres legibles de cada campo de la ficha, para armar el mensaje de
// auditoría cuando se edita ("Voltaje: 12 → 14"), en vez de mostrar los
// nombres de columna crudos (voltaje_revision, amperaje_min_medias, etc.).
// Mismas etiquetas que ya usa el formulario en Public/referencias.html.
const ETIQUETAS_CAMPOS_FICHA = {
  voltaje_revision: 'Voltaje (Revisión 14V)',
  amperaje_medias: 'Amperaje medias (bajas)',
  potencia_medias: 'Potencia medias',
  amperaje_altas: 'Amperaje altas',
  potencia_altas: 'Potencia altas',
  voltaje_min: 'Voltaje mínimo',
  amperaje_min_medias: 'Amperaje mín. (medias)',
  potencia_min_medias: 'Potencia mín. (medias)',
  amperaje_min_altas: 'Amperaje mín. (altas)',
  potencia_min_altas: 'Potencia mín. (altas)',
  voltaje_max: 'Voltaje máximo',
  amperaje_max: 'Amperaje máximo',
  potencia_max: 'Potencia máxima',
  posicion_punto: 'Posición punto',
  referencia_cable: 'Referencia cable',
  forma_cableado: 'Forma de cableado',
  cortar_puntas: 'Cortar puntas',
  empujar_cables: 'Empujar cables',
  no_aplica_medias: 'No aplica Medias (Bajas)',
  tipo_circuito: 'Tipo de circuito',
};
// Campos de las variantes extra (Color 2, Stop, Direccional — ver
// data/valoresCableado.js), ej. "Stop · Revisión · Altas · corriente".
const NOMBRES_VARIANTE = { color2: 'Color 2', stop: 'Stop', direccional: 'Direccional' };
const NOMBRES_PRUEBA = { revision: 'Revisión', minimo: 'Mínimo', maximo: 'Máximo' };
for (const c of valoresData.CAMPOS_VARIANTES) {
  ETIQUETAS_CAMPOS_FICHA[c.clave] = `${NOMBRES_VARIANTE[c.variante]} · ${NOMBRES_PRUEBA[c.prueba]} · ${c.funcion === 'bajas' ? 'Bajas' : 'Altas'} · ${c.medida === 'amperaje' ? 'corriente' : 'potencia'}`;
}
const CAMPOS_VARIANTES_FICHA = new Set(valoresData.CAMPOS_VARIANTES.map(c => c.clave));
const CAMPOS_BOOLEANOS_FICHA = new Set(['cortar_puntas', 'empujar_cables', 'no_aplica_medias']);

// Compara la ficha que ya estaba guardada contra la que se acaba de mandar
// a guardar, y arma la lista de campos que realmente cambiaron — para que
// el historial diga qué se corrigió (ej. "Voltaje (Revisión 14V): 12 → 14")
// en vez de un genérico "valores editados" sin detalle. Los campos vacíos
// (null/undefined/'') antes y después no cuentan como cambio.
function compararFichaValores(anterior, nueva) {
  const cambios = [];
  for (const campo of Object.keys(ETIQUETAS_CAMPOS_FICHA)) {
    const esBooleano = CAMPOS_BOOLEANOS_FICHA.has(campo);
    const formatear = (v) => {
      if (esBooleano) return (v === 1 || v === true || v === '1') ? 'Sí' : 'No';
      return (v === null || v === undefined || v === '') ? '(vacío)' : String(v);
    };
    // Las variantes y el tipo que no vienen en la petición no se tocan al
    // guardar (ver guardarFichaVersion), así que tampoco cuentan como cambio.
    if ((CAMPOS_VARIANTES_FICHA.has(campo) || campo === 'tipo_circuito') && (!nueva || nueva[campo] === undefined)) continue;
    const valorAntes = anterior ? anterior[campo] : null;
    const valorDespues = nueva ? nueva[campo] : null;
    const antesTxt = formatear(valorAntes);
    const despuesTxt = formatear(valorDespues);
    if (antesTxt !== despuesTxt) {
      cambios.push({ campo, etiqueta: ETIQUETAS_CAMPOS_FICHA[campo], antes: antesTxt, despues: despuesTxt });
    }
  }
  return cambios;
}

// forma_cableado siempre debería ser un nombre de archivo simple (ej.
// "1017.jpg", ver comentarios más abajo) — nunca una ruta. Si contiene "/",
// "\" o ".." se podría escapar de CARPETA_FOTOS_CABLEADO al construir la
// ruta con path.join (ej. "..%2f..%2f..%2fetc%2fpasswd", que Express
// decodifica como "../../../etc/passwd" antes de llegar aquí) y leer o
// sobrescribir archivos fuera de esa carpeta. Se valida ANTES de tocar el
// filesystem, tanto para leer (GET) como para subir (POST) fotos.
function esNombreArchivoSeguro(nombre) {
  return typeof nombre === 'string' && nombre.length > 0 && !nombre.includes('/') && !nombre.includes('\\') && !nombre.includes('..');
}

// ======================== VALORES Y CABLEADO ========================
// Valores eléctricos medidos y configuración de cableado por referencia/
// color/versión de Circuitos SMD. 'valores_cableado.ver' deja ver la
// ficha; 'valores_cableado.gestion' deja además editar los valores/
// cableado y subir fotos de cableado. Crear la referencia+color+versión en
// sí (y su foto de circuito) se sigue haciendo desde la pantalla de
// Referencias de Circuitos SMD — es el mismo catálogo, no se duplica esa
// pantalla aquí (decisión de Julio).
const puedeVer = requerirPermiso('valores_cableado.ver');
// 02/12/2026 (Julio): una referencia eliminada en Crear referencias (borrado
// suave) no "existe" en Valores: ni en la lista, ni su ficha, ni su foto, ni
// se le pueden editar los valores. Al restaurarla vuelve todo como estaba.
const REF_ELIMINADA = 'Esta referencia está eliminada.';
const puedeGestionar = requerirPermiso('valores_cableado.gestion');

// ==================== PERMISOS POR SECCIÓN (MIGRACIÓN #78) ====================
// 03/12/2026, pedido por Julio: cada parte de la ficha tiene su permiso.
// 'valores_cableado.ver' solo deja entrar y ver la lista; quien tiene
// 'valores_cableado.gestion' ve todo. Lo que no se puede ver NO se manda
// (no basta con ocultarlo en la pantalla).
const PERMISO_SECCION = {
  especificaciones: 'valores_cableado.especificaciones',
  fotoCircuito: 'valores_cableado.foto_circuito',
  fotoCableado: 'valores_cableado.foto_cableado',
  revision: 'valores_cableado.revision',
  minimo: 'valores_cableado.prueba_minimo',
  maximo: 'valores_cableado.prueba_maximo',
  observaciones: 'valores_cableado.observaciones',
};
function seccionesDe(u) {
  const todo = tienePermiso(u.rol_id, 'valores_cableado.gestion');
  const s = {};
  for (const [k, codigo] of Object.entries(PERMISO_SECCION)) s[k] = todo || tienePermiso(u.rol_id, codigo);
  return s;
}
const requerirSeccion = (seccion) => (req, res, next) => {
  if (!seccionesDe(req.usuario)[seccion]) return res.status(403).json({ error: 'No tienes permiso para ver esta parte de la ficha' });
  next();
};
// Campos de cada cuadro: los de la variante principal y los de las demás
// variantes ("<variante>_<prueba>_<funcion>_<medida>", ver data/valoresCableado.js).
const CAMPOS_PRUEBA = {
  revision: ['voltaje_revision', 'amperaje_medias', 'amperaje_altas', 'potencia_medias', 'potencia_altas'],
  minimo: ['voltaje_min', 'amperaje_min_medias', 'amperaje_min_altas', 'potencia_min_medias', 'potencia_min_altas'],
  maximo: ['voltaje_max', 'amperaje_max', 'potencia_max'],
};
const PREFIJO_PRUEBA = { revision: 'rev_', minimo: 'min_', maximo: 'max_' };
const CAMPOS_ESPECIFICACIONES = ['cortar_puntas', 'posicion_punto', 'empujar_cables', 'referencia_cable'];
function filtrarProducto(p, s) {
  const r = { ...p };
  if (!s.especificaciones) CAMPOS_ESPECIFICACIONES.forEach(c => delete r[c]);
  for (const prueba of ['revision', 'minimo', 'maximo']) {
    if (s[prueba]) continue;
    CAMPOS_PRUEBA[prueba].forEach(c => delete r[c]);
    for (const k of Object.keys(r)) {
      const m = k.match(/^(color2|stop|direccional)_(.+)$/);
      if (m && m[2].startsWith(PREFIJO_PRUEBA[prueba])) delete r[k];
    }
  }
  // La foto del circuito solo se marca (sirve para elegir la versión por
  // defecto); la imagen la protege su propia ruta. La forma de cableado se
  // quita si no puede ver esa foto.
  if (!s.fotoCableado) {
    delete r.forma_cableado;
    r.imagenes = (r.imagenes || []).filter(i => i.tipo !== 'cableado');
  }
  return r;
}

router.get('/valores-cableado/productos', validarToken, puedeVer, asyncHandler(async (req, res) => {
  const productos = await valoresData.listarProductos();
  const s = seccionesDe(req.usuario);
  res.json({ count: productos.length, data: productos.map(p => filtrarProducto(p, s)), secciones: s });
}));

// Valores de "forma_cableado" ya usados en otras referencias — llena el
// desplegable de Crear/Editar Referencia. Requiere 'valores_cableado.gestion'
// porque solo se usa desde esa pantalla de edición.
router.get('/valores-cableado/formas-cableado', validarToken, puedeGestionar, asyncHandler(async (req, res) => {
  const formas = await valoresData.listarFormasCableadoConocidas();
  res.json({ formas });
}));

// Foto de circuito de una versión puntual, con la misma marca de agua
// (nombre de quien la ve) que ya usa Circuitos SMD en /api/fotos/* — son
// las mismas fotos protegidas, así que se sirven con la misma protección.
router.get('/valores-cableado/foto-circuito/:version_id', validarToken, puedeVer, requerirSeccion('fotoCircuito'), asyncHandler(async (req, res) => {
  const versionId = parseInt(req.params.version_id, 10);
  if (isNaN(versionId)) return res.status(400).json({ error: 'ID de versión inválido' });
  if (await valoresData.esDeReferenciaEliminada(versionId)) return res.status(404).json({ error: REF_ELIMINADA });

  let filePath = await valoresData.obtenerImagenRutaPorVersion(versionId);
  if (!filePath) return res.status(404).json({ error: 'Esta versión no tiene foto de circuito' });

  if (!fs.existsSync(filePath)) {
    const encontrada = buscarArchivoRecursivo(path.basename(filePath));
    if (encontrada) {
      await valoresData.actualizarImagenRutaVersion(versionId, encontrada);
      filePath = encontrada;
    } else {
      return res.status(404).json({ error: 'Archivo no encontrado en disco' });
    }
  }

  const nombreUsuario = req.usuario.nombre || 'Inspector';
  await aplicarMarcaDeAgua(filePath, nombreUsuario, res);
}));

// Foto de "forma de cableado" — antes era siempre un link público de Google
// Drive (elec_fotos_cableado.url_foto); ahora Julio sube el archivo real y
// se busca por nombre exacto (ej. "1017.jpg") primero en
// CARPETA_FOTOS_CABLEADO y, si no aparece ahí, en las demás carpetas de
// fotos conocidas (por si el archivo quedó movido). El respaldo con el link
// de Drive viejo se quitó el 03/11/2026 (MIGRACIÓN #52): las 93 formas ya
// tienen su archivo en la carpeta de P:.
router.get('/valores-cableado/foto-cableado/:forma_cableado', validarToken, puedeVer, requerirSeccion('fotoCableado'), asyncHandler(async (req, res) => {
  const formaCableado = decodeURIComponent(req.params.forma_cableado || '');
  if (!formaCableado) return res.status(400).json({ error: 'forma_cableado requerido' });
  if (!esNombreArchivoSeguro(formaCableado)) return res.status(400).json({ error: 'forma_cableado inválido' });

  const rutaDirecta = path.join(CARPETA_FOTOS_CABLEADO, formaCableado);
  let filePath = fs.existsSync(rutaDirecta) ? rutaDirecta : buscarArchivoRecursivo(formaCableado, [CARPETA_FOTOS_CABLEADO, ...CARPETAS_FOTOS]);

  if (filePath) {
    const buffer = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'jpeg';
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return res.json({ tipo: 'archivo', data: `data:image/${mime};base64,${buffer.toString('base64')}` });
  }

  return res.status(404).json({ error: 'No hay foto de cableado para esta forma' });
}));

// Subir (o reemplazar) el archivo de foto de una "forma de cableado". Se
// guarda siempre con el mismo nombre que ya tiene en el catálogo (ej.
// "1017.jpg"), dentro de CARPETA_FOTOS_CABLEADO — así la búsqueda de arriba
// la encuentra de inmediato sin tocar nada más en la base de datos. Si ya
// había un archivo con ese nombre, se manda primero a uploads/obsoletas en
// vez de perderse (mismo criterio que las fotos de circuito de SMD).
router.post('/valores-cableado/fotos-cableado/:forma_cableado', validarToken, puedeGestionar, upload.single('imagen'), asyncHandler(async (req, res) => {
  const formaCableado = decodeURIComponent(req.params.forma_cableado || '');
  if (!formaCableado) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'forma_cableado requerido' });
  }
  if (!esNombreArchivoSeguro(formaCableado)) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'forma_cableado inválido' });
  }
  if (!req.file) return res.status(400).json({ error: 'Debe subir una imagen' });
  // Auditoría 01/12/2026 (H-11): se revisa el contenido real del archivo (no
  // solo el tipo que dice el navegador) antes de tocar la carpeta de fotos.
  if (!(await contenidoImagenValido(req.file.path))) {
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'El archivo no es una imagen válida (el contenido no coincide con una imagen, aunque el nombre o la extensión digan lo contrario)' });
  }

  try {
    if (!fs.existsSync(CARPETA_FOTOS_CABLEADO)) fs.mkdirSync(CARPETA_FOTOS_CABLEADO, { recursive: true });

    // Se guarda exactamente con el nombre que ya tiene en el catálogo (el
    // valor de forma_cableado, ej. "1017.jpg") para que la búsqueda por
    // nombre de arriba la encuentre siempre, sin importar la extensión
    // real del archivo que suba Julio.
    const destinoFinal = path.join(CARPETA_FOTOS_CABLEADO, formaCableado);

    const reemplazo = fs.existsSync(destinoFinal);
    if (reemplazo) {
      const fechaSufijo = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const ext = path.extname(destinoFinal);
      const nombreBase = path.basename(destinoFinal, ext);
      moverArchivo(destinoFinal, path.join(OBSOLETAS_DIR, `${nombreBase}_${fechaSufijo}${ext}`));
    }

    moverArchivo(req.file.path, destinoFinal);
    // Queda en el registro general de cambios (Gestión) quién subió o
    // reemplazó la foto y cuándo; la anterior queda en uploads/obsoletas.
    await registrarCambio({
      modulo: 'Valores y Cableado', entidad: 'fotos_cableado', entidadId: formaCableado,
      accion: reemplazo ? 'Edición' : 'Creación',
      detalle: reemplazo
        ? `Foto de cableado ${formaCableado} reemplazada (la anterior se movió a obsoletas)`
        : `Foto de cableado ${formaCableado} subida`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre
    });
    res.json({ success: true, forma_cableado: formaCableado, ruta: destinoFinal });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, error);
  }
}));

// Ficha de valores/cableado de una sola versión — usada por el módulo
// "Crear Referencia" para precargar su formulario de edición (pestaña
// "⚡ Valores y Cableado"). Requiere 'valores_cableado.gestion' porque solo
// tiene sentido para quien vaya a editarlos ahí mismo.
router.get('/valores-cableado/producto/:version_id', validarToken, puedeGestionar, asyncHandler(async (req, res) => {
  const versionId = parseInt(req.params.version_id, 10);
  if (isNaN(versionId)) return res.status(400).json({ error: 'ID de versión inválido' });
  if (await valoresData.esDeReferenciaEliminada(versionId)) return res.status(404).json({ error: REF_ELIMINADA });

  const datos = await valoresData.obtenerFichaVersion(versionId);
  if (!datos) return res.status(404).json({ error: 'Esa versión no existe' });
  res.json({ datos });
}));

// Crear/editar los valores eléctricos y la configuración de cableado de una
// versión puntual (la versión en sí ya debe existir — se crea desde el
// módulo Crear Referencia). Reusa los mismos nombres de campo que ya
// devuelve GET /productos, así el formulario de edición no tiene que
// traducir nada.
router.put('/valores-cableado/productos/:version_id', validarToken, puedeGestionar, asyncHandler(async (req, res) => {
  const versionId = parseInt(req.params.version_id, 10);
  if (isNaN(versionId)) return res.status(400).json({ error: 'ID de versión inválido' });

  const version = await valoresData.existeVersion(versionId);
  if (!version) return res.status(404).json({ error: 'Esa versión no existe — créala primero desde Circuitos SMD' });
  if (await valoresData.esDeReferenciaEliminada(versionId)) return res.status(409).json({ error: REF_ELIMINADA + ' Restáurala en Crear referencias para editar sus valores.' });

  // Se compara ANTES de guardar (contra lo que ya había en la base de
  // datos) para poder dejar en el historial exactamente qué cambió — Julio
  // pidió que quede registrado "cómo se cambió X valor por otro", no solo
  // que "se editaron valores". Si no cambió nada realmente (el usuario le
  // dio Guardar sin tocar nada) no se registra nada nuevo en el historial.
  const fichaAnterior = await valoresData.obtenerFichaVersion(versionId);
  const cambios = compararFichaValores(fichaAnterior, req.body || {});

  await valoresData.guardarFichaVersion(versionId, req.body || {});

  if (cambios.length > 0) {
    const mensaje = `${version.version} · ` + cambios.map(c => `${c.etiqueta}: ${c.antes} → ${c.despues}`).join('; ');
    await refData.insertarSeguimientoCambios(
      version.referencia_id, 'valores_editados',
      { accion: 'Valores y cableado editados', version: version.version, cambios },
      req.usuario.id, mensaje,
      { modulo: 'Valores y Cableado', usuarioNombre: req.usuario.nombre }
    );
  }

  res.json({ success: true, version_id: versionId, codigo_base: version.codigo_base, version: version.version, cambios: cambios.length });
}));

module.exports = router;
