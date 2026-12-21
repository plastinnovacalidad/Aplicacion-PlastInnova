// ======================== ADAPTADOR SQL SERVER ========================
//
// Migración SQLite -> SQL Server, módulo M00.
//
// Este archivo hace que SQL Server "se vea" igual que la conexión SQLite que
// la app usa desde siempre: el mismo objeto con db.get / db.all / db.run /
// db.exec, con los mismos parámetros "?" y los mismos resultados
// ({ lastID, changes } en db.run). Así, las rutas y los archivos de data/ no
// necesitan saber con qué motor están hablando.
//
// Lo que se traduce aquí, en un solo lugar (para no repetirlo en cada módulo):
//   - Parámetros "?"            -> @p0, @p1, ... (sin tocar los "?" dentro de textos)
//   - datetime('now','localtime') / date('now', ...) -> SYSDATETIME() / DATEADD(...)
//     (16/12/2026: con cualquier combinación de 'localtime' y '±N días/horas/
//     minutos/meses/años', y también con el desplazamiento como parámetro:
//     date('now', ?) con '-7 days')
//   - date(columna) -> CAST(columna AS DATE)   (16/12/2026)
//   - substr(columna, 1, n) -> LEFT(CONVERT(NVARCHAR(30), columna, 120), n)
//     (sirve para cortar fechas "AAAA-MM": 120 = formato AAAA-MM-DD HH:MI:SS)
//   - LIMIT n dentro de una subconsulta "(SELECT ... LIMIT n)" -> TOP (n)
//   - LENGTH(expr)               -> LEN(expr)   (LEN no cuenta espacios finales,
//     pero se usa para ordenar c�digos ya recortados)
//   - IFNULL(                    -> ISNULL(
//   - LIMIT n [OFFSET m] al final -> TOP (n)  u  OFFSET m ROWS FETCH NEXT n ROWS ONLY
//   - INSERT OR IGNORE           -> INSERT normal; si choca con una llave única no hace nada
//   - BEGIN / COMMIT / ROLLBACK  -> una transacción real de SQL Server
//   - Fechas: la app sigue recibiendo TEXTO "AAAA-MM-DD HH:MM:SS" (o "AAAA-MM-DD"
//     para columnas de solo fecha), igual que con SQLite. Y lo que la app manda
//     (por ejemplo new Date().toISOString(), que viene en hora UTC con "Z") se
//     guarda en hora de Colombia.
//
// Lo que NO se traduce aquí (porque depende de cada consulta) se ajusta módulo
// por módulo: "||" para unir textos, GROUP_CONCAT, strftime, substr sobre
// fechas, INSERT OR REPLACE, ON CONFLICT, PRAGMA. Cuando una consulta trae
// algo de eso, se avisa en la consola con "[SQL Server] Revisar consulta" para
// ubicarla fácil durante las pruebas de cada módulo.

const sql = require('mssql');
const { AsyncLocalStorage } = require('async_hooks');

