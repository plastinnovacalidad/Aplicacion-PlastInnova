// ======================== MUESTREO DESDE VALORES Y CABLEADO ========================
// 14/12/2026 (MIGRACIÓN #97, pedido por Julio): registro de los muestreos
// ISO 2859-1 hechos desde la ficha de Valores y Cableado, sin tener que
// entrar al módulo de Muestreos ISO. Reutiliza las MISMAS tablas y el mismo
// cálculo de la norma (iso_lotes, iso_muestreos, iso_defectos_encontrados y
// utils/iso2859.js), así el muestreo queda visible también en Muestreos ISO.
//
// Lo único propio de este módulo es valores_muestreo_lotes, que guarda los
// datos que trae el libro de Superficie (fecha de entrega, línea/máquina, OP,
// operario) o los que se escriben a mano cuando el lote no está en el libro.
const { getDb, enTransaccion } = require('../db/connection');
const { ahoraISO } = require('../utils/fechas');
const { calcularPlan, evaluarDecision } = require('../utils/iso2859');
const { claveReferenciaSuperficie, referenciaSuperficieSinColor } = require('../utils/produccionDirecto');
const iso = require('./iso2859');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111

const MODULO_LOTE = 'Produccion';

function errorDeValidacion(mensaje, status = 400) {
  const e = new Error(mensaje);
  e.status = status;
  return e;
}

function texto(valor, max = 200) {
  const s = String(valor == null ? '' : valor).trim().replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max) : s;
}

function enteroPositivo(valor) {
  const n = parseInt(valor, 10);
  return Number.isFinite(n) && n > 0 && n <= 2147483647 ? n : null;
}

// Plan de la norma para una referencia + cantidad, con la misma función que
// usa Muestreos ISO. Si la referencia no está marcada para Muestreo, igual
// devuelve el plan 'General' (no se bloquea el muestreo desde Valores).
async function planPara(referencia, cantidad) {
  const ref = await iso.planDeReferencia(referencia);
  return { plan: calcularPlan(cantidad, ref), referencia: ref };
}

// Deja los hallazgos en la forma que espera crearMuestreo: código válido del
// catálogo, cantidad entera y severidad del catálogo. La severidad NO se
// toma de lo que mande la pantalla: en esta ficha el inspector solo elige el
// defecto y el sistema marca la severidad (Crítico/Mayor/Menor), igual que
// en la Auditoría Final de Muestreos ISO. Así nadie puede registrar un
// defecto Crítico como Menor y evitar el Rechazado. Si el código no existe,
// se rechaza antes de intentar guardar (la tabla de defectos tiene llave
// hacia el catálogo).
async function resolverDefectos(defectos) {
  const lista = [];
  for (const d of Array.isArray(defectos) ? defectos : []) {
    const codigo = texto(d && d.codigo, 100);
    if (!codigo) continue;
    const cantidad = enteroPositivo(d.cantidad != null ? d.cantidad : 1);
    if (!cantidad) throw errorDeValidacion(`La cantidad del defecto "${codigo}" debe ser un número mayor que cero.`);
    lista.push({ codigo, cantidad, severidad: null });
  }
  if (!lista.length) return [];

  const codigos = [...new Set(lista.map(d => d.codigo))];
  const filas = await iso.obtenerSeveridadesDefectos(codigos);
  const catalogo = new Map(filas.map(f => [f.codigo, f.severidad]));
  for (const d of lista) {
    if (!catalogo.has(d.codigo)) {
      throw errorDeValidacion(`El defecto "${d.codigo}" no está en el catálogo de tipificación. Búscalo de nuevo.`);
    }
    d.severidad = catalogo.get(d.codigo) || 'Menor';
  }

  // Si el mismo código se agregó dos veces, se suma en una sola fila para
  // que el reporte y el conteo de no conformes no queden repetidos.
  const porCodigo = new Map();
  for (const d of lista) {
    const prev = porCodigo.get(d.codigo);
    if (prev) prev.cantidad += d.cantidad;
    else porCodigo.set(d.codigo, { ...d });
  }
  return [...porCodigo.values()];
}

