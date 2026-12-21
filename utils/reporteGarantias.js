const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ExcelJS = require('exceljs');

// ======================== REPORTE GARANTIAS (EXCEL) ========================
// Pedido por Julio (09/12/2026): un Excel con TODAS las garantías, siempre
// actualizado, en la carpeta de Estadísticas, para que otra persona lo abra
// sin entrar a la app:
//   P:\1. Equipo Produccion\15.3 Calidad\15.3.4 Estadisticas\2.Garantias\Reporte Costos de garantias.xlsx
// (09/12/2026: Julio le cambió el nombre; antes era "Reporte Garantias.xlsx".)
// Mismo formato que "Garantias_2026_noviembre.xlsx": tabla con Fecha (de
// reporte), Referencia y Cantidad; solo tipo GARANTÍA (sin cambios ni
// devoluciones); un renglón por producto; todo el histórico.
// La ruta se puede cambiar con RUTA_REPORTE_GARANTIAS en el .env.
//
// Cuándo se escribe:
//   - Unos segundos después de crear, editar, eliminar o importar garantías
//     (programar(), llamado desde routes/garantias.js).
//   - Al arrancar y cada hora (iniciar(), desde app_circuitos.js), por si
//     algo cambió por otro lado. Si los datos no cambiaron y el archivo
//     existe, no se reescribe.
// Si el archivo está abierto en Excel, Windows no deja reemplazarlo: no se
// daña nada, se reintenta a los 5 minutos.
const RUTA_REPORTE_GARANTIAS = process.env.RUTA_REPORTE_GARANTIAS
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.4 Estadisticas\\2.Garantias\\Reporte Costos de garantias.xlsx';

const ESPERA_CAMBIO_MS = 10 * 1000;       // junta varios cambios seguidos en una sola escritura
const REINTENTO_MS = 5 * 60 * 1000;       // si el archivo estaba abierto
const CADA_HORA_MS = 60 * 60 * 1000;

