// ======================== PREPARAR EL ESQUEMA DE SQL SERVER ========================
// 19/12/2026 (auditoría SQL Server, pedido por Julio): corre SOLO las
// migraciones de arranque de la app (inicializarBaseDatos) contra la base de
// SQL Server indicada en MSSQL_DATABASE y termina. No abre el servidor web,
// ni WhatsApp, ni tareas automáticas, ni lee los Excel.
//
// Para qué sirve: antes de copiar los datos de SQLite a una base de SQL
// Server (migrar_a_sqlserver.js), esa base tiene que tener las mismas tablas
// y columnas que SQLite. Las tablas y columnas nuevas (por ejemplo la tabla de
// lotes, #113, o lote_id, #114) las crean estas migraciones; si la base no se
// prepara antes, la copia se detiene o deja tablas sin cargar.
//
// Uso (lo llama preparar_corte_sqlserver.cmd):
//   set MOTOR_BD=sqlserver
//   set MSSQL_DATABASE=calidad_produccion
//   node scripts\preparar_esquema_sqlserver.js
// Sale con código 0 si todo terminó y 1 si algo falló.
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

(async () => {
  if (String(process.env.MOTOR_BD || '').trim().toLowerCase() !== 'sqlserver') {
    console.error('\nEste script es solo para SQL Server: falta MOTOR_BD=sqlserver.\n');
    process.exit(1);
  }
  if (!process.env.MSSQL_DATABASE) {
    console.error('\nFalta MSSQL_DATABASE (la base de SQL Server a preparar).\n');
    process.exit(1);
  }
  console.log(`\nPreparando el esquema de SQL Server en la base "${process.env.MSSQL_DATABASE}" (solo migraciones de arranque)...\n`);
  const { inicializarBaseDatos } = require('../db/init');
  const inicio = Date.now();
  await inicializarBaseDatos();
  console.log(`\nEsquema listo en "${process.env.MSSQL_DATABASE}" (${Math.round((Date.now() - inicio) / 1000)} s).\n`);
  try { await require('../db/connection').getDb().close(); } catch (e) { /* ya cerrada */ }
  process.exit(0);
})().catch((e) => {
  console.error('\nNo se pudo preparar el esquema:', e && e.message ? e.message : e, '\n');
  process.exit(1);
});
