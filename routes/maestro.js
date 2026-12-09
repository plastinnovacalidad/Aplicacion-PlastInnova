const express = require('express');
const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { registrarCambio } = require('../data/auditoria');
const maestro = require('../data/maestroItems');

const router = express.Router();

// ======================== TABLA ÚNICA DE REFERENCIAS (MIGRACIÓN #65) ========================
// Ver data/maestroItems.js. Consultar no pide un permiso especial (cualquier
// usuario con sesión); cargar el CSV del ERP pide 'maestro.cargar'.
const puedeAdministrar = requerirPermisoAlternativo(['maestro.cargar', 'catalogos.gestionar']);
const leerCsv = express.text({ type: ['text/*', 'application/octet-stream'], limit: '20mb' });
let cargando = false; // evita dos cargas al mismo tiempo

function nombreArchivo(req) {
  try { return decodeURIComponent(String(req.get('X-Archivo') || '')).slice(0, 200) || null; } catch (e) { return null; }
}

router.get('/maestro/resumen', validarToken, asyncHandler(async (req, res) => {
  res.json(await maestro.resumen());
}));

router.get('/maestro/items', validarToken, asyncHandler(async (req, res) => {
  res.json(await maestro.buscar({
    q: req.query.q, origen: req.query.origen, estado: req.query.estado,
    limite: req.query.limite, desde: req.query.desde,
  }));
}));

router.get('/maestro/cargas', validarToken, puedeAdministrar, asyncHandler(async (req, res) => {
  res.json({ cargas: await maestro.listarCargas() });
}));

// Lista de referencias pendientes de crear en el ERP, para quien las da de alta.
router.get('/maestro/pendientes.csv', validarToken, puedeAdministrar, asyncHandler(async (req, res) => {
  const filas = await maestro.listarPendientes();
  const campo = (v) => { const t = String(v == null ? '' : v); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = ['referencia;se usa en', ...filas.map(f => [f.referencia, f.modulos].map(campo).join(';'))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="referencias_pendientes_crear_ERP.csv"');
  res.send('﻿' + csv);
}));

// Paso 1 de la carga: lee el CSV y muestra qué cambiaría. No guarda nada.
router.post('/maestro/previsualizar', validarToken, requerirPermiso('maestro.cargar'), leerCsv, asyncHandler(async (req, res) => {
  const { items, error } = maestro.interpretarCsv(typeof req.body === 'string' ? req.body : '');
  if (error) return res.status(400).json({ error });
  res.json(await maestro.previsualizar(items));
}));

// Paso 2: aplica el mismo CSV (se vuelve a leer y comparar en el servidor).
router.post('/maestro/aplicar', validarToken, requerirPermiso('maestro.cargar'), leerCsv, asyncHandler(async (req, res) => {
  const { items, error } = maestro.interpretarCsv(typeof req.body === 'string' ? req.body : '');
  if (error) return res.status(400).json({ error });
  if (cargando) return res.status(409).json({ error: 'Ya hay una carga en curso. Espera a que termine.' });
  cargando = true;
  try {
    const archivo = nombreArchivo(req);
    const r = await maestro.aplicar(items, req.usuario, archivo);
    await registrarCambio({
      modulo: 'Referencias', entidad: 'maestro_items', entidadId: null, accion: 'Edición',
      detalle: `Carga del CSV del ERP${archivo ? ' (' + archivo + ')' : ''}: ${r.total} referencias. Nuevas ${r.nuevas}, cambiadas ${r.cambiadas}, renombradas ${r.renombradas}, reactivadas ${r.reactivadas}, pendientes que llegaron ${r.pendientesQueLlegan}, inactivadas ${r.inactivar}.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
    });
    res.json({ success: true, ...r });
  } finally {
    cargando = false;
  }
}));

module.exports = router;
