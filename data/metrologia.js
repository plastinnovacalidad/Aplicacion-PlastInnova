const fs = require('fs');
const { getDb } = require('../db/connection');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #111
const { ahoraISO } = require('../utils/fechas');
const { RUTAS_CSV_PATH, COTAS_CSV_PATH } = require('../settings/paths');
const { registrarCambio } = require('./auditoria');

// ======================== IMPORTAR CSV METROLOGÍA ========================
async function unificarReferenciasDuplicadas() {
  const db = getDb();
  try {
    const refs = await db.all('SELECT id, codigo_base FROM moldes_referencias ORDER BY id ASC');
    const map = new Map();

    for (const r of refs) {
      const norm = r.codigo_base.trim().toLowerCase();
      if (!map.has(norm)) {
        map.set(norm, r.id);
      } else {
        const primaryId = map.get(norm);
        const duplicateId = r.id;

        await db.run('UPDATE moldes_versiones SET referencia_id = ? WHERE referencia_id = ?', [primaryId, duplicateId]);
        await db.run('UPDATE moldes_cotas SET referencia_id = ? WHERE referencia_id = ?', [primaryId, duplicateId]);
        await db.run('UPDATE moldes_inspecciones SET referencia_id = ? WHERE referencia_id = ?', [primaryId, duplicateId]);
        // moldes_seguimiento_cambios ya no existe (ver migración #9): su
        // historial vive ahora en registro_cambios, indexado por el código
        // de la referencia (que no cambia al unificar duplicados), así que
        // no hace falta reasignar nada ahí.

        await db.run('DELETE FROM moldes_referencias WHERE id = ?', [duplicateId]);
        console.log(`🔗 Referencia duplicada unificada: ID ${duplicateId} (${r.codigo_base}) -> ID ${primaryId}`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error unificando referencias duplicadas:', e.message);
  }
}

async function importarCsvMetrologia() {
  const db = getDb();
  try {
    // 04/12/2026 (pedido por Julio): las cotas oficiales ahora vienen del
    // Excel "Base_de_datos_Planos". Después de esa carga ya no se leen los
    // CSV viejos del escritorio. MIGRACIÓN #109: la marca de esa carga
    // (metrologia_cargas) se borró; basta la regla de abajo (si ya hay
    // referencias, no se leen los CSV).
    // 07/12/2026 (pedido por Julio): los CSV son la carga INICIAL. Si ya hay
    // referencias, no se vuelven a leer: si no, una referencia borrada o con
    // el código cambiado reaparecería con el nombre viejo al reiniciar.
    const yaHay = await db.get('SELECT COUNT(*) AS total FROM moldes_referencias');
    if (yaHay && Number(yaHay.total) > 0) return;

    const adminUser = await db.get('SELECT id FROM usuarios WHERE usuario = ?', ['admin']);
    const adminId = adminUser ? adminUser.id : 1;

    // 1. Importar Rutas.csv (ruta configurable en .env con RUTAS_CSV_PATH)
    const rutasPath = RUTAS_CSV_PATH;
    if (fs.existsSync(rutasPath)) {
      const contenido = fs.readFileSync(rutasPath, 'latin1');
      const lineas = contenido.split(/\r?\n/).filter(l => l.trim().length > 0);
      let countRutas = 0;
      for (let i = 1; i < lineas.length; i++) {
        const partes = lineas[i].split(';');
        if (partes.length >= 3) {
          const codigoBase = partes[1].trim();
          const rutaArchivo = partes[2].trim();
          if (!codigoBase) continue;

          let ref = await db.get('SELECT id FROM moldes_referencias WHERE LOWER(TRIM(codigo_base)) = LOWER(TRIM(?))', [codigoBase]);
          let refId;
          if (!ref) {
            const resRef = await db.run(
              'INSERT INTO moldes_referencias (codigo_base, creado_por, created_at) VALUES (?, ?, ?)',
              [codigoBase, adminId, ahoraISO()]
            );
            refId = resRef.lastID;
            await db.run(
              'INSERT INTO moldes_seguimiento_cambios (referencia_id, tipo_cambio, cambio, motivo, hecho_por, fecha_cambio) VALUES (?, ?, ?, ?, ?, ?)',
              [refId, 'creacion', JSON.stringify({ codigo_base: codigoBase }), 'Importación inicial desde Rutas.csv', adminId, ahoraISO()]
            );
          } else {
            refId = ref.id;
          }

          const verV1 = await db.get('SELECT id FROM moldes_versiones WHERE referencia_id = ? AND version = ?', [refId, 'V1']);
          if (!verV1) {
            await db.run(
              'INSERT INTO moldes_versiones (referencia_id, version, archivo_ruta, estado, creado_por, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              [refId, 'V1', rutaArchivo, 'activa', adminId, ahoraISO()]
            );
            countRutas++;
          }
        }
      }
      console.log(`✅ Rutas.csv importado: ${countRutas} planos.`);
    }

    // 2. Importar cotas.csv (ruta configurable en .env con COTAS_CSV_PATH)
    const cotasPath = COTAS_CSV_PATH;
    if (fs.existsSync(cotasPath)) {
      const contenido = fs.readFileSync(cotasPath, 'latin1');
      const lineas = contenido.split(/\r?\n/).filter(l => l.trim().length > 0);
      let countCotas = 0;
      for (let i = 1; i < lineas.length; i++) {
        const partes = lineas[i].split(';');
        if (partes.length >= 4) {
          const codigoBase = partes[0].trim();
          const cota = partes[1].trim();
          const medidaEstandar = parseFloat(partes[2].trim().replace(',', '.')) || 0;
          const tolerancia = parseFloat(partes[3].trim().replace(',', '.')) || 0;
          const tolMax = medidaEstandar + tolerancia;
          const tolMin = medidaEstandar - tolerancia;

          if (!codigoBase || !cota) continue;

          let ref = await db.get('SELECT id FROM moldes_referencias WHERE LOWER(TRIM(codigo_base)) = LOWER(TRIM(?))', [codigoBase]);
          let refId;
          if (!ref) {
            const resRef = await db.run(
              'INSERT INTO moldes_referencias (codigo_base, creado_por, created_at) VALUES (?, ?, ?)',
              [codigoBase, adminId, ahoraISO()]
            );
            refId = resRef.lastID;
          } else {
            refId = ref.id;
          }

          const existeCota = await db.get('SELECT id FROM moldes_cotas WHERE referencia_id = ? AND cota = ?', [refId, cota]);
          if (!existeCota) {
            await db.run(
              'INSERT INTO moldes_cotas (referencia_id, cota, medida_estandar, tolerancia, tolerancia_maxima, tolerancia_minima) VALUES (?, ?, ?, ?, ?, ?)',
              [refId, cota, medidaEstandar, tolerancia, tolMax, tolMin]
            );
            countCotas++;
          }
        }
      }
      console.log(`✅ cotas.csv importado: ${countCotas} cotas.`);
    }

    // Unificar cualquier referencia duplicada existente
    await unificarReferenciasDuplicadas();
  } catch (e) {
    console.error('⚠️ Error en importarCsvMetrologia:', e.message);
  }
}

// ======================== MÓDULO METROLOGÍA Y PLANOS DE MOLDE ========================

// 07/12/2026 (MIGRACIÓN #85): las referencias eliminadas con inspecciones
// quedan ocultas (eliminada = 1) y no aparecen en ninguna consulta de aquí.
function existeReferenciaPorCodigo(codigoBaseTrim) {
  return getDb().get('SELECT id FROM moldes_referencias WHERE LOWER(TRIM(codigo_base)) = LOWER(TRIM(?)) AND COALESCE(eliminada, 0) = 0', [codigoBaseTrim]);
}

// 30/11/2026 (tabla única de referencias): la referencia nueva queda enlazada
// a maestro_items (del ERP, pendiente o base) si su código está ahí, sin
// importar mayúsculas. Si no está, se crea igual, sin enlazar (decisión de Julio).
async function crearReferencia(codigoBaseTrim, usuarioId) {
  const m = await require('./cajaRoja').buscarEnMaestro(codigoBaseTrim);
  return getDb().run(
    'INSERT INTO moldes_referencias (codigo_base, creado_por, created_at, maestro_id) VALUES (?, ?, ?, ?)',
    [codigoBaseTrim, usuarioId, ahoraISO(), m ? m.id : null]
  );
}

function crearVersion(refId, version, archivoRuta, estado, usuarioId) {
  return getDb().run(
    'INSERT INTO moldes_versiones (referencia_id, version, archivo_ruta, estado, creado_por, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [refId, version, archivoRuta, estado, usuarioId, ahoraISO()]
  );
}

function crearCota(refId, cota, est, tol, tolMax, tolMin) {
  return getDb().run(`
    INSERT INTO moldes_cotas (referencia_id, cota, medida_estandar, tolerancia, tolerancia_maxima, tolerancia_minima)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [refId, cota, est, tol, tolMax, tolMin]);
}

// "inspeccion" se deja fuera del registro global a propósito: es una
// lectura/medición del día a día, no un cambio a un plano o cota — la
// propia pestaña "Cambios" de Metrología ya la excluía antes, y ahora
// directamente no se guarda como un "cambio" en ningún lado (sigue
// quedando la medición en sí en moldes_inspecciones).
async function insertarSeguimiento(refId, tipoCambio, cambioObj, motivo, usuarioId) {
  if (tipoCambio === 'inspeccion') return;
  // Antes esto también se guardaba en su propia tabla
  // (moldes_seguimiento_cambios); ahora todo el historial de cambios de la
  // aplicación vive en un solo lugar (registro_cambios, ver migración
  // #8/#9 en db/init.js y data/auditoria.js).
  const ref = await getDb().get('SELECT codigo_base FROM moldes_referencias WHERE id = ?', [refId]);
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: ref ? ref.codigo_base : refId,
    accion: tipoCambio && tipoCambio.startsWith('creacion') ? 'Creación' : 'Edición',
    detalle: motivo || (typeof cambioObj === 'string' ? cambioObj : JSON.stringify(cambioObj)),
    usuarioId
  });
}

// ======================== CAMBIAR CÓDIGO Y BORRAR (07/12/2026) ========================
// Pedido por Julio. Solo con 'metrologia.gestion' (lo revisa la ruta).
const claveCodigo = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');

async function buscarCodigoParecido(codigo, excluirId) {
  const filas = await getDb().all('SELECT id, codigo_base FROM moldes_referencias WHERE id <> ? AND COALESCE(eliminada, 0) = 0', [excluirId || 0]);
  const k = claveCodigo(codigo);
  return filas.find(f => claveCodigo(f.codigo_base) === k) || null;
}

// Cambia el código: cotas, versiones, planos e inspecciones siguen con la
// misma referencia (van por id). La auditoría (registro_cambios, que va por
// código) se pasa al código nuevo. Se vuelve a enlazar con el maestro.
async function cambiarCodigoReferencia(refId, nuevo, motivo, usuarioId) {
  const db = getDb();
  const ref = await db.get('SELECT id, codigo_base FROM moldes_referencias WHERE id = ?', [refId]);
  if (!ref) { const e = new Error('Referencia no encontrada'); e.status = 404; throw e; }
  if (ref.codigo_base === nuevo) { const e = new Error('El código nuevo es igual al actual'); e.status = 400; throw e; }
  const choca = await buscarCodigoParecido(nuevo, ref.id);
  if (choca) { const e = new Error(`Ya existe la referencia "${choca.codigo_base}"`); e.status = 409; throw e; }
  const m = await require('./cajaRoja').buscarEnMaestro(nuevo);
  await db.run('UPDATE moldes_referencias SET codigo_base = ?, maestro_id = ? WHERE id = ?', [nuevo, m ? m.id : null, ref.id]);
  await db.run("UPDATE registro_cambios SET entidad_id = ? WHERE entidad = 'moldes_referencias' AND entidad_id = ?", [nuevo, ref.codigo_base]);
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: nuevo, accion: 'Edición',
    detalle: `Código cambiado de "${ref.codigo_base}" a "${nuevo}". Motivo: ${motivo}${m ? '' : ' (el código nuevo no está en el maestro: queda sin enlazar)'}`,
    usuarioId,
  });
  return { anterior: ref.codigo_base, nuevo, enlazadaMaestro: !!m };
}

// Sin inspecciones: borra la referencia con sus cotas y versiones.
// 07/12/2026 (pedido por Julio, MIGRACIÓN #85): con inspecciones, estas pasan
// a la referencia destino (destinoId) y la eliminada se OCULTA: se borran sus
// versiones y las cotas sin medidas; quedan solo las cotas que tienen medidas
// (si se borraran, la base borraría esas medidas). Su código se libera.
// Los archivos de los planos no se borran.
async function eliminarReferenciaSinInspecciones(refId, motivo, usuarioId, destinoId) {
  const db = getDb();
  const ref = await db.get('SELECT id, codigo_base FROM moldes_referencias WHERE id = ? AND COALESCE(eliminada, 0) = 0', [refId]);
  if (!ref) { const e = new Error('Referencia no encontrada'); e.status = 404; throw e; }
  const c = await db.get('SELECT COUNT(*) AS total FROM moldes_inspecciones WHERE referencia_id = ?', [ref.id]);
  const total = Number(c && c.total) || 0;
  if (total > 0) {
    if (!destinoId) {
      const e = new Error(`Tiene ${total} inspección(es): elige a qué referencia pasan antes de eliminarla.`);
      e.status = 400;
      throw e;
    }
    if (Number(destinoId) === Number(ref.id)) { const e = new Error('La referencia destino no puede ser la misma que se elimina'); e.status = 400; throw e; }
    const destino = await db.get('SELECT id, codigo_base FROM moldes_referencias WHERE id = ? AND COALESCE(eliminada, 0) = 0', [destinoId]);
    if (!destino) { const e = new Error('La referencia destino no existe'); e.status = 404; throw e; }
    // Por si alguna medida vieja no guardó su cota (MIGRACIÓN #82), se guarda ahora.
    await db.run(`
      UPDATE moldes_medidas_detalle SET
        insp_cota = (SELECT c.cota FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
        insp_medida_estandar = (SELECT c.medida_estandar FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
        insp_tolerancia = (SELECT c.tolerancia FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
        insp_tolerancia_maxima = (SELECT c.tolerancia_maxima FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
        insp_tolerancia_minima = (SELECT c.tolerancia_minima FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id)
      WHERE insp_cota IS NULL
        AND inspeccion_id IN (SELECT id FROM moldes_inspecciones WHERE referencia_id = ?)
        AND EXISTS (SELECT 1 FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id)`, [ref.id]);
    await db.run('UPDATE moldes_inspecciones SET referencia_id = ? WHERE referencia_id = ?', [destino.id, ref.id]);
    await db.run('DELETE FROM moldes_cotas WHERE referencia_id = ? AND id NOT IN (SELECT cota_id FROM moldes_medidas_detalle)', [ref.id]);
    await db.run('DELETE FROM moldes_versiones WHERE referencia_id = ?', [ref.id]);
    await db.run(
      'UPDATE moldes_referencias SET eliminada = 1, eliminada_en = ?, eliminada_codigo = ?, pasada_a_id = ?, codigo_base = ? WHERE id = ?',
      [ahoraISO(), ref.codigo_base, destino.id, `${ref.codigo_base} [eliminada #${ref.id}]`, ref.id]);
    await registrarCambio({
      modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: ref.codigo_base, accion: 'Eliminación',
      detalle: `Referencia eliminada; sus ${total} inspección(es) pasaron a "${destino.codigo_base}" (los archivos de los planos no se borraron). Motivo: ${motivo}`,
      usuarioId,
    });
    await registrarCambio({
      modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: destino.codigo_base, accion: 'Edición',
      detalle: `Recibió ${total} inspección(es) de "${ref.codigo_base}", que se eliminó. Motivo: ${motivo}`,
      usuarioId,
    });
    return { codigo: ref.codigo_base, inspecciones: total, destino: destino.codigo_base };
  }
  const cuenta = await db.get('SELECT (SELECT COUNT(*) FROM moldes_cotas WHERE referencia_id = ?) AS cotas, (SELECT COUNT(*) FROM moldes_versiones WHERE referencia_id = ?) AS versiones', [ref.id, ref.id]);
  await db.run('DELETE FROM moldes_cotas WHERE referencia_id = ?', [ref.id]);
  await db.run('DELETE FROM moldes_versiones WHERE referencia_id = ?', [ref.id]);
  await db.run('DELETE FROM moldes_referencias WHERE id = ?', [ref.id]);
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: ref.codigo_base, accion: 'Eliminación',
    detalle: `Referencia eliminada (${cuenta.cotas} cota(s), ${cuenta.versiones} versión(es); los archivos de los planos no se borraron). Motivo: ${motivo}`,
    usuarioId,
  });
  return { codigo: ref.codigo_base };
}

function listarReferenciasConVersionActiva() {
  return getDb().all(`
    SELECT r.id, r.codigo_base, r.created_at,
           v.version as version_activa, v.archivo_ruta,
           (SELECT COUNT(*) FROM moldes_cotas c WHERE c.referencia_id = r.id) as total_cotas
    FROM moldes_referencias r
    LEFT JOIN moldes_versiones v ON r.id = v.referencia_id AND LOWER(v.estado) = 'activa'
    WHERE COALESCE(r.eliminada, 0) = 0
    ORDER BY r.codigo_base ASC
  `);
}

function buscarIdReferenciaPorCodigo(codigo) {
  return getDb().get('SELECT id FROM moldes_referencias WHERE codigo_base = ? AND COALESCE(eliminada, 0) = 0', [codigo]);
}

function buscarReferenciaConCreador(codigo) {
  return getDb().get(`
    SELECT r.id, r.codigo_base, r.created_at, u.nombre as creado_por_nombre
    FROM moldes_referencias r
    LEFT JOIN usuarios u ON r.creado_por = u.id
    WHERE r.codigo_base = ? AND COALESCE(r.eliminada, 0) = 0
  `, [codigo]);
}

// Antes había dos consultas separadas para "la versión activa" de un molde:
// esta (buscarVersionActiva, sin ORDER BY) para mostrarla en pantalla, y
// buscarVersionActivaMasReciente (con "ORDER BY id DESC") para crear/
// modificar versiones. Es exactamente el mismo problema que ya se encontró
// y se corrigió en Circuitos SMD (ver la nota equivalente en
// data/referencias.js): mientras una referencia tenga una sola fila
// 'activa' da igual cuál se use, pero si alguna vez queda más de una (por
// ejemplo, por una importación vieja de Rutas.csv que dejó registros
// sueltos), cada consulta podía devolver una distinta. Ahora las dos
// apuntan a la misma consulta para que mostrar y editar SIEMPRE coincidan.
function buscarVersionActivaMasReciente(refId) {
  return getDb().get('SELECT * FROM moldes_versiones WHERE referencia_id = ? AND LOWER(estado) = ? ORDER BY id DESC LIMIT 1', [refId, 'activa']);
}
const buscarVersionActiva = buscarVersionActivaMasReciente;

// Red de seguridad (mismo patrón que retirarOtrasVersionesActivas en
// data/referencias.js): al crear o modificar una versión, deja como
// 'activa' solo la que corresponde y pasa cualquier otra a 'obsoleta' — así
// una referencia con datos viejos duplicados se autocorrige sola la
// próxima vez que se edite, sin necesitar una migración aparte.
function retirarOtrasVersionesActivas(refId, idQueQuedaActiva) {
  return getDb().run(
    "UPDATE moldes_versiones SET estado = 'obsoleta' WHERE referencia_id = ? AND LOWER(estado) = 'activa' AND id != ?",
    [refId, idQueQuedaActiva]
  );
}

function actualizarArchivoVersion(archivoRuta, id) {
  return getDb().run('UPDATE moldes_versiones SET archivo_ruta = ? WHERE id = ?', [archivoRuta, id]);
}

function listarVersiones(refId) {
  return getDb().all('SELECT v.*, u.nombre as creado_por_nombre FROM moldes_versiones v LEFT JOIN usuarios u ON v.creado_por = u.id WHERE v.referencia_id = ? ORDER BY v.id DESC', [refId]);
}

function listarCotas(refId) {
  return getDb().all('SELECT * FROM moldes_cotas WHERE referencia_id = ? ORDER BY cota ASC', [refId]);
}

function listarInspecciones(refId) {
  return getDb().all('SELECT i.*, u.nombre as creado_por_nombre FROM moldes_inspecciones i LEFT JOIN usuarios u ON i.creado_por = u.id WHERE i.referencia_id = ? ORDER BY i.id DESC', [refId]);
}

// Ya no lee de la tabla moldes_seguimiento_cambios (eliminada, ver
// migración #9): el historial de un molde ahora se filtra directamente
// sobre la bitácora global por su código. Ya no hace falta excluir
// "inspeccion" a mano — esas nunca se guardan como "cambio" (ver
// insertarSeguimiento más arriba), así que no aparecen aquí.
async function listarSeguimientoSinInspeccion(refId) {
  const ref = await getDb().get('SELECT codigo_base FROM moldes_referencias WHERE id = ?', [refId]);
  if (!ref) return [];
  return getDb().all(
    `SELECT accion as tipo_cambio, detalle as cambio, detalle as motivo,
            COALESCE(hecho_por_nombre, (SELECT nombre FROM usuarios WHERE id = registro_cambios.hecho_por), 'Sistema') as hecho_por_nombre,
            hecho_por, fecha as fecha_cambio
     FROM registro_cambios
     WHERE entidad = 'moldes_referencias' AND entidad_id = ?
     ORDER BY fecha DESC`,
    [ref.codigo_base]
  );
}

function marcarVersionObsoleta(id) {
  return getDb().run('UPDATE moldes_versiones SET estado = ? WHERE id = ?', ['obsoleta', id]);
}

// 07/12/2026 (MIGRACIÓN #86): con observación opcional de quien inspecciona.
async function crearInspeccion(refId, fecha, responsable, lote, molde, usuarioId, observacion, maquina) {
  const r = await getDb().run(`
    INSERT INTO moldes_inspecciones (referencia_id, fecha, responsable, lote, molde, creado_por, created_at, observacion, maquina)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [refId, fecha, responsable, lote || '', molde || '', usuarioId, ahoraISO(), observacion || null, maquina || null]);
  await completarIds('moldes_inspecciones', r.lastID); // MIGRACIÓN #111: responsable_id
  return r;
}

// 07/12/2026 (pedido por Julio, MIGRACIÓN #87): tablero "Máquinas –
// Metrología". Inspecciones de una fecha (la fecha de la inspección) que
// tienen máquina, con cuántas cotas se midieron y cuántas quedaron fuera de
// tolerancia. Con "maquina" solo las de esa máquina. Solo lectura.
// 07/12/2026: con "responsables" (filtro por persona del tablero) solo las
// que hicieron esas personas.
// 18/12/2026 (organización de la base, opción A): la persona sale del
// usuario enlazado (responsable_id); si no hay enlace, del texto guardado.
// Así una misma persona escrita de dos formas cuenta como una sola.
const PERSONA = 'COALESCE(u.nombre, i.responsable)';
function listarInspeccionesPorMaquinaDelDia(fecha, maquina, responsables) {
  const lista = Array.isArray(responsables) ? responsables : [];
  const filtroMaquina = (maquina ? ' AND i.maquina = ?' : ' AND i.maquina IS NOT NULL')
    + (lista.length ? ` AND ${PERSONA} IN (${lista.map(() => '?').join(', ')})` : '');
  const params = [fecha, ...(maquina ? [maquina] : []), ...lista];
  return getDb().all(`
    SELECT i.id, i.maquina, i.fecha, i.lote, i.responsable, i.responsable_id, ${PERSONA} AS persona, i.created_at, i.observacion,
           r.codigo_base,
           (SELECT COUNT(*) FROM moldes_medidas_detalle m WHERE m.inspeccion_id = i.id) AS total_cotas,
           (SELECT COUNT(*) FROM moldes_medidas_detalle m WHERE m.inspeccion_id = i.id AND (m.estado IS NULL OR m.estado <> 'CONFORME')) AS fuera
    FROM moldes_inspecciones i
    LEFT JOIN moldes_referencias r ON r.id = i.referencia_id
    LEFT JOIN usuarios u ON u.id = i.responsable_id
    WHERE i.fecha = ?${filtroMaquina}
    ORDER BY i.id ASC
  `, params);
}

// 07/12/2026 (pedido por Julio, MIGRACIÓN #86): editar la observación de una
// inspección ya guardada. Cada cambio queda en moldes_observaciones_historial
// (texto anterior, nuevo, motivo, quién y cuándo) y en el registro general.
async function editarObservacionInspeccion(inspId, nueva, motivo, usuario) {
  const db = getDb();
  const insp = await db.get(
    `SELECT i.id, i.fecha, i.lote, i.observacion, r.codigo_base
     FROM moldes_inspecciones i LEFT JOIN moldes_referencias r ON r.id = i.referencia_id WHERE i.id = ?`, [inspId]);
  if (!insp) { const e = new Error('Inspección no encontrada'); e.status = 404; throw e; }
  const anterior = insp.observacion || '';
  if (anterior === (nueva || '')) { const e = new Error('La observación no cambió'); e.status = 400; throw e; }
  await db.run(
    'INSERT INTO moldes_observaciones_historial (inspeccion_id, texto_anterior, texto_nuevo, motivo, usuario_id, usuario_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [insp.id, anterior || null, nueva || null, motivo, usuario.id, usuario.nombre || null, ahoraISO()]);
  await db.run('UPDATE moldes_inspecciones SET observacion = ? WHERE id = ?', [nueva || null, insp.id]);
  const corto = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s ? (s.length > 300 ? s.slice(0, 297) + '...' : s) : '(vacía)'; };
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: insp.codigo_base || String(insp.id), accion: 'Edición',
    detalle: `Observación de la inspección #${insp.id} (${insp.fecha}${insp.lote ? ', lote ' + insp.lote : ''}) cambiada: "${corto(anterior)}" → "${corto(nueva)}". Motivo: ${motivo}`,
    usuarioId: usuario.id,
    usuarioNombre: usuario.nombre || null,
  });
  return { observacion: nueva || null };
}

// 07/12/2026 (pedido por Julio, MIGRACIÓN #88): observación fija de la
// referencia. Cada cambio queda en moldes_observacion_fija_historial y en la
// auditoría general.
function obtenerObservacionFija(refId) {
  return getDb().get('SELECT observacion_fija, observacion_fija_en, observacion_fija_por FROM moldes_referencias WHERE id = ?', [refId]);
}

function listarHistorialObservacionFija(refId) {
  return getDb().all('SELECT id, texto_anterior, texto_nuevo, motivo, usuario_nombre, fecha FROM moldes_observacion_fija_historial WHERE referencia_id = ? ORDER BY id DESC', [refId]);
}

async function editarObservacionFija(codigo, nueva, motivo, usuario) {
  const db = getDb();
  const ref = await db.get(
    'SELECT id, codigo_base, observacion_fija FROM moldes_referencias WHERE codigo_base = ? AND COALESCE(eliminada, 0) = 0', [codigo]);
  if (!ref) { const e = new Error('Referencia de molde no encontrada'); e.status = 404; throw e; }
  const anterior = ref.observacion_fija || '';
  if (anterior === (nueva || '')) { const e = new Error('La observación no cambió'); e.status = 400; throw e; }
  const ahora = ahoraISO();
  await db.run(
    'INSERT INTO moldes_observacion_fija_historial (referencia_id, texto_anterior, texto_nuevo, motivo, usuario_id, usuario_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [ref.id, anterior || null, nueva || null, motivo, usuario.id, usuario.nombre || null, ahora]);
  await db.run('UPDATE moldes_referencias SET observacion_fija = ?, observacion_fija_en = ?, observacion_fija_por = ? WHERE id = ?',
    [nueva || null, ahora, usuario.nombre || null, ref.id]);
  const corto = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s ? (s.length > 300 ? s.slice(0, 297) + '...' : s) : '(vacía)'; };
  await registrarCambio({
    modulo: 'Metrología', entidad: 'moldes_referencias', entidadId: ref.codigo_base, accion: 'Edición',
    detalle: `Observación fija de la referencia cambiada: "${corto(anterior)}" → "${corto(nueva)}". Motivo: ${motivo}`,
    usuarioId: usuario.id,
    usuarioNombre: usuario.nombre || null,
  });
  return { observacion_fija: nueva || null, observacion_fija_en: ahora, observacion_fija_por: usuario.nombre || null };
}

function listarHistorialObservacion(inspId) {
  return getDb().all('SELECT id, texto_anterior, texto_nuevo, motivo, usuario_nombre, fecha FROM moldes_observaciones_historial WHERE inspeccion_id = ? ORDER BY id DESC', [inspId]);
}

function buscarCotaPorId(cotaId) {
  return getDb().get('SELECT * FROM moldes_cotas WHERE id = ?', [cotaId]);
}

// 04/12/2026 (MIGRACIÓN #82): cada medida guarda también la cota con la que
// se inspeccionó (letra, medida estándar y tolerancias), para que el
// historial no cambie si después se actualizan las cotas del plano.
function crearMedidaDetalle(inspeccionId, cotaId, medidaReal, estado, evidenciaPath, cota) {
  const c = cota || {};
  return getDb().run(`
    INSERT INTO moldes_medidas_detalle (inspeccion_id, cota_id, medida_real, estado, imagen_evidencia,
      insp_cota, insp_medida_estandar, insp_tolerancia, insp_tolerancia_maxima, insp_tolerancia_minima)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [inspeccionId, cotaId, medidaReal, estado, evidenciaPath,
      c.cota ?? null, c.medida_estandar ?? null, c.tolerancia ?? null, c.tolerancia_maxima ?? null, c.tolerancia_minima ?? null]);
}

function actualizarCota(cotaId, nombre, est, tol, tolMax, tolMin) {
  return getDb().run(`
    UPDATE moldes_cotas SET cota = ?, medida_estandar = ?, tolerancia = ?, tolerancia_maxima = ?, tolerancia_minima = ?
    WHERE id = ?
  `, [nombre, est, tol, tolMax, tolMin, cotaId]);
}

function eliminarCota(cotaId) {
  return getDb().run('DELETE FROM moldes_cotas WHERE id = ?', [cotaId]);
}

// Julio pidió que borrar una cota NO pueda hacer desaparecer en silencio
// las mediciones que ya se guardaron contra ella en inspecciones pasadas.
// listarMedidasDeInspeccion() hace un JOIN con moldes_cotas — si la cota ya
// no existe, esa fila deja de aparecer en el reporte de esa inspección
// vieja, aunque el dato siga físicamente en moldes_medidas_detalle. Se usa
// antes de eliminarCota() para bloquear el borrado cuando existan.
function contarMedidasDeCota(cotaId) {
  return getDb().get('SELECT COUNT(*) as total FROM moldes_medidas_detalle WHERE cota_id = ?', [cotaId]);
}

function buscarInspeccionConCreador(inspId) {
  return getDb().get('SELECT i.*, u.nombre as creado_por_nombre FROM moldes_inspecciones i LEFT JOIN usuarios u ON i.creado_por = u.id WHERE i.id = ?', [inspId]);
}

// 04/12/2026 (MIGRACIÓN #82): se muestran los valores con los que se
// inspeccionó (insp_*); si una medida vieja no los tuviera, los de la cota.
function listarMedidasDeInspeccion(inspId) {
  return getDb().all(`
    SELECT m.*,
           COALESCE(m.insp_cota, c.cota) AS cota,
           COALESCE(m.insp_medida_estandar, c.medida_estandar) AS medida_estandar,
           COALESCE(m.insp_tolerancia, c.tolerancia) AS tolerancia,
           COALESCE(m.insp_tolerancia_maxima, c.tolerancia_maxima) AS tolerancia_maxima,
           COALESCE(m.insp_tolerancia_minima, c.tolerancia_minima) AS tolerancia_minima
    FROM moldes_medidas_detalle m
    LEFT JOIN moldes_cotas c ON m.cota_id = c.id
    WHERE m.inspeccion_id = ?
    ORDER BY COALESCE(m.insp_cota, c.cota) ASC, m.id ASC
  `, [inspId]);
}

// 10/12/2026 (pedido por Julio, historial de la pantalla de Metrología):
// todas las medidas de las inspecciones de una referencia, con los límites
// con que se inspeccionó cada una (insp_*; si no, los de la cota). Sirve para
// el resultado y las cotas fuera de cada inspección y para la tendencia de
// la cota que más falla. Solo lectura.
function listarMedidasDeReferencia(refId) {
  return getDb().all(`
    SELECT m.inspeccion_id, m.cota_id, m.medida_real, m.estado,
           COALESCE(m.insp_cota, c.cota) AS cota,
           COALESCE(m.insp_tolerancia_minima, c.tolerancia_minima) AS tolerancia_minima,
           COALESCE(m.insp_tolerancia_maxima, c.tolerancia_maxima) AS tolerancia_maxima
    FROM moldes_medidas_detalle m
    JOIN moldes_inspecciones i ON i.id = m.inspeccion_id
    LEFT JOIN moldes_cotas c ON m.cota_id = c.id
    WHERE i.referencia_id = ?
    ORDER BY m.inspeccion_id ASC, m.id ASC
  `, [refId]);
}

// 07/12/2026 (pedido por Julio): seguimiento por persona del tablero de
// máquinas. Inspecciones entre dos fechas (fecha de la inspección, con o
// sin máquina); con "responsable" solo las de esa persona. Solo lectura.
function listarInspeccionesPorRango(desde, hasta, responsable) {
  const filtro = responsable ? ` AND ${PERSONA} = ?` : '';
  return getDb().all(`
    SELECT i.id, i.maquina, i.fecha, i.lote, i.responsable, i.responsable_id, ${PERSONA} AS persona, i.created_at, i.observacion,
           r.codigo_base,
           (SELECT COUNT(*) FROM moldes_medidas_detalle m WHERE m.inspeccion_id = i.id) AS total_cotas,
           (SELECT COUNT(*) FROM moldes_medidas_detalle m WHERE m.inspeccion_id = i.id AND (m.estado IS NULL OR m.estado <> 'CONFORME')) AS fuera
    FROM moldes_inspecciones i
    LEFT JOIN moldes_referencias r ON r.id = i.referencia_id
    LEFT JOIN usuarios u ON u.id = i.responsable_id
    WHERE i.fecha >= ? AND i.fecha <= ?${filtro}
    ORDER BY i.id ASC
  `, responsable ? [desde, hasta, responsable] : [desde, hasta]);
}

// 16/12/2026 (pedido por Julio): borrar una inspección guardada del
// historial de Metrología. Se borran también sus medidas y el historial de
// cambios de su observación; devuelve las rutas de fotos de evidencia para
// que la ruta las quite del disco después de confirmar el borrado.
async function eliminarInspeccion(inspId) {
  const db = getDb();
  const insp = await db.get(`
    SELECT i.id, i.referencia_id, i.fecha, i.lote, i.maquina, i.responsable, i.imagen_evidencia, r.codigo_base
    FROM moldes_inspecciones i
    LEFT JOIN moldes_referencias r ON r.id = i.referencia_id
    WHERE i.id = ?
  `, [inspId]);
  if (!insp) { const e = new Error('Inspección no encontrada'); e.status = 404; throw e; }
  const medidas = await db.all('SELECT imagen_evidencia FROM moldes_medidas_detalle WHERE inspeccion_id = ?', [inspId]);
  await db.run('DELETE FROM moldes_medidas_detalle WHERE inspeccion_id = ?', [inspId]);
  await db.run('DELETE FROM moldes_observaciones_historial WHERE inspeccion_id = ?', [inspId]);
  await db.run('DELETE FROM moldes_inspecciones WHERE id = ?', [inspId]);
  const evidencias = [...new Set([insp.imagen_evidencia, ...medidas.map(m => m.imagen_evidencia)].filter(Boolean))];
  return {
    id: insp.id, referencia_id: insp.referencia_id, codigo_base: insp.codigo_base,
    fecha: insp.fecha, lote: insp.lote, maquina: insp.maquina, responsable: insp.responsable,
    total_medidas: medidas.length, evidencias,
  };
}

module.exports = {
  eliminarInspeccion,
  listarInspeccionesPorRango,
  obtenerObservacionFija,
  listarHistorialObservacionFija,
  editarObservacionFija,
  listarInspeccionesPorMaquinaDelDia,
  unificarReferenciasDuplicadas,
  importarCsvMetrologia,
  cambiarCodigoReferencia,
  eliminarReferenciaSinInspecciones,
  existeReferenciaPorCodigo,
  crearReferencia,
  crearVersion,
  crearCota,
  insertarSeguimiento,
  listarReferenciasConVersionActiva,
  buscarIdReferenciaPorCodigo,
  buscarReferenciaConCreador,
  buscarVersionActiva,
  buscarVersionActivaMasReciente,
  retirarOtrasVersionesActivas,
  actualizarArchivoVersion,
  listarVersiones,
  listarCotas,
  listarInspecciones,
  listarSeguimientoSinInspeccion,
  marcarVersionObsoleta,
  crearInspeccion,
  editarObservacionInspeccion,
  listarHistorialObservacion,
  buscarCotaPorId,
  crearMedidaDetalle,
  actualizarCota,
  eliminarCota,
  contarMedidasDeCota,
  buscarInspeccionConCreador,
  listarMedidasDeInspeccion,
  listarMedidasDeReferencia,
};
