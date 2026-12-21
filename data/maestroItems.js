// ======================== TABLA ÚNICA DE REFERENCIAS (MIGRACIÓN #65) ========================
// Pedido por Julio (27/11/2026): una sola tabla de referencias para toda la
// aplicación (maestro_items).
// MIGRACIÓN #109 (18/12/2026, pedido por Julio): ya se cargaron todas las
// referencias del ERP; la carga del CSV del ERP se quitó. Las referencias
// nuevas se agregan y se editan a mano en Gestión -> Referencias (permiso
// 'maestro.editar'). Una referencia no se borra: se deja inactiva
// (activa = 0), porque puede haber registros viejos que la usan.
//
// Origen de cada referencia:
//   ERP            -> existe en el ERP (normalmente con su f120_id).
//   PENDIENTE_ERP  -> la usa la app pero todavía no existe en el ERP. Cuando
//                     se crea en el ERP se edita y pasa a ERP (misma fila).
//   BASE           -> base sin color (p. ej. un molde que sirve para todos los colores).
//
// MIGRACIÓN #92 (09/12/2026, pedido por Julio): es la ÚNICA tabla de
// referencias. Lo que antes vivía aparte en iso_referencias (Muestreo ISO
// 2859) está aquí:
//   plan_muestreo    -> plan de iso_planes_muestreo ('General' por defecto).
//   tipo_inspeccion  -> Normal / Reforzada / Reducida ('Normal' por defecto).
//   muestreo_estado  -> 'Activo' (se ofrece en Muestreo), 'Inactivo' (no) o
//                       vacío (no participa: bases e inactivas viejas).
// Las referencias nuevas del ERP entran con General, Normal y Activo.
const { getDb, enTransaccion } = require('../db/connection');

function limpiar(texto) {
  return String(texto == null ? '' : texto).trim().replace(/\s+/g, ' ');
}
function claveDe(referencia) {
  return limpiar(referencia).toUpperCase();
}

// La búsqueda de referencias de Muestreo guarda su propia copia en memoria
// (data/iso2859.js); se limpia cuando aquí cambia algo. Se pide al momento
// porque data/iso2859.js también usa este archivo.
function invalidarMuestreo() {
  try { require('./iso2859').invalidarCacheReferencias(); } catch (e) { /* sin Muestreo */ }
}

async function resumen() {
  const db = getDb();
  const filas = await db.all('SELECT origen, activa, COUNT(*) AS n FROM maestro_items GROUP BY origen, activa');
  const c = { erp: 0, erpInactivas: 0, pendientes: 0, bases: 0, total: 0 };
  for (const f of filas) {
    const n = Number(f.n);
    c.total += n;
    if (f.origen === 'ERP') { if (Number(f.activa)) c.erp += n; else c.erpInactivas += n; }
    else if (f.origen === 'PENDIENTE_ERP') c.pendientes += n;
    else if (f.origen === 'BASE') c.bases += n;
  }
  return c;
}

const ORIGENES = ['ERP', 'PENDIENTE_ERP', 'BASE'];

// ---------------------------------------------------------------- búsqueda
// Rendimiento (02/12/2026, pedido por Julio): la búsqueda de abajo (la usan
// Novedades, SNC, Liberación, Gestión -> Referencias y las sugerencias de
// Referencias/Metrología) recorría dos veces las ~21.700 filas en cada letra
// (contar + traer), con la base en la NAS. Ahora la tabla se guarda en
// memoria y se filtra aquí con las mismas reglas que la consulta SQL: LIKE
// sin distinguir mayúsculas solo en A-Z, el mismo orden, total y paginación.
// La copia se recarga cada 60 s (mientras tanto se usa la anterior) y de
// inmediato después de agregar o editar una referencia. Solo crear, editar,
// actualizarMuestreo, el cambio de plan de Muestreo (data/iso2859.js,
// cambiarPlan) y las migraciones al arrancar escriben en maestro_items;
// todas limpian esta copia.
const BUSQUEDA_TTL_MS = 60 * 1000;
let cacheBusqueda = null, cacheCargadoEn = 0, cacheCargando = null, cacheVersion = 0;
const minAscii = (v) => String(v).replace(/[A-Z]/g, c => c.toLowerCase());

function invalidarCacheBusqueda() {
  cacheVersion++;
  cacheBusqueda = null;
}

