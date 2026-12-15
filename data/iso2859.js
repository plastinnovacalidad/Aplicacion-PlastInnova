// Capa de datos del módulo de Muestreos ISO 2859-1 (Recepción y Producción).
// Toda la lógica SQL vive aquí, siguiendo el mismo patrón que data/garantias.js
// y data/metrologia.js: funciones async/await sobre getDb() (el wrapper
// promise-based de este proyecto), para que routes/iso2859.js solo tenga que
// llamar a estas funciones dentro de asyncHandler — cualquier error de SQL
// se propaga solo y termina respondiendo por el manejador de errores
// centralizado, en vez de quedar silenciado como pasaba en la app original
// (sus callbacks de sqlite3 no siempre revisaban `err`).
const { getDb, enTransaccion } = require('../db/connection');
// MIGRACIÓN #92: las referencias de Muestreo viven en la tabla única.
const { claveDe: claveReferencia, invalidarCacheBusqueda: invalidarCacheTablaUnica } = require('./maestroItems');

// ======================== ÁREAS ========================
function listarAreas(modulo) {
  const db = getDb();
  if (modulo) {
    return db.all(`SELECT * FROM iso_areas WHERE (modulo = ? OR modulo = 'Ambos') ORDER BY nombre`, [modulo]);
  }
  return db.all(`SELECT * FROM iso_areas ORDER BY nombre`);
}

// ======================== CATÁLOGOS ========================
// Sin `q`, antes se devolvía el catálogo completo (más de 17.000
// referencias) de una sola vez al cargar el formulario — se limita a un
// primer lote razonable para que la página no tenga que traer y renderizar
// todo de entrada; el buscador (`q`) sigue trayendo resultados exactos
// mientras la persona escribe.
// MIGRACIÓN #58: primero salen las referencias del maestro de Caja roja
// (en_maestro = 1) y luego las antiguas; las marcadas "Inactivo" en el
// catálogo ya no se ofrecen. También busca por la descripción del ERP.
// Rendimiento (02/12/2026, pedido por Julio: el autocompletar de la
// referencia en Muestreo tardaba): las referencias activas quedan en memoria
// del servidor (se recargan cada minuto o cuando cambian por la tabla única,
// Gestión -> Catálogos o un cambio de plan) y la búsqueda se hace ahí, con
// la misma regla que el LIKE de SQLite (contiene, sin distinguir
// mayúsculas/minúsculas de la A a la Z; NULL no coincide) y el mismo orden.
// Si el texto trae % o _ (comodines del LIKE) se usa la consulta SQL de antes.
// MIGRACIÓN #92 (09/12/2026, pedido por Julio): una sola tabla de
// referencias. Las referencias de Muestreo ya no tienen tabla propia
// (iso_referencias): son las de la tabla única (maestro_items) con
// muestreo_estado = 'Activo'. Ahí mismo viven su plan de muestreo
// (plan_muestreo, antes tipo_producto) y su tipo de inspección. Los campos
// que devuelve esta búsqueda conservan los nombres de antes (nombre,
// tipo_producto, tipo_inspeccion, descripcion, en_maestro) para que la
// pantalla de Muestreo no cambie. en_maestro = 1 si está activa en la tabla
// única (y no es una base); las demás salen después, como "antiguas".
const TTL_CACHE_REFERENCIAS = 60 * 1000;
let cacheReferencias = null; // { filas, en }
function invalidarCacheReferencias() { cacheReferencias = null; }
const minusculasAscii = (t) => String(t).replace(/[A-Z]+/g, (m) => m.toLowerCase());
const CAMPOS_REFERENCIA = `referencia AS nombre, COALESCE(plan_muestreo, 'General') AS tipo_producto, COALESCE(tipo_inspeccion, 'Normal') AS tipo_inspeccion,
  descripcion, CASE WHEN activa = 1 AND origen <> 'BASE' THEN 1 ELSE 0 END AS en_maestro`;
const EN_MUESTREO = `muestreo_estado = 'Activo'`;
const ORDEN_REFERENCIAS = `CASE WHEN activa = 1 AND origen <> 'BASE' THEN 1 ELSE 0 END DESC, referencia`;
async function referenciasActivasEnMemoria() {
  if (cacheReferencias && Date.now() - cacheReferencias.en < TTL_CACHE_REFERENCIAS) return cacheReferencias.filas;
  const filas = await getDb().all(`SELECT ${CAMPOS_REFERENCIA} FROM maestro_items WHERE ${EN_MUESTREO} ORDER BY ${ORDEN_REFERENCIAS}`);
  for (const f of filas) {
    Object.defineProperty(f, '_n', { value: f.nombre == null ? null : minusculasAscii(f.nombre) });
    Object.defineProperty(f, '_d', { value: f.descripcion == null ? null : minusculasAscii(f.descripcion) });
  }
  cacheReferencias = { filas, en: Date.now() };
  return filas;
}
async function buscarReferencias(q) {
  if (q && !/[%_]/.test(q)) {
    const t = minusculasAscii(q);
    const filas = await referenciasActivasEnMemoria();
    const salida = [];
    for (const f of filas) {
      if ((f._n !== null && f._n.includes(t)) || (f._d !== null && f._d.includes(t))) {
        salida.push(f);
        if (salida.length === 20) break;
      }
    }
    return salida;
  }
  return buscarReferenciasSql(q);
}

function buscarReferenciasSql(q) {
  const db = getDb();
  if (q) {
    return db.all(
      `SELECT ${CAMPOS_REFERENCIA} FROM maestro_items WHERE ${EN_MUESTREO} AND (referencia LIKE ? OR descripcion LIKE ?)
       ORDER BY ${ORDEN_REFERENCIAS} LIMIT 20`,
      [`%${q}%`, `%${q}%`]
    );
  }
  return db.all(`SELECT ${CAMPOS_REFERENCIA} FROM maestro_items WHERE ${EN_MUESTREO} ORDER BY ${ORDEN_REFERENCIAS} LIMIT 50`);
}

// Antes (MIGRACIÓN #58 y tabla única paso 3) esto copiaba la tabla única a
// iso_referencias. Desde la MIGRACIÓN #92 ya no hay nada que copiar: solo se
// limpia la copia en memoria cuando la tabla única cambia (carga del CSV del
// ERP), para que las referencias nuevas salgan de una vez. Los renombres del
// ERP se pasan a los lotes y revisiones en data/maestroItems.js (aplicar).
let versionMaestroSincronizada = null;
let ultimaRevisionMaestro = 0;
async function sincronizarMaestroCadaMinuto() {
  if (Date.now() - ultimaRevisionMaestro < TTL_CACHE_REFERENCIAS) return { agregadas: 0 };
  ultimaRevisionMaestro = Date.now();
  return sincronizarMaestro();
}

