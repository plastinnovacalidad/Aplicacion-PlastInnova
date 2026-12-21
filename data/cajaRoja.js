const fs = require('fs');
const path = require('path');
const { getDb } = require('../db/connection');
const { completar: completarIds, areaId } = require('../utils/enlaces'); // MIGRACIÓN #111
// 18/12/2026 (organización de la base, opción A): los filtros, listas y
// resúmenes por área usan el área del catálogo (area_id). Así "Fábrica 1"
// (nombre viejo) y "Fabrica 1 (Stops/Aros)" cuentan como la misma área. Si
// un registro no tiene area_id, se usa el texto guardado. En las filas se
// sigue mostrando el texto tal como se guardó. (En los GROUP BY se usa un
// LEFT JOIN, porque SQL Server no acepta subconsultas en el GROUP BY.)
const AREA_CATALOGO = "COALESCE((SELECT a.nombre FROM iso_areas a WHERE a.id = caja_roja_registros.area_id), caja_roja_registros.area)";
async function condicionArea(area) {
  const id = await areaId(area);
  return id ? { sql: 'area_id = ?', valor: id } : { sql: 'area = ?', valor: area };
}
const { RAIZ_PROYECTO } = require('../settings/paths');

// ======================== CAJA ROJA ========================
// Registro de piezas que van a la caja roja (MIGRACIÓN #53). Ver
// routes/cajaRoja.js para las reglas de cada endpoint.

// ---------------------------------------------------------------- maestro
// El maestro de referencias (ítems del ERP) vive en un archivo JSON y no en
// una tabla: se reemplaza completo cada vez que se carga un CSV nuevo del
// ERP, la tablet lo descarga entero para poder buscar sin conexión, y así
// funciona igual con SQLite o con SQL Server sin una tabla más que migrar.
const ARCHIVO_MAESTRO = path.join(RAIZ_PROYECTO, 'db', 'caja_roja_maestro.json');

// Por ahora solo estos tipos de referencia (pedido por Julio). Los demás se
// incluirán más adelante: basta con agregarlos aquí y volver a cargar el CSV.
const PREFIJOS_MAESTRO = ['LAM', 'CIR', 'SUP', 'INY'];

let maestroCache = null;

function leerMaestro() {
  if (maestroCache) return maestroCache;
  try {
    if (fs.existsSync(ARCHIVO_MAESTRO)) {
      maestroCache = JSON.parse(fs.readFileSync(ARCHIVO_MAESTRO, 'utf-8'));
      return maestroCache;
    }
  } catch (e) {
    console.error('⚠️ Error leyendo el maestro de Caja roja:', e.message);
  }
  return { actualizado: null, total: 0, items: [] };
}

function guardarMaestro(items, usuarioNombre) {
  const datos = {
    actualizado: new Date().toISOString(),
    actualizado_por: usuarioNombre || null,
    total: items.length,
    items,
  };
  // Se escribe primero a un archivo temporal y luego se renombra, para que
  // un corte de luz a mitad de la escritura no deje el maestro dañado.
  const temporal = ARCHIVO_MAESTRO + '.tmp';
  fs.writeFileSync(temporal, JSON.stringify(datos));
  fs.renameSync(temporal, ARCHIVO_MAESTRO);
  maestroCache = datos;
  return datos;
}

// Separa una línea de CSV respetando comillas ("a;b" queda como un solo campo).
function partirLineaCsv(linea, sep) {
  const campos = [];
  let actual = '';
  let enComillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (enComillas) {
      if (c === '"' && linea[i + 1] === '"') { actual += '"'; i++; }
      else if (c === '"') enComillas = false;
      else actual += c;
    } else if (c === '"') enComillas = true;
    else if (c === sep) { campos.push(actual); actual = ''; }
    else actual += c;
  }
  campos.push(actual);
  return campos;
}

