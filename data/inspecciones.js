const { getDb, enTransaccion } = require('../db/connection');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111

// ======================== INSPECCIÓN DE ALMACÉN (MIGRACIÓN #72) ========================
// Pedido por Julio (01/12/2026). Auditoría de los almacenes 1 a 8: se
// recorre el almacén y se registran SOLO los hallazgos, cada uno en el slot
// donde se encontró (el código se escribe a mano y queda para la próxima:
// sirve para sugerirlo y para marcar la reincidencia), con criticidad por
// color y foto obligatoria. Al terminar firma el responsable del almacén y
// se genera el PDF. Funciona sin señal: el celular guarda todo y lo envía
// al volver la red; por eso inspecciones y hallazgos llevan un `uid` que
// genera el celular (un reenvío nunca duplica).

const ALMACENES = ['Almacén 1', 'Almacén 2', 'Almacén 3', 'Almacén 4', 'Almacén 5', 'Almacén 6', 'Almacén 7', 'Almacén 8'];
const TIPOS = ['Programada', 'Sorpresa'];
const CATEGORIAS = [
  'Organización',
  'Limpieza',
  'Identificación / etiquetado',
  'Estado del producto / empaque',
  'Mezcla de referencias',
  'FIFO / rotación',
  'Seguridad',
  'Producto no conforme',
];
const CRITICIDADES = ['Rojo', 'Amarillo', 'Verde'];
// Índice de la inspección: suma de puntos de los hallazgos (más alto = peor).
const PUNTOS = { Rojo: 5, Amarillo: 3, Verde: 1 };

const ahora = () => new Date().toISOString();
const normalizarSlot = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 40);

async function siguienteNumero(db, anio) {
  const f = await db.get('SELECT MAX(numero) AS maximo FROM inspecciones WHERE anio = ?', [anio]);
  return (Number(f && f.maximo) || 0) + 1;
}

function buscarPorUid(uid) {
  return getDb().get('SELECT * FROM inspecciones WHERE uid = ? AND eliminado = 0', [uid]);
}
function buscar(id) {
  return getDb().get('SELECT * FROM inspecciones WHERE id = ? AND eliminado = 0', [id]);
}

// Crea la inspección (o devuelve la que ya existe con ese uid).
async function crear(datos, usuario) {
  const ya = await getDb().get('SELECT * FROM inspecciones WHERE uid = ?', [datos.uid]);
  if (ya) return { id: ya.id, consecutivo: ya.consecutivo, yaExistia: true };
  return enTransaccion(async (db) => {
    const iniciada = datos.iniciada_en || ahora();
    const anio = new Date(iniciada).getFullYear() || new Date().getFullYear();
    const numero = await siguienteNumero(db, anio);
    const consecutivo = `INS-${anio}-${String(numero).padStart(4, '0')}`;
    const r = await db.run(
      `INSERT INTO inspecciones (uid, consecutivo, anio, numero, almacen, tipo, acompanante, observacion, iniciada_en,
         auditor_id, auditor_nombre, estado, creado_en, actualizado_en, eliminado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'En curso', ?, ?, 0)`,
      [datos.uid, consecutivo, anio, numero, datos.almacen, datos.tipo, datos.acompanante, datos.observacion || null, iniciada,
       usuario.id, usuario.nombre, ahora(), ahora()]
    );
    return { id: r.lastID, consecutivo };
  });
}

function buscarHallazgoPorUid(uid) {
  return getDb().get('SELECT * FROM inspecciones_hallazgos WHERE uid = ?', [uid]);
}
function buscarHallazgo(inspeccionId, hallazgoId) {
  return getDb().get('SELECT * FROM inspecciones_hallazgos WHERE id = ? AND inspeccion_id = ? AND eliminado = 0', [hallazgoId, inspeccionId]);
}