async function versionTablaUnica(db) {
  const m = await db.get(
    `SELECT MAX(actualizado_en) AS act, COUNT(*) AS n, SUM(CASE WHEN activa = 1 THEN 1 ELSE 0 END) AS activas
     FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP')`);
  return m ? `${m.act || ''}|${m.n || 0}|${m.activas || 0}` : '';
}

async function sincronizarMaestro() {
  const version = await versionTablaUnica(getDb());
  ultimaRevisionMaestro = Date.now();
  if (!version || versionMaestroSincronizada === version) return { agregadas: 0 };
  const habiaVersion = versionMaestroSincronizada !== null;
  versionMaestroSincronizada = version;
  invalidarCacheReferencias();
  // "marcadas" > 0 hace que la búsqueda se repita (ver routes/iso2859.js).
  return { agregadas: 0, marcadas: habiaVersion ? 1 : 0, renombradas: 0 };
}

// Plan con el que se calcula el muestreo de una referencia: el plan de su
// tipo de producto (nivel y NCA) y su tipo de inspección actual. Si la
// referencia no existe o su plan no está, se usa el 'General'.
// MIGRACIÓN #92: se busca en la tabla única por la clave (referencia en
// mayúsculas), así que los lotes viejos escritos con otras mayúsculas
// también encuentran su plan.
async function planDeReferencia(referencia) {
  const db = getDb();
  const fila = await db.get(
    `SELECT m.referencia AS nombre, COALESCE(m.plan_muestreo, 'General') AS tipo_producto, COALESCE(m.tipo_inspeccion, 'Normal') AS tipo_inspeccion,
            m.muestreo_estado, p.nivel_inspeccion, p.nca_mayores, p.nca_menores, p.nca_criticos
     FROM maestro_items m LEFT JOIN iso_planes_muestreo p ON p.producto = COALESCE(m.plan_muestreo, 'General')
     WHERE m.clave = ?`,
    [claveReferencia(referencia)]
  );
  let plan = fila && fila.nivel_inspeccion ? fila : null;
  if (!plan) {
    const general = await db.get(`SELECT * FROM iso_planes_muestreo WHERE producto = 'General'`);
    plan = { ...(general || {}), tipo_inspeccion: fila ? fila.tipo_inspeccion : 'Normal', tipo_producto: fila ? fila.tipo_producto : 'General' };
  }
  return {
    referencia,
    // Existe para Muestreo: está en la tabla única y participa en Muestreo
    // (activa o inactiva), igual que antes con iso_referencias.
    existe: !!fila && fila.muestreo_estado != null,
    // Cómo está escrita en la tabla única (para guardar los lotes igual).
    nombreTabla: fila ? fila.nombre : null,
    plan: plan.tipo_producto || 'General',
    nivel: plan.nivel_inspeccion || 'II',
    ncaMayores: plan.nca_mayores != null ? Number(plan.nca_mayores) : 1.0,
    ncaMenores: plan.nca_menores != null ? Number(plan.nca_menores) : 2.5,
    tipoInspeccion: plan.tipo_inspeccion || 'Normal',
  };
}

// El catálogo "Referencias ISO" (Gestión → Catálogos) se quitó con la
// MIGRACIÓN #92: el plan y el tipo de inspección se cambian ahora en
// Gestión → Referencias (data/maestroItems.js, actualizarMuestreo).

// Se excluyen los códigos marcados "Inactivo" desde la pestaña de
// Catálogos (ver más abajo): la mayoría de códigos históricos tiene
// estado NULL (nunca se tocó ese campo antes de que existiera esa
// pestaña), así que se tratan igual que 'Activo' — solo 'Inactivo' oculta.
function buscarDefectos(q) {
  const db = getDb();
  if (q) {
    return db.all(
      `SELECT codigo, area, descripcion, severidad FROM iso_tipificacion_defectos
       WHERE (estado IS NULL OR estado != 'Inactivo') AND (codigo LIKE ? OR descripcion LIKE ?) ORDER BY codigo LIMIT 20`,
      [`%${q}%`, `%${q}%`]
    );
  }
  return db.all(`SELECT codigo, area, descripcion, severidad FROM iso_tipificacion_defectos WHERE (estado IS NULL OR estado != 'Inactivo') ORDER BY codigo LIMIT 50`);
}

function obtenerPlanPorProducto(producto) {
  return getDb().get(`SELECT * FROM iso_planes_muestreo WHERE producto = ?`, [producto]);
}

// A diferencia de buscarReferencias() (arriba, el catálogo completo de
// iso_referencias — 17.000+ nombres, usado al CREAR un lote nuevo, donde
// justamente puede no haber muestreo todavía), esto es para la pantalla de
// Reportes: ahí Julio pidió que el autocompletado de referencia/lote solo
// ofrezca lo que YA tiene al menos un muestreo registrado, para no dejar
// elegir algo que después da un reporte vacío. Se filtra con EXISTS contra
// iso_muestreos (no alcanza con que el lote exista en iso_lotes — puede
// haberse creado y no haberse muestreado todavía).
function buscarReferenciasConMuestreos(q) {
  const db = getDb();
  const condicion = q ? 'AND l.referencia LIKE ?' : '';
  const params = q ? [`%${q}%`] : [];
  return db.all(
    `SELECT DISTINCT l.referencia AS nombre
     FROM iso_lotes l
     WHERE EXISTS (SELECT 1 FROM iso_muestreos m WHERE m.id_lote = l.id_lote) ${condicion}
     ORDER BY l.referencia LIMIT 20`,
    params
  );
}

function buscarLotesConMuestreos(q) {
  const db = getDb();
  const condicion = q ? 'AND l.id_lote LIKE ?' : '';
  const params = q ? [`%${q}%`] : [];
  return db.all(
    `SELECT DISTINCT l.id_lote, l.referencia
     FROM iso_lotes l
     WHERE EXISTS (SELECT 1 FROM iso_muestreos m WHERE m.id_lote = l.id_lote) ${condicion}
     ORDER BY l.id_lote DESC LIMIT 20`,
    params
  );
}

