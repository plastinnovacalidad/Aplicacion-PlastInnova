// ============ LIMPIEZA DE RESPALDOS VIEJOS (Fase 3, auditoria 18/12/2026) ============
// Inventario y limpieza de db/respaldos/. Por defecto SOLO LEE: no borra nada.
// Con --aplicar borra unicamente las categorias seguras:
//   1) Copias diarias de diario/ de mas de 30 dias con el nombre de
//      scripts/respaldar_base.js (misma politica que ese script ya aplica).
//   2) Copias diarias de diario_sqlserver/ de mas de 30 dias con el nombre
//      sqlserver_<base>_AAAA-MM-DD.bak (misma rotacion de respaldar_base.js).
//   3) Duplicados exactos en la raiz (mismo contenido, hash SHA-256): se
//      conserva una copia y las demas se listan como candidatas.
// Todo lo demas (copias antes_* de migraciones, copias previas a importar
// garantias, sqlserver_fase*, archivo/, base64/, resultados JSON) se CONSERVA.
// Lo que pasa de 90 dias se LISTA PARA REVISAR a mano, pero nunca se borra
// con --aplicar: una copia previa a una migracion/importacion requiere que
// una persona la revise.
//
// Uso (desde la carpeta de la app):
//   node scripts/limpiar_respaldos.js            (solo muestra el informe)
//   node scripts/limpiar_respaldos.js --aplicar  (borra solo lo candidato)
//   node scripts/limpiar_respaldos.js --raiz=<carpeta>   (opcional, pruebas)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIAS_DIARIO = 30;        // igual que scripts/respaldar_base.js (SQLite y SQL Server)
const DIAS_REVISION = 90;      // desde aqui solo se avisa para revision manual; no se borra
const PATRON_DIARIA_SQLITE = /^base_datos_\d{4}-\d{2}-\d{2}\.db$/;
const PATRON_DIARIA_SQLSERVER = /^sqlserver_(?!.*_antes_)[A-Za-z0-9_-]+_\d{4}-\d{2}-\d{2}\.bak$/;

function argValor(nombre) {
  const prefijo = nombre + '=';
  const conIgual = process.argv.find(a => a.startsWith(prefijo));
  if (conIgual) return conIgual.slice(prefijo.length);
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : null;
}

const RAIZ = path.resolve(argValor('--raiz') || path.join(__dirname, '..', 'db', 'respaldos'));

function tamanoArchivoMB(n) { return (n / 1024 / 1024).toFixed(1) + ' MB'; }

