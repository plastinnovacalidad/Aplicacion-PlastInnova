// ======================== MODO CONSULTA — PREGUNTAS LIBRES SOBRE LA BASE (IA escribe su propio SQL) ========================
// Roadmap Bot WhatsApp, punto 8 (segunda revisión, 28/08): Julio pidió ir
// más allá de los tipos de pregunta fijos ("últimos N de una referencia",
// "top referencias con más garantías", etc.) — quiere poder preguntarle al
// bot CUALQUIER cosa sobre la base de datos, "como si fuera una IA de
// verdad". La única forma real de lograr eso sin tener que programar cada
// pregunta nueva a mano es dejar que el modelo de lenguaje escriba su
// propia consulta SQL a partir de la pregunta — así que este archivo es
// justamente eso, con las protecciones que hacen que sea seguro dejarlo
// hacerlo:
//
//   1. Conexión de SOLO LECTURA (sqlite3.OPEN_READONLY) — separada de la
//      conexión normal de escritura (ver db/connection.js). Así, aunque el
//      SQL generado por la IA intentara escribir algo, SQLite lo rechaza a
//      nivel del sistema de archivos, no solo porque el código "confía" en
//      que la IA solo va a escribir SELECT.
//   2. Lista blanca de tablas (TABLAS_PERMITIDAS más abajo) — confirmada
//      con Julio: datos de calidad/producción (garantías, muestreos ISO,
//      moldes, eléctrico, clientes, referencias) MÁS asistencia (entradas/
//      salidas por WhatsApp). Deliberadamente NO incluye "usuarios" (tiene
//      la columna de contraseñas de la app web — exclusión de seguridad,
//      sin excepción, no se le pregunta a nadie) ni "roles"/"permisos"/
//      "rol_permisos" (el modelo de autorización de la app, no es un dato
//      de negocio que alguien necesite consultar por WhatsApp) ni las
//      tablas internas de configuración del propio bot (whatsapp_numero_
//      permisos, whatsapp_sesiones_activas, whatsapp_alertas_config/
//      enviadas — son plomería interna, no datos que tenga sentido
//      "preguntar").
//   3. Cada consulta generada se valida ANTES de correr (ver
//      validarConsultaSql): debe ser un único SELECT, sin punto y coma
//      de por medio (para que no se puedan "apilar" comandos), sin
//      palabras de escritura/administración (INSERT/UPDATE/DELETE/DROP/
//      ALTER/CREATE/ATTACH/PRAGMA/etc.), y solo puede mencionar tablas de
//      la lista blanca — cualquier otra cosa se rechaza ANTES de tocar la
//      base, no se "intenta y se ve qué pasa".
//   4. Siempre se limita la cantidad de filas que puede devolver (ver
//      LIMITE_MAXIMO_FILAS), sin importar lo que haya escrito la IA, para
//      que una consulta mal armada no intente traer una tabla completa de
//      una sola vez.
//   5. Cada consulta generada queda registrada en el log del servidor
//      (console.log), para poder revisar después qué le preguntó la gente
//      y qué SQL se corrió en respuesta — igual que cualquier otro cambio
//      importante en este sistema (ver registro_cambios).
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