// ======================== CATÁLOGOS — administración (pestaña "Catálogos") ========================
// A diferencia de buscarDefectos/listarAreas/obtenerPlanPorProducto (que
// alimentan las pantallas operativas de todos los días), estas funciones
// son para la pestaña de administración: siempre traen todo, incluidos los
// registros "Inactivo", para que se puedan reactivar si hace falta.

function listarDefectosCatalogo() {
  return getDb().all(`SELECT id, codigo, area, descripcion, severidad, estado FROM iso_tipificacion_defectos ORDER BY codigo`);
}

function crearDefectoCatalogo(codigo, area, descripcion, severidad) {
  return getDb().run(
    `INSERT INTO iso_tipificacion_defectos (codigo, area, descripcion, severidad, estado) VALUES (?, ?, ?, ?, 'Activo')`,
    [codigo, area, descripcion, severidad]
  );
}

function actualizarDefectoCatalogo(id, codigo, area, descripcion, severidad, estado) {
  return getDb().run(
    `UPDATE iso_tipificacion_defectos SET codigo = ?, area = ?, descripcion = ?, severidad = ?, estado = ? WHERE id = ?`,
    [codigo, area, descripcion, severidad, estado, id]
  );
}

function eliminarDefectoCatalogo(id) {
  return getDb().run(`DELETE FROM iso_tipificacion_defectos WHERE id = ?`, [id]);
}

// FASE 6 (09/09, pedido por Julio): con PRAGMA foreign_keys activado,
// borrar un defecto ya usado en muestreos, problemas, reportes o el
// catálogo de causas de trazabilidad haría fallar el DELETE. Se cuenta
// antes de intentar borrar, para avisar en vez de tirar un error crudo.
// Ojo: iso_defectos_encontrados referencia por "codigo", no por "id".
// 24/11/2026 (MIGRACIÓN #63): ya no se cuentan problemas, reportes ni el
// catálogo de causas de trazabilidad -- esas tablas se eliminaron.
async function contarUsosDeDefecto(id, codigo) {
  const db = getDb();
  const filas = await db.all(
    `SELECT 'muestreos' AS tabla, COUNT(*) AS total FROM iso_defectos_encontrados WHERE codigo_defecto = ?`,
    [codigo]
  );
  const total = filas.reduce((acc, f) => acc + f.total, 0);
  return { total, detalle: filas.filter(f => f.total > 0) };
}

function listarAreasCatalogo() {
  return getDb().all(`SELECT id, nombre, modulo, estado, encargado FROM iso_areas ORDER BY nombre`);
}

// "encargado" (MIGRACIÓN #32, pedido por Julio 04/09): quién avisar cuando
// pasa algo en esa área -- se reusa este mismo catálogo desde el nuevo
// módulo de Reportes por Áreas. Texto libre y opcional: no todas las áreas
// necesitan tener uno definido todavía.
function crearAreaCatalogo(nombre, modulo, encargado) {
  return getDb().run(
    `INSERT INTO iso_areas (nombre, modulo, estado, encargado) VALUES (?, ?, 'Activo', ?)`,
    [nombre, modulo, encargado || null]
  );
}

function actualizarAreaCatalogo(id, nombre, modulo, estado, encargado) {
  return getDb().run(
    `UPDATE iso_areas SET nombre = ?, modulo = ?, estado = ?, encargado = ? WHERE id = ?`,
    [nombre, modulo, estado, encargado || null, id]
  );
}

// FASE 6 (09/09, pedido por Julio): con PRAGMA foreign_keys activado,
// borrar un área usada en registros de WhatsApp, problemas o reportes
// haría fallar el DELETE. Se cuenta antes de intentar borrar, para avisar
// en vez de tirar un error crudo (las 18 filas viejas documentadas de
// whatsapp_registros con área_id 1/2 son justamente el caso que esto
// evita que rompa algo si alguien intenta borrar esas áreas viejas).
// 24/11/2026 (MIGRACIÓN #63): ya no se cuentan problemas ni reportes --
// esas tablas se eliminaron.
async function contarUsosDeArea(id) {
  const db = getDb();
  const filas = await db.all(
    `SELECT 'registros de WhatsApp' AS tabla, COUNT(*) AS total FROM whatsapp_registros WHERE area_id = ?
     UNION ALL SELECT 'sesiones activas de WhatsApp', COUNT(*) FROM whatsapp_sesiones_activas WHERE area_id = ?`,
    Array(2).fill(id)
  );
  const total = filas.reduce((acc, f) => acc + f.total, 0);
  return { total, detalle: filas.filter(f => f.total > 0) };
}

function eliminarAreaCatalogo(id) {
  return getDb().run(`DELETE FROM iso_areas WHERE id = ?`, [id]);
}

function listarPlanesCatalogo() {
  return getDb().all(`SELECT producto, nivel_inspeccion, nca_mayores, nca_menores, nca_criticos FROM iso_planes_muestreo ORDER BY producto`);
}

function crearPlanCatalogo(producto, nivelInspeccion, ncaMayores, ncaMenores, ncaCriticos) {
  return getDb().run(
    `INSERT INTO iso_planes_muestreo (producto, nivel_inspeccion, nca_mayores, nca_menores, nca_criticos) VALUES (?, ?, ?, ?, ?)`,
    [producto, nivelInspeccion, ncaMayores, ncaMenores, ncaCriticos]
  );
}

function actualizarPlanCatalogo(producto, nivelInspeccion, ncaMayores, ncaMenores, ncaCriticos) {
  return getDb().run(
    `UPDATE iso_planes_muestreo SET nivel_inspeccion = ?, nca_mayores = ?, nca_menores = ?, nca_criticos = ? WHERE producto = ?`,
    [nivelInspeccion, ncaMayores, ncaMenores, ncaCriticos, producto]
  );
}

function eliminarPlanCatalogo(producto) {
  return getDb().run(`DELETE FROM iso_planes_muestreo WHERE producto = ?`, [producto]);
}

// FASE 6 (09/09, pedido por Julio): con PRAGMA foreign_keys activado,
// borrar un plan de muestreo ya asignado a alguna referencia (iso_referencias.tipo_producto)
// haría fallar el DELETE. Se cuenta antes de intentar borrar, para avisar
// en vez de tirar un error crudo.
// MIGRACIÓN #92: el plan vive en la tabla única (maestro_items.plan_muestreo).
function contarUsosDePlan(producto) {
  return getDb().get('SELECT COUNT(*) AS total FROM maestro_items WHERE plan_muestreo = ?', [producto]);
}

