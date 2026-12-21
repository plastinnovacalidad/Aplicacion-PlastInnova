const express = require('express');
const fs = require('fs');
const path = require('path');

const { TMP_DIR, EVIDENCIAS_DIR, CARPETAS_FOTOS, CARPETA_PLANOS_PRODUCTO } = require('../settings/paths');
const { validarToken, requerirPermiso, requerirPermisoAlternativo, obtenerSesionActiva, tienePermiso, obtenerTokenDeCookie, MENSAJE_DEBE_CAMBIAR } = require('../middleware/auth');
const { upload } = require('../utils/upload');
const { sanitizeFilename, moverArchivo } = require('../utils/archivos');
const { ahoraISO } = require('../utils/fechas');
const { validarOBorrar, contenidoRealValido } = require('../utils/validarArchivo');
const { siguienteVersionAutomatica } = require('../utils/versiones');
const { asyncHandler, responderError } = require('../middleware/errores');
const { enTransaccion } = require('../db/connection');
const metroData = require('../data/metrologia');
const whatsappService = require('../whatsapp_bot_service');
const whatsappUsuario = require('../utils/whatsappUsuario');
const { registrarCambio } = require('../data/auditoria');

const router = express.Router();

// Confirma que `objetivo` cae DENTRO de `base` (mismo directorio o
// subcarpeta), no solo que su texto empiece igual — path.relative() da la
// forma correcta de comprobarlo: si el resultado empieza con ".." o es una
// ruta absoluta distinta, es porque `objetivo` se salió de `base` (por
// ejemplo "/uploads/tmp-evil" con base "/uploads/tmp" pasaría un simple
// startsWith() de texto, pero no está realmente adentro).
// 07/12/2026: texto libre de la observación (conserva los saltos de línea).
function textoObservacion(v, max = 2000) {
  return String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
}

