// ============ COPIA DE RESPALDO DIARIA DE LA BASE DE DATOS ============
// Segun MOTOR_BD del .env hace la copia con el motor que este en uso:
//
// SQLite (lo normal hasta ahora):
//   - Copia completa y consistente de db/base_datos.db en
//     db/respaldos/diario/base_datos_AAAA-MM-DD.db usando "VACUUM INTO",
//     que junta en un solo archivo lo que este en el -wal aunque la app
//     siguiera encendida.
//
// SQL Server (MOTOR_BD=sqlserver):
//   - Respaldo nativo con BACKUP DATABASE ... WITH COPY_ONLY, INIT, CHECKSUM
//     en db/respaldos/diario_sqlserver/sqlserver_<base>_AAAA-MM-DD.bak.
//   - Verifica el archivo con RESTORE VERIFYONLY ... WITH CHECKSUM usando
//     sqlcmd con la sesion de Windows (el usuario que corre la tarea).
//   - La cuenta del servicio SQL Server (NT Service\MSSQLSERVER) necesita
//     permiso de escritura en diario_sqlserver; se concedio el 18/12/2026
//     con: icacls "<carpeta>" /grant "NT Service\MSSQLSERVER:(OI)(CI)M"
//     (si no, BACKUP falla con "operating system error 5").
//
// En los dos motores:
//   - Borra las copias diarias de mas de 30 dias (solo archivos con el
//     nombre que crea este script).
//   - Guarda otra copia en la red (RUTA_RESPALDOS_RED): SQLite directo en
//     "Respaldos App Plast Innova" y SQL Server en "Respaldos App Plast
//     Innova\SQLServer". Si la red no responde, la copia local ya quedo y
//     solo se anota el aviso.
//   - Copia las firmas/imagenes que M-2 extrajo a
//     "<CARPETA_FORMATOS_ENTREGAS>\base64" con un espejo incremental:
//     los archivos se llaman por hash de su contenido, asi que solo se
//     copian los que faltan y nunca se sobrescribe nada. Va a
//     db/respaldos/base64 y a "Respaldos App Plast Innova\base64". Si la
//     carpeta no existe (M-2 aun no extraido o ruta distinta), solo avisa.
//   - Las demas copias de db/respaldos (antes_*, sqlserver_fase*, etc.) no
//     se borran nunca desde aqui.
//
// Uso (desde la carpeta de la app):
//   node scripts/respaldar_base.js
//
// Para volver a una copia SQLite: apagar la app y reemplazar
// db/base_datos.db por la copia elegida (borrando base_datos.db-wal y
// base_datos.db-shm). Para SQL Server: restaurar el .bak con SSMS o
// RESTORE DATABASE.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DB_PATH } = require('../settings/paths');
const { motorBd } = require('../db/connection');

const DIAS_A_GUARDAR = 30;
const RUTA_RESPALDOS_RED = process.env.RUTA_RESPALDOS_RED
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\Proyectos aplicaciones\\Respaldos App Plast Innova';
const RUTA_RESPALDOS_RED_SQLSERVER = process.env.RUTA_RESPALDOS_RED_SQLSERVER
  || path.join(RUTA_RESPALDOS_RED, 'SQLServer');
// M-2: firmas e imagenes de los formatos de entrega extraidas a archivos.
const CARPETA_FORMATOS_ENTREGAS = process.env.CARPETA_FORMATOS_ENTREGAS
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\4.Entregas de producto';
const RUTA_RESPALDOS_BASE64 = path.join(path.dirname(DB_PATH), 'respaldos', 'base64');

// Borra de "carpeta" los archivos que cumplan el patron de nombre de este
// script y tengan mas de DIAS_A_GUARDAR dias. Devuelve cuantos borro.
function borrarViejas(carpeta, patron = /^base_datos_\d{4}-\d{2}-\d{2}\.db$/) {
  const limite = Date.now() - DIAS_A_GUARDAR * 24 * 60 * 60 * 1000;
  let borradas = 0;
  for (const nombre of fs.readdirSync(carpeta)) {
    if (!patron.test(nombre)) continue;
    const ruta = path.join(carpeta, nombre);
    if (fs.statSync(ruta).mtimeMs < limite) {
      fs.unlinkSync(ruta);
      borradas++;
    }
  }
  return borradas;
}