// ======================== LOTES ========================
function obtenerPlanActualPorReferencia(referencia) {
  return getDb().get(`SELECT plan_actual FROM iso_lotes WHERE referencia = ? ORDER BY fecha_creacion DESC LIMIT 1`, [referencia]);
}

// Crea el lote si no existe, o actualiza sus datos si ya existía (por
// ejemplo, al agregar un segundo muestreo a un lote de Producción creado
// unos minutos antes). A propósito NO toca `estado_final` en la
// actualización: la app original sí lo hacía (lo forzaba de vuelta a
// 'Pendiente' en cada upsert), lo que resetaba en silencio la decisión de
// un lote que ya se había Aceptado o Rechazado. Ahora, un lote nuevo nace
// 'Pendiente' (por el DEFAULT de la tabla) y uno existente conserva el
// estado que ya tenía.
async function upsertLote({ id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, id_revision, proveedor, oc_factura, maquina }) {
  const db = getDb();
  // MIGRACIÓN #58: el tipo de inspección vive en la referencia; el lote
  // guarda el que tenía la referencia al crearlo.
  // MIGRACIÓN #92: antes la base exigía que la referencia existiera en
  // iso_referencias (llave foránea); ahora se revisa aquí contra la tabla única.
  const planRef = await planDeReferencia(referencia);
  if (!planRef.existe) {
    const e = new Error(`La referencia "${referencia}" no está en la tabla de referencias de Muestreo. Revísala en Gestión → Referencias.`);
    e.status = 400;
    throw e;
  }
  const plan = planRef.tipoInspeccion;
  // El lote se guarda con la referencia como está en la tabla única (antes
  // la llave foránea obligaba a escribirla exactamente igual).
  referencia = planRef.nombreTabla || referencia;
  await db.run(
    `INSERT INTO iso_lotes (id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, plan_actual, id_revision, proveedor, oc_factura, maquina)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id_lote) DO UPDATE SET
        referencia=excluded.referencia,
        modulo=excluded.modulo,
        cantidad_total=excluded.cantidad_total,
        metodo_en_proceso=excluded.metodo_en_proceso,
        plan_actual=excluded.plan_actual,
        id_revision=excluded.id_revision,
        proveedor=excluded.proveedor,
        oc_factura=excluded.oc_factura,
        maquina=excluded.maquina`,
    [id_lote, referencia, modulo, cantidad_total, metodo_en_proceso || null, plan, id_revision || null, proveedor || null, oc_factura || null, maquina || null]
  );
  return { id_lote, plan_actual: plan, referencia };
}

function buscarLotes(q, modulo) {
  if (!q) return Promise.resolve([]);
  let sql = `SELECT id_lote, referencia, cantidad_total, maquina, modulo, proveedor, oc_factura, estado_final FROM iso_lotes WHERE id_lote LIKE ?`;
  const params = [`%${q}%`];
  if (modulo) { sql += ` AND modulo = ?`; params.push(modulo); }
  sql += ` ORDER BY fecha_creacion DESC LIMIT 10`;
  return getDb().all(sql, params);
}

async function obtenerLotePorId(id) {
  const db = getDb();
  const lote = await db.get(`SELECT * FROM iso_lotes WHERE id_lote = ?`, [id]);
  if (!lote) return null;
  const muestreos = await db.all(`SELECT * FROM iso_muestreos WHERE id_lote = ? ORDER BY fecha_hora`, [id]);
  return { ...lote, muestreos };
}

function listarLotes({ estado, modulo, q, limit, desde, hasta, id_revision } = {}) {
  // 09/12/2026 (MIGRACIÓN #91): snc_id = reclamo a proveedor (Salidas no
  // conformes) creado desde este lote, si ya hay uno.
  let sql = `SELECT iso_lotes.*, (SELECT MIN(s.id) FROM snc s WHERE s.iso_lote_id = iso_lotes.id_lote AND s.eliminado = 0) AS snc_id FROM iso_lotes WHERE 1=1`;
  const params = [];
  if (estado && estado !== 'Todos') { sql += ` AND estado_final = ?`; params.push(estado); }
  if (modulo) { sql += ` AND modulo = ?`; params.push(modulo); }
  if (id_revision) { sql += ` AND id_revision = ?`; params.push(id_revision); }
  if (q) { sql += ` AND (id_lote LIKE ? OR referencia LIKE ?)`; params.push(`%${q}%`, `%${q}%`); }
  if (desde) { sql += ` AND date(fecha_creacion) >= ?`; params.push(desde); }
  if (hasta) { sql += ` AND date(fecha_creacion) <= ?`; params.push(hasta); }
  sql += ` ORDER BY fecha_creacion DESC`;
  const lim = limit ? parseInt(limit, 10) : 200;
  sql += ` LIMIT ?`; params.push(Number.isFinite(lim) ? lim : 200);
  return getDb().all(sql, params);
}

// ======================== DASHBOARD ========================
async function dashboardResumen(modulo) {
  const db = getDb();
  if (modulo === 'Produccion') {
    const resumen = await db.get(
      `SELECT COUNT(*) as total_activos,
              SUM(CASE WHEN estado_final = 'Pendiente' THEN 1 ELSE 0 END) as pendientes
       FROM iso_lotes WHERE modulo = 'Produccion'`
    );
    const alertas = await db.all(
      `SELECT l.referencia, COUNT(*) as alertas
       FROM iso_muestreos m JOIN iso_lotes l ON m.id_lote = l.id_lote
       WHERE m.decision = 'Alerta' AND m.fecha_hora >= date('now', '-7 days') AND l.modulo = 'Produccion'
       GROUP BY l.referencia`
    );
    return { ...resumen, alertas_hoy: alertas };
  }
  const hoy = new Date().toISOString().split('T')[0];
  const resumen = await db.get(
    `SELECT COUNT(*) as total_hoy,
            SUM(CASE WHEN estado_final = 'Rechazado' THEN 1 ELSE 0 END) as rechazados,
            SUM(CASE WHEN estado_final = 'Aceptado_con_obs' THEN 1 ELSE 0 END) as con_obs,
            SUM(CASE WHEN estado_final = 'Pendiente' THEN 1 ELSE 0 END) as pendientes
     FROM iso_lotes WHERE modulo = 'Recepcion' AND date(fecha_creacion) = ?`,
    [hoy]
  );
  return { ...resumen, alertas_hoy: [] };
}

