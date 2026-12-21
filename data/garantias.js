const { getDb } = require('../db/connection');
const { normalizarFechaReporte } = require('../utils/fechas');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111

function buscarClientes(q) {
  return getDb().all(
    'SELECT nit, razon_social, codigo_vendedor, nombre_vendedor, ciudad FROM clientes WHERE nit LIKE ? OR razon_social LIKE ? LIMIT 15',
    [`%${q}%`, `%${q}%`]
  );
}

// ======================== TIPO DE CIRCUITO DE UNA GARANTÍA ========================
// Pedido por Julio (17/11/2026). Las garantías cargadas desde el Excel
// anterior (hasta el 06/08/2026) traían el tipo de circuito; las creadas en
// la app desde el 11/08 quedaban vacías y el Tablero de Garantías mostraba
// la referencia completa en su lugar. Regla, en este orden:
//   1. El tipo que ya tienen otras garantías con la misma referencia (así se
//      respeta lo que se usaba en el Excel: 1075C/... -> "1075").
//   2. El tipo de circuito de la tabla única de referencias (maestro_items;
//      antes referencias_pt, MIGRACIÓN #110), sin los "#¡VALOR!" de Excel.
//      Si es un número con letra (1075C, 1059H) y en las garantías nunca se
//      usó así pero sí el número solo (1075, 1059), se usa el número solo.
//      Los que sí se usan con letra (1075B, 1036H) se dejan con letra.
//   3. Si no está en ninguna: el número de 4 dígitos con que empieza la
//      referencia (1053V/AMAM/MULTI -> 1053), o si no empieza por número, el
//      código completo de la primera parte, como en el Excel para accesorios
//      (AP1060, V1055, INT02).
// resolverTipoCircuito trabaja sobre datos ya cargados (lo usan la
// MIGRACIÓN #55 y scripts/importar_garantias_app.js para muchas filas a la
// vez); tipoCircuitoDeReferencia consulta la base para una sola referencia
// (al crear o editar una garantía).
// Las garantías del Excel anterior se cargaron todas el 06/08/2026 a las
// 12:00; las de después se crearon en la app. Para "el tipo que ya usan otras
// garantías" solo se mira ese historial, así un tipo mal puesto en la app no
// se copia a las siguientes.
// 17/12/2026: en SQL Server fecha_creacion quedó en hora de Colombia (la
// copia la convierte de UTC), así que ahí el mismo instante es 5 horas antes.
const FIN_HISTORIAL_EXCEL = String(process.env.MOTOR_BD || '').trim().toLowerCase() === 'sqlserver'
  ? '2026-08-06 07:00:03'
  : '2026-08-06 12:00:03';

const tipoValido = (t) => { const s = String(t || '').trim(); return s && !s.startsWith('#') ? s : ''; };

function resolverTipoCircuito(referencia, { tipoEnGarantias, tipoEnTablaUnica, tipoUsado }) {
  const ref = String(referencia || '').trim().toUpperCase();
  if (!ref) return '';
  const deGarantias = tipoValido(tipoEnGarantias(ref));
  if (deGarantias) return deGarantias;
  const dePt = tipoValido(tipoEnTablaUnica(ref));
  if (dePt) {
    const m = dePt.toUpperCase().match(/^(\d{4})[A-Z]+$/);
    if (m && !tipoUsado(dePt) && tipoUsado(m[1])) return m[1];
    return dePt;
  }
  // Primera parte que tenga un número (REP/4003S/CR -> 4003S -> 4003).
  const partes = ref.split('/');
  const parte = partes.find(p => /\d/.test(p)) || partes[0];
  const num = parte.match(/^\d{4}/);
  return num ? num[0] : parte;
}

