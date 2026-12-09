const fs = require('fs');
const crypto = require('crypto');
const { SESSIONS_FILE, SESSION_INACTIVITY_MS } = require('../settings/paths');
const { getDb } = require('../db/connection');

// ======================== CACHE DE PERMISOS ========================
let permisosCache = new Map();

async function recargarPermisos() {
  const db = getDb();
  permisosCache.clear();
  const roles = await db.all('SELECT id FROM roles');
  for (const rol of roles) {
    const perms = await db.all(`
      SELECT p.codigo FROM permisos p
      JOIN rol_permisos rp ON p.id = rp.permiso_id
      WHERE rp.rol_id = ?
    `, [rol.id]);
    permisosCache.set(rol.id, new Set(perms.map(p => p.codigo)));
  }
  console.log('🔐 Permisos recargados en memoria.');
}

function tienePermiso(rolId, codigo) {
  const set = permisosCache.get(rolId);
  if (!set) return false;
  return set.has(codigo);
}

function requerirPermiso(codigo) {
  return (req, res, next) => {
    if (!req.usuario) return res.status(401).json({ error: 'No autenticado' });
    if (!tienePermiso(req.usuario.rol_id, codigo)) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' });
    }
    next();
  };
}

function requerirPermisoAlternativo(permisos) {
  return (req, res, next) => {
    if (!req.usuario) return res.status(401).json({ error: 'No autenticado' });
    const tieneAlguno = permisos.some(p => tienePermiso(req.usuario.rol_id, p));
    if (!tieneAlguno) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' });
    }
    next();
  };
}

// ======================== SESIONES ========================
// Rendimiento (01/12/2026): antes cada petición leía y reescribía entero
// sesiones.json (en la NAS) de forma síncrona. Ahora las sesiones viven en
// memoria mientras corre la app (se leen del archivo una sola vez, al primer
// uso) y el archivo se escribe:
//   - de inmediato (síncrono, con archivo temporal + renombrar) en login,
//     logout, expiración, cambio de contraseña o de rol, eliminación de
//     usuario e invalidación de sesiones: todo lo que pasa por guardarSesiones();
//   - como máximo una vez cada 60 s cuando solo cambió ultimaActividad
//     (guardado diferido, asíncrono, de a uno a la vez y sin pisar un
//     guardado inmediato más reciente);
//   - al cerrar la app de forma normal, si quedó algo pendiente.
// El formato del archivo, los tokens y la expiración por inactividad no cambian.
// Ojo: mientras la app corre, los cambios hechos a mano en sesiones.json no se ven.
const INTERVALO_GUARDADO_DIFERIDO_MS = 60 * 1000;
let sesionesEnMemoria = null;
let versionSesiones = 0;          // sube con cada cambio en memoria
let versionEnArchivo = 0;         // última versión que quedó escrita
let ultimoGuardadoMs = 0;
let temporizadorGuardado = null;
let guardadoDiferidoEnCurso = false;

function leerSesionesDelArchivo() {
  try {
    if (fs.existsSync(SESSIONS_FILE)) return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8')) || {};
  } catch(e) {}
  return {};
}

// Devuelve el objeto de sesiones en memoria (el mismo de siempre: quien lo
// modifique debe llamar después a guardarSesiones()).
function cargarSesiones() {
  if (!sesionesEnMemoria) sesionesEnMemoria = leerSesionesDelArchivo();
  return sesionesEnMemoria;
}

function escribirArchivoSesionesSync(texto) {
  const temporal = SESSIONS_FILE + '.tmp';
  try {
    fs.writeFileSync(temporal, texto);
    fs.renameSync(temporal, SESSIONS_FILE);
  } catch (e) {
    // Si no se pudo renombrar (archivo abierto en la NAS, etc.), se escribe
    // directo como se hacía antes.
    try { fs.unlinkSync(temporal); } catch (e2) { /* no quedó */ }
    fs.writeFileSync(SESSIONS_FILE, texto);
  }
}

// Guardado inmediato (login, logout, expiración, invalidaciones...).
function guardarSesiones(sesiones) {
  if (sesiones) sesionesEnMemoria = sesiones;
  versionSesiones++;
  const version = versionSesiones;
  escribirArchivoSesionesSync(JSON.stringify(sesionesEnMemoria || {}, null, 2));
  versionEnArchivo = version;
  ultimoGuardadoMs = Date.now();
}

// Guardado diferido: solo cambió la marca de actividad de alguna sesión.
function marcarActividadPendiente() {
  versionSesiones++;
  programarGuardadoDiferido();
}

