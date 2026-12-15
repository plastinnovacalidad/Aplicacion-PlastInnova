// ============ COMPACTAR LA BASE DE DATOS (SQLite) — 11/12/2026 ============
// La base tenía unos 41 MB de páginas vacías: datos que se borraron (por
// ejemplo con la MIGRACIÓN #80) dejan su espacio libre dentro del archivo y
// SQLite no lo devuelve al disco por sí solo. "VACUUM" reescribe la base sin
// ese espacio. Los datos no cambian.
//
// Se corre con la APP APAGADA (compactar_base.cmd lo revisa). Pasos:
//   1. Copia de seguridad en db/respaldos/antes_compactar_<fecha>.db
//   2. Revisa que la base esté sana (integrity_check). Si no, no toca nada.
//   3. VACUUM y muestra el tamaño antes y después.
//
// Uso (desde la carpeta de la app):  node scripts/compactar_base.js
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { DB_PATH } = require('../settings/paths');

const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB';

async function main() {
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database, mode: sqlite3.OPEN_READWRITE });
  // Si la app sigue encendida, en vez de esperar se falla de una vez.
  db.configure('busyTimeout', 3000);
  try {
    const pag = (await db.get('PRAGMA page_size')).page_size;
    const total = (await db.get('PRAGMA page_count')).page_count;
    const libres = (await db.get('PRAGMA freelist_count')).freelist_count;
    console.log(`Base: ${DB_PATH}`);
    console.log(`Tamaño actual: ${mb(total * pag)} (de eso, ${mb(libres * pag)} es espacio vacío)`);

    // 1. Respaldo
    const carpeta = path.join(path.dirname(DB_PATH), 'respaldos');
    fs.mkdirSync(carpeta, { recursive: true });
    const destino = path.join(carpeta, `antes_compactar_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
    await db.run('VACUUM INTO ?', [destino]);
    console.log(`Respaldo: ${destino} (${mb(fs.statSync(destino).size)})`);

    // 2. Revisión
    const rev = await db.all('PRAGMA integrity_check');
    if (!(rev.length === 1 && rev[0].integrity_check === 'ok')) {
      console.error('La revisión encontró problemas. NO se compactó. Detalle:');
      rev.slice(0, 20).forEach(r => console.error('  ' + r.integrity_check));
      process.exitCode = 1;
      return;
    }
    console.log('Revisión: la base está sana.');

    // 3. Compactar (pasa primero lo del -wal a la base)
    const inicio = Date.now();
    await db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    await db.exec('VACUUM');
    await db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const despues = (await db.get('PRAGMA page_count')).page_count * pag;
    console.log(`Listo en ${((Date.now() - inicio) / 1000).toFixed(0)} s. Tamaño nuevo: ${mb(despues)}.`);
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  if (/SQLITE_BUSY|locked/i.test(e.message)) {
    console.error('La base está en uso: cierra la app (ventana "Plast Innova - App") y vuelve a intentar. No se cambió nada.');
  } else {
    console.error('ERROR al compactar: ' + e.message + '. Si alcanzó a hacer el respaldo, está en db\\respaldos.');
  }
  process.exitCode = 1;
});
