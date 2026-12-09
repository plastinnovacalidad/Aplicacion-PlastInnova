// ======================== TABLA ÚNICA DE REFERENCIAS (MIGRACIÓN #65) ========================
// Pedido por Julio (27/11/2026): una sola tabla de referencias para toda la
// aplicación (maestro_items). Las referencias del ERP llegan con el CSV que
// Julio exporta a mano del ERP y carga en Gestión -> Referencias.
//
// Origen de cada referencia:
//   ERP            -> viene del CSV del ERP (tiene f120_id).
//   PENDIENTE_ERP  -> la usa la app pero todavía no existe en el ERP. Cuando
//                     llega en un CSV nuevo, pasa sola a ERP (misma fila, mismo id).
//   BASE           -> base sin color (p. ej. un molde que sirve para todos los colores).
//
// Una referencia del ERP que deja de venir en el CSV NO se borra: queda
// inactiva (activa = 0), porque puede haber registros viejos que la usan.
const { getDb, enTransaccion } = require('../db/connection');

const COLUMNAS = {
  id: 'f120_id',
  referencia: 'f120_referencia',
  descripcion: 'f120_descripcion',
  tipo: 'f120_id_tipo_inv_serv',
  unidad: 'f120_id_unidad_inventario',
};
const MAX_EJEMPLOS = 40;

function limpiar(texto) {
  return String(texto == null ? '' : texto).trim().replace(/\s+/g, ' ');
}
function claveDe(referencia) {
  return limpiar(referencia).toUpperCase();
}

// Separa una línea de CSV respetando comillas ("a, b" es un solo campo).
function partirLinea(linea, sep) {
  const campos = [];
  let actual = '', comillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (c === '"') {
      if (comillas && linea[i + 1] === '"') { actual += '"'; i++; } else comillas = !comillas;
    } else if (c === sep && !comillas) {
      campos.push(actual); actual = '';
    } else actual += c;
  }
  campos.push(actual);
  return campos;
}

