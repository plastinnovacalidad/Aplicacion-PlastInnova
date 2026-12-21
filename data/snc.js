const { getDb, enTransaccion } = require('../db/connection');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111

// ======================== SALIDAS NO CONFORMES (MIGRACIÓN #61) ========================
// 24/11/2026, pedido por Julio. Un registro SNC-AAAA-NNNN con:
//   - registro en planta (área, referencia del maestro de Caja roja, lote,
//     cantidades, defecto, descripción, 4 preguntas y severidad),
//   - un solo tratamiento para todo el documento (Liberar / Reparar /
//     Reprocesar / Reclasificar / Rechazar; MIGRACIÓN #62),
//   - espina de pescado: ideas sin límite en las 6M, cada una marcada como
//     idea, probable, descartada o causa raíz,
//   - posibles soluciones por idea; las elegidas pasan al plan de acción,
//   - plan de acción (tipo, responsable, área, fecha, estado, qué se hizo),
//   - verificación de eficacia y firmas (Calidad e implicados).
// El estado general se calcula (no se guarda) salvo "cerrado".
// Consultas simples para que sirvan igual con SQL Server.

const RAMAS = [
  { codigo: 'mano_obra', nombre: 'Mano de obra' },
  { codigo: 'maquina', nombre: 'Máquina' },
  { codigo: 'metodo', nombre: 'Método' },
  { codigo: 'material', nombre: 'Material' },
  { codigo: 'medicion', nombre: 'Medición' },
  { codigo: 'medio_ambiente', nombre: 'Medio ambiente' },
];
const CODIGOS_RAMA = RAMAS.map(r => r.codigo);
const ESTADOS_IDEA = ['Idea', 'Probable', 'Descartada', 'Raiz'];
const TRATAMIENTOS = ['Liberar', 'Reparar', 'Reprocesar', 'Reclasificar', 'Rechazar'];
const TIPOS_ACCION = ['Contención', 'Correctiva', 'Preventiva'];
const ESTADOS_ACCION = ['Pendiente', 'En_curso', 'Cerrada'];
const ROLES_FIRMA = ['Calidad', 'Implicado'];
// 30/11/2026 (pedido por Julio, MIGRACIÓN #69): la severidad pasa a ser un
// color (antes Crítica / Mayor / Menor). El color cambia el informe PDF.
const SEVERIDADES = ['Rojo', 'Amarillo', 'Verde'];
// Días entre la fecha de compromiso más lejana de las acciones y la
// verificación de eficacia (05/12/2026, MIGRACIÓN #81; antes se contaban
// desde el cierre de la última acción).
const DIAS_VERIFICACION = 30;
// Cerradas hace menos de estos días también cuentan como posibles repetidas.
const DIAS_REPETIDAS_CERRADAS = 90;
// Avisar la verificación cuando falten estos días o menos.
const DIAS_AVISO_VERIFICACION = 7;
const ESTADOS_SNC = ['Abierta', 'Análisis', 'Acciones', 'Verificación', 'Cerrada'];
// 09/12/2026 (pedido por Julio, MIGRACIÓN #91): reclamo a proveedor. Una SNC
// de origen Proveedor no lleva el análisis 6M ni el plan de acción internos:
// se le envía el reclamo al proveedor, Calidad registra su respuesta (causa,
// acción y fecha) y verifica si fue eficaz. Vacío = Interno (las anteriores).
const ORIGENES = ['Interno', 'Proveedor'];
const DIAS_RESPUESTA_PROVEEDOR = 15;
const ESTADOS_RECLAMO = ['Por enviar', 'Esperando respuesta', 'Por verificar', 'Eficaz'];
const esProveedor = (s) => !!s && s.origen === 'Proveedor';

function ahoraISO() {
  return new Date().toISOString();
}

// Color sugerido a partir de las 4 preguntas: falla funcional o fuera de
// tolerancia = Rojo; retraso = Amarillo; si no, Verde.
// 05/12/2026: si falta alguna de las 4 respuestas (registro incompleto) el
// color queda sin definir (null) hasta completarlas.
function severidadSugerida(r) {
  if (!['chk_funcional', 'chk_visual', 'chk_retraso', 'chk_tolerancia'].every(c => r[c] === 'Si' || r[c] === 'No')) return null;
  if (r.chk_funcional === 'Si' || r.chk_tolerancia === 'Si') return 'Rojo';
  if (r.chk_retraso === 'Si') return 'Amarillo';
  return 'Verde';
}

function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function sumarDias(fecha, dias) {
  const [a, m, d] = fecha.split('-').map(Number);
  const f = new Date(a, m - 1, d + dias);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}
function diasEntre(desde, hasta) {
  const [a1, m1, d1] = desde.split('-').map(Number);
  const [a2, m2, d2] = hasta.split('-').map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000);
}

