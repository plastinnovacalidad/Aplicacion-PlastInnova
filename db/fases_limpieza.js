// ======================== FASES DE LIMPIEZA DE DATOS (MIGRACIONES #81, #103-#108) ========================
//
// Extraido de db/init.js el 18/12/2026 (Fase 3 de la auditoria: division
// paso 1, sin cambiar comportamiento). Contiene tal cual:
//   - MIGRACION #81: sumarDias81() y programarVerificaciones81().
//   - FASE 1 (#103-#106): limpiezaFase1SqlServer() y limpiezaFase1Sqlite().
//   - FASE 2 (#107-#108): limpiezaFase2SqlServer() y limpiezaFase2Sqlite().
// Vive en db/ a proposito: las rutas __dirname/respaldos y los require
// relativos se resuelven igual que cuando esto estaba dentro de init.js.
const fs = require('fs');
const path = require('path');
const { ahoraISO, normalizarFechaReporte } = require('../utils/fechas');

// MIGRACIÓN #102: nombres viejos -> nombres del ERP (ver
// renombrarReferenciasErp102() en db/init.js). Vive aquí porque la
// MIGRACIÓN #104 también la usa; init.js la importa de este archivo.
// 18/12/2026: antes estaba solo en init.js y la #104 fallaba con
// "RENOMBRES_102 is not defined".
const RENOMBRES_102 = [
  ['SUP/1063BI/AM/AH/MUL', 'SUP/1063IB/AMAH/MUL'],
  ['SUP/1063BI/AM/MO/MUL', 'SUP/1063IB/AMMO/MUL'],
  ['SUP/1063BI/AM/RO/MUL', 'SUP/1063IB/AMRO/MUL'],
  ['SUP/1063BI/AM/RS/MUL', 'SUP/1063IB/AMRS/MUL'],
  ['SUP/1063BI/AM/VE/MUL', 'SUP/1063IB/AMVE/MUL'],
  ['SUP/1063BI/RO/AM/MUL', 'SUP/1063IB/ROAM/MUL'],
  ['SUP/1063BI/RO/MO/MUL', 'SUP/1063IB/ROMO/MUL'],
  ['SUP/1063BI/RO/VE/MUL', 'SUP/1063IB/ROVE/MUL'],
  ['SUP/111/AH/MUL', 'SUP/0111/AH/MUL'],
  ['SUP/111/AM/MUL', 'SUP/0111/AM/MUL'],
  ['SUP/111/AZ/MUL', 'SUP/0111/AZ/MUL'],
  ['SUP/111/BL/MUL', 'SUP/0111/BL/MUL'],
  ['SUP/111/RO/MUL', 'SUP/0111/RO/MUL'],
  ['SUP/111/VE/MUL', 'SUP/0111/VE/MUL'],
];

const DIAS_VERIFICACION_81 = 30;
function sumarDias81(fecha, dias) {
  const [a, m, d] = String(fecha).slice(0, 10).split('-').map(Number);
  const f = new Date(a, m - 1, d + dias);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}
async function programarVerificaciones81(db) {
  try {
    const sncs = await db.all('SELECT id FROM snc WHERE cerrado = 0 AND eliminado = 0 AND verificacion_programada IS NULL');
    let programadas = 0;
    for (const { id } of sncs) {
      const c = await db.get(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN estado = 'Cerrada' THEN 1 ELSE 0 END) AS cerradas, MAX(fecha_compromiso) AS compromiso, MAX(cerrada_en) AS cierre FROM snc_acciones WHERE snc_id = ?", [id]);
      if (!c || !Number(c.total)) continue;
      let fecha = null;
      if (c.compromiso) fecha = sumarDias81(c.compromiso, DIAS_VERIFICACION_81);
      else if (Number(c.cerradas) === Number(c.total) && c.cierre) fecha = sumarDias81(c.cierre, DIAS_VERIFICACION_81);
      if (!fecha) continue;
      await db.run('UPDATE snc SET verificacion_programada = ? WHERE id = ?', [fecha, id]);
      programadas++;
    }
    if (programadas) console.log(`📅 Salidas no conformes: ${programadas} verificación(es) de eficacia programada(s) (MIGRACIÓN #81).`);
  } catch (e) {
    console.error('⚠️ Error programando verificaciones de SNC (MIGRACIÓN #81):', e.message);
  }
}