function dashboardTendencias(dias, modulo = 'Recepcion') {
  const d = Number.isFinite(dias) ? dias : 7;
  return getDb().all(
    `SELECT date(fecha_creacion) as fecha, COUNT(*) as total,
            SUM(CASE WHEN estado_final = 'Rechazado' THEN 1 ELSE 0 END) as rechazados,
            SUM(CASE WHEN estado_final = 'Aceptado' THEN 1 ELSE 0 END) as aceptados
     FROM iso_lotes WHERE fecha_creacion >= date('now', ?) AND modulo = ?
     GROUP BY date(fecha_creacion) ORDER BY fecha`,
    [`-${d} days`, modulo === 'Produccion' ? 'Produccion' : 'Recepcion']
  );
}

function dashboardDefectosArea(dias) {
  const d = Number.isFinite(dias) ? dias : 30;
  return getDb().all(
    `SELECT m.area, COUNT(*) as cantidad, td.severidad
     FROM iso_defectos_encontrados de
     JOIN iso_tipificacion_defectos td ON de.codigo_defecto = td.codigo
     JOIN iso_muestreos m ON de.id_muestreo = m.id_muestreo
     WHERE m.fecha_hora >= date('now', ?) AND m.area IS NOT NULL
     GROUP BY m.area, td.severidad ORDER BY cantidad DESC`,
    [`-${d} days`]
  );
}

function dashboardBitacora() {
  return getDb().all(
    `SELECT m.*, l.id_lote, l.referencia, l.modulo
     FROM iso_muestreos m
     JOIN iso_lotes l ON m.id_lote = l.id_lote
     WHERE l.modulo = 'Produccion'
     ORDER BY m.fecha_hora DESC LIMIT 50`
  );
}

// Dashboard único (MIGRACIÓN #59): solo auditorías finales.
async function dashboardGeneral() {
  const db = getDb();
  const hoy = await db.get(
    `SELECT COUNT(*) AS auditorias,
            SUM(CASE WHEN decision = 'Rechazado' THEN 1 ELSE 0 END) AS rechazadas
     FROM iso_muestreos WHERE tipo = 'Final' AND date(fecha_hora) = date('now', 'localtime')`
  );
  const semana = await db.get(
    `SELECT COUNT(*) AS auditorias,
            SUM(CASE WHEN decision = 'Rechazado' THEN 1 ELSE 0 END) AS rechazadas
     FROM iso_muestreos WHERE tipo = 'Final' AND fecha_hora >= date('now', 'localtime', '-6 days')`
  );
  const pendientes = await db.get(`SELECT COUNT(*) AS n FROM iso_lotes WHERE estado_final = 'Pendiente'`);
  const tendencia = await db.all(
    `SELECT date(fecha_hora) AS fecha, COUNT(*) AS total,
            SUM(CASE WHEN decision = 'Rechazado' THEN 1 ELSE 0 END) AS rechazadas,
            SUM(CASE WHEN decision <> 'Rechazado' THEN 1 ELSE 0 END) AS aceptadas
     FROM iso_muestreos WHERE tipo = 'Final' AND fecha_hora >= date('now', 'localtime', '-13 days')
     GROUP BY date(fecha_hora) ORDER BY fecha`
  );
  const recientes = await db.all(
    `SELECT m.id_muestreo, m.fecha_hora, m.analista, m.decision, m.cantidad_muestreada, m.no_conformes, m.area,
            COALESCE(m.cantidad_lote, l.cantidad_total) AS cantidad_lote, l.id_lote, l.referencia, l.maquina, l.estado_final
     FROM iso_muestreos m JOIN iso_lotes l ON l.id_lote = m.id_lote
     WHERE m.tipo = 'Final'
     ORDER BY m.fecha_hora DESC, m.id_muestreo DESC LIMIT 20`
  );
  return {
    hoy: { auditorias: Number(hoy.auditorias) || 0, rechazadas: Number(hoy.rechazadas) || 0 },
    semana: { auditorias: Number(semana.auditorias) || 0, rechazadas: Number(semana.rechazadas) || 0 },
    pendientes: Number(pendientes.n) || 0,
    tendencia, recientes,
  };
}

function dashboardLotesActivos() {
  return getDb().all(
    `SELECT l.id_lote, l.referencia, l.cantidad_total, l.maquina, l.estado_final,
            COUNT(m.id_muestreo) as total_muestreos,
            SUM(CASE WHEN m.decision = 'Alerta' THEN 1 ELSE 0 END) as alertas,
            MAX(m.fecha_hora) as ultima_actividad
     FROM iso_lotes l
     LEFT JOIN iso_muestreos m ON l.id_lote = m.id_lote
     WHERE l.modulo = 'Produccion'
     GROUP BY l.id_lote
     ORDER BY COALESCE(ultima_actividad, l.fecha_creacion) DESC LIMIT 20`
  );
}

// ======================== MUESTREOS ========================
function obtenerSeveridadesDefectos(codigos) {
  if (!codigos || codigos.length === 0) return Promise.resolve([]);
  const placeholders = codigos.map(() => '?').join(',');
  return getDb().all(`SELECT codigo, severidad FROM iso_tipificacion_defectos WHERE codigo IN (${placeholders})`, codigos);
}

