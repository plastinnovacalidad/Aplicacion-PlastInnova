// ============ IMPORTAR GARANTÍAS DESDE LA APP DE GARANTÍAS (Firebase) ============
// Pedido por Julio (17/11/2026). La app aparte de Garantías (Firebase,
// proyecto garantias-a5829) guarda respaldos JSON en
//   C:\Users\produ\Documents\Proyectos\Aplicacion Garantias\Respaldos\Main
// Este script toma el respaldo más reciente (o el que se le indique) y pasa a
// la tabla `garantias` de esta app los ítems de cada remisión que Calidad YA
// REVISÓ en la otra app (garantía aceptada o rechazada). Los que todavía no
// se revisan no se cargan: entrarán en una corrida siguiente, cuando ya
// estén revisados.
//
// Se puede correr las veces que se quiera: cada fila guarda en
// `origen_app_id` de qué ítem vino (remisión/ítem de Firebase), así que un
// ítem ya cargado no se vuelve a cargar. Los ítems nuevos de una remisión
// que ya se había cargado quedan con el mismo número de garantía (G...).
//
// Cómo se llena cada columna:
//   no_garantia            siguiente número G (uno por remisión de la otra app)
//   fecha_reporte          día en que se cargó la remisión en la otra app
//   responsable            código de vendedor del cliente (tabla clientes, por NIT)
//   vendedor_distribuidor  primer nombre de la asesora que solicitó la garantía
//   op_pedido              número de pedido del ítem
//   cliente / nit / ciudad los de la remisión
//   remision               "APP-<número de remisión en la otra app>"
//   referencia             sin el "Lam/" del comienzo (igual que las demás)
//   cantidad               cantidad verificada, o recibida, o la reportada
//   tipo_solicitud         GARANTIA / CAMBIO / DEVOLUCION
//   estado                 aceptada -> Aprobada; no aceptada -> Rechazada
//   fecha_revision / quien_aprobo_rechazo  de la revisión de Calidad (historial)
//   lote_fecha             lote del ítem
//   tipo_circuito          misma regla que al crear en la app (data/garantias.js)
//   problema               "Fallos electrónicos" -> G12; "Filtración de agua" -> G1;
//                          vacío u otro motivo -> vacío (pedido por Julio)
//
// Uso (desde la carpeta de la app, con o sin la app encendida):
//   node scripts/importar_garantias_app.js              -> SIMULACIÓN: solo muestra qué haría
//   node scripts/importar_garantias_app.js --aplicar    -> copia de la base y carga
//   node scripts/importar_garantias_app.js "ruta\respaldo.json" [--aplicar]
// Opcional: --actualizar-estados  si en la otra app cambió la decisión de un
//   ítem ya cargado (aceptada <-> rechazada), la pasa también aquí. Sin esta
//   opción solo se avisa, para no pisar lo que se haya corregido en esta app.
//
// Funciona con los dos motores según el .env (MOTOR_BD):
//   - sqlite: usa db/base_datos.db, como antes.
//   - sqlserver: usa la base y el usuario de la app del .env (MSSQL_DATABASE,
//     MSSQL_APP_USER). Sin --aplicar solo lee; con --aplicar escribe en esa
//     base, así que con el .env de producción (calidad_produccion) hay que
//     confirmar que es lo que se quiere. La copia previa es el .bak verificado
//     de utils/importarGarantiasApp.js.
//
// 09/12/2026: la lógica (cómo se arma cada fila, qué se carga y qué no) se
// movió a utils/importarGarantiasApp.js, que también usa el botón
// "Importar desde app de Garantías" de Cargar Garantías. Este script quedó
// igual por fuera: mismos comandos, mismo informe y mismo resultado.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { DB_PATH } = require('../settings/paths');
const imp = require('../utils/importarGarantiasApp');

const CARPETA_RESPALDOS = process.env.CARPETA_RESPALDOS_GARANTIAS
  || 'C:\\Users\\produ\\Documents\\Proyectos\\Aplicacion Garantias\\Respaldos\\Main';

const args = process.argv.slice(2);
const APLICAR = args.includes('--aplicar');
const ACTUALIZAR_ESTADOS = args.includes('--actualizar-estados');
const archivoArg = args.find(a => !a.startsWith('--'));

