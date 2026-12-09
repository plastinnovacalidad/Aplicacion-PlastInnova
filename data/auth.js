const { getDb } = require('../db/connection');

function buscarUsuarioPorLogin(usuario) {
  const db = getDb();
  return db.get(
    'SELECT u.*, r.nombre as rol_nombre, r.id as rol_id FROM usuarios u LEFT JOIN roles r ON u.rol_id = r.id WHERE u.usuario = ?',
    [usuario]
  );
}

function buscarNombreRol(rolId) {
  const db = getDb();
  return db.get('SELECT nombre FROM roles WHERE id = ?', [rolId]);
}

// Cambio de contraseña por la misma persona (auditoría 01/12/2026, H-01).
function buscarCredencialPorId(id) {
  return getDb().get('SELECT id, usuario, nombre, contrasena FROM usuarios WHERE id = ?', [id]);
}

// Guarda la contraseña nueva y quita la marca de "debe cambiarla".
function guardarContrasenaPropia(id, contrasenaHash) {
  return getDb().run('UPDATE usuarios SET contrasena = ?, debe_cambiar_contrasena = 0 WHERE id = ?', [contrasenaHash, id]);
}

module.exports = { buscarUsuarioPorLogin, buscarNombreRol, buscarCredencialPorId, guardarContrasenaPropia };