// Inserta el muestreo + sus defectos encontrados (si los hay) en una sola
// transacción, para que un muestreo nunca quede guardado sin sus defectos
// (o viceversa) si algo falla a la mitad.
// `plan` (MIGRACIÓN #58): con qué se calculó el muestreo (solo Auditoría
// Final) -- se guarda tal cual para que el historial no cambie si después
// se cambia el plan de la referencia. `resumen`: no conformes y criticidad.
// `cantidad_lote` (MIGRACIÓN #59): la cantidad del lote con la que se
// calculó esta auditoría (un lote en proceso puede auditarse varias veces
// con cantidades distintas).
async function crearMuestreo({ id_lote, tipo, analista, cantidad_muestreada, decision, observaciones, turno, area, operario, defectos, piezas_reclasificadas, piezas_reparadas, piezas_rechazadas, plan, resumen, cantidad_lote, duracion_segundos, dbExterno }) {
  const p = plan || null;
  const r = resumen || {};
  // MIGRACIÓN #98: duración real del muestreo (solo la manda Valores y
  // Cableado; en los demás módulos queda NULL). Se limita a un día.
  const durNum = Number(duracion_segundos);
  const duracion = Number.isFinite(durNum) && durNum > 0 ? Math.min(Math.round(durNum), 86400) : null;
  // dbExterno (MIGRACIÓN #97): permite crear el muestreo dentro de una
  // transacción que ya abrió quien llama (Valores y Cableado guarda en la
  // misma transacción el lote y sus datos de Superficie). Sin dbExterno se
  // comporta igual que siempre: abre y cierra su propia transacción.
  const ejecutar = async (db) => {
    const result = await db.run(
      `INSERT INTO iso_muestreos (id_lote, tipo, analista, cantidad_muestreada, decision, observaciones, turno, area, operario, piezas_reclasificadas, piezas_reparadas, piezas_rechazadas,
         plan_muestreo, tipo_inspeccion, nivel_inspeccion, letra, muestra_tabla, nca_criticos, nca_mayores, nca_menores,
         ac_critico, re_critico, ac_mayor, re_mayor, ac_menor, re_menor, no_conformes, criticidad, cantidad_lote, duracion_segundos)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id_lote, tipo, analista, cantidad_muestreada, decision, observaciones || null, turno || null, area || null, operario || null, piezas_reclasificadas || 0, piezas_reparadas || 0, piezas_rechazadas || 0,
       p ? p.plan_muestreo : null, p ? p.tipo_inspeccion : null, p ? p.nivel : null, p ? p.letra : null, p ? p.n : null,
       p ? p.nca.critico : null, p ? p.nca.mayor : null, p ? p.nca.menor : null,
       p ? p.ac.critico : null, p ? p.re.critico : null, p ? p.ac.mayor : null, p ? p.re.mayor : null, p ? p.ac.menor : null, p ? p.re.menor : null,
       r.no_conformes != null ? r.no_conformes : null, r.criticidad || null,
       cantidad_lote != null ? cantidad_lote : null, duracion]
    );
    const idMuestreo = result.lastID;
    if (defectos && defectos.length > 0) {
      for (const d of defectos) {
        await db.run(`INSERT INTO iso_defectos_encontrados (id_muestreo, codigo_defecto, cantidad) VALUES (?, ?, ?)`, [idMuestreo, d.codigo, d.cantidad || 1]);
      }
    }
    return idMuestreo;
  };
  return dbExterno ? ejecutar(dbExterno) : enTransaccion(ejecutar);
}

function contarAlertasEnProceso(idLote) {
  return getDb().get(`SELECT COUNT(*) as alertas FROM iso_muestreos WHERE id_lote = ? AND tipo = 'En_Proceso' AND decision = 'Alerta'`, [idLote]);
}

function actualizarEstadoFinalLote(idLote, estado) {
  return getDb().run(`UPDATE iso_lotes SET estado_final = ? WHERE id_lote = ?`, [estado, idLote]);
}

// ======================== CIERRE DE LOTES SIN AUDITORÍA FINAL ========================
// Un lote puede terminar su recorrido real (se despachó, se cambió de
// referencia en la máquina, etc.) sin que nunca se le haga la Auditoría
// Final — sobre todo en Producción, donde puede recibir varias pasadas "En
// Proceso" sin que quede claro cuándo terminó esa corrida. Sin esto, ese
// lote se queda en "Pendiente" para siempre. 'Cerrado_sin_auditoria' es un
// estado aparte de Aceptado/Rechazado a propósito: no certifica ninguna
// decisión de calidad, solo dice que se dejó de trabajar en él.
function cerrarLoteManual({ id_lote, analista, motivo }) {
  return getDb().run(
    `UPDATE iso_lotes
     SET estado_final = 'Cerrado_sin_auditoria', cierre_tipo = 'manual', cerrado_por = ?, cierre_motivo = ?, fecha_cierre = datetime('now','localtime')
     WHERE id_lote = ? AND estado_final = 'Pendiente'`,
    [analista, motivo || null, id_lote]
  );
}

// Disposición manual para un lote que salió Rechazado en la Auditoría
// Final: en vez de desecharlo, Calidad decide reclasificarlo (usarlo en
// otra referencia o con otro fin) o mandarlo a reparación. Reutiliza las
// mismas columnas de cierre_tipo/cerrado_por/cierre_motivo/fecha_cierre
// que el cierre manual de arriba (son genéricas: quién hizo la
// disposición, cuándo y por qué) para no tener que agregar columnas
// nuevas solo para esto. No toca el veredicto Aceptado/Rechazado
// calculado por la fórmula de AQL — ese ya quedó guardado en el muestreo
// "Final" correspondiente y no se pierde.
function cambiarTratamientoLote({ id_lote, analista, motivo, tratamiento }) {
  return getDb().run(
    `UPDATE iso_lotes
     SET estado_final = ?, cierre_tipo = 'manual', cerrado_por = ?, cierre_motivo = ?, fecha_cierre = datetime('now','localtime')
     WHERE id_lote = ? AND estado_final = 'Rechazado'`,
    [tratamiento, analista, motivo || null, id_lote]
  );
}

// Cierra en bloque todo lote (de cualquier módulo) que siga "Pendiente" y no
// haya tenido ningún muestreo en los últimos `dias` días (usando la fecha
// del muestreo más reciente, o la fecha de creación del lote si nunca tuvo
// ninguno). Se corre sola, periódicamente, desde app_circuitos.js — nadie
// tiene que acordarse de cerrar nada a mano para que la lista de pendientes
// no crezca indefinidamente.
async function cerrarLotesInactivos(dias) {
  const db = getDb();
  const inactivos = await db.all(
    `SELECT l.id_lote
     FROM iso_lotes l
     LEFT JOIN iso_muestreos m ON m.id_lote = l.id_lote
     WHERE l.estado_final = 'Pendiente'
     GROUP BY l.id_lote
     HAVING COALESCE(MAX(m.fecha_hora), l.fecha_creacion) <= datetime('now', 'localtime', ?)`,
    [`-${parseInt(dias, 10)} days`]
  );
  for (const { id_lote } of inactivos) {
    await db.run(
      `UPDATE iso_lotes
       SET estado_final = 'Cerrado_sin_auditoria', cierre_tipo = 'automatico',
           cierre_motivo = ?, fecha_cierre = datetime('now','localtime')
       WHERE id_lote = ?`,
      [`Sin actividad de muestreo por más de ${dias} día(s).`, id_lote]
    );
  }
  return inactivos.length;
}

// El cambio de plan queda registrado en registro_cambios (lo hace la ruta
// que llama a esta función, routes/iso2859.js, que es quien tiene a la
// mano el usuario logueado) — antes también se guardaba aparte en
// iso_historial_planes, tabla que ya no existe (ver migración #9 en
// db/init.js), para no tener el mismo dato en dos lugares.
// MIGRACIÓN #58: el tipo de inspección (Normal/Reforzada/Reducida) se
// guarda en la referencia y es el que usa el cálculo de ahí en adelante,
// para lotes de proveedor y de producción. Los lotes pendientes de esa
// referencia también lo toman.
async function cambiarPlan({ referencia, plan_nuevo, justificacion, analista }) {
  const db = getDb();
  const planAnterior = (await planDeReferencia(referencia)).tipoInspeccion;
  // MIGRACIÓN #92: el tipo de inspección se guarda en la tabla única.
  const clave = claveReferencia(referencia);
  await db.run(`UPDATE maestro_items SET tipo_inspeccion = ? WHERE clave = ?`, [plan_nuevo, clave]);
  invalidarCacheReferencias();
  invalidarCacheTablaUnica();
  await db.run(`UPDATE iso_lotes SET plan_actual = ? WHERE (referencia = ? OR UPPER(TRIM(referencia)) = ?) AND estado_final = 'Pendiente'`, [plan_nuevo, referencia, clave]);
  return { plan_anterior: planAnterior, plan_nuevo };
}

// Historial con las columnas del formato de Julio: un renglón por muestreo
// con los datos de su lote. Para muestreos viejos (antes de la MIGRACIÓN
// #58) las columnas del plan quedan vacías y los no conformes y la
// criticidad se calculan de los defectos registrados.
function listarMuestreosHistorial(f = {}) {
  const cond = ['1=1'];
  const params = [];
  if (f.modulo === 'Recepcion' || f.modulo === 'Produccion') { cond.push('l.modulo = ?'); params.push(f.modulo); }
  if (f.tipo) { cond.push('m.tipo = ?'); params.push(f.tipo); }
  if (f.desde) { cond.push('date(m.fecha_hora) >= ?'); params.push(f.desde); }
  if (f.hasta) { cond.push('date(m.fecha_hora) <= ?'); params.push(f.hasta); }
  if (f.q) { cond.push('(l.id_lote LIKE ? OR l.referencia LIKE ? OR l.proveedor LIKE ?)'); params.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`); }
  const lim = Math.min(2000, Math.max(1, parseInt(f.limit, 10) || 1000));
  return getDb().all(
    `SELECT m.id_muestreo, m.fecha_hora, m.analista, m.tipo, m.cantidad_muestreada, m.decision, m.observaciones,
            m.turno, m.area, m.operario, m.piezas_reclasificadas, m.piezas_reparadas, m.piezas_rechazadas,
            m.plan_muestreo, m.tipo_inspeccion, m.nivel_inspeccion, m.letra, m.muestra_tabla,
            m.nca_criticos, m.nca_mayores, m.nca_menores, m.ac_critico, m.re_critico, m.ac_mayor, m.re_mayor, m.ac_menor, m.re_menor,
            COALESCE(m.no_conformes, (SELECT SUM(de.cantidad) FROM iso_defectos_encontrados de WHERE de.id_muestreo = m.id_muestreo), 0) AS no_conformes,
            COALESCE(m.criticidad, (
              SELECT CASE
                WHEN SUM(CASE WHEN td.severidad = 'Crítico' THEN 1 ELSE 0 END) > 0 THEN 'Crítico'
                WHEN SUM(CASE WHEN td.severidad = 'Mayor' THEN 1 ELSE 0 END) > 0 THEN 'Mayor'
                WHEN COUNT(*) > 0 THEN 'Menor' END
              FROM iso_defectos_encontrados de JOIN iso_tipificacion_defectos td ON td.codigo = de.codigo_defecto
              WHERE de.id_muestreo = m.id_muestreo)) AS criticidad,
            l.id_lote, l.referencia, l.modulo, COALESCE(m.cantidad_lote, l.cantidad_total) AS cantidad_total, l.proveedor, l.oc_factura, l.maquina, l.estado_final, l.plan_actual,
            l.cierre_motivo
     FROM iso_muestreos m JOIN iso_lotes l ON l.id_lote = m.id_lote
     WHERE ${cond.join(' AND ')}
     ORDER BY m.fecha_hora DESC, m.id_muestreo DESC
     LIMIT ?`,
    [...params, lim]
  );
}