// 07/12/2026 (pedido por Julio, MIGRACIÓN #87): máquinas en las que se
// revisa la pieza: "Máquina 1" a "Máquina 22" (se guarda el número).
const TOTAL_MAQUINAS = 22;
function numeroMaquina(v) {
  const n = Number(String(v == null ? '' : v).trim());
  return Number.isInteger(n) && n >= 1 && n <= TOTAL_MAQUINAS ? n : null;
}
function fechaHoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fechaConsulta(v) {
  const s = String(v == null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fechaHoyLocal();
}
function estadoInspeccion(i) {
  if (!i.total_cotas) return 'SIN MEDIDAS';
  return i.fuera > 0 ? 'NO CONFORME' : 'CONFORME';
}
// 09/12/2026 (pedido por Julio, MIGRACIÓN #89): permisos de la observación.
//   ver:    'metrologia.ver_observacion' (texto, quién y cuándo);
//   editar: 'metrologia.editar_observacion' (además edita y ve el historial).
// 'metrologia.gestion' tiene los dos. Sin ellos el servidor no envía el texto.
function puedeEditarObservacion(req) {
  return ['metrologia.editar_observacion', 'metrologia.gestion'].some(p => tienePermiso(req.usuario.rol_id, p));
}
function puedeVerObservacion(req) {
  return puedeEditarObservacion(req) || tienePermiso(req.usuario.rol_id, 'metrologia.ver_observacion');
}

// Inspecciones del tablero de máquinas con sus medidas (para la ventana de
// una máquina y para el filtro por persona). "verObs": si se incluye la
// observación antigua de cada inspección.
async function inspeccionesConMedidas(filas, verObs) {
  const lista = [];
  for (const f of filas) {
    const medidas = await metroData.listarMedidasDeInspeccion(f.id);
    lista.push({
      id: f.id, referencia: f.codigo_base, lote: f.lote, responsable: f.responsable,
      maquina: f.maquina || null, creadoEn: f.created_at, observacion: verObs ? f.observacion : null,
      totalCotas: f.total_cotas, fuera: f.fuera, estado: estadoInspeccion(f),
      medidas: medidas.map(m => ({
        cota: m.cota, estandar: m.medida_estandar, tolerancia: m.tolerancia,
        minima: m.tolerancia_minima, maxima: m.tolerancia_maxima,
        medida: m.medida_real, estado: m.estado,
      })),
    });
  }
  return lista;
}
// Personas del filtro: llegan como ?personas=A&personas=B (máximo 50).
function personasConsulta(v) {
  const lista = (Array.isArray(v) ? v : (v == null ? [] : [v]))
    .map(x => String(x == null ? '' : x).trim().slice(0, 200)).filter(Boolean);
  return [...new Set(lista)].slice(0, 50);
}

// Extensiones que /moldes/ver-plano puede servir (planos e imágenes).
const EXTENSIONES_PLANO = ['.pdf', '.png', '.jpg', '.jpeg', '.webp'];

function estaDentroDe(base, objetivo) {
  const rel = path.relative(path.resolve(base), path.resolve(objetivo));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// ======================== MÓDULO METROLOGÍA Y PLANOS DE MOLDE ========================

router.post('/moldes/referencias', validarToken, requerirPermisoAlternativo(['metrologia.crear_referencia', 'metrologia.gestion']), upload.single('archivo'), async (req, res) => {
  const { codigo_base, version, motivo, cotas } = req.body;
  const usuarioId = req.usuario.id;

  if (!codigo_base || !codigo_base.trim()) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'El código base de la referencia es obligatorio' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Debe subir el archivo del plano (PDF o imagen)' });
  }
  if (!(await validarOBorrar(req, res, req.file.path))) return;

  try {
    // Crear la referencia + su primera versión + sus cotas iniciales + el
    // registro de seguimiento en una sola transacción: si algo falla a la
    // mitad (por ejemplo, una cota con datos inválidos que rompe la
    // consulta), no queda una referencia "huérfana" sin versión ni cotas.
    const refId = await enTransaccion(async () => {
      const existente = await metroData.existeReferenciaPorCodigo(codigo_base.trim());
      if (existente) {
        const error = new Error('Ya existe una referencia de molde con ese código');
        error.status = 409;
        throw error;
      }

      const resRef = await metroData.crearReferencia(codigo_base.trim(), usuarioId);
      const refId = resRef.lastID;

      const ver = version && version.trim() ? version.trim().toUpperCase() : 'V1';
      const ext = path.extname(req.file.originalname);
      const nombreArchivo = sanitizeFilename(codigo_base.trim().replace(/\//g, '_')) + '_' + ver + ext;
      const destinoFinal = path.join(TMP_DIR, nombreArchivo);
      moverArchivo(req.file.path, destinoFinal);

      await metroData.crearVersion(refId, ver, destinoFinal, 'activa', usuarioId);

      if (cotas) {
        let parsedCotas = [];
        try {
          parsedCotas = typeof cotas === 'string' ? JSON.parse(cotas) : cotas;
        } catch (e) {}

        for (const c of parsedCotas) {
          if (!c.cota || c.medida_estandar === undefined || c.tolerancia === undefined) continue;
          const est = parseFloat(c.medida_estandar) || 0;
          const tol = parseFloat(c.tolerancia) || 0;
          const tolMax = est + tol;
          const tolMin = est - tol;

          await metroData.crearCota(refId, c.cota.trim().toUpperCase(), est, tol, tolMax, tolMin);
        }
      }

      await metroData.insertarSeguimiento(
        refId, 'creacion',
        { codigo_base: codigo_base.trim(), version: ver, archivo: destinoFinal },
        motivo || 'Creación de referencia y cotas iniciales', usuarioId
      );

      return refId;
    });

    res.status(201).json({ success: true, referencia_id: refId, codigo_base: codigo_base.trim() });
  } catch (e) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, e);
  }
});

// Mismo motivo que en GET /moldes/referencias/:codigo un poco más abajo: la
// pantalla de administración (crear/versionar referencias) necesita poder
// listarlas aunque quien la use no tenga 'metrologia.ver'.
// 04/12/2026 (pedido por Julio): Crear referencia (planos) aparece también con
// solo editar o eliminar cotas o ver el registro de cambios; para eso hay que
// poder leer la lista y el detalle de las referencias de molde.
// 07/12/2026 (reportado por Julio: 1036 y 1036H salían juntas): nombres de
// las carpetas de producto de P:\30. Inyeccion\30.14 (1001, 1001P, 1036H…),
// sin el círculo verde. Las pantallas agrupan las referencias con esta lista
// (ver Public/js/referencias-por-producto.js). Solo lee nombres de carpetas;
// se guarda 10 minutos para no recorrer la red en cada carga.
let carpetasProductoCache = { en: 0, lista: null };
router.get('/moldes/carpetas-producto', validarToken, requerirPermisoAlternativo(['metrologia.ver', 'metrologia.gestion', 'metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas', 'metrologia.eliminar_cotas', 'metrologia.auditoria']), (req, res) => {
  const ahora = Date.now();
  if (!carpetasProductoCache.lista || ahora - carpetasProductoCache.en > 10 * 60 * 1000) {
    try {
      const lista = fs.readdirSync(CARPETA_PLANOS_PRODUCTO, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name.replace(/^[^\p{L}\p{N}]+/u, '').trim())
        .filter(Boolean);
      carpetasProductoCache = { en: ahora, lista };
    } catch (e) {
      return res.json({ carpetas: [], disponible: false });
    }
  }
  res.json({ carpetas: carpetasProductoCache.lista, disponible: true });
});

router.get('/moldes/referencias', validarToken, requerirPermisoAlternativo(['metrologia.ver', 'metrologia.gestion', 'metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas', 'metrologia.eliminar_cotas', 'metrologia.auditoria']), asyncHandler(async (req, res) => {
  const refs = await metroData.listarReferenciasConVersionActiva();
  res.json({ referencias: refs });
}));

// Estas dos rutas no usan el middleware validarToken porque el visor de
// PDF/imagen (<iframe>/<img>) no puede mandar headers personalizados. Antes
// el token viajaba visible en la URL (?token=...); ahora se lee de la
// cookie httpOnly que el navegador manda solo, así que la URL ya no expone
// el token de sesión (por ejemplo en el historial del navegador o en logs
// del servidor).
router.get('/moldes/ver-plano', (req, res) => {
  const token = obtenerTokenDeCookie(req) || req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Token requerido' });
  const usuario = obtenerSesionActiva(token);
  if (!usuario) return res.status(401).json({ error: 'Token inválido o sesión expirada' });
  if (usuario.debeCambiarContrasena) return res.status(403).json({ error: MENSAJE_DEBE_CAMBIAR, debeCambiarContrasena: true });

  // Antes solo dejaba ver el plano a quien tuviera 'metrologia.ver' o
  // 'metrologia.gestion' — pero ahora "Crear Referencia (Planos)" también
  // muestra el plano actual dentro de Modificación/Nueva versión, a la que
  // puede entrar alguien con 'metrologia.crear_referencia' o
  // 'metrologia.versiones' sin tener necesariamente 'metrologia.ver' (ese
  // permiso es para inspeccionar, no para administrar). Mismo criterio que
  // ya se usa en GET /moldes/referencias/:codigo.
  const permisosValidos = ['metrologia.ver', 'metrologia.gestion', 'metrologia.crear_referencia', 'metrologia.versiones'];
  if (!permisosValidos.some(p => tienePermiso(usuario.rol_id, p))) {
    return res.status(403).json({ error: 'No tienes permiso' });
  }

  const ruta = req.query.ruta;
  if (!ruta) return res.status(400).json({ error: 'Ruta requerida' });

  // Antes se hacía path.resolve(ruta) y, si ese archivo existía en disco, se
  // servía tal cual — sin comprobar que estuviera dentro de una carpeta
  // permitida. Eso dejaba leer CUALQUIER archivo del servidor al que el
  // proceso de Node tuviera acceso (sesiones.json con los tokens de todos
  // los usuarios, el .env, la base de datos) con solo mandar su ruta
  // absoluta en ?ruta=... — cualquier rol con acceso a Metrología podía
  // hacerlo. Ahora solo se sirve un archivo si cae dentro de una carpeta
  // donde realmente pueden vivir planos: TMP_DIR (donde queda todo plano
  // recién subido) o alguna de las CARPETAS_FOTOS (planos más viejos,
  // importados desde antes de que existiera este sistema).
  //
  // Seguridad (auditoría 01/12/2026, H-04): se quitó el respaldo que buscaba
  // el archivo por su nombre recorriendo E:\ y las demás carpetas de fotos
  // (servía cualquier archivo con ese nombre y bloqueaba el servidor mientras
  // recorría el disco). Ahora solo se sirve si la ruta cae dentro de una
  // carpeta permitida, o si el archivo está directamente en TMP_DIR (sin
  // recorrer subcarpetas). Además solo se sirven planos o imágenes.
  // 04/12/2026: también la carpeta de red de planos de producto (30.14).
  const carpetasPermitidas = [TMP_DIR, ...CARPETAS_FOTOS, CARPETA_PLANOS_PRODUCTO];
  const resuelta = path.resolve(ruta);
  let filePath = carpetasPermitidas.some(c => estaDentroDe(c, resuelta)) && fs.existsSync(resuelta)
    ? resuelta
    : null;
  if (!filePath) {
    const enTmp = path.join(TMP_DIR, path.basename(ruta));
    if (fs.existsSync(enTmp)) filePath = enTmp;
  }
  if (!filePath) return res.status(404).json({ error: 'Archivo no encontrado' });
  if (!EXTENSIONES_PLANO.includes(path.extname(filePath).toLowerCase())) {
    return res.status(404).json({ error: 'Archivo no encontrado' });
  }
  res.sendFile(filePath);
});

router.get('/moldes/ver-evidencia', (req, res) => {
  const token = obtenerTokenDeCookie(req) || req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Token requerido' });
  const usuario = obtenerSesionActiva(token);
  if (!usuario) return res.status(401).json({ error: 'Token inválido o sesión expirada' });
  if (usuario.debeCambiarContrasena) return res.status(403).json({ error: MENSAJE_DEBE_CAMBIAR, debeCambiarContrasena: true });

  if (!tienePermiso(usuario.rol_id, 'metrologia.ver') && !tienePermiso(usuario.rol_id, 'metrologia.gestion')) {
    return res.status(403).json({ error: 'No tienes permiso' });
  }

  const ruta = req.query.ruta;
  if (!ruta) return res.status(400).json({ error: 'Ruta requerida' });

  // Mismo problema y misma corrección que en /moldes/ver-plano de arriba:
  // solo se sirve el archivo si cae dentro de EVIDENCIAS_DIR, que es la
  // única carpeta donde este sistema guarda fotos de evidencia.
  const resuelta = path.resolve(ruta);
  let filePath = estaDentroDe(EVIDENCIAS_DIR, resuelta) && fs.existsSync(resuelta) ? resuelta : null;
  if (!filePath) {
    const basename = path.basename(ruta);
    if (fs.existsSync(path.join(EVIDENCIAS_DIR, basename))) {
      filePath = path.join(EVIDENCIAS_DIR, basename);
    } else {
      return res.status(404).json({ error: 'Evidencia no encontrada en disco' });
    }
  }
  res.sendFile(filePath);
});

// Antes pedía el permiso 'metrologia.editar', que ya no existe en el
// catálogo (settings/permisos.js) desde hace tiempo — solo funcionaba
// porque admin e inspector todavía tenían ese código viejo asignado desde
// antes. Se cambia a 'metrologia.editar_cotas' (el mismo que ya usa
// PUT /moldes/cotas/:id), que sí está en el catálogo actual y es el
// correcto para esta acción.
router.post('/moldes/referencias/:codigo/cotas', validarToken, requerirPermisoAlternativo(['metrologia.editar_cotas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const { cota, medida_estandar, tolerancia, motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (!cota || medida_estandar === undefined || tolerancia === undefined) {
    return res.status(400).json({ error: 'Cota, medida estándar y tolerancia son requeridas' });
  }

  const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });

  const est = parseFloat(medida_estandar) || 0;
  const tol = parseFloat(tolerancia) || 0;
  const tolMax = est + tol;
  const tolMin = est - tol;

  await metroData.crearCota(ref.id, cota.trim().toUpperCase(), est, tol, tolMax, tolMin);

  await metroData.insertarSeguimiento(
    ref.id, 'creacion_cota',
    { cota: cota.trim().toUpperCase(), medida_estandar: est, tolerancia: tol },
    motivo || 'Adición de nueva cota', usuarioId
  );

  res.status(201).json({ success: true });
}));