// Registra el muestreo completo: lote, datos del libro/manuales, muestreo y
// defectos, y deja el lote con su veredicto. Todo en una sola transacción.
async function registrarMuestreo({
  id_lote, referencia, cantidad_total, fecha_entrega, maquina, op, operario,
  origen, referencia_superficie, observaciones, defectos, usuarioId, usuarioNombre,
  superficie, confirmar_sin_color, duracion_segundos,
}) {
  // MIGRACIÓN #98: tiempo real del muestreo medido en la pantalla (segundos).
  const durNum = Number(duracion_segundos);
  const duracion = Number.isFinite(durNum) && durNum > 0 ? Math.min(Math.round(durNum), 86400) : null;
  let idLote = texto(id_lote, 100);
  const refFicha = texto(referencia, 100);
  if (!idLote) throw errorDeValidacion('Escribe el lote que se va a muestrear.');
  if (!refFicha) throw errorDeValidacion('No hay una referencia seleccionada para el muestreo.');

  // Si el lote vino del libro de Superficie, mandan los datos del libro (no
  // lo que diga la pantalla): así no se puede registrar un muestreo con una
  // cantidad o referencia distinta a la real.
  let cantidad = enteroPositivo(cantidad_total);
  let referenciaLote = refFicha;
  let refSuperficie = texto(referencia_superficie, 100) || null;
  let fecha = texto(fecha_entrega, 30) || null;
  let linea = texto(maquina, 100) || null;
  let orden = texto(op, 100) || null;
  let responsable = texto(operario, 200) || null;
  let fuente = 'Manual';

  if (superficie) {
    if (superficie.referencia && claveReferenciaSuperficie(superficie.referencia) !== claveReferenciaSuperficie(refFicha)) {
      // 15/12/2026 (pedido por Julio): si Superficie no trae el color, se
      // permite muestrear con la referencia de la ficha, pero solo si la
      // persona confirmó el botón en la pantalla. La referencia original
      // de Superficie se conserva en referencia_superficie para el registro.
      if (!referenciaSuperficieSinColor(superficie.referencia, refFicha)) {
        throw errorDeValidacion(`El lote ${idLote} pertenece a la referencia "${superficie.referencia}", no a "${refFicha}". Verifica la ficha o el lote.`);
      }
      if (confirmar_sin_color !== true) {
        throw errorDeValidacion(`El lote ${idLote} está en Superficie con la referencia "${superficie.referencia}" (sin color). Confirma que se muestrea con "${refFicha}".`);
      }
    }
    // El lote se guarda tal como está escrito en el libro (no como lo tecleó
    // la persona), para que el mismo lote no quede dos veces por mayúsculas
    // o espacios distintos.
    idLote = texto(superficie.lote, 100) || idLote;
    cantidad = enteroPositivo(superficie.cantidad) || cantidad;
    refSuperficie = texto(superficie.referencia, 100) || refSuperficie;
    fecha = texto(superficie.fecha, 30) || fecha;
    linea = texto(superficie.linea, 100) || linea;
    orden = texto(superficie.op, 100) || orden;
    responsable = texto(superficie.operario, 200) || responsable;
    fuente = 'Superficie';
  }

  if (!cantidad) throw errorDeValidacion('La cantidad del lote debe ser un número mayor que cero.');

  const { plan, referencia: refPlan } = await planPara(refFicha, cantidad);
  // El lote se guarda con la referencia tal como está en la tabla única
  // (igual que upsertLote de Muestreos ISO) cuando existe allí.
  referenciaLote = texto(refPlan.nombreTabla || refFicha, 100);

  const hallazgos = await resolverDefectos(defectos);
  let criticos = 0, mayores = 0, menores = 0;
  for (const d of hallazgos) {
    if (d.severidad === 'Crítico') criticos += d.cantidad;
    else if (d.severidad === 'Mayor') mayores += d.cantidad;
    else menores += d.cantidad;
  }
  const decision = hallazgos.length ? evaluarDecision(criticos, mayores, menores, plan) : 'Aceptado';
  const noConformes = hallazgos.reduce((s, d) => s + d.cantidad, 0);
  const criticidad = criticos > 0 ? 'Crítico' : mayores > 0 ? 'Mayor' : hallazgos.length ? 'Menor' : null;
  const ahora = ahoraISO();
  const analista = texto(usuarioNombre, 200) || 'Inspector';
  const obs = texto(observaciones, 4000) || null;

  const idMuestreo = await enTransaccion(async (db) => {
    // Si el código ya está usado por un lote de Recepción, no se toca: son
    // registros distintos y sobrescribirlo cambiaría la referencia o la
    // cantidad de un lote que ya existe. Se avisa para que revisen el lote.
    const existente = await db.get('SELECT modulo FROM iso_lotes WHERE id_lote = ?', [idLote]);
    if (existente && existente.modulo !== MODULO_LOTE) {
      const modulo = existente.modulo === 'Recepcion' ? 'Recepción' : existente.modulo;
      throw errorDeValidacion(`El lote ${idLote} ya existe como lote de ${modulo}. Revisa el código del lote antes de muestrear.`, 409);
    }

    // Lote: si ya existía (por ejemplo, creado desde Muestreos ISO) se
    // actualizan solo los datos que este módulo conoce; no se tocan
    // proveedor, OC ni el estado final anterior hasta el final.
    await db.run(
      `INSERT INTO iso_lotes (id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, plan_actual, proveedor, oc_factura, maquina)
       VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?)
       ON CONFLICT(id_lote) DO UPDATE SET
          referencia=excluded.referencia,
          cantidad_total=excluded.cantidad_total,
          plan_actual=excluded.plan_actual,
          maquina=excluded.maquina`,
      [idLote, referenciaLote, MODULO_LOTE, cantidad, refPlan.tipoInspeccion || 'Normal', orden, linea]
    );

    await db.run(
      `INSERT INTO valores_muestreo_lotes (id_lote, referencia, referencia_superficie, cantidad_lote, fecha_entrega, maquina, op, operario, origen, creado_por, creado_en, actualizado_por, actualizado_en)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id_lote) DO UPDATE SET
          referencia=excluded.referencia,
          referencia_superficie=excluded.referencia_superficie,
          cantidad_lote=excluded.cantidad_lote,
          fecha_entrega=excluded.fecha_entrega,
          maquina=excluded.maquina,
          op=excluded.op,
          operario=excluded.operario,
          origen=excluded.origen,
          actualizado_por=excluded.actualizado_por,
          actualizado_en=excluded.actualizado_en`,
      [idLote, referenciaLote, refSuperficie, cantidad, fecha, linea, orden, responsable, fuente,
        analista, ahora, analista, ahora]
    );
    // MIGRACIÓN #111: maestro_id del lote y creado_por_id / maestro_id de sus datos.
    await completarIds('iso_lotes', idLote, db);
    await completarIds('valores_muestreo_lotes', idLote, db);

    const id = await iso.crearMuestreo({
      id_lote: idLote,
      tipo: 'Final',
      analista,
      cantidad_muestreada: plan.n,
      decision,
      observaciones: obs,
      operario: responsable,
      defectos: hallazgos.map(d => ({ codigo: d.codigo, cantidad: d.cantidad })),
      piezas_reclasificadas: 0,
      piezas_reparadas: 0,
      piezas_rechazadas: 0,
      plan,
      resumen: { no_conformes: noConformes, criticidad },
      cantidad_lote: cantidad,
      duracion_segundos: duracion,
      dbExterno: db,
    });

    await db.run('UPDATE iso_lotes SET estado_final = ? WHERE id_lote = ?', [decision, idLote]);
    return id;
  });

  return {
    id_muestreo: idMuestreo,
    decision,
    plan,
    referencia: referenciaLote,
    lote: {
      id_lote: idLote,
      referencia: referenciaLote,
      referencia_superficie: refSuperficie,
      cantidad_total: cantidad,
      fecha_entrega: fecha,
      maquina: linea,
      op: orden,
      operario: responsable,
      origen: fuente,
    },
    resumen: { no_conformes: noConformes, criticidad, criticos, mayores, menores },
  };
}