function respaldoMasReciente() {
  if (!fs.existsSync(CARPETA_RESPALDOS)) throw new Error(`No existe la carpeta de respaldos: ${CARPETA_RESPALDOS}`);
  const archivos = fs.readdirSync(CARPETA_RESPALDOS)
    .filter(n => /^respaldo-garantias-.*\.json$/i.test(n))
    .map(n => ({ ruta: path.join(CARPETA_RESPALDOS, n), mtime: fs.statSync(path.join(CARPETA_RESPALDOS, n)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!archivos.length) throw new Error(`No hay respaldos respaldo-garantias-*.json en ${CARPETA_RESPALDOS}`);
  return archivos[0].ruta;
}

const esMotorSqlServer = () => String(process.env.MOTOR_BD || 'sqlite').trim().toLowerCase() === 'sqlserver';

// Abre la base del motor configurado en el .env: SQLite (como antes) o
// SQL Server con el mismo adaptador que usa la app.
async function abrirBase() {
  if (esMotorSqlServer()) {
    const { crearAdaptador } = require('../db/sqlserver/adaptador');
    return crearAdaptador();
  }
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database, mode: APLICAR ? sqlite3.OPEN_READWRITE : sqlite3.OPEN_READONLY });
  db.configure('busyTimeout', 15000);
  return db;
}

async function main() {
  const archivo = archivoArg ? path.resolve(archivoArg) : respaldoMasReciente();
  const respaldo = imp.leerRespaldoJson(JSON.parse(fs.readFileSync(archivo, 'utf-8')));
  const { info, remisiones } = respaldo;
  console.log(`\nRespaldo: ${archivo}`);
  console.log(`Proyecto ${info.proyecto} · generado ${info.fecha} · ${remisiones.length} remisiones`);
  console.log(`Motor: ${esMotorSqlServer() ? `SQL Server (${process.env.MSSQL_DATABASE || 'base del .env'})` : 'SQLite'}`);
  console.log(APLICAR ? 'MODO: APLICAR (se escribirá en la base)\n' : 'MODO: SIMULACIÓN (no se cambia nada; para cargar agrega --aplicar)\n');

  const db = await abrirBase();

  try {
    const resultado = await imp.planificar(db, respaldo);
    const { plan, totales, sinEnlazar, motivosSinCausal } = resultado;

    // --------------------------------------------------------- informe
    let numeroSimulado = await imp.siguienteNumeroGarantia(db);
    console.log('Remisión app | Cliente                         | Estado app | Nuevos | Ya cargados | Sin revisar | Garantía');
    console.log('-------------|---------------------------------|------------|--------|-------------|-------------|---------');
    for (const p of plan) {
      let g = p.noGarantia || '';
      if (!g && p.nuevos.length) g = `G${numeroSimulado++}${APLICAR ? '' : ' (aprox.)'}`;
      p.gMostrado = g;
      console.log(`${String(p.codigo).padEnd(12)} | ${p.cliente.slice(0, 31).padEnd(31)} | ${String(p.estadoApp).padEnd(10)} | ${String(p.nuevos.length).padStart(6)} | ${String(p.yaCargados).padStart(11)} | ${String(p.sinRevisar).padStart(11)} | ${g}`);
    }
    const totNuevos = totales.nuevos, totCambios = totales.cambios;
    console.log(`\nTotal: ${totNuevos} ítem(s) nuevos para cargar, ${totales.yaCargados} ya cargados antes, ${totales.sinRevisar} sin revisar todavía en la otra app.`);
    if (sinEnlazar.size) {
      console.log('Referencias que no están en la tabla única (se cargan sin enlazar):', [...sinEnlazar].map(([r, n]) => `"${r}" (${n})`).join(', '));
    }
    if (motivosSinCausal.size) {
      console.log('Motivos sin causal asignada (quedan con Problema vacío):', [...motivosSinCausal].map(([m, n]) => `"${m}" (${n})`).join(', '));
    }
    if (totCambios) {
      console.log(`\n${totCambios} ítem(s) ya cargados cambiaron de decisión en la otra app:`);
      for (const p of plan) for (const c of p.cambiosEstado) console.log(`  - id ${c.id} · ${c.ref} (remisión app ${p.codigo}): aquí "${c.de}", en la otra app "${c.a}"`);
      console.log(ACTUALIZAR_ESTADOS ? '  Se actualizarán (--actualizar-estados).' : '  No se cambian. Para pasarlos, corre de nuevo con --actualizar-estados.');
    }

    if (!APLICAR) {
      console.log('\nSimulación terminada: no se cambió nada. Para cargar: node scripts/importar_garantias_app.js --aplicar');
      return;
    }
    if (!totNuevos && !(ACTUALIZAR_ESTADOS && totCambios)) {
      console.log('\nNo hay nada nuevo para cargar.');
      return;
    }

    // ------------------------------------------- copia de seguridad
    const copia = await imp.copiaDeSeguridad(db, DB_PATH);
    console.log(`\nCopia de seguridad: ${copia}`);

    // ------------------------------------------------- escritura
    await db.exec('BEGIN IMMEDIATE');
    try {
      if (!resultado.tieneOrigen) console.log('Columna origen_app_id agregada a garantias.');
      const { cargadas } = await imp.aplicarPlan(db, resultado, { actualizarEstados: ACTUALIZAR_ESTADOS });
      for (const c of cargadas) console.log(`  ${c.noGarantia}: ${c.items} ítem(s) de la remisión ${c.codigo} (${c.cliente})`);
      await db.exec('COMMIT');
    } catch (e) {
      try { await db.exec('ROLLBACK'); } catch (e2) { /* sigue el error original */ }
      throw e;
    }
    console.log(`\nListo: ${totNuevos} ítem(s) cargados${ACTUALIZAR_ESTADOS && totCambios ? ` y ${totCambios} estado(s) actualizados` : ''}. Ya se ven en la app (Garantías), sin reiniciar.`);
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  console.error(`\nERROR: ${e.message}\nNo se cargó nada (si alcanzó a empezar, se deshizo).`);
  process.exit(1);
});