// Antes solo dejaba ver el detalle de un molde a quien tuviera
// 'metrologia.ver' (o 'metrologia.gestion') — pero ahora también lo usa la
// pantalla de administración de Referencias de Planos (crear/subir nueva
// versión/modificar), a la que puede entrar alguien con 'metrologia.
// crear_referencia' o 'metrologia.versiones' sin tener necesariamente
// 'metrologia.ver' (ese permiso es para inspeccionar, no para administrar).
// Se agregan esos dos como alternativas para que no se quede sin poder ver
// el detalle de lo que él mismo puede crear o versionar.
router.get('/moldes/referencias/:codigo', validarToken, requerirPermisoAlternativo(['metrologia.ver', 'metrologia.gestion', 'metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas', 'metrologia.eliminar_cotas', 'metrologia.auditoria']), asyncHandler(async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const ref = await metroData.buscarReferenciaConCreador(codigo);
  if (!ref) return res.status(404).json({ error: 'Referencia de molde no encontrada' });

  const versionActiva = await metroData.buscarVersionActiva(ref.id);
  const versiones = await metroData.listarVersiones(ref.id);
  const cotas = await metroData.listarCotas(ref.id);
  const verObs = puedeVerObservacion(req), editarObs = puedeEditarObservacion(req);
  // 09/12/2026 (MIGRACIÓN #89): sin permiso de ver, las observaciones
  // antiguas de las inspecciones no se envían.
  // 10/12/2026 (pedido por Julio): cada inspección trae su resultado para el
  // historial (cotas medidas, cuántas fuera y cuáles), y aparte las medidas
  // de la referencia para la gráfica de tendencia. Solo lectura.
  const medidasRef = await metroData.listarMedidasDeReferencia(ref.id);
  const porInspeccion = new Map();
  for (const m of medidasRef) {
    if (!porInspeccion.has(m.inspeccion_id)) porInspeccion.set(m.inspeccion_id, { total: 0, fuera: [] });
    const r = porInspeccion.get(m.inspeccion_id);
    r.total++;
    if (String(m.estado || '').toUpperCase() !== 'CONFORME') r.fuera.push(m.cota);
  }
  const inspecciones = (await metroData.listarInspecciones(ref.id))
    .map(i => (verObs ? i : { ...i, observacion: null }))
    .map(i => {
      const r = porInspeccion.get(i.id) || { total: 0, fuera: [] };
      return { ...i, total_cotas: r.total, total_fuera: r.fuera.length, cotas_fuera: r.fuera };
    });
  const medidasHistorial = medidasRef.map(m => ({
    inspeccion_id: m.inspeccion_id, cota_id: m.cota_id, cota: m.cota, medida_real: m.medida_real,
    estado: m.estado, tolerancia_minima: m.tolerancia_minima, tolerancia_maxima: m.tolerancia_maxima,
  }));
  const seguimiento = await metroData.listarSeguimientoSinInspeccion(ref.id);
  // 07/12/2026 (MIGRACIÓN #88): observación fija de la referencia, su
  // historial y si esta persona la puede cambiar. 09/12/2026 (MIGRACIÓN
  // #89): el texto solo con permiso de ver; el historial solo con permiso
  // de editar.
  const fija = verObs ? await metroData.obtenerObservacionFija(ref.id) : null;
  const observacionFija = {
    puedeVer: verObs,
    texto: (fija && fija.observacion_fija) || null,
    actualizadaEn: (fija && fija.observacion_fija_en) || null,
    actualizadaPor: (fija && fija.observacion_fija_por) || null,
    historial: editarObs ? await metroData.listarHistorialObservacionFija(ref.id) : [],
    puedeEditar: editarObs,
  };

  res.json({
    referencia: ref,
    version_activa: versionActiva || null,
    versiones,
    cotas,
    inspecciones,
    medidasHistorial,
    seguimiento,
    observacionFija
  });
}));

