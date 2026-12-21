// ============ IMPORTAR GARANTÍAS DESDE LA APP DE GARANTÍAS (Firebase) ============
// Lógica compartida (09/12/2026, pedido por Julio) entre:
//   - la consola: scripts/importar_garantias_app.js
//   - el botón "Importar desde app de Garantías" de Cargar Garantías
//     (POST /api/garantias/importar-app/simular y /aplicar, routes/garantias.js)
// Antes todo esto vivía dentro del script; se movió aquí sin cambiar las
// reglas, para que la consola y el botón den siempre el mismo resultado.
//
// La app aparte de Garantías (Firebase, proyecto garantias-a5829) genera
// respaldos JSON. De cada remisión se pasan a la tabla `garantias` solo los
// ítems que Calidad YA REVISÓ allá (garantía aceptada o rechazada). Cada fila
// guarda en `origen_app_id` de qué ítem vino (remisión/ítem), así que un ítem
// ya cargado no se vuelve a cargar; los ítems nuevos de una remisión ya
// cargada quedan con el mismo número de garantía (G...).
//
// Cómo se llena cada columna:
//   no_garantia            siguiente número G (uno por remisión de la otra app)
//   fecha_reporte          día en que se cargó la remisión en la otra app
//   responsable            código de vendedor del cliente (tabla clientes, por NIT)
//   vendedor_distribuidor  primer nombre de la asesora que solicitó la garantía
//   op_pedido              número de pedido del ítem
//   cliente / nit / ciudad los de la remisión
//   remision               "APP-<número de remisión en la otra app>"
//   referencia             la del maestro si está ahí; si no, sin el "Lam/" del comienzo
//   cantidad               cantidad verificada, o recibida, o la reportada
//   tipo_solicitud         GARANTIA / CAMBIO / DEVOLUCION
//   estado                 aceptada -> Aprobada; no aceptada -> Rechazada
//   fecha_revision / quien_aprobo_rechazo  de la revisión de Calidad (historial)
//   lote_fecha             lote del ítem
//   tipo_circuito          misma regla que al crear en la app (data/garantias.js)
//   problema               "Fallos electrónicos" -> G12; "Filtración de agua" -> G1;
//                          vacío u otro motivo -> vacío (pedido por Julio)
//
// Funciona con los dos motores (según MOTOR_BD):
//   - SQLite: lee columnas con PRAGMA table_info y la copia previa es
//     VACUUM INTO (db/respaldos/base_datos_antes_importar_garantias_*.db).
//   - SQL Server (adaptador db/sqlserver/adaptador.js): lee columnas en
//     sys.columns y la copia previa es BACKUP DATABASE ... WITH COPY_ONLY,
//     INIT, CHECKSUM con el login MSSQL_USER (db_owner; calidadj no tiene
//     permiso de respaldo), verificada con RESTORE VERIFYONLY ... WITH
//     CHECKSUM por sqlcmd con la sesión de Windows, igual que
//     scripts/respaldar_base.js. Queda en
//     db/respaldos/diario_sqlserver/sqlserver_<base>_antes_importar_garantias_*.bak.
//     Si no hay copia (o no pasa la verificación), no se carga nada.
//   - El resto (planificar / aplicarPlan) usa db.get/all/run/exec igual en
//     ambos motores; la transacción la maneja quien llama (enTransaccion).
const path = require('path');
const { normalizarFechaReporte } = require('./fechas');
const { completar: completarIds } = require('./enlaces'); // MIGRACIÓN #111

const PROYECTO_APP = 'garantias-a5829';
const NOMBRE_IMPORTACION = 'Importación app Garantías';

// Motivo de la otra app -> código de causal del catálogo (pedido por Julio).
const CAUSAL_POR_MOTIVO = {
  'fallos electrónicos': 'G12',
  'fallos electronicos': 'G12',
  'filtración de agua': 'G1',
  'filtracion de agua': 'G1',
};
const TIPOS = { garantia: 'GARANTIA', cambio: 'CAMBIO', devolucion: 'DEVOLUCION', 'devolución': 'DEVOLUCION' };

