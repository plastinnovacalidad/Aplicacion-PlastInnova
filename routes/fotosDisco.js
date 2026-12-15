// ============ BUSCADOR DE FOTOS EN LAS CARPETAS (14/12/2026) ============
// Lo usa Crear referencia (Crear, Nueva versión y Modificación de versión)
// para "señalar" la foto del circuito y la de Forma de cablear que ya se
// pusieron a mano en su carpeta (ver utils/indiceFotos.js). Se monta desde
// routes/referencias.js.
//   GET /api/fotos-disco/buscar?tipo=circuito|cableado|organizacion&q=...&refrescar=1
//   GET /api/fotos-disco/miniatura/:tipo/:id?grande=1
// Fotos del circuito: quien puede crear o editar referencias o subir
// versiones. Fotos de Forma de cablear y Organización en la canasta: quien
// gestiona Valores y Cableado.
const express = require('express');
const { validarToken, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const indiceFotos = require('../utils/indiceFotos');

const router = express.Router();

const PERMISOS_POR_TIPO = {
  circuito: ['referencias.crear', 'referencias.editar', 'versiones.crear'],
  cableado: ['valores_cableado.gestion'],
  organizacion: ['valores_cableado.gestion'],
};

function revisarTipo(req, res, tipo) {
  if (!indiceFotos.TIPOS.includes(tipo)) {
    res.status(400).json({ error: 'Tipo de foto inválido' });
    return false;
  }
  if (!PERMISOS_POR_TIPO[tipo].some(p => tienePermiso(req.usuario.rol_id, p))) {
    res.status(403).json({ error: 'No tienes permiso para buscar estas fotos' });
    return false;
  }
  return true;
}

router.get('/fotos-disco/buscar', validarToken, asyncHandler(async (req, res) => {
  const tipo = String(req.query.tipo || '');
  if (!revisarTipo(req, res, tipo)) return;
  const q = String(req.query.q || '').slice(0, 100);
  res.json(await indiceFotos.buscar(tipo, q, { forzar: req.query.refrescar === '1' }));
}));

router.get('/fotos-disco/miniatura/:tipo/:id', validarToken, asyncHandler(async (req, res) => {
  const tipo = String(req.params.tipo || '');
  if (!revisarTipo(req, res, tipo)) return;
  let buf;
  try {
    buf = await indiceFotos.miniatura(tipo, String(req.params.id || ''), req.query.grande === '1');
  } catch (e) {
    return res.status(422).json({ error: 'No se pudo leer esa foto' });
  }
  if (!buf) return res.status(404).json({ error: 'La foto ya no está en la carpeta' });
  res.set('Cache-Control', 'private, max-age=300');
  res.type('jpeg').send(buf);
}));

indiceFotos.precalentar();

module.exports = router;