function recargarCacheBusqueda() {
  if (!cacheCargando) {
    const version = cacheVersion;
    const base = 'SELECT id, referencia, clave, f120_id, descripcion, tipo, unidad, origen, activa, modulos';
    // Si la MIGRACIÓN #92 no alcanzó a correr, las columnas de Muestreo no
    // existen: la búsqueda sigue funcionando sin ellas.
    cacheCargando = getDb().all(base + ', plan_muestreo, tipo_inspeccion, muestreo_estado, tipo_circuito, linea_base FROM maestro_items')
      .catch((e) => (/no such column/i.test(e.message) ? getDb().all(base + ' FROM maestro_items') : Promise.reject(e))
    ).then((filas) => {
      const lista = filas.map(f => ({
        fila: { id: f.id, referencia: f.referencia, f120_id: f.f120_id, descripcion: f.descripcion, tipo: f.tipo, unidad: f.unidad, origen: f.origen, activa: f.activa, modulos: f.modulos,
          plan_muestreo: f.plan_muestreo || 'General', tipo_inspeccion: f.tipo_inspeccion || 'Normal', muestreo_estado: f.muestreo_estado || null,
          tipo_circuito: f.tipo_circuito || null, linea_base: f.linea_base || null },
        plan: f.plan_muestreo || 'General', tipoInsp: f.tipo_inspeccion || 'Normal', muestreo: f.muestreo_estado || null,
        claveMin: f.clave == null ? null : minAscii(f.clave),
        descMin: f.descripcion == null ? null : minAscii(f.descripcion),
        f120: f.f120_id == null ? null : String(f.f120_id),
        origen: f.origen, activa: Number(f.activa), referencia: f.referencia,
      }));
      // Mismo orden que ORDER BY referencia (comparación binaria).
      lista.sort((a, b) => {
        const x = a.referencia, y = b.referencia;
        if (x === y) return 0;
        if (x == null) return -1;
        if (y == null) return 1;
        return x < y ? -1 : 1;
      });
      if (version === cacheVersion) { cacheBusqueda = lista; cacheCargadoEn = Date.now(); }
      return lista;
    }).finally(() => { cacheCargando = null; });
  }
  return cacheCargando;
}

async function listaBusqueda() {
  if (!cacheBusqueda) return recargarCacheBusqueda();
  if (Date.now() - cacheCargadoEn > BUSQUEDA_TTL_MS) {
    recargarCacheBusqueda().catch(e => console.error('⚠️ No se pudo recargar la tabla única en memoria:', e.message));
  }
  return cacheBusqueda;
}

// MIGRACIÓN #92: filtros de Muestreo. plan (nombre del plan), tipo
// (Normal/Reforzada/Reducida) y muestreo ('Activo', 'Inactivo' o 'ninguno'
// = no participa).
const TIPOS_INSPECCION = ['Normal', 'Reforzada', 'Reducida'];
function coincideMuestreo(it, { plan, tipo, muestreo } = {}) {
  if (plan && it.plan !== plan) return false;
  if (tipo && it.tipoInsp !== tipo) return false;
  if (muestreo === 'Activo' && it.muestreo !== 'Activo') return false;
  if (muestreo === 'Inactivo' && it.muestreo !== 'Inactivo') return false;
  if (muestreo === 'ninguno' && it.muestreo !== null) return false;
  return true;
}

async function filtrarLista(opciones = {}) {
  const { q, origen, estado } = opciones;
  const escrito = limpiar(q);
  const texto = escrito.toUpperCase();
  const pClave = minAscii(texto);
  const pDesc = [...new Set([escrito, escrito.toLowerCase(), texto].map(minAscii))];
  const lista = await listaBusqueda();
  const coinciden = [];
  for (const it of lista) {
    if (ORIGENES.includes(origen) && it.origen !== origen) continue;
    if (origen === 'USABLES' && it.origen !== 'ERP' && it.origen !== 'PENDIENTE_ERP') continue;
    if (estado === 'activas' && it.activa !== 1) continue;
    if (estado === 'inactivas' && it.activa !== 0) continue;
    if (texto) {
      const ok = (it.claveMin !== null && it.claveMin.includes(pClave))
        || (it.descMin !== null && pDesc.some(p => it.descMin.includes(p)))
        || (it.f120 !== null && it.f120 === escrito);
      if (!ok) continue;
    }
    if (!coincideMuestreo(it, opciones)) continue;
    coinciden.push(it);
  }
  return coinciden;
}

