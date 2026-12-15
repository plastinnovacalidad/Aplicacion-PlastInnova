const express = require('express');
const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { registrarCambio } = require('../data/auditoria');
const maestro = require('../data/maestroItems');
const { getDb } = require('../db/connection');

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

// MIGRACIÓN #92: filtros de Muestreo (plan, tipo de inspección y estado en Muestreo).
const filtrosBusqueda = (q) => ({
  q: q.q, origen: q.origen, estado: q.estado,
  plan: q.plan ? String(q.plan).slice(0, 100) : null,
  tipo: maestro.TIPOS_INSPECCION.includes(q.tipo) ? q.tipo : null,
  muestreo: ['Activo', 'Inactivo', 'ninguno'].includes(q.muestreo) ? q.muestreo : null,
});

router.get('/maestro/items', validarToken, asyncHandler(async (req, res) => {
  res.json(await maestro.buscar({ ...filtrosBusqueda(req.query), limite: req.query.limite, desde: req.query.desde }));
}));

// MIGRACIÓN #92 (09/12/2026, una sola tabla de referencias): cambio en bloque
// del plan de muestreo, el tipo de inspección o el estado en Muestreo, a las
// referencias marcadas (ids) o a todas las del filtro. Mismo permiso que
// tenía el catálogo "Referencias ISO" (catalogos.gestionar). Queda en la
// auditoría.
router.put('/maestro/muestreo', validarToken, requerirPermiso('catalogos.gestionar'), asyncHandler(async (req, res) => {
  const { ids, filtro, cambios } = req.body || {};
  const c = {};
  if (cambios && cambios.plan_muestreo) {
    const plan = await getDb().get('SELECT producto FROM iso_planes_muestreo WHERE producto = ?', [String(cambios.plan_muestreo)]);
    if (!plan) return res.status(400).json({ error: 'Ese plan de muestreo no existe' });
    c.plan_muestreo = plan.producto;
  }
  if (cambios && cambios.tipo_inspeccion) {
    if (!maestro.TIPOS_INSPECCION.includes(cambios.tipo_inspeccion)) return res.status(400).json({ error: 'Tipo de inspección inválido' });
    c.tipo_inspeccion = cambios.tipo_inspeccion;
  }
  if (cambios && cambios.muestreo_estado) {
    if (!['Activo', 'Inactivo'].includes(cambios.muestreo_estado)) return res.status(400).json({ error: 'Estado en Muestreo inválido' });
    c.muestreo_estado = cambios.muestreo_estado;
  }
  if (!Object.keys(c).length) return res.status(400).json({ error: 'No hay cambios para aplicar' });
  const lista = Array.isArray(ids) ? ids.slice(0, 30000) : null;
  if (!lista && !filtro) return res.status(400).json({ error: 'Elige las referencias a cambiar' });
  if (lista && !lista.length) return res.status(400).json({ error: 'Elige las referencias a cambiar' });
  const cantidad = await maestro.actualizarMuestreo({ ids: lista, filtro: lista ? null : filtrosBusqueda(filtro || {}), cambios: c });
  const que = Object.entries(c).map(([k, v]) => `${k === 'plan_muestreo' ? 'plan' : k === 'tipo_inspeccion' ? 'tipo de inspección' : 'estado en Muestreo'} = ${v}`).join(', ');
  await registrarCambio({
    modulo: 'Referencias', entidad: 'maestro_items', entidadId: null, accion: 'Edición',
    detalle: `${cantidad} referencia(s) cambiadas en Muestreo: ${que}.${lista ? '' : ' (todas las del filtro)'}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, cantidad });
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