async function respaldarSqlite() {
  const sqlite3 = require('sqlite3');
  const { open } = require('sqlite');
  const carpeta = path.join(path.dirname(DB_PATH), 'respaldos', 'diario');
  fs.mkdirSync(carpeta, { recursive: true });

  // Fecha local del equipo (Colombia) en formato AAAA-MM-DD.
  const hoy = new Date().toLocaleDateString('sv-SE');
  const destino = path.join(carpeta, `base_datos_${hoy}.db`);
  // VACUUM INTO no sobrescribe: si hoy ya se hizo una copia, se reemplaza.
  if (fs.existsSync(destino)) fs.unlinkSync(destino);

  const inicio = Date.now();
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
  try {
    await db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
  } finally {
    await db.close();
  }
  const mb = (fs.statSync(destino).size / 1024 / 1024).toFixed(1);
  console.log(`[${new Date().toLocaleString('es-CO')}] Copia creada: ${destino} (${mb} MB, ${((Date.now() - inicio) / 1000).toFixed(0)} s)`);

  // Borrar las copias diarias viejas (solo archivos con el nombre de este script).
  const borradas = borrarViejas(carpeta);
  if (borradas) console.log(`Se borraron ${borradas} copia(s) de mas de ${DIAS_A_GUARDAR} dias.`);

  // Copia en la red (P:). Si falla, la copia local ya quedo: solo se avisa.
  try {
    fs.mkdirSync(RUTA_RESPALDOS_RED, { recursive: true });
    const inicioRed = Date.now();
    const destinoRed = path.join(RUTA_RESPALDOS_RED, path.basename(destino));
    fs.copyFileSync(destino, destinoRed);
    console.log(`Copia en la red: ${destinoRed} (${((Date.now() - inicioRed) / 1000).toFixed(0)} s)`);
    const borradasRed = borrarViejas(RUTA_RESPALDOS_RED);
    if (borradasRed) console.log(`En la red se borraron ${borradasRed} copia(s) de mas de ${DIAS_A_GUARDAR} dias.`);
  } catch (e) {
    console.error(`AVISO: no se pudo guardar la copia en la red (${RUTA_RESPALDOS_RED}): ${e.message}. La copia local si quedo.`);
  }
}

function escaparRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escaparSql(s) {
  return String(s).replace(/'/g, "''");
}

function escaparIdentificador(s) {
  return `[${String(s).replace(/\]/g, ']]')}]`;
}

async function respaldarSqlServer() {
  const mssql = require('mssql');
  const servidor = process.env.MSSQL_SERVER || 'localhost';
  const puerto = Number(process.env.MSSQL_PORT || 1433);
  const base = process.env.MSSQL_DATABASE;
  const usuario = process.env.MSSQL_USER;
  const clave = process.env.MSSQL_PASSWORD;
  const faltan = [['MSSQL_DATABASE', base], ['MSSQL_USER', usuario], ['MSSQL_PASSWORD', clave]]
    .filter(([, v]) => !v).map(([k]) => k);
  if (faltan.length) throw new Error(`Faltan en el .env: ${faltan.join(', ')}`);

  const carpeta = path.join(path.dirname(DB_PATH), 'respaldos', 'diario_sqlserver');
  fs.mkdirSync(carpeta, { recursive: true });
  const hoy = new Date().toLocaleDateString('sv-SE');
  const baseSegura = base.replace(/[^A-Za-z0-9_-]/g, '_');
  const nombreArchivo = `sqlserver_${baseSegura}_${hoy}.bak`;
  const destino = path.join(carpeta, nombreArchivo);
  // Si hoy ya se hizo una copia, se reemplaza (INIT sobrescribe el archivo).
  if (fs.existsSync(destino)) fs.unlinkSync(destino);

  console.log(`[${new Date().toLocaleString('es-CO')}] Respaldo SQL Server: base "${base}" en ${servidor}:${puerto}...`);
  const inicio = Date.now();
  const pool = new mssql.ConnectionPool({
    server: servidor,
    port: puerto,
    database: base,
    user: usuario,
    password: clave,
    options: { encrypt: true, trustServerCertificate: String(process.env.MSSQL_TRUST_CERT || '').toLowerCase() === 'true' },
    requestTimeout: 0,
  });
  await pool.connect();
  try {
    await pool.request().query(
      `BACKUP DATABASE ${escaparIdentificador(base)} TO DISK = N'${escaparSql(destino)}' WITH COPY_ONLY, INIT, CHECKSUM`
    );
  } catch (e) {
    const msg = String(e.message || '');
    if (/operating system error 5|access is denied|acceso denegado/i.test(msg)) {
      throw new Error(`${msg} (revisa que la cuenta del servicio SQL Server tenga permiso de escritura en ${carpeta})`);
    }
    throw e;
  } finally {
    await pool.close();
  }
  const mb = (fs.statSync(destino).size / 1024 / 1024).toFixed(1);
  console.log(`[${new Date().toLocaleString('es-CO')}] Copia SQL Server creada: ${destino} (${mb} MB, ${((Date.now() - inicio) / 1000).toFixed(1)} s)`);

  // Verificar que el .bak se puede leer completo (RESTORE VERIFYONLY).
  // RESTORE VERIFYONLY exige permiso CREATE DATABASE, que "migrador" no
  // tiene; por eso se usa sqlcmd con la sesion de Windows (sysadmin local).
  const consulta = `SET NOCOUNT ON; RESTORE VERIFYONLY FROM DISK = N'${escaparSql(destino)}' WITH CHECKSUM;`;
  try {
    execFileSync('sqlcmd', ['-S', `${servidor},${puerto}`, '-E', '-C', '-b', '-Q', consulta], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log('Copia SQL Server verificada (RESTORE VERIFYONLY WITH CHECKSUM): OK');
  } catch (e) {
    const detalle = `${e.stdout || ''} ${e.stderr || ''}`.trim() || e.message;
    throw new Error(`El respaldo se creo pero NO paso la verificacion: ${detalle}`);
  }

  // Borrar las copias diarias viejas de esta misma base.
  const patron = new RegExp(`^sqlserver_${escaparRegex(baseSegura)}_\\d{4}-\\d{2}-\\d{2}\\.bak$`);
  const borradas = borrarViejas(carpeta, patron);
  if (borradas) console.log(`Se borraron ${borradas} copia(s) de mas de ${DIAS_A_GUARDAR} dias.`);

  // Copia en la red (P:\...\Respaldos App Plast Innova\SQLServer). Si falla,
  // la copia local ya quedo verificada: solo se avisa.
  try {
    fs.mkdirSync(RUTA_RESPALDOS_RED_SQLSERVER, { recursive: true });
    const inicioRed = Date.now();
    const destinoRed = path.join(RUTA_RESPALDOS_RED_SQLSERVER, nombreArchivo);
    fs.copyFileSync(destino, destinoRed);
    console.log(`Copia en la red: ${destinoRed} (${((Date.now() - inicioRed) / 1000).toFixed(1)} s)`);
    const borradasRed = borrarViejas(RUTA_RESPALDOS_RED_SQLSERVER, patron);
    if (borradasRed) console.log(`En la red se borraron ${borradasRed} copia(s) de mas de ${DIAS_A_GUARDAR} dias.`);
  } catch (e) {
    console.error(`AVISO: no se pudo guardar la copia en la red (${RUTA_RESPALDOS_RED_SQLSERVER}): ${e.message}. La copia local si quedo.`);
  }
}

// Copia a "destino" los archivos de "origen" que aun no existan (espejo
// incremental). En M-2 cada archivo se llama por el hash de su contenido,
// asi que un mismo nombre siempre tiene el mismo contenido: nunca se
// sobrescribe y lo que se borre en el origen queda guardado en el respaldo.
function espejoIncremental(origen, destino) {
  let copiados = 0;
  let bytes = 0;
  fs.mkdirSync(destino, { recursive: true });
  const recorrer = (rel) => {
    const carpetaOrigen = rel ? path.join(origen, rel) : origen;
    for (const entrada of fs.readdirSync(carpetaOrigen, { withFileTypes: true })) {
      const relHijo = rel ? path.join(rel, entrada.name) : entrada.name;
      const absOrigen = path.join(origen, relHijo);
      const absDestino = path.join(destino, relHijo);
      if (entrada.isDirectory()) {
        fs.mkdirSync(absDestino, { recursive: true });
        recorrer(relHijo);
      } else if (!fs.existsSync(absDestino)) {
        fs.copyFileSync(absOrigen, absDestino);
        copiados++;
        bytes += fs.statSync(absDestino).size;
      }
    }
  };
  recorrer('');
  return { copiados, mb: (bytes / 1024 / 1024).toFixed(1) };
}

// Copia las firmas/imagenes de M-2 (<CARPETA_FORMATOS_ENTREGAS>\base64) a
// db/respaldos/base64 y a la red. No borra nada: son archivos inmutables.
function respaldarBase64() {
  const origen = path.join(CARPETA_FORMATOS_ENTREGAS, 'base64');
  if (!fs.existsSync(origen)) {
    console.log(`AVISO: no existe ${origen} (M-2 sin extraer o ruta distinta). Se omite la copia de firmas/imagenes.`);
    return;
  }
  const inicio = Date.now();
  const local = espejoIncremental(origen, RUTA_RESPALDOS_BASE64);
  console.log(`[${new Date().toLocaleString('es-CO')}] Copia base64 (firmas/imagenes M-2): ${local.copiados} archivo(s) nuevo(s), ${local.mb} MB en ${RUTA_RESPALDOS_BASE64} (${((Date.now() - inicio) / 1000).toFixed(1)} s)`);

  try {
    const destinoRed = path.join(RUTA_RESPALDOS_RED, 'base64');
    const red = espejoIncremental(origen, destinoRed);
    console.log(`Copia base64 en la red: ${red.copiados} archivo(s) nuevo(s), ${red.mb} MB en ${destinoRed}`);
  } catch (e) {
    console.error(`AVISO: no se pudo guardar la copia base64 en la red (${RUTA_RESPALDOS_RED}): ${e.message}. La copia local si quedo.`);
  }
}

async function main() {
  if (motorBd() === 'sqlserver') await respaldarSqlServer();
  else await respaldarSqlite();

  try {
    respaldarBase64();
  } catch (e) {
    console.error(`[${new Date().toLocaleString('es-CO')}] ERROR en la copia base64 (firmas/imagenes M-2): ${e.message}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`[${new Date().toLocaleString('es-CO')}] ERROR en la copia de respaldo: ${e.message}`);
  process.exit(1);
});