function listarCarpeta(carpeta) {
  if (!fs.existsSync(carpeta)) return [];
  return fs.readdirSync(carpeta, { withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => {
      const ruta = path.join(carpeta, e.name);
      const st = fs.statSync(ruta);
      return { nombre: e.name, ruta, bytes: st.size, fecha: st.mtime };
    });
}

function sha256(ruta) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(ruta);
    s.on('data', d => h.update(d));
    s.on('end', () => res(h.digest('hex')));
    s.on('error', rej);
  });
}

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  const ahora = Date.now();
  const limiteDiario = ahora - DIAS_DIARIO * 24 * 60 * 60 * 1000;
  const limiteRevision = ahora - DIAS_REVISION * 24 * 60 * 60 * 1000;
  console.log('=== RESPALDOS: ' + RAIZ + ' ===');
  console.log('Modo: ' + (aplicar ? 'APLICAR (borra solo candidatos seguros)' : 'DRY-RUN (no borra nada; usa --aplicar para borrar)'));
  console.log('');

  const candidatos = []; // {ruta, nombre, motivo, bytes}
  const revisar = [];

  // --- Copias diarias SQLite: politica de 30 dias (respaldar_base.js) ---
  const diario = listarCarpeta(path.join(RAIZ, 'diario'));
  let bytesDiario = 0;
  console.log(`-- diario/ (${diario.length} archivo(s), politica ${DIAS_DIARIO} dias) --`);
  for (const f of diario.sort((a, b) => a.nombre.localeCompare(b.nombre))) {
    bytesDiario += f.bytes;
    if (PATRON_DIARIA_SQLITE.test(f.nombre) && f.fecha.getTime() < limiteDiario) {
      candidatos.push({ ...f, motivo: `copia diaria SQLite de mas de ${DIAS_DIARIO} dias` });
      console.log(`  CANDIDATA ${f.nombre} (${tamanoArchivoMB(f.bytes)}, ${f.fecha.toISOString().slice(0, 10)})`);
    }
  }
  console.log(`  total diario/: ${tamanoArchivoMB(bytesDiario)}`);
  const diariosViejos = candidatos.filter(c => c.motivo.includes('diaria SQLite')).length;
  console.log(`  diarias SQLite viejas candidatas: ${diariosViejos}`);
  console.log('');

  // --- Copias diarias SQL Server y respaldos previos de esa carpeta ---
  const diarioSql = listarCarpeta(path.join(RAIZ, 'diario_sqlserver'));
  let bytesDiarioSql = 0;
  console.log(`-- diario_sqlserver/ (${diarioSql.length} archivo(s), politica diaria ${DIAS_DIARIO} dias) --`);
  for (const f of diarioSql.sort((a, b) => a.nombre.localeCompare(b.nombre))) {
    bytesDiarioSql += f.bytes;
    if (PATRON_DIARIA_SQLSERVER.test(f.nombre) && !/_antes_/i.test(f.nombre)) {
      if (f.fecha.getTime() < limiteDiario) {
        candidatos.push({ ...f, motivo: `copia diaria SQL Server de mas de ${DIAS_DIARIO} dias` });
        console.log(`  CANDIDATA ${f.nombre} (${tamanoArchivoMB(f.bytes)}, ${f.fecha.toISOString().slice(0, 10)})`);
      }
      continue;
    }
    // Cualquier otro .bak (antes_importar_garantias, antes_express, antes_migracion,
    // antes_split, etc.) NO se borra nunca automaticamente.
    if (f.fecha.getTime() < limiteRevision) {
      const motivo = /antes_importar_garantias/.test(f.nombre)
        ? `copia previa a importar garantias de mas de ${DIAS_REVISION} dias; revisar a mano`
        : `copia previa de SQL Server de mas de ${DIAS_REVISION} dias; revisar a mano`;
      revisar.push({ ...f, motivo });
    }
  }
  console.log(`  total diario_sqlserver/: ${tamanoArchivoMB(bytesDiarioSql)}`);
  const diariosSqlViejos = candidatos.filter(c => c.motivo.includes('diaria SQL Server')).length;
  console.log(`  diarias SQL Server viejas candidatas: ${diariosSqlViejos}`);
  console.log('  (las copias previas a importaciones/migraciones se conservan y solo se avisan despues de 90 dias)');
  console.log('');

  // --- Raiz: duplicados exactos por hash (conserva una copia) ---
  const raiz = listarCarpeta(RAIZ);
  let bytesRaiz = 0;
  console.log(`-- raiz db/respaldos/ (${raiz.length} archivo(s)) --`);
  const porTamano = new Map();
  for (const f of raiz) {
    bytesRaiz += f.bytes;
    if (!/\.(db|json|txt)$/i.test(f.nombre)) {
      revisar.push({ ...f, motivo: 'archivo lateral (-wal/-shm/-journal) o no clasificado; revisar a mano' });
      continue;
    }
    if (!porTamano.has(f.bytes)) porTamano.set(f.bytes, []);
    porTamano.get(f.bytes).push(f);
  }
  for (const [, grupo] of porTamano) {
    if (grupo.length < 2) continue;
    const hashes = new Map();
    for (const f of grupo) {
      const h = await sha256(f.ruta);
      if (!hashes.has(h)) hashes.set(h, []);
      hashes.get(h).push(f);
    }
    for (const [, iguales] of hashes) {
      if (iguales.length < 2) continue;
      iguales.sort((a, b) => a.nombre.localeCompare(b.nombre));
      const [conserva, ...extras] = iguales;
      console.log(`  duplicados exactos (${tamanoArchivoMB(conserva.bytes)} c/u): conserva ${conserva.nombre}`);
      for (const e of extras) {
        candidatos.push({ ...e, motivo: `duplicado exacto de ${conserva.nombre} (se conserva una copia)` });
        console.log(`    CANDIDATA ${e.nombre}`);
      }
    }
  }
  // Copias previas en la raiz (antes_*, *_antes_*): nunca se borran; aviso tras 90 dias.
  for (const f of raiz) {
    if (!/\.(db)$/i.test(f.nombre)) continue;
    if (!/^antes_|_antes_/i.test(f.nombre)) continue;
    if (f.fecha.getTime() >= limiteRevision) continue;
    if (candidatos.some(c => c.ruta === f.ruta)) continue;
    if (revisar.some(r => r.ruta === f.ruta)) continue;
    revisar.push({ ...f, motivo: `copia previa de mas de ${DIAS_REVISION} dias; revisar a mano` });
  }
  console.log(`  total raiz: ${tamanoArchivoMB(bytesRaiz)}`);
  console.log('');

  // --- Carpetas especiales: se conservan ---
  console.log('-- carpetas especiales (se conservan) --');
  let totalTodo = bytesDiario + bytesDiarioSql + bytesRaiz;
  if (fs.existsSync(RAIZ)) {
    for (const e of fs.readdirSync(RAIZ, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === 'diario' || e.name === 'diario_sqlserver') continue;
      const carpeta = path.join(RAIZ, e.name);
      const lista = listarCarpeta(carpeta);
      const bytes = lista.reduce((s, f) => s + f.bytes, 0);
      totalTodo += bytes;
      const nota = e.name === 'archivo' ? ' (permanente: evidencia de tablas archivadas)'
        : e.name === 'base64' ? ' (espejo M-2: no se borra)'
        : /^sqlserver_fase/.test(e.name) ? ' (exportaciones previas; revision manual desde 90 dias)'
        : '';
      console.log(`  ${e.name}/: ${lista.length} archivo(s), ${tamanoArchivoMB(bytes)}${nota}`);
      if (/^sqlserver_fase/.test(e.name)) {
        for (const f of lista) {
          if (f.fecha.getTime() < limiteRevision) {
            revisar.push({ ...f, motivo: `carpeta ${e.name}/ con mas de ${DIAS_REVISION} dias; revisar a mano` });
          }
        }
      }
    }
  }
  console.log('');
  console.log(`TOTAL db/respaldos/: ${tamanoArchivoMB(totalTodo)}`);

  const bytesCandidatos = candidatos.reduce((s, c) => s + c.bytes, 0);
  console.log(`\nCandidatas a borrar: ${candidatos.length} archivo(s), ${tamanoArchivoMB(bytesCandidatos)} recuperables.`);
  for (const c of candidatos) console.log(`  - ${path.relative(RAIZ, c.ruta)} (${tamanoArchivoMB(c.bytes)}) - ${c.motivo}`);
  if (revisar.length) {
    console.log(`\nPara revisar a mano (NO se borran con --aplicar): ${revisar.length}`);
    for (const r of revisar) console.log(`  - ${path.relative(RAIZ, r.ruta)} (${tamanoArchivoMB(r.bytes)}) - ${r.motivo}`);
  }
  console.log('\nConservadas por politica (nunca se borran con --aplicar): copias antes_* y previas a');
  console.log('importaciones/migraciones (solo aviso desde 90 dias), carpetas sqlserver_fase*,');
  console.log('archivo/, base64/ y resultados JSON.');

  if (!aplicar) {
    console.log('\nDRY-RUN: no se borro nada. Para aplicar solo las candidatas: node scripts/limpiar_respaldos.js --aplicar');
    return;
  }

  console.log('\n--aplicar: borrando solo las candidatas listadas arriba...');
  for (const c of candidatos) {
    fs.unlinkSync(c.ruta);
    console.log('  borrado:', path.relative(RAIZ, c.ruta));
  }
  console.log(`Listo: ${candidatos.length} archivo(s) borrado(s), ${tamanoArchivoMB(bytesCandidatos)} recuperados.`);
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
