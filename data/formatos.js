const { getDb } = require('../db/connection');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111
const { extraerDeDataJson } = require('../utils/formatosBase64');

// ======================== FORMULARIOS DIGITALES ========================
// MIGRACIÓN #73 (01/12/2026, pedido por Julio): formularios traídos de la
// app de formatos del puerto 3000 (SG-F-011, SG-F-006 y Entrega por
// Explicación de procesos). Cada formulario guardado es una fila de
// formatos_registros; el contenido completo (campos, firmas, imágenes) va
// en data_json tal como lo arma la tablet. Ver routes/formatos.js para las
// reglas de cada endpoint.
//
// Consultas simples (sin funciones propias de SQLite) para que funcionen
// igual con SQL Server (db/sqlserver/adaptador.js).

// 01/12/2026 (pedido por Julio): el módulo quedó solo con SG-F-011. Se
// quitaron 'sgf006' (Acta de Asistencia) y 'reexp' (Explicación de
// procesos); si quedó alguna fila de esos tipos, no se lista ni se abre.
const TIPOS_FORMATO = ['sgf011'];
const ESTADOS = ['Borrador', 'PDF generado'];

// Columnas de la lista (sin data_json, que puede pesar varios MB).
const COLUMNAS_LISTA = `id, form_type, status, referencia, area, fecha, estado, tipo, pdf_nombre, pdf_carpeta, img_nombre,
  creado_por, creado_por_nombre, creado_en, actualizado_en, actualizado_por, actualizado_por_nombre`;

function ahoraISO() {
  return new Date().toISOString();
}

function listarRegistros({ soloDe } = {}) {
  if (soloDe != null) {
    return getDb().all(
      `SELECT ${COLUMNAS_LISTA} FROM formatos_registros WHERE eliminado = 0 AND form_type = 'sgf011' AND creado_por = ? ORDER BY actualizado_en DESC`,
      [soloDe]
    );
  }
  return getDb().all(`SELECT ${COLUMNAS_LISTA} FROM formatos_registros WHERE eliminado = 0 AND form_type = 'sgf011' ORDER BY actualizado_en DESC`);
}

// Incluye los eliminados: así un id eliminado no se puede "revivir" con un PUT.
function buscarRegistro(id) {
  return getDb().get('SELECT * FROM formatos_registros WHERE id = ?', [id]);
}

async function crearRegistro(r, usuario) {
  const ahora = ahoraISO();
  // M-2 (18/12/2026): las imágenes/firmas grandes del data_json se guardan
  // como archivos (utils/formatosBase64.js); en la base queda la marca.
  const guardado = await extraerDeDataJson(r.dataJson);
  await getDb().run(
    `INSERT INTO formatos_registros (id, form_type, status, referencia, area, fecha, estado, tipo, data_json,
       pdf_nombre, pdf_carpeta, creado_por, creado_por_nombre, creado_en, actualizado_en, actualizado_por, actualizado_por_nombre, eliminado)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [r.id, r.formType, r.status, r.referencia, r.area, r.fecha, r.estado, r.tipo, guardado.texto,
      r.pdfNombre || null, r.pdfCarpeta || null, usuario.id, usuario.nombre, ahora, ahora, usuario.id, usuario.nombre]
  );
  await completarIds('formatos_registros', r.id);
}

// El PDF no se cambia aquí (solo lo cambia guardarPdf), para que la tablet
// no pueda apuntar un registro a otro archivo de la carpeta.
async function actualizarRegistro(r, usuario) {
  const guardado = await extraerDeDataJson(r.dataJson); // M-2: ver crearRegistro
  await getDb().run(
    `UPDATE formatos_registros SET form_type = ?, status = ?, referencia = ?, area = ?, fecha = ?, estado = ?, tipo = ?,
       data_json = ?, actualizado_en = ?, actualizado_por = ?, actualizado_por_nombre = ?
     WHERE id = ? AND eliminado = 0`,
    [r.formType, r.status, r.referencia, r.area, r.fecha, r.estado, r.tipo,
      guardado.texto, ahoraISO(), usuario.id, usuario.nombre, r.id]
  );
  await completarIds('formatos_registros', r.id);
}

async function guardarPdf(id, pdfNombre, pdfCarpeta, usuario) {
  await getDb().run(
    `UPDATE formatos_registros SET pdf_nombre = ?, pdf_carpeta = ?, actualizado_en = ?, actualizado_por = ?, actualizado_por_nombre = ?
     WHERE id = ? AND eliminado = 0`,
    [pdfNombre, pdfCarpeta, ahoraISO(), usuario.id, usuario.nombre, id]
  );
}

// MIGRACIÓN #74: nombre del PNG "Constancia de método" (carpeta Imagenes).
async function guardarImagen(id, imgNombre) {
  await getDb().run('UPDATE formatos_registros SET img_nombre = ? WHERE id = ? AND eliminado = 0', [imgNombre, id]);
}

async function eliminarRegistro(id, usuario) {
  await getDb().run(
    `UPDATE formatos_registros SET eliminado = 1, eliminado_por = ?, eliminado_por_nombre = ?, eliminado_en = ?
     WHERE id = ? AND eliminado = 0`,
    [usuario.id, usuario.nombre, ahoraISO(), id]
  );
}

module.exports = {
  TIPOS_FORMATO,
  ESTADOS,
  listarRegistros,
  buscarRegistro,
  crearRegistro,
  actualizarRegistro,
  guardarPdf,
  guardarImagen,
  eliminarRegistro,
};