async function buscar(opciones = {}) {
  const { q, limite = 100, desde = 0 } = opciones;
  // % y _ son comodines en LIKE: en esos casos raros se usa la consulta.
  if (/[%_]/.test(limpiar(q))) return buscarSql(opciones);
  const coinciden = await filtrarLista(opciones);
  const lim = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);
  const off = Math.max(parseInt(desde, 10) || 0, 0);
  return { total: coinciden.length, filas: coinciden.slice(off, off + lim).map(it => ({ ...it.fila })) };
}

// Consulta original (se usa con % o _ en el texto y para comparar en pruebas).
async function buscarSql({ q, origen, estado, plan, tipo, muestreo, limite = 100, desde = 0 } = {}) {
  const db = getDb();
  const cond = [], params = [];
  // SQLite solo pasa a mayúsculas las letras sin tilde (la ñ y las vocales
  // con tilde no), así que la descripción se busca como se escribió, en
  // minúsculas y en mayúsculas. LIKE ya ignora mayúsculas en lo demás.
  const escrito = limpiar(q);
  const texto = escrito.toUpperCase();
  if (texto) {
    cond.push('(clave LIKE ? OR descripcion LIKE ? OR descripcion LIKE ? OR descripcion LIKE ? OR f120_id = ?)');
    params.push(`%${texto}%`, `%${escrito}%`, `%${escrito.toLowerCase()}%`, `%${texto}%`, escrito);
  }
  if (ORIGENES.includes(origen)) { cond.push('origen = ?'); params.push(origen); }
  // 30/11/2026: lo que se ofrece en las pantallas (Caja roja, SNC, Liberación):
  // las del ERP y las pendientes de crear en el ERP (las bases no).
  if (origen === 'USABLES') cond.push("origen IN ('ERP', 'PENDIENTE_ERP')");
  if (estado === 'activas') cond.push('activa = 1');
  if (estado === 'inactivas') cond.push('activa = 0');
  if (plan) { cond.push("COALESCE(plan_muestreo, 'General') = ?"); params.push(plan); }
  if (tipo) { cond.push("COALESCE(tipo_inspeccion, 'Normal') = ?"); params.push(tipo); }
  if (muestreo === 'Activo' || muestreo === 'Inactivo') { cond.push('muestreo_estado = ?'); params.push(muestreo); }
  if (muestreo === 'ninguno') cond.push('muestreo_estado IS NULL');
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const lim = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);
  const off = Math.max(parseInt(desde, 10) || 0, 0);
  const total = await db.get(`SELECT COUNT(*) AS n FROM maestro_items ${where}`, params);
  const filas = await db.all(
    `SELECT id, referencia, f120_id, descripcion, tipo, unidad, origen, activa, modulos, tipo_circuito, linea_base,
            COALESCE(plan_muestreo, 'General') AS plan_muestreo, COALESCE(tipo_inspeccion, 'Normal') AS tipo_inspeccion, muestreo_estado
     FROM maestro_items ${where}
     ORDER BY referencia LIMIT ${lim} OFFSET ${off}`, params);
  return { total: Number(total.n), filas };
}

// MIGRACIÓN #92: cambio en bloque del plan de muestreo, el tipo de
// inspección o el estado en Muestreo, a una lista de ids o a todas las que
// cumplan el filtro de la búsqueda. cambios: { plan_muestreo,
// tipo_inspeccion, muestreo_estado } (ya validados en la ruta). Devuelve
// cuántas cambiaron.
async function actualizarMuestreo({ ids, filtro, cambios }) {
  const sets = [], valores = [];
  if (cambios.plan_muestreo) { sets.push('plan_muestreo = ?'); valores.push(cambios.plan_muestreo); }
  if (cambios.tipo_inspeccion) { sets.push('tipo_inspeccion = ?'); valores.push(cambios.tipo_inspeccion); }
  if (cambios.muestreo_estado) { sets.push('muestreo_estado = ?'); valores.push(cambios.muestreo_estado); }
  if (!sets.length) return 0;
  let lista = Array.isArray(ids) ? ids.map(Number).filter(n => Number.isInteger(n) && n > 0) : null;
  if (!lista) {
    if (/[%_]/.test(limpiar(filtro && filtro.q))) { const e = new Error('Para aplicar a todo el filtro, busca sin % ni _.'); e.status = 400; throw e; }
    lista = (await filtrarLista(filtro || {})).map(it => Number(it.fila.id));
  }
  if (!lista.length) return 0;
  const total = await enTransaccion(async (db) => {
    let n = 0;
    for (let i = 0; i < lista.length; i += 500) {
      const parte = lista.slice(i, i + 500);
      const r = await db.run(`UPDATE maestro_items SET ${sets.join(', ')} WHERE id IN (${parte.map(() => '?').join(',')})`, [...valores, ...parte]);
      n += (r && r.changes) || 0;
    }
    return n;
  });
  invalidarCacheBusqueda();
  invalidarMuestreo();
  return total;
}