async function agregarHallazgo(inspeccionId, h, fotos, usuario) {
  return enTransaccion(async (db) => {
    const r = await db.run(
      `INSERT INTO inspecciones_hallazgos (uid, inspeccion_id, slot, categoria, criticidad, descripcion, referencia, lote, cantidad,
         creado_en, creado_por, creado_por_nombre, eliminado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [h.uid, inspeccionId, h.slot, h.categoria, h.criticidad, h.descripcion, h.referencia, h.lote, h.cantidad,
       h.creado_en || ahora(), usuario.id, usuario.nombre]
    );
    for (const f of fotos) {
      await db.run('INSERT INTO inspecciones_fotos (hallazgo_id, archivo, nombre_original, creado_en) VALUES (?, ?, ?, ?)',
        [r.lastID, f.archivo, f.nombre_original || null, ahora()]);
    }
    await db.run('UPDATE inspecciones SET actualizado_en = ? WHERE id = ?', [ahora(), inspeccionId]);
    await completarIds('inspecciones_hallazgos', r.lastID, db); // MIGRACIÓN #111: maestro_id
    return r.lastID;
  });
}

function eliminarHallazgo(inspeccionId, hallazgoId) {
  return getDb().run('UPDATE inspecciones_hallazgos SET eliminado = 1 WHERE id = ? AND inspeccion_id = ?', [hallazgoId, inspeccionId]);
}

async function cerrar(id, { firma_nombre, firma_archivo, observacion, terminada_en }, usuario) {
  const hs = await getDb().all('SELECT criticidad FROM inspecciones_hallazgos WHERE inspeccion_id = ? AND eliminado = 0', [id]);
  const indice = hs.reduce((t, h) => t + (PUNTOS[h.criticidad] || 0), 0);
  await getDb().run(
    `UPDATE inspecciones SET estado = 'Cerrada', terminada_en = ?, firma_nombre = ?, firma_archivo = ?, observacion = COALESCE(?, observacion),
       indice = ?, cerrada_por_nombre = ?, actualizado_en = ? WHERE id = ?`,
    [terminada_en || ahora(), firma_nombre, firma_archivo, observacion || null, indice, usuario.nombre, ahora(), id]
  );
  return indice;
}

function reabrir(id) {
  return getDb().run("UPDATE inspecciones SET estado = 'En curso', terminada_en = NULL, actualizado_en = ? WHERE id = ?", [ahora(), id]);
}

function eliminar(id, usuario) {
  return getDb().run('UPDATE inspecciones SET eliminado = 1, eliminado_por_nombre = ?, eliminado_en = ? WHERE id = ?', [usuario.nombre, ahora(), id]);
}

function marcarPdfGuardado(id) {
  return getDb().run('UPDATE inspecciones SET pdf_guardado_en = ? WHERE id = ?', [ahora(), id]);
}

// Reincidencia: hallazgos anteriores en el mismo slot del mismo almacén
// (en inspecciones que empezaron antes que esta).
async function reincidencias(ins, hallazgos) {
  const slots = [...new Set(hallazgos.map(h => h.slot))];
  const res = new Map();
  if (!slots.length) return res;
  const filas = await getDb().all(
    `SELECT h.slot, i.consecutivo, i.iniciada_en FROM inspecciones_hallazgos h
     JOIN inspecciones i ON i.id = h.inspeccion_id
     WHERE h.eliminado = 0 AND i.eliminado = 0 AND i.almacen = ? AND i.id <> ? AND i.iniciada_en < ?
       AND h.slot IN (${slots.map(() => '?').join(',')})`,
    [ins.almacen, ins.id, ins.iniciada_en, ...slots]
  );
  for (const f of filas) {
    const x = res.get(f.slot) || { veces: 0, ultima: null };
    x.veces += 1;
    if (!x.ultima || f.iniciada_en > x.ultima.iniciada_en) x.ultima = { consecutivo: f.consecutivo, iniciada_en: f.iniciada_en };
    res.set(f.slot, x);
  }
  return res;
}

function resumenDe(hallazgos) {
  const porColor = { Rojo: 0, Amarillo: 0, Verde: 0 };
  const porCategoria = {};
  for (const h of hallazgos) {
    porColor[h.criticidad] = (porColor[h.criticidad] || 0) + 1;
    porCategoria[h.categoria] = (porCategoria[h.categoria] || 0) + 1;
  }
  const indice = hallazgos.reduce((t, h) => t + (PUNTOS[h.criticidad] || 0), 0);
  return { total: hallazgos.length, porColor, porCategoria, indice, slots: new Set(hallazgos.map(h => h.slot)).size };
}

async function obtenerCompleta(id) {
  const db = getDb();
  const ins = await buscar(id);
  if (!ins) return null;
  const hallazgos = await db.all('SELECT * FROM inspecciones_hallazgos WHERE inspeccion_id = ? AND eliminado = 0 ORDER BY slot, id', [id]);
  const ids = hallazgos.map(h => h.id);
  const fotos = ids.length
    ? await db.all(`SELECT id, hallazgo_id, archivo FROM inspecciones_fotos WHERE hallazgo_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ids)
    : [];
  const rep = await reincidencias(ins, hallazgos);
  ins.hallazgos = hallazgos.map(h => ({
    ...h,
    fotos: fotos.filter(f => Number(f.hallazgo_id) === Number(h.id)),
    repite: rep.get(h.slot) || null,
  }));
  ins.resumen = resumenDe(ins.hallazgos);
  const anterior = await db.get(
    `SELECT id, consecutivo, iniciada_en, indice FROM inspecciones
     WHERE eliminado = 0 AND estado = 'Cerrada' AND almacen = ? AND id <> ? AND iniciada_en < ?
     ORDER BY iniciada_en DESC LIMIT 1`, [ins.almacen, ins.id, ins.iniciada_en]);
  if (anterior) {
    const t = await db.get('SELECT COUNT(*) AS n FROM inspecciones_hallazgos WHERE inspeccion_id = ? AND eliminado = 0', [anterior.id]);
    anterior.total = Number(t.n);
  }
  ins.anterior = anterior || null;
  return ins;
}

async function listar(f = {}) {
  const cond = ['i.eliminado = 0'];
  const p = [];
  if (f.almacen) { cond.push('i.almacen = ?'); p.push(f.almacen); }
  if (f.estado) { cond.push('i.estado = ?'); p.push(f.estado); }
  const filas = await getDb().all(
    `SELECT i.id, i.uid, i.consecutivo, i.almacen, i.tipo, i.acompanante, i.iniciada_en, i.terminada_en, i.auditor_id, i.auditor_nombre,
            i.estado, i.indice, i.firma_nombre,
            (SELECT COUNT(*) FROM inspecciones_hallazgos h WHERE h.inspeccion_id = i.id AND h.eliminado = 0) AS total,
            (SELECT COUNT(*) FROM inspecciones_hallazgos h WHERE h.inspeccion_id = i.id AND h.eliminado = 0 AND h.criticidad = 'Rojo') AS rojos,
            (SELECT COUNT(*) FROM inspecciones_hallazgos h WHERE h.inspeccion_id = i.id AND h.eliminado = 0 AND h.criticidad = 'Amarillo') AS amarillos,
            (SELECT COUNT(*) FROM inspecciones_hallazgos h WHERE h.inspeccion_id = i.id AND h.eliminado = 0 AND h.criticidad = 'Verde') AS verdes
     FROM inspecciones i WHERE ${cond.join(' AND ')}
     ORDER BY i.iniciada_en DESC
     LIMIT 300`, p);
  return filas.map(x => ({ ...x, total: Number(x.total), rojos: Number(x.rojos), amarillos: Number(x.amarillos), verdes: Number(x.verdes) }));
}

// Slots ya usados en un almacén (para sugerirlos y marcar reincidencia sin señal).
function slotsDeAlmacen(almacen) {
  return getDb().all(
    `SELECT h.slot, COUNT(*) AS veces, MAX(i.iniciada_en) AS ultima FROM inspecciones_hallazgos h
     JOIN inspecciones i ON i.id = h.inspeccion_id
     WHERE h.eliminado = 0 AND i.eliminado = 0 AND i.almacen = ?
     GROUP BY h.slot ORDER BY h.slot`, [almacen]);
}

function buscarFoto(hallazgoId, fotoId) {
  return getDb().get('SELECT * FROM inspecciones_fotos WHERE id = ? AND hallazgo_id = ?', [fotoId, hallazgoId]);
}

module.exports = {
  ALMACENES, TIPOS, CATEGORIAS, CRITICIDADES, PUNTOS, normalizarSlot,
  buscar, buscarPorUid, crear, buscarHallazgo, buscarHallazgoPorUid, agregarHallazgo, eliminarHallazgo,
  cerrar, reabrir, eliminar, marcarPdfGuardado, obtenerCompleta, listar, slotsDeAlmacen, buscarFoto, resumenDe,
};