// Fecha de la tabla de garantías -> Date (UTC) o null. Acepta AAAA-MM-DD y
// D/M/AAAA (las formas que hay en la base). Años antes de 2020 = mal escrita.
function fechaDe(s) {
  // En SQL Server las columnas de fecha pueden llegar como Date.
  if (s instanceof Date) s = isNaN(s) ? '' : s.toISOString();
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let a, mes, d;
  if (m) { [, a, mes, d] = m; }
  else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) { [, d, mes, a] = m; }
  else return null;
  const f = new Date(Date.UTC(+a, +mes - 1, +d));
  if (isNaN(f) || f.getUTCFullYear() < 2020 || f.getUTCMonth() !== +mes - 1 || f.getUTCDate() !== +d) return null;
  return f;
}
const esGarantia = (g) => String(g.tipo_solicitud || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase() === 'GARANTIA';
const ddmmaaaa = (f) => f.toISOString().slice(0, 10).split('-').reverse().join('/');

// Renglones del reporte, ordenados por fecha. Si la fecha de reporte está mal
// escrita se usa la fecha en que se registró la garantía y el renglón se
// marca (amarillo en el Excel).
function armarFilas(garantias) {
  const filas = [];
  for (const g of garantias) {
    if (!esGarantia(g)) continue;
    // FASE 2 (auditoria 17/12/2026): primero la fecha normalizada; el texto
    // original queda como respaldo para bases que aun no tengan la columna.
    let fecha = fechaDe(g.fecha_reporte_iso) || fechaDe(g.fecha_reporte);
    let corregida = false;
    if (!fecha) { fecha = fechaDe(g.fecha_creacion); corregida = true; }
    const cantidad = Number(g.cantidad);
    filas.push({
      id: Number(g.id) || 0,
      no: g.no_garantia || '',
      original: g.fecha_reporte,
      fecha, corregida,
      referencia: String(g.referencia || '').trim().replace(/\s+/g, ' '),   // como está escrita en la base
      cantidad: Number.isFinite(cantidad) ? cantidad : null,
    });
  }
  filas.sort((a, b) => ((a.fecha ? a.fecha.getTime() : Infinity) - (b.fecha ? b.fecha.getTime() : Infinity)) || (a.id - b.id));
  return filas;
}

async function generarLibro(filas, generado) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Aplicación Plast Innova';
  const ws = wb.addWorksheet('Garantías', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [{ width: 13 }, { width: 30 }, { width: 11 }];
  ws.addTable({
    name: 'Garantias',
    ref: 'A1',
    headerRow: true,
    style: { showRowStripes: false },
    columns: [{ name: 'Fecha', filterButton: true }, { name: 'Referencia', filterButton: true }, { name: 'Cantidad', filterButton: true }],
    rows: filas.length ? filas.map(f => [f.fecha, f.referencia, f.cantidad]) : [[null, null, null]],
  });
  for (let c = 1; c <= 3; c++) {
    const h = ws.getCell(1, c);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A2A4E' } };
  }
  const amarillo = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  filas.forEach((f, i) => {
    const r = ws.getRow(i + 2);
    r.getCell(1).numFmt = 'dd/mm/yyyy';
    if (f.corregida) for (let c = 1; c <= 3; c++) r.getCell(c).fill = amarillo;
  });

  // Debajo de la tabla (fuera de ella, para que Power Query lea solo datos).
  const ultima = Math.max(filas.length, 1) + 1;
  let n = ultima + 2;
  ws.getCell(n, 2).value = 'Total unidades';
  ws.getCell(n, 2).font = { bold: true };
  const total = filas.reduce((s, f) => s + (f.cantidad || 0), 0);
  ws.getCell(n, 3).value = { formula: `SUBTOTAL(109,C2:C${ultima})`, result: total };
  ws.getCell(n, 3).font = { bold: true };
  n += 2;
  const hora = generado.toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' });
  ws.getCell(n++, 1).value = `Solo solicitudes tipo GARANTÍA (sin devoluciones ni cambios), todo el histórico. Un renglón por producto de cada garantía. Datos de la app al ${hora}; se actualiza solo.`;
  const corregidas = filas.filter(f => f.corregida);
  if (corregidas.length) {
    const grupos = new Map();
    for (const f of corregidas) {
      const k = f.no || `ID ${f.id}`;
      if (!grupos.has(k)) grupos.set(k, { n: 0, original: f.original, fecha: f.fecha });
      grupos.get(k).n++;
    }
    const detalle = [...grupos].map(([k, v]) => `${k} (${v.n} producto${v.n === 1 ? '' : 's'}, "${v.original || 'vacía'}" → ${v.fecha ? ddmmaaaa(v.fecha) : 'sin fecha'})`).join('; ');
    ws.getCell(n++, 1).value = `En amarillo: fecha de reporte mal escrita en la base; se usó la fecha en que se registró. ${detalle}.`;
  }
  return wb.xlsx.writeBuffer();
}

// ---------------------------------------------------------------- escritura
let firmaEscrita = null;     // datos del último archivo escrito con éxito
let enCurso = null;
let temporizador = null;
let ultimo = { generado: null, filas: 0, error: null };

function firmaDe(filas) {
  const h = crypto.createHash('sha1');
  for (const f of filas) h.update(`${f.fecha ? f.fecha.getTime() : ''}|${f.referencia}|${f.cantidad}|${f.corregida ? 1 : 0}|${f.no}\n`);
  return h.digest('hex');
}

// Escribe el reporte si cambió (o si forzar). Nunca lanza error: lo deja en
// consola y en estado(), y programa un reintento si el archivo estaba abierto.
function actualizar({ forzar = false } = {}) {
  // 17/12/2026 (Julio): la copia de prueba (iniciar_prueba_sqlserver.cmd,
  // SIN_TAREAS_AUTOMATICAS=1) nunca escribe el Excel real de P:, porque lo
  // llenaba con los datos de la base de ensayo al guardar una garantía.
  if (process.env.SIN_TAREAS_AUTOMATICAS === '1') {
    ultimo = { ...ultimo, error: 'Copia de prueba: el reporte de Excel no se escribe.' };
    return Promise.resolve(ultimo);
  }
  if (enCurso) return enCurso;
  enCurso = (async () => {
    try {
      const garData = require('../data/garantias');
      const filas = armarFilas(await garData.listarGarantias());
      const firma = firmaDe(filas);
      if (!forzar && firma === firmaEscrita && fs.existsSync(RUTA_REPORTE_GARANTIAS)) return ultimo;
      const carpeta = path.dirname(RUTA_REPORTE_GARANTIAS);
      if (!fs.existsSync(carpeta)) throw Object.assign(new Error(`No se encontró la carpeta ${carpeta} (¿unidad P: conectada?).`), { code: 'SIN_CARPETA' });
      const generado = new Date();
      const buffer = await generarLibro(filas, generado);
      // Temporal en la misma carpeta y luego reemplazar: nunca queda un
      // archivo a medias.
      const temporal = path.join(carpeta, `~tmp_${process.pid}_${Date.now()}.xlsx`);
      await fs.promises.writeFile(temporal, buffer);
      try {
        await fs.promises.rename(temporal, RUTA_REPORTE_GARANTIAS);
      } catch (err) {
        await fs.promises.unlink(temporal).catch(() => {});
        throw err;
      }
      firmaEscrita = firma;
      ultimo = { generado: generado.toISOString(), filas: filas.length, error: null };
      console.log(`📊 ${path.basename(RUTA_REPORTE_GARANTIAS)} actualizado: ${filas.length} renglones → ${RUTA_REPORTE_GARANTIAS}`);
    } catch (err) {
      const abierto = ['EBUSY', 'EPERM', 'EACCES'].includes(err.code);
      ultimo = { ...ultimo, error: abierto ? 'El archivo está abierto en otro equipo; se reintenta en 5 minutos.' : err.message };
      console.error(`⚠️ ${path.basename(RUTA_REPORTE_GARANTIAS)}: ${ultimo.error}`);
      if (abierto) programar(REINTENTO_MS);
    }
    return ultimo;
  })().finally(() => { enCurso = null; });
  return enCurso;
}

// Pide una actualización en unos segundos (varios cambios seguidos = una
// sola escritura). Se llama después de guardar garantías.
function programar(ms = ESPERA_CAMBIO_MS) {
  if (temporizador) clearTimeout(temporizador);
  temporizador = setTimeout(() => { temporizador = null; actualizar(); }, ms);
  if (temporizador.unref) temporizador.unref();
}

// Al arrancar la app (con un minuto de espera) y luego cada hora.
function iniciar() {
  programar(60 * 1000);
  const t = setInterval(() => actualizar(), CADA_HORA_MS);
  if (t.unref) t.unref();
}

const estado = () => ({ ruta: RUTA_REPORTE_GARANTIAS, ...ultimo });

module.exports = { RUTA_REPORTE_GARANTIAS, armarFilas, generarLibro, actualizar, programar, iniciar, estado };