// ---------------------------------------------------------------- agregar / editar a mano
// MIGRACIÓN #109 (18/12/2026, pedido por Julio): reemplaza la carga del CSV
// del ERP. La referencia (el nombre) no se cambia al editar: los registros
// viejos de toda la app la tienen escrita. Devuelven la fila guardada; los
// errores de datos salen con status 400.
const LARGOS = { referencia: 100, f120_id: 30, descripcion: 300, tipo: 60, unidad: 30, tipo_circuito: 30, linea_base: 30 };
function errorDatos(mensaje) { const e = new Error(mensaje); e.status = 400; return e; }
function campoTexto(valor, nombre) {
  const t = limpiar(valor);
  const etiqueta = { f120_id: 'ID del ERP', tipo_circuito: 'tipo de circuito', linea_base: 'línea base' }[nombre] || nombre;
  if (t.length > LARGOS[nombre]) throw errorDatos(`El campo ${etiqueta} es muy largo (máximo ${LARGOS[nombre]} caracteres).`);
  return t || null;
}
async function idErpLibre(db, f120, idPropio) {
  if (!f120) return;
  const otra = await db.get('SELECT referencia FROM maestro_items WHERE f120_id = ? AND id <> ?', [f120, idPropio || 0]);
  if (otra) throw errorDatos(`El ID del ERP ${f120} ya lo tiene la referencia ${otra.referencia}.`);
}

async function crear(datos = {}) {
  const referencia = campoTexto(datos.referencia, 'referencia');
  if (!referencia) throw errorDatos('Escribe la referencia.');
  const origen = ORIGENES.includes(datos.origen) ? datos.origen : 'ERP';
  const f120 = campoTexto(datos.f120_id, 'f120_id');
  const fila = await enTransaccion(async (db) => {
    const clave = claveDe(referencia);
    const ya = await db.get('SELECT referencia, activa FROM maestro_items WHERE clave = ?', [clave]);
    if (ya) throw errorDatos(`La referencia ${ya.referencia} ya existe${Number(ya.activa) ? '' : ' (está inactiva: búscala y edítala para activarla)'}.`);
    await idErpLibre(db, f120);
    const ahora = new Date().toISOString();
    const r = await db.run(
      `INSERT INTO maestro_items (referencia, clave, f120_id, descripcion, tipo, unidad, origen, activa,
         plan_muestreo, tipo_inspeccion, muestreo_estado, tipo_circuito, linea_base, creado_en, actualizado_en)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'General', 'Normal', ?, ?, ?, ?, ?)`,
      [referencia, clave, f120, campoTexto(datos.descripcion, 'descripcion'), campoTexto(datos.tipo, 'tipo'),
       campoTexto(datos.unidad, 'unidad'), origen, origen === 'BASE' ? null : 'Activo',
       campoTexto(datos.tipo_circuito, 'tipo_circuito'), campoTexto(datos.linea_base, 'linea_base'), ahora, ahora]);
    return db.get('SELECT * FROM maestro_items WHERE id = ?', [r.lastID]);
  });
  invalidarCacheBusqueda();
  invalidarMuestreo();
  return fila;
}