function programarGuardadoDiferido() {
  if (temporizadorGuardado || versionEnArchivo >= versionSesiones) return;
  const espera = Math.max(0, INTERVALO_GUARDADO_DIFERIDO_MS - (Date.now() - ultimoGuardadoMs));
  temporizadorGuardado = setTimeout(guardadoDiferido, espera);
  if (temporizadorGuardado.unref) temporizadorGuardado.unref(); // no retiene el cierre de la app
}

async function guardadoDiferido() {
  temporizadorGuardado = null;
  if (versionEnArchivo >= versionSesiones) return;
  if (guardadoDiferidoEnCurso) { programarGuardadoDiferido(); return; }
  guardadoDiferidoEnCurso = true;
  const version = versionSesiones;
  const texto = JSON.stringify(sesionesEnMemoria || {}, null, 2);
  const temporal = SESSIONS_FILE + '.tmp-diferido';
  try {
    await fs.promises.writeFile(temporal, texto);
    // Si mientras tanto hubo un guardado inmediato más nuevo, este se
    // descarta para no pisarlo. El chequeo y el renombre van en el mismo
    // turno (renameSync), así ningún guardado inmediato se mete en medio.
    if (versionEnArchivo >= version) {
      fs.promises.unlink(temporal).catch(() => {});
    } else {
      try {
        fs.renameSync(temporal, SESSIONS_FILE);
      } catch (e) {
        fs.promises.unlink(temporal).catch(() => {});
        throw e;
      }
      versionEnArchivo = version;
      ultimoGuardadoMs = Date.now();
    }
  } catch (e) {
    console.error('⚠️ No se pudo guardar sesiones.json (se reintenta en el próximo ciclo):', e.message);
    ultimoGuardadoMs = Date.now(); // evita reintentar en bucle si la NAS no responde
  } finally {
    guardadoDiferidoEnCurso = false;
    programarGuardadoDiferido(); // por si hubo actividad mientras se guardaba
  }
}

// Al cerrar la app de forma normal se guarda lo pendiente (una escritura,
// síncrona y acotada). Si nadie más escucha la señal, se cierra como antes.
function guardarPendientesAlCerrar() {
  if (!sesionesEnMemoria || versionEnArchivo >= versionSesiones) return;
  try {
    escribirArchivoSesionesSync(JSON.stringify(sesionesEnMemoria, null, 2));
    versionEnArchivo = versionSesiones;
  } catch (e) {
    console.error('⚠️ No se pudo guardar sesiones.json al cerrar:', e.message);
  }
}
process.on('exit', guardarPendientesAlCerrar);
['SIGINT', 'SIGTERM', 'SIGBREAK'].forEach((senal) => {
  try {
    process.once(senal, () => {
      guardarPendientesAlCerrar();
      if (process.listenerCount(senal) === 0) process.exit(senal === 'SIGTERM' ? 143 : 130);
    });
  } catch (e) { /* señal no disponible en este sistema */ }
});
function generarToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Seguridad (auditoría 01/12/2026, H-10): cierra todas las sesiones abiertas
// de un usuario (por su id). Se usa al cambiar la contraseña, al cambiarle
// el rol y al eliminarlo, para que un token viejo no siga funcionando con
// los datos de antes. Devuelve cuántas sesiones se cerraron.
function invalidarSesionesDeUsuario(usuarioId) {
  const id = Number(usuarioId);
  if (!Number.isInteger(id)) return 0;
  const sesiones = cargarSesiones();
  let cerradas = 0;
  for (const [tok, ses] of Object.entries(sesiones)) {
    if (ses && Number(ses.id) === id) { delete sesiones[tok]; cerradas++; }
  }
  if (cerradas) guardarSesiones(sesiones);
  return cerradas;
}

// Seguridad (auditoría 01/12/2026, H-01): mientras la sesión tenga la marca
// de "debe cambiar la contraseña", solo se permiten estas rutas: ver quién
// es (/api/me), cambiar la contraseña y cerrar sesión. Todo lo demás
// responde 403 con debeCambiarContrasena: true.
const RUTAS_PERMITIDAS_SIN_CAMBIO = new Set([
  'GET /api/me',
  'POST /api/cambiar-contrasena',
  'POST /api/logout',
]);
function rutaPermitidaSinCambio(req) {
  const ruta = String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
  return RUTAS_PERMITIDAS_SIN_CAMBIO.has(`${req.method} ${ruta}`);
}
const MENSAJE_DEBE_CAMBIAR = 'Debes cambiar tu contraseña antes de continuar.';

