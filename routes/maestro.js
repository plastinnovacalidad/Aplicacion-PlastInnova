const express = require('express');
const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { registrarCambio } = require('../data/auditoria');
const maestro = require('../data/maestroItems');
const { getDb } = require('../db/connection');

const router = express.Router();

// ======================== TABLA ÚNICA DE REFERENCIAS (MIGRACIÓN #65) ========================
// Ver data/maestroItems.js. Consultar no pide un permiso especial (cualquier
// usuario con sesión). MIGRACIÓN #109 (18/12/2026): la carga del CSV del ERP
// se quitó; agregar y editar referencias a mano pide 'maestro.editar'.
const puedeAdministrar = requerirPermisoAlternativo(['maestro.editar', 'catalogos.gestionar']);
const CAMPOS_EDITABLES = { f120_id: 'ID del ERP', descripcion: 'descripción', tipo: 'tipo', unidad: 'unidad', tipo_circuito: 'tipo de circuito', linea_base: 'línea base', origen: 'origen', activa: 'activa' };
const mostrar = (campo, v) => campo === 'activa' ? (Number(v) ? 'sí' : 'no') : (v == null || v === '' ? '(vacío)' : String(v));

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

// Lista de referencias pendientes de crear en el ERP, para quien las da de alta.
router.get('/maestro/pendientes.csv', validarToken, puedeAdministrar, asyncHandler(async (req, res) => {
  const filas = await maestro.listarPendientes();
  const campo = (v) => { const t = String(v == null ? '' : v); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = ['referencia;se usa en', ...filas.map(f => [f.referencia, f.modulos].map(campo).join(';'))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="referencias_pendientes_crear_ERP.csv"');
  res.send('﻿' + csv);
}));

// MIGRACIÓN #109: agregar una referencia a mano. Queda en la auditoría.
router.post('/maestro/items', validarToken, requerirPermiso('maestro.editar'), asyncHandler(async (req, res) => {
  const b = req.body || {};
  const fila = await maestro.crear({ referencia: b.referencia, f120_id: b.f120_id, descripcion: b.descripcion, tipo: b.tipo, unidad: b.unidad, tipo_circuito: b.tipo_circuito, linea_base: b.linea_base, origen: b.origen });
  await registrarCambio({
    modulo: 'Referencias', entidad: 'maestro_items', entidadId: fila.id, accion: 'Creación',
    detalle: `Referencia agregada a mano: ${fila.referencia}${fila.f120_id ? ' (ID del ERP ' + fila.f120_id + ')' : ''}, origen ${fila.origen}.`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, item: fila });
}));

// MIGRACIÓN #109: editar una referencia (no cambia el nombre). Queda en la
// auditoría con lo que cambió.
router.put('/maestro/items/:id', validarToken, requerirPermiso('maestro.editar'), asyncHandler(async (req, res) => {
  const b = req.body || {};
  const datos = {};
  for (const campo of Object.keys(CAMPOS_EDITABLES)) if (b[campo] !== undefined) datos[campo] = b[campo];
  const { antes, despues } = await maestro.editar(req.params.id, datos);
  const cambios = Object.keys(CAMPOS_EDITABLES)
    .filter(c => String(antes[c] == null ? '' : antes[c]) !== String(despues[c] == null ? '' : despues[c]))
    .map(c => `${CAMPOS_EDITABLES[c]}: ${mostrar(c, antes[c])} -> ${mostrar(c, despues[c])}`);
  if (cambios.length) {
    await registrarCambio({
      modulo: 'Referencias', entidad: 'maestro_items', entidadId: despues.id, accion: 'Edición',
      detalle: `Referencia ${despues.referencia} editada. ${cambios.join('; ')}.`,
      usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
    });
  }
  res.json({ success: true, item: despues, cambios: cambios.length });
}));

// 18/12/2026 (pedido por Julio): borrar una referencia. Primero la pantalla
// pide dónde se usa (para avisar) y después la borra; los registros que la
// tenían enlazada quedan sin enlace (conservan el nombre). Mismo permiso de
// editar. Queda en la auditoría con la referencia completa.
const resumenUsos = ({ usos, lotes }) => [...usos.map(u => `${u.n} ${u.nombre}`), ...(lotes ? [`${lotes} lote(s) de Muestreo (solo por nombre)`] : [])];
router.get('/maestro/items/:id/usos', validarToken, requerirPermiso('maestro.editar'), asyncHandler(async (req, res) => {
  const r = await maestro.usosDe(req.params.id);
  res.json({ referencia: r.item.referencia, usos: r.usos, lotes: r.lotes });
}));

router.delete('/maestro/items/:id', validarToken, requerirPermiso('maestro.editar'), asyncHandler(async (req, res) => {
  const r = await maestro.borrar(req.params.id);
  const it = r.item;
  const usos = resumenUsos(r);
  await registrarCambio({
    modulo: 'Referencias', entidad: 'maestro_items', entidadId: it.id, accion: 'Eliminación',
    detalle: `Referencia borrada: ${it.referencia} (ID del ERP ${it.f120_id || '—'}, descripción ${it.descripcion || '—'}, tipo ${it.tipo || '—'}, unidad ${it.unidad || '—'}, tipo de circuito ${it.tipo_circuito || '—'}, línea base ${it.linea_base || '—'}, origen ${it.origen}, ${Number(it.activa) ? 'activa' : 'inactiva'}). ${usos.length ? 'Quedaron sin enlace: ' + usos.join(', ') + '.' : 'No estaba enlazada a ningún registro.'}`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, referencia: it.referencia });
}));

module.exports = router;
