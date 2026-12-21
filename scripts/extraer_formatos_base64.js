// ============ EXTRAER BASE64 DE FORMATOS A ARCHIVOS (M-2, mantenimiento) ============
// Las filas antiguas de formatos_registros que quedaron con las firmas/imagenes
// como data URL base64 dentro de data_json se pasan al mismo formato M-2 que
// usa la app al guardar: archivos por hash en
// "<CARPETA_FORMATOS_ENTREGAS>/base64/" y una marca "__archivo_b64__:<archivo>"
// en el JSON. La app sigue leyendo igual las filas inline; esto solo baja el
// tamano de la base.
//
// Por defecto SOLO LEE (dry-run): no modifica la base ni crea archivos.
// Con --aplicar:
//   1. Hace y verifica una copia completa:
//      - SQLite: VACUUM INTO en
//        db/respaldos/base_datos_antes_extraer_base64_<sello>.db.
//      - SQL Server (MOTOR_BD=sqlserver del .env): BACKUP DATABASE ... WITH
//        COPY_ONLY, CHECKSUM en
//        db/respaldos/diario_sqlserver/sqlserver_<base>_antes_extraer_base64_<sello>.bak,
//        verificada con RESTORE VERIFYONLY WITH CHECKSUM por sqlcmd -E (la
//        misma mecanica de scripts/respaldar_base.js).
//   2. Extrae los archivos y comprueba que cada fila se expande exactamente
//      igual que antes de cambiarla.
//   3. Solo si todas las filas cuadran actualiza data_json en una transaccion.
//
// Uso (desde la carpeta de la app):
//   node scripts/extraer_formatos_base64.js [--db <ruta>]
//   node scripts/extraer_formatos_base64.js --aplicar [--db <ruta>]
// Con MOTOR_BD=sqlserver en el .env usa SQL Server (--db no aplica).
const fs = require('fs');
const path = require('path');
const util = require('util');
const { execFileSync } = require('child_process');
const paths = require('../settings/paths');
const { DB_PATH } = paths;
const {
  CARPETA_FORMATOS, MARCA, UMBRAL, carpetaBase64, extraerDeDataJson, expandirDeDataJson,
} = require('../utils/formatosBase64');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

const RE_DATA_URL = /^data:([^;,]+);base64,/;

function argValor(nombre) {
  const i = process.argv.indexOf(nombre);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) throw new Error(`Falta el valor de ${nombre}`);
  return v;
}

// Recorre un objeto JSON ya parseado y cuenta data URLs grandes y marcas.
function analizarObjeto(obj, acc) {
  if (typeof obj === 'string') {
    if (obj.startsWith(MARCA)) acc.marcas++;
    else if (RE_DATA_URL.test(obj)) {
      const m = obj.match(/^data:([^;,]+);base64,([\s\S]+)$/);
      const largo = m ? m[2].trim().length : 0;
      if (largo >= UMBRAL) { acc.inline++; acc.chars += largo; }
    }
    return;
  }
  if (Array.isArray(obj)) { for (const v of obj) analizarObjeto(v, acc); return; }
  if (obj && typeof obj === 'object') for (const k of Object.keys(obj)) analizarObjeto(obj[k], acc);
}

function analizarTexto(texto) {
  const acc = { inline: 0, chars: 0, marcas: 0, jsonValido: true };
  if (!texto || typeof texto !== 'string') return acc;
  let obj;
  try { obj = JSON.parse(texto); } catch (e) { acc.jsonValido = false; return acc; }
  analizarObjeto(obj, acc);
  return acc;
}