// ======================== REVISIONES ========================
// Consecutivo con formato INS-MMYY-NNN. Igual que en la app original: se
// calcula leyendo el máximo existente del mes, sin un contador dedicado —
// aceptable aquí porque las revisiones se crean una a la vez desde el
// formulario, nunca en paralelo por la misma persona.
async function generarConsecutivoRevision() {
  const db = getDb();
  const mes = new Date().getMonth() + 1;
  const anio = new Date().getFullYear().toString().slice(-2);
  const prefijo = `INS-${String(mes).padStart(2, '0')}${anio}`;
  const row = await db.get(
    `SELECT numero_revision FROM iso_revisiones WHERE numero_revision LIKE ? ORDER BY id_revision DESC LIMIT 1`,
    [`${prefijo}-%`]
  );
  let num = 1;
  if (row) {
    const partes = row.numero_revision.split('-');
    num = parseInt(partes[2], 10) + 1;
  }
  return `${prefijo}-${String(num).padStart(3, '0')}`;
}

async function crearRevision({ referencia, cantidad_programada, maquina }) {
  const db = getDb();
  const numero = await generarConsecutivoRevision();
  const result = await db.run(
    `INSERT INTO iso_revisiones (numero_revision, referencia, cantidad_programada, maquina) VALUES (?, ?, ?, ?)`,
    [numero, referencia, cantidad_programada, maquina || null]
  );
  return { id_revision: result.lastID, numero_revision: numero };
}

function listarRevisiones() {
  return getDb().all(`SELECT * FROM iso_revisiones ORDER BY fecha_inicio DESC LIMIT 50`);
}