// ======================== SQL SERVER (M11, 17/12/2026) ========================
// Con MOTOR_BD=sqlserver la consulta libre se conecta con un usuario aparte,
// solo para la IA (MSSQL_IA_USER / MSSQL_IA_PASSWORD en el .env), que en SQL
// Server solo tiene permiso de LEER las tablas de TABLAS_PERMITIDAS. Es la
// misma idea que la conexión de solo lectura de SQLite: aunque la IA
// escribiera algo raro, SQL Server mismo lo rechaza. Con SQLite todo sigue
// igual que antes.
const esSqlServer = () => String(process.env.MOTOR_BD || 'sqlite').trim().toLowerCase() === 'sqlserver';
// Palabras propias de SQL Server que no deben aparecer en una consulta de la
// IA (además de PALABRAS_PROHIBIDAS): ejecutar procedimientos, crear tablas
// con SELECT ... INTO, leer archivos u otros servidores, esperas, etc.
const PALABRAS_PROHIBIDAS_SQLSERVER = /\b(exec|execute|into|merge|openrowset|opendatasource|openquery|openxml|bulk|waitfor|shutdown|dbcc|declare|use|kill|backup|restore|deny)\b|\b(xp|sp)_\w+/i;
let poolIaPromise = null;
function obtenerPoolIa() {
  if (!poolIaPromise) {
    const faltan = ['MSSQL_SERVER', 'MSSQL_DATABASE', 'MSSQL_IA_USER', 'MSSQL_IA_PASSWORD'].filter((k) => !process.env[k]);
    if (faltan.length) return Promise.reject(new Error(`Consulta libre con SQL Server: faltan en el .env ${faltan.join(', ')}`));
    const sql = require('mssql');
    poolIaPromise = new sql.ConnectionPool({
      server: process.env.MSSQL_SERVER,
      port: Number(process.env.MSSQL_PORT || 1433),
      database: process.env.MSSQL_DATABASE,
      user: process.env.MSSQL_IA_USER,
      password: process.env.MSSQL_IA_PASSWORD,
      options: {
        encrypt: true,
        trustServerCertificate: String(process.env.MSSQL_TRUST_CERT).toLowerCase() === 'true',
        useUTC: true, // fechas como "hora de pared" de Colombia, igual que el adaptador
      },
      pool: { max: 2, min: 0, idleTimeoutMillis: 30000 },
      requestTimeout: 5000,
    }).connect().catch((e) => { poolIaPromise = null; throw e; });
  }
  return poolIaPromise;
}
// Fechas de SQL Server -> texto, como las devuelve SQLite.
function filasComoTexto(recordset) {
  const dos = (n) => String(n).padStart(2, '0');
  return (recordset || []).map((fila) => {
    const nueva = {};
    for (const [k, v] of Object.entries(fila)) {
      nueva[k] = v instanceof Date
        ? `${v.getUTCFullYear()}-${dos(v.getUTCMonth() + 1)}-${dos(v.getUTCDate())} ${dos(v.getUTCHours())}:${dos(v.getUTCMinutes())}:${dos(v.getUTCSeconds())}`.replace(/ 00:00:00$/, '')
        : v;
    }
    return nueva;
  });
}
// Indicaciones de sintaxis que se agregan al esquema que recibe la IA.
const NOTA_SQLSERVER =
  '\n\nLa base es Microsoft SQL Server (T-SQL): usa TOP n en vez de LIMIT, GETDATE() para la fecha actual, ' +
  'CAST(columna AS DATE) para quedarte solo con el día, YEAR()/MONTH()/DATEADD()/DATEDIFF() para fechas y + para ' +
  'unir textos. Escribe los nombres de las tablas tal cual, sin esquema ni corchetes. No uses WITH, INTO ni variables.';
const { DB_PATH } = require('../settings/paths');

// ======================== LISTA BLANCA DE TABLAS ========================
// Confirmada con Julio (28/08). Cualquier tabla que exista en la base pero
// NO esté en esta lista es invisible para la IA: ni se le describe en el
// esquema que se le manda, ni se le deja mencionar en el SQL que escriba
// (ver validarConsultaSql).
const TABLAS_PERMITIDAS = [
  // Calidad / producción — el núcleo de lo que ya se venía preguntando.
  'garantias',
  'iso_areas', 'iso_lotes', 'iso_muestreos', 'iso_defectos_encontrados',
  // MIGRACIÓN #92 (09/12/2026): 'iso_referencias' pasó a la tabla única de
  // referencias (maestro_items, con plan_muestreo y tipo_inspeccion).
  'iso_planes_muestreo', 'maestro_items', 'iso_tipificacion_defectos',
  'moldes_referencias', 'moldes_versiones', 'moldes_cotas', 'moldes_inspecciones', 'moldes_medidas_detalle',
  'elec_config_cableado', 'elec_fotos_cableado', 'elec_mediciones', 'elec_rangos_revision',
  'clientes', 'Referencias', 'Versiones', 'observaciones', 'recomendaciones',
  'registro_cambios',
  // 19/12/2026 (Fase 4, confirmado con Julio): lotes de producción leídos de
  // los libros de la NAS (solo lectura, como todo lo demás).
  'produccion_lotes', 'produccion_lotes_registros',
  // Asistencia — confirmado con Julio que también debe poder consultarse
  // (ej. "quién entró tarde hoy").
  // Auditoría 01/12/2026 (H-08): se quitó 'whatsapp_numeros' (teléfonos y
  // nombres de las personas autorizadas en el bot): son datos personales que
  // terminarían en un chat de WhatsApp.
  'whatsapp_registros',
];