router.post('/moldes/referencias/:codigo/medidas', validarToken, requerirPermisoAlternativo(['metrologia.inspeccionar', 'metrologia.gestion']), upload.any(), async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const { fecha, responsable, lote, molde, medidas } = req.body;
  // 07/12/2026: la observación por inspección (MIGRACIÓN #86) se reemplazó
  // por la observación fija de la referencia (MIGRACIÓN #88). Las
  // inspecciones nuevas ya no la guardan; las anteriores la conservan.
  const observacion = null;
  const usuarioId = req.usuario.id;

  if (!fecha || !responsable) {
    if (req.files) req.files.forEach(f => { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); });
    return res.status(400).json({ error: 'Fecha y responsable son obligatorios' });
  }
  // 07/12/2026 (MIGRACIÓN #87): la máquina es obligatoria.
  const maquina = numeroMaquina(req.body.maquina);
  if (!maquina) {
    if (req.files) req.files.forEach(f => { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); });
    return res.status(400).json({ error: `Elige la máquina (1 a ${TOTAL_MAQUINAS}) en la que se revisó la pieza` });
  }

  let parsedMedidas = [];
  try {
    parsedMedidas = typeof medidas === 'string' ? JSON.parse(medidas) : medidas;
  } catch (e) {
    if (req.files) req.files.forEach(f => { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); });
    return res.status(400).json({ error: 'Formato de medidas inválido' });
  }

  // Con upload.any() pueden llegar varias fotos de evidencia a la vez (una
  // por cota); se revisa el contenido real de cada una antes de seguir.
  if (req.files && req.files.length > 0) {
    for (const f of req.files) {
      if (!(await contenidoRealValido(f.path))) {
        req.files.forEach(ff => { if (fs.existsSync(ff.path)) fs.unlinkSync(ff.path); });
        return res.status(400).json({ error: 'Una de las fotos de evidencia no es una imagen o PDF válido (el contenido no coincide con el tipo esperado)' });
      }
    }
  }

  try {
    // La inspección y todas sus medidas (puede haber varias decenas de
    // cotas por inspección) se guardan como una sola unidad: si una medida
    // falla a mitad del lote, no queda una inspección con solo la mitad de
    // sus medidas guardadas.
    const inspeccionId = await enTransaccion(async () => {
      const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
      if (!ref) {
        const error = new Error('Referencia no encontrada');
        error.status = 404;
        throw error;
      }

      const resInsp = await metroData.crearInspeccion(ref.id, fecha, responsable, lote, molde, usuarioId, observacion, maquina);
      const inspeccionId = resInsp.lastID;

      const fileMap = {};
      if (req.files) {
        req.files.forEach(f => {
          fileMap[f.fieldname] = f;
        });
      }

      for (const m of parsedMedidas) {
        const cotaId = parseInt(m.cota_id, 10);
        const medidaReal = parseFloat(m.medida_real);
        if (isNaN(cotaId) || isNaN(medidaReal)) continue;

        const cotaInfo = await metroData.buscarCotaPorId(cotaId);
        if (!cotaInfo) continue;

        const estadoMedida = (medidaReal >= cotaInfo.tolerancia_minima && medidaReal <= cotaInfo.tolerancia_maxima) ? 'CONFORME' : 'FUERA DE TOLERANCIA';

        let evidenciaPath = null;
        const fileKey = `evidencia_${cotaId}`;
        if (fileMap[fileKey]) {
          const f = fileMap[fileKey];
          const ext = path.extname(f.originalname);
          const nuevoNombre = `evid_cota_${cotaId}_${Date.now()}${ext}`;
          const destino = path.join(EVIDENCIAS_DIR, nuevoNombre);
          fs.renameSync(f.path, destino);
          evidenciaPath = destino;
        }

        await metroData.crearMedidaDetalle(inspeccionId, cotaId, medidaReal, estadoMedida, evidenciaPath, cotaInfo);
      }

      return inspeccionId;
    });

    // 10/12/2026 (pedido por Julio): al guardar solo queda el registro; el
    // reporte (imagen) se genera y se envía únicamente con el botón "Enviar
    // a mi WhatsApp" del detalle (antes se mandaba el PDF por detrás).
    res.status(201).json({ success: true, inspeccion_id: inspeccionId });
  } catch (e) {
    if (req.files) req.files.forEach(f => { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); });
    responderError(req, res, e);
  }
});

// Antes pedía el permiso 'metrologia.crear', que ya no existe en el
// catálogo — igual que arriba, solo funcionaba por un código viejo que
// admin e inspector conservaban de antes. Se cambia a 'metrologia.versiones',
// que es justo el permiso del catálogo actual pensado para esto ("Subir y
// gestionar nuevas versiones de planos").
router.post('/moldes/referencias/:codigo/versiones', validarToken, requerirPermisoAlternativo(['metrologia.versiones', 'metrologia.gestion']), upload.single('archivo'), async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const { motivo, version: versionManual } = req.body;
  const usuarioId = req.usuario.id;

  if (!req.file) return res.status(400).json({ error: 'Debe subir el archivo del plano' });
  if (!motivo || !motivo.trim()) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'El motivo del cambio es obligatorio' });
  }
  if (!(await validarOBorrar(req, res, req.file.path))) return;

  try {
    // Marcar la versión anterior como obsoleta + crear la nueva versión +
    // dejar el registro de seguimiento, todo junto: si algo falla a mitad
    // de camino, la versión anterior no se queda marcada como obsoleta sin
    // que exista todavía una versión nueva que la reemplace.
    const nuevaVersion = await enTransaccion(async () => {
      const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
      if (!ref) {
        const error = new Error('Referencia no encontrada');
        error.status = 404;
        throw error;
      }

      const versionActiva = await metroData.buscarVersionActivaMasReciente(ref.id);

      let nuevaVersion = 'V1';
      if (versionManual && versionManual.trim()) {
        nuevaVersion = versionManual.trim().toUpperCase();
      } else {
        nuevaVersion = siguienteVersionAutomatica(versionActiva);
      }

      if (versionActiva) {
        await metroData.marcarVersionObsoleta(versionActiva.id);
      }

      const ext = path.extname(req.file.originalname);
      const nombreArchivo = sanitizeFilename(codigo.replace(/\//g, '_')) + '_' + nuevaVersion + ext;
      const destinoFinal = path.join(TMP_DIR, nombreArchivo);
      moverArchivo(req.file.path, destinoFinal);

      const resultVer = await metroData.crearVersion(ref.id, nuevaVersion, destinoFinal, 'activa', usuarioId);
      // Red de seguridad: si por algún motivo esta referencia tenía OTRA
      // fila también marcada 'activa' (datos viejos, importación duplicada,
      // etc.), se retira aquí — mismo patrón ya usado en Circuitos SMD.
      await metroData.retirarOtrasVersionesActivas(ref.id, resultVer.lastID);

      await metroData.insertarSeguimiento(
        ref.id, 'nueva_version',
        { version: nuevaVersion, archivo: destinoFinal },
        motivo, usuarioId
      );

      return nuevaVersion;
    });

    res.status(201).json({ success: true, version: nuevaVersion });
  } catch (e) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, e);
  }
});