// MIGRACIÓN #82 (Metrología): columnas con la cota con la que se hizo cada
// medida, y la consulta que llena las que ya existen (solo las vacías).
const COLUMNAS_INSP_82 = [
  ['insp_cota', 'TEXT'],
  ['insp_medida_estandar', 'REAL'],
  ['insp_tolerancia', 'REAL'],
  ['insp_tolerancia_maxima', 'REAL'],
  ['insp_tolerancia_minima', 'REAL'],
];
const SQL_CONGELAR_MEDIDAS_82 = `
  UPDATE moldes_medidas_detalle SET
    insp_cota = (SELECT c.cota FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
    insp_medida_estandar = (SELECT c.medida_estandar FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
    insp_tolerancia = (SELECT c.tolerancia FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
    insp_tolerancia_maxima = (SELECT c.tolerancia_maxima FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id),
    insp_tolerancia_minima = (SELECT c.tolerancia_minima FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id)
  WHERE insp_cota IS NULL
    AND EXISTS (SELECT 1 FROM moldes_cotas c WHERE c.id = moldes_medidas_detalle.cota_id)`;

// ======================== FASE 1: LIMPIEZA DE DATOS (#103-#106) ========================
// 17/12/2026 — auditoría de la base de datos. Se probó primero en la copia de
// prueba del puerto 3002 (SQL Server, ensayo_calidad) y luego se aplicó a
// SQLite (la app normal). Son limpiezas idempotentes: si ya están hechas no
// vuelven a cambiar nada.
const { CORRECCIONES: CORRECCIONES_FECHAS_GARANTIAS } = require('../scripts/corregir_fechas_garantias');