// Índice en minúsculas para comparar sin importar mayúsculas/minúsculas
// (algunas tablas, como "Referencias", tienen mayúscula inicial).
const TABLAS_PERMITIDAS_LOWER = new Set(TABLAS_PERMITIDAS.map(t => t.toLowerCase()));

const LIMITE_MAXIMO_FILAS = 50;

// Auditoría 01/12/2026 (H-07): tiempo máximo de una consulta libre. Si se
// pasa, se interrumpe, se responde con un error controlado y esa conexión
// de solo lectura se descarta (la siguiente consulta abre una nueva), para
// que una consulta pesada no deje en cola a las demás.
const TIEMPO_MAXIMO_CONSULTA_MS = 5000;

let dbSoloLecturaPromise = null;
function obtenerDbSoloLectura() {
  if (!dbSoloLecturaPromise) {
    dbSoloLecturaPromise = open({ filename: DB_PATH, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
  }
  return dbSoloLecturaPromise;
}

let esquemaCache = null;
// Arma la descripción de columnas (nombre y tipo) de cada tabla permitida,
// para mandársela a la IA como "esto es lo que existe" — se calcula una
// sola vez (el esquema no cambia mientras el servidor está corriendo) y se
// reusa. Nunca incluye ninguna tabla fuera de TABLAS_PERMITIDAS.
async function obtenerEsquemaPermitido() {
  if (esquemaCache) return esquemaCache;
  if (esSqlServer()) {
    const pool = await obtenerPoolIa();
    const r = await pool.request().query(`
      SELECT TABLE_NAME AS tabla, COLUMN_NAME AS columna, DATA_TYPE AS tipo
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'calidad'
      ORDER BY TABLE_NAME, ORDINAL_POSITION`);
    const porTabla = new Map();
    for (const f of r.recordset) {
      const k = String(f.tabla).toLowerCase();
      if (!porTabla.has(k)) porTabla.set(k, []);
      porTabla.get(k).push(`${f.columna} (${f.tipo})`);
    }
    const partesSql = TABLAS_PERMITIDAS
      .filter((t) => porTabla.has(t.toLowerCase()))
      .map((t) => `- ${t}: ${porTabla.get(t.toLowerCase()).join(', ')}`);
    esquemaCache = partesSql.join('\n') + NOTA_SQLSERVER;
    return esquemaCache;
  }
  const db = await obtenerDbSoloLectura();
  const partes = [];
  for (const tabla of TABLAS_PERMITIDAS) {
    const columnas = await db.all(`PRAGMA table_info("${tabla}")`);
    const listaColumnas = columnas.map(c => `${c.name} (${c.type || 'texto'})`).join(', ');
    partes.push(`- ${tabla}: ${listaColumnas}`);
  }
  esquemaCache = partes.join('\n');
  return esquemaCache;
}

// Palabras que no deberían aparecer en un SELECT de solo lectura. No es la
// única protección (la conexión ya es de solo lectura a nivel de SQLite),
// pero rechazar esto ANTES de correrlo da un mensaje de error más claro
// que dejar que SQLite lo rechace a medio camino, y cierra la puerta a
// trucos como "ATTACH DATABASE" (que no escribe en ESTA base, pero podría
// intentar leer o adjuntar otro archivo).
const PALABRAS_PROHIBIDAS = /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|truncate|vacuum|reindex|trigger|grant|revoke)\b/i;
// Auditoría 01/12/2026 (H-18): REPLACE solo se acepta como función de texto,
// REPLACE(columna, 'a', 'b'), que es de lectura. La palabra suelta (como en
// "REPLACE INTO") se sigue rechazando. La conexión además es de solo lectura.
const REPLACE_QUE_NO_ES_FUNCION = /\breplace\b(?!\s*\()/i;

// Extrae los nombres de tabla que aparecen después de FROM o JOIN, para
// verificarlos contra la lista blanca. No es un parser SQL completo (no
// hace falta uno para esto), pero cubre los casos normales de un SELECT
// con JOINs — cualquier cosa que esta expresión no logre identificar
// tampoco pasa la validación de "solo un SELECT sencillo" de más abajo, así
// que no hay forma de colar una tabla prohibida solo por escribirla raro.
function extraerTablasReferenciadas(sql) {
  const tablas = [];
  const regex = /\b(?:from|join)\s+["'`]?([a-zA-Z_][a-zA-Z0-9_]*)["'`]?/gi;
  let m;
  while ((m = regex.exec(sql)) !== null) tablas.push(m[1]);
  return tablas;
}

// Valida el SQL generado por la IA ANTES de ejecutarlo. Lanza un Error con
// un mensaje corto (para el log) si algo no pasa — nunca ejecuta nada que
// no haya pasado por acá completo.
function validarConsultaSql(sql) {
  const limpio = sql.trim();
  if (!limpio) throw new Error('SQL vacío');

  // Un solo statement: si hay un ";" y después queda algo más que espacios,
  // es más de un comando — se rechaza (evita "apilar" sentencias).
  const partes = limpio.split(';').map(p => p.trim()).filter(Boolean);
  if (partes.length > 1) throw new Error('más de un statement (contiene ";" seguido de más SQL)');

  const unico = partes[0] || limpio;
  if (!/^select\b/i.test(unico)) throw new Error('no empieza con SELECT');
  if (PALABRAS_PROHIBIDAS.test(unico) || REPLACE_QUE_NO_ES_FUNCION.test(unico)) throw new Error('contiene una palabra no permitida (solo se permite leer, nunca escribir)');
  if (esSqlServer() && PALABRAS_PROHIBIDAS_SQLSERVER.test(unico)) throw new Error('contiene una palabra no permitida en SQL Server (solo se permite leer)');

  const tablas = extraerTablasReferenciadas(unico);
  if (tablas.length === 0) throw new Error('no se pudo identificar ninguna tabla en el FROM/JOIN');
  for (const t of tablas) {
    if (!TABLAS_PERMITIDAS_LOWER.has(t.toLowerCase())) {
      throw new Error(`la tabla "${t}" no está en la lista permitida`);
    }
  }
  return unico;
}

// Si el SQL ya trae su propio LIMIT, se respeta pero se topa al máximo
// (nunca se deja pasar un LIMIT más grande que LIMITE_MAXIMO_FILAS); si no
// trae ninguno, se le agrega. Así, pase lo que pase con lo que escribió la
// IA, nunca se puede traer más filas de las que el bot puede mostrar bien
// en un mensaje de WhatsApp.
//
// Auditoría 01/12/2026 (H-07): antes solo se reconocía un LIMIT al final; un
// "LIMIT 10 OFFSET 100000" o un LIMIT dentro de una subconsulta se escapaban
// del tope. Ahora la consulta de la IA va siempre envuelta y el tope se
// aplica afuera: SELECT * FROM (<consulta>) LIMIT 50. Lo que haya adentro
// (LIMIT, OFFSET, ORDER BY) se respeta, pero nunca salen más de 50 filas.
// Los comentarios SQL se rechazan antes: podrían anular el paréntesis final.
function conLimiteAplicado(sql) {
  const sinPuntoYComa = sql.trim().replace(/;\s*$/, '');
  if (/--|\/\*/.test(sinPuntoYComa)) throw new Error('contiene comentarios SQL');
  if (esSqlServer()) return conTopSqlServer(sinPuntoYComa);
  return `SELECT * FROM (${sinPuntoYComa}) AS consulta_ia LIMIT ${LIMITE_MAXIMO_FILAS}`;
}

// SQL Server: no se puede envolver como en SQLite (un ORDER BY dentro de una
// subconsulta da error), así que el tope va en el propio SELECT de afuera:
// si no trae TOP se le agrega TOP (50); si trae uno mayor, se baja a 50.
// Si la IA escribió LIMIT n al final (costumbre de SQLite), se cambia por TOP.
function conTopSqlServer(consulta) {
  let q = consulta.trim();
  let limiteEscrito = null;
  const mLimit = q.match(/\s+limit\s+(\d+)\s*$/i);
  if (mLimit) { limiteEscrito = Number(mLimit[1]); q = q.slice(0, mLimit.index); }
  if (/\blimit\b|\boffset\b|\bfetch\b/i.test(q)) throw new Error('usa LIMIT/OFFSET/FETCH en un lugar que no se puede ajustar');
  const m = q.match(/^select\s+(distinct\s+)?(top\s*\(?\s*(\d+)\s*\)?\s+(percent\s+)?)?/i);
  if (!m) throw new Error('no empieza con SELECT');
  if (m[4]) throw new Error('TOP PERCENT no permitido');
  const pedido = m[3] ? Number(m[3]) : limiteEscrito;
  const tope = Math.min(pedido || LIMITE_MAXIMO_FILAS, LIMITE_MAXIMO_FILAS);
  return `SELECT ${m[1] || ''}TOP (${tope}) ${q.slice(m[0].length)}`;
}

// Corre la consulta con tiempo máximo (ver TIEMPO_MAXIMO_CONSULTA_MS).
async function ejecutarConTiempoMaximo(db, sql) {
  let temporizador = null;
  let vencido = false;
  const consulta = db.all(sql);
  const limite = new Promise((_, rechazar) => {
    temporizador = setTimeout(() => {
      vencido = true;
      try { db.getDatabaseInstance().interrupt(); } catch (e) { /* ya terminó */ }
      const error = new Error(`la consulta superó ${TIEMPO_MAXIMO_CONSULTA_MS / 1000} s y se canceló`);
      error.code = 'TIEMPO_AGOTADO';
      rechazar(error);
    }, TIEMPO_MAXIMO_CONSULTA_MS);
  });
  try {
    return await Promise.race([consulta, limite]);
  } finally {
    clearTimeout(temporizador);
    if (vencido) {
      // Se descarta esta conexión: la próxima consulta abre una nueva y no
      // queda esperando detrás de la cancelada. Se cierra cuando termine.
      if (dbSoloLecturaPromise && (await dbSoloLecturaPromise.catch(() => null)) === db) dbSoloLecturaPromise = null;
      consulta.catch(() => {}).finally(() => { db.close().catch(() => {}); });
    }
  }
}

// Punto de entrada: valida, aplica el límite, ejecuta contra la conexión
// de solo lectura, y registra en el log qué se corrió. Lanza si el SQL no
// pasa la validación o si SQLite lo rechaza (sintaxis inválida, etc.) — a
// propósito, quien llama a esto debe decidir qué hacer con ese error (ver
// whatsapp_bot_service.js: cae al mensaje de "no entendí", nunca se le
// muestra el error crudo a la persona por WhatsApp).
//
// Auditoría 01/12/2026 (H-08): el log ya no guarda el texto de la pregunta
// ni el SQL (pueden traer nombres o teléfonos); solo datos para diagnóstico:
// largo de la pregunta, tablas consultadas, filas y tiempo.
async function ejecutarConsultaSql(sql, fraseOriginal) {
  const sqlValidado = validarConsultaSql(sql);
  const sqlConLimite = conLimiteAplicado(sqlValidado);
  const tablas = [...new Set(extraerTablasReferenciadas(sqlValidado).map(t => t.toLowerCase()))].join(', ');
  const largoPregunta = String(fraseOriginal || '').length;
  const inicio = Date.now();
  if (esSqlServer()) {
    try {
      const pool = await obtenerPoolIa();
      const r = await pool.request().query(sqlConLimite); // requestTimeout de 5 s en el pool
      const filas = filasComoTexto(r.recordset);
      console.log(`🔎 Modo consulta (SQL libre, SQL Server): pregunta de ${largoPregunta} caracteres, tablas: ${tablas}, ${filas.length} fila(s), ${Date.now() - inicio} ms.`);
      return filas;
    } catch (e) {
      if (e && e.code === 'ETIMEOUT') e.code = 'TIEMPO_AGOTADO';
      console.warn(`🔎 Modo consulta (SQL libre, SQL Server) falló: pregunta de ${largoPregunta} caracteres, tablas: ${tablas}, ${Date.now() - inicio} ms (${e.code || 'error de SQL Server'}).`);
      throw e;
    }
  }
  const db = await obtenerDbSoloLectura();
  try {
    const filas = await ejecutarConTiempoMaximo(db, sqlConLimite);
    console.log(`🔎 Modo consulta (SQL libre): pregunta de ${largoPregunta} caracteres, tablas: ${tablas}, ${filas.length} fila(s), ${Date.now() - inicio} ms.`);
    return filas;
  } catch (e) {
    console.warn(`🔎 Modo consulta (SQL libre) falló: pregunta de ${largoPregunta} caracteres, tablas: ${tablas}, ${Date.now() - inicio} ms (${e.code || 'error de SQLite'}).`);
    throw e;
  }
}

module.exports = {
  TABLAS_PERMITIDAS,
  validarConsultaSql,
  conLimiteAplicado,
  obtenerPoolIa, // solo para scripts/probar_consulta_ia.js
  obtenerEsquemaPermitido,
  ejecutarConsultaSql,
  LIMITE_MAXIMO_FILAS,
};