// Modificar versión actual (reemplaza el archivo del plano, misma versión)
// — antes esta acción no existía en Metrología: solo se podía "Subir
// Versión" (que siempre crea una versión nueva). Mismo patrón que
// /referencias/:codigo_base/modificar-version en Circuitos SMD: el motivo
// es opcional acá (a diferencia de "nueva versión", que sí lo exige), para
// mantener la misma diferencia de comportamiento entre las dos acciones que
// ya existe en electrónica.
router.post('/moldes/referencias/:codigo/modificar-version', validarToken, requerirPermisoAlternativo(['metrologia.versiones', 'metrologia.gestion']), upload.single('archivo'), async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const { motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (!req.file) return res.status(400).json({ error: 'Debe subir el archivo del plano para reemplazar la versión actual' });
  if (!(await validarOBorrar(req, res, req.file.path))) return;

  try {
    const { versionActiva, destinoFinal } = await enTransaccion(async () => {
      const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
      if (!ref) {
        const error = new Error('Referencia no encontrada');
        error.status = 404;
        throw error;
      }

      const versionActiva = await metroData.buscarVersionActivaMasReciente(ref.id);
      if (!versionActiva) {
        const error = new Error('No hay versión activa para modificar');
        error.status = 404;
        throw error;
      }

      const ext = path.extname(req.file.originalname);
      const nombreArchivo = sanitizeFilename(codigo.replace(/\//g, '_')) + '_' + versionActiva.version + '_mod' + Date.now() + ext;
      const destinoFinal = path.join(TMP_DIR, nombreArchivo);
      moverArchivo(req.file.path, destinoFinal);

      const rutaAnterior = versionActiva.archivo_ruta;
      await metroData.actualizarArchivoVersion(destinoFinal, versionActiva.id);
      // Misma red de seguridad que en "nueva versión".
      await metroData.retirarOtrasVersionesActivas(ref.id, versionActiva.id);

      await metroData.insertarSeguimiento(
        ref.id, 'modificacion',
        { accion: 'Modificación de versión actual', version: versionActiva.version, archivo: { antes: rutaAnterior, despues: destinoFinal } },
        motivo || null, usuarioId
      );

      return { versionActiva, destinoFinal };
    });

    res.json({ success: true, message: `Versión ${versionActiva.version} modificada correctamente`, archivo_ruta: destinoFinal });
  } catch (e) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, e);
  }
});