// Cambia solo los campos que llegan (f120_id, descripcion, tipo, unidad,
// tipo_circuito, linea_base, origen, activa). MIGRACIÓN #110: tipo de
// circuito y línea base vienen de la antigua referencias_pt. Devuelve { antes, despues } para la auditoría.
async function editar(id, datos = {}) {
  const r = await enTransaccion(async (db) => {
    const antes = await db.get('SELECT * FROM maestro_items WHERE id = ?', [Number(id) || 0]);
    if (!antes) { const e = new Error('La referencia no existe.'); e.status = 404; throw e; }
    const sets = [], valores = [];
    for (const campo of ['f120_id', 'descripcion', 'tipo', 'unidad', 'tipo_circuito', 'linea_base']) {
      if (datos[campo] === undefined) continue;
      sets.push(`${campo} = ?`); valores.push(campoTexto(datos[campo], campo));
    }
    if (datos.f120_id !== undefined) await idErpLibre(db, campoTexto(datos.f120_id, 'f120_id'), antes.id);
    if (datos.origen !== undefined) {
      if (!ORIGENES.includes(datos.origen)) throw errorDatos('Origen inválido.');
      sets.push('origen = ?'); valores.push(datos.origen);
    }
    if (datos.activa !== undefined) { sets.push('activa = ?'); valores.push(datos.activa ? 1 : 0); }
    if (!sets.length) throw errorDatos('No hay cambios para guardar.');
    sets.push('actualizado_en = ?'); valores.push(new Date().toISOString());
    await db.run(`UPDATE maestro_items SET ${sets.join(', ')} WHERE id = ?`, [...valores, antes.id]);
    const despues = await db.get('SELECT * FROM maestro_items WHERE id = ?', [antes.id]);
    return { antes, despues };
  });
  invalidarCacheBusqueda();
  invalidarMuestreo();
  return r;
}

function listarPendientes() {
  return getDb().all("SELECT referencia, modulos FROM maestro_items WHERE origen = 'PENDIENTE_ERP' AND activa = 1 ORDER BY referencia");
}

// Borrar una referencia (18/12/2026, pedido por Julio: se puede borrar
// siempre, con el mismo permiso de editar). Los registros que la tenían
// enlazada (maestro_id) no se borran: conservan el nombre escrito y quedan
// sin enlace.
// 19/12/2026: se agregan las tablas enlazadas por la MIGRACIÓN #111 (lotes
// de Muestreo y de Valores, recomendaciones, hallazgos de inspección) y la
// tabla de lotes de producción (#113); sin ellas no se podía borrar una
// referencia que estuviera enlazada ahí.
const TABLAS_ENLACE = [
  ['Referencias', 'circuitos SMD'],
  ['garantias', 'garantías'],
  ['moldes_referencias', 'referencias de moldes'],
  ['caja_roja_registros', 'registros de caja roja'],
  ['liberaciones_productos', 'productos liberados'],
  ['snc', 'salidas no conformes'],
  ['novedades', 'novedades'],
  ['iso_lotes', 'lotes de Muestreos ISO'],
  ['valores_muestreo_lotes', 'lotes de Valores y Cableado'],
  ['recomendaciones', 'recomendaciones'],
  ['inspecciones_hallazgos', 'hallazgos de inspección'],
  ['produccion_lotes', 'lotes de producción'],
];
async function usosDe(id, db = getDb()) {
  const item = await db.get('SELECT * FROM maestro_items WHERE id = ?', [Number(id) || 0]);
  if (!item) { const e = new Error('La referencia no existe.'); e.status = 404; throw e; }
  const usos = [];
  for (const [tabla, nombre] of TABLAS_ENLACE) {
    try {
      const f = await db.get(`SELECT COUNT(*) AS n FROM ${tabla} WHERE maestro_id = ?`, [item.id]);
      const n = Number(f && f.n) || 0;
      if (n) usos.push({ tabla, nombre, n });
    } catch (e) { /* tabla o columna que no existe en esta base */ }
  }
  let lotes = 0;
  try {
    const f = await db.get('SELECT COUNT(*) AS n FROM iso_lotes WHERE UPPER(TRIM(referencia)) = ?', [item.clave]);
    lotes = Number(f && f.n) || 0;
  } catch (e) { /* sin Muestreo */ }
  return { item, usos, lotes };
}

async function borrar(id) {
  const { usos } = await usosDe(id);
  const r = await enTransaccion(async (db) => {
    const actual = await usosDe(id, db);
    for (const u of usos) await db.run(`UPDATE ${u.tabla} SET maestro_id = NULL WHERE maestro_id = ?`, [actual.item.id]);
    await db.run('DELETE FROM maestro_items WHERE id = ?', [actual.item.id]);
    return actual;
  });
  invalidarCacheBusqueda();
  invalidarMuestreo();
  return r;
}

module.exports = { crear, editar, usosDe, borrar, resumen, buscar, buscarSql, invalidarCacheBusqueda, listarPendientes, claveDe, actualizarMuestreo, TIPOS_INSPECCION };