// Últimos muestreos de una referencia (o de un lote puntual), con los datos
// del lote que trajo el libro de Superficie. Se usa en el panel de la ficha
// como registro de lo ya hecho.
async function listarMuestreos({ referencia, id_lote, limit } = {}) {
  const db = getDb();
  // Solo Auditoría Final: en Muestreos ISO un lote también puede tener
  // muestreos "En Proceso" (Alerta/Seguir) que no son el veredicto del lote
  // y confundirían este registro.
  const condiciones = ["m.tipo = 'Final'"];
  const params = [];
  if (id_lote) {
    condiciones.push('m.id_lote = ?');
    params.push(texto(id_lote, 100));
  } else if (referencia) {
    condiciones.push('UPPER(l.referencia) = UPPER(?)');
    params.push(texto(referencia, 100));
  }
  const lim = Math.min(50, Math.max(1, parseInt(limit, 10) || 10));
  params.push(lim);

  const filas = await db.all(
    `SELECT m.id_muestreo, m.id_lote, m.fecha_hora, m.analista, m.cantidad_muestreada, m.decision,
            m.observaciones, m.letra, m.nivel_inspeccion, m.tipo_inspeccion,
            m.nca_criticos, m.nca_mayores, m.nca_menores,
            m.ac_critico, m.re_critico, m.ac_mayor, m.re_mayor, m.ac_menor, m.re_menor,
            m.no_conformes, m.criticidad, m.cantidad_lote, m.duracion_segundos,
            l.referencia, l.cantidad_total,
            v.referencia_superficie, v.fecha_entrega, v.maquina, v.op, v.operario, v.origen
       FROM iso_muestreos m
       JOIN iso_lotes l ON l.id_lote = m.id_lote
       LEFT JOIN valores_muestreo_lotes v ON v.id_lote = m.id_lote
       ${condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : ''}
      ORDER BY m.fecha_hora DESC, m.id_muestreo DESC
      LIMIT ?`,
    params
  );
  if (!filas.length) return [];

  const ids = filas.map(f => f.id_muestreo);
  const marcas = ids.map(() => '?').join(',');
  const defectos = await db.all(
    `SELECT de.id_muestreo, de.codigo_defecto, de.cantidad, td.descripcion, td.severidad
       FROM iso_defectos_encontrados de
       LEFT JOIN iso_tipificacion_defectos td ON td.codigo = de.codigo_defecto
      WHERE de.id_muestreo IN (${marcas})
      ORDER BY de.id`,
    ids
  );
  const porMuestreo = new Map();
  for (const d of defectos) {
    if (!porMuestreo.has(d.id_muestreo)) porMuestreo.set(d.id_muestreo, []);
    porMuestreo.get(d.id_muestreo).push(d);
  }
  return filas.map(f => ({ ...f, defectos: porMuestreo.get(f.id_muestreo) || [] }));
}

module.exports = { planPara, resolverDefectos, registrarMuestreo, listarMuestreos, buscarDefectos: iso.buscarDefectos };