// Carga en memoria lo necesario para resolver muchas referencias de una vez.
async function cargarDatosTipoCircuito(db) {
  const enGarantias = new Map();
  for (const r of await db.all(`SELECT UPPER(TRIM(referencia)) AS ref, tipo_circuito AS tipo, COUNT(*) AS n
       FROM garantias WHERE tipo_circuito IS NOT NULL AND tipo_circuito <> '' AND tipo_circuito NOT LIKE '#%'
         AND fecha_creacion <= ?
       GROUP BY UPPER(TRIM(referencia)), tipo_circuito`, [FIN_HISTORIAL_EXCEL])) {
    const previo = enGarantias.get(r.ref);
    if (!previo || r.n > previo.n) enGarantias.set(r.ref, { tipo: r.tipo, n: r.n });
  }
  const usados = new Set((await db.all("SELECT DISTINCT UPPER(tipo_circuito) AS t FROM garantias WHERE tipo_circuito IS NOT NULL AND tipo_circuito <> '' AND fecha_creacion <= ?", [FIN_HISTORIAL_EXCEL])).map(r => r.t));
  const enPt = new Map();
  for (const r of await db.all("SELECT clave, tipo_circuito FROM maestro_items WHERE tipo_circuito IS NOT NULL AND tipo_circuito <> '' AND tipo_circuito NOT LIKE '#%'")) {
    const k = String(r.clave || '').trim().toUpperCase();
    if (k && !enPt.has(k)) enPt.set(k, String(r.tipo_circuito).trim());
  }
  return {
    tipoEnGarantias: (ref) => (enGarantias.get(ref) || {}).tipo,
    tipoEnTablaUnica: (ref) => enPt.get(ref),
    tipoUsado: (t) => usados.has(String(t).toUpperCase()),
  };
}

async function tipoCircuitoDeReferencia(referencia) {
  const ref = String(referencia || '').trim().toUpperCase();
  if (!ref) return '';
  const db = getDb();
  const hist = await db.get(`SELECT tipo_circuito AS tipo, COUNT(*) AS n FROM garantias
       WHERE UPPER(TRIM(referencia)) = ? AND tipo_circuito IS NOT NULL AND tipo_circuito <> '' AND tipo_circuito NOT LIKE '#%'
         AND fecha_creacion <= ?
       GROUP BY tipo_circuito ORDER BY n DESC LIMIT 1`, [ref, FIN_HISTORIAL_EXCEL]);
  const pt = hist ? null : await db.get("SELECT tipo_circuito FROM maestro_items WHERE clave = ? AND tipo_circuito IS NOT NULL AND tipo_circuito <> '' AND tipo_circuito NOT LIKE '#%'", [ref]);
  const usados = new Map();
  const tipoUsadoAsync = async (t) => {
    if (!usados.has(t)) usados.set(t, !!(await db.get('SELECT 1 AS si FROM garantias WHERE UPPER(tipo_circuito) = UPPER(?) AND fecha_creacion <= ? LIMIT 1', [t, FIN_HISTORIAL_EXCEL])));
    return usados.get(t);
  };
  // Se precalcula lo que la regla 2 pueda preguntar (tipo con letra y sin letra).
  if (pt && pt.tipo_circuito) {
    const t = String(pt.tipo_circuito).trim();
    await tipoUsadoAsync(t.toUpperCase());
    const m = t.toUpperCase().match(/^(\d{4})[A-Z]+$/);
    if (m) await tipoUsadoAsync(m[1]);
  }
  return resolverTipoCircuito(ref, {
    tipoEnGarantias: () => (hist ? hist.tipo : ''),
    tipoEnTablaUnica: () => (pt ? pt.tipo_circuito : ''),
    tipoUsado: (t) => !!usados.get(String(t).toUpperCase()),
  });
}