// Lee el CSV tal como sale del ERP. Devuelve { items } o { error }.
function interpretarCsv(texto) {
  const lineas = String(texto || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (lineas.length < 2) return { error: 'El archivo está vacío o no tiene filas.' };
  const sep = (lineas[0].split(';').length > lineas[0].split(',').length) ? ';' : ',';
  const enc = partirLinea(lineas[0], sep).map(h => h.trim().toLowerCase());
  const idx = {};
  for (const [k, col] of Object.entries(COLUMNAS)) idx[k] = enc.indexOf(col);
  const faltan = ['id', 'referencia', 'descripcion'].filter(k => idx[k] === -1).map(k => COLUMNAS[k]);
  if (faltan.length) return { error: `Al CSV le faltan las columnas: ${faltan.join(', ')}. Debe salir del ERP con f120_id, f120_referencia y f120_descripcion.` };

  const items = [];
  const porClave = new Map(), porId = new Map();
  const repetidas = [], idsRepetidos = [];
  let sinReferencia = 0, sinId = 0;
  for (let n = 1; n < lineas.length; n++) {
    const c = partirLinea(lineas[n], sep);
    const referencia = limpiar(c[idx.referencia]);
    if (!referencia) { sinReferencia++; continue; }
    const clave = claveDe(referencia);
    const f120 = limpiar(c[idx.id]);
    if (!f120) sinId++;
    if (porClave.has(clave)) { repetidas.push(`${referencia} (líneas ${porClave.get(clave)} y ${n + 1})`); continue; }
    if (f120 && porId.has(f120)) { idsRepetidos.push(`${f120} (líneas ${porId.get(f120)} y ${n + 1})`); continue; }
    porClave.set(clave, n + 1);
    if (f120) porId.set(f120, n + 1);
    items.push({
      f120_id: f120 || null,
      referencia,
      clave,
      descripcion: limpiar(c[idx.descripcion]) || null,
      tipo: idx.tipo >= 0 ? (limpiar(c[idx.tipo]) || null) : null,
      unidad: idx.unidad >= 0 ? (limpiar(c[idx.unidad]) || null) : null,
    });
  }
  if (repetidas.length) return { error: `El CSV trae ${repetidas.length} referencia(s) repetida(s): ${repetidas.slice(0, 5).join('; ')}${repetidas.length > 5 ? '…' : ''}` };
  if (idsRepetidos.length) return { error: `El CSV trae ${idsRepetidos.length} f120_id repetido(s): ${idsRepetidos.slice(0, 5).join('; ')}${idsRepetidos.length > 5 ? '…' : ''}` };
  if (sinId) return { error: `${sinId} fila(s) del CSV no tienen f120_id.` };
  if (!items.length) return { error: 'El CSV no trae ninguna referencia.' };
  return { items, sinReferencia };
}

// Compara el CSV con lo que hay en la tabla y arma el plan de cambios.
// No escribe nada.
async function planificar(items, db = getDb()) {
  const actuales = await db.all('SELECT id, referencia, clave, f120_id, descripcion, tipo, unidad, origen, activa FROM maestro_items');
  const porClave = new Map(actuales.map(a => [a.clave, a]));
  const porId = new Map(actuales.filter(a => a.f120_id).map(a => [String(a.f120_id), a]));
  const erpActivas = actuales.filter(a => a.origen === 'ERP' && a.activa).length;

  const plan = { nuevas: [], cambiadas: [], renombradas: [], reactivadas: [], llegan: [], inactivar: [], sinCambio: 0, conflictos: [] };
  const tocadas = new Set();
  for (const it of items) {
    // Primero por el ID del ERP (si el ERP le cambió el nombre a la
    // referencia, se conserva la misma fila); si no, por la referencia.
    let fila = porId.get(String(it.f120_id));
    if (fila && fila.clave !== it.clave) {
      const otra = porClave.get(it.clave);
      if (otra && otra.id !== fila.id) {
        plan.conflictos.push(`${it.referencia}: el ID ${it.f120_id} era de ${fila.referencia}, pero ${it.referencia} ya existe aparte`);
        continue;
      }
      tocadas.add(fila.id);
      plan.renombradas.push({ fila, it });
      continue;
    }
    if (!fila) fila = porClave.get(it.clave);
    if (!fila) { plan.nuevas.push(it); continue; }
    tocadas.add(fila.id);
    if (fila.origen !== 'ERP') { plan.llegan.push({ fila, it }); continue; }
    if (fila.f120_id && String(fila.f120_id) !== String(it.f120_id)) {
      plan.conflictos.push(`${it.referencia}: en la app tiene el ID ${fila.f120_id} y en el CSV el ${it.f120_id}`);
      continue;
    }
    const cambia = fila.referencia !== it.referencia || (fila.descripcion || null) !== it.descripcion ||
      (fila.tipo || null) !== it.tipo || (fila.unidad || null) !== it.unidad;
    if (!fila.activa) plan.reactivadas.push({ fila, it, cambia });
    else if (cambia) plan.cambiadas.push({ fila, it });
    else plan.sinCambio++;
  }
  for (const a of actuales) {
    if (a.origen === 'ERP' && a.activa && !tocadas.has(a.id)) plan.inactivar.push(a);
  }
  // Protección: un CSV con muchas menos referencias de las que hay
  // probablemente salió incompleto del ERP.
  if (erpActivas > 0 && items.length < erpActivas * 0.5) {
    plan.error = `El CSV trae ${items.length} referencias y hoy hay ${erpActivas} del ERP activas. Parece incompleto; revisa la exportación. No se guardó nada.`;
  }
  return plan;
}

function resumirPlan(plan, total) {
  const ej = (lista, fn) => lista.slice(0, MAX_EJEMPLOS).map(fn);
  return {
    total,
    nuevas: plan.nuevas.length,
    cambiadas: plan.cambiadas.length,
    renombradas: plan.renombradas.length,
    reactivadas: plan.reactivadas.length,
    pendientesQueLlegan: plan.llegan.length,
    inactivar: plan.inactivar.length,
    sinCambio: plan.sinCambio,
    conflictos: plan.conflictos,
    error: plan.error || null,
    ejemplos: {
      nuevas: ej(plan.nuevas, it => ({ referencia: it.referencia, descripcion: it.descripcion })),
      cambiadas: ej(plan.cambiadas, ({ fila, it }) => ({ referencia: it.referencia, antes: fila.descripcion, ahora: it.descripcion })),
      renombradas: ej(plan.renombradas, ({ fila, it }) => ({ antes: fila.referencia, ahora: it.referencia })),
      pendientesQueLlegan: ej(plan.llegan, ({ fila, it }) => ({ referencia: it.referencia, origen: fila.origen, descripcion: it.descripcion })),
      inactivar: ej(plan.inactivar, a => ({ referencia: a.referencia, descripcion: a.descripcion })),
    },
  };
}

async function previsualizar(items) {
  const plan = await planificar(items);
  return resumirPlan(plan, items.length);
}

// Aplica el CSV dentro de una transacción: o queda todo o no queda nada.
async function aplicar(items, usuario, archivo) {
  return enTransaccion(async (db) => {
    const plan = await planificar(items, db);
    if (plan.error) { const e = new Error(plan.error); e.status = 400; throw e; }
    if (plan.conflictos.length) { const e = new Error(`Hay ${plan.conflictos.length} conflicto(s) con el ID del ERP; revisa el resumen. No se guardó nada.`); e.status = 400; throw e; }
    const ahora = new Date().toISOString();
    const set = 'referencia = ?, clave = ?, f120_id = ?, descripcion = ?, tipo = ?, unidad = ?, origen = \'ERP\', activa = 1, actualizado_en = ?';
    const vals = (it) => [it.referencia, it.clave, it.f120_id, it.descripcion, it.tipo, it.unidad, ahora];
    for (const it of plan.nuevas) {
      await db.run(
        'INSERT INTO maestro_items (referencia, clave, f120_id, descripcion, tipo, unidad, origen, activa, creado_en, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, \'ERP\', 1, ?, ?)',
        [it.referencia, it.clave, it.f120_id, it.descripcion, it.tipo, it.unidad, ahora, ahora]
      );
    }
    for (const lista of [plan.cambiadas, plan.renombradas, plan.reactivadas, plan.llegan]) {
      for (const { fila, it } of lista) await db.run(`UPDATE maestro_items SET ${set} WHERE id = ?`, [...vals(it), fila.id]);
    }
    for (const a of plan.inactivar) await db.run('UPDATE maestro_items SET activa = 0, actualizado_en = ? WHERE id = ?', [ahora, a.id]);
    await db.run(
      `INSERT INTO maestro_cargas (fecha, usuario_id, usuario_nombre, archivo, total, nuevas, cambiadas, renombradas, reactivadas, inactivadas, pendientes_llegaron)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ahora, usuario.id || null, usuario.nombre || null, archivo || null, items.length, plan.nuevas.length, plan.cambiadas.length,
       plan.renombradas.length, plan.reactivadas.length, plan.inactivar.length, plan.llegan.length]
    );
    return resumirPlan(plan, items.length);
  }).then((r) => { invalidarCacheBusqueda(); return r; });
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
  const ultima = await db.get('SELECT fecha, usuario_nombre, archivo, total FROM maestro_cargas ORDER BY id DESC LIMIT 1');
  return { ...c, ultimaCarga: ultima || null };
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
// inmediato después de cargar el CSV del ERP (aplicar). Solo esta función
// (aplicar) y las migraciones al arrancar escriben en maestro_items.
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
    cacheCargando = getDb().all(
      'SELECT id, referencia, clave, f120_id, descripcion, tipo, unidad, origen, activa, modulos FROM maestro_items'
    ).then((filas) => {
      const lista = filas.map(f => ({
        fila: { id: f.id, referencia: f.referencia, f120_id: f.f120_id, descripcion: f.descripcion, tipo: f.tipo, unidad: f.unidad, origen: f.origen, activa: f.activa, modulos: f.modulos },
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

async function buscar(opciones = {}) {
  const { q, origen, estado, limite = 100, desde = 0 } = opciones;
  // % y _ son comodines en LIKE: en esos casos raros se usa la consulta.
  if (/[%_]/.test(limpiar(q))) return buscarSql(opciones);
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
    coinciden.push(it);
  }
  const lim = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);
  const off = Math.max(parseInt(desde, 10) || 0, 0);
  return { total: coinciden.length, filas: coinciden.slice(off, off + lim).map(it => ({ ...it.fila })) };
}

// Consulta original (se usa con % o _ en el texto y para comparar en pruebas).
async function buscarSql({ q, origen, estado, limite = 100, desde = 0 } = {}) {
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
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const lim = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);
  const off = Math.max(parseInt(desde, 10) || 0, 0);
  const total = await db.get(`SELECT COUNT(*) AS n FROM maestro_items ${where}`, params);
  const filas = await db.all(
    `SELECT id, referencia, f120_id, descripcion, tipo, unidad, origen, activa, modulos FROM maestro_items ${where}
     ORDER BY referencia LIMIT ${lim} OFFSET ${off}`, params);
  return { total: Number(total.n), filas };
}

function listarCargas() {
  return getDb().all('SELECT * FROM maestro_cargas ORDER BY id DESC LIMIT 30');
}

function listarPendientes() {
  return getDb().all("SELECT referencia, modulos FROM maestro_items WHERE origen = 'PENDIENTE_ERP' AND activa = 1 ORDER BY referencia");
}

module.exports = { interpretarCsv, previsualizar, aplicar, resumen, buscar, buscarSql, invalidarCacheBusqueda, listarCargas, listarPendientes, claveDe };
