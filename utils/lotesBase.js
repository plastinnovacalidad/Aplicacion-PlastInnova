'use strict';

// ======================== TABLA DE LOTES DE PRODUCCIÓN ========================
// 19/12/2026 (organización de la base, Fase 4, pedido por Julio): los lotes
// que lee "Consulta de lotes" de los libros de producción de la NAS (ver
// utils/lotesDirecto.js) quedan guardados en la base:
//
//   produccion_lotes            un lote por fila (lote único), con su
//                               referencia (enlazada a maestro_items), la
//                               primera y la última fecha y de qué libros
//                               viene.
//   produccion_lotes_registros  las filas de los libros tal cual (origen,
//                               fecha, referencia, cantidad, línea, proceso).
//                               Un lote puede tener varias (entregas,
//                               operaciones o varios libros).
//
// Se llama al final de cada lectura de los libros: al arrancar la app (el
// precalentado) y con el botón "Actualizar datos". Solo recibe los libros
// que se acaban de leer bien; si un libro falla, sus lotes guardados no se
// tocan.
//
// Reglas:
//   - Solo se reescriben los lotes que cambiaron en ese libro (mismas filas
//     -> no se toca nada). La primera vez se cargan todos.
//   - Nunca se borra un lote ni sus filas porque ya no aparezca en el
//     libro (por ejemplo, cuando el libro de Cromado cambie de año): pueden
//     estar enlazados desde garantías, muestreos, etc.
//   - Los lotes sin enlace a la tabla maestra se vuelven a buscar en cada
//     actualización (por si la referencia se creó después).
// No lee ni escribe los Excel: recibe lo que ya leyó lotesDirecto.
const { getDb, enTransaccion } = require('../db/connection');
const { completarLotes } = require('./enlaces');

const LOTE_MAX = 100;     // largo máximo guardado (lote, referencia, línea, proceso)
const FECHA_MAX = 30;
const POR_LOTE_SQL = 100; // filas por INSERT de varios VALUES (7 u 8 parámetros cada una)
const POR_IN = 500;       // ids por "IN (...)"
const POR_TRAMO = 2000;   // lotes por transacción (19/12/2026: transacciones cortas)

const clave = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
const texto = (t, max = LOTE_MAX) => (t == null || String(t).trim() === '' ? null : String(t).trim().slice(0, max));

let estadoBase = { guardadoEn: null, lotes: null, registros: null, nuevos: 0, cambiados: 0, error: null, segundos: null };
let guardando = null;

// Fila de libro -> fila guardada: [origen, fecha, referencia, cantidad, linea, proceso]
function filaGuardada(f) {
  const cant = Number(f[4]);
  return [
    texto(f[0], 50),
    texto(f[1], FECHA_MAX),
    f[3] == null || String(f[3]).trim() === '' ? null : clave(f[3]).slice(0, LOTE_MAX),
    f[4] == null || f[4] === '' || !Number.isFinite(cant) ? null : cant,
    texto(f[5]),
    texto(f[6]),
  ];
}
const firma = (filas) => JSON.stringify([...filas].map(f => JSON.stringify(f)).sort());

// Resumen del lote a partir de todas sus filas (de todos los libros).
function resumen(filas, mapaMaestro) {
  let primera = null, ultima = null, ref = null, fechaRef = null;
  const origenes = new Set();
  for (const f of filas) {
    const [origen, fecha, referencia] = f;
    if (origen) origenes.add(origen);
    if (fecha) {
      if (!primera || fecha < primera) primera = fecha;
      if (!ultima || fecha > ultima) ultima = fecha;
    }
    // Referencia: la de la fila más reciente que la tenga.
    if (referencia && (ref == null || (fecha || '') >= (fechaRef || ''))) { ref = referencia; fechaRef = fecha; }
  }
  return {
    referencia: ref,
    maestro_id: ref ? (mapaMaestro.get(ref) || null) : null,
    fecha_primera: primera,
    fecha_ultima: ultima,
    origenes: [...origenes].sort((a, b) => a.localeCompare(b, 'es')).join(', ').slice(0, 300) || null,
  };
}

async function enBloques(lista, tam, fn) {
  for (let i = 0; i < lista.length; i += tam) await fn(lista.slice(i, i + tam));
}