function fechaDmyAIso(texto) {
  const m = String(texto || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

async function limpiezaFase1SqlServer(db) {
  // MIGRACIÓN #103: referencias_pt tiene cada referencia repetida ~21 veces
  // (54.310 filas para 2.483 referencias). Se deja una sola fila por
  // referencia; todas las copias de una misma referencia son idénticas.
  // 18/12/2026: referencias_pt se borró en la MIGRACIÓN #110; si ya no
  // existe, no hay nada que deduplicar.
  try {
    const hayPt = await db.get("SELECT OBJECT_ID('calidad.referencias_pt', 'U') AS id");
    if (hayPt && hayPt.id != null) await db.transaccion(async () => {
      const antes = await db.get(`SELECT COUNT(*) AS filas, COUNT(DISTINCT referencia) AS refs,
        COUNT(DISTINCT CASE WHEN tipo_circuito IS NOT NULL AND LTRIM(RTRIM(tipo_circuito)) <> '' AND tipo_circuito NOT LIKE '#%' THEN referencia END) AS con_tipo
        FROM calidad.referencias_pt`);
      if (!antes || antes.filas <= antes.refs) return; // ya está deduplicada
      await db.run(`DELETE FROM calidad.referencias_pt
        WHERE id NOT IN (SELECT MIN(id) FROM calidad.referencias_pt GROUP BY referencia)`);
      const despues = await db.get(`SELECT COUNT(*) AS filas, COUNT(DISTINCT referencia) AS refs,
        COUNT(DISTINCT CASE WHEN tipo_circuito IS NOT NULL AND LTRIM(RTRIM(tipo_circuito)) <> '' AND tipo_circuito NOT LIKE '#%' THEN referencia END) AS con_tipo
        FROM calidad.referencias_pt`);
      if (despues.filas !== antes.refs || despues.refs !== antes.refs || despues.con_tipo !== antes.con_tipo) {
        throw new Error(`la verificación no cuadra (antes: ${JSON.stringify(antes)}; después: ${JSON.stringify(despues)})`);
      }
      console.log(`🧹 referencias_pt deduplicada (MIGRACIÓN #103): ${antes.filas} → ${despues.filas} filas (${despues.refs} referencias, ${despues.con_tipo} con tipo válido).`);
    });
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #103 (referencias_pt) en SQL Server:', e.message);
  }

  // MIGRACIÓN #104: iso_referencias_antes_92 es el respaldo que dejó la
  // MIGRACIÓN #92 al unir las referencias de muestreo en maestro_items. Ya
  // no se usa (la #102 solo la consulta si todavía hay nombres viejos por
  // renombrar). Se archiva a un JSON en db/respaldos/archivo/ y se quita de
  // la base.
  try {
    const existe = await db.get(`SELECT OBJECT_ID('calidad.iso_referencias_antes_92', 'U') AS id`);
    if (existe && existe.id != null) {
      const pendientes102 = await db.get(
        `SELECT COUNT(*) AS n FROM calidad.referencias WHERE codigo_base IN (${RENOMBRES_102.map(() => '?').join(',')})`,
        RENOMBRES_102.map(r => r[0]));
      if (pendientes102 && pendientes102.n > 0) {
        console.warn('⚠️ MIGRACIÓN #104 en espera: la MIGRACIÓN #102 todavía tiene referencias por renombrar.');
      } else {
        const filas = await db.all('SELECT * FROM calidad.iso_referencias_antes_92');
        const carpeta = path.join(__dirname, 'respaldos', 'archivo');
        fs.mkdirSync(carpeta, { recursive: true });
        const archivo = path.join(carpeta, `iso_referencias_antes_92_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`);
        fs.writeFileSync(archivo, JSON.stringify(filas));
        const leido = JSON.parse(fs.readFileSync(archivo, 'utf8'));
        if (leido.length !== filas.length) throw new Error('el archivo de respaldo no coincide con la tabla');
        // En SQL Server quedó una llave foránea vieja (de 02_relaciones.sql)
        // que siguió a la tabla cuando la #92 la renombró: iso_lotes.referencia
        // -> iso_referencias_antes_92.nombre. En SQLite esa llave ya no existe
        // (la app valida la referencia contra maestro_items en data/iso2859.js).
        // Se quita la llave obsoleta antes de borrar la tabla; si hubiera
        // cualquier otra llave hacia la tabla, no se borra nada y se avisa.
        const fks = await db.all(`SELECT fk.name AS nombre, OBJECT_NAME(fk.parent_object_id) AS tabla
          FROM sys.foreign_keys fk
          WHERE fk.referenced_object_id = OBJECT_ID('calidad.iso_referencias_antes_92')`);
        const ajenas = fks.filter(f => f.tabla !== 'iso_lotes');
        if (ajenas.length) {
          console.warn(`⚠️ MIGRACIÓN #104 en espera: otras tablas tienen llave hacia iso_referencias_antes_92 (${ajenas.map(f => `${f.tabla}.${f.nombre}`).join(', ')}).`);
        } else {
          const quitarFk = fks.map(f => `ALTER TABLE calidad.iso_lotes DROP CONSTRAINT [${String(f.nombre).replace(/]/g, ']]')}];`).join('\n');
          await db.exec(`BEGIN TRY
            BEGIN TRANSACTION;
            ${quitarFk}
            DROP TABLE calidad.iso_referencias_antes_92;
            COMMIT TRANSACTION;
          END TRY
          BEGIN CATCH
            IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
            THROW;
          END CATCH;`);
          console.log(`🗄️ iso_referencias_antes_92 archivada (${filas.length} filas → ${archivo}) y quitada de la base (MIGRACIÓN #104).${fks.length ? ` Se quitó la llave foránea obsoleta ${fks.map(f => f.nombre).join(', ')} de iso_lotes.` : ''}`);
        }
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #104 (iso_referencias_antes_92) en SQL Server:', e.message);
  }

  // MIGRACIÓN #105: fechas mal escritas en garantías (el mismo mapa aprobado
  // que usa scripts/corregir_fechas_garantias.js). En SQL Server esas
  // columnas son de tipo date: lo ilegible quedó en NULL y "12/06/2029"
  // quedó como 2029-06-12. Solo se corrige si la fila sigue así.
  try {
    let corregidas = 0;
    await db.transaccion(async () => {
      for (const [id, campo, mala, buena] of CORRECCIONES_FECHAS_GARANTIAS) {
        if (!['fecha_reporte', 'fecha_revision'].includes(campo)) throw new Error('Campo no permitido: ' + campo);
        const iso = campo === 'fecha_reporte' ? buena : fechaDmyAIso(buena);
        if (!iso) throw new Error('Fecha de corrección ilegible: ' + buena);
        const fila = await db.get(`SELECT id, no_garantia, CONVERT(varchar(10), ${campo}, 126) AS valor FROM calidad.garantias WHERE id = ?`, [id]);
        if (!fila) continue;
        const valor = fila.valor == null ? null : String(fila.valor);
        const sigueMala = campo === 'fecha_reporte' ? valor === null : (valor === null || valor >= '2029-01-01');
        if (!sigueMala) continue;
        await db.run(`UPDATE calidad.garantias SET ${campo} = ? WHERE id = ?`, [iso, id]);
        const nombreCampo = campo === 'fecha_reporte' ? 'Fecha de reporte' : 'Fecha de revisión';
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
           VALUES ('Garantías', 'garantias', ?, 'Edición', ?, NULL, ?, ?)`,
          [fila.no_garantia || String(id), `${nombreCampo} del registro ${id}${fila.no_garantia ? ` (${fila.no_garantia})` : ''} corregida: "${mala}" → "${buena}" (fecha mal escrita, aprobado por Julio).`, 'Sistema (MIGRACIÓN #105)', new Date().toISOString()]);
        corregidas++;
      }
    });
    if (corregidas) console.log(`📅 Fechas de garantías corregidas (MIGRACIÓN #105): ${corregidas}.`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #105 (fechas de garantías) en SQL Server:', e.message);
  }

  // MIGRACIÓN #106: 18 registros viejos de whatsapp_registros apuntan a
  // áreas que ya no existen (area_id 1 y 2; iso_areas empieza en 10). Se
  // conserva area_nombre y se deja area_id en NULL.
  try {
    const r = await db.run(`UPDATE calidad.whatsapp_registros SET area_id = NULL
      WHERE area_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM calidad.iso_areas a WHERE a.id = whatsapp_registros.area_id)`);
    if (r && r.changes) console.log(`🧹 whatsapp_registros: ${r.changes} registro(s) sin área válida quedaron con area_id NULL (MIGRACIÓN #106).`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #106 (whatsapp_registros) en SQL Server:', e.message);
  }
}

async function limpiezaFase1Sqlite(db, hacerRespaldo = true) {
  // ¿Hay algo pendiente? Si no, no se hace copia ni se toca nada.
  const hayTrabajo = async () => {
    // referencias_pt se borró en la MIGRACIÓN #110.
    const hayPt = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'referencias_pt'");
    const dup = hayPt ? await db.get('SELECT COUNT(*) AS filas, COUNT(DISTINCT referencia) AS refs FROM referencias_pt') : null;
    if (dup && dup.filas > dup.refs) return true;
    const iso = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'iso_referencias_antes_92'");
    if (iso) return true;
    const malas = [...new Set(CORRECCIONES_FECHAS_GARANTIAS.map(c => c[2]))];
    const ph = malas.map(() => '?').join(',');
    const fechas = await db.get(`SELECT COUNT(*) AS n FROM garantias
      WHERE fecha_reporte IN (${ph}) OR fecha_revision IN (${ph})`, [...malas, ...malas]);
    if (fechas && fechas.n > 0) return true;
    const huerf = await db.get(`SELECT COUNT(*) AS n FROM whatsapp_registros
      WHERE area_id IS NOT NULL AND area_id NOT IN (SELECT id FROM iso_areas)`);
    return !!(huerf && huerf.n > 0);
  };

  try {
    if (!(await hayTrabajo())) return;
    if (hacerRespaldo) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const copia = path.join(carpetaRespaldos, `antes_fase1_sqlite_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [copia]);
      console.log('💾 Respaldo antes de la Fase 1 (SQLite): ' + copia);
    }
  } catch (e) {
    console.error('⚠️ No se pudo hacer el respaldo de la Fase 1 (SQLite). No se cambió nada:', e.message);
    return;
  }

  // MIGRACIÓN #103: referencias_pt tiene cada referencia repetida ~21 veces
  // (54.310 filas para 2.512 referencias). Se deja una sola fila por
  // referencia; todas las copias de una misma referencia son idénticas.
  try {
    const hayPt = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'referencias_pt'");
    const antes = hayPt ? await db.get(`SELECT COUNT(*) AS filas, COUNT(DISTINCT referencia) AS refs,
      COUNT(DISTINCT CASE WHEN tipo_circuito IS NOT NULL AND TRIM(tipo_circuito) <> '' AND tipo_circuito NOT LIKE '#%' THEN referencia END) AS con_tipo
      FROM referencias_pt`) : null;
    if (antes && antes.filas > antes.refs) {
      await db.exec('BEGIN IMMEDIATE');
      try {
        await db.run(`DELETE FROM referencias_pt
          WHERE id NOT IN (SELECT MIN(id) FROM referencias_pt GROUP BY referencia)`);
        const despues = await db.get(`SELECT COUNT(*) AS filas, COUNT(DISTINCT referencia) AS refs,
          COUNT(DISTINCT CASE WHEN tipo_circuito IS NOT NULL AND TRIM(tipo_circuito) <> '' AND tipo_circuito NOT LIKE '#%' THEN referencia END) AS con_tipo
          FROM referencias_pt`);
        if (despues.filas !== antes.refs || despues.refs !== antes.refs || despues.con_tipo !== antes.con_tipo) {
          throw new Error(`la verificación no cuadra (antes: ${JSON.stringify(antes)}; después: ${JSON.stringify(despues)})`);
        }
        await db.exec('COMMIT');
        console.log(`🧹 referencias_pt deduplicada (MIGRACIÓN #103): ${antes.filas} → ${despues.filas} filas (${despues.refs} referencias, ${despues.con_tipo} con tipo válido).`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #103 (referencias_pt) en SQLite:', e.message);
  }

  // MIGRACIÓN #104: iso_referencias_antes_92 es el respaldo que dejó la
  // MIGRACIÓN #92 al unir las referencias de muestreo en maestro_items. Ya
  // no se usa (la #102 solo la consulta si todavía hay nombres viejos por
  // renombrar). Se archiva a un JSON en db/respaldos/archivo/ y se quita de
  // la base. En SQLite ninguna tabla tiene llave foránea hacia ella.
  try {
    const existe = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'iso_referencias_antes_92'");
    if (existe) {
      const pendientes102 = await db.get(
        `SELECT COUNT(*) AS n FROM referencias WHERE codigo_base IN (${RENOMBRES_102.map(() => '?').join(',')})`,
        RENOMBRES_102.map(r => r[0]));
      if (pendientes102 && pendientes102.n > 0) {
        console.warn('⚠️ MIGRACIÓN #104 en espera: la MIGRACIÓN #102 todavía tiene referencias por renombrar.');
      } else {
        const filas = await db.all('SELECT * FROM iso_referencias_antes_92');
        const carpeta = path.join(__dirname, 'respaldos', 'archivo');
        fs.mkdirSync(carpeta, { recursive: true });
        const archivo = path.join(carpeta, `iso_referencias_antes_92_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`);
        fs.writeFileSync(archivo, JSON.stringify(filas));
        const leido = JSON.parse(fs.readFileSync(archivo, 'utf8'));
        if (leido.length !== filas.length) throw new Error('el archivo de respaldo no coincide con la tabla');
        await db.exec('DROP TABLE iso_referencias_antes_92');
        console.log(`🗄️ iso_referencias_antes_92 archivada (${filas.length} filas → ${archivo}) y quitada de la base (MIGRACIÓN #104).`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #104 (iso_referencias_antes_92) en SQLite:', e.message);
  }

  // MIGRACIÓN #105: fechas mal escritas en garantías (el mismo mapa aprobado
  // que usa scripts/corregir_fechas_garantias.js). Solo se corrige si la fila
  // todavía tiene exactamente la fecha mala; cada cambio queda en la
  // auditoría. En SQLite las fechas son texto, así que se comparan tal cual.
  try {
    let corregidas = 0;
    await db.exec('BEGIN IMMEDIATE');
    try {
      for (const [id, campo, mala, buena] of CORRECCIONES_FECHAS_GARANTIAS) {
        if (!['fecha_reporte', 'fecha_revision'].includes(campo)) throw new Error('Campo no permitido: ' + campo);
        const fila = await db.get(`SELECT id, no_garantia, ${campo} AS valor FROM garantias WHERE id = ?`, [id]);
        if (!fila) continue;
        if (String(fila.valor == null ? '' : fila.valor) !== mala) continue;
        await db.run(`UPDATE garantias SET ${campo} = ? WHERE id = ?`, [buena, id]);
        const nombreCampo = campo === 'fecha_reporte' ? 'Fecha de reporte' : 'Fecha de revisión';
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
           VALUES ('Garantías', 'garantias', ?, 'Edición', ?, NULL, ?, ?)`,
          [fila.no_garantia || String(id), `${nombreCampo} del registro ${id}${fila.no_garantia ? ` (${fila.no_garantia})` : ''} corregida: "${mala}" → "${buena}" (fecha mal escrita, aprobado por Julio).`, 'Sistema (MIGRACIÓN #105)', ahoraISO()]);
        corregidas++;
      }
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
    if (corregidas) console.log(`📅 Fechas de garantías corregidas (MIGRACIÓN #105): ${corregidas}.`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #105 (fechas de garantías) en SQLite:', e.message);
  }

  // MIGRACIÓN #106: 18 registros viejos de whatsapp_registros apuntan a
  // áreas que ya no existen (area_id 1 y 2; iso_areas empieza en 10). Se
  // conserva area_nombre y se deja area_id en NULL.
  try {
    const r = await db.run(`UPDATE whatsapp_registros SET area_id = NULL
      WHERE area_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM iso_areas a WHERE a.id = whatsapp_registros.area_id)`);
    if (r && r.changes) console.log(`🧹 whatsapp_registros: ${r.changes} registro(s) sin área válida quedaron con area_id NULL (MIGRACIÓN #106).`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #106 (whatsapp_registros) en SQLite:', e.message);
  }
}

// ======================== FASE 2: DATOS Y RENDIMIENTO (#107-#108) ========================
// 17/12/2026 — auditoría de la base de datos.
//   #107: garantias.fecha_reporte_iso (fecha de reporte normalizada AAAA-MM-DD
//         en índice, para no parsear texto libre en cada consulta).
//   #108: registro_cambios.fecha uniforme en UTC ISO (SQLite tenía 172 filas
//         viejas en hora local de Colombia sin "Z").
//   Estadísticas: ANALYZE en SQLite la primera vez / UPDATE STATISTICS en SQL Server.
async function limpiezaFase2SqlServer(db) {
  // MIGRACIÓN #107: columna fecha_reporte_iso + índice y relleno desde
  // fecha_reporte (que en SQL Server ya es DATE; se descartan años < 2020,
  // igual que el normalizador de la app).
  try {
    const col = await db.get("SELECT COL_LENGTH('calidad.garantias', 'fecha_reporte_iso') AS n");
    if (!col || col.n == null) {
      await db.exec('ALTER TABLE calidad.garantias ADD fecha_reporte_iso DATE NULL;');
      console.log('➕ Columna fecha_reporte_iso agregada a garantias en SQL Server (MIGRACIÓN #107).');
    }
    const ix = await db.get(`SELECT 1 AS si FROM sys.indexes
      WHERE name = 'idx_garantias_fecha_reporte_iso' AND object_id = OBJECT_ID('calidad.garantias')`);
    if (!ix) {
      await db.exec('CREATE INDEX idx_garantias_fecha_reporte_iso ON calidad.garantias(fecha_reporte_iso);');
      console.log('➕ Índice idx_garantias_fecha_reporte_iso creado en SQL Server (MIGRACIÓN #107).');
    }
    // Recalcula donde fecha_reporte_iso no coincide con fecha_reporte (no solo
    // los NULL): así una corrección posterior de fecha_reporte no deja el
    // valor normalizado viejo. En reposo no toca ninguna fila.
    const r = await db.run(`UPDATE g SET fecha_reporte_iso = v.fecha_ok
      FROM calidad.garantias g
      CROSS APPLY (SELECT CASE WHEN g.fecha_reporte IS NOT NULL AND YEAR(g.fecha_reporte) >= 2020 THEN g.fecha_reporte ELSE NULL END AS fecha_ok) v
      WHERE g.fecha_reporte_iso <> v.fecha_ok
         OR (g.fecha_reporte_iso IS NULL AND v.fecha_ok IS NOT NULL)
         OR (g.fecha_reporte_iso IS NOT NULL AND v.fecha_ok IS NULL)`);
    if (r && r.changes) console.log(`📅 fecha_reporte_iso completada en ${r.changes} garantía(s) en SQL Server (MIGRACIÓN #107).`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #107 (fecha_reporte_iso) en SQL Server:', e.message);
  }

  // FASE 2: estadísticas al día para el optimizador (las tablas son pequeñas).
  try {
    const tablas = ['garantias', 'registro_cambios', 'maestro_items'];
    const listas = [];
    for (const t of tablas) {
      try {
        await db.exec(`UPDATE STATISTICS calidad.${t} WITH FULLSCAN`);
        listas.push(t);
      } catch (e) {
        console.error(`⚠️ No se pudieron actualizar las estadísticas de calidad.${t}:`, e.message);
      }
    }
    if (listas.length) console.log(`📊 Estadísticas de SQL Server actualizadas: ${listas.join(', ')}.`);
  } catch (e) {
    console.error('⚠️ Error actualizando estadísticas en SQL Server (Fase 2):', e.message);
  }
}

async function limpiezaFase2Sqlite(db) {
  // MIGRACIÓN #107: columna fecha_reporte_iso + índice y relleno desde
  // fecha_reporte (texto libre D/M/AAAA o AAAA-MM-DD; las fechas que no se
  // pueden leer quedan en NULL y los consumidores mantienen su respaldo actual).
  try {
    const cols = await db.all('PRAGMA table_info(garantias)');
    if (!cols.some(c => c.name === 'fecha_reporte_iso')) {
      await db.exec('ALTER TABLE garantias ADD COLUMN fecha_reporte_iso TEXT');
      console.log('➕ Columna fecha_reporte_iso agregada a garantias (MIGRACIÓN #107).');
    }
    // Recalcula donde fecha_reporte_iso no coincide con fecha_reporte (no solo
    // los NULL): así una corrección posterior de fecha_reporte (p. ej. el
    // script de corrección de fechas) no deja el valor normalizado viejo.
    // Las que no se pueden leer quedan en NULL. En reposo no toca ninguna fila.
    const todas = await db.all('SELECT id, fecha_reporte, fecha_reporte_iso FROM garantias');
    const porCorregir = todas.filter(g => {
      const iso = normalizarFechaReporte(g.fecha_reporte) || null;
      return iso !== (g.fecha_reporte_iso || null);
    });
    if (porCorregir.length) {
      await db.exec('BEGIN IMMEDIATE');
      try {
        for (const g of porCorregir) {
          const iso = normalizarFechaReporte(g.fecha_reporte) || null;
          await db.run('UPDATE garantias SET fecha_reporte_iso = ? WHERE id = ?', [iso, g.id]);
        }
        await db.exec('COMMIT');
        console.log(`📅 fecha_reporte_iso completada en ${porCorregir.length} garantía(s) (MIGRACIÓN #107).`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    }
    await db.exec('CREATE INDEX IF NOT EXISTS idx_garantias_fecha_reporte_iso ON garantias(fecha_reporte_iso)');
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #107 (fecha_reporte_iso) en SQLite:', e.message);
  }

  // MIGRACIÓN #108: registro_cambios.fecha uniforme en UTC ISO. Las filas
  // viejas guardadas como hora local de Colombia (AAAA-MM-DD HH:MM:SS, sin Z)
  // se pasan a UTC ISO sumando 5 horas (Colombia no tiene horario de verano);
  // las que ya terminan en Z no se tocan. Los escritos nuevos usan ahoraISO().
  try {
    const filas = await db.all(
      "SELECT id, fecha FROM registro_cambios WHERE fecha IS NOT NULL AND TRIM(fecha) <> '' AND fecha NOT LIKE '%Z'");
    let convertidas = 0, raras = 0;
    if (filas.length) {
      await db.exec('BEGIN IMMEDIATE');
      try {
        for (const f of filas) {
          const s = String(f.fecha).trim();
          const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
          if (!m) { raras++; continue; }
          const ms = Number((m[7] || '').padEnd(3, '0') || 0);
          const utc = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms) + 5 * 3600000);
          if (isNaN(utc.getTime())) { raras++; continue; }
          await db.run('UPDATE registro_cambios SET fecha = ? WHERE id = ?', [utc.toISOString(), f.id]);
          convertidas++;
        }
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    }
    if (convertidas) console.log(`🕒 registro_cambios: ${convertidas} fecha(s) heredada(s) normalizadas a UTC ISO (MIGRACIÓN #108).`);
    if (raras) console.warn(`⚠️ MIGRACIÓN #108: ${raras} fecha(s) de registro_cambios con formato no reconocido; no se tocaron.`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #108 (registro_cambios.fecha) en SQLite:', e.message);
  }

  // FASE 2: estadísticas para el optimizador de SQLite. ANALYZE se corre una
  // sola vez (cuando todavía no existe sqlite_stat1); después PRAGMA optimize
  // en cada arranque mantiene lo necesario.
  try {
    const hayStats = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'");
    if (!hayStats) {
      await db.exec('ANALYZE');
      console.log('📊 Estadísticas de SQLite calculadas por primera vez (ANALYZE, Fase 2).');
    }
  } catch (e) {
    console.error('⚠️ Error calculando estadísticas en SQLite (Fase 2):', e.message);
  }
}

module.exports = {
  sumarDias81, programarVerificaciones81, fechaDmyAIso,
  COLUMNAS_INSP_82, SQL_CONGELAR_MEDIDAS_82,
  limpiezaFase1SqlServer, limpiezaFase1Sqlite,
  limpiezaFase2SqlServer, limpiezaFase2Sqlite,
  RENOMBRES_102,
};