router.put('/moldes/cotas/:id', validarToken, requerirPermisoAlternativo(['metrologia.editar_cotas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const cotaId = parseInt(req.params.id, 10);
  const { cota: nombreCota, medida_estandar, tolerancia, motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (isNaN(cotaId)) return res.status(400).json({ error: 'ID de cota inválido' });
  if (!motivo || !motivo.trim()) return res.status(400).json({ error: 'El motivo de la modificación es obligatorio' });

  const cotaActual = await metroData.buscarCotaPorId(cotaId);
  if (!cotaActual) return res.status(404).json({ error: 'Cota no encontrada' });

  const nombre = nombreCota !== undefined && nombreCota.trim() !== '' ? nombreCota.trim().toUpperCase() : cotaActual.cota;
  const est = medida_estandar !== undefined ? parseFloat(medida_estandar) : cotaActual.medida_estandar;
  const tol = tolerancia !== undefined ? parseFloat(tolerancia) : cotaActual.tolerancia;
  const tolMax = est + tol;
  const tolMin = est - tol;

  await metroData.actualizarCota(cotaId, nombre, est, tol, tolMax, tolMin);

  await metroData.insertarSeguimiento(
    cotaActual.referencia_id, 'modificacion_cota',
    { cota: nombre, anterior: { cota: cotaActual.cota, estandar: cotaActual.medida_estandar, tolerancia: cotaActual.tolerancia }, nuevo: { cota: nombre, estandar: est, tolerancia: tol } },
    motivo, usuarioId
  );

  res.json({ success: true });
}));

router.delete('/moldes/cotas/:id', validarToken, requerirPermisoAlternativo(['metrologia.eliminar_cotas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const cotaId = parseInt(req.params.id, 10);
  const usuarioId = req.usuario.id;
  const { motivo } = req.body;
  if (isNaN(cotaId)) return res.status(400).json({ error: 'ID de cota inválido' });
  if (!motivo || !motivo.trim()) return res.status(400).json({ error: 'El motivo de la eliminación es obligatorio' });

  const cota = await metroData.buscarCotaPorId(cotaId);
  if (!cota) return res.status(404).json({ error: 'Cota no encontrada' });

  // Julio pidió que esto se bloquee (no solo avisar) cuando la cota ya
  // tiene mediciones guardadas en alguna inspección — si se deja borrar,
  // esas mediciones no se pierden de la base de datos, pero desaparecen en
  // silencio de cualquier reporte de inspección vieja que las use (el JOIN
  // de listarMedidasDeInspeccion() con moldes_cotas ya no las encuentra).
  const { total } = await metroData.contarMedidasDeCota(cotaId);
  if (total > 0) {
    return res.status(409).json({
      error: `No se puede eliminar la cota "${cota.cota}": tiene ${total} medición(es) guardadas en inspecciones anteriores. Elimínela solo si esas inspecciones ya no importan, o modifíquela en vez de borrarla.`
    });
  }

  await metroData.eliminarCota(cotaId);

  await metroData.insertarSeguimiento(
    cota.referencia_id, 'eliminacion_cota',
    { cota: cota.cota },
    motivo.trim(), usuarioId
  );

  res.json({ success: true });
}));

// 16/12/2026 (pedido por Julio): eliminar una inspección guardada desde el
// historial de Metrología. Pide el permiso aparte
// 'metrologia.eliminar_inspecciones' (o 'metrologia.gestion'). Se borran
// también sus medidas, el historial de su observación y sus fotos de
// evidencia (solo archivos dentro de EVIDENCIAS_DIR). Queda en la auditoría.
router.delete('/moldes/inspeccion/:id', validarToken, requerirPermisoAlternativo(['metrologia.eliminar_inspecciones', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const inspId = parseInt(req.params.id, 10);
  if (isNaN(inspId)) return res.status(400).json({ error: 'ID inválido' });
  const borrada = await enTransaccion(() => metroData.eliminarInspeccion(inspId));
  for (const ruta of borrada.evidencias) {
    try {
      const resuelta = path.resolve(ruta);
      if (estaDentroDe(EVIDENCIAS_DIR, resuelta) && fs.existsSync(resuelta)) fs.unlinkSync(resuelta);
    } catch (e) { /* si falla la foto, la inspección ya quedó eliminada */ }
  }
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_inspecciones', entidadId: inspId, accion: 'Eliminación',
    detalle: `Inspección #${inspId} eliminada del historial de "${borrada.codigo_base || borrada.referencia_id}" (${borrada.fecha}, lote ${borrada.lote || '-'}${borrada.maquina ? ', Máquina ' + borrada.maquina : ''}, responsable ${borrada.responsable || '-'}): ${borrada.total_medidas} medida(s) y ${borrada.evidencias.length} foto(s) de evidencia.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, id: inspId, referencia: borrada.codigo_base || null });
}));

router.get('/moldes/inspeccion-detalle/:id', validarToken, requerirPermisoAlternativo(['metrologia.ver', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const inspId = parseInt(req.params.id, 10);
  if (isNaN(inspId)) return res.status(400).json({ error: 'ID inválido' });
  const inspeccion = await metroData.buscarInspeccionConCreador(inspId);
  if (!inspeccion) return res.status(404).json({ error: 'Inspección no encontrada' });
  const medidas = await metroData.listarMedidasDeInspeccion(inspId);
  // 07/12/2026 (MIGRACIÓN #86): historial de la observación y si esta
  // persona la puede editar. 09/12/2026 (MIGRACIÓN #89): el texto solo con
  // permiso de ver; el historial solo con permiso de editar.
  const verObs = puedeVerObservacion(req), editarObs = puedeEditarObservacion(req);
  if (!verObs) inspeccion.observacion = null;
  const historialObservacion = editarObs ? await metroData.listarHistorialObservacion(inspId) : [];
  res.json({ inspeccion, medidas, historialObservacion, puedeEditarObservacion: editarObs, puedeVerObservacion: verObs });
}));

// 07/12/2026 (pedido por Julio, MIGRACIÓN #87): tablero "Máquinas –
// Metrología". Solo consulta. "fecha" es la fecha de la inspección (por
// defecto, hoy).
// Resumen de las 22 máquinas: cuántas inspecciones tiene cada una ese día,
// cuántas no conformes y la última referencia revisada.
router.get('/moldes/maquinas/dia', validarToken, requerirPermisoAlternativo(['metrologia.tablero_maquinas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const fecha = fechaConsulta(req.query.fecha);
  // 07/12/2026: filtro por persona (?personas=A&personas=B): las 22
  // máquinas se siguen mostrando, pero solo cuentan lo de esas personas.
  const filtro = personasConsulta(req.query.personas);
  const todas = await metroData.listarInspeccionesPorMaquinaDelDia(fecha);
  const elegidas = new Set(filtro);
  // 18/12/2026: la persona es el usuario enlazado (ver data/metrologia.js).
  const filas = filtro.length ? todas.filter(f => elegidas.has(String(f.persona || '').trim())) : todas;
  const maquinas = [];
  for (let n = 1; n <= TOTAL_MAQUINAS; n++) {
    const suyas = filas.filter(f => Number(f.maquina) === n);
    const cuenta = (e) => suyas.filter(f => estadoInspeccion(f) === e).length;
    const noConformes = cuenta('NO CONFORME'), conformes = cuenta('CONFORME'), sinMedidas = cuenta('SIN MEDIDAS');
    const ultima = suyas[suyas.length - 1];
    maquinas.push({
      numero: n,
      nombre: `Máquina ${n}`,
      total: suyas.length,
      conformes, noConformes, sinMedidas,
      estado: noConformes ? 'no_conforme' : conformes ? 'conforme' : suyas.length ? 'sin_medidas' : 'sin_inspecciones',
      ultimaReferencia: ultima ? ultima.codigo_base : null,
      ultimaHora: ultima ? ultima.created_at : null,
    });
  }
  // Personas que inspeccionaron ese día en alguna máquina (sin filtrar),
  // para la lista del filtro.
  const conteo = new Map();
  todas.forEach(f => { const n = String(f.persona || '').trim(); if (n) conteo.set(n, (conteo.get(n) || 0) + 1); });
  const personas = [...conteo].map(([nombre, total]) => ({ nombre, total }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  res.json({ fecha, hoy: fechaHoyLocal(), maquinas, personas, filtroPersonas: filtro });
}));

// 07/12/2026 (pedido por Julio): pestaña "Seguimiento por persona" del
// tablero. Cuántas inspecciones hizo una persona cada día entre dos fechas
// (máximo 62 días), y la lista de personas que inspeccionaron en ese
// periodo. Cuenta todas sus inspecciones, tengan o no máquina. Solo consulta.
function fechaValida(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [a, m, d] = s.split('-').map(Number);
  const f = new Date(a, m - 1, d);
  return f.getFullYear() === a && f.getMonth() === m - 1 && f.getDate() === d ? s : null;
}
router.get('/moldes/maquinas/seguimiento', validarToken, requerirPermisoAlternativo(['metrologia.tablero_maquinas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const desde = fechaValida(req.query.desde), hasta = fechaValida(req.query.hasta);
  if (!desde || !hasta || desde > hasta) return res.status(400).json({ error: 'Periodo inválido' });
  const dias = (new Date(hasta + 'T00:00:00') - new Date(desde + 'T00:00:00')) / 86400000;
  if (dias > 62) return res.status(400).json({ error: 'El periodo no puede pasar de 62 días' });
  const persona = String(req.query.persona == null ? '' : req.query.persona).trim().slice(0, 200);
  const filas = await metroData.listarInspeccionesPorRango(desde, hasta);
  const conteo = new Map();
  const porDia = {};
  filas.forEach(f => {
    const n = String(f.persona || '').trim();
    if (!n) return;
    conteo.set(n, (conteo.get(n) || 0) + 1);
    if (persona && n === persona) porDia[f.fecha] = (porDia[f.fecha] || 0) + 1;
  });
  const personas = [...conteo].map(([nombre, total]) => ({ nombre, total }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  res.json({ desde, hasta, hoy: fechaHoyLocal(), persona: persona || null, personas, porDia });
}));

// Inspecciones de una persona en un día, con sus medidas (al tocar un día
// del calendario).
router.get('/moldes/maquinas/seguimiento/inspecciones', validarToken, requerirPermisoAlternativo(['metrologia.tablero_maquinas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const fecha = fechaValida(req.query.fecha);
  const persona = String(req.query.persona == null ? '' : req.query.persona).trim().slice(0, 200);
  if (!fecha || !persona) return res.status(400).json({ error: 'Falta la fecha o la persona' });
  const filas = await metroData.listarInspeccionesPorRango(fecha, fecha, persona);
  res.json({ fecha, hoy: fechaHoyLocal(), persona, inspecciones: await inspeccionesConMedidas(filas, puedeVerObservacion(req)) });
}));

// Inspecciones de una máquina ese día, con sus medidas.
router.get('/moldes/maquinas/:numero/dia', validarToken, requerirPermisoAlternativo(['metrologia.tablero_maquinas', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const numero = numeroMaquina(req.params.numero);
  if (!numero) return res.status(400).json({ error: 'Máquina inválida' });
  const fecha = fechaConsulta(req.query.fecha);
  const filtro = personasConsulta(req.query.personas);
  const filas = await metroData.listarInspeccionesPorMaquinaDelDia(fecha, numero, filtro);
  const inspecciones = await inspeccionesConMedidas(filas, puedeVerObservacion(req));
  res.json({ fecha, maquina: { numero, nombre: `Máquina ${numero}` }, inspecciones });
}));

// 07/12/2026 (pedido por Julio, MIGRACIÓN #88): escribir o cambiar la
// observación fija de una referencia. Mismo permiso que corregir la
// observación de una inspección; motivo obligatorio; cada cambio queda
// registrado. Un texto vacío la quita (también queda registrado).
router.put('/moldes/referencias/:codigo/observacion-fija', validarToken, requerirPermisoAlternativo(['metrologia.editar_observacion', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const b = req.body || {};
  const motivo = textoObservacion(b.motivo, 500);
  if (!motivo) return res.status(400).json({ error: 'El motivo del cambio es obligatorio' });
  const nueva = textoObservacion(b.observacion);
  const resultado = await enTransaccion(() => metroData.editarObservacionFija(codigo, nueva, motivo, req.usuario));
  res.json({ success: true, ...resultado });
}));

// 07/12/2026 (pedido por Julio, MIGRACIÓN #86): editar la observación de una
// inspección ya guardada. Solo con 'metrologia.editar_observacion' (o
// gestión); motivo obligatorio; cada cambio queda registrado.
router.put('/moldes/inspeccion/:id/observacion', validarToken, requerirPermisoAlternativo(['metrologia.editar_observacion', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const inspId = parseInt(req.params.id, 10);
  if (isNaN(inspId)) return res.status(400).json({ error: 'ID inválido' });
  const b = req.body || {};
  const motivo = textoObservacion(b.motivo, 500);
  if (!motivo) return res.status(400).json({ error: 'El motivo del cambio es obligatorio' });
  const nueva = textoObservacion(b.observacion);
  const r = await enTransaccion(() => metroData.editarObservacionInspeccion(inspId, nueva, motivo, req.usuario));
  res.json({ success: true, ...r });
}));

// Julio pidió que, después de guardar una inspección, se pueda generar y
// mandar por WhatsApp un reporte (plano + datos + conforme/no conforme +
// fotos de evidencia) al número administrador — ver utils/pdfInspeccionMetrologia.js
// y whatsapp_bot_service.enviarReporteInspeccionMetrologia(). Mismo permiso
// que exige guardar la inspección (POST .../medidas más arriba), porque es
// un paso que se ofrece justo después de ese guardado, no una vista nueva.
// A diferencia de las alertas automáticas (enviarAlerta/enviarResumenPDF,
// que son "fire and forget"), acá SÍ se espera el resultado real del envío
// para poder avisarle a la persona en pantalla si no se pudo mandar (por
// ejemplo, porque el bot de WhatsApp no está conectado en ese momento) —
// eso nunca afecta la inspección ya guardada, que para este punto ya quedó
// guardada de forma independiente.
router.post('/moldes/inspeccion/:id/enviar-reporte', validarToken, requerirPermisoAlternativo(['metrologia.inspeccionar', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const inspId = parseInt(req.params.id, 10);
  if (isNaN(inspId)) return res.status(400).json({ error: 'ID inválido' });

  const inspeccion = await metroData.buscarInspeccionConCreador(inspId);
  if (!inspeccion) return res.status(404).json({ error: 'Inspección no encontrada' });

  const medidas = await metroData.listarMedidasDeInspeccion(inspId);
  const versionActiva = await metroData.buscarVersionActiva(inspeccion.referencia_id);
  const planoRuta = versionActiva ? versionActiva.archivo_ruta : null;
  const codigo = inspeccion.molde || `Molde #${inspeccion.referencia_id}`;

  const resultado = await whatsappService.enviarReporteInspeccionMetrologia(codigo, inspeccion, medidas, planoRuta);
  if (resultado.enviado) {
    res.json({ success: true });
  } else {
    res.status(502).json({ error: resultado.motivo || 'No se pudo enviar el reporte por WhatsApp.' });
  }
}));

// ---- WhatsApp del usuario (02/12/2026; imagen desde el 10/12/2026) ----
// Arma la imagen del reporte rápido (ver whatsapp_bot_service.
// generarImagenReporteMetrologia) y la devuelve en memoria (el archivo
// temporal se borra de una). nota: observación opcional escrita al enviar.
async function archivoImagenInspeccion(inspId, nota) {
  const inspeccion = await metroData.buscarInspeccionConCreador(inspId);
  if (!inspeccion) throw new Error('Inspección no encontrada');
  const medidas = await metroData.listarMedidasDeInspeccion(inspId);
  const versionActiva = await metroData.buscarVersionActiva(inspeccion.referencia_id);
  const planoRuta = versionActiva ? versionActiva.archivo_ruta : null;
  const codigo = inspeccion.molde || `Molde #${inspeccion.referencia_id}`;
  const ruta = await whatsappService.generarImagenReporteMetrologia(codigo, inspeccion, medidas, planoRuta, nota);
  try {
    const buffer = await fs.promises.readFile(ruta);
    const nombre = `Inspeccion_${String(codigo).replace(/[^A-Za-z0-9_-]+/g, '_')}_${inspId}.png`;
    return { buffer, mimetype: 'image/png', nombre, codigo };
  } finally {
    fs.unlink(ruta, () => {});
  }
}

// Arma el mismo PDF que reciben los administradores y lo devuelve en memoria
// (el archivo temporal se borra de una).
async function archivoPdfInspeccion(inspId) {
  const { generarPdfInspeccionMetrologia } = require('../utils/pdfInspeccionMetrologia');
  const inspeccion = await metroData.buscarInspeccionConCreador(inspId);
  if (!inspeccion) throw new Error('Inspección no encontrada');
  const medidas = await metroData.listarMedidasDeInspeccion(inspId);
  const versionActiva = await metroData.buscarVersionActiva(inspeccion.referencia_id);
  const planoRuta = versionActiva ? versionActiva.archivo_ruta : null;
  const codigo = inspeccion.molde || `Molde #${inspeccion.referencia_id}`;
  // El generador nombra su archivo temporal con inspeccion.id (solo para eso);
  // se le da un id único para no chocar con otro envío de la misma
  // inspección al mismo tiempo (el de administradores o el botón).
  const unico = `${inspId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ruta = await generarPdfInspeccionMetrologia(codigo, { ...inspeccion, id: unico }, medidas, planoRuta);
  try {
    const buffer = await fs.promises.readFile(ruta);
    const nombre = `Inspeccion_${String(codigo).replace(/[^A-Za-z0-9_-]+/g, '_')}_${inspId}.pdf`;
    return { buffer, mimetype: 'application/pdf', nombre, codigo };
  } finally {
    fs.unlink(ruta, () => {});
  }
}

const TRATAMIENTOS_REPORTE = ['Liberar', 'Rechazar', 'Reclasificar', 'Reparar'];

// Botón "Enviar a mi WhatsApp" del detalle de una inspección. 10/12/2026:
// manda la IMAGEN del reporte y acepta una observación opcional (body.nota)
// que sale en la imagen con el nombre de quien la escribió; no cambia la
// inspección guardada y queda en la auditoría. Además el tratamiento
// (body.tratamiento: Liberar / Rechazar / Reclasificar / Reparar) es
// obligatorio y sale en la imagen en lugar de la acción automática.
router.post('/moldes/inspeccion/:id/whatsapp', validarToken, requerirPermisoAlternativo(['metrologia.ver', 'metrologia.inspeccionar', 'metrologia.gestion']), asyncHandler(async (req, res) => {
  const inspId = parseInt(req.params.id, 10);
  if (isNaN(inspId)) return res.status(400).json({ error: 'ID inválido' });
  const tratamiento = String((req.body || {}).tratamiento || '').trim();
  if (!TRATAMIENTOS_REPORTE.includes(tratamiento)) return res.status(400).json({ error: 'Elige el tratamiento: Liberar, Rechazar, Reclasificar o Reparar.' });
  const textoNota = String((req.body || {}).nota == null ? '' : req.body.nota).replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
  const fecha = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const nota = { texto: textoNota, autor: req.usuario.nombre || '', fecha, tratamiento };
  let archivo;
  try { archivo = await archivoImagenInspeccion(inspId, nota); } catch (e) {
    if (e.message === 'Inspección no encontrada') return res.status(404).json({ error: e.message });
    if (/no está conectado/.test(e.message)) return res.status(503).json({ error: 'El bot de WhatsApp no está conectado: no se pudo generar ni enviar la imagen.' });
    throw e;
  }
  const r = await whatsappUsuario.enviarAhora(req.usuario, { buffer: archivo.buffer, mimetype: archivo.mimetype, nombre: archivo.nombre }, archivo.codigo);
  if (!r.enviado) return res.status(r.sinTelefono ? 400 : 503).json({ error: r.motivo || 'No se pudo enviar por WhatsApp' });
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_inspecciones', entidadId: inspId, accion: 'Creación',
    detalle: `Reporte de la inspección #${inspId} (${archivo.codigo}) enviado a WhatsApp. Tratamiento: ${tratamiento}` + (textoNota ? `. Observación: ${textoNota}` : ''),
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true });
}));

