const { getDb, enTransaccion } = require('../db/connection');

// ======================== REPORTE INFORMATIVO (MIGRACIÓN #76) ========================
// 03/12/2026, pedido por Julio: comunicados de Calidad. Cada reporte tiene
// consecutivo RI-AAAA-NNNN, título, texto y una foto opcional. La imagen
// para WhatsApp la arma la tablet; aquí solo se guarda el nombre del archivo
// en la carpeta 20.Reporte Informativo (img_nombre). Borrado suave.
// Consultas simples para que sirvan igual con SQL Server.

const MAX_TITULO = 120;
const MAX_TEXTO = 600;
// MIGRACIÓN #77 (03/12/2026): hasta 4 fotos por reporte (informativos_fotos).
const MAX_FOTOS = 4;

function ahoraISO() {
  return new Date().toISOString();
}

function formatoConsecutivo(anio, numero) {
  return `RI-${anio}-${String(numero).padStart(4, '0')}`;
}

async function siguienteNumero(db, anio) {
  const fila = await db.get('SELECT MAX(numero) AS n FROM informativos WHERE anio = ?', [anio]);
  return (Number(fila && fila.n) || 0) + 1;
}

async function crear({ titulo, texto, fotos, usuario, fecha, hora }) {
  const lista = fotos || [];
  const fotoArchivo = lista[0] || null;
  return enTransaccion(async (db) => {
    const anio = Number(fecha.slice(0, 4));
    const numero = await siguienteNumero(db, anio);
    const consecutivo = formatoConsecutivo(anio, numero);
    const ahora = ahoraISO();
    const res = await db.run(
      `INSERT INTO informativos (consecutivo, anio, numero, fecha, hora, titulo, texto, foto_archivo,
         creado_por, creado_por_nombre, creado_en, actualizado_en, actualizado_por_nombre, eliminado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [consecutivo, anio, numero, fecha, hora, titulo, texto, fotoArchivo || null,
        usuario.id, usuario.nombre, ahora, ahora, usuario.nombre]
    );
    await insertarFotos(db, res.lastID, lista);
    return { id: res.lastID, consecutivo };
  });
}

// fotos: lista final de archivos, en orden. foto_archivo queda con la
// primera (así un reporte sin filas de fotos no "revive" la foto vieja).
async function actualizar(id, { titulo, texto, fotos, usuario }) {
  const lista = fotos || [];
  return enTransaccion(async (db) => {
    await db.run(
      `UPDATE informativos SET titulo = ?, texto = ?, foto_archivo = ?, actualizado_en = ?, actualizado_por_nombre = ?
       WHERE id = ? AND eliminado = 0`,
      [titulo, texto, lista[0] || null, ahoraISO(), usuario.nombre, id]
    );
    await db.run('DELETE FROM informativos_fotos WHERE informativo_id = ?', [id]);
    await insertarFotos(db, id, lista);
  });
}

async function insertarFotos(db, id, archivos) {
  const ahora = ahoraISO();
  for (let i = 0; i < archivos.length; i++) {
    await db.run('INSERT INTO informativos_fotos (informativo_id, archivo, orden, creado_en) VALUES (?, ?, ?, ?)', [id, archivos[i], i, ahora]);
  }
}

// Fotos del reporte en orden: [{ id, archivo }]. Un reporte de antes de la
// MIGRACIÓN #77 (sin filas) devuelve su foto_archivo con id 'l' (legado).
async function fotosDe(r) {
  const filas = await getDb().all('SELECT id, archivo FROM informativos_fotos WHERE informativo_id = ? ORDER BY orden, id', [r.id]);
  if (filas.length) return filas.map(f => ({ id: String(f.id), archivo: f.archivo }));
  return r.foto_archivo ? [{ id: 'l', archivo: r.foto_archivo }] : [];
}

function guardarImagen(id, imgNombre) {
  return getDb().run('UPDATE informativos SET img_nombre = ?, img_generada_en = ? WHERE id = ? AND eliminado = 0',
    [imgNombre || null, ahoraISO(), id]);
}

function buscar(id) {
  return getDb().get('SELECT * FROM informativos WHERE id = ? AND eliminado = 0', [id]);
}

function listar(f = {}) {
  const cond = ['eliminado = 0'];
  const p = [];
  if (f.desde) { cond.push('fecha >= ?'); p.push(f.desde); }
  if (f.hasta) { cond.push('fecha <= ?'); p.push(f.hasta); }
  if (f.q) {
    cond.push('(consecutivo LIKE ? OR titulo LIKE ? OR texto LIKE ? OR creado_por_nombre LIKE ?)');
    for (let i = 0; i < 4; i++) p.push(`%${f.q}%`);
  }
  return getDb().all(
    `SELECT id, consecutivo, fecha, hora, titulo, texto, foto_archivo, img_nombre, img_generada_en,
            creado_por, creado_por_nombre, creado_en, actualizado_en,
            (SELECT COUNT(*) FROM informativos_fotos f WHERE f.informativo_id = informativos.id) AS n_fotos
     FROM informativos WHERE ${cond.join(' AND ')}
     ORDER BY id DESC
     LIMIT 300`, p);
}

function eliminar(id, usuario) {
  return getDb().run(
    'UPDATE informativos SET eliminado = 1, eliminado_por = ?, eliminado_por_nombre = ?, eliminado_en = ? WHERE id = ? AND eliminado = 0',
    [usuario.id, usuario.nombre, ahoraISO(), id]
  );
}

module.exports = {
  MAX_TITULO, MAX_TEXTO, MAX_FOTOS,
  crear, actualizar, fotosDe, guardarImagen, buscar, listar, eliminar,
};