function selloFecha(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function copiaSeguridad(dbPath) {
  const carpeta = path.join(path.dirname(dbPath), 'respaldos');
  fs.mkdirSync(carpeta, { recursive: true });
  let destino = path.join(carpeta, `base_datos_antes_extraer_base64_${selloFecha()}.db`);
  for (let n = 2; fs.existsSync(destino); n++) {
    destino = path.join(carpeta, `base_datos_antes_extraer_base64_${selloFecha()}_${n}.db`);
  }
  const lector = await open({ filename: dbPath, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
  try {
    lector.configure('busyTimeout', 15000);
    await lector.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    const cuentaOrigen = (await lector.get('SELECT COUNT(*) AS n FROM formatos_registros')).n;
    const copia = await open({ filename: destino, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
    try {
      const integ = await copia.get('PRAGMA integrity_check');
      const cuentaCopia = (await copia.get('SELECT COUNT(*) AS n FROM formatos_registros')).n;
      if (!integ || integ.integrity_check !== 'ok') throw new Error('la copia no paso PRAGMA integrity_check');
      if (Number(cuentaCopia) !== Number(cuentaOrigen)) throw new Error('la copia no tiene las mismas filas de formatos_registros');
    } finally { await copia.close(); }
  } catch (e) {
    if (lector) await lector.close().catch(() => {});
    throw new Error(`No se pudo hacer/verificar la copia de seguridad (${destino}): ${e.message}`);
  }
  await lector.close();
  return destino;
}

// ------------------------------------------------------------ SQL Server
function esMotorSqlServer() {
  return String(process.env.MOTOR_BD || 'sqlite').trim().toLowerCase() === 'sqlserver';
}

function escaparSql(s) {
  return String(s).replace(/'/g, "''");
}

function escaparIdentificador(s) {
  return `[${String(s).replace(/\]/g, ']]')}]`;
}

async function conectarSqlServer() {
  const mssql = require('mssql');
  const base = process.env.MSSQL_DATABASE;
  const usuario = process.env.MSSQL_USER;
  const clave = process.env.MSSQL_PASSWORD;
  const faltan = [['MSSQL_DATABASE', base], ['MSSQL_USER', usuario], ['MSSQL_PASSWORD', clave]]
    .filter(([, v]) => !v).map(([k]) => k);
  if (faltan.length) throw new Error(`Faltan en el .env: ${faltan.join(', ')}`);
  const pool = new mssql.ConnectionPool({
    server: process.env.MSSQL_SERVER || 'localhost',
    port: Number(process.env.MSSQL_PORT || 1433),
    database: base,
    user: usuario,
    password: clave,
    options: {
      encrypt: true,
      trustServerCertificate: String(process.env.MSSQL_TRUST_CERT || '').toLowerCase() === 'true',
    },
    requestTimeout: 0,
    pool: { max: 1, min: 0 },
  });
  return pool.connect();
}

async function leerFilasSqlServer(pool) {
  const r = await pool.request().query('SELECT id, data_json FROM calidad.formatos_registros ORDER BY id');
  return r.recordset.map(f => ({ id: f.id, data_json: f.data_json }));
}

async function copiaSeguridadSqlServer(pool) {
  const base = process.env.MSSQL_DATABASE;
  const servidor = process.env.MSSQL_SERVER || 'localhost';
  const puerto = Number(process.env.MSSQL_PORT || 1433);
  const carpeta = path.join(path.dirname(DB_PATH), 'respaldos', 'diario_sqlserver');
  fs.mkdirSync(carpeta, { recursive: true });
  const baseSegura = base.replace(/[^A-Za-z0-9_-]/g, '_');
  let destino = path.join(carpeta, `sqlserver_${baseSegura}_antes_extraer_base64_${selloFecha()}.bak`);
  for (let n = 2; fs.existsSync(destino); n++) {
    destino = path.join(carpeta, `sqlserver_${baseSegura}_antes_extraer_base64_${selloFecha()}_${n}.bak`);
  }
  await pool.request().query(
    `BACKUP DATABASE ${escaparIdentificador(base)} TO DISK = N'${escaparSql(destino)}' WITH COPY_ONLY, INIT, CHECKSUM`
  );
  if (!fs.existsSync(destino) || !fs.statSync(destino).size) {
    throw new Error(`El BACKUP no creo el archivo esperado: ${destino}`);
  }
  // RESTORE VERIFYONLY exige CREATE DATABASE; se usa la sesion de Windows
  // (sysadmin local) igual que scripts/respaldar_base.js.
  const consulta = `SET NOCOUNT ON; RESTORE VERIFYONLY FROM DISK = N'${escaparSql(destino)}' WITH CHECKSUM;`;
  try {
    execFileSync('sqlcmd', ['-S', `${servidor},${puerto}`, '-E', '-C', '-b', '-Q', consulta], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 10 * 1024 * 1024,
    });
  } catch (e) {
    const detalle = `${e.stdout || ''} ${e.stderr || ''}`.trim() || e.message;
    throw new Error(`El respaldo se creo pero no paso RESTORE VERIFYONLY WITH CHECKSUM: ${detalle}`);
  }
  return destino;
}

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  const dbArg = argValor('--db');
  const motorSql = esMotorSqlServer();
  const dbPath = dbArg ? path.resolve(dbArg) : DB_PATH;
  if (motorSql && dbArg) throw new Error('Con MOTOR_BD=sqlserver no se usa --db: la base es la del .env (MSSQL_DATABASE).');
  console.log('=== EXTRAER BASE64 DE FORMATOS (M-2) ===');
  if (motorSql) {
    console.log(`Motor: SQL Server (${process.env.MSSQL_SERVER || 'localhost'}:${Number(process.env.MSSQL_PORT || 1433)} / ${process.env.MSSQL_DATABASE} / esquema calidad)`);
  } else {
    console.log('Motor: SQLite');
    console.log('Base:', dbPath);
  }
  console.log('Carpeta de archivos:', carpetaBase64(), `(umbral ${UMBRAL} caracteres base64)`);
  console.log('Modo:', aplicar ? 'APLICAR (copia de seguridad + extraccion + actualizacion)' : 'DRY-RUN (solo lee; usa --aplicar para modificar)');

  let pool = null;
  try {
    let filas;
    if (motorSql) {
      pool = await conectarSqlServer();
      filas = await leerFilasSqlServer(pool);
    } else {
      if (!fs.existsSync(dbPath)) throw new Error('No existe la base: ' + dbPath);
      const lector = await open({ filename: dbPath, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
      try {
        lector.configure('busyTimeout', 15000);
        filas = await lector.all('SELECT id, data_json FROM formatos_registros ORDER BY id');
      } finally { await lector.close(); }
    }

    const resumen = { filas: 0, conInline: 0, inline: 0, chars: 0, conMarcas: 0, jsonInvalido: 0, inlineChars: 0 };
    for (const f of filas) {
      resumen.filas++;
      const a = analizarTexto(f.data_json);
      if (!a.jsonValido) { resumen.jsonInvalido++; continue; }
      if (a.inline > 0) { resumen.conInline++; resumen.inline += a.inline; resumen.chars += a.chars; }
      if (a.marcas > 0) resumen.conMarcas++;
    }
  const mbInline = (resumen.chars / 1024 / 1024).toFixed(2);
  console.log(`Filas en formatos_registros: ${resumen.filas}`);
  console.log(`  con base64 inline pendiente de extraer: ${resumen.conInline} fila(s), ${resumen.inline} data URL(s), ${mbInline} MB de base64`);
  console.log(`  con marcas __archivo_b64__ ya extraidas: ${resumen.conMarcas} fila(s)`);
  if (resumen.jsonInvalido) console.log(`  con data_json no JSON (se dejan intactas): ${resumen.jsonInvalido}`);
  let archivosCarpeta = 0;
  try { archivosCarpeta = fs.readdirSync(carpetaBase64()).filter(n => fs.statSync(path.join(carpetaBase64(), n)).isFile()).length; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  console.log(`Archivos actuales en la carpeta base64: ${archivosCarpeta}`);
  if (resumen.conInline === 0) {
    console.log('Nada pendiente por extraer. No se modifico la base.');
    return;
  }
    if (!aplicar) {
      console.log('\nDRY-RUN: no se modifico la base ni se escribieron archivos.');
      console.log('Para aplicar: node scripts/extraer_formatos_base64.js --aplicar' + (motorSql ? '' : (dbArg ? ` --db "${dbPath}"` : '')));
      return;
    }

    console.log('\n1) Copia de seguridad antes de extraer...');
    const respaldo = motorSql ? await copiaSeguridadSqlServer(pool) : await copiaSeguridad(dbPath);
    console.log('   copia verificada:', respaldo, `(${(fs.statSync(respaldo).size / 1024 / 1024).toFixed(1)} MB)`);

  console.log('2) Extrayendo archivos y comprobando que cada fila se expande igual...');
  const cambios = [];
  let archivosExtraidos = 0, bytesExtraidos = 0;
  for (const f of filas) {
    if (!f.data_json) continue;
    const antes = analizarTexto(f.data_json);
    if (!antes.jsonValido || antes.inline === 0) continue;
    let resultado;
    try {
      resultado = await extraerDeDataJson(f.data_json);
      if (!resultado.extraidos) continue;
      const expandido = await expandirDeDataJson(resultado.texto);
      if (!util.isDeepStrictEqual(JSON.parse(f.data_json), JSON.parse(expandido))) {
        throw new Error('la fila expandida no coincide con la original');
      }
    } catch (e) {
      throw new Error(`Fila ${f.id}: ${e.message}. No se actualizo la base (copia en ${respaldo}).`);
    }
    cambios.push({ id: f.id, data_json: resultado.texto });
    archivosExtraidos += resultado.extraidos;
    bytesExtraidos += resultado.bytes;
  }
  if (!cambios.length) {
    console.log('No hubo filas que actualizar. No se modifico la base.');
    return;
  }

    console.log(`3) Actualizando ${cambios.length} fila(s) en una transaccion...`);
    if (motorSql) {
      const mssql = require('mssql');
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      try {
        for (const c of cambios) {
          const original = filas.find(f => String(f.id) === String(c.id));
          if (!original) throw new Error(`no se encontro la fila original ${c.id}`);
          const req = new mssql.Request(tx);
          req.input('json', mssql.NVarChar(mssql.MAX), c.data_json);
          req.input('old', mssql.NVarChar(mssql.MAX), original.data_json);
          req.input('id', mssql.NVarChar(256), c.id);
          const r = await req.query(
            'UPDATE calidad.formatos_registros SET data_json = @json WHERE id = @id AND data_json = @old AND DATALENGTH(data_json) = DATALENGTH(@old)'
          );
          const n = r.rowsAffected && r.rowsAffected[0];
          if (n !== 1) throw new Error(`la fila ${c.id} no se actualizo (cambios=${n})`);
        }
        await tx.commit();
      } catch (e) {
        try { await tx.rollback(); } catch (_) { /* ya se deshizo */ }
        throw e;
      }
    } else {
      const db = await open({ filename: dbPath, driver: sqlite3.Database, mode: sqlite3.OPEN_READWRITE });
      try {
        db.configure('busyTimeout', 15000);
        await db.exec('BEGIN IMMEDIATE');
        try {
          for (const c of cambios) {
            const r = await db.run('UPDATE formatos_registros SET data_json = ? WHERE id = ?', [c.data_json, c.id]);
            if (!r || Number(r.changes) !== 1) throw new Error(`la fila ${c.id} no se actualizo (cambios=${r && r.changes})`);
          }
          await db.exec('COMMIT');
        } catch (e) {
          await db.exec('ROLLBACK').catch(() => {});
          throw e;
        }
      } finally { await db.close(); }
    }

    console.log('\nListo:');
    console.log(`  filas actualizadas: ${cambios.length}`);
    console.log(`  data URL(s) extraidas: ${archivosExtraidos} (${(bytesExtraidos / 1024 / 1024).toFixed(2)} MB escritos/reutilizados)`);
    console.log('  carpeta de archivos:', carpetaBase64());
    console.log('  copia previa:', respaldo);
  } finally {
    if (pool) { try { await pool.close(); } catch (_) { /* ya cerrado */ } }
  }
}

main().catch(e => { console.error('\nERROR:', e.message); process.exit(1); });