// ======================== CAMBIAR CÓDIGO Y ELIMINAR REFERENCIA ========================
// 07/12/2026 (pedido por Julio): solo con 'metrologia.gestion'.
//   - Cambiar código: cotas, versiones, planos e inspecciones siguen con la
//     referencia; la auditoría pasa al código nuevo. Motivo obligatorio.
//   - Eliminar: hay que escribir el código para confirmar. Si tiene
//     inspecciones, pasan a la referencia "destino" y la eliminada queda
//     oculta (MIGRACIÓN #85). Los archivos de los planos no se borran.
const textoCorto = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

router.put('/moldes/referencias/:codigo/codigo', validarToken, requerirPermiso('metrologia.gestion'), asyncHandler(async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const nuevo = textoCorto((req.body || {}).nuevo, 100);
  const motivo = textoCorto((req.body || {}).motivo, 500);
  if (!nuevo) return res.status(400).json({ error: 'Escribe el código nuevo' });
  if (!motivo) return res.status(400).json({ error: 'El motivo del cambio es obligatorio' });
  const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  const r = await enTransaccion(() => metroData.cambiarCodigoReferencia(ref.id, nuevo, motivo, req.usuario.id));
  res.json({ success: true, ...r });
}));

router.delete('/moldes/referencias/:codigo', validarToken, requerirPermiso('metrologia.gestion'), asyncHandler(async (req, res) => {
  const codigo = decodeURIComponent(req.params.codigo || '');
  const b = req.body || {};
  const motivo = textoCorto(b.motivo, 500);
  if (String(b.confirmacion || '').trim() !== codigo) return res.status(400).json({ error: 'Para confirmar, escribe el código exacto de la referencia' });
  if (!motivo) return res.status(400).json({ error: 'El motivo es obligatorio' });
  const ref = await metroData.buscarIdReferenciaPorCodigo(codigo);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  let destinoId = null;
  const destinoCodigo = textoCorto(b.destino, 100);
  if (destinoCodigo) {
    const destino = await metroData.buscarIdReferenciaPorCodigo(destinoCodigo);
    if (!destino) return res.status(404).json({ error: `La referencia destino "${destinoCodigo}" no existe. Elígela de la lista.` });
    destinoId = destino.id;
  }
  const r = await enTransaccion(() => metroData.eliminarReferenciaSinInspecciones(ref.id, motivo, req.usuario.id, destinoId));
  res.json({ success: true, ...r });
}));

// 07/12/2026 (pedido por Julio): se quitó la carga de cotas desde Excel
// (rutas /moldes/carga-excel/*). Desde ahora todo se hace en la aplicación.

module.exports = router;