// ---------------------------------------------------------------- verificación por acción
// 07/12/2026 (pedido por Julio, MIGRACIÓN #84): cada acción realizada se
// verifica por separado. Fecha para verificarla: su fecha de compromiso +
// DIAS_VERIFICACION (si no tiene, desde el día en que se marcó realizada);
// se puede poner a mano (snc_acciones.verif_programada_manual).
function fechaLocalDe(valor) {
  const d = new Date(valor);
  if (isNaN(d)) return String(valor || '').slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function verifProgramadaAccion(a) {
  if (a.estado !== 'Cerrada') return null;
  if (a.verif_programada_manual) return String(a.verif_programada_manual).slice(0, 10);
  const base = a.fecha_compromiso ? String(a.fecha_compromiso).slice(0, 10) : (a.cerrada_en ? fechaLocalDe(a.cerrada_en) : hoyLocal());
  return sumarDias(base, DIAS_VERIFICACION);
}
// acciones: filas de snc_acciones de UNA SNC. verificaciones: sus filas de
// snc_verificaciones. raizIds: ids de las acciones que salieron de la causa
// raíz actual. Las verificaciones viejas sin acción ("generales") cubren las
// acciones que ya estaban realizadas cuando se hicieron.
function anotarAcciones(acciones, verificaciones, raizIds, hoy) {
  const desc = (a, b) => String(b.creado_en || '').localeCompare(String(a.creado_en || '')) || (Number(b.id) - Number(a.id));
  const generales = verificaciones.filter(v => !v.accion_id).sort(desc);
  return acciones.map(a => {
    let v = verificaciones.filter(x => Number(x.accion_id) === Number(a.id)).sort(desc)[0] || null;
    let general = false;
    if (!v && a.estado === 'Cerrada' && a.cerrada_en) {
      const g = generales.find(x => String(x.creado_en || '') >= String(a.cerrada_en));
      if (g) { v = g; general = true; }
    }
    const porVerificar = a.estado === 'Cerrada' && !v;
    const programada = porVerificar ? verifProgramadaAccion(a) : null;
    return {
      ...a,
      de_raiz: raizIds.has(Number(a.id)),
      por_verificar: porVerificar,
      verif_programada: programada,
      verif_dias: programada ? diasEntre(hoy, programada) : null,
      verif_resultado: v ? v.eficaz : null,
      verif_fecha: v ? v.fecha : null,
      verif_general: general,
    };
  });
}
function conteosDeAcciones(anotadas) {
  const porVerificar = anotadas.filter(a => a.por_verificar);
  const eficaces = anotadas.filter(a => a.verif_resultado === 'Si');
  const deRaiz = anotadas.filter(a => a.de_raiz);
  return {
    acciones_pendientes: anotadas.filter(a => a.estado !== 'Cerrada').length,
    acciones_por_verificar: porVerificar.length,
    acciones_eficaces: eficaces.length,
    // Para cerrar: al menos una acción de la causa raíz eficaz. Las SNC
    // viejas cuyas acciones no salieron de una solución (antes del
    // 30/11/2026) cuentan con cualquier acción eficaz.
    hay_eficaz_para_cerrar: deRaiz.length ? eficaces.some(a => a.de_raiz) : eficaces.length > 0,
    proxima_verificacion: porVerificar.map(a => a.verif_programada).filter(Boolean).sort()[0] || null,
  };
}

// Estado calculado. 30/11/2026 (MIGRACIÓN #69): si la última verificación
// salió "No eficaz" después de cerrar las acciones, la SNC vuelve a
// "Acciones" hasta que se cierre una acción nueva.
//
// 07/12/2026 (pedido por Julio, MIGRACIÓN #83): cuando la verificación sale
// "No eficaz", la causa raíz verificada pasa a Descartada. Mientras no se
// marque otra causa raíz la SNC queda en "Análisis"; con la nueva causa raíz
// queda en "Acciones" hasta que tenga al menos una acción propia y todas las
// acciones estén realizadas. (El valor guardado de una acción realizada
// sigue siendo 'Cerrada'; en pantalla dice "Realizada".)
//
// 07/12/2026 (pedido por Julio, MIGRACIÓN #84): la eficacia se verifica POR
// ACCIÓN. "Acciones" mientras haya acciones pendientes o en curso, o si todas
// las realizadas salieron "No eficaz" (hay que agregar otra a la causa raíz);
// "Verificación" cuando hay acciones realizadas por verificar o alguna eficaz.
// (Lo de la MIGRACIÓN #83 —causa raíz descartada— solo queda para las SNC
// que alcanzaron a usarlo: sin causa raíz nueva siguen en "Análisis".)
// Estado del reclamo a proveedor (MIGRACIÓN #91). respuestas: filas de
// snc_reclamo_respuestas de UNA SNC (cualquier orden).
//   Por enviar          - aún no se marcó como enviado al proveedor
//   Esperando respuesta - enviado; sin respuesta, o la última no fue eficaz
//                         (el proveedor debe responder otra vez)
//   Por verificar       - llegó la respuesta y falta verificar su eficacia
//   Eficaz              - la última respuesta se verificó como eficaz
function reclamoDe(s, respuestas, hoy) {
  if (!esProveedor(s)) return null;
  const orden = [...(respuestas || [])].sort((a, b) => Number(a.id) - Number(b.id));
  const ultima = orden[orden.length - 1] || null;
  let estado;
  if (!s.reclamo_enviado) estado = 'Por enviar';
  else if (!ultima || ultima.verif_eficaz === 'No') estado = 'Esperando respuesta';
  else if (!ultima.verif_eficaz) estado = 'Por verificar';
  else estado = 'Eficaz';
  const limite = s.reclamo_limite ? String(s.reclamo_limite).slice(0, 10) : null;
  const dias = estado === 'Esperando respuesta' && limite ? diasEntre(hoy, limite) : null;
  return {
    estado, limite, dias,
    vencido: Number(s.cerrado) !== 1 && dias != null && dias < 0,
    respuestas: orden.length,
    no_eficaces: orden.filter(r => r.verif_eficaz === 'No').length,
    ultima_id: ultima ? ultima.id : null,
  };
}

function estadoDe(s, conteos) {
  if (Number(s.cerrado) === 1) return 'Cerrada';
  // Reclamo a proveedor (MIGRACIÓN #91): el estado sale del reclamo.
  if (conteos && conteos.reclamo) {
    const e = conteos.reclamo.estado;
    if (e === 'Por enviar') return 'Abierta';
    if (e === 'Esperando respuesta') return 'Análisis';
    return 'Verificación';
  }
  const acc = Number(conteos.acciones) || 0;
  const hayRaiz = (Number(conteos.hay_raiz) || 0) > 0;
  if (!hayRaiz && (Number(conteos.descartadas_verif) || 0) > 0) return 'Análisis';
  if (acc > 0) {
    if ((Number(conteos.acciones_pendientes) || 0) > 0) return 'Acciones';
    if ((Number(conteos.acciones_por_verificar) || 0) > 0 || (Number(conteos.acciones_eficaces) || 0) > 0) return 'Verificación';
    return 'Acciones';
  }
  if (acc > 0) return 'Acciones';
  if ((Number(conteos.ideas) || 0) > 0) return 'Análisis';
  return 'Abierta';
}

// ---------------------------------------------------------------- catálogos
function listarAreasActivas() {
  return getDb().all("SELECT id, nombre FROM iso_areas WHERE estado = 'Activo' ORDER BY nombre");
}

function buscarArea(id) {
  return getDb().get("SELECT id, nombre FROM iso_areas WHERE id = ? AND estado = 'Activo'", [id]);
}

function buscarDefectos(q) {
  const db = getDb();
  if (!q) return db.all("SELECT codigo, descripcion, severidad FROM iso_tipificacion_defectos WHERE (estado IS NULL OR estado <> 'Inactivo') ORDER BY codigo LIMIT 30");
  return db.all(
    `SELECT codigo, descripcion, severidad FROM iso_tipificacion_defectos
     WHERE (estado IS NULL OR estado <> 'Inactivo') AND (codigo LIKE ? OR descripcion LIKE ?)
     ORDER BY codigo LIMIT 30`,
    [`%${q}%`, `%${q}%`]
  );
}

function buscarDefecto(codigo) {
  return getDb().get('SELECT codigo, descripcion, severidad FROM iso_tipificacion_defectos WHERE codigo = ?', [codigo]);
}

// ---------------------------------------------------------------- consecutivo
async function siguienteNumero(db, anio) {
  const fila = await db.get('SELECT MAX(numero) AS maximo FROM snc WHERE anio = ?', [anio]);
  return (Number(fila && fila.maximo) || 0) + 1;
}

function formatoConsecutivo(anio, numero) {
  return `SNC-${anio}-${String(numero).padStart(4, '0')}`;
}

// ---------------------------------------------------------------- registro
// 30/11/2026: maestro_id = enlace a la tabla única de referencias (MIGRACIÓN #66).
const CAMPOS_REGISTRO = ['area_id', 'area_nombre', 'referencia', 'descripcion_referencia', 'maestro_id', 'lote', 'cantidad_producida',
  'cantidad_no_conforme', 'defecto_codigo', 'defecto_descripcion', 'descripcion', 'chk_funcional', 'chk_visual',
  'chk_retraso', 'chk_tolerancia', 'severidad', 'tratamiento',
  // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor. Para Proveedor,
  // cantidad_producida es la cantidad RECIBIDA.
  'origen', 'proveedor', 'oc_factura', 'lote_proveedor', 'fecha_recibo'];
// Solo al crear: lote de Muestreos ISO 2859-1 desde el que se hizo el reclamo.
const CAMPOS_SOLO_CREAR = ['iso_lote_id'];
// 01/12/2026: 'contencion' salió del registro (la columna se conserva).
// 30/11/2026 (MIGRACIÓN #69): "Descripción de la SNC" se quitó del registro.
// 11/12/2026 (pedido por Julio): la columna descripcion se vuelve a usar como
// "Descripción del problema u observación" (opcional), sobre todo para los
// reclamos a proveedor. Así también se conservan las que ya la tenían.
// "contencion" = contención inmediata (qué se hizo con el producto), que
// antes se anotaba como acción directa.

// fecha y hora: las del momento del registro (hora local del servidor).
async function crearSnc({ registro, usuario, fecha, hora }) {
  return enTransaccion(async (db) => {
    const anio = Number(fecha.slice(0, 4));
    const numero = await siguienteNumero(db, anio);
    const consecutivo = formatoConsecutivo(anio, numero);
    const ahora = ahoraISO();
    const campos = [...CAMPOS_REGISTRO, ...CAMPOS_SOLO_CREAR];
    const valores = campos.map(c => registro[c] == null ? null : registro[c]);
    const res = await db.run(
      `INSERT INTO snc (consecutivo, anio, numero, fecha, hora, reporta_id, reporta_nombre, ${campos.join(', ')},
         problema, cerrado, creado_en, actualizado_en, actualizado_por_nombre, eliminado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${campos.map(() => '?').join(', ')}, ?, 0, ?, ?, ?, 0)`,
      [consecutivo, anio, numero, fecha, hora, usuario.id, usuario.nombre, ...valores,
       registro.defecto_descripcion || null, ahora, ahora, usuario.nombre]
    );
    await completarIds('snc', res.lastID, db); // MIGRACIÓN #114: lote_id
    return { id: res.lastID, consecutivo };
  });
}

async function actualizarRegistro(id, { registro, usuario }) {
  const sets = CAMPOS_REGISTRO.map(c => `${c} = ?`).join(', ');
  await getDb().run(`UPDATE snc SET ${sets}, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ? AND eliminado = 0`,
    [...CAMPOS_REGISTRO.map(c => registro[c] == null ? null : registro[c]), ahoraISO(), usuario.nombre, id]);
  await completarIds('snc', id); // MIGRACIÓN #114: lote_id
}

function tocar(id, usuario) {
  return getDb().run('UPDATE snc SET actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?', [ahoraISO(), usuario.nombre, id]);
}

function buscarSnc(id) {
  return getDb().get('SELECT * FROM snc WHERE id = ? AND eliminado = 0', [id]);
}

async function obtenerSncCompleta(id) {
  const db = getDb();
  const s = await buscarSnc(id);
  if (!s) return null;
  const [fotos, ideas, soluciones, acciones, firmas, verificaciones, respuestas] = await Promise.all([
    db.all('SELECT id, archivo, nombre_original, creado_en FROM snc_fotos WHERE snc_id = ? ORDER BY id', [id]),
    db.all('SELECT id, rama, texto, estado, autor_nombre, creado_en, descartada_verif_en FROM snc_ideas WHERE snc_id = ? ORDER BY id', [id]),
    db.all('SELECT id, idea_id, texto, accion_id, autor_nombre, creado_en FROM snc_soluciones WHERE snc_id = ? ORDER BY id', [id]),
    db.all('SELECT * FROM snc_acciones WHERE snc_id = ? ORDER BY id', [id]),
    db.all('SELECT id, rol, nombre, cargo, archivo, firmado_en, registrado_por_nombre FROM snc_firmas WHERE snc_id = ? ORDER BY id', [id]),
    db.all('SELECT id, fecha, resultado, eficaz, usuario_nombre, creado_en, causa_id, causa_texto, accion_id FROM snc_verificaciones WHERE snc_id = ? ORDER BY id DESC', [id]),
    esProveedor(s) ? db.all('SELECT * FROM snc_reclamo_respuestas WHERE snc_id = ? ORDER BY id', [id]) : Promise.resolve([]),
  ]);
  const hoy = hoyLocal();
  const reclamo = reclamoDe(s, respuestas, hoy);
  const raizIds = new Set(soluciones.filter(x => x.accion_id && ideas.some(i => i.estado === 'Raiz' && Number(i.id) === Number(x.idea_id))).map(x => Number(x.accion_id)));
  const anotadas = anotarAcciones(acciones, verificaciones, raizIds, hoy);
  const cv = conteosDeAcciones(anotadas);
  const conteos = {
    ideas: ideas.length, acciones: acciones.length, acciones_cerradas: acciones.filter(a => a.estado === 'Cerrada').length,
    hay_raiz: ideas.filter(i => i.estado === 'Raiz').length,
    descartadas_verif: ideas.filter(i => i.descartada_verif_en).length,
    ...cv,
    reclamo,
  };
  const estado = estadoDe(s, conteos);
  const textoAccion = new Map(acciones.map(a => [Number(a.id), a.texto]));
  return {
    ...s,
    estado,
    // 07/12/2026: la fecha que se muestra/avisa es la de la próxima acción por verificar.
    verificacion_programada: cv.proxima_verificacion,
    hay_eficaz_para_cerrar: cv.hay_eficaz_para_cerrar,
    faltantes_registro: faltantesRegistro(s),
    verificaciones: verificaciones.map(v => ({ ...v, accion_texto: v.accion_id ? (textoAccion.get(Number(v.accion_id)) || '(acción borrada)') : null })),
    seguimiento: seguimientoDe({ ...s, estado, reclamo, verificacion_programada: cv.proxima_verificacion, acciones_vencidas: acciones.filter(a => a.estado !== 'Cerrada' && a.fecha_compromiso && a.fecha_compromiso < hoy).length }, hoy),
    origen: s.origen || 'Interno',
    reclamo,
    // La más reciente primero (como el historial de verificaciones).
    respuestas: [...respuestas].sort((a, b) => Number(b.id) - Number(a.id)).map(({ archivo, ...r }) => ({ ...r, tiene_archivo: !!archivo })),
    fotos,
    ideas: ideas.map(i => ({ ...i, soluciones: soluciones.filter(x => Number(x.idea_id) === Number(i.id)) })),
    acciones: anotadas, firmas,
  };
}

// 05/12/2026 (pedido por Julio): se puede registrar con solo área y
// referencia; esto dice qué falta para que el registro esté completo.
function faltantesRegistro(s) {
  const faltan = [];
  if (esProveedor(s) && !String(s.proveedor || '').trim()) faltan.push('proveedor');
  if (!(Number(s.cantidad_producida) > 0) || !(Number(s.cantidad_no_conforme) > 0)) faltan.push('cantidades');
  if (!['chk_funcional', 'chk_visual', 'chk_retraso', 'chk_tolerancia'].every(c => s[c] === 'Si' || s[c] === 'No')) faltan.push('las 4 preguntas');
  if (!s.defecto_descripcion && !s.defecto_codigo) faltan.push('defecto');
  if (!s.tratamiento) faltan.push('tratamiento');
  return faltan;
}

async function listarSnc(f = {}) {
  const cond = ['s.eliminado = 0'];
  const params = [];
  if (f.desde) { cond.push('s.fecha >= ?'); params.push(f.desde); }
  if (f.hasta) { cond.push('s.fecha <= ?'); params.push(f.hasta); }
  if (f.areaId) { cond.push('s.area_id = ?'); params.push(f.areaId); }
  // 02/12/2026 (Julio): sin snc.gestion cada persona ve solo las que registró
  // y (05/12/2026, MIGRACIÓN #81) las que le compartieron al elegir "Es la misma".
  if (f.reportaId) {
    cond.push('(s.reporta_id = ? OR s.id IN (SELECT c.snc_id FROM snc_compartidas c WHERE c.usuario_id = ?))');
    params.push(f.reportaId, f.reportaId);
  }
  if (f.ids) {
    if (!f.ids.length) return [];
    cond.push(`s.id IN (${f.ids.map(() => '?').join(',')})`);
    params.push(...f.ids);
  }
  if (f.q) {
    cond.push('(s.consecutivo LIKE ? OR s.referencia LIKE ? OR s.lote LIKE ? OR s.descripcion LIKE ? OR s.defecto_descripcion LIKE ? OR s.proveedor LIKE ? OR s.oc_factura LIKE ? OR s.lote_proveedor LIKE ?)');
    for (let i = 0; i < 8; i++) params.push(`%${f.q}%`);
  }
  // 09/12/2026 (MIGRACIÓN #91): reclamos a proveedor.
  if (f.origen === 'Proveedor') cond.push("s.origen = 'Proveedor'");
  else if (f.origen === 'Interno') cond.push("(s.origen IS NULL OR s.origen <> 'Proveedor')");
  if (f.proveedor) { cond.push('s.proveedor LIKE ?'); params.push(`%${f.proveedor}%`); }
  const hoy = hoyLocal();
  const filas = await getDb().all(
    `SELECT s.id, s.consecutivo, s.fecha, s.hora, s.reporta_nombre, s.area_nombre, s.referencia, s.descripcion_referencia, s.maestro_id, s.lote,
            s.cantidad_producida, s.cantidad_no_conforme, s.defecto_codigo, s.defecto_descripcion, s.descripcion, s.severidad, s.tratamiento,
            s.cerrado, s.cerrado_en, s.reporta_id, s.verificacion_eficaz, s.verificacion_programada,
            s.chk_funcional, s.chk_visual, s.chk_retraso, s.chk_tolerancia,
            s.origen, s.proveedor, s.oc_factura, s.lote_proveedor, s.reclamo_enviado, s.reclamo_limite,
            (SELECT MAX(a.cerrada_en) FROM snc_acciones a WHERE a.snc_id = s.id AND a.estado = 'Cerrada') AS ultima_accion_cerrada_en,
            (SELECT MAX(v.creado_en) FROM snc_verificaciones v WHERE v.snc_id = s.id) AS ultima_verificacion_en,
            (SELECT COUNT(*) FROM snc_acciones a WHERE a.snc_id = s.id AND a.estado <> 'Cerrada' AND a.fecha_compromiso IS NOT NULL AND a.fecha_compromiso < ?) AS acciones_vencidas,
            (SELECT COUNT(*) FROM snc_ideas i WHERE i.snc_id = s.id) AS ideas,
            (SELECT COUNT(*) FROM snc_acciones a WHERE a.snc_id = s.id) AS acciones,
            (SELECT COUNT(*) FROM snc_acciones a WHERE a.snc_id = s.id AND a.estado = 'Cerrada') AS acciones_cerradas,
            (SELECT COUNT(*) FROM snc_fotos ft WHERE ft.snc_id = s.id) AS fotos,
            (SELECT COUNT(*) FROM snc_firmas fr WHERE fr.snc_id = s.id) AS firmas,
            (SELECT MIN(i.texto) FROM snc_ideas i WHERE i.snc_id = s.id AND i.estado = 'Raiz') AS causa_raiz,
            (SELECT COUNT(*) FROM snc_ideas i WHERE i.snc_id = s.id AND i.estado = 'Raiz') AS hay_raiz,
            (SELECT COUNT(*) FROM snc_soluciones so JOIN snc_ideas i ON i.id = so.idea_id WHERE so.snc_id = s.id AND i.estado = 'Raiz' AND so.accion_id IS NOT NULL) AS acciones_raiz,
            (SELECT COUNT(*) FROM snc_ideas i WHERE i.snc_id = s.id AND i.descartada_verif_en IS NOT NULL) AS descartadas_verif
     FROM snc s WHERE ${cond.join(' AND ')}
     ORDER BY s.fecha DESC, s.id DESC
     LIMIT 500`,
    [hoy, ...params]
  );
  // 07/12/2026 (MIGRACIÓN #84): el estado y los avisos dependen de la
  // verificación de cada acción; se traen las acciones y verificaciones de
  // las SNC listadas y se calculan aquí.
  const porSnc = await accionesAnotadasDe(filas.map(s => Number(s.id)), hoy);
  const respuestasPor = await respuestasDe(filas.filter(esProveedor).map(s => Number(s.id)));
  let lista = filas.map(s => {
    const anotadas = porSnc.get(Number(s.id)) || [];
    const cv = conteosDeAcciones(anotadas);
    const reclamo = reclamoDe(s, respuestasPor.get(Number(s.id)) || [], hoy);
    const conteos = { ...s, ...cv, reclamo };
    const estado = estadoDe(s, conteos);
    const base = { ...s, ...cv, origen: s.origen || 'Interno', reclamo, verificacion_programada: cv.proxima_verificacion, estado };
    return {
      ...base,
      acciones_por_verificar_lista: anotadas.filter(a => a.por_verificar).map(a => ({ id: a.id, texto: a.texto, fecha: a.verif_programada, dias: a.verif_dias })),
      seguimiento: seguimientoDe(base, hoy),
      faltantes_registro: faltantesRegistro(s),
    };
  });
  if (f.estado) lista = lista.filter(s => s.estado === f.estado);
  if (f.seguimiento) lista = lista.filter(s => s.seguimiento.alerta);
  return lista;
}

// Seguimiento sin entrar a la SNC (30/11/2026, MIGRACIÓN #69):
//   verificacion: 'vencida' (ya pasó la fecha programada), 'proxima' (faltan
//   DIAS_AVISO_VERIFICACION o menos) o null.
//   acciones_vencidas: acciones sin cerrar con la fecha compromiso pasada.
function seguimientoDe(s, hoy) {
  let verificacion = null;
  let dias = null;
  if (s.estado === 'Verificación' && s.verificacion_programada) {
    dias = diasEntre(hoy, s.verificacion_programada);
    if (dias < 0) verificacion = 'vencida';
    else if (dias <= DIAS_AVISO_VERIFICACION) verificacion = 'proxima';
  }
  const accionesVencidas = s.estado === 'Cerrada' ? 0 : Number(s.acciones_vencidas) || 0;
  // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor sin respuesta y con la
  // fecha límite pasada.
  const reclamoVencido = !!(s.reclamo && s.reclamo.vencido);
  return {
    verificacion, dias, acciones_vencidas: accionesVencidas,
    reclamo_vencido: reclamoVencido, reclamo_dias: s.reclamo ? s.reclamo.dias : null,
    alerta: !!verificacion || accionesVencidas > 0 || reclamoVencido,
  };
}

// Respuestas de proveedor de varias SNC: Map snc_id -> lista (MIGRACIÓN #91).
async function respuestasDe(ids) {
  const mapa = new Map();
  if (!ids.length) return mapa;
  for (let i = 0; i < ids.length; i += 400) {
    const parte = ids.slice(i, i + 400);
    const filas = await getDb().all(`SELECT id, snc_id, verif_eficaz FROM snc_reclamo_respuestas WHERE snc_id IN (${parte.map(() => '?').join(',')})`, parte);
    for (const f of filas) { const k = Number(f.snc_id); if (!mapa.has(k)) mapa.set(k, []); mapa.get(k).push(f); }
  }
  return mapa;
}

// Acciones anotadas (verificación por acción) de varias SNC: Map snc_id -> lista.
async function accionesAnotadasDe(ids, hoy) {
  const db = getDb();
  const mapa = new Map();
  if (!ids.length) return mapa;
  const traer = async (sql) => {
    const filas = [];
    for (let i = 0; i < ids.length; i += 400) {
      const parte = ids.slice(i, i + 400);
      filas.push(...await db.all(sql.replace('(?)', `(${parte.map(() => '?').join(',')})`), parte));
    }
    return filas;
  };
  const [acciones, verifs, deRaiz] = await Promise.all([
    traer('SELECT id, snc_id, texto, estado, fecha_compromiso, cerrada_en, verif_programada_manual FROM snc_acciones WHERE snc_id IN (?) ORDER BY id'),
    traer('SELECT id, snc_id, accion_id, eficaz, fecha, creado_en FROM snc_verificaciones WHERE snc_id IN (?)'),
    traer("SELECT so.snc_id, so.accion_id FROM snc_soluciones so JOIN snc_ideas i ON i.id = so.idea_id WHERE i.estado = 'Raiz' AND so.accion_id IS NOT NULL AND so.snc_id IN (?)"),
  ]);
  const agrupar = (filas) => { const m = new Map(); for (const f of filas) { const k = Number(f.snc_id); if (!m.has(k)) m.set(k, []); m.get(k).push(f); } return m; };
  const acc = agrupar(acciones), ver = agrupar(verifs), raiz = agrupar(deRaiz);
  for (const id of ids) {
    const raizIds = new Set((raiz.get(id) || []).map(x => Number(x.accion_id)));
    mapa.set(id, anotarAcciones(acc.get(id) || [], ver.get(id) || [], raizIds, hoy));
  }
  return mapa;
}

// Conteo para la tarjeta del portal.
async function resumenSeguimiento(reportaId) {
  const lista = await listarSnc({ seguimiento: true, reportaId: reportaId || null });
  return {
    verificaciones_proximas: lista.filter(s => s.seguimiento.verificacion === 'proxima').length,
    verificaciones_vencidas: lista.filter(s => s.seguimiento.verificacion === 'vencida').length,
    acciones_vencidas: lista.reduce((t, s) => t + s.seguimiento.acciones_vencidas, 0),
    reclamos_vencidos: lista.filter(s => s.seguimiento.reclamo_vencido).length,
    snc: lista.length,
  };
}

// ---------------------------------------------------------------- pestañas de seguimiento
// 02/12/2026 (pedido por Julio): listas de todas las SNC que la persona puede
// ver (las suyas, o todas con snc.gestion): causas raíz, acciones, soluciones
// que aún no pasaron al plan de acción y fechas de verificación de eficacia.
async function panelSeguimiento({ reportaId } = {}) {
  const db = getDb();
  const hoy = hoyLocal();
  const lista = await listarSnc({ reportaId: reportaId || null });
  const porId = new Map(lista.map(x => [Number(x.id), x]));
  const ids = [...porId.keys()];
  const traer = async (sql) => {
    const filas = [];
    for (let i = 0; i < ids.length; i += 400) {
      const parte = ids.slice(i, i + 400);
      filas.push(...await db.all(sql.replace('(?)', `(${parte.map(() => '?').join(',')})`), parte));
    }
    return filas;
  };
  const datosSnc = (id) => {
    const x = porId.get(Number(id));
    return { snc_id: x.id, consecutivo: x.consecutivo, referencia: x.referencia, area_nombre: x.area_nombre, estado_snc: x.estado, cerrado: Number(x.cerrado) === 1 };
  };
  const nombreRama = (c) => (RAMAS.find(r => r.codigo === c) || {}).nombre || c;
  const [causas, acciones, soluciones] = ids.length ? await Promise.all([
    traer("SELECT id, snc_id, rama, texto, autor_nombre, creado_en FROM snc_ideas WHERE estado = 'Raiz' AND snc_id IN (?) ORDER BY snc_id DESC, id"),
    traer('SELECT id, snc_id, texto, tipo, responsable, area_nombre, fecha_compromiso, estado, que_se_hizo, cerrada_en FROM snc_acciones WHERE snc_id IN (?) ORDER BY snc_id DESC, id'),
    traer(`SELECT so.id, so.snc_id, so.texto, so.autor_nombre, so.creado_en, i.texto AS idea_texto, i.rama AS idea_rama, i.estado AS idea_estado
           FROM snc_soluciones so JOIN snc_ideas i ON i.id = so.idea_id
           WHERE so.accion_id IS NULL AND so.snc_id IN (?) ORDER BY so.snc_id DESC, so.id`),
  ]) : [[], [], []];
  // 07/12/2026 (MIGRACIÓN #84): una fila por acción realizada por verificar.
  const verificaciones = lista
    .filter(x => Number(x.cerrado) !== 1)
    .flatMap(x => (x.acciones_por_verificar_lista || []).filter(a => a.fecha).map(a => {
      const verificacion = a.dias < 0 ? 'vencida' : a.dias <= DIAS_AVISO_VERIFICACION ? 'proxima' : null;
      return { ...datosSnc(x.id), accion_id: a.id, accion_texto: a.texto, fecha: a.fecha, dias: a.dias, seguimiento: { verificacion, dias: a.dias } };
    }))
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  return {
    hoy,
    causas: causas.map(c => ({ ...datosSnc(c.snc_id), id: c.id, rama: c.rama, rama_nombre: nombreRama(c.rama), texto: c.texto, autor_nombre: c.autor_nombre })),
    acciones: acciones.map(a => ({ ...datosSnc(a.snc_id), ...a, vencida: a.estado !== 'Cerrada' && !!a.fecha_compromiso && a.fecha_compromiso < hoy })),
    soluciones_sin_accion: soluciones.map(so => ({ ...datosSnc(so.snc_id), ...so, idea_rama_nombre: nombreRama(so.idea_rama) })),
    verificaciones,
  };
}

// Fecha programada de la verificación de eficacia (05/12/2026, pedido por
// Julio, MIGRACIÓN #81): desde que la SNC tiene acciones = fecha de compromiso
// más lejana + DIAS_VERIFICACION, y se recalcula al crear, editar o borrar
// acciones. Si las acciones no tienen fecha de compromiso y ya están todas
// cerradas, hoy + DIAS_VERIFICACION (como antes). No toca una fecha puesta a
// mano ni una SNC cerrada. Sin acciones, queda sin fecha.
//
// 07/12/2026 (MIGRACIÓN #84): ahora cada acción tiene su fecha (ver
// verifProgramadaAccion). En la SNC se guarda la de la próxima acción por
// verificar, solo como resumen (la pantalla y los avisos la calculan igual).
async function programarVerificacion(sncId) {
  const db = getDb();
  const s = await db.get('SELECT id, verificacion_programada, cerrado FROM snc WHERE id = ?', [sncId]);
  if (!s || Number(s.cerrado) === 1) return null;
  const c = await obtenerSncCompleta(sncId);
  const fecha = c ? c.verificacion_programada : null;
  if (fecha !== (s.verificacion_programada || null)) await db.run('UPDATE snc SET verificacion_programada = ?, verificacion_programada_manual = 0 WHERE id = ?', [fecha, sncId]);
  return fecha;
}

// Fecha para verificar UNA acción, puesta a mano. Sin fecha, vuelve a
// calcularse (compromiso + DIAS_VERIFICACION).
async function cambiarProgramadaAccion(sncId, accionId, fecha, usuario) {
  const r = await getDb().run('UPDATE snc_acciones SET verif_programada_manual = ? WHERE id = ? AND snc_id = ?', [fecha || null, accionId, sncId]);
  if (!r || !r.changes) return false;
  await getDb().run('UPDATE snc SET actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?', [ahoraISO(), usuario.nombre, sncId]);
  await programarVerificacion(sncId);
  return true;
}
// Nombre anterior (lo usaban las rutas antes de la MIGRACIÓN #81).
const revisarProgramada = programarVerificacion;

// A mano: queda marcada para que ya no se recalcule sola. Sin fecha, vuelve
// a calcularse con las acciones.
async function cambiarProgramada(id, fecha, usuario) {
  await getDb().run('UPDATE snc SET verificacion_programada = ?, verificacion_programada_manual = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
    [fecha || null, fecha ? 1 : 0, ahoraISO(), usuario.nombre, id]);
  if (!fecha) await programarVerificacion(id);
}

// Problema (cabeza de la espina). Los 5 porqués se quitaron (24/11/2026).
async function actualizarAnalisis(id, { problema, usuario }) {
  await getDb().run('UPDATE snc SET problema = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
    [problema || null, ahoraISO(), usuario.nombre, id]);
}

// Cada "Guardar verificación" queda en el historial (snc_verificaciones,
// MIGRACIÓN #69) y la última se copia en la SNC. Si sale "No", se borra la
// fecha programada: la SNC vuelve a Acciones y se programa de nuevo al
// cerrar las acciones nuevas.
// 07/12/2026 (MIGRACIÓN #83): cada verificación guarda qué causa raíz se
// verificó. Si sale "No", esa causa raíz pasa a Descartada (y ya no se puede
// volver a marcar como raíz): hay que elegir otra en el paso 2.
// 07/12/2026 (MIGRACIÓN #84): la verificación es de UNA acción. Guarda
// también la causa de la que salió esa acción. Si sale "No", la acción queda
// como no eficaz y la causa raíz sigue igual (hay que agregar otra acción).
// La última verificación se copia en la SNC (resumen del listado y del PDF).
async function registrarVerificacion(id, { accionId, fecha, resultado, eficaz, usuario }) {
  await enTransaccion(async (db) => {
    const t = ahoraISO();
    const causa = await db.get(
      `SELECT i.id, i.texto FROM snc_soluciones so JOIN snc_ideas i ON i.id = so.idea_id
       WHERE so.snc_id = ? AND so.accion_id = ? ORDER BY so.id DESC LIMIT 1`, [id, accionId]);
    await db.run(
      'INSERT INTO snc_verificaciones (snc_id, fecha, resultado, eficaz, usuario_id, usuario_nombre, creado_en, causa_id, causa_texto, accion_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, fecha, resultado || null, eficaz, usuario.id, usuario.nombre, t, causa ? causa.id : null, causa ? causa.texto : null, accionId]);
    await db.run(
      'UPDATE snc SET verificacion_fecha = ?, verificacion_resultado = ?, verificacion_eficaz = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
      [fecha, resultado || null, eficaz, t, usuario.nombre, id]);
  });
  await programarVerificacion(id);
}

function cerrarSnc(id, usuario) {
  return getDb().run('UPDATE snc SET cerrado = 1, cerrado_en = ?, cerrado_por_nombre = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
    [ahoraISO(), usuario.nombre, ahoraISO(), usuario.nombre, id]);
}

function reabrirSnc(id, usuario) {
  return getDb().run('UPDATE snc SET cerrado = 0, cerrado_en = NULL, cerrado_por_nombre = NULL, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
    [ahoraISO(), usuario.nombre, id]);
}

function eliminarSnc(id, usuario) {
  return getDb().run('UPDATE snc SET eliminado = 1, eliminado_en = ?, eliminado_por_nombre = ? WHERE id = ?', [ahoraISO(), usuario.nombre, id]);
}

function marcarPdfGuardado(id) {
  return getDb().run('UPDATE snc SET pdf_guardado_en = ? WHERE id = ?', [ahoraISO(), id]);
}

// ---------------------------------------------------------------- ideas (6M)
async function agregarIdea(sncId, { rama, texto, usuario }) {
  const r = await getDb().run('INSERT INTO snc_ideas (snc_id, rama, texto, estado, autor_nombre, creado_en) VALUES (?, ?, ?, ?, ?, ?)',
    [sncId, rama, texto, 'Idea', usuario.nombre, ahoraISO()]);
  await completarIds('snc_ideas', r.lastID);
  return r.lastID;
}

function buscarIdea(sncId, ideaId) {
  return getDb().get('SELECT * FROM snc_ideas WHERE id = ? AND snc_id = ?', [ideaId, sncId]);
}

// Solo puede haber una causa raíz: si esta pasa a Raiz, la anterior queda
// como Probable.
async function actualizarIdea(sncId, ideaId, { texto, estado, rama }) {
  return enTransaccion(async (db) => {
    if (estado === 'Raiz') await db.run("UPDATE snc_ideas SET estado = 'Probable' WHERE snc_id = ? AND estado = 'Raiz' AND id <> ?", [sncId, ideaId]);
    const sets = [];
    const valores = [];
    if (texto != null) { sets.push('texto = ?'); valores.push(texto); }
    if (estado != null) { sets.push('estado = ?'); valores.push(estado); }
    if (rama != null) { sets.push('rama = ?'); valores.push(rama); }
    if (sets.length) await db.run(`UPDATE snc_ideas SET ${sets.join(', ')} WHERE id = ? AND snc_id = ?`, [...valores, ideaId, sncId]);
  });
}

// Borra la idea y sus soluciones. Las acciones que salieron de esas
// soluciones se quedan en el plan de acción.
async function eliminarIdea(sncId, ideaId) {
  return enTransaccion(async (db) => {
    await db.run('DELETE FROM snc_soluciones WHERE idea_id = ? AND snc_id = ?', [ideaId, sncId]);
    await db.run('DELETE FROM snc_ideas WHERE id = ? AND snc_id = ?', [ideaId, sncId]);
  });
}

// ---------------------------------------------------------------- soluciones
async function agregarSolucion(sncId, ideaId, { texto, usuario }) {
  const r = await getDb().run('INSERT INTO snc_soluciones (snc_id, idea_id, texto, autor_nombre, creado_en) VALUES (?, ?, ?, ?, ?)',
    [sncId, ideaId, texto, usuario.nombre, ahoraISO()]);
  await completarIds('snc_soluciones', r.lastID);
  return r.lastID;
}

function buscarSolucion(sncId, solucionId) {
  return getDb().get('SELECT * FROM snc_soluciones WHERE id = ? AND snc_id = ?', [solucionId, sncId]);
}

function eliminarSolucion(sncId, solucionId) {
  return getDb().run('DELETE FROM snc_soluciones WHERE id = ? AND snc_id = ?', [solucionId, sncId]);
}

async function pasarSolucionAAccion(sncId, solucion, datos, usuario) {
  return enTransaccion(async (db) => {
    const r = await db.run(
      `INSERT INTO snc_acciones (snc_id, texto, tipo, responsable, area_nombre, fecha_compromiso, estado, creado_en, autor_nombre)
       VALUES (?, ?, ?, ?, ?, ?, 'Pendiente', ?, ?)`,
      [sncId, solucion.texto, datos.tipo, datos.responsable || null, datos.area_nombre || null, datos.fecha_compromiso || null, ahoraISO(), usuario.nombre]
    );
    await db.run('UPDATE snc_soluciones SET accion_id = ? WHERE id = ? AND snc_id = ?', [r.lastID, solucion.id, sncId]);
    await completarIds('snc_acciones', r.lastID, db);
    return r.lastID;
  });
}

// ---------------------------------------------------------------- acciones
async function agregarAccion(sncId, datos, usuario) {
  const r = await getDb().run(
    `INSERT INTO snc_acciones (snc_id, texto, tipo, responsable, area_nombre, fecha_compromiso, estado, creado_en, autor_nombre)
     VALUES (?, ?, ?, ?, ?, ?, 'Pendiente', ?, ?)`,
    [sncId, datos.texto, datos.tipo, datos.responsable || null, datos.area_nombre || null, datos.fecha_compromiso || null, ahoraISO(), usuario.nombre]
  );
  await completarIds('snc_acciones', r.lastID);
  return r.lastID;
}

function buscarAccion(sncId, accionId) {
  return getDb().get('SELECT * FROM snc_acciones WHERE id = ? AND snc_id = ?', [accionId, sncId]);
}

async function actualizarAccion(sncId, accionId, d) {
  const actual = await buscarAccion(sncId, accionId);
  if (!actual) return null;
  const estado = d.estado || actual.estado;
  const cerradaEn = estado === 'Cerrada' ? (actual.cerrada_en || ahoraISO()) : null;
  await getDb().run(
    `UPDATE snc_acciones SET texto = ?, tipo = ?, responsable = ?, area_nombre = ?, fecha_compromiso = ?, estado = ?, que_se_hizo = ?, cerrada_en = ?
     WHERE id = ? AND snc_id = ?`,
    [d.texto ?? actual.texto, d.tipo ?? actual.tipo, d.responsable ?? actual.responsable, d.area_nombre ?? actual.area_nombre,
     d.fecha_compromiso ?? actual.fecha_compromiso, estado, d.que_se_hizo ?? actual.que_se_hizo, cerradaEn, accionId, sncId]
  );
  await completarIds('snc_acciones', accionId);
  return true;
}

async function eliminarAccion(sncId, accionId) {
  return enTransaccion(async (db) => {
    await db.run('UPDATE snc_soluciones SET accion_id = NULL WHERE accion_id = ? AND snc_id = ?', [accionId, sncId]);
    await db.run('DELETE FROM snc_acciones WHERE id = ? AND snc_id = ?', [accionId, sncId]);
  });
}

// ---------------------------------------------------------------- fotos y firmas
async function agregarFoto(sncId, archivo, nombreOriginal) {
  const r = await getDb().run('INSERT INTO snc_fotos (snc_id, archivo, nombre_original, creado_en) VALUES (?, ?, ?, ?)',
    [sncId, archivo, nombreOriginal || null, ahoraISO()]);
  return r.lastID;
}

function buscarFoto(sncId, fotoId) {
  return getDb().get('SELECT * FROM snc_fotos WHERE id = ? AND snc_id = ?', [fotoId, sncId]);
}

function eliminarFoto(sncId, fotoId) {
  return getDb().run('DELETE FROM snc_fotos WHERE id = ? AND snc_id = ?', [fotoId, sncId]);
}

function contarFotos(sncId) {
  return getDb().get('SELECT COUNT(*) AS n FROM snc_fotos WHERE snc_id = ?', [sncId]);
}

async function agregarFirma(sncId, { rol, nombre, cargo, archivo, usuario }) {
  const r = await getDb().run(
    'INSERT INTO snc_firmas (snc_id, rol, nombre, cargo, archivo, firmado_en, registrado_por_id, registrado_por_nombre) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sncId, rol, nombre, cargo || null, archivo, ahoraISO(), usuario.id, usuario.nombre]);
  return r.lastID;
}

function buscarFirma(sncId, firmaId) {
  return getDb().get('SELECT * FROM snc_firmas WHERE id = ? AND snc_id = ?', [firmaId, sncId]);
}

function eliminarFirma(sncId, firmaId) {
  return getDb().run('DELETE FROM snc_firmas WHERE id = ? AND snc_id = ?', [firmaId, sncId]);
}

// ---------------------------------------------------------------- posibles repetidas (05/12/2026)
// Misma referencia y mismo defecto: las abiertas y las cerradas en los
// últimos DIAS_REPETIDAS_CERRADAS días. La referencia y el texto del defecto
// se comparan sin importar mayúsculas, tildes ni espacios de sobra; si las
// dos traen código de defecto del catálogo, se compara el código.
const claveTexto = (t) => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase();
function mismoDefecto(fila, codigo, descripcion) {
  const c = claveTexto(codigo), d = claveTexto(descripcion);
  if (c && fila.defecto_codigo) return claveTexto(fila.defecto_codigo) === c;
  if (!d) return false;
  return claveTexto(fila.defecto_descripcion) === d;
}
async function posiblesRepetidas({ referencia, defecto_codigo: codigo, defecto_descripcion: descripcion, excluirId }) {
  const ref = claveTexto(referencia);
  if (!ref || (!claveTexto(codigo) && !claveTexto(descripcion))) return [];
  const desde = sumarDias(hoyLocal(), -DIAS_REPETIDAS_CERRADAS);
  const filas = await getDb().all(
    'SELECT id, referencia, defecto_codigo, defecto_descripcion, cerrado, cerrado_en FROM snc WHERE eliminado = 0 AND UPPER(TRIM(referencia)) = ?',
    [String(referencia).trim().toUpperCase()]
  );
  const ids = filas
    .filter(x => Number(x.id) !== Number(excluirId))
    .filter(x => claveTexto(x.referencia) === ref && mismoDefecto(x, codigo, descripcion))
    .filter(x => Number(x.cerrado) !== 1 || (x.cerrado_en && String(x.cerrado_en).slice(0, 10) >= desde))
    .map(x => x.id);
  return listarSnc({ ids });
}

// ---------------------------------------------------------------- reclamo a proveedor (MIGRACIÓN #91)
// Proveedores ya usados (en Muestreos ISO 2859-1 y en SNC), para autocompletar.
async function buscarProveedores(q) {
  const db = getDb();
  const filtro = q ? ' AND proveedor LIKE ?' : '';
  const params = q ? [`%${q}%`] : [];
  const [deIso, deSnc] = await Promise.all([
    db.all(`SELECT DISTINCT proveedor FROM iso_lotes WHERE proveedor IS NOT NULL AND proveedor <> ''${filtro}`, params),
    db.all(`SELECT DISTINCT proveedor FROM snc WHERE eliminado = 0 AND proveedor IS NOT NULL AND proveedor <> ''${filtro}`, params),
  ]);
  const vistos = new Map();
  for (const r of [...deSnc, ...deIso]) {
    const t = String(r.proveedor).trim().replace(/\s+/g, ' ');
    const k = claveTexto(t);
    if (t && !vistos.has(k)) vistos.set(k, t);
  }
  return [...vistos.values()].sort((a, b) => a.localeCompare(b, 'es')).slice(0, 15);
}

// Datos de un lote de Muestreos ISO 2859-1 para llenar el reclamo.
async function datosLoteIso(idLote) {
  const db = getDb();
  const lote = await db.get('SELECT id_lote, referencia, modulo, cantidad_total, proveedor, oc_factura, estado_final, fecha_creacion FROM iso_lotes WHERE id_lote = ?', [idLote]);
  if (!lote) return null;
  const muestreos = await db.all('SELECT id_muestreo, fecha_hora, decision, cantidad_muestreada, no_conformes, cantidad_lote FROM iso_muestreos WHERE id_lote = ? ORDER BY fecha_hora DESC, id_muestreo DESC', [idLote]);
  const ultimo = muestreos[0] || null;
  let defectos = [];
  if (ultimo) {
    defectos = await db.all(
      `SELECT de.codigo_defecto AS codigo, td.descripcion, SUM(de.cantidad) AS cantidad
       FROM iso_defectos_encontrados de LEFT JOIN iso_tipificacion_defectos td ON td.codigo = de.codigo_defecto
       WHERE de.id_muestreo = ? GROUP BY de.codigo_defecto, td.descripcion ORDER BY SUM(de.cantidad) DESC`, [ultimo.id_muestreo]);
  }
  const existente = await db.get('SELECT MIN(id) AS id FROM snc WHERE iso_lote_id = ? AND eliminado = 0', [idLote]);
  return { ...lote, ultimo_muestreo: ultimo, defectos, snc_id: existente && existente.id ? existente.id : null };
}

async function marcarReclamoEnviado(id, { fecha, limite, usuario }) {
  await getDb().run('UPDATE snc SET reclamo_enviado = ?, reclamo_limite = ?, reclamo_enviado_por = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
    [fecha, limite, usuario.nombre, ahoraISO(), usuario.nombre, id]);
}

async function cambiarLimiteReclamo(id, limite, usuario) {
  await getDb().run('UPDATE snc SET reclamo_limite = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?', [limite, ahoraISO(), usuario.nombre, id]);
}

// Deshacer "enviado" (solo si aún no hay respuestas).
async function quitarEnvioReclamo(id, usuario) {
  await getDb().run('UPDATE snc SET reclamo_enviado = NULL, reclamo_limite = NULL, reclamo_enviado_por = NULL, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?', [ahoraISO(), usuario.nombre, id]);
}

async function agregarRespuesta(sncId, d, usuario) {
  const r = await getDb().run(
    `INSERT INTO snc_reclamo_respuestas (snc_id, fecha_respuesta, causa, accion, fecha_accion, archivo, nombre_original, registrado_por_id, registrado_por_nombre, creado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [sncId, d.fecha_respuesta, d.causa, d.accion, d.fecha_accion || null, d.archivo || null, d.nombre_original || null, usuario.id, usuario.nombre, ahoraISO()]);
  await tocar(sncId, usuario);
  return r.lastID;
}

function buscarRespuesta(sncId, respuestaId) {
  return getDb().get('SELECT * FROM snc_reclamo_respuestas WHERE id = ? AND snc_id = ?', [respuestaId, sncId]);
}

async function eliminarRespuesta(sncId, respuestaId, usuario) {
  await getDb().run('DELETE FROM snc_reclamo_respuestas WHERE id = ? AND snc_id = ?', [respuestaId, sncId]);
  await tocar(sncId, usuario);
}

// Verificación de la respuesta del proveedor. Si sale "No", el reclamo vuelve
// a "Esperando respuesta" con una fecha límite nueva (hoy + 15 días).
async function verificarRespuesta(sncId, respuestaId, { fecha, resultado, eficaz, usuario }) {
  await enTransaccion(async (db) => {
    const t = ahoraISO();
    await db.run('UPDATE snc_reclamo_respuestas SET verif_fecha = ?, verif_resultado = ?, verif_eficaz = ?, verif_usuario_nombre = ?, verif_en = ? WHERE id = ? AND snc_id = ?',
      [fecha, resultado, eficaz, usuario.nombre, t, respuestaId, sncId]);
    if (eficaz === 'No') {
      await db.run('UPDATE snc SET reclamo_limite = ?, actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?',
        [sumarDias(hoyLocal(), DIAS_RESPUESTA_PROVEEDOR), t, usuario.nombre, sncId]);
    } else {
      await db.run('UPDATE snc SET actualizado_en = ?, actualizado_por_nombre = ? WHERE id = ?', [t, usuario.nombre, sncId]);
    }
  });
}

// SNC compartidas (MIGRACIÓN #81).
async function estaCompartida(sncId, usuarioId) {
  return !!(await getDb().get('SELECT 1 AS si FROM snc_compartidas WHERE snc_id = ? AND usuario_id = ?', [sncId, usuarioId]));
}
async function compartirSnc(sncId, usuario) {
  if (await estaCompartida(sncId, usuario.id)) return false;
  await getDb().run('INSERT INTO snc_compartidas (snc_id, usuario_id, usuario_nombre, creado_en) VALUES (?, ?, ?, ?)',
    [sncId, usuario.id, usuario.nombre, ahoraISO()]);
  return true;
}

module.exports = {
  RAMAS, CODIGOS_RAMA, ESTADOS_IDEA, TRATAMIENTOS, TIPOS_ACCION, ESTADOS_ACCION, ROLES_FIRMA, SEVERIDADES, ESTADOS_SNC,
  ORIGENES, DIAS_RESPUESTA_PROVEEDOR, ESTADOS_RECLAMO, esProveedor, reclamoDe, buscarProveedores, datosLoteIso,
  marcarReclamoEnviado, cambiarLimiteReclamo, quitarEnvioReclamo, agregarRespuesta, buscarRespuesta, eliminarRespuesta, verificarRespuesta,
  DIAS_VERIFICACION, DIAS_REPETIDAS_CERRADAS, severidadSugerida, faltantesRegistro, hoyLocal, sumarDias, resumenSeguimiento, panelSeguimiento,
  revisarProgramada, programarVerificacion, cambiarProgramada, cambiarProgramadaAccion, verifProgramadaAccion, posiblesRepetidas, estaCompartida, compartirSnc, listarAreasActivas, buscarArea, buscarDefectos, buscarDefecto,
  crearSnc, actualizarRegistro, tocar, buscarSnc, obtenerSncCompleta, listarSnc,
  actualizarAnalisis, registrarVerificacion, cerrarSnc, reabrirSnc, eliminarSnc, marcarPdfGuardado,
  agregarIdea, buscarIdea, actualizarIdea, eliminarIdea,
  agregarSolucion, buscarSolucion, eliminarSolucion, pasarSolucionAAccion,
  agregarAccion, buscarAccion, actualizarAccion, eliminarAccion,
  agregarFoto, buscarFoto, eliminarFoto, contarFotos, agregarFirma, buscarFirma, eliminarFirma,
};