// Busca la sesión de un token, la invalida si lleva más de SESSION_INACTIVITY_MS
// sin uso, y si sigue viva le renueva la marca de actividad. Devuelve null si el
// token no existe o si la sesión ya expiró por inactividad.
// renovar = false: se revisa que la sesión siga viva pero NO se cuenta como
// actividad (lo usan las actualizaciones automáticas de pantallas como el
// Tablero de Garantías, que piden datos solas cada pocos segundos: si
// contaran, la sesión no se cerraría nunca aunque la persona se haya ido).
function obtenerSesionActiva(token, renovar = true) {
  const sesiones = cargarSesiones();
  const sesion = sesiones[token];
  if (!sesion) return null;

  const ahora = Date.now();
  if (sesion.ultimaActividad && (ahora - sesion.ultimaActividad) > SESSION_INACTIVITY_MS) {
    delete sesiones[token];
    guardarSesiones(sesiones);
    return null;
  }

  if (!renovar) return sesion;
  sesion.ultimaActividad = ahora;
  sesiones[token] = sesion;
  marcarActividadPendiente(); // se escribe en el próximo guardado diferido (≤ 60 s)
  return sesion;
}

function validarToken(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Token requerido' });
  // Las pantallas mandan este encabezado en sus actualizaciones automáticas
  // (ver obtenerSesionActiva). Solo puede acortar la sesión de quien lo
  // manda, nunca alargarla ni saltarse la validación.
  const esAutomatica = req.headers['x-actualizacion-automatica'] === '1';
  const sesion = obtenerSesionActiva(token, !esAutomatica);
  if (!sesion) return res.status(401).json({ error: 'Token inválido o sesión expirada' });
  if (sesion.debeCambiarContrasena && !rutaPermitidaSinCambio(req)) {
    return res.status(403).json({ error: MENSAJE_DEBE_CAMBIAR, debeCambiarContrasena: true });
  }

  // Si el navegador trae la cookie de sesión, se renueva junto con la
  // actividad, para que dure lo mismo que la sesión (ver ponerCookieSesion).
  if (!esAutomatica && obtenerTokenDeCookie(req) === token) ponerCookieSesion(req, res, token);

  req.usuario = sesion;
  next();
}

// ======================== COOKIE DE SESIÓN ========================
// Seguridad (auditoría 01/12/2026, H-02 y H-19): la cookie "token" (la usan
// ver-plano y ver-evidencia) lleva 'secure' cuando la petición llega por
// HTTPS, y dura lo mismo que la sesión por inactividad (SESSION_INACTIVITY_MS)
// en vez de 30 días; se renueva con cada petición con actividad. En el modo
// de emergencia por http:// (sin certificado o HTTPS_DESACTIVADO=1) va sin
// 'secure', porque el navegador no la guardaría.
function opcionesCookieSesion(req) {
  return { httpOnly: true, sameSite: 'lax', secure: !!(req && req.secure), path: '/' };
}
function ponerCookieSesion(req, res, token) {
  res.cookie('token', token, { ...opcionesCookieSesion(req), maxAge: SESSION_INACTIVITY_MS });
}
function borrarCookieSesion(req, res) {
  res.clearCookie('token', opcionesCookieSesion(req));
}

// Lee el token desde la cookie "token" (la manda el navegador solo, sin
// necesidad de JavaScript). Se usa en las rutas que se cargan como
// <img>/<iframe>/visor de PDF (ver-plano, ver-evidencia), donde antes el
// token viajaba visible en la URL. No requiere ninguna librería nueva:
// basta con leer el encabezado "Cookie" que ya manda el navegador.
function obtenerTokenDeCookie(req) {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const parte of cookieHeader.split(';')) {
    const igual = parte.indexOf('=');
    if (igual === -1) continue;
    const nombre = parte.slice(0, igual).trim();
    if (nombre === 'token') return decodeURIComponent(parte.slice(igual + 1).trim());
  }
  return null;
}

module.exports = {
  recargarPermisos,
  tienePermiso,
  requerirPermiso,
  requerirPermisoAlternativo,
  cargarSesiones,
  guardarSesiones,
  generarToken,
  obtenerSesionActiva,
  validarToken,
  obtenerTokenDeCookie,
  ponerCookieSesion,
  borrarCookieSesion,
  invalidarSesionesDeUsuario,
  MENSAJE_DEBE_CAMBIAR,
};