// libros: [{ nombre, filas }] con filas como las de lotesDirecto
// ([Origen, Fecha, Lote, Referencia, Cantidad, Linea, Proceso]).
async function guardar(libros) {
  if (guardando) return guardando;
  guardando = (async () => {
    const t0 = Date.now();
    try {
      const db = getDb();
      // Filas nuevas agrupadas por lote y por libro.
      const nuevas = new Map();   // lote -> Map(origen -> [filas])
      for (const l of libros || []) {
        const origen = texto(l.nombre, 50);
        if (!origen) continue;
        for (const f of l.filas || []) {
          const lote = clave(f[2]).slice(0, LOTE_MAX);
          if (!lote) continue;
          let porOrigen = nuevas.get(lote);
          if (!porOrigen) { porOrigen = new Map(); nuevas.set(lote, porOrigen); }
          if (!porOrigen.has(origen)) porOrigen.set(origen, []);
          porOrigen.get(origen).push(filaGuardada([origen, ...f.slice(1)]));
        }
      }

      const ahora = new Date().toISOString();
      // Lectura de lo que ya hay (fuera de transacción: solo lee).
      const mapaMaestro = new Map((await db.all('SELECT id, clave FROM maestro_items')).map(m => [clave(m.clave), m.id]));
      const ids = new Map((await db.all('SELECT id, lote FROM produccion_lotes')).map(r => [r.lote, r.id]));
      const guardadas = new Map();   // lote_id -> [filas]
      for (const r of await db.all('SELECT lote_id, origen, fecha, referencia, cantidad, linea, proceso FROM produccion_lotes_registros')) {
        const fila = [r.origen, r.fecha == null ? null : String(r.fecha), r.referencia, r.cantidad == null ? null : Number(r.cantidad), r.linea, r.proceso];
        if (!guardadas.has(r.lote_id)) guardadas.set(r.lote_id, []);
        guardadas.get(r.lote_id).push(fila);
      }

      const lotesNuevos = [];    // { lote, filas, resumen }
      const cambios = [];        // { id, reescribir: [origen...], filasNuevas: [...], resumen }
      for (const [lote, porOrigen] of nuevas) {
        const id = ids.get(lote);
        if (id == null) {
          const filas = [...porOrigen.values()].flat();
          lotesNuevos.push({ lote, filas, resumen: resumen(filas, mapaMaestro) });
          continue;
        }
        const antes = guardadas.get(id) || [];
        const reescribir = [];
        for (const [origen, filas] of porOrigen) {
          if (firma(filas) !== firma(antes.filter(f => f[0] === origen))) reescribir.push(origen);
        }
        if (!reescribir.length) continue;
        const filasNuevas = reescribir.flatMap(o => porOrigen.get(o));
        const todas = [...antes.filter(f => !reescribir.includes(f[0])), ...filasNuevas];
        cambios.push({ id, reescribir, filasNuevas, resumen: resumen(todas, mapaMaestro) });
      }

      // 19/12/2026 (auditoría SQL Server): se guarda por tramos de
      // POR_TRAMO lotes, cada uno en su propia transacción corta. Antes era
      // una sola transacción con todo (la primera carga son ~105.000 lotes) y,
      // mientras duraba, nadie más en la app podía guardar (en SQL Server el
      // adaptador permite una sola transacción a la vez). Si un tramo falla,
      // lo anterior queda guardado y el resto se completa en la próxima
      // actualización (se compara lote por lote).
      let filasGuardadas = 0;
      const guardarTramo = (nuevosT, cambiosT) => enTransaccion(async (tx) => {
        // 1. Lotes nuevos.
        await enBloques(nuevosT, POR_LOTE_SQL, async (bloque) => {
          const params = [];
          for (const n of bloque) {
            const r = n.resumen;
            params.push(n.lote, r.referencia, r.maestro_id, r.fecha_primera, r.fecha_ultima, r.origenes, ahora, ahora);
          }
          await tx.run(
            `INSERT INTO produccion_lotes (lote, referencia, maestro_id, fecha_primera, fecha_ultima, origenes, creado_en, actualizado_en)
             VALUES ${bloque.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, params);
        });
        await enBloques(nuevosT.map(n => n.lote), POR_IN, async (bloque) => {
          const filas = await tx.all(`SELECT id, lote FROM produccion_lotes WHERE lote IN (${bloque.map(() => '?').join(', ')})`, bloque);
          for (const f of filas) ids.set(f.lote, f.id);
        });

        // 2. Lotes que cambiaron: se quitan sus filas de los libros que cambiaron.
        const porOrigenBorrar = new Map();
        for (const c of cambiosT) for (const o of c.reescribir) {
          if (!porOrigenBorrar.has(o)) porOrigenBorrar.set(o, []);
          porOrigenBorrar.get(o).push(c.id);
        }
        for (const [origen, lista] of porOrigenBorrar) {
          await enBloques(lista, POR_IN, (bloque) => tx.run(
            `DELETE FROM produccion_lotes_registros WHERE origen = ? AND lote_id IN (${bloque.map(() => '?').join(', ')})`, [origen, ...bloque]));
        }
        for (const c of cambiosT) {
          const r = c.resumen;
          await tx.run(
            `UPDATE produccion_lotes SET referencia = ?, maestro_id = ?, fecha_primera = ?, fecha_ultima = ?, origenes = ?, actualizado_en = ? WHERE id = ?`,
            [r.referencia, r.maestro_id, r.fecha_primera, r.fecha_ultima, r.origenes, ahora, c.id]);
        }

        // 3. Filas de los libros (de los lotes nuevos y de los que cambiaron).
        const filasInsertar = [];
        for (const n of nuevosT) { const id = ids.get(n.lote); for (const f of n.filas) filasInsertar.push([id, ...f]); }
        for (const c of cambiosT) for (const f of c.filasNuevas) filasInsertar.push([c.id, ...f]);
        await enBloques(filasInsertar, POR_LOTE_SQL, (bloque) => tx.run(
          `INSERT INTO produccion_lotes_registros (lote_id, origen, fecha, referencia, cantidad, linea, proceso)
           VALUES ${bloque.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`, bloque.flat()));
        filasGuardadas += filasInsertar.length;
      });
      for (let i = 0; i < lotesNuevos.length; i += POR_TRAMO) await guardarTramo(lotesNuevos.slice(i, i + POR_TRAMO), []);
      for (let i = 0; i < cambios.length; i += POR_TRAMO) await guardarTramo([], cambios.slice(i, i + POR_TRAMO));

      // 4. Lotes que seguían sin enlace a la tabla maestra (la referencia
      //    pudo crearse después). Normalmente son pocos.
      let enlazados = 0;
      const sinEnlace = await db.all('SELECT id, referencia FROM produccion_lotes WHERE maestro_id IS NULL AND referencia IS NOT NULL');
      const porEnlazar = sinEnlace.map(s => [mapaMaestro.get(clave(s.referencia)), s.id]).filter(([mid]) => mid);
      for (let i = 0; i < porEnlazar.length; i += POR_TRAMO) {
        const tramo = porEnlazar.slice(i, i + POR_TRAMO);
        await enTransaccion(async (tx) => {
          for (const [mid, id] of tramo) await tx.run('UPDATE produccion_lotes SET maestro_id = ? WHERE id = ?', [mid, id]);
        });
        enlazados += tramo.length;
      }
      const res = { nuevos: lotesNuevos.length, cambiados: cambios.length, filas: filasGuardadas, enlazados };

      const lotes = await db.get('SELECT COUNT(*) AS n FROM produccion_lotes');
      const registros = await db.get('SELECT COUNT(*) AS n FROM produccion_lotes_registros');
      const sinMaestro = await db.get('SELECT COUNT(*) AS n FROM produccion_lotes WHERE maestro_id IS NULL');
      estadoBase = {
        guardadoEn: new Date().toISOString(),
        lotes: Number(lotes.n) || 0,
        registros: Number(registros.n) || 0,
        sinReferencia: Number(sinMaestro.n) || 0,
        nuevos: res.nuevos, cambiados: res.cambiados,
        error: null,
        segundos: Math.round((Date.now() - t0) / 100) / 10,
      };
      if (res.nuevos || res.cambiados || res.enlazados) {
        console.log(`🗃️ Tabla de lotes: ${res.nuevos} lote(s) nuevo(s), ${res.cambiados} actualizado(s), ${res.filas} fila(s) guardada(s)${res.enlazados ? `, ${res.enlazados} enlazado(s) a la tabla maestra` : ''} · ${estadoBase.lotes} lotes en total (${estadoBase.segundos} s).`);
      }
      // MIGRACIÓN #114: con lotes nuevos o cambiados, los registros de los
      // módulos que seguían sin lote_id se vuelven a buscar (decidido por
      // Julio: "texto y reintentar"). Si falla, la tabla igual quedó guardada.
      if (res.nuevos || res.cambiados) {
        try {
          const r = await completarLotes(db);
          const total = Object.values(r).reduce((a, x) => a + x.enlazadas, 0);
          if (total) console.log(`🔗 Lotes: ${total} registro(s) de los módulos quedaron enlazados a su lote de producción.`);
        } catch (e) {
          console.error('⚠️ Lotes: no se pudieron volver a enlazar los registros de los módulos:', e.message);
        }
      }
    } catch (e) {
      console.error('⚠️ Tabla de lotes: no se pudo terminar de guardar en la base (lo de los tramos anteriores quedó guardado; el resto se completa en la próxima actualización):', e.message);
      estadoBase = { ...estadoBase, error: 'No se pudo guardar en la base de datos: ' + e.message };
    }
    return estado();
  })().finally(() => { guardando = null; });
  return guardando;
}

function estado() {
  return { ...estadoBase, guardando: !!guardando };
}

module.exports = { guardar, estado, _clave: clave };
