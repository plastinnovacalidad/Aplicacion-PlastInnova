// ======================== MANEJO DE ERRORES CENTRALIZADO ========================
// Antes, casi cada ruta repetía el mismo patrón:
//   try { ... } catch (e) { res.status(500).json({ error: e.message }); }
// asyncHandler evita tener que escribir ese try/catch en cada una: envuelve
// la función de la ruta y, si lanza un error (o la promesa se rechaza), lo
// manda automáticamente a next(error) — que termina en el manejador de
// errores de abajo, el cual responde exactamente igual que antes
// (res.status(500).json({ error: ... })), pero desde un solo lugar.
//
// Las rutas que necesitan hacer algo especial al fallar (por ejemplo, borrar
// un archivo subido si algo sale mal) conservan su propio try/catch, porque
// ahí sí hay lógica real que no se puede resumir en "responder 500".
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Middleware de error de Express: se reconoce como tal porque recibe 4
// argumentos (err, req, res, next), y debe registrarse DESPUÉS de todas las
// rutas en app_circuitos.js.
//
// Seguridad (auditoría 01/12/2026, H-06): los errores 4xx (validación,
// permisos, no encontrado, duplicado) siguen respondiendo su mensaje, porque
// son mensajes de negocio pensados para la persona. Los 500 responden un
// texto genérico: el detalle técnico (tablas, rutas del servidor, mensajes
// de SQLite) queda solo en el log del servidor.
const MENSAJE_ERROR_INTERNO = 'Error interno del servidor';

function estadoDeError(err) {
  const estado = Number(err && (err.status || err.statusCode));
  return Number.isInteger(estado) && estado >= 400 && estado < 600 ? estado : 500;
}

// Para los catch de las rutas que responden ellas mismas el error.
function responderError(req, res, err) {
  const estado = estadoDeError(err);
  if (estado >= 500) {
    console.error('❌ Error en', req.method, req.originalUrl, ':', err);
    // err.publico: mensaje armado a propósito para la persona (p. ej. "la
    // carpeta destino no está disponible"), no un mensaje técnico.
    return res.status(estado).json({ error: err && err.publico && err.message ? err.message : MENSAJE_ERROR_INTERNO });
  }
  return res.status(estado).json({ error: (err && err.message) || MENSAJE_ERROR_INTERNO });
}

function manejadorDeErrores(err, req, res, next) {
  console.error('❌ Error no controlado en', req.method, req.originalUrl, ':', err);
  if (res.headersSent) return next(err);
  const estado = estadoDeError(err);
  const publico = estado < 500 || (err && err.publico);
  res.status(estado).json({ error: publico && err && err.message ? err.message : MENSAJE_ERROR_INTERNO });
}

module.exports = { asyncHandler, manejadorDeErrores, responderError, MENSAJE_ERROR_INTERNO };