// ------------------------------------------------------------- configuración
function configuracionDesdeEnv() {
  const faltan = ['MSSQL_SERVER', 'MSSQL_DATABASE', 'MSSQL_APP_USER', 'MSSQL_APP_PASSWORD']
    .filter((k) => !process.env[k]);
  if (faltan.length) {
    throw new Error(`MOTOR_BD=sqlserver pero faltan en el .env: ${faltan.join(', ')}`);
  }
  return {
    server: process.env.MSSQL_SERVER,
    port: Number(process.env.MSSQL_PORT || 1433),
    database: process.env.MSSQL_DATABASE,
    user: process.env.MSSQL_APP_USER,
    password: process.env.MSSQL_APP_PASSWORD,
    options: {
      encrypt: true,
      trustServerCertificate: String(process.env.MSSQL_TRUST_CERT).toLowerCase() === 'true',
      // Las fechas se manejan como "hora de pared" de Colombia (ver más abajo).
      useUTC: true,
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    requestTimeout: 60000,
  };
}

// --------------------------------------------------------------------- fechas
const dos = (n) => String(n).padStart(2, '0');

// Date (convención "hora de pared": sus componentes UTC son la hora de Colombia) -> texto
function fechaATexto(d, soloFecha) {
  const base = `${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}-${dos(d.getUTCDate())}`;
  return soloFecha ? base : `${base} ${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}:${dos(d.getUTCSeconds())}`;
}

// Un instante real (Date de JavaScript) -> texto en hora local del servidor (Colombia)
function instanteATextoLocal(d) {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
}

const RE_ISO_CON_ZONA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const RE_DIA_MES_ANO = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

// Ajusta un parámetro antes de mandarlo a SQL Server.
// esFecha: si la columna destino es de fecha (true), no lo es (false) o no se
// sabe (null/undefined: se hace como siempre).
function prepararValor(v, esFecha) {
  if (v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return isNaN(v) ? null : instanteATextoLocal(v);
  if (typeof v === 'string') {
    // new Date().toISOString() -> "2026-10-19T14:13:52.123Z" (UTC): se guarda en hora de Colombia
    if (RE_ISO_CON_ZONA.test(v)) {
      const d = new Date(v);
      if (!isNaN(d)) return instanteATextoLocal(d);
    }
    // "31/07/2026" (día/mes/año): SQL Server lo leería como mes/día, se pasa a
    // "2026-07-31". 19/12/2026: no si va a una columna de texto (ver abajo).
    const m = esFecha === false ? null : v.match(RE_DIA_MES_ANO);
    if (m) return `${m[3]}-${dos(m[2])}-${dos(m[1])}`;
  }
  return v;
}

function tipoParametro(v) {
  if (v === null) return sql.NVarChar(sql.MAX);
  if (typeof v === 'number') {
    if (Number.isInteger(v) && Math.abs(v) < 2147483648) return sql.Int;
    if (Number.isInteger(v)) return sql.BigInt;
    return sql.Float;
  }
  if (Buffer.isBuffer(v)) return sql.VarBinary(sql.MAX);
  const s = String(v);
  return s.length <= 4000 ? sql.NVarChar(4000) : sql.NVarChar(sql.MAX);
}

// Convierte las filas que devuelve SQL Server al formato que la app espera
function normalizarFilas(recordset) {
  if (!recordset || !recordset.length) return recordset ? [...recordset] : [];
  const columnas = recordset.columns || {};
  const soloFecha = new Set(
    Object.entries(columnas).filter(([, c]) => c.type === sql.Date).map(([n]) => n)
  );
  return recordset.map((fila) => {
    const nueva = {};
    for (const k of Object.keys(fila)) {
      let v = fila[k];
      // Si la consulta repite un nombre de columna (ej. "u.*, r.id as rol_id"),
      // SQL Server entrega un arreglo con los dos valores; SQLite se queda con
      // el último. Se hace igual para que la app reciba un solo valor.
      if (Array.isArray(v)) v = v[v.length - 1];
      if (v instanceof Date) nueva[k] = fechaATexto(v, soloFecha.has(k));
      else if (typeof v === 'bigint') nueva[k] = Number(v);
      else nueva[k] = v;
    }
    return nueva;
  });
}

// -------------------------------------------------------------- traducción SQL
// Separa el texto en partes "código" y partes "texto entre comillas simples",
// para que las traducciones nunca toquen el contenido de un texto.
function partir(sqlTexto) {
  const partes = [];
  let i = 0, inicio = 0;
  while (i < sqlTexto.length) {
    if (sqlTexto[i] === "'") {
      if (i > inicio) partes.push({ codigo: true, t: sqlTexto.slice(inicio, i) });
      let j = i + 1;
      while (j < sqlTexto.length) {
        if (sqlTexto[j] === "'" && sqlTexto[j + 1] === "'") { j += 2; continue; }
        if (sqlTexto[j] === "'") break;
        j++;
      }
      partes.push({ codigo: false, t: sqlTexto.slice(i, j + 1) });
      i = j + 1; inicio = i;
    } else i++;
  }
  if (inicio < sqlTexto.length) partes.push({ codigo: true, t: sqlTexto.slice(inicio) });
  return partes;
}

// Parte una lista "a, b(c, d), 'e,f'" por las comas de primer nivel
// (sin cortar dentro de paréntesis ni de textos entre comillas).
function partirPorComas(texto) {
  const piezas = [];
  let nivel = 0, actual = '';
  for (const p of partir(texto)) {
    if (!p.codigo) { actual += p.t; continue; }
    for (const c of p.t) {
      if (c === '(') nivel++;
      if (c === ')') nivel--;
      if (c === ',' && nivel === 0) { piezas.push(actual.trim()); actual = ''; continue; }
      actual += c;
    }
  }
  if (actual.trim()) piezas.push(actual.trim());
  return piezas;
}

// "INSERT ... ON CONFLICT(col) DO UPDATE SET ... / DO NOTHING" (upsert de
// SQLite) -> MERGE de SQL Server. Los valores nuevos quedan con el mismo
// nombre "excluded", así el SET de la consulta original sirve tal cual.
// WITH (HOLDLOCK) evita que dos personas guardando a la vez creen la fila
// dos veces.
const RE_UPSERT = /^\s*INSERT\s+INTO\s+([\w.\[\]]+)\s*\(([^)]*)\)\s*VALUES\s*\(([\s\S]*)\)\s*ON\s+CONFLICT\s*\(([^)]*)\)\s*DO\s+(NOTHING|UPDATE\s+SET\s+([\s\S]*?))\s*(;\s*SELECT\s+CAST\(SCOPE_IDENTITY\(\)\s+AS\s+INT\)\s+AS\s+__lastID)?\s*;?\s*$/i;
function convertirUpsert(s) {
  const m = s.match(RE_UPSERT);
  if (!m) return s;
  const [, tabla, colsTxt, valsTxt, llavesTxt, accion, setTxt, sufijo] = m;
  const cols = colsTxt.split(',').map((c) => c.trim());
  const vals = partirPorComas(valsTxt);
  if (cols.length !== vals.length) return s; // no se reconoce: queda el aviso para revisarla a mano
  const llaves = llavesTxt.split(',').map((c) => c.trim());
  let set = setTxt, condicion = '';
  if (set) {
    const mWhere = set.match(/\s+WHERE\s+([\s\S]+)$/i);
    if (mWhere) { condicion = ` AND (${mWhere[1]})`; set = set.slice(0, mWhere.index); }
  }
  return `MERGE INTO ${tabla} WITH (HOLDLOCK)
USING (SELECT ${cols.map((c, i) => `${vals[i]} AS ${c}`).join(', ')}) AS excluded
ON (${llaves.map((k) => `${tabla}.${k} = excluded.${k}`).join(' AND ')})
${/^NOTHING$/i.test(accion) ? '' : `WHEN MATCHED${condicion} THEN UPDATE SET ${set}\n`}WHEN NOT MATCHED THEN INSERT (${cols.join(', ')}) VALUES (${cols.map((c) => `excluded.${c}`).join(', ')});${sufijo ? sufijo.replace(/^;/, '') : ''}`;
}

