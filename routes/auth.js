const express = require('express');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');

const { LOGO_PATH, SALT_ROUNDS } = require('../settings/paths');
const { validarToken, cargarSesiones, guardarSesiones, generarToken, ponerCookieSesion, borrarCookieSesion, invalidarSesionesDeUsuario } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { buscarUsuarioPorLogin, buscarNombreRol, buscarCredencialPorId, guardarContrasenaPropia } = require('../data/auth');
const { registrarCambio } = require('../data/auditoria');

const router = express.Router();

// Límite de intentos de inicio de sesión por IP, para frenar ataques de
// fuerza bruta (probar muchas contraseñas seguidas). Los intentos exitosos
// también cuentan contra el límite (más simple y sigue siendo generoso para
// el uso normal), y la ventana se reinicia sola cada 15 minutos.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de inicio de sesión desde este equipo. Espera unos minutos e inténtalo de nuevo.' },
});

// Contraseñas con las que se crean los usuarios iniciales de una base vacía
// (db/init.js). Si alguien entra con una de ellas, se le pide cambiarla
// aunque su usuario no tenga la marca (bases creadas antes de la MIGRACIÓN
// #70). No se cambia ni se guarda nada al entrar: solo se marca la sesión.
const CLAVES_INICIALES = ['admin123', 'inspector123', 'operario123'];
const LARGO_MINIMO_CONTRASENA = 8;

// Mismo límite que el login, aparte, para el cambio de contraseña (pide la
// contraseña actual, así que también se puede intentar adivinar).
const cambioClaveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de cambio de contraseña. Espera unos minutos e inténtalo de nuevo.' },
});

// ======================== AUTENTICACIÓN ========================
router.post('/login', loginLimiter, asyncHandler(async (req, res) => {
  const { usuario, contrasena } = req.body;
  if (!usuario || !contrasena) return res.status(400).json({ error: 'Usuario y contraseña requeridos' });

  const u = await buscarUsuarioPorLogin(usuario);
  if (!u) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

  const contrasenaValida = await bcrypt.compare(contrasena, u.contrasena);
  if (!contrasenaValida) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

  // Auditoría 01/12/2026 (H-01): marca de cambio obligatorio.
  const debeCambiarContrasena = Number(u.debe_cambiar_contrasena) === 1 || CLAVES_INICIALES.includes(contrasena);

  const token = generarToken();
  const sesiones = cargarSesiones();
  sesiones[token] = {
    id: u.id, nombre: u.nombre, usuario: u.usuario,
    rol_id: u.rol_id, rol: u.rol_nombre || 'sin_rol',
    ultimaActividad: Date.now(),
    ...(debeCambiarContrasena ? { debeCambiarContrasena: true } : {}),
  };
  guardarSesiones(sesiones);

  // Además de devolver el token en el JSON (como antes, para las
  // peticiones normales que lo mandan por header Authorization), lo
  // guardamos también en una cookie httpOnly. Esa cookie es la que usan
  // ahora /moldes/ver-plano y /moldes/ver-evidencia, para que el token
  // ya no tenga que ir visible en la URL.
  // 01/12/2026 (auditoría H-02/H-19): 'secure' bajo HTTPS y misma duración
  // que la sesión por inactividad (antes 30 días). Ver middleware/auth.js.
  ponerCookieSesion(req, res, token);

  res.json({ success: true, token, usuario: u.nombre, rol: u.rol_nombre, debeCambiarContrasena });
}));

router.post('/logout', validarToken, (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  const sesiones = cargarSesiones();
  delete sesiones[token];
  guardarSesiones(sesiones);
  borrarCookieSesion(req, res);
  res.json({ success: true });
});

router.get('/me', validarToken, asyncHandler(async (req, res) => {
  const rol = await buscarNombreRol(req.usuario.rol_id);
  res.json({
    id: req.usuario.id,
    usuario: req.usuario.nombre,
    rol: rol?.nombre || 'sin_rol',
    rol_id: req.usuario.rol_id,
    debeCambiarContrasena: !!req.usuario.debeCambiarContrasena
  });
}));

// Cambio de contraseña por la misma persona (auditoría 01/12/2026, H-01 y
// H-10). Pide la contraseña actual. Al cambiarla se quita la marca de
// "debe cambiarla" y se cierran TODAS las sesiones de ese usuario (también
// la de esta pantalla): hay que volver a entrar con la contraseña nueva.
router.post('/cambiar-contrasena', cambioClaveLimiter, validarToken, asyncHandler(async (req, res) => {
  const { actual, nueva } = req.body || {};
  if (!actual || !nueva) return res.status(400).json({ error: 'Escribe tu contraseña actual y la nueva' });
  if (typeof nueva !== 'string' || nueva.length < LARGO_MINIMO_CONTRASENA) {
    return res.status(400).json({ error: `La contraseña nueva debe tener al menos ${LARGO_MINIMO_CONTRASENA} caracteres` });
  }
  if (nueva.length > 200) return res.status(400).json({ error: 'La contraseña nueva es demasiado larga' });

  const u = await buscarCredencialPorId(req.usuario.id);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  if (!(await bcrypt.compare(String(actual), u.contrasena))) {
    return res.status(400).json({ error: 'La contraseña actual no es correcta' });
  }
  if (nueva === actual) return res.status(400).json({ error: 'La contraseña nueva debe ser distinta de la actual' });
  if (CLAVES_INICIALES.includes(nueva) || nueva.toLowerCase() === String(u.usuario || '').toLowerCase()) {
    return res.status(400).json({ error: 'Esa contraseña no se puede usar. Elige otra' });
  }

  await guardarContrasenaPropia(u.id, await bcrypt.hash(nueva, SALT_ROUNDS));
  const cerradas = invalidarSesionesDeUsuario(u.id);
  borrarCookieSesion(req, res);
  await registrarCambio({
    modulo: 'Roles y Usuarios', entidad: 'usuarios', entidadId: u.id, accion: 'Edición',
    detalle: `El usuario "${u.usuario}" cambió su propia contraseña (${cerradas} sesión(es) cerrada(s)).`,
    usuarioId: u.id, usuarioNombre: u.nombre
  });
  res.json({ success: true, mensaje: 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.' });
}));

// Antes buscaba cualquier imagen dentro de config/ (una copia aparte del
// logo, solo para esto); ahora usa el mismo LOGO_PATH (settings/paths.js)
// que ya usan la marca de agua de fotos y el PDF de ISO 2859, para no
// mantener copias sueltas del logo. Nota: ninguna página del frontend llama
// a este endpoint actualmente (el logo del header y del login se cargan
// directo desde /marca, servido por app_circuitos.js desde "Plast Innova
// design system/assets"), se deja funcionando por si algo lo necesita más
// adelante.
router.get('/logo', validarToken, (req, res) => {
  try {
    if (!fs.existsSync(LOGO_PATH)) return res.json({ logo: null });
    res.json({ logo: `data:image/png;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}` });
  } catch (e) { res.json({ logo: null }); }
});

module.exports = router;