// ======================== TABLA ÚNICA DE REFERENCIAS (30/11/2026) ========================
// Paso 3 de la tabla única (pedido por Julio): cada garantía queda enlazada a
// maestro_items (columna maestro_id, MIGRACIÓN #66) y su referencia se guarda
// como está en el ERP. En garantías la referencia va sin el "LAM/" del
// comienzo, y las que empiezan por número usan /MULTI en el ERP (la app de
// Garantías y la gente escriben /Mul). Se prueba en este orden:
//   1. sin "LAM/";  2. sin "LAM/" y /MUL -> /MULTI;  3. tal cual se escribió.
// Si no está en la tabla única, se guarda como se escribió, sin enlazar.
function claveRefGarantia(texto) {
  return String(texto == null ? '' : texto).trim().replace(/\s+/g, ' ').toUpperCase();
}
function candidatosReferencia(referencia) {
  const k = claveRefGarantia(referencia);
  if (!k) return [];
  const base = k.replace(/^LAM\//, '');
  const lista = [base];
  if (/^\d/.test(base) && /\/MUL$/.test(base)) lista.push(base + 'TI');
  lista.push(k);
  return [...new Set(lista)];
}
// Con un mapa clave -> fila ya cargado (para el importador).
function resolverReferenciaMaestro(referencia, porClave) {
  for (const c of candidatosReferencia(referencia)) {
    const m = porClave.get(c);
    if (m) return m;
  }
  return null;
}
async function cargarMaestroGarantias(db) {
  const filas = await db.all("SELECT id, clave FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP')");
  return new Map(filas.map(f => [f.clave, f]));
}
// Devuelve { referencia, maestroId }: la referencia del ERP si se encontró.
async function referenciaDelMaestro(referencia) {
  const texto = String(referencia == null ? '' : referencia).trim();
  const cands = candidatosReferencia(texto);
  if (!cands.length) return { referencia: texto, maestroId: null };
  const filas = await getDb().all(
    `SELECT id, clave FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP') AND clave IN (${cands.map(() => '?').join(',')})`, cands);
  const m = resolverReferenciaMaestro(texto, new Map(filas.map(f => [f.clave, f])));
  return m ? { referencia: m.clave, maestroId: m.id } : { referencia: texto, maestroId: null };
}

// Sugerencias del formulario: ahora salen de la tabla única (las del ERP y
// las pendientes).
function buscarReferenciasPtSql(q) {
  const texto = claveRefGarantia(q);
  return getDb().all(
    `SELECT clave AS referencia, descripcion, origen FROM maestro_items
     WHERE origen IN ('ERP', 'PENDIENTE_ERP') AND activa = 1 AND (clave LIKE ? OR descripcion LIKE ?)
     ORDER BY CASE WHEN clave LIKE ? THEN 0 ELSE 1 END, clave LIMIT 15`,
    [`%${texto}%`, `%${String(q).trim()}%`, `${texto}%`]
  );
}

// Rendimiento (02/12/2026, pedido por Julio): la consulta de arriba busca el
// texto en cualquier parte de la referencia y de la descripción, así que en
// cada letra recorría las ~21.500 referencias activas de la tabla única (y
// con la base en la NAS eso se nota). Ahora la lista (referencia,
// descripción, origen) se guarda en memoria y se filtra aquí, con las mismas
// reglas de SQLite (LIKE sin distinguir mayúsculas solo en A-Z, mismo orden
// y máximo 15). Se recarga sola cada 60 s: una referencia nueva aparece en
// máximo un minuto. Mientras se recarga se sigue usando la lista anterior.
const SUGERENCIAS_TTL_MS = 60 * 1000;
let sugerenciasCache = null;      // [{ referencia, descripcion, origen, refMin, descMin }]
let sugerenciasCargadoEn = 0;
let sugerenciasCargando = null;

const minusculasAscii = (s) => s.replace(/[A-Z]/g, c => c.toLowerCase());

function recargarSugerencias() {
  if (!sugerenciasCargando) {
    sugerenciasCargando = getDb().all(
      "SELECT clave AS referencia, descripcion, origen FROM maestro_items WHERE origen IN ('ERP', 'PENDIENTE_ERP') AND activa = 1"
    ).then(filas => {
      sugerenciasCache = filas.map(f => ({
        referencia: f.referencia, descripcion: f.descripcion, origen: f.origen,
        refMin: minusculasAscii(String(f.referencia)),
        descMin: f.descripcion == null ? null : minusculasAscii(String(f.descripcion)),
      }));
      sugerenciasCargadoEn = Date.now();
      return sugerenciasCache;
    }).finally(() => { sugerenciasCargando = null; });
  }
  return sugerenciasCargando;
}

async function listaSugerencias() {
  if (!sugerenciasCache) return recargarSugerencias();
  if (Date.now() - sugerenciasCargadoEn > SUGERENCIAS_TTL_MS) {
    recargarSugerencias().catch(e => console.error('⚠️ No se pudo recargar la lista de referencias para Garantías:', e.message));
  }
  return sugerenciasCache;
}

async function buscarReferenciasPt(q) {
  // % y _ son comodines en LIKE: para esos casos raros se usa la consulta.
  if (/[%_]/.test(String(q))) return buscarReferenciasPtSql(q);
  const texto = minusculasAscii(claveRefGarantia(q));
  const enDesc = minusculasAscii(String(q).trim());
  const lista = await listaSugerencias();
  const empiezan = [], contienen = [];
  for (const f of lista) {
    if (f.refMin.startsWith(texto)) empiezan.push(f);
    else if (f.refMin.includes(texto) || (f.descMin !== null && f.descMin.includes(enDesc))) contienen.push(f);
  }
  const porClave = (a, b) => (a.referencia < b.referencia ? -1 : a.referencia > b.referencia ? 1 : 0);
  empiezan.sort(porClave);
  const res = empiezan.slice(0, 15);
  if (res.length < 15) res.push(...contienen.sort(porClave).slice(0, 15 - res.length));
  return res.map(f => ({ referencia: f.referencia, descripcion: f.descripcion, origen: f.origen }));
}

async function obtenerSiguienteNumeroGarantia() {
  // B-2 (auditoría 18/12/2026): antes se calculaba desde la última fila por
  // id; si esa fila no traía número (hay miles de garantías viejas sin
  // no_garantia) o traía uno menor ya usado por otra remisión importada,
  // el siguiente número podía repetirse o ir hacia atrás. Ahora es el
  // máximo número G realmente usado en toda la tabla, más uno. Las filas
  // de una misma remisión comparten número a propósito (varios ítems con
  // el mismo G), por eso se toma el máximo y no se busca unicidad por fila.
  // Quien llama (POST /garantias) ya envuelve esto en transacción.
  const db = getDb();
  const filas = await db.all(
    "SELECT no_garantia FROM garantias WHERE no_garantia IS NOT NULL AND TRIM(no_garantia) <> ''");
  let maximo = 1249;
  for (const f of filas) {
    const m = String(f.no_garantia || '').trim().match(/^G?(\d+)$/i);
    if (m) maximo = Math.max(maximo, parseInt(m[1], 10));
  }
  return `G${Math.max(1250, maximo + 1)}`;
}

function listarGarantias() {
  return getDb().all('SELECT * FROM garantias ORDER BY id DESC');
}

async function crearGarantia(numGarantia, fechaRep, responsable, vendedorDistribuidor, cliente, nitCliente, ciudad, remision, item, tipoSolicitud, observacionesGeneral, fechaRev, estado, quienApruebaRechazo) {
  const { referencia, maestroId } = await referenciaDelMaestro(item.referencia);
  const tipoCircuito = await tipoCircuitoDeReferencia(referencia);
  const problemaId = await problemaIdDeTexto(item.problema);
  // FASE 2 (auditoria 17/12/2026): fecha de reporte normalizada AAAA-MM-DD
  // (NULL si el texto no es una fecha valida; el original sigue en fecha_reporte).
  const fechaReporteIso = normalizarFechaReporte(fechaRep) || null;
  const resultado = await getDb().run(`
    INSERT INTO garantias (
      no_garantia, fecha_reporte, fecha_reporte_iso, responsable, vendedor_distribuidor, memorando,
      op_pedido, cliente, nit_cliente, ciudad, remision, referencia, cantidad,
      tipo_solicitud, observaciones, fecha_revision, estado, lote_fecha,
      problema, problema_id, quien_aprobo_rechazo, observacion_calidad, tipo_circuito, maestro_id, fecha_creacion
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `, [
    numGarantia, fechaRep, fechaReporteIso,
    responsable || '', vendedorDistribuidor || '', '', '',
    cliente || '', nitCliente, ciudad || '', remision || '',
    referencia, item.cantidad || 1,
    item.tipo_solicitud || tipoSolicitud || 'GARANTIA', item.observaciones || observacionesGeneral || '',
    fechaRev, estado || 'Pendiente', item.lote_fecha || '',
    item.problema || '', problemaId, quienApruebaRechazo, '', tipoCircuito, maestroId
  ]);
  await completarIds('garantias', resultado.lastID); // MIGRACIÓN #111: aprobado_por_id
  return resultado;
}

async function actualizarGarantia(id, estado, tipoSolicitud, cantidad, referenciaEscrita, loteFecha, problema, observaciones, remision, quienApruebaRechazo) {
  const { referencia, maestroId } = await referenciaDelMaestro(referenciaEscrita);
  // El tipo de circuito se vuelve a buscar solo si cambió la referencia o si
  // estaba vacío; así no se borra el tipo de las garantías viejas cuya
  // referencia no está en la tabla de referencias.
  const tipoCircuito = await tipoCircuitoDeReferencia(referencia);
  const problemaId = await problemaIdDeTexto(problema);
  const resultado = await getDb().run(`
    UPDATE garantias SET
      tipo_circuito = CASE WHEN COALESCE(referencia, '') <> ? OR COALESCE(tipo_circuito, '') = '' THEN ? ELSE tipo_circuito END,
      estado = ?, tipo_solicitud = ?, cantidad = ?, referencia = ?,
      lote_fecha = ?, problema = ?, problema_id = ?, observaciones = ?, remision = ?,
      quien_aprobo_rechazo = ?, maestro_id = ?
    WHERE id = ?
  `, [
    referencia || '', tipoCircuito,
    estado || 'Pendiente', tipoSolicitud || 'GARANTIA', cantidad || 1, referencia || '',
    loteFecha || '', problema || '', problemaId, observaciones || '', remision || '',
    quienApruebaRechazo || '', maestroId, id
  ]);
  await completarIds('garantias', id); // MIGRACIÓN #111: aprobado_por_id
  return resultado;
}

function eliminarGarantia(id) {
  return getDb().run('DELETE FROM garantias WHERE id = ?', [id]);
}

// Para el registro de cambios: describir "se editó/eliminó la garantía
// G1300 de Fulano" en vez de solo un ID interno.
function buscarGarantiaPorId(id) {
  return getDb().get('SELECT id, no_garantia, cliente, referencia FROM garantias WHERE id = ?', [id]);
}

// ======================== CAUSALES DE GARANTÍA ========================
// MIGRACIÓN #110 (18/12/2026, pedido por Julio): un solo catálogo de
// defectos. Las causales de garantía son los defectos del área GARANTIA de
// iso_tipificacion_defectos (se editan en Gestión -> Catálogos -> Defectos);
// la tabla aparte garantias_tipificacion_problemas se borró. Solo se ofrecen
// los activos. La descripción se devuelve sin el código adelante ("G12 -
// NO PRENDE" -> "NO PRENDE"), porque la pantalla arma "código - descripción".
const AREAS_GARANTIA = ['GARANTIA', 'GARANTIAS', 'GARANTÍA', 'GARANTÍAS'];
const condicionGarantia = `UPPER(TRIM(area)) IN (${AREAS_GARANTIA.map(() => '?').join(', ')})`;
const sinCodigo = (codigo, descripcion) => {
  const d = String(descripcion || '').trim();
  const c = String(codigo || '').trim();
  return c && d.toUpperCase().startsWith(c.toUpperCase()) ? d.slice(c.length).replace(/^\s*-\s*/, '').trim() : d;
};
async function buscarProblemasCatalogo(q) {
  const db = getDb();
  const filtroTexto = q ? ' AND (codigo LIKE ? OR descripcion LIKE ?)' : '';
  const params = q ? [...AREAS_GARANTIA, `%${q}%`, `%${q}%`] : [...AREAS_GARANTIA];
  const filas = await db.all(
    `SELECT id, codigo, descripcion, estado FROM iso_tipificacion_defectos
     WHERE ${condicionGarantia} AND (estado IS NULL OR estado <> 'Inactivo')${filtroTexto}
     ORDER BY LENGTH(codigo), codigo LIMIT ${q ? 20 : 50}`, params);
  return filas.map(f => ({ ...f, descripcion: sinCodigo(f.codigo, f.descripcion) }));
}

// id del defecto a partir del texto de la causal ("G12 - NO PRENDE" -> id
// de G12). Si el texto no empieza por un código del catálogo, null.
async function problemaIdDeTexto(texto, db = getDb()) {
  const m = String(texto || '').trim().match(/^([A-Za-z]+\d+)\b/);
  if (!m) return null;
  const f = await db.get('SELECT id FROM iso_tipificacion_defectos WHERE UPPER(codigo) = ?', [m[1].toUpperCase()]);
  return f ? f.id : null;
}

// ======================== MODO CONSULTA — CONSULTAS DE GARANTÍAS ========================
// Roadmap Bot WhatsApp, puntos 10 y 11. Reciben la referencia (y, en la
// primera, la cantidad N) ya interpretadas de la frase que escribió la
// persona — extraer esos datos de la frase es su propio punto del roadmap
// (9), todavía pendiente. Estas dos funciones son la mitad "consulta a la
// base de datos": dado un input ya limpio, devuelven el resultado listo
// para formatear la respuesta del bot. La comparación de referencia es sin
// distinguir mayúsculas/minúsculas (LOWER en ambos lados) porque quien
// escribe por WhatsApp no necesariamente respeta el formato exacto del
// código (ej. "sup/1077/rs/mul" en vez de "SUP/1077/RS/MUL").

// Punto 10: últimos/top N registros de garantías de una referencia, con las
// columnas por defecto que define el punto 15 (Fecha Reporte, Referencia,
// Cantidad, Causal/Problema, Estado, Aprobó/Rechazó), del más reciente al
// más antiguo. "n" ya viene con el default de 10 aplicado si la persona no
// pidió una cantidad (ver punto 1 de la planeación).
// "orden" (Roadmap Bot WhatsApp, punto 8 — hallazgo real con Julio, 28/08):
// por defecto trae los N registros MÁS RECIENTES (id DESC). orden='antiguo'
// invierte a ASC, para cuando piden "el primero"/"los más antiguos" en vez
// de "los últimos" — antes no existía esa opción y el bot siempre devolvía
// el más reciente aunque preguntaran por el primero.
function consultarUltimosGarantiasPorReferencia(referencia, n, orden) {
  const direccion = orden === 'antiguo' ? 'ASC' : 'DESC';
  return getDb().all(
    `SELECT fecha_reporte, referencia, cantidad, problema, estado, quien_aprobo_rechazo
     FROM garantias WHERE LOWER(referencia) = LOWER(?) ORDER BY id ${direccion} LIMIT ?`,
    [referencia, n]
  );
}

// Punto 11: porcentaje que representa cada causal (columna "problema",
// guardada como "código - descripción" — ver punto 12) sobre el total de
// garantías de esa referencia, de mayor a menor. Los registros sin causal
// registrado ('' o NULL — pasa con garantías que todavía no se han
// revisado) se agrupan aparte como "Sin causal registrado" en vez de
// descartarse del conteo, para que los porcentajes sigan sumando el 100%
// del total real de esa referencia.
async function consultarPorcentajeCausalPorReferencia(referencia) {
  const filas = await getDb().all(
    `SELECT COALESCE(NULLIF(TRIM(problema), ''), 'Sin causal registrado') AS causal, COUNT(*) AS cantidad
     FROM garantias WHERE LOWER(referencia) = LOWER(?) GROUP BY causal ORDER BY cantidad DESC`,
    [referencia]
  );
  const total = filas.reduce((suma, f) => suma + f.cantidad, 0);
  if (total === 0) return [];
  return filas.map(f => ({
    causal: f.causal,
    cantidad: f.cantidad,
    // Un decimal (ej. 33.3), no más — con conteos chicos por referencia,
    // más decimales solo agregan ruido sin aportar precisión real.
    porcentaje: Math.round((f.cantidad / total) * 1000) / 10,
  }));
}

// Julio pidió un comando fijo, sin tener que escribir una referencia:
// "últimas garantías ingresadas" — las N más recientes de TODAS las
// referencias, no de una sola. Como abarca varias referencias a la vez, se
// incluye la columna Referencia (y Cliente, para ubicar de qué caso se
// trata) además de las columnas por defecto del punto 15.
function consultarUltimasGarantiasIngresadas(n, orden) {
  const direccion = orden === 'antiguo' ? 'ASC' : 'DESC';
  return getDb().all(
    `SELECT fecha_reporte, referencia, cliente, cantidad, problema, estado
     FROM garantias ORDER BY id ${direccion} LIMIT ?`,
    [n]
  );
}

// Confirmado con Julio (28/08, tras el hallazgo de "top 5 de garantías con
// más porcentaje" — resultó ser una pregunta que no existía todavía):
// cuenta cuántas garantías tiene cada referencia, agrupando TODAS las
// garantías (sin filtrar a una referencia puntual), y devuelve las N con
// más casos, de mayor a menor. Sirve para ver qué productos concentran más
// reclamos de garantía en total — distinto del punto 11
// (consultarPorcentajeCausalPorReferencia), que es el % de causales DENTRO
// de una sola referencia ya elegida.
function consultarTopReferenciasConMasGarantias(n) {
  return getDb().all(
    `SELECT referencia, COUNT(*) AS cantidad_garantias
     FROM garantias
     WHERE referencia IS NOT NULL AND TRIM(referencia) != ''
     GROUP BY referencia
     ORDER BY cantidad_garantias DESC
     LIMIT ?`,
    [n]
  );
}

module.exports = {
  FIN_HISTORIAL_EXCEL,
  tipoCircuitoDeReferencia,
  resolverTipoCircuito,
  cargarDatosTipoCircuito,
  buscarClientes,
  buscarReferenciasPt,
  buscarReferenciasPtSql,
  candidatosReferencia,
  resolverReferenciaMaestro,
  cargarMaestroGarantias,
  referenciaDelMaestro,
  obtenerSiguienteNumeroGarantia,
  listarGarantias,
  crearGarantia,
  actualizarGarantia,
  eliminarGarantia,
  buscarGarantiaPorId,
  buscarProblemasCatalogo,
  problemaIdDeTexto,
  sinCodigo,
  AREAS_GARANTIA,
  consultarUltimosGarantiasPorReferencia,
  consultarPorcentajeCausalPorReferencia,
  consultarUltimasGarantiasIngresadas,
  consultarTopReferenciasConMasGarantias,
};