const RE_SQLITE_PENDIENTE = [
  [/\|\|/, '"||" para unir textos (usar CONCAT)'],
  [/\bGROUP_CONCAT\s*\(/i, 'GROUP_CONCAT (usar STRING_AGG)'],
  [/\bstrftime\s*\(/i, 'strftime'],
  [/\bjulianday\s*\(/i, 'julianday'],
  [/\bdate(time)?\s*\(/i, 'date()/datetime() de SQLite'],
  [/\bsubstr\s*\(/i, 'substr (revisar si es sobre una fecha)'],
  [/\bINSERT\s+OR\s+REPLACE\b/i, 'INSERT OR REPLACE'],
  [/\bON\s+CONFLICT\b/i, 'ON CONFLICT'],
  [/\bPRAGMA\b/i, 'PRAGMA'],
  [/\bCOLLATE\s+NOCASE\b/i, 'COLLATE NOCASE'],
  [/\browid\b/i, 'rowid'],
  [/\blast_insert_rowid\s*\(/i, 'last_insert_rowid()'],
  [/\bLIMIT\b/i, 'LIMIT en una subconsulta'],
];
const yaAvisadas = new Set();

// date('now', ...) / datetime('now', ...) de SQLite con sus modificadores
// fijos ('localtime', '-6 days', '+1 month'...). SQL Server ya trabaja en
// hora de Colombia, así que 'localtime' no cambia nada. Si trae un
// modificador que no se conoce, se deja igual (y sale el aviso de revisar).
const UNIDADES_FECHA = { day: 'day', days: 'day', hour: 'hour', hours: 'hour', minute: 'minute', minutes: 'minute',
  second: 'second', seconds: 'second', month: 'month', months: 'month', year: 'year', years: 'year' };
function traducirAhora(funcion, modificadoresTxt, original) {
  let expr = 'SYSDATETIME()';
  const mods = modificadoresTxt ? modificadoresTxt.split(',').map((m) => m.trim()).filter(Boolean) : [];
  for (const mod of mods) {
    const txt = mod.replace(/^'|'$/g, '').trim().toLowerCase();
    if (txt === 'localtime') continue;
    const m = txt.match(/^([+-]?\d+)\s+([a-z]+)$/);
    if (!m || !UNIDADES_FECHA[m[2]]) return original;
    expr = `DATEADD(${UNIDADES_FECHA[m[2]]}, ${parseInt(m[1], 10)}, ${expr})`;
  }
  return funcion.toLowerCase() === 'date' ? `CAST(${expr} AS DATE)` : expr;
}

// "(SELECT ... LIMIT n)" -> "(SELECT TOP (n) ...)". Se recorre con paréntesis
// balanceados (sin contar los que van dentro de textos entre comillas).
function convertirLimitEnSubconsultas(s) {
  const re = /\(\s*SELECT\b/gi;
  let m, salida = s, cambio = true, vueltas = 0;
  while (cambio && vueltas++ < 20) {
    cambio = false;
    re.lastIndex = 0;
    while ((m = re.exec(salida))) {
      const ini = m.index;
      let nivel = 0, j = ini, enTexto = false;
      for (; j < salida.length; j++) {
        const c = salida[j];
        if (c === "'") { if (enTexto && salida[j + 1] === "'") { j++; continue; } enTexto = !enTexto; continue; }
        if (enTexto) continue;
        if (c === '(') nivel++;
        else if (c === ')') { nivel--; if (nivel === 0) break; }
      }
      if (j >= salida.length) break;
      const interior = salida.slice(ini + 1, j);
      const mLim = interior.match(/\s+LIMIT\s+(\d+|@p\d+)\s*$/i);
      if (!mLim) continue;
      const sinLimit = interior.slice(0, mLim.index)
        .replace(/^\s*SELECT\s+(DISTINCT\s+)?/i, (m0, d) => `SELECT ${d || ''}TOP (${mLim[1]}) `);
      salida = salida.slice(0, ini + 1) + sinLimit + salida.slice(j);
      cambio = true;
      break;
    }
  }
  return salida;
}

function traducir(sqlOriginal) {
  let s = String(sqlOriginal);

  // Funciones de fecha de SQLite con textos fijos (se hacen antes de partir, porque llevan comillas)
  s = s.replace(/\b(date|datetime)\s*\(\s*'now'\s*((?:,\s*'[^']*'\s*)*)\)/gi,
    (original, funcion, mods) => traducirAhora(funcion, mods.replace(/^\s*,/, ''), original));
  // Desplazamiento como parámetro (ej. date('now', ?) con '-7 days'): se
  // asume en días, que es como lo usa la app.
  s = s.replace(/\b(date|datetime)\s*\(\s*'now'\s*(?:,\s*'localtime'\s*)?,\s*\?\s*\)/gi, (original, funcion) => {
    const expr = "DATEADD(day, CAST(REPLACE(REPLACE(REPLACE(?, ' days', ''), ' day', ''), '+', '') AS INT), SYSDATETIME())";
    return funcion.toLowerCase() === 'date' ? `CAST(${expr} AS DATE)` : expr;
  });

  // INSERT OR IGNORE: se ejecuta como INSERT normal (el choque se maneja en ejecutar)
  let ignorarDuplicados = false;
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(s)) {
    s = s.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
    ignorarDuplicados = true;
  }

  // Parámetros e IFNULL, solo fuera de los textos
  let n = 0;
  s = partir(s).map((p) => {
    if (!p.codigo) return p.t;
    return p.t.replace(/\?/g, () => `@p${n++}`).replace(/\bIFNULL\s*\(/gi, 'ISNULL(')
      // LENGTH(expr) -> LEN(expr) (SQLite cuenta caracteres; SQL Server LEN ignora espacios finales)
      .replace(/\bLENGTH\s*\(/gi, 'LEN(')
      // date(columna) -> CAST(columna AS DATE)
      .replace(/\bdate\s*\(\s*([A-Za-z_][\w.]*)\s*\)/gi, 'CAST($1 AS DATE)')
      // substr(columna, 1, n) -> primeros n caracteres (también de una fecha)
      .replace(/\bsubstr\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*1\s*,\s*(\d+)\s*\)/gi, 'LEFT(CONVERT(NVARCHAR(30), $1, 120), $2)');
  }).join('');

  // LIMIT dentro de subconsultas
  s = convertirLimitEnSubconsultas(s);

  // Upsert de SQLite (ON CONFLICT) -> MERGE
  s = convertirUpsert(s);

  // LIMIT n [OFFSET m] al final de la consulta
  const mLimit = s.match(/\s+LIMIT\s+(\d+|@p\d+)(?:\s+OFFSET\s+(\d+|@p\d+))?\s*;?\s*$/i);
  if (mLimit) {
    const cuantos = mLimit[1], desde = mLimit[2];
    s = s.slice(0, mLimit.index);
    const codigoSinTextos = partir(s).filter((p) => p.codigo).map((p) => p.t).join(' ');
    if (desde || /\bORDER\s+BY\b/i.test(codigoSinTextos)) {
      if (!/\bORDER\s+BY\b/i.test(codigoSinTextos)) s += ' ORDER BY (SELECT NULL)';
      s += ` OFFSET ${desde || 0} ROWS FETCH NEXT ${cuantos} ROWS ONLY`;
    } else {
      s = s.replace(/^\s*SELECT\s+(DISTINCT\s+)?/i, (m0, d) => `SELECT ${d || ''}TOP (${cuantos}) `);
    }
  }

  // Avisar (una sola vez por consulta) si quedó algo de SQLite sin traducir
  const codigo = partir(s).filter((p) => p.codigo).map((p) => p.t).join(' ');
  const pendientes = RE_SQLITE_PENDIENTE.filter(([re]) => re.test(codigo)).map(([, nombre]) => nombre);
  if (pendientes.length) {
    const clave = String(sqlOriginal).replace(/\s+/g, ' ').trim();
    if (!yaAvisadas.has(clave)) {
      yaAvisadas.add(clave);
      console.warn(`⚠️ [SQL Server] Revisar consulta (${pendientes.join(', ')}): ${clave.slice(0, 300)}`);
    }
  }

  return { sql: s, cantidadParametros: n, ignorarDuplicados };
}

// 19/12/2026 (auditoría SQL Server): "dd/mm/aaaa" solo se convierte a
// "aaaa-mm-dd" cuando el parámetro va a una columna de FECHA. Antes se
// convertía siempre y cambiaba textos libres: por ejemplo el lote/fecha de una
// garantía ("24/06/2022", columna de texto) se guardaba como "2022-06-24" y las
// búsquedas por ese texto dejaban de coincidir. Se mira a qué columna va cada
// "?" (INSERT ... VALUES, SET col = ?, WHERE col = ?, IN (...), BETWEEN) y
// su tipo en SQL Server. Si no se puede saber, se hace como antes (se
// convierte), para no cambiar lo que ya funcionaba.
const TIPOS_FECHA = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset']);
const nombreLimpio = (t) => String(t || '').replace(/[\[\]"]/g, '').split('.').pop().trim().toLowerCase();

// Para cada "?" de la consulta (en orden): { tabla, columna } o null.
function columnasDeParametros(sqlTexto) {
  const s = String(sqlTexto);
  const partes = partir(s);
  // Texto de código con los textos entre comillas vaciados (mismas posiciones de los "?").
  const codigo = partes.map((p) => (p.codigo ? p.t : "'" + ' '.repeat(Math.max(0, p.t.length - 2)) + (p.t.length > 1 ? "'" : ''))).join('');
  const posiciones = [];
  for (let i = 0; i < codigo.length; i++) if (codigo[i] === '?') posiciones.push(i);
  const res = posiciones.map(() => null);
  const mUpd = codigo.match(/^\s*UPDATE\s+([\w.\[\]"]+)/i);
  const tablaUpdate = mUpd ? nombreLimpio(mUpd[1]) : null;
  // INSERT [OR IGNORE] INTO tabla (cols) VALUES (...), (...)
  const mIns = codigo.match(/^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([\w.\[\]"]+)\s*\(([^)]*)\)\s*VALUES\s*/i);
  let finValues = 0;
  if (mIns) {
    const tabla = nombreLimpio(mIns[1]);
    const cols = mIns[2].split(',').map(nombreLimpio);
    let i = mIns[0].length;
    while (i < codigo.length) {
      while (i < codigo.length && /[\s,]/.test(codigo[i])) i++;
      if (codigo[i] !== '(') break;
      // un grupo "( ... )" de primer nivel
      let nivel = 0, j = i;
      for (; j < codigo.length; j++) {
        if (codigo[j] === '(') nivel++;
        else if (codigo[j] === ')') { nivel--; if (nivel === 0) break; }
      }
      // piezas por comas de primer nivel dentro del grupo
      let k = i + 1, inicioPieza = k, n = 0, col = 0;
      for (; k <= j; k++) {
        const c = codigo[k];
        if (c === '(') n++;
        else if (c === ')' && k !== j) n--;
        if ((c === ',' && n === 0) || k === j) {
          const pieza = codigo.slice(inicioPieza, k);
          const preguntas = [];
          for (let x = inicioPieza; x < k; x++) if (codigo[x] === '?') preguntas.push(x);
          if (pieza.trim() === '?' && preguntas.length === 1 && cols[col]) {
            res[posiciones.indexOf(preguntas[0])] = { tabla, columna: cols[col] };
          }
          col++; inicioPieza = k + 1;
        }
      }
      i = j + 1; finValues = i;
    }
  }
  // "col = ?", "col LIKE ?", "col IN (?, ?)", "col BETWEEN ? AND ?"
  posiciones.forEach((pos, idx) => {
    if (res[idx] || pos < finValues) return;
    const antes = codigo.slice(Math.max(0, pos - 300), pos);
    const m = antes.match(/([\w.\[\]"]+)\s*(?:=|<>|!=|<=|>=|<|>|\bNOT\s+LIKE|\bLIKE)\s*$/i)
      || antes.match(/([\w.\[\]"]+)\s+(?:NOT\s+)?IN\s*\(\s*(?:\?\s*,\s*)*$/i)
      || antes.match(/([\w.\[\]"]+)\s+(?:NOT\s+)?BETWEEN\s*(?:\?\s+AND\s*)?$/i);
    if (!m) return;
    const nombre = m[1].replace(/[\[\]"]/g, '');
    const partesNombre = nombre.split('.');
    const columna = partesNombre.pop().toLowerCase();
    if (!/^[a-z_][\w]*$/.test(columna)) return;
    const tabla = partesNombre.length ? null : tablaUpdate;   // con alias (g.col) no se sabe la tabla
    res[idx] = { tabla, columna };
  });
  return res;
}

// true = columna de fecha, false = columna que NO es fecha, null = no se sabe.
function esColumnaFecha(destino, tipos) {
  if (!destino || !tipos) return null;
  const { tabla, columna } = destino;
  if (tabla && tipos.porTabla.has(tabla) && tipos.porTabla.get(tabla).has(columna)) {
    return TIPOS_FECHA.has(tipos.porTabla.get(tabla).get(columna));
  }
  const conjunto = tipos.porColumna.get(columna);
  if (!conjunto || !conjunto.size) return null;
  const todos = [...conjunto];
  if (todos.every((t) => TIPOS_FECHA.has(t))) return true;
  if (todos.every((t) => !TIPOS_FECHA.has(t))) return false;
  return null;
}

async function cargarTiposColumnas(pool) {
  const r = await pool.request().query(
    "SELECT TABLE_NAME AS tabla, COLUMN_NAME AS columna, DATA_TYPE AS tipo FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'calidad'");
  const porTabla = new Map(), porColumna = new Map();
  for (const f of r.recordset) {
    const t = String(f.tabla).toLowerCase(), c = String(f.columna).toLowerCase(), tipo = String(f.tipo).toLowerCase();
    if (!porTabla.has(t)) porTabla.set(t, new Map());
    porTabla.get(t).set(c, tipo);
    if (!porColumna.has(c)) porColumna.set(c, new Set());
    porColumna.get(c).add(tipo);
  }
  return { porTabla, porColumna, cargadoEn: Date.now() };
}

function aplanarParametros(params) {
  if (params === undefined || params === null) return [];
  if (Array.isArray(params)) return params;
  if (typeof params === 'object' && !(params instanceof Date) && !Buffer.isBuffer(params)) {
    throw new Error('El adaptador SQL Server solo acepta parámetros "?" (lista), no parámetros con nombre.');
  }
  return [params];
}

const numeroError = (e) => e && (e.number ?? e.originalError?.number ?? e.originalError?.info?.number);
const ES_DUPLICADO = (e) => [2627, 2601].includes(numeroError(e));

// ------------------------------------------------------------------ adaptador
async function crearAdaptador() {
  const pool = await new sql.ConnectionPool(configuracionDesdeEnv()).connect();

  // Tipos de las columnas (para saber cuáles son de fecha). Se recargan si
  // aparece una columna que no se conocía (las migraciones de arranque crean
  // columnas nuevas), como mucho una vez por minuto.
  let tipos = null;
  async function tiposAlDia(destinos) {
    const desconocida = destinos.some((d) => d && (!tipos || !tipos.porColumna.has(d.columna)));
    if (!tipos || (desconocida && Date.now() - tipos.cargadoEn > 60000)) {
      try { tipos = await cargarTiposColumnas(pool); } catch (e) { /* sin tipos se hace como antes */ }
    }
    return tipos;
  }
  const destinosCache = new Map();
  function destinosDe(sqlTexto) {
    const clave = String(sqlTexto);
    let d = destinosCache.get(clave);
    if (!d) {
      d = columnasDeParametros(clave);
      if (destinosCache.size > 3000) destinosCache.clear();
      destinosCache.set(clave, d);
    }
    return d;
  }

  // Transacciones (M01). Igual que con SQLite (BEGIN IMMEDIATE) se abre una
  // sola transacción a la vez; las demás esperan su turno.
  //  - enTransaccion() (db/connection.js) usa db.transaccion(fn): la
  //    transacción queda amarrada SOLO a las consultas de esa operación
  //    (AsyncLocalStorage), así las consultas de otras personas que llegan al
  //    mismo tiempo siguen por fuera y no se deshacen si esa operación falla.
  //  - db.exec('BEGIN') / COMMIT / ROLLBACK directos (scripts) siguen
  //    funcionando con una transacción general, como en M00.
  const contexto = new AsyncLocalStorage();
  let tx = null;                          // transacción general abierta con exec('BEGIN')
  let ocupado = false;                    // hay una transacción abierta (de cualquier tipo)
  const esperandoTx = [];                 // quienes esperan para abrir su propia transacción

  async function tomarTurno() {
    while (ocupado) await new Promise((r) => esperandoTx.push(r));
    ocupado = true;
  }
  function soltarTurno() {
    ocupado = false;
    const siguiente = esperandoTx.shift();
    if (siguiente) siguiente();
  }

  async function ejecutar(sqlTexto, params) {
    const { sql: consulta, ignorarDuplicados } = traducir(sqlTexto);
    const crudos = aplanarParametros(params);
    // 19/12/2026: "dd/mm/aaaa" solo se convierte si va a una columna de fecha.
    let destinos = [];
    if (crudos.some((v) => typeof v === 'string' && RE_DIA_MES_ANO.test(v))) {
      destinos = destinosDe(sqlTexto);
      await tiposAlDia(destinos);
    }
    const valores = crudos.map((v, i) => prepararValor(v, esColumnaFecha(destinos[i], tipos)));
    const T = contexto.getStore() || tx;  // transacción a la que pertenece esta consulta (si hay)
    const correr = async () => {
      const req = T ? new sql.Request(T.t) : pool.request();
      valores.forEach((v, i) => {
        const tipo = tipoParametro(v);
        // Lo que no es número, null ni Buffer viaja como texto: se convierte a
        // String para que el driver no lo rechace ("Invalid string").
        if (v !== null && typeof v === 'object' && !Buffer.isBuffer(v)) {
          console.warn(`⚠️ [SQL Server] Parámetro p${i} llegó como objeto/arreglo (${JSON.stringify(v).slice(0, 80)}). Consulta: ${consulta.replace(/\s+/g, ' ').slice(0, 200)}`);
        }
        const valor = (v === null || typeof v === 'number' || Buffer.isBuffer(v)) ? v : String(v);
        req.input(`p${i}`, tipo, valor);
      });
      return req.query(consulta);
    };
    try {
      if (T) {
        // dentro de una transacción las consultas van una por una
        const p = T.cola.then(correr);
        T.cola = p.catch(() => {});
        return await p;
      }
      return await correr();
    } catch (e) {
      if (ignorarDuplicados && ES_DUPLICADO(e)) return { recordset: [], recordsets: [], rowsAffected: [0], ignorado: true };
      // Las rutas reconocen "ya existe" buscando la palabra UNIQUE en el
      // mensaje (así lo decía SQLite); SQL Server lo dice distinto y en el
      // idioma del servidor, por eso se agrega la misma marca.
      if (ES_DUPLICADO(e) && !/UNIQUE/.test(e.message)) e.message = `UNIQUE constraint failed: ${e.message}`;
      e.message = `${e.message}\n   Consulta: ${consulta.replace(/\s+/g, ' ').slice(0, 400)}`;
      throw e;
    }
  }

  async function iniciarTransaccion() {
    if (contexto.getStore()) throw new Error('Ya hay una transacción abierta en esta operación (BEGIN dentro de enTransaccion).');
    await tomarTurno();
    const t = new sql.Transaction(pool);
    try { await t.begin(); } catch (e) { soltarTurno(); throw e; }
    tx = { t, cola: Promise.resolve() };
  }
  async function terminarTransaccion(confirmar) {
    if (!tx) return; // igual que antes: un COMMIT/ROLLBACK sin transacción no rompe nada
    const T = tx;
    try {
      await T.cola;
      if (confirmar) await T.t.commit(); else await T.t.rollback();
    } finally {
      tx = null;
      soltarTurno();
    }
  }

  const db = {
    motor: 'sqlserver',
    pool,

    async all(sqlTexto, params) {
      const r = await ejecutar(sqlTexto, params);
      return normalizarFilas(r.recordset);
    },

    async get(sqlTexto, params) {
      const r = await ejecutar(sqlTexto, params);
      return normalizarFilas(r.recordset)[0];
    },

    async run(sqlTexto, params) {
      const esInsert = /^\s*INSERT\b/i.test(String(sqlTexto).replace(/^\s*INSERT\s+OR\s+IGNORE/i, 'INSERT'));
      const texto = esInsert ? `${sqlTexto};\nSELECT CAST(SCOPE_IDENTITY() AS INT) AS __lastID` : sqlTexto;
      const r = await ejecutar(texto, params);
      if (r.ignorado) return { lastID: undefined, changes: 0 };
      const changes = esInsert ? ((r.rowsAffected || [])[0] || 0) : (r.rowsAffected || []).reduce((a, b) => a + b, 0);
      let lastID;
      if (esInsert && r.recordset && r.recordset[0]) lastID = r.recordset[0].__lastID ?? undefined;
      return { lastID, changes };
    },

    // Usado por enTransaccion() de db/connection.js. Si fn falla, se deshace
    // todo y el error sigue su camino igual que antes.
    async transaccion(fn) {
      if (contexto.getStore()) return fn(db); // ya estamos dentro de una: se une a ella
      await tomarTurno();
      const T = { t: new sql.Transaction(pool), cola: Promise.resolve() };
      try { await T.t.begin(); } catch (e) { soltarTurno(); throw e; }
      try {
        const resultado = await contexto.run(T, () => fn(db));
        await T.cola;
        await T.t.commit();
        return resultado;
      } catch (error) {
        try { await T.cola; await T.t.rollback(); } catch (e) { /* SQL Server pudo haberla cancelado ya */ }
        throw error;
      } finally {
        soltarTurno();
      }
    },

    async exec(sqlTexto) {
      const s = String(sqlTexto).trim().replace(/;\s*$/, '');
      if (/^BEGIN(\s+(IMMEDIATE|DEFERRED|EXCLUSIVE|TRANSACTION))?$/i.test(s)) return iniciarTransaccion();
      if (/^(COMMIT|END)(\s+TRANSACTION)?$/i.test(s)) return terminarTransaccion(true);
      if (/^ROLLBACK(\s+TRANSACTION)?$/i.test(s)) return terminarTransaccion(false);
      if (/^PRAGMA\b/i.test(s)) return; // configuraciones propias de SQLite: no aplican
      await ejecutar(sqlTexto, []);
    },

    async close() {
      await pool.close();
    },
  };
  return db;
}

module.exports = { crearAdaptador, traducir, prepararValor, fechaATexto, columnasDeParametros, esColumnaFecha };