// Convierte el CSV del ERP (columnas f120_id, f120_referencia,
// f120_descripcion; separado por coma o punto y coma) en [[id, ref, desc]].
// Devuelve { items, error }.
function interpretarCsvMaestro(texto) {
  const lineas = String(texto || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (lineas.length < 2) return { error: 'El archivo está vacío o no tiene filas.' };
  const sep = (lineas[0].split(';').length > lineas[0].split(',').length) ? ';' : ',';
  const encabezado = partirLineaCsv(lineas[0], sep).map(h => h.trim().toLowerCase());
  const iId = encabezado.indexOf('f120_id');
  const iRef = encabezado.indexOf('f120_referencia');
  const iDesc = encabezado.indexOf('f120_descripcion');
  if (iId === -1 || iRef === -1 || iDesc === -1) {
    return { error: 'El CSV debe tener las columnas f120_id, f120_referencia y f120_descripcion.' };
  }
  const vistos = new Set();
  const items = [];
  for (let n = 1; n < lineas.length; n++) {
    const c = partirLineaCsv(lineas[n], sep);
    const ref = (c[iRef] || '').trim().toUpperCase();
    if (!ref || vistos.has(ref)) continue;
    if (!PREFIJOS_MAESTRO.includes(ref.split('/')[0])) continue;
    vistos.add(ref);
    items.push([(c[iId] || '').trim(), ref, (c[iDesc] || '').trim().replace(/\s+/g, ' ')]);
  }
  items.sort((a, b) => a[1].localeCompare(b[1]));
  if (!items.length) return { error: `No se encontró ninguna referencia que empiece por ${PREFIJOS_MAESTRO.join(', ')}.` };
  return { items };
}

// ------------------------------------------- tabla única (30/11/2026)
// Paso 3 de la tabla única de referencias (pedido por Julio): las tablets de
// Caja roja ya no leen el JSON de arriba (que solo tenía LAM, CIR, SUP e INY)
// sino maestro_items: todas las referencias ACTIVAS del ERP (las pendientes
// de crear en el ERP y las bases no se ofrecen). El JSON y leerMaestro() se
// conservan porque SNC, Liberación y Muestreo todavía lo usan.
// La "versión" que manda la tablet es la fecha del último cambio en las
// referencias del ERP: cuando se carga un CSV que cambia algo, cambia sola
// y las tablets vuelven a descargar.
let maestroCentralCache = null;

async function leerMaestroCentral() {
  const db = getDb();
  // 30/11/2026 (pedido por Julio): también se ofrecen las pendientes de crear
  // en el ERP que estén activas (p. ej. las que se agregan a mano).
  const marca = await db.get("SELECT MAX(actualizado_en) AS act, SUM(CASE WHEN activa = 1 THEN 1 ELSE 0 END) AS n FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP')");
  const actualizado = marca && marca.act ? marca.act : null;
  const clave = `${actualizado}|${marca ? marca.n : 0}`;
  if (maestroCentralCache && maestroCentralCache.clave === clave) return maestroCentralCache;
  const filas = await db.all("SELECT id, clave, f120_id, descripcion, origen FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP') AND activa = 1 ORDER BY clave");
  const porClave = new Map(filas.map(f => [f.clave, f]));
  maestroCentralCache = {
    clave,
    actualizado,
    total: filas.length,
    // Mismo formato que tenía el JSON: [ID del ERP, referencia, descripción].
    // A las pendientes se les muestra "Pendiente de crear en el ERP" en la
    // tablet; lo que se guarda en el registro sigue saliendo de porClave.
    items: filas.map(f => [f.f120_id || '', f.clave, f.descripcion || (f.origen === 'PENDIENTE_ERP' ? 'Pendiente de crear en el ERP' : '')]),
    porClave,
  };
  return maestroCentralCache;
}

// Busca una referencia en la tabla única (activa o no, del ERP o pendiente),
// sin importar mayúsculas ni espacios de sobra.
async function buscarEnMaestro(referencia) {
  const clave = String(referencia || '').trim().replace(/\s+/g, ' ').toUpperCase();
  if (!clave) return null;
  return getDb().get('SELECT id, clave, f120_id, descripcion, origen, activa FROM maestro_items WHERE clave = ?', [clave]);
}

// ---------------------------------------------------------------- áreas
// Caja roja usa el catálogo de áreas de la app (iso_areas, el mismo que
// Recepción, Liberación, SNC y Novedades). El registro guarda el nombre del
// área en la columna de texto `area`; además del catálogo activo se
// conservan las áreas históricas ya usadas (por si una se renombró o
// desactivó) y los nombres viejos fijos para no rechazar envíos pendientes
// de tablets que todavía tengan la página anterior guardada.
const AREAS_LEGACY = ['Fábrica 1', 'Fábrica 2', 'Fábrica 3', 'Fábrica 4'];

function ordenarAreas(lista) {
  return [...new Set(lista.map(a => String(a || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'es'));
}

async function listarAreasCatalogo() {
  const filas = await getDb().all("SELECT nombre FROM iso_areas WHERE estado = 'Activo' ORDER BY nombre");
  return ordenarAreas(filas.map(f => f.nombre));
}

async function listarAreasUsadas() {
  const filas = await getDb().all(
    `SELECT DISTINCT ${AREA_CATALOGO} AS area FROM caja_roja_registros WHERE eliminado = 0 AND area IS NOT NULL AND area <> '' ORDER BY 1`
  );
  return filas.map(f => f.area);
}

// activas: catálogo vigente para elegir en Cargar.
// todas: activas + históricas usadas, para filtros, edición y reporte.
async function obtenerAreasCajaRoja() {
  const activas = await listarAreasCatalogo();
  const usadas = await listarAreasUsadas();
  return { activas, todas: ordenarAreas([...activas, ...usadas]) };
}

// Lo que acepta el servidor al guardar/editar: catálogo activo + históricas
// + nombres viejos fijos (compatibilidad con envíos pendientes sin conexión).
async function listarAreasValidas() {
  const { todas } = await obtenerAreasCajaRoja();
  return ordenarAreas([...todas, ...AREAS_LEGACY]);
}

// ---------------------------------------------------------------- registros

// INSERT OR IGNORE por `uid`: si la tablet reenvía un registro que ya llegó
// (la red se cayó antes de recibir la respuesta), no se duplica.
async function insertarRegistro(r) {
  const res = await getDb().run(
    `INSERT OR IGNORE INTO caja_roja_registros
       (uid, fecha, hora_registro, area, usuario_id, usuario_nombre, f120_id, referencia, descripcion, lote, cantidad, sin_conexion, recibido_en, maestro_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.uid, r.fecha, r.hora_registro, r.area, r.usuario_id, r.usuario_nombre, r.f120_id, r.referencia, r.descripcion,
     r.lote, r.cantidad, r.sin_conexion ? 1 : 0, new Date().toISOString(), r.maestro_id || null]
  );
  if (res && res.changes > 0) await completarIds('caja_roja_registros', res.lastID);
  return res && res.changes > 0;
}

async function listarRegistros(filtros = {}) {
  const condiciones = ['eliminado = 0'];
  const params = [];
  if (filtros.desde) { condiciones.push('fecha >= ?'); params.push(filtros.desde); }
  if (filtros.hasta) { condiciones.push('fecha <= ?'); params.push(filtros.hasta); }
  if (filtros.area) { const c = await condicionArea(filtros.area); condiciones.push(c.sql); params.push(c.valor); }
  if (filtros.usuarioId) { condiciones.push('usuario_id = ?'); params.push(filtros.usuarioId); }
  return getDb().all(
    `SELECT id, uid, fecha, hora_registro, area, usuario_id, usuario_nombre, f120_id, referencia, descripcion, lote, cantidad, sin_conexion,
            editado_en, editado_por_nombre, maestro_id, area_id, ${AREA_CATALOGO} AS area_catalogo
     FROM caja_roja_registros
     WHERE ${condiciones.join(' AND ')}
     ORDER BY fecha DESC, hora_registro DESC, id DESC
     LIMIT 3000`,
    params
  );
}

function buscarRegistro(id) {
  return getDb().get('SELECT * FROM caja_roja_registros WHERE id = ? AND eliminado = 0', [id]);
}

// MIGRACIÓN #64 (26/11/2026): editar un registro ya cargado. Solo cambia
// fecha, área, referencia (con su ID y descripción), lote y cantidad; quien
// lo registró sigue siendo el mismo.
async function actualizarRegistro(id, campos, usuarioId, usuarioNombre) {
  const res = await getDb().run(
    `UPDATE caja_roja_registros
     SET fecha = ?, area = ?, f120_id = ?, referencia = ?, descripcion = ?, lote = ?, cantidad = ?, maestro_id = ?,
         editado_en = ?, editado_por = ?, editado_por_nombre = ?
     WHERE id = ? AND eliminado = 0`,
    [campos.fecha, campos.area, campos.f120_id, campos.referencia, campos.descripcion, campos.lote, campos.cantidad, campos.maestro_id || null,
     new Date().toISOString(), usuarioId || null, usuarioNombre || null, id]
  );
  if (res && res.changes > 0) await completarIds('caja_roja_registros', id);
  return res && res.changes > 0;
}

async function eliminarRegistro(id, usuarioId, usuarioNombre) {
  const res = await getDb().run(
    'UPDATE caja_roja_registros SET eliminado = 1, eliminado_por = ?, eliminado_por_nombre = ?, eliminado_en = ? WHERE id = ? AND eliminado = 0',
    [usuarioId || null, usuarioNombre || null, new Date().toISOString(), id]
  );
  return res && res.changes > 0;
}

// Resumen para la pestaña "Reporte semanal": totales del rango, piezas por
// referencia, por fábrica y por día (y fábrica). Solo cuenta registros no
// eliminados. Consultas simples (GROUP BY) que sirven igual en SQLite y en
// SQL Server.
async function resumenRegistros({ desde, hasta, area }) {
  const db = getDb();
  const condiciones = ['eliminado = 0', 'fecha >= ?', 'fecha <= ?'];
  const params = [desde, hasta];
  if (area) { const c = await condicionArea(area); condiciones.push(c.sql); params.push(c.valor); }
  const where = 'WHERE ' + condiciones.join(' AND ');

  const totales = await db.get(
    `SELECT COUNT(*) AS registros, COALESCE(SUM(cantidad), 0) AS piezas, COUNT(DISTINCT referencia) AS referencias, COUNT(DISTINCT NULLIF(lote, '')) AS lotes
     FROM caja_roja_registros ${where}`, params);
  const porReferencia = await db.all(
    `SELECT referencia, MAX(descripcion) AS descripcion, SUM(cantidad) AS piezas, COUNT(*) AS registros, COUNT(DISTINCT NULLIF(lote, '')) AS lotes
     FROM caja_roja_registros ${where}
     GROUP BY referencia
     ORDER BY piezas DESC, referencia`, params);
  const porArea = await db.all(
    `SELECT COALESCE(a.nombre, area) AS area, SUM(cantidad) AS piezas, COUNT(*) AS registros
     FROM caja_roja_registros LEFT JOIN iso_areas a ON a.id = caja_roja_registros.area_id ${where}
     GROUP BY COALESCE(a.nombre, area)
     ORDER BY 1`, params);
  const porFechaArea = await db.all(
    `SELECT fecha, COALESCE(a.nombre, area) AS area, SUM(cantidad) AS piezas, COUNT(*) AS registros
     FROM caja_roja_registros LEFT JOIN iso_areas a ON a.id = caja_roja_registros.area_id ${where}
     GROUP BY fecha, COALESCE(a.nombre, area)
     ORDER BY fecha, 2`, params);
  return {
    totales: {
      registros: Number(totales.registros) || 0,
      piezas: Number(totales.piezas) || 0,
      referencias: Number(totales.referencias) || 0,
      lotes: Number(totales.lotes) || 0,
    },
    porReferencia: porReferencia.map(r => ({ ...r, piezas: Number(r.piezas), registros: Number(r.registros), lotes: Number(r.lotes) })),
    porArea: porArea.map(r => ({ ...r, piezas: Number(r.piezas), registros: Number(r.registros) })),
    porFechaArea: porFechaArea.map(r => ({ ...r, piezas: Number(r.piezas), registros: Number(r.registros) })),
  };
}

// Reporte semanal (27/11/2026, pedido por Julio): piezas y registros por
// día de un rango, para armar la tendencia de las últimas 8 semanas. Solo
// lectura; consulta simple que sirve igual en SQLite y en SQL Server.
async function piezasPorFecha({ desde, hasta, area }) {
  const condiciones = ['eliminado = 0', 'fecha >= ?', 'fecha <= ?'];
  const params = [desde, hasta];
  if (area) { const c = await condicionArea(area); condiciones.push(c.sql); params.push(c.valor); }
  const filas = await getDb().all(
    `SELECT fecha, SUM(cantidad) AS piezas, COUNT(*) AS registros
     FROM caja_roja_registros
     WHERE ${condiciones.join(' AND ')}
     GROUP BY fecha
     ORDER BY fecha`, params);
  return filas.map(r => ({
    fecha: r.fecha instanceof Date ? r.fecha.toISOString().slice(0, 10) : String(r.fecha).slice(0, 10),
    piezas: Number(r.piezas) || 0,
    registros: Number(r.registros) || 0,
  }));
}

module.exports = {
  resumenRegistros,
  piezasPorFecha,
  PREFIJOS_MAESTRO,
  obtenerAreasCajaRoja,
  listarAreasValidas,
  leerMaestro,
  guardarMaestro,
  interpretarCsvMaestro,
  insertarRegistro,
  listarRegistros,
  buscarRegistro,
  leerMaestroCentral,
  buscarEnMaestro,
  actualizarRegistro,
  eliminarRegistro,
};