async function obtenerRevisionPorId(id) {
  const db = getDb();
  const rev = await db.get(`SELECT * FROM iso_revisiones WHERE id_revision = ?`, [id]);
  if (!rev) return null;
  const lotes = await db.all(`SELECT * FROM iso_lotes WHERE id_revision = ?`, [id]);
  const muestreos = await db.all(
    `SELECT m.*, l.id_lote FROM iso_muestreos m JOIN iso_lotes l ON m.id_lote = l.id_lote WHERE l.id_revision = ? ORDER BY m.fecha_hora`,
    [id]
  );
  return { ...rev, lotes, muestreos };
}

// ======================== REPORTES ========================
// Última auditoría final de un lote (la que lleva el tratamiento).
async function ultimoMuestreoFinal(idLote) {
  const r = await getDb().get(`SELECT MAX(id_muestreo) AS id FROM iso_muestreos WHERE id_lote = ? AND tipo = 'Final'`, [idLote]);
  return r && r.id ? r.id : null;
}

function obtenerMuestreoConLote(id) {
  return getDb().get(
    `SELECT m.*, l.referencia, l.cantidad_total, l.modulo, l.proveedor, l.maquina,
            l.estado_final, l.cierre_motivo,
            (SELECT MAX(u.id_muestreo) FROM iso_muestreos u WHERE u.id_lote = m.id_lote AND u.tipo = 'Final') AS ultimo_final_id
     FROM iso_muestreos m JOIN iso_lotes l ON m.id_lote = l.id_lote
     WHERE m.id_muestreo = ?`,
    [id]
  );
}

function obtenerDefectosDeMuestreo(id) {
  return getDb().all(
    `SELECT de.*, td.descripcion, td.severidad
     FROM iso_defectos_encontrados de JOIN iso_tipificacion_defectos td ON de.codigo_defecto = td.codigo
     WHERE de.id_muestreo = ?`,
    [id]
  );
}

function obtenerLotesPorReferencia(referencia) {
  return getDb().all(`SELECT * FROM iso_lotes WHERE referencia = ? ORDER BY fecha_creacion DESC`, [referencia]);
}

// Usado por el reporte "Trazabilidad por Referencia": Julio pidió que en vez
// de listar un resumen por LOTE (una fila por lote, sin importar cuántos
// muestreos tuviera adentro), se listen TODOS los muestreos hechos a esa
// referencia sin importar en qué lote quedaron, mostrando a cuál lote
// pertenece cada uno. Antes, un lote con 3 muestreos aparecía como una sola
// fila en el reporte por referencia, y solo se veían los 3 por separado
// entrando al informe de ese lote puntual.
function obtenerMuestreosPorReferencia(referencia) {
  return getDb().all(
    `SELECT m.*
     FROM iso_muestreos m
     JOIN iso_lotes l ON m.id_lote = l.id_lote
     WHERE l.referencia = ?
     ORDER BY m.fecha_hora DESC`,
    [referencia]
  );
}

// ======================== MODO CONSULTA — COMANDOS FIJOS (Roadmap Bot WhatsApp) ========================
// Julio pidió comandos simples sin tener que escribir una referencia
// ("ultimos muestreos realizados", "ultimos muestreos rechazados") —
// mismo join que dashboardBitacora (arriba), pero sin restringir al módulo
// Producción y con el límite como parámetro. "Rechazado" es la decisión del
// MUESTREO (m.decision), no el estado_final del lote — ver iso_muestreos:
// decision puede ser 'Aceptado', 'Rechazado' o 'Alerta' (esta última solo
// aplica a muestreos "En_Proceso", ver contarAlertasEnProceso).
// "orden" (Roadmap Bot WhatsApp, punto 8 — hallazgo real con Julio, 28/08):
// por defecto trae los N muestreos MÁS RECIENTES (DESC). Julio preguntó
// "cuál fue el PRIMER muestreo que se hizo" y el bot le devolvió el más
// reciente igual — porque antes no existía forma de pedir "los más
// antiguos primero". orden='antiguo' invierte a ASC para cubrir justo ese
// caso ("primero", "más antiguo"); cualquier otro valor (o ninguno) se
// queda con el comportamiento de siempre (DESC).
function consultarUltimosMuestreos(n, { soloRechazados, orden } = {}) {
  const filtroDecision = soloRechazados ? "AND m.decision = 'Rechazado'" : '';
  const direccion = orden === 'antiguo' ? 'ASC' : 'DESC';
  return getDb().all(
    `SELECT m.fecha_hora, m.tipo, m.analista, m.decision, m.cantidad_muestreada, m.observaciones,
            l.id_lote, l.referencia, l.modulo
     FROM iso_muestreos m
     JOIN iso_lotes l ON m.id_lote = l.id_lote
     WHERE 1=1 ${filtroDecision}
     ORDER BY m.fecha_hora ${direccion} LIMIT ?`,
    [n]
  );
}

module.exports = {
  listarAreas,
  buscarReferencias,
  buscarReferenciasSql,
  invalidarCacheReferencias,
  sincronizarMaestroCadaMinuto,
  buscarReferenciasConMuestreos,
  buscarLotesConMuestreos,
  buscarDefectos,
  obtenerPlanPorProducto,
  obtenerPlanActualPorReferencia,
  sincronizarMaestro,
  planDeReferencia,
  listarMuestreosHistorial,
  dashboardGeneral,
  ultimoMuestreoFinal,
  upsertLote,
  buscarLotes,
  obtenerLotePorId,
  listarLotes,
  dashboardResumen,
  dashboardTendencias,
  dashboardDefectosArea,
  dashboardBitacora,
  dashboardLotesActivos,
  obtenerSeveridadesDefectos,
  crearMuestreo,
  contarAlertasEnProceso,
  actualizarEstadoFinalLote,
  cerrarLoteManual,
  cambiarTratamientoLote,
  cerrarLotesInactivos,
  cambiarPlan,
  crearRevision,
  listarRevisiones,
  obtenerRevisionPorId,
  obtenerMuestreoConLote,
  obtenerDefectosDeMuestreo,
  obtenerLotesPorReferencia,
  obtenerMuestreosPorReferencia,
  consultarUltimosMuestreos,
  listarDefectosCatalogo,
  crearDefectoCatalogo,
  actualizarDefectoCatalogo,
  eliminarDefectoCatalogo,
  contarUsosDeDefecto,
  listarAreasCatalogo,
  crearAreaCatalogo,
  actualizarAreaCatalogo,
  eliminarAreaCatalogo,
  contarUsosDeArea,
  listarPlanesCatalogo,
  crearPlanCatalogo,
  actualizarPlanCatalogo,
  eliminarPlanCatalogo,
  contarUsosDePlan,
};
