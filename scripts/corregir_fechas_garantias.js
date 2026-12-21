// ============ CORRECCIÓN DE FECHAS DE GARANTÍAS (16/12/2026) ============
// Pedido por Julio (tarea del tablero "Corregir 26 fechas de revisión mal
// escritas en garantías"). Corrige 30 fechas imposibles (año 0205, 3025,
// 2029, mes 017, barras de más...) con la fecha que Julio aprobó.
//  - Antes de cambiar nada saca una copia de la base en
//    db/respaldos/antes_corregir_fechas_garantias_<fecha>.db
//  - Solo cambia el campo si todavía tiene la fecha mala (si alguien ya lo
//    corrigió a mano, lo deja quieto y lo avisa).
//  - Cada cambio queda en el Registro de cambios (Gestión) con la fecha
//    anterior y la nueva. No toca nada más de la garantía.
// Se puede correr con la app encendida. Correrlo dos veces no hace daño.
//
// Uso (desde la carpeta de la app):  node scripts/corregir_fechas_garantias.js
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { DB_PATH } = require('../settings/paths');
const { normalizarFechaReporte } = require('../utils/fechas');

// [id, campo, fecha mala, fecha correcta]
const CORRECCIONES = [
  [3519, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3520, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3521, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3522, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3523, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3524, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [3525, 'fecha_reporte', "0004-04-23", "2026-09-11"],
  [439, 'fecha_revision', "03/07/0205", "03/07/2025"],
  [550, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [551, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [552, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [553, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [554, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [555, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [556, 'fecha_revision', "16/017/2025", "16/07/2025"],
  [912, 'fecha_revision', "28/08/20258", "28/08/2025"],
  [936, 'fecha_revision', "30/08/3025", "30/08/2025"],
  [941, 'fecha_revision', "30/08/3025", "30/08/2025"],
  [2364, 'fecha_revision', "18/03/0206", "18/03/2026"],
  [2380, 'fecha_revision', "18/03/0206", "18/03/2026"],
  [2420, 'fecha_revision', "26/003/2026", "26/03/2026"],
  [2571, 'fecha_revision', "1604/2026", "26/04/2026"],
  [2576, 'fecha_revision', "22/04//2026", "22/04/2026"],
  [2595, 'fecha_revision', "/23/04/2026", "23/04/2026"],
  [2973, 'fecha_revision', "12/06/2029", "12/06/2026"],
  [2974, 'fecha_revision', "12/06/2029", "12/06/2026"],
  [2975, 'fecha_revision', "12/06/2029", "12/06/2026"],
  [2976, 'fecha_revision', "12/06/2029", "12/06/2026"],
  [3185, 'fecha_revision', "23/072026", "23/07/2026"],
  [3186, 'fecha_revision', "23/072026", "23/07/2026"]
];

async function main() {
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database, mode: sqlite3.OPEN_READWRITE });
  db.configure('busyTimeout', 15000);
  try {
    const carpeta = path.join(path.dirname(DB_PATH), 'respaldos');
    fs.mkdirSync(carpeta, { recursive: true });
    const respaldo = path.join(carpeta, `antes_corregir_fechas_garantias_${new Date().toISOString().slice(0, 23).replace(/[:T.]/g, '-')}.db`);
    await db.run('VACUUM INTO ?', [respaldo]);
    console.log(`Copia de la base: ${respaldo}`);

    const ahora = new Date().toISOString();
    let cambiadas = 0, yaEstaban = 0, noExisten = 0;
    await db.exec('BEGIN IMMEDIATE');
    try {
      for (const [id, campo, mala, buena] of CORRECCIONES) {
        if (!['fecha_reporte', 'fecha_revision'].includes(campo)) throw new Error('Campo no permitido: ' + campo);
        const fila = await db.get(`SELECT id, no_garantia, ${campo} AS valor FROM garantias WHERE id = ?`, [id]);
        if (!fila) { noExisten++; console.log(`  - Registro ${id}: ya no existe.`); continue; }
        if (String(fila.valor == null ? '' : fila.valor) !== mala) {
          yaEstaban++;
          console.log(`  - Registro ${id} (${campo}): ya no tiene "${mala}" (tiene "${fila.valor}"), no se toca.`);
          continue;
        }
        await db.run(`UPDATE garantias SET ${campo} = ? WHERE id = ?`, [buena, id]);
        // FASE 2 (#107): si ya existe la columna normalizada, se mantiene al día
        // en el mismo cambio (si todavía no existe, el relleno de #107 la crea).
        if (campo === 'fecha_reporte') {
          const cols = await db.all('PRAGMA table_info(garantias)');
          if (cols.some(c => c.name === 'fecha_reporte_iso')) {
            await db.run('UPDATE garantias SET fecha_reporte_iso = ? WHERE id = ?', [normalizarFechaReporte(buena) || null, id]);
          }
        }
        const nombreCampo = campo === 'fecha_reporte' ? 'Fecha de reporte' : 'Fecha de revisión';
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
           VALUES ('Garantías', 'garantias', ?, 'Edición', ?, NULL, 'Sistema (corrección de fechas 16/12/2026)', ?)`,
          [fila.no_garantia || String(id), `${nombreCampo} del registro ${id}${fila.no_garantia ? ` (${fila.no_garantia})` : ''} corregida: "${mala}" → "${buena}" (fecha mal escrita, aprobado por Julio).`, ahora]);
        cambiadas++;
      }
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
    console.log(`Listo: ${cambiadas} fecha(s) corregida(s)` + (yaEstaban ? `, ${yaEstaban} ya estaban corregidas` : '') + (noExisten ? `, ${noExisten} registro(s) ya no existen` : '') + '.');
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('ERROR: ' + e.message + '. No se cambió nada (si alcanzó a sacar la copia, está en db\\respaldos).');
    process.exitCode = 1;
  });
}

// El mapa de correcciones también lo usa la MIGRACIÓN #105 de SQL Server
// (db/init.js), para no duplicar la lista en dos archivos.
module.exports = { CORRECCIONES };