// ------------------------------------------------------------ utilidades
// El adaptador SQL Server expone motor='sqlserver'; la conexión SQLite no.
const esSqlServerDb = (db) => !!(db && db.motor === 'sqlserver');
const diaLocal = (ms) => (ms ? new Date(ms).toLocaleDateString('sv-SE') : '');
const primerNombre = (s) => String(s || '').trim().split(/\s+/)[0] || '';
const texto = (v) => (v == null ? '' : String(v).trim());

function numeroCantidad(item) {
  for (const campo of ['cantidadVerificada', 'cantidadRecibida', 'cantidad']) {
    const n = parseInt(item[campo], 10);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return 1;
}

// Última revisión de Calidad (o Producción, en cambios) que quedó en el historial del ítem.
function revisionDe(item) {
  const hist = Array.isArray(item.historial) ? item.historial : [];
  const revs = hist.filter(h => /^Revisado por/i.test(texto(h.accion))).sort((a, b) => (a.en || 0) - (b.en || 0));
  return revs.length ? revs[revs.length - 1] : null;
}

function asesoraDe(item, remision) {
  const hist = Array.isArray(item.historial) ? item.historial : [];
  const sol = hist.find(h => h.rol === 'asesora');
  if (sol) return primerNombre(sol.quien);
  return primerNombre(remision.recepcion && remision.recepcion.entregadoPor);
}

// Arma la lista de remisiones con sus ítems a partir del JSON del respaldo
// (ya convertido a objeto). Lanza un error claro si no parece un respaldo.
function leerRespaldoJson(json) {
  if (!json || typeof json !== 'object' || !json.documentos || typeof json.documentos !== 'object') {
    throw new Error('El archivo no es un respaldo de la app de Garantías (no tiene "documentos").');
  }
  const docs = json.documentos;
  const remisiones = new Map();
  for (const [clave, valor] of Object.entries(docs)) {
    const p = clave.split('/');
    if (p[0] !== 'remisiones') continue;
    if (p.length === 2) {
      if (!remisiones.has(p[1])) remisiones.set(p[1], { id: p[1], items: [] });
      Object.assign(remisiones.get(p[1]), { datos: valor });
    } else if (p.length === 4 && p[2] === 'items') {
      if (!remisiones.has(p[1])) remisiones.set(p[1], { id: p[1], items: [] });
      remisiones.get(p[1]).items.push({ id: p[3], datos: valor });
    }
  }
  return { info: { proyecto: json.proyecto, fecha: json.fecha }, remisiones: [...remisiones.values()].filter(r => r.datos) };
}

async function siguienteNumeroGarantia(db) {
  // Misma regla que data/garantias.js (obtenerSiguienteNumeroGarantia).
  const ultima = await db.get('SELECT no_garantia FROM garantias ORDER BY id DESC LIMIT 1');
  let siguiente = 1250;
  if (ultima && ultima.no_garantia) {
    const m = ultima.no_garantia.match(/\d+/);
    if (m) siguiente = Math.max(1250, parseInt(m[0], 10) + 1);
  }
  return siguiente;
}

// Lee la base y arma el plan: por remisión, qué ítems son nuevos, cuántos ya
// estaban, cuántos siguen sin revisar en la otra app y cuáles cambiaron de
// decisión. No escribe nada.
async function planificar(db, respaldo) {
  const { remisiones } = respaldo;
  // Columna origen_app_id (MIGRACIÓN #54 en db/init.js). Si la app todavía
  // no se ha reiniciado con esa migración, aplicarPlan() la crea.
  const cols = esSqlServerDb(db)
    ? (await db.all("SELECT c.name AS name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.garantias')")).map(c => c.name)
    : (await db.all('PRAGMA table_info(garantias)')).map(c => c.name);
  const tieneOrigen = cols.includes('origen_app_id');

  // Lo que ya se cargó antes (por ítem) y el número G de cada remisión.
  const yaCargados = new Map();
  const gPorRemision = new Map();
  if (tieneOrigen) {
    const filas = await db.all("SELECT id, no_garantia, estado, origen_app_id FROM garantias WHERE origen_app_id IS NOT NULL AND origen_app_id <> ''");
    for (const f of filas) {
      yaCargados.set(f.origen_app_id, f);
      gPorRemision.set(f.origen_app_id.split('/')[0], f.no_garantia);
    }
  }

  // Tipo de circuito con la misma regla que al crear una garantía en la app
  // (ver resolverTipoCircuito en data/garantias.js).
  const { resolverTipoCircuito, cargarDatosTipoCircuito, resolverReferenciaMaestro, cargarMaestroGarantias, AREAS_GARANTIA, sinCodigo } = require('../data/garantias');
  // Causales del catálogo ("G12 - NO PRENDE"), tal como las guarda la app.
  // MIGRACIÓN #110: salen del catálogo de defectos (área GARANTIA) y se
  // guarda también su id (problema_id).
  const catalogo = new Map(), idCausal = new Map();
  for (const c of await db.all(`SELECT id, codigo, descripcion FROM iso_tipificacion_defectos WHERE UPPER(TRIM(area)) IN (${AREAS_GARANTIA.map(() => '?').join(', ')})`, AREAS_GARANTIA)) {
    const k = String(c.codigo).toUpperCase();
    catalogo.set(k, `${c.codigo} - ${sinCodigo(c.codigo, c.descripcion)}`);
    idCausal.set(k, c.id);
  }
  const datosTipo = await cargarDatosTipoCircuito(db);
  const tipoCircuito = async (ref) => resolverTipoCircuito(ref, datosTipo);
  // 30/11/2026 (tabla única de referencias): la referencia se guarda como
  // está en el ERP (p. ej. 1017C/AmAm/Mul -> 1017C/AMAM/MULTI) y se enlaza
  // con maestro_id. Si no está en la tabla única, va como venía, sin enlazar.
  const conMaestro = cols.includes('maestro_id');
  const maestroPorClave = conMaestro ? await cargarMaestroGarantias(db) : new Map();
  const sinEnlazar = new Map();
  const delMaestro = (ref) => {
    const m = resolverReferenciaMaestro(ref, maestroPorClave);
    if (!m && conMaestro && ref) sinEnlazar.set(ref, (sinEnlazar.get(ref) || 0) + 1);
    return m;
  };
  const codVendedor = async (nit) => {
    const c = await db.get("SELECT codigo_vendedor FROM clientes WHERE nit = ? AND codigo_vendedor IS NOT NULL AND codigo_vendedor <> '' LIMIT 1", [nit]);
    return c ? texto(c.codigo_vendedor) : '';
  };

  const plan = [];       // por remisión: { codigo, cliente, nuevos: [fila], yaCargados, sinRevisar, cambiosEstado }
  const motivosSinCausal = new Map();
  for (const rem of remisiones.slice().sort((a, b) => (a.datos.codigo || 0) - (b.datos.codigo || 0))) {
    const r = rem.datos;
    const p = { codigo: r.codigo, cliente: texto(r.cliente), estadoApp: r.estado, nuevos: [], yaCargados: 0, sinRevisar: 0, cambiosEstado: [], noGarantia: gPorRemision.get(rem.id) || null };
    const responsable = await codVendedor(texto(r.nit));
    for (const it of rem.items) {
      const d = it.datos;
      const origen = `${rem.id}/${it.id}`;
      const decision = texto(d.garantiaAceptada).toLowerCase();
      const estado = decision === 'si' ? 'Aprobada' : decision === 'no' ? 'Rechazada' : null;
      const previo = yaCargados.get(origen);
      if (previo) {
        p.yaCargados++;
        if (estado && previo.estado !== estado) p.cambiosEstado.push({ id: previo.id, de: previo.estado, a: estado, d, ref: texto(d.referencia) });
        continue;
      }
      if (!estado) { p.sinRevisar++; continue; }

      const motivo = texto(d.motivo);
      const codigoCausal = CAUSAL_POR_MOTIVO[motivo.toLowerCase()];
      if (motivo && !codigoCausal) motivosSinCausal.set(motivo, (motivosSinCausal.get(motivo) || 0) + 1);
      const rev = revisionDe(d);
      let obs = texto(d.observaciones);
      if (texto(d.motivoCambio)) obs = [obs, `Cambio por: ${texto(d.motivoCambio)}`].filter(Boolean).join(' · ');
      const obsCalidad = [texto(d.observacionCalidad), typeof d.resolucionRechazo === 'string' ? texto(d.resolucionRechazo) : ''].filter(Boolean).join(' · ');

      const refMaestro = delMaestro(texto(d.referencia));
      const refFinal = refMaestro ? refMaestro.clave : texto(d.referencia).replace(/^lam\//i, '');
      p.nuevos.push({
        origen,
        fecha_reporte: diaLocal(r.creadoEn),
        responsable,
        vendedor_distribuidor: asesoraDe(d, r),
        op_pedido: texto(d.numeroPedido) || texto(d.numeroPedidoOrigen),
        cliente: texto(r.cliente),
        nit_cliente: texto(r.nit),
        ciudad: texto(r.ciudad),
        remision: `APP-${r.codigo}`,
        referencia: refFinal,
        maestro_id: refMaestro ? refMaestro.id : null,
        tipo_circuito: await tipoCircuito(refFinal),
        cantidad: numeroCantidad(d),
        tipo_solicitud: TIPOS[texto(d.tipoSolicitud).toLowerCase()] || texto(d.tipoSolicitud).toUpperCase() || 'GARANTIA',
        observaciones: obs,
        fecha_revision: diaLocal(rev && rev.en) || diaLocal(r.recepcion && r.recepcion.en) || diaLocal(r.creadoEn),
        estado,
        lote_fecha: d.sinLote ? '' : texto(d.lote).toUpperCase(),
        problema: codigoCausal ? (catalogo.get(String(codigoCausal).toUpperCase()) || codigoCausal) : '',
        problema_id: codigoCausal ? (idCausal.get(String(codigoCausal).toUpperCase()) || null) : null,
        quien_aprobo_rechazo: texto(rev && rev.quien) || NOMBRE_IMPORTACION,
        observacion_calidad: obsCalidad,
      });
    }
    plan.push(p);
  }

  const totales = { nuevos: 0, yaCargados: 0, sinRevisar: 0, cambios: 0 };
  for (const p of plan) {
    totales.nuevos += p.nuevos.length; totales.yaCargados += p.yaCargados;
    totales.sinRevisar += p.sinRevisar; totales.cambios += p.cambiosEstado.length;
  }
  return { plan, totales, sinEnlazar, motivosSinCausal, tieneOrigen, conMaestro };
}

// Escribe el plan en la base. NO abre ni cierra la transacción: quien llama
// la maneja (la consola con BEGIN IMMEDIATE; el botón con enTransaccion).
//   opciones.actualizarEstados  pasar también los cambios de decisión
//   opciones.quienId / quienNombre  quién aparece en la auditoría
async function aplicarPlan(db, resultado, opciones = {}) {
  const { plan, tieneOrigen, conMaestro } = resultado;
  const quienId = opciones.quienId || null;
  const quienNombre = opciones.quienNombre || NOMBRE_IMPORTACION;
  const ahora = new Date().toISOString();
  const cargadas = [];
  let estadosActualizados = 0;
  if (!tieneOrigen) {
    if (esSqlServerDb(db)) {
      await db.exec("IF COL_LENGTH('calidad.garantias', 'origen_app_id') IS NULL ALTER TABLE calidad.garantias ADD origen_app_id NVARCHAR(100) NULL;");
      await db.exec("IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_garantias_origen_app' AND object_id = OBJECT_ID('calidad.garantias')) CREATE UNIQUE INDEX idx_garantias_origen_app ON calidad.garantias(origen_app_id) WHERE origen_app_id IS NOT NULL;");
    } else {
      await db.exec('ALTER TABLE garantias ADD COLUMN origen_app_id TEXT');
      await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_garantias_origen_app ON garantias(origen_app_id)');
    }
  }
  // 09/12/2026: el siguiente número G se calcula UNA vez, antes de insertar.
  // Antes se calculaba en cada remisión con la última fila guardada; si una
  // remisión ya cargada recibía ítems nuevos (vuelve a usar su G viejo) y
  // después venía una remisión nueva, esta podía repetir un G que ya existía.
  // (En los datos reales no pasó: se revisó el 09/12/2026.)
  let siguiente = await siguienteNumeroGarantia(db);
  for (const p of plan) {
    if (!p.nuevos.length) continue;
    let g = p.noGarantia;
    if (!g) g = `G${siguiente++}`;
    for (const f of p.nuevos) {
      const insertada = await db.run(`
        INSERT INTO garantias (
          no_garantia, fecha_reporte, fecha_reporte_iso, responsable, vendedor_distribuidor, memorando,
          op_pedido, cliente, nit_cliente, ciudad, remision, referencia, cantidad,
          tipo_solicitud, observaciones, fecha_revision, estado, lote_fecha,
          problema, problema_id, quien_aprobo_rechazo, observacion_calidad, tipo_circuito, fecha_creacion, origen_app_id${conMaestro ? ', maestro_id' : ''}
        ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?${conMaestro ? ', ?' : ''})`,
        [g, f.fecha_reporte, normalizarFechaReporte(f.fecha_reporte) || null, f.responsable, f.vendedor_distribuidor, f.op_pedido, f.cliente, f.nit_cliente, f.ciudad,
         f.remision, f.referencia, f.cantidad, f.tipo_solicitud, f.observaciones, f.fecha_revision, f.estado,
         f.lote_fecha, f.problema, f.problema_id || null, f.quien_aprobo_rechazo, f.observacion_calidad, f.tipo_circuito, f.origen,
         ...(conMaestro ? [f.maestro_id] : [])]);
      await completarIds('garantias', insertada.lastID, db); // MIGRACIÓN #111: aprobado_por_id
    }
    await db.run(
      `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
       VALUES ('Garantías', 'garantias', ?, 'Creación', ?, ?, ?, ?)`,
      [g, `Garantía ${g} cargada desde la app de Garantías (remisión ${p.codigo} de esa app, "${p.cliente}", ${p.nuevos.length} ítem(s)).`, quienId, quienNombre, ahora]);
    p.gMostrado = g;
    cargadas.push({ noGarantia: g, codigo: p.codigo, cliente: p.cliente, items: p.nuevos.length });
  }
  if (opciones.actualizarEstados) {
    for (const p of plan) for (const c of p.cambiosEstado) {
      const rev = revisionDe(c.d);
      await db.run('UPDATE garantias SET estado = ?, fecha_revision = ?, quien_aprobo_rechazo = ? WHERE id = ?',
        [c.a, diaLocal(rev && rev.en) || ahora.slice(0, 10), texto(rev && rev.quien) || NOMBRE_IMPORTACION, c.id]);
      await completarIds('garantias', c.id, db); // MIGRACIÓN #111: aprobado_por_id
      await db.run(
        `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Garantías', 'garantias', ?, 'Edición', ?, ?, ?, ?)`,
        [String(c.id), `Estado ${c.de} → ${c.a} según la app de Garantías (${c.ref}, remisión ${p.codigo}).`, quienId, quienNombre, ahora]);
      estadosActualizados++;
    }
  }
  return { cargadas, estadosActualizados };
}

// Copia completa con BACKUP DATABASE en SQL Server (misma mecánica que
// scripts/respaldar_base.js). El BACKUP lo hace MSSQL_USER (db_owner; calidadj
// no tiene permiso de respaldo) y la verificación usa sqlcmd con la sesión de
// Windows (sysadmin local), porque RESTORE VERIFYONLY exige CREATE DATABASE.
async function copiaDeSeguridadSqlServer(dbPath) {
  const fs = require('fs');
  const { execFile } = require('child_process');
  const { promisify } = require('util');
  const mssql = require('mssql');
  const servidor = process.env.MSSQL_SERVER || 'localhost';
  const puerto = Number(process.env.MSSQL_PORT || 1433);
  const base = process.env.MSSQL_DATABASE;
  const usuario = process.env.MSSQL_USER;
  const clave = process.env.MSSQL_PASSWORD;
  const faltan = [['MSSQL_DATABASE', base], ['MSSQL_USER', usuario], ['MSSQL_PASSWORD', clave]]
    .filter(([, v]) => !v).map(([k]) => k);
  if (faltan.length) throw new Error(`Falta configurar en el .env: ${faltan.join(', ')}`);

  const escaparSql = (s) => String(s).replace(/'/g, "''");
  const escaparIdentificador = (s) => `[${String(s).replace(/\]/g, ']]')}]`;
  const sello = new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1_$2');
  const carpeta = path.join(path.dirname(dbPath), 'respaldos', 'diario_sqlserver');
  fs.mkdirSync(carpeta, { recursive: true });
  const baseSegura = base.replace(/[^A-Za-z0-9_-]/g, '_');
  const destino = path.join(carpeta, `sqlserver_${baseSegura}_antes_importar_garantias_${sello}.bak`);
  if (fs.existsSync(destino)) fs.unlinkSync(destino);

  const pool = new mssql.ConnectionPool({
    server: servidor,
    port: puerto,
    database: base,
    user: usuario,
    password: clave,
    options: {
      encrypt: true,
      trustServerCertificate: String(process.env.MSSQL_TRUST_CERT || '').toLowerCase() === 'true',
    },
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
      throw new Error(`${msg} (la cuenta del servicio SQL Server necesita permiso de escritura en ${carpeta})`);
    }
    throw e;
  } finally {
    await pool.close();
  }

  const consulta = `SET NOCOUNT ON; RESTORE VERIFYONLY FROM DISK = N'${escaparSql(destino)}' WITH CHECKSUM;`;
  try {
    await promisify(execFile)('sqlcmd', ['-S', `${servidor},${puerto}`, '-E', '-C', '-b', '-Q', consulta], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (e) {
    const detalle = `${e.stdout || ''} ${e.stderr || ''}`.trim() || e.message;
    throw new Error(`El respaldo se creó pero no pasó RESTORE VERIFYONLY WITH CHECKSUM: ${detalle}`);
  }
  return destino;
}

// Copia completa de la base antes de cargar (en db/respaldos). Debe correr
// FUERA de una transacción (VACUUM no se puede dentro de una; BACKUP tampoco).
async function copiaDeSeguridad(db, dbPath) {
  if (esSqlServerDb(db)) return copiaDeSeguridadSqlServer(dbPath);
  const fs = require('fs');
  const sello = new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1_$2');
  const carpetaResp = path.join(path.dirname(dbPath), 'respaldos');
  fs.mkdirSync(carpetaResp, { recursive: true });
  const copia = path.join(carpetaResp, `base_datos_antes_importar_garantias_${sello}.db`);
  await db.exec(`VACUUM INTO '${copia.replace(/'/g, "''")}'`);
  return copia;
}

module.exports = {
  PROYECTO_APP,
  NOMBRE_IMPORTACION,
  leerRespaldoJson,
  siguienteNumeroGarantia,
  planificar,
  aplicarPlan,
  copiaDeSeguridad,
};
