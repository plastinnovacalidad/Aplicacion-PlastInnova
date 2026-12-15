const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const { DB_PATH, SALT_ROUNDS, EVIDENCIAS_DIR, OBSOLETAS_DIR } = require('../settings/paths');
const { PERMISOS_DISPONIBLES } = require('../settings/permisos');
const { ahoraISO } = require('../utils/fechas');
const { setDb, getDb, motorBd } = require('./connection');
const { recargarPermisos } = require('../middleware/auth');
const { importarCsvMetrologia } = require('../data/metrologia');
// Solo se usa para sembrar whatsapp_numeros una sola vez (MIGRACIÓN #13) con
// los valores que ya estaban en uso — de ahí en adelante, esos números se
// leen y administran desde la tabla, no desde aquí.
const configWhatsapp = require('../settings/config_whatsapp');
const { PERMISOS_BOT_DISPONIBLES } = require('../settings/permisosBot');

// Un hash de bcrypt siempre tiene este formato ($2a$/$2b$/$2y$ + costo +
// 53 caracteres); una contraseña en texto plano nunca lo tiene. Con esto
// se puede saber, sin guardar nada aparte, cuáles usuarios todavía tienen
// la contraseña vieja sin encriptar.
function esHashBcrypt(valor) {
  return typeof valor === 'string' && /^\$2[aby]\$\d{2}\$.{53}$/.test(valor);
}

// Migración de contraseñas en texto plano a bcrypt. Es transparente para
// los usuarios: cada quien sigue entrando con la misma contraseña de
// siempre, solo que a partir de aquí queda guardada encriptada en la base
// de datos en vez de en texto plano. Se puede correr tantas veces como se
// quiera (cada arranque del servidor) sin problema: a la segunda vez ya no
// encuentra ninguna contraseña sin encriptar y no hace nada.
async function migrarContrasenasAntiguas() {
  const db = getDb();
  try {
    const usuarios = await db.all('SELECT id, contrasena FROM usuarios');
    const pendientes = usuarios.filter(u => !esHashBcrypt(u.contrasena));
    if (pendientes.length === 0) return;

    for (const u of pendientes) {
      const hash = await bcrypt.hash(u.contrasena, SALT_ROUNDS);
      await db.run('UPDATE usuarios SET contrasena = ? WHERE id = ?', [hash, u.id]);
    }
    console.log(`🔒 ${pendientes.length} contraseña(s) migrada(s) a bcrypt.`);
  } catch (e) {
    console.error('⚠️ Error migrando contraseñas a bcrypt:', e.message);
  }
}

// ======================== BASE DE DATOS ========================
//
// HISTORIAL DE MIGRACIONES
// -------------------------------------------------------------------------
// Este proyecto no usa un framework formal de migraciones (como Knex o
// Sequelize); en su lugar, cada cambio de esquema posterior a la creación
// original de una tabla se aplica aquí mismo, justo después del bloque
// `CREATE TABLE IF NOT EXISTS`, como un `ALTER TABLE` (o script equivalente)
// envuelto en un try/catch que ignora el error "duplicate column name" /
// detecta con PRAGMA table_info si la columna ya existe. Esto hace que
// `inicializarBaseDatos()` sea segura de correr en cada arranque del
// servidor: en una base de datos nueva las tablas ya nacen con la columna
// (por el CREATE TABLE) y el ALTER falla silenciosamente; en una base de
// datos existente que todavía no tiene la columna, el ALTER la agrega una
// sola vez y en los arranques siguientes vuelve a fallar silenciosamente
// porque ya existe.
//
// Migraciones aplicadas hasta ahora (ver cada bloque "MIGRACIÓN #N" más
// abajo para el detalle):
//   #1 - moldes_medidas_detalle: agrega columna imagen_evidencia
//   #2 - usuarios: agrega columna created_at
//   #3 - seguimiento_cambios: elimina columna obsoleta codigo_base y agrega
//        referencia_id / motivo (recreando la tabla, porque SQLite no
//        soporta DROP COLUMN en las versiones usadas por este proyecto)
//   #4 - versiones: agrega columna necesita_prueba
//   #5 - permisos: elimina los códigos obsoletos metrologia.crear,
//        metrologia.editar y metrologia.medir (y sus asignaciones a roles)
//   #6 - iso_lotes: agrega el estado 'Cerrado_sin_auditoria' y las columnas
//        cierre_tipo/cierre_motivo/cerrado_por/fecha_cierre (recreando la
//        tabla, porque SQLite no soporta modificar un CHECK con ALTER TABLE)
//   #7 - garantias_tipificacion_problemas: tabla nueva con el catálogo de
//        causales de garantía (antes solo existían como texto libre); se
//        siembra una sola vez con los valores "G## - DESCRIPCIÓN" que ya
//        estaban en uso en la tabla garantias, para no perder el historial
//   #8 - registro_cambios: bitácora única de cambios para todo el sistema
//        (reemplaza la necesidad de crear una tabla de historial nueva por
//        cada módulo); se siembra una sola vez copiando lo que ya existía
//        en seguimiento_cambios, moldes_seguimiento_cambios e
//        iso_historial_planes, para que el registro global no arranque vacío
//   #9 - elimina seguimiento_cambios, moldes_seguimiento_cambios e
//        iso_historial_planes (ya copiadas a registro_cambios en la #8):
//        de ahí en adelante ese es el único lugar donde se guarda y se lee
//        el historial de cambios, para que no queden dos tablas con la
//        misma información
//   #10 - iso_lotes: agrega el estado 'Reclasificado' (recreando la tabla,
//        misma razón que la #6: SQLite no soporta modificar un CHECK con
//        ALTER TABLE). Es la disposición manual que puede darle Calidad a
//        un lote que salió Rechazado en la Auditoría Final, cuando se
//        decide usarlo en otra referencia o con otro fin en vez de
//        desecharlo — no cambia el veredicto estadístico ya calculado
//        (eso queda igual, para no perder el historial real de la
//        auditoría), solo el destino final que se le dio al lote.
//   #11 - iso_muestreos: agrega piezas_reclasificadas y piezas_reparadas
//        (columnas simples, ALTER TABLE normal). En un muestreo "En
//        Proceso", qué se hizo con las piezas defectuosas encontradas
//        (separarlas para otro uso, o repararlas) es un dato aparte de la
//        decisión sobre la máquina (Seguir/Alerta/Parar).
//   #12 - iso_lotes: agrega el estado 'Reparacion' (recreando la tabla,
//        misma razón que la #6/#10). Es la otra disposición manual para un
//        lote Rechazado, junto con 'Reclasificado'.
//   #13 - whatsapp_numeros: tabla nueva para administrar desde una pantalla
//        (en vez de solo desde el .env) quiénes están autorizados a usar el
//        bot y quién es el/los administrador(es) que reciben resúmenes y
//        alertas. Se siembra una sola vez con los números que ya estaban
//        configurados (WHATSAPP_NUMEROS/WHATSAPP_ADMIN_NUMERO), para que el
//        bot siga funcionando igual sin que nadie tenga que volver a
//        escribirlos.
//   #14 - whatsapp_alertas_config: tabla nueva con un interruptor
//        activo/inactivo (y, para la de pico de garantías, un umbral y una
//        ventana de días) por cada tipo de alerta de calidad que manda el
//        bot de WhatsApp. Se siembra una sola vez con todas las alertas
//        activas y el umbral de garantías en 10 por semana.
//   #15 - whatsapp_alertas_enviadas: tabla nueva para no mandar la misma
//        alerta de "pico de garantías" o el mismo resumen periódico dos
//        veces (por ejemplo, si el servidor se reinicia justo en el minuto
//        en que tocaba enviarlo).
//   #16 - whatsapp_numero_permisos: tabla nueva (numero_id, permiso) para
//        decidir, número por número, qué comandos puede usar cada quien
//        (ver settings/permisosBot.js) — antes cualquier número marcado
//        como administrador (es_admin) podía usar TODOS los comandos de
//        calidad, y cualquier número autorizado podía marcar entrada/salida
//        sin distinción. Se siembra una sola vez para que nadie pierda
//        acceso al pasar por esta migración: todo número activo recibe
//        'registro_entrada' (lo único que todos podían hacer antes), y
//        cada número que ya era es_admin=1 recibe además el resto de
//        permisos de calidad, para que siga pudiendo hacer todo lo que ya
//        venía haciendo.
//   #17 - whatsapp_alertas_config: agrega la fila 'lote_tratamiento_aplicado'
//        (INSERT OR IGNORE sobre la tabla que ya existe desde la #14, no la
//        vuelve a crear). Es un tipo de alerta nuevo: cuando Calidad decide
//        Reclasificar o Reparar un lote que había salido Rechazado, se
//        manda un aviso aparte con el tratamiento y el motivo — antes solo
//        se avisaba que el lote había sido rechazado, sin decir después qué
//        se hizo con él.
//   #18 - tablas nuevas del módulo "Valores y Cableado" (Electrónica):
//        elec_mediciones, elec_rangos_revision, elec_config_cableado (las
//        3 enganchadas a versiones.id — sin catálogo de referencia/color/
//        versión aparte, porque ese ya es el mismo de Circuitos SMD) y
//        elec_fotos_cableado (catálogo de fotos por forma de cableado,
//        compartida entre varias referencias). Los datos existentes se
//        cargan aparte con scripts/migrar_valores_cableado.js, no aquí.
//   #19 - elec_config_cableado: agrega columna no_aplica_medias. Algunas
//        referencias no manejan valores de "Medias (Bajas)" por diseño
//        (solo Altas) — antes eso se contaba como "faltante" en la alerta
//        de Valores y Cableado sin serlo. Se marca a mano por versión desde
//        "Editar Referencia".
//   #23 - referencias: agrega columnas activa/eliminado_por/eliminado_en
//        (borrado suave). Julio pidió una forma de "borrar" una referencia
//        de Electrónica sin romper el historial ni los reportes viejos que
//        la mencionan (Calidad, ISO 2859, Producción) — así que en vez de
//        un DELETE de verdad, la referencia se marca como inactiva: deja de
//        aparecer en /api/referencias (listas y buscadores del día a día) y
//        las rutas para modificarla/crearle versión quedan bloqueadas hasta
//        restaurarla, pero la fila, sus versiones, sus fotos y su historial
//        en registro_cambios siguen intactos. Mismo patrón que ya usa el
//        resto del módulo (nunca borrar de verdad, siempre archivar/loguear).
//   #24 - iso_muestreos: agrega piezas_rechazadas. Completa el trío
//        reclasificadas/reparadas/rechazadas para "qué se hizo con las
//        piezas defectuosas" en un muestreo En Proceso; las 3 deben sumar
//        el total de hallazgos (validado en frontend y backend).
//   #25 - trazabilidad_problemas / trazabilidad_anexos: tablas nuevas para
//        el módulo de trazabilidad de soluciones del tablero de Producción
//        (causa raíz, solución, responsable y estado de los problemas que
//        salen en el ranking de referencias y en motivos de rechazo, con
//        anexos/notas de seguimiento a lo largo del tiempo).
//   #26 - trazabilidad_causas / trazabilidad_medidas: reemplazan el campo
//        único de causa raíz y el de solución de trazabilidad_problemas
//        por listas (varias causas raíz, varias medidas/intentos de
//        solución con su propio estado). trazabilidad_anexos queda sin
//        usarse desde el código nuevo. El estado general del caso ahora se
//        calcula solo a partir del estado de sus medidas.
//   #27 - trazabilidad_causas / trazabilidad_medidas: agrega
//        responsable_id/responsable_nombre a cada una (elegido de la lista
//        de usuarios). Ya no existe un "responsable" a nivel de todo el
//        problema -- la columna `responsable` de trazabilidad_problemas
//        queda sin usarse desde el código nuevo.
//   #28 - trazabilidad_medidas: agrega causa_id (nullable), para que cada
//        medida quede ligada a la causa raíz específica que busca resolver,
//        en vez de ser una lista aparte sin relación. Las columnas
//        responsable_id/responsable_nombre de la #27 siguen existiendo pero
//        dejan de elegirse a mano: ahora se llenan solas con quien esté
//        registrando la causa/medida (ya no hay selector de responsable).
//   #29 - trazabilidad_catalogo_causas / trazabilidad_catalogo_medidas:
//        tablas nuevas para el catálogo de "causas raíz posibles" y, dentro
//        de cada una, sus "medidas posibles" (p.ej. la causa "Molde
//        desgastado" trae ya sus propias medidas sugeridas). Se administra
//        en la pestaña Catálogos de Gestión; al registrar un caso real se
//        elige de aquí o se escribe "Otra" (que se agrega sola al catálogo
//        para la próxima vez -- ver obtenerOCrearCausaCatalogo/
//        obtenerOCrearMedidaCatalogo en data/trazabilidadCatalogo.js).
//   #30 - trazabilidad_causas: agrega causa_catalogo_id (nullable) -- para
//        cada causa ya registrada en un caso real, a cuál causa del
//        catálogo (#29) corresponde. Así, al agregar una medida para esa
//        causa, se sabe qué medidas del catálogo sugerirle (las ligadas a
//        esa misma causa_catalogo_id). Nullable porque una causa registrada
//        antes de esta migración no tiene con qué relacionarse.
//   #31 - trazabilidad_medidas: borra (no desactiva) las medidas con
//        causa_id NULL que hayan quedado de antes de la #28 -- Julio pidió
//        quitar del todo esa situación ("medidas sueltas") en vez de seguir
//        mostrándolas aparte en el frontend, ya que no había datos reales
//        que le preocuparan. Recalcula el estado de cada caso afectado.
//        Solo puede borrar algo la primera vez que corre.
//   #97 - valores_muestreo_lotes: tabla nueva con los datos del lote de
//        Superficie/manual para el muestreo hecho desde Valores y Cableado.
//   #98 - iso_muestreos: agrega duracion_segundos (tiempo real que tomó el
//        muestreo desde que se abrió el panel hasta que se registró; queda
//        vacío en los muestreos anteriores).
//   #99 - elec_config_cableado: agrega foto_organizacion (nombre del archivo
//        de la foto de "organización del circuito en la canasta" que se ve
//        en la ficha de Valores y Cableado) y permiso nuevo
//        'valores_cableado.foto_organizacion_canastas' para verla.
//
// Si en el futuro se necesita otro cambio de esquema, seguir el mismo
// patrón: agregar un nuevo bloque "MIGRACIÓN #20" (y sumarlo a esta lista)
// en vez de modificar el CREATE TABLE original, para que instalaciones ya
// existentes también reciban el cambio la próxima vez que arranque el
// servidor.
// -------------------------------------------------------------------------
// Roles que la app crea al arrancar si no existen, con sus permisos por
// defecto. Se movió aquí (antes estaba dentro de inicializarBaseDatos) para
// que el arranque con SQL Server (inicializarSqlServer, más abajo) use
// exactamente la misma lista. El contenido no cambió.
const ROLES_POR_DEFECTO = [
  { nombre: 'admin',     permisos: PERMISOS_DISPONIBLES.map(p => p.codigo) },
  // 'metrologia.gestion' se agrega explícitamente aquí porque el rol
  // inspector ya lo tenía asignado desde antes (con el código viejo que no
  // estaba en este catálogo); se deja igual para no quitarle a inspector
  // ningún permiso que ya tenía en la práctica.
  // 'iso2859.gestion' se agrega por la misma razón: inspector ya tiene
  // acceso maestro a los demás módulos de calidad (metrologia.gestion),
  // y el muestreo ISO 2859 es justamente una función de inspección de
  // calidad, así que sigue la misma lógica.
  // 11/12/2026 (pedido por Julio, MIGRACIÓN #94): los roles de sistema
  // 'inspector' y 'operario' se borraron y ya no se crean ni se les
  // devuelven permisos al arrancar. Solo 'admin' sigue siendo de sistema.
];

// ======================== ARRANQUE CON SQL SERVER (M00) ========================
// Cuando MOTOR_BD=sqlserver en el .env. Las tablas ya existen en SQL Server
// (se crean con db/sqlserver/01_crear_tablas.sql y los datos se copian con
// db/sqlserver/migrar_a_sqlserver.js), así que aquí NO se crean tablas ni se
// corren las migraciones de SQLite (esas siguen aplicando solo a SQLite).
// Solo se hacen las tareas de cada arranque que pueden traer algo nuevo:
// catálogo de permisos, roles por defecto, usuarios iniciales si la tabla
// está vacía, contraseñas a bcrypt y la recarga de permisos en memoria.
// MIGRACIÓN #66: tablas que guardan una referencia de producto y la columna
// donde la guardan. Cada una recibe maestro_id (enlace a maestro_items).
const TABLAS_CON_REFERENCIA_66 = [
  ['iso_referencias', 'nombre', 'Muestreo'],
  ['garantias', 'referencia', 'Garantías'],
  ['referencias', 'codigo_base', 'Circuitos SMD'],
  ['moldes_referencias', 'codigo_base', 'Moldes'],
  ['caja_roja_registros', 'referencia', 'Caja roja'],
  ['snc', 'referencia', 'SNC'],
  ['liberaciones_productos', 'referencia', 'Liberación'],
];
const claveReferencia66 = (s) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toUpperCase();

// Liga cada registro con su referencia de la tabla única (por la referencia
// escrita, sin importar mayúsculas ni espacios de sobra). Sirve para SQLite
// y SQL Server.
async function ligarMaestro66(db) {
  const mapa = new Map((await db.all('SELECT id, clave FROM maestro_items')).map(r => [r.clave, r.id]));
  const ligadas = {}, sinLigar = {};
  for (const [tabla, col, nombre] of TABLAS_CON_REFERENCIA_66) {
    const valores = await db.all(`SELECT ${col} AS v, COUNT(*) AS n FROM ${tabla} GROUP BY ${col}`);
    let si = 0, no = 0; const ejemplos = [];
    for (const { v, n } of valores) {
      const id = mapa.get(claveReferencia66(v));
      if (id) { await db.run(`UPDATE ${tabla} SET maestro_id = ? WHERE ${col} = ?`, [id, v]); si += Number(n); }
      else { no += Number(n); if (v != null && String(v).trim()) ejemplos.push(v); }
    }
    ligadas[nombre] = si;
    sinLigar[nombre] = { registros: no, ejemplos: ejemplos.slice(0, 20) };
  }
  return { ligadas, sinLigar };
}

// MIGRACIÓN #66 (27/11/2026, decidido por Julio): aplica la revisión de
// referencias (db/limpieza_referencias_66.json) y conecta los módulos con la
// tabla única. Todo en una transacción: o queda todo o no queda nada.
async function limpiarReferencias66(db) {
  const datos = JSON.parse(fs.readFileSync(path.join(__dirname, 'limpieza_referencias_66.json'), 'utf-8'));
  const ahora = new Date().toISOString();
  const cambios = [];
  const res = {
    muestreo: { renombradas: 0, unidas: 0, divididas: 0, noEncontradas: 0 },
    garantias: { referencias: 0, filas: 0, borradas: 0, noBorradas: [] },
    smd: { renombradas: 0, choques: [] },
    moldes: { renombradas: 0, choques: [], borradas: 0 },
  };
  const fkAntes = (await db.all('PRAGMA foreign_key_check')).length;
  await db.exec('PRAGMA foreign_keys = OFF');
  await db.exec('BEGIN');
  try {
    for (const p of datos.pendientes_extra || []) {
      const k = claveReferencia66(p.referencia);
      if (!(await db.get('SELECT id FROM maestro_items WHERE clave = ?', [k]))) {
        await db.run("INSERT INTO maestro_items (referencia, clave, origen, activa, modulos, creado_en, actualizado_en) VALUES (?, ?, 'PENDIENTE_ERP', 1, ?, ?, ?)",
          [k, k, (p.modulos || []).join(', '), ahora, ahora]);
      }
    }
    for (const [tabla] of TABLAS_CON_REFERENCIA_66) {
      const cols = (await db.all(`PRAGMA table_info(${tabla})`)).map(c => c.name);
      if (cols.length && !cols.includes('maestro_id')) {
        await db.exec(`ALTER TABLE ${tabla} ADD COLUMN maestro_id INTEGER REFERENCES maestro_items(id)`);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_maestro ON ${tabla}(maestro_id)`);
      }
    }

    // ---- Muestreo: renombrar; si la referencia nueva ya existe, se unen
    // (los lotes pasan a la que queda y la otra se borra del catálogo).
    // Por clave (sin importar mayúsculas) se guardan TODAS las escrituras que
    // existen: en el catálogo hay referencias repetidas solo por mayúsculas
    // (p. ej. Iny/Pac/4001/A e INY/PAC/4001/A), que también se unen.
    const isoPorClave = new Map();
    const agregarIso = (n) => { const k = claveReferencia66(n); if (!isoPorClave.has(k)) isoPorClave.set(k, new Set()); isoPorClave.get(k).add(n); };
    const quitarIso = (n) => { const k = claveReferencia66(n); const g = isoPorClave.get(k); if (g) { g.delete(n); if (!g.size) isoPorClave.delete(k); } };
    for (const r of await db.all('SELECT nombre FROM iso_referencias')) agregarIso(r.nombre);
    const moverIso = async (de, a) => {
      await db.run('UPDATE iso_lotes SET referencia = ? WHERE referencia = ?', [a, de]);
      await db.run('UPDATE iso_revisiones SET referencia = ? WHERE referencia = ?', [a, de]);
    };
    const renombrarIso = async (de, a) => {
      const grupo = isoPorClave.get(claveReferencia66(a));
      // Si ya existe otra con ese nombre (exacto o con otras mayúsculas), se unen.
      const destino = grupo ? (grupo.has(a) && a !== de ? a : [...grupo].find(n => n !== de)) : null;
      if (destino) {
        await moverIso(de, destino);
        await db.run('DELETE FROM iso_referencias WHERE nombre = ?', [de]);
        quitarIso(de);
        res.muestreo.unidas++; cambios.push(['Muestreo', de, destino, 'se unió con la que ya existía (borrada)']);
      } else {
        await db.run('UPDATE iso_referencias SET nombre = ? WHERE nombre = ?', [a, de]);
        await moverIso(de, a);
        quitarIso(de); agregarIso(a);
        res.muestreo.renombradas++; cambios.push(['Muestreo', de, a, 'renombrada']);
      }
    };
    for (const [de, a] of datos.muestreo.renombrar) {
      if (!(await db.get('SELECT nombre FROM iso_referencias WHERE nombre = ?', [de]))) { res.muestreo.noEncontradas++; continue; }
      await renombrarIso(de, a);
    }
    for (const d of datos.muestreo.dividir || []) {
      const fila = await db.get('SELECT nombre, tipo_producto, estado, tipo_inspeccion, en_maestro, descripcion FROM iso_referencias WHERE nombre = ?', [d.referencia]);
      if (!fila) { res.muestreo.noEncontradas++; continue; }
      const [a, ...otras] = d.en;
      await renombrarIso(d.referencia, a);
      for (const b of otras) {
        if (isoPorClave.has(claveReferencia66(b))) continue;
        await db.run('INSERT INTO iso_referencias (nombre, tipo_producto, estado, tipo_inspeccion, en_maestro, descripcion) VALUES (?, ?, ?, ?, ?, ?)',
          [b, fila.tipo_producto, fila.estado, fila.tipo_inspeccion, fila.en_maestro, fila.descripcion]);
        agregarIso(b);
        cambios.push(['Muestreo', d.referencia, b, 'copia (dividida)']);
      }
      res.muestreo.divididas++;
    }

    // ---- Garantías: se corrige el texto de la referencia; se borran solo
    // las confirmadas y solo si siguen siendo las mismas filas.
    for (const [de, a] of datos.garantias.renombrar) {
      const r = await db.run('UPDATE garantias SET referencia = ? WHERE referencia = ?', [a, de]);
      if (r.changes) { res.garantias.referencias++; res.garantias.filas += r.changes; cambios.push(['Garantías', de, a, `${r.changes} garantía(s)`]); }
    }
    for (const e of datos.garantias.eliminar) {
      const filas = await db.all('SELECT id, no_garantia, cliente FROM garantias WHERE referencia = ?', [e.referencia]);
      if (filas.length !== e.filas_esperadas) { res.garantias.noBorradas.push(`${e.referencia} (hay ${filas.length}, se esperaban ${e.filas_esperadas})`); continue; }
      await db.run('DELETE FROM garantias WHERE referencia = ?', [e.referencia]);
      res.garantias.borradas += filas.length;
      cambios.push(['Garantías', e.referencia, null, 'borrada: ' + filas.map(f => `${f.no_garantia} (${f.cliente || ''})`).join(', ')]);
    }

    // ---- Circuitos SMD y Moldes: renombrar sin chocar con otra que ya exista.
    for (const [tabla, grupo, nombre] of [['referencias', 'smd', 'Circuitos SMD'], ['moldes_referencias', 'moldes', 'Moldes']]) {
      for (const [de, a] of datos[grupo].renombrar) {
        const otra = await db.get(`SELECT id FROM ${tabla} WHERE UPPER(codigo_base) = ? AND codigo_base <> ?`, [claveReferencia66(a), de]);
        if (otra) { res[grupo].choques.push(`${de} -> ${a}`); continue; }
        const r = await db.run(`UPDATE ${tabla} SET codigo_base = ? WHERE codigo_base = ?`, [a, de]);
        if (r.changes) { res[grupo].renombradas++; cambios.push([nombre, de, a, 'renombrada']); }
      }
    }
    for (const e of datos.moldes.eliminar) {
      const m = await db.get('SELECT id FROM moldes_referencias WHERE codigo_base = ?', [e.referencia]);
      if (!m) continue;
      const cuenta = await db.get('SELECT (SELECT COUNT(*) FROM moldes_versiones WHERE referencia_id = ?) AS v, (SELECT COUNT(*) FROM moldes_cotas WHERE referencia_id = ?) AS c, (SELECT COUNT(*) FROM moldes_inspecciones WHERE referencia_id = ?) AS i', [m.id, m.id, m.id]);
      await db.run('DELETE FROM moldes_medidas_detalle WHERE cota_id IN (SELECT id FROM moldes_cotas WHERE referencia_id = ?) OR inspeccion_id IN (SELECT id FROM moldes_inspecciones WHERE referencia_id = ?)', [m.id, m.id]);
      for (const t of ['moldes_cotas', 'moldes_inspecciones', 'moldes_versiones']) await db.run(`DELETE FROM ${t} WHERE referencia_id = ?`, [m.id]);
      await db.run('DELETE FROM moldes_referencias WHERE id = ?', [m.id]);
      res.moldes.borradas++;
      cambios.push(['Moldes', e.referencia, null, `borrada con ${cuenta.v} versión(es) de plano, ${cuenta.c} cota(s) y ${cuenta.i} inspección(es)`]);
    }

    const ligado = await ligarMaestro66(db);
    res.ligadas = ligado.ligadas; res.sinLigar = ligado.sinLigar;

    // Pendientes que entraron por error en la MIGRACIÓN #65 (celdas corridas
    // en el Excel de revisión): se quitan solo si siguen siendo pendientes y
    // nada quedó ligado a ellas.
    res.pendientesQuitadas = [];
    for (const ref of datos.pendientes_quitar || []) {
      const m = await db.get("SELECT id FROM maestro_items WHERE clave = ? AND origen = 'PENDIENTE_ERP'", [claveReferencia66(ref)]);
      if (!m) continue;
      let usada = false;
      for (const [tabla] of TABLAS_CON_REFERENCIA_66) {
        if (await db.get(`SELECT 1 AS si FROM ${tabla} WHERE maestro_id = ? LIMIT 1`, [m.id])) { usada = true; break; }
      }
      if (usada) continue;
      await db.run('DELETE FROM maestro_items WHERE id = ?', [m.id]);
      res.pendientesQuitadas.push(ref);
    }

    const fkDespues = (await db.all('PRAGMA foreign_key_check')).length;
    if (fkDespues > fkAntes) throw new Error(`quedarían ${fkDespues - fkAntes} registro(s) huérfano(s); no se aplicó nada`);

    const resumenes = [
      ['Muestreo', `${res.muestreo.renombradas} renombradas, ${res.muestreo.unidas} unidas con la MULTI que ya existía (borradas), ${res.muestreo.divididas} dividida(s).`],
      ['Garantías', `Referencia corregida en ${res.garantias.filas} garantía(s) (${res.garantias.referencias} referencias). Borradas: ${res.garantias.borradas}.`],
      ['Circuitos SMD', `${res.smd.renombradas} renombradas.`],
      ['Moldes', `${res.moldes.renombradas} renombradas. Borradas: ${res.moldes.borradas}.`],
    ];
    for (const [modulo, texto] of resumenes) {
      await db.run('INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [modulo, 'referencias', null, 'Edición', `Revisión de referencias contra el ERP (MIGRACIÓN #66): ${texto} Detalle en db/respaldos/limpieza66_resultado_*.json`, null, 'Sistema (MIGRACIÓN #66)', ahoraISO()]);
    }
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await db.exec('PRAGMA foreign_keys = ON');
  }
  res.cambios = cambios;
  return res;
}

// MIGRACIÓN #65: siembra la tabla única de referencias con las "pendientes de
// crear en el ERP" y las bases que salieron de la revisión con Julio.
async function sembrarMaestro(db) {
  const archivo = path.join(__dirname, 'semilla_maestro_65.json');
  if (!fs.existsSync(archivo)) return { pendientes: 0, bases: 0 };
  const semilla = JSON.parse(fs.readFileSync(archivo, 'utf-8'));
  const ahora = new Date().toISOString();
  let pendientes = 0, bases = 0;
  await db.exec('BEGIN');
  try {
    for (const [lista, origen] of [[semilla.pendientes || [], 'PENDIENTE_ERP'], [semilla.bases || [], 'BASE']]) {
      for (const it of lista) {
        const clave = String(it.referencia || '').trim().replace(/\s+/g, ' ').toUpperCase();
        if (!clave) continue;
        const ya = await db.get('SELECT id FROM maestro_items WHERE clave = ?', [clave]);
        if (ya) continue;
        await db.run(
          'INSERT INTO maestro_items (referencia, clave, origen, activa, modulos, creado_en, actualizado_en) VALUES (?, ?, ?, 1, ?, ?, ?)',
          [clave, clave, origen, (it.modulos || []).join(', '), ahora, ahora]
        );
        if (origen === 'BASE') bases++; else pendientes++;
      }
    }
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
  return { pendientes, bases };
}

// MIGRACIÓN #69 (30/11/2026, pedido por Julio): Salidas no conformes.
//   - severidad pasa a color: Crítica -> Rojo, Mayor -> Amarillo, Menor -> Verde.
//   - columnas contencion (contención inmediata, en el registro) y
//     verificacion_programada (fecha en que toca verificar la eficacia).
//   - snc_verificaciones: historial de cada "Guardar verificación".
// `nuevas`: true la primera vez (columnas recién creadas). Solo entonces se
// pasa la verificación que ya tenía cada SNC al historial y se programa la
// verificación de las que ya tienen todas sus acciones cerradas.
async function completarSnc69(db, nuevas) {
  await db.run("UPDATE snc SET severidad = 'Rojo' WHERE severidad = 'Crítica'");
  await db.run("UPDATE snc SET severidad = 'Amarillo' WHERE severidad = 'Mayor'");
  await db.run("UPDATE snc SET severidad = 'Verde' WHERE severidad = 'Menor'");
  if (!nuevas) return;
  const conVerif = await db.all("SELECT id, verificacion_fecha, verificacion_resultado, verificacion_eficaz, actualizado_en, actualizado_por_nombre FROM snc WHERE verificacion_eficaz IS NOT NULL AND eliminado = 0");
  for (const v of conVerif) {
    await db.run('INSERT INTO snc_verificaciones (snc_id, fecha, resultado, eficaz, usuario_id, usuario_nombre, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [v.id, v.verificacion_fecha, v.verificacion_resultado, v.verificacion_eficaz, null, v.actualizado_por_nombre, v.actualizado_en || new Date().toISOString()]);
  }
  const listas = await db.all(
    `SELECT s.id, MAX(a.cerrada_en) AS ultimo FROM snc s JOIN snc_acciones a ON a.snc_id = s.id
     WHERE s.cerrado = 0 AND s.eliminado = 0
     GROUP BY s.id
     HAVING SUM(CASE WHEN a.estado = 'Cerrada' THEN 0 ELSE 1 END) = 0`);
  for (const f of listas) {
    const base = f.ultimo ? new Date(f.ultimo) : new Date();
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 30);
    const fecha = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await db.run('UPDATE snc SET verificacion_programada = ? WHERE id = ?', [fecha, f.id]);
  }
  if (conVerif.length || listas.length) console.log(`🗓️ SNC (MIGRACIÓN #69): ${conVerif.length} verificación(es) pasadas al historial, ${listas.length} verificación(es) programadas.`);
}


// MIGRACIÓN #67 (30/11/2026, pedido por Julio): referencias que Julio pidió
// agregar a la lista de referencias aunque todavía no estén en el ERP. Entran
// como PENDIENTE_ERP; cuando lleguen en un CSV del ERP pasan solas a ERP
// (misma fila, mismo id). Solo agrega las que no existan (corre en cada
// arranque sin repetir nada).
const PENDIENTES_67 = [
  'CIR/1029H/AM/MUL', 'CIR/1029H/RO/MUL', 'CIR/1029H/BL/MUL',
  'CIR/1034H/AM/MUL', 'CIR/1034H/RO/MUL', 'CIR/1034H/BL/MUL',
];
async function agregarPendientes67(db) {
  const ahora = new Date().toISOString();
  const agregadas = [];
  for (const ref of PENDIENTES_67) {
    const ya = await db.get('SELECT id FROM maestro_items WHERE clave = ?', [ref]);
    if (ya) continue;
    await db.run(
      "INSERT INTO maestro_items (referencia, clave, origen, activa, modulos, creado_en, actualizado_en) VALUES (?, ?, 'PENDIENTE_ERP', 1, ?, ?, ?)",
      [ref, ref, 'Agregada a mano', ahora, ahora]
    );
    agregadas.push(ref);
  }
  return agregadas;
}

// MIGRACIÓN #78 (03/12/2026, pedido por Julio): Valores y Cableado separa
// en permisos lo que se ve de cada ficha (especificaciones, foto circuito,
// foto cableado, revisión, prueba mínimo, prueba máximo y observaciones).
// Para que nadie pierda lo que ya veía, UNA SOLA VEZ (la primera vez que
// existen esos permisos) se le asignan los 7 a cada rol que ya tenía
// 'valores_cableado.ver'. Después Julio quita en Gestión lo que cada rol no
// debe ver; como los permisos ya existen, esto no se vuelve a correr.
const PERMISOS_VALORES_78 = [
  'valores_cableado.especificaciones', 'valores_cableado.foto_circuito', 'valores_cableado.foto_cableado',
  'valores_cableado.revision', 'valores_cableado.prueba_minimo', 'valores_cableado.prueba_maximo',
  'valores_cableado.observaciones',
];
async function permisosValores78SonNuevos(db) {
  return !(await db.get('SELECT id FROM permisos WHERE codigo = ?', [PERMISOS_VALORES_78[0]]));
}
async function repartirPermisosValores78(db) {
  try {
    const ver = await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.ver'");
    if (!ver) return;
    const roles = await db.all('SELECT rol_id FROM rol_permisos WHERE permiso_id = ?', [ver.id]);
    let asignados = 0;
    for (const { rol_id: rolId } of roles) {
      for (const codigo of PERMISOS_VALORES_78) {
        const p = await db.get('SELECT id FROM permisos WHERE codigo = ?', [codigo]);
        if (p) { await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, p.id]); asignados++; }
      }
    }
    console.log(`➕ Valores y Cableado: permisos por sección asignados a ${roles.length} rol(es) que ya veían el módulo (MIGRACIÓN #78).`);
  } catch (e) {
    console.error('⚠️ Error asignando los permisos por sección de Valores y Cableado (MIGRACIÓN #78):', e.message);
  }
}

// MIGRACIÓN #89 (09/12/2026, pedido por Julio): Metrología — permiso nuevo
// 'metrologia.ver_observacion' (ver la observación fija de la referencia y
// las observaciones antiguas de inspecciones). Para que nadie deje de ver lo
// que ya veía, UNA SOLA VEZ (la primera vez que existe el permiso) se le
// asigna a cada rol que ya tenía 'metrologia.ver'. Después Julio lo quita en
// Gestión a quien no deba verla; como el permiso ya existe, no se repite.
// En SQLite se hace antes una copia de la base en db/respaldos.
async function permisoVerObservacion89EsNuevo(db) {
  return !(await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.ver_observacion'"));
}
async function repartirPermisoVerObservacion89(db, esSqlite) {
  try {
    const ver = await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.ver'");
    const nuevo = await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.ver_observacion'");
    if (!ver || !nuevo) return;
    // Solo roles que existen (puede haber filas sueltas de roles borrados).
    const roles = await db.all('SELECT DISTINCT rp.rol_id FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_id = ?', [ver.id]);
    if (!roles.length) return;
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion89_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [destino]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #89: ' + destino);
    }
    for (const { rol_id: rolId } of roles) {
      await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, nuevo.id]);
    }
    console.log(`➕ Metrología: 'Ver observación' asignado a ${roles.length} rol(es) que ya veían el módulo (MIGRACIÓN #89).`);
  } catch (e) {
    console.error("⚠️ Error asignando 'metrologia.ver_observacion' (MIGRACIÓN #89):", e.message);
  }
}

// MIGRACIÓN #92 (09/12/2026, pedido por Julio): una sola tabla de
// referencias. Ver la explicación en inicializarBaseDatos.
function claveReferencia92(texto) {
  return String(texto == null ? '' : texto).trim().replace(/\s+/g, ' ').toUpperCase();
}
async function unirReferenciasIso92(db) {
  const res = { pasadas: 0, creadas: [], repetidas: 0, lotesSinReferencia: 0 };
  const fkAntes = (await db.all('PRAGMA foreign_key_check')).length;
  await db.exec('PRAGMA foreign_keys = OFF');
  await db.exec('BEGIN');
  try {
    // 1. Columnas nuevas en la tabla única (las filas que ya existen quedan
    //    con el plan 'General', Normal y Activo; abajo se ajustan).
    const cols = (await db.all('PRAGMA table_info(maestro_items)')).map(c => c.name);
    if (!cols.includes('plan_muestreo')) await db.exec("ALTER TABLE maestro_items ADD COLUMN plan_muestreo TEXT DEFAULT 'General'");
    if (!cols.includes('tipo_inspeccion')) await db.exec("ALTER TABLE maestro_items ADD COLUMN tipo_inspeccion TEXT DEFAULT 'Normal'");
    if (!cols.includes('muestreo_estado')) await db.exec("ALTER TABLE maestro_items ADD COLUMN muestreo_estado TEXT DEFAULT 'Activo'");

    // 2. Cada referencia ISO a su fila de la tabla única.
    const colsIso = (await db.all('PRAGMA table_info(iso_referencias)')).map(c => c.name);
    const filasIso = await db.all(`SELECT nombre, tipo_producto, estado, ${colsIso.includes('tipo_inspeccion') ? 'tipo_inspeccion' : "'Normal' AS tipo_inspeccion"}, ${colsIso.includes('maestro_id') ? 'maestro_id' : 'NULL AS maestro_id'} FROM iso_referencias`);
    const maestro = await db.all('SELECT id, clave FROM maestro_items');
    const porId = new Map(maestro.map(m => [Number(m.id), m]));
    const porClave = new Map(maestro.map(m => [m.clave, m]));
    const asignadas = new Map();
    const ahora = new Date().toISOString();
    for (const r of filasIso) {
      const k = claveReferencia92(r.nombre);
      if (!k) continue;
      let m = (r.maestro_id != null && porId.get(Number(r.maestro_id))) || porClave.get(k);
      if (!m) {
        const ins = await db.run(
          "INSERT INTO maestro_items (referencia, clave, origen, activa, modulos, creado_en, actualizado_en) VALUES (?, ?, 'PENDIENTE_ERP', 0, 'Muestreo', ?, ?)",
          [k, k, ahora, ahora]);
        m = { id: ins.lastID, clave: k };
        porId.set(Number(m.id), m); porClave.set(k, m);
        res.creadas.push(k);
      }
      const previa = asignadas.get(Number(m.id));
      if (previa) {
        res.repetidas++;
        if (claveReferencia92(previa.nombre) === m.clave) continue;
      }
      asignadas.set(Number(m.id), r);
    }
    for (const [id, r] of asignadas) {
      await db.run('UPDATE maestro_items SET plan_muestreo = ?, tipo_inspeccion = ?, muestreo_estado = ? WHERE id = ?',
        [r.tipo_producto || 'General', r.tipo_inspeccion || 'Normal', r.estado === 'Inactivo' ? 'Inactivo' : 'Activo', id]);
    }
    res.pasadas = asignadas.size;
    // Las que no estaban en Muestreo y no se ofrecían (bases e inactivas)
    // quedan sin participar, como antes.
    const ids = [...asignadas.keys()];
    await db.exec('CREATE TEMP TABLE IF NOT EXISTS t92_ids (id INTEGER PRIMARY KEY)');
    await db.exec('DELETE FROM t92_ids');
    for (let i = 0; i < ids.length; i += 500) {
      const parte = ids.slice(i, i + 500);
      await db.run(`INSERT INTO t92_ids (id) VALUES ${parte.map(() => '(?)').join(',')}`, parte);
    }
    await db.run("UPDATE maestro_items SET muestreo_estado = NULL WHERE id NOT IN (SELECT id FROM t92_ids) AND (origen = 'BASE' OR activa = 0)");
    await db.exec('DROP TABLE t92_ids');

    // 3. iso_lotes sin la llave hacia iso_referencias (misma tabla, mismos datos).
    const lotes = await db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='iso_lotes'");
    if (lotes && /REFERENCES\s+"?iso_referencias"?/i.test(lotes.sql)) {
      const indices = await db.all("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='iso_lotes' AND sql IS NOT NULL");
      const sqlNuevo = lotes.sql
        .replace(/^CREATE TABLE\s+"?iso_lotes"?/i, 'CREATE TABLE iso_lotes_new')
        .replace(/\s+REFERENCES\s+"?iso_referencias"?\s*\(\s*"?nombre"?\s*\)/ig, '');
      await db.exec(sqlNuevo);
      await db.exec('INSERT INTO iso_lotes_new SELECT * FROM iso_lotes');
      const n1 = await db.get('SELECT COUNT(*) AS n FROM iso_lotes');
      const n2 = await db.get('SELECT COUNT(*) AS n FROM iso_lotes_new');
      if (Number(n1.n) !== Number(n2.n)) throw new Error('la copia de los lotes no quedó completa');
      await db.exec('DROP TABLE iso_lotes');
      await db.exec('ALTER TABLE iso_lotes_new RENAME TO iso_lotes');
      for (const ix of indices) await db.exec(ix.sql);
    }
    const sinRef = await db.get('SELECT COUNT(*) AS n FROM iso_lotes l WHERE NOT EXISTS (SELECT 1 FROM maestro_items m WHERE m.clave = UPPER(TRIM(l.referencia)))');
    res.lotesSinReferencia = Number(sinRef.n) || 0;

    // 4. La tabla vieja queda como respaldo y la marca evita que se vuelva a crear.
    await db.exec('ALTER TABLE iso_referencias RENAME TO iso_referencias_antes_92');
    await db.run("INSERT OR IGNORE INTO modulos_eliminados (nombre) VALUES ('iso_referencias')");
    await db.run('INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['Referencias', 'maestro_items', null, 'Edición', `Una sola tabla de referencias (MIGRACIÓN #92): el plan de muestreo y el tipo de inspección de ${res.pasadas} referencia(s) pasaron a la tabla única${res.creadas.length ? `; ${res.creadas.length} creada(s) como pendiente inactiva` : ''}. La tabla iso_referencias quedó como iso_referencias_antes_92.`, null, 'Sistema (MIGRACIÓN #92)', ahora]);

    const fkDespues = (await db.all('PRAGMA foreign_key_check')).length;
    if (fkDespues > fkAntes) throw new Error(`quedarían ${fkDespues - fkAntes} registro(s) huérfano(s); no se aplicó nada`);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await db.exec('PRAGMA foreign_keys = ON');
  }
  return res;
}

// MIGRACIÓN #93 (10/12/2026, pedido por Julio): Novedades de planta —
// permiso nuevo 'novedades.ver_todas'. Sin él, quien solo tiene
// 'novedades.reportar' ve únicamente las novedades que reportó. Para que
// nadie pierda lo que veía, la primera vez (cuando el permiso todavía no
// existe) se asigna a cada rol que ya tenía 'novedades.reportar'. Después
// Julio lo quita en Gestión a quien solo deba ver lo suyo; como el permiso
// ya existe, no se repite. En SQLite se hace antes una copia de la base.
async function permisoVerTodasNovedades93EsNuevo(db) {
  return !(await db.get("SELECT id FROM permisos WHERE codigo = 'novedades.ver_todas'"));
}
async function repartirPermisoVerTodasNovedades93(db, esSqlite) {
  try {
    const reportar = await db.get("SELECT id FROM permisos WHERE codigo = 'novedades.reportar'");
    const nuevo = await db.get("SELECT id FROM permisos WHERE codigo = 'novedades.ver_todas'");
    if (!reportar || !nuevo) return;
    // Solo roles que existen (puede haber filas sueltas de roles borrados).
    const roles = await db.all('SELECT DISTINCT rp.rol_id FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_id = ?', [reportar.id]);
    if (!roles.length) return;
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion93_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [destino]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #93: ' + destino);
    }
    for (const { rol_id: rolId } of roles) {
      await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, nuevo.id]);
    }
    console.log(`➕ Novedades: 'Ver todas las novedades' asignado a ${roles.length} rol(es) que ya reportaban (MIGRACIÓN #93).`);
  } catch (e) {
    console.error("⚠️ Error asignando 'novedades.ver_todas' (MIGRACIÓN #93):", e.message);
  }
}

// MIGRACIÓN #97 (14/12/2026, pedido por Julio): Valores y Cableado — permiso
// nuevo 'valores_cableado.muestrear' para hacer el muestreo ISO desde la
// ficha. La primera vez (cuando el permiso todavía no existe) se asigna a
// cada rol que ya veía el módulo ('valores_cableado.ver'), para que nadie
// pierda la función que ya podía hacer desde Muestreos ISO. Después Julio lo
// quita en Gestión a quien solo deba revisar valores. En SQLite se hace antes
// una copia de la base.
async function permisoMuestrearValores97EsNuevo(db) {
  return !(await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.muestrear'"));
}
async function repartirPermisoMuestrearValores97(db, esSqlite) {
  try {
    const ver = await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.ver'");
    const nuevo = await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.muestrear'");
    if (!ver || !nuevo) return;
    // Solo roles que existen (puede haber filas sueltas de roles borrados).
    const roles = await db.all('SELECT DISTINCT rp.rol_id FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_id = ?', [ver.id]);
    if (!roles.length) return;
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion97_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [destino]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #97: ' + destino);
    }
    for (const { rol_id: rolId } of roles) {
      await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, nuevo.id]);
    }
    console.log(`➕ Valores y Cableado: 'Hacer muestreo' asignado a ${roles.length} rol(es) que ya veían el módulo (MIGRACIÓN #97).`);
  } catch (e) {
    console.error("⚠️ Error asignando 'valores_cableado.muestrear' (MIGRACIÓN #97):", e.message);
  }
}

// MIGRACIÓN #99 (15/12/2026, pedido por Julio): Valores y Cableado — permiso
// nuevo 'valores_cableado.foto_organizacion_canastas' para ver la tercera
// foto de la ficha (organización del circuito en la canasta). Igual que en
// la #97, la primera vez (cuando el permiso todavía no existe) se asigna a
// cada rol que ya veía el módulo ('valores_cableado.ver'); después Julio lo
// quita en Gestión a quien no deba verla. En SQLite se hace antes una copia
// de la base.
async function permisoFotoOrganizacion99EsNuevo(db) {
  return !(await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.foto_organizacion_canastas'"));
}
async function repartirPermisoFotoOrganizacion99(db, esSqlite) {
  try {
    const ver = await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.ver'");
    const nuevo = await db.get("SELECT id FROM permisos WHERE codigo = 'valores_cableado.foto_organizacion_canastas'");
    if (!ver || !nuevo) return;
    const roles = await db.all('SELECT DISTINCT rp.rol_id FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_id = ?', [ver.id]);
    if (!roles.length) return;
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion99_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [destino]);
      console.log('Respaldo antes de la MIGRACION #99: ' + destino);
    }
    for (const { rol_id: rolId } of roles) {
      await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, nuevo.id]);
    }
    console.log(`Valores y Cableado: permiso para ver la foto de organizacion en canasta asignado a ${roles.length} rol(es) que ya veian el modulo (MIGRACION #99).`);
  } catch (e) {
    console.error("Error asignando 'valores_cableado.foto_organizacion_canastas' (MIGRACION #99):", e.message);
  }
}

// MIGRACIÓN #94 (11/12/2026, pedido por Julio): borrar definitivamente los
// roles de sistema 'inspector' y 'operario'. Antes la app los volvía a crear
// y a darles permisos en cada arranque (eso ya se quitó). Corre mientras
// existan: el usuario 'encargado' (único con 'operario') pasa al rol
// 'Encargado Superficie'; se borran los permisos de los dos roles y los
// roles. Si otro usuario tuviera uno de esos roles, no se borra nada y se
// avisa. En SQLite se hace antes una copia de la base. Queda en la auditoría.
async function eliminarRolesInspectorOperario94(db, esSqlite) {
  try {
    const roles = await db.all("SELECT id, nombre FROM roles WHERE nombre IN ('inspector', 'operario')");
    if (!roles.length) return;
    const ids = roles.map(r => Number(r.id));
    const marcas = ids.map(() => '?').join(',');
    const operario = roles.find(r => r.nombre === 'operario');
    const encargado = await db.get("SELECT id, rol_id FROM usuarios WHERE usuario = 'encargado'");
    const moverEncargado = !!(encargado && operario && Number(encargado.rol_id) === Number(operario.id));
    const destino = await db.get("SELECT id FROM roles WHERE nombre = 'Encargado Superficie'");
    if (moverEncargado && !destino) {
      console.error("⚠️ MIGRACIÓN #94 en espera: no existe el rol 'Encargado Superficie' para pasar al usuario 'encargado'. No se borró ningún rol.");
      return;
    }
    const otros = await db.all(`SELECT usuario FROM usuarios WHERE rol_id IN (${marcas})${moverEncargado ? ' AND id <> ?' : ''}`,
      moverEncargado ? [...ids, encargado.id] : ids);
    if (otros.length) {
      console.error(`⚠️ MIGRACIÓN #94 en espera: estos usuarios todavía tienen el rol inspector u operario: ${otros.map(u => u.usuario).join(', ')}. Cámbiales el rol en Gestión y reinicia. No se borró ningún rol.`);
      return;
    }
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const copia = path.join(carpetaRespaldos, `antes_migracion94_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [copia]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #94: ' + copia);
    }
    await db.exec('BEGIN');
    try {
      if (moverEncargado) await db.run('UPDATE usuarios SET rol_id = ? WHERE id = ?', [destino.id, encargado.id]);
      const permisos = await db.run(`DELETE FROM rol_permisos WHERE rol_id IN (${marcas})`, ids);
      await db.run(`DELETE FROM roles WHERE id IN (${marcas})`, ids);
      await db.run('INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ['Gestión', 'roles', null, 'Eliminación', `Roles de sistema ${roles.map(r => r.nombre).join(' y ')} borrados definitivamente (MIGRACIÓN #94), con ${(permisos && permisos.changes) || 0} permiso(s) asignados.${moverEncargado ? " El usuario 'encargado' pasó al rol Encargado Superficie." : ''}`, null, 'Sistema (MIGRACIÓN #94)', ahoraISO()]);
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
    console.log(`🗑️ Roles ${roles.map(r => r.nombre).join(' y ')} borrados definitivamente (MIGRACIÓN #94)${moverEncargado ? "; el usuario 'encargado' quedó con el rol Encargado Superficie" : ''}.`);
  } catch (e) {
    console.error('⚠️ Error borrando los roles inspector y operario (MIGRACIÓN #94). No se cambió nada:', e.message);
  }
}

// MIGRACIÓN #81 (05/12/2026, pedido por Julio): la fecha programada de la
// verificación de eficacia ahora se pone desde que la SNC tiene acciones
// (fecha de compromiso más lejana + 30 días). Al crear la columna
// verificacion_programada_manual se programan una sola vez las SNC abiertas
// que no tienen fecha (las que tenían acciones antes de esta regla).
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

async function inicializarSqlServer() {
  const { crearAdaptador } = require('./sqlserver/adaptador');
  const db = await crearAdaptador();
  setDb(db);

  const info = await db.get('SELECT DB_NAME() AS base, SCHEMA_NAME() AS esquema, SUSER_SNAME() AS usuario');
  console.log(`📦 Conexión a SQL Server establecida (${process.env.MSSQL_SERVER} · base ${info.base} · esquema ${info.esquema} · usuario ${info.usuario}).`);
  if (String(info.esquema).toLowerCase() !== 'calidad') {
    console.warn(`⚠️ El usuario ${info.usuario} no tiene "calidad" como esquema por defecto (tiene "${info.esquema}"). Las consultas sin esquema no encontrarán las tablas.`);
  }
  // MIGRACIÓN #63: las 12 tablas del módulo Reportes ya no cuentan (se
  // borran más abajo), así que se exigen 40 de las otras.
  const TABLAS_REPORTES_SQLSERVER = ['problemas_adjuntos', 'medidas', 'causas_raiz', 'problemas', 'reportes_adjuntos', 'reportes_destinos', 'reportes', 'trazabilidad_medidas', 'trazabilidad_causas', 'trazabilidad_problemas', 'trazabilidad_catalogo_medidas', 'trazabilidad_catalogo_causas'];
  // MIGRACIÓN #79: tampoco cuentan las de Producción por Fábrica (se borran más abajo).
  const TABLAS_PRODUCCION_SQLSERVER = ['rechazos_produccion', 'entregas_produccion', 'lotes', 'lotes_produccion', 'sincronizacion_estado'];
  const tablas = await db.get(`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID('calidad') AND name NOT IN (${[...TABLAS_REPORTES_SQLSERVER, ...TABLAS_PRODUCCION_SQLSERVER].map(t => `'${t}'`).join(', ')})`);
  if (!tablas || tablas.n < 40) {
    throw new Error(`En SQL Server el esquema "calidad" tiene ${tablas ? tablas.n : 0} de 40 tablas. Ejecuta db/sqlserver/01_crear_tablas.sql y la migración de datos.`);
  }

  // MIGRACIÓN #53 (Caja roja) en SQL Server: la tabla no está en
  // 01_crear_tablas.sql (es posterior), así que se crea aquí si falta.
  // Mismas columnas que la versión SQLite (ver inicializarBaseDatos).
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.caja_roja_registros', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.caja_roja_registros (
          id INT IDENTITY(1,1) PRIMARY KEY,
          uid NVARCHAR(64) NOT NULL UNIQUE,
          fecha NVARCHAR(10) NOT NULL,
          hora_registro NVARCHAR(8) NULL,
          area NVARCHAR(50) NOT NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          f120_id NVARCHAR(30) NULL,
          referencia NVARCHAR(100) NOT NULL,
          descripcion NVARCHAR(300) NULL,
          lote NVARCHAR(100) NOT NULL,
          cantidad INT NOT NULL,
          sin_conexion INT DEFAULT 0,
          recibido_en NVARCHAR(30) NULL,
          eliminado INT DEFAULT 0,
          eliminado_por INT NULL,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_caja_roja_fecha ON calidad.caja_roja_registros(fecha);
        CREATE INDEX idx_caja_roja_referencia ON calidad.caja_roja_registros(referencia);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando tabla de Caja roja en SQL Server (MIGRACIÓN #53):', e.message);
  }

  // MIGRACIÓN #54 en SQL Server: garantias.origen_app_id (ver la versión
  // SQLite más abajo). Índice único filtrado porque en SQL Server un UNIQUE
  // normal no admite más de un NULL.
  try {
    await db.exec(`
      IF COL_LENGTH('calidad.garantias', 'origen_app_id') IS NULL
        ALTER TABLE calidad.garantias ADD origen_app_id NVARCHAR(100) NULL;
    `);
    await db.exec(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_garantias_origen_app' AND object_id = OBJECT_ID('calidad.garantias'))
        CREATE UNIQUE INDEX idx_garantias_origen_app ON calidad.garantias(origen_app_id) WHERE origen_app_id IS NOT NULL;
    `);
  } catch (e) {
    console.error('⚠️ Error agregando origen_app_id a garantias en SQL Server (MIGRACIÓN #54):', e.message);
  }

  // MIGRACIÓN #56 (Liberación de producto) en SQL Server: mismas columnas que
  // la versión SQLite (ver inicializarBaseDatos).
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.liberaciones', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.liberaciones (
          id INT IDENTITY(1,1) PRIMARY KEY,
          consecutivo NVARCHAR(20) NOT NULL UNIQUE,
          anio INT NOT NULL,
          numero INT NOT NULL,
          fecha NVARCHAR(10) NOT NULL,
          turno NVARCHAR(20) NOT NULL,
          area_id INT NULL,
          area_nombre NVARCHAR(200) NULL,
          responsable_id INT NULL,
          responsable_nombre NVARCHAR(200) NULL,
          revision INT DEFAULT 0,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por INT NULL,
          actualizado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0,
          eliminado_por INT NULL,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE UNIQUE INDEX idx_liberaciones_anio_numero ON calidad.liberaciones(anio, numero);
        CREATE INDEX idx_liberaciones_fecha ON calidad.liberaciones(fecha);
      END
    `);
    await db.exec(`
      IF OBJECT_ID('calidad.liberaciones_productos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.liberaciones_productos (
          id INT IDENTITY(1,1) PRIMARY KEY,
          liberacion_id INT NOT NULL REFERENCES calidad.liberaciones(id),
          orden INT DEFAULT 0,
          referencia NVARCHAR(100) NOT NULL,
          descripcion_referencia NVARCHAR(300) NULL,
          lote NVARCHAR(100) NOT NULL,
          cantidad INT NOT NULL,
          estado NVARCHAR(20) NOT NULL,
          descripcion NVARCHAR(300) NULL,
          foto_archivo NVARCHAR(200) NULL,
          foto_nombre_original NVARCHAR(260) NULL
        );
        CREATE INDEX idx_liberaciones_productos_lib ON calidad.liberaciones_productos(liberacion_id);
        CREATE INDEX idx_liberaciones_productos_ref ON calidad.liberaciones_productos(referencia);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Liberación de producto en SQL Server (MIGRACIÓN #56):', e.message);
  }

  // MIGRACIÓN #57 en SQL Server: liberaciones.tipo y consecutivo por tipo
  // (ver la versión SQLite).
  try {
    await db.exec(`
      IF COL_LENGTH('calidad.liberaciones', 'tipo') IS NULL
        ALTER TABLE calidad.liberaciones ADD tipo NVARCHAR(20) NULL;
    `);
    await db.exec("UPDATE calidad.liberaciones SET tipo = N'Liberación' WHERE tipo IS NULL");
    await db.exec(`
      IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_liberaciones_anio_numero' AND object_id = OBJECT_ID('calidad.liberaciones'))
        DROP INDEX idx_liberaciones_anio_numero ON calidad.liberaciones;
    `);
    await db.exec(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_liberaciones_tipo_anio_numero' AND object_id = OBJECT_ID('calidad.liberaciones'))
        CREATE UNIQUE INDEX idx_liberaciones_tipo_anio_numero ON calidad.liberaciones(tipo, anio, numero) WHERE tipo IS NOT NULL;
    `);
  } catch (e) {
    console.error('⚠️ Error agregando el tipo a liberaciones en SQL Server (MIGRACIÓN #57):', e.message);
  }

  // MIGRACIÓN #58 en SQL Server: mismas columnas y datos que la versión
  // SQLite (ver inicializarBaseDatos).
  try {
    // MIGRACIÓN #92: si iso_referencias ya se unió a la tabla única (quedó
    // como iso_referencias_antes_92), lo de esa tabla se salta.
    const isoRef58 = await db.get("SELECT OBJECT_ID('calidad.iso_referencias', 'U') AS id");
    const hayIsoRef58 = !!(isoRef58 && isoRef58.id != null);
    if (hayIsoRef58) {
      await db.exec(`
        IF COL_LENGTH('calidad.iso_referencias', 'tipo_inspeccion') IS NULL ALTER TABLE calidad.iso_referencias ADD tipo_inspeccion NVARCHAR(20) NULL;
        IF COL_LENGTH('calidad.iso_referencias', 'en_maestro') IS NULL ALTER TABLE calidad.iso_referencias ADD en_maestro INT NULL;
        IF COL_LENGTH('calidad.iso_referencias', 'descripcion') IS NULL ALTER TABLE calidad.iso_referencias ADD descripcion NVARCHAR(300) NULL;
      `);
    }
    await db.exec(`
      IF NOT EXISTS (SELECT 1 FROM calidad.iso_planes_muestreo WHERE producto = N'General')
        INSERT INTO calidad.iso_planes_muestreo (producto, nivel_inspeccion, nca_mayores, nca_menores, nca_criticos) VALUES (N'General', N'II', 1.0, 2.5, 0);
      UPDATE calidad.iso_planes_muestreo SET nivel_inspeccion = N'II', nca_criticos = 0, nca_mayores = 1.0, nca_menores = 2.5
        WHERE nca_criticos = 0.5 AND nca_mayores = 2 AND nca_menores = 5;
    `);
    if (hayIsoRef58) {
      await db.exec(`
        UPDATE calidad.iso_referencias SET tipo_inspeccion = N'Normal' WHERE tipo_inspeccion IS NULL;
        UPDATE calidad.iso_referencias SET en_maestro = 0 WHERE en_maestro IS NULL;
      `);
    }
    const nuevas = [
      ['plan_muestreo', 'NVARCHAR(20)'], ['tipo_inspeccion', 'NVARCHAR(20)'], ['nivel_inspeccion', 'NVARCHAR(10)'], ['letra', 'NVARCHAR(2)'],
      ['muestra_tabla', 'INT'], ['nca_criticos', 'FLOAT'], ['nca_mayores', 'FLOAT'], ['nca_menores', 'FLOAT'],
      ['ac_critico', 'INT'], ['re_critico', 'INT'], ['ac_mayor', 'INT'], ['re_mayor', 'INT'],
      ['ac_menor', 'INT'], ['re_menor', 'INT'], ['no_conformes', 'INT'], ['criticidad', 'NVARCHAR(20)'],
    ];
    for (const [col, tipo] of nuevas) {
      await db.exec(`IF COL_LENGTH('calidad.iso_muestreos', '${col}') IS NULL ALTER TABLE calidad.iso_muestreos ADD ${col} ${tipo} NULL;`);
    }
  } catch (e) {
    console.error('⚠️ Error preparando Muestreos ISO 2859 con la norma en SQL Server (MIGRACIÓN #58):', e.message);
  }

  // MIGRACIONES #59 y #60 en SQL Server (ver la versión SQLite): columna
  // cantidad_lote y, una sola vez (al crear esa columna), borrado de los
  // lotes/muestreos de prueba. Los catálogos no se tocan.
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.iso_muestreos', 'cantidad_lote') AS largo");
    if (!existe || existe.largo == null) {
      await db.exec(`
        BEGIN TRANSACTION;
        ALTER TABLE calidad.iso_muestreos ADD cantidad_lote INT NULL;
        DELETE FROM calidad.iso_defectos_encontrados;
        DELETE FROM calidad.iso_muestreos;
        DELETE FROM calidad.iso_lotes;
        DELETE FROM calidad.iso_revisiones;
        COMMIT TRANSACTION;
      `);
      console.log('➕ cantidad_lote en iso_muestreos y datos de prueba borrados en SQL Server (MIGRACIONES #59 y #60)');
    }
  } catch (e) {
    console.error('⚠️ Error en Muestreos ISO 2859 en SQL Server (MIGRACIONES #59 y #60):', e.message);
  }

  // MIGRACIÓN #61 (Salidas No Conformes) en SQL Server: mismas tablas que la
  // versión SQLite (ver inicializarBaseDatos).
  try {
    const tablas = [
      ['snc', `CREATE TABLE calidad.snc (
          id INT IDENTITY(1,1) PRIMARY KEY, consecutivo NVARCHAR(20) NOT NULL UNIQUE, anio INT NOT NULL, numero INT NOT NULL,
          fecha NVARCHAR(10) NOT NULL, hora NVARCHAR(5) NOT NULL, reporta_id INT NULL, reporta_nombre NVARCHAR(200) NULL,
          area_id INT NULL, area_nombre NVARCHAR(200) NULL, referencia NVARCHAR(100) NOT NULL, descripcion_referencia NVARCHAR(300) NULL,
          lote NVARCHAR(100) NULL, cantidad_producida INT NULL, cantidad_no_conforme INT NULL, defecto_codigo NVARCHAR(30) NULL,
          defecto_descripcion NVARCHAR(300) NULL, descripcion NVARCHAR(MAX) NULL, chk_funcional NVARCHAR(2) NULL, chk_visual NVARCHAR(2) NULL,
          chk_retraso NVARCHAR(2) NULL, chk_tolerancia NVARCHAR(2) NULL, severidad NVARCHAR(20) NULL, problema NVARCHAR(300) NULL,
          porques NVARCHAR(MAX) NULL, verificacion_fecha NVARCHAR(10) NULL, verificacion_resultado NVARCHAR(MAX) NULL, verificacion_eficaz NVARCHAR(2) NULL,
          cerrado INT DEFAULT 0, cerrado_en NVARCHAR(30) NULL, cerrado_por_nombre NVARCHAR(200) NULL, pdf_guardado_en NVARCHAR(30) NULL,
          creado_en NVARCHAR(30) NULL, actualizado_en NVARCHAR(30) NULL, actualizado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0, eliminado_por_nombre NVARCHAR(200) NULL, eliminado_en NVARCHAR(30) NULL);
        CREATE UNIQUE INDEX idx_snc_anio_numero ON calidad.snc(anio, numero);`],
      ['snc_fotos', `CREATE TABLE calidad.snc_fotos (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          archivo NVARCHAR(200) NOT NULL, nombre_original NVARCHAR(260) NULL, creado_en NVARCHAR(30) NULL);`],
      ['snc_tratamientos', `CREATE TABLE calidad.snc_tratamientos (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          tratamiento NVARCHAR(30) NOT NULL, cantidad INT NULL, responsable NVARCHAR(200) NULL, observacion NVARCHAR(500) NULL);`],
      ['snc_ideas', `CREATE TABLE calidad.snc_ideas (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          rama NVARCHAR(30) NOT NULL, texto NVARCHAR(500) NOT NULL, estado NVARCHAR(20) NOT NULL DEFAULT 'Idea', autor_nombre NVARCHAR(200) NULL, creado_en NVARCHAR(30) NULL);`],
      ['snc_acciones', `CREATE TABLE calidad.snc_acciones (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          texto NVARCHAR(500) NOT NULL, tipo NVARCHAR(20) NULL, responsable NVARCHAR(200) NULL, area_nombre NVARCHAR(200) NULL,
          fecha_compromiso NVARCHAR(10) NULL, estado NVARCHAR(20) NOT NULL DEFAULT 'Pendiente', que_se_hizo NVARCHAR(MAX) NULL,
          cerrada_en NVARCHAR(30) NULL, creado_en NVARCHAR(30) NULL, autor_nombre NVARCHAR(200) NULL);`],
      ['snc_soluciones', `CREATE TABLE calidad.snc_soluciones (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          idea_id INT NOT NULL REFERENCES calidad.snc_ideas(id), texto NVARCHAR(500) NOT NULL, accion_id INT NULL REFERENCES calidad.snc_acciones(id),
          autor_nombre NVARCHAR(200) NULL, creado_en NVARCHAR(30) NULL);`],
      ['snc_firmas', `CREATE TABLE calidad.snc_firmas (id INT IDENTITY(1,1) PRIMARY KEY, snc_id INT NOT NULL REFERENCES calidad.snc(id),
          rol NVARCHAR(20) NOT NULL, nombre NVARCHAR(200) NOT NULL, cargo NVARCHAR(200) NULL, archivo NVARCHAR(200) NOT NULL,
          firmado_en NVARCHAR(30) NULL, registrado_por_id INT NULL, registrado_por_nombre NVARCHAR(200) NULL);`],
    ];
    for (const [nombre, ddl] of tablas) {
      await db.exec(`IF OBJECT_ID('calidad.${nombre}', 'U') IS NULL BEGIN ${ddl} END`);
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas de Salidas No Conformes en SQL Server (MIGRACIÓN #61):', e.message);
  }

  // MIGRACIÓN #62 en SQL Server: tratamiento único por SNC.
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.snc', 'tratamiento') AS largo");
    if (!existe || existe.largo == null) {
      await db.exec('ALTER TABLE calidad.snc ADD tratamiento NVARCHAR(30) NULL;');
      await db.exec(`UPDATE s SET tratamiento = (SELECT TOP 1 t.tratamiento FROM calidad.snc_tratamientos t WHERE t.snc_id = s.id ORDER BY t.id)
                     FROM calidad.snc s WHERE s.tratamiento IS NULL;`);
    }
  } catch (e) {
    console.error('⚠️ Error agregando el tratamiento único a snc en SQL Server (MIGRACIÓN #62):', e.message);
  }

  // MIGRACIÓN #63 en SQL Server: se borran las tablas del módulo Reportes
  // (hijas primero) y sus permisos. Solo hace algo mientras exista alguna
  // de esas tablas. El respaldo en SQL Server lo hace el administrador de la
  // base (no hay VACUUM INTO).
  try {
    let borradas = 0;
    for (const t of TABLAS_REPORTES_SQLSERVER) {
      const existe = await db.get(`SELECT OBJECT_ID('calidad.${t}', 'U') AS id`);
      if (existe && existe.id != null) {
        await db.exec(`DROP TABLE calidad.${t};`);
        borradas++;
      }
    }
    if (borradas) {
      const codigos = "SELECT id FROM calidad.permisos WHERE codigo LIKE 'reportes.%' OR codigo LIKE 'problemas.%' OR codigo LIKE 'produccion.trazabilidad.%'";
      await db.exec(`DELETE FROM calidad.rol_permisos WHERE permiso_id IN (${codigos}); DELETE FROM calidad.permisos WHERE id IN (${codigos});`);
      console.log(`🗑️ Módulo Reportes eliminado en SQL Server (MIGRACIÓN #63): ${borradas} tabla(s).`);
    }
  } catch (e) {
    console.error('⚠️ Error eliminando el módulo Reportes en SQL Server (MIGRACIÓN #63):', e.message);
  }

  // MIGRACIÓN #64 en SQL Server: columnas de edición de Caja roja.
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.caja_roja_registros', 'editado_en') AS largo");
    if (!existe || existe.largo == null) {
      await db.exec('ALTER TABLE calidad.caja_roja_registros ADD editado_en NVARCHAR(30) NULL, editado_por INT NULL, editado_por_nombre NVARCHAR(200) NULL;');
    }
  } catch (e) {
    console.error('⚠️ Error agregando columnas de edición a Caja roja en SQL Server (MIGRACIÓN #64):', e.message);
  }

  // MIGRACIÓN #65 en SQL Server: tabla única de referencias (ver la versión SQLite).
  try {
    const existe = await db.get("SELECT OBJECT_ID('calidad.maestro_items', 'U') AS id");
    if (!existe || existe.id == null) {
      await db.exec(`
        CREATE TABLE calidad.maestro_items (
          id INT IDENTITY(1,1) PRIMARY KEY,
          referencia NVARCHAR(150) NOT NULL,
          clave NVARCHAR(150) NOT NULL UNIQUE,
          f120_id NVARCHAR(30) NULL,
          descripcion NVARCHAR(400) NULL,
          tipo NVARCHAR(60) NULL,
          unidad NVARCHAR(20) NULL,
          origen NVARCHAR(20) NOT NULL DEFAULT 'ERP' CHECK (origen IN ('ERP', 'PENDIENTE_ERP', 'BASE')),
          activa INT NOT NULL DEFAULT 1,
          modulos NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL
        );
        CREATE UNIQUE INDEX idx_maestro_f120 ON calidad.maestro_items(f120_id) WHERE f120_id IS NOT NULL;
        CREATE INDEX idx_maestro_origen ON calidad.maestro_items(origen, activa);
        CREATE TABLE calidad.maestro_cargas (
          id INT IDENTITY(1,1) PRIMARY KEY,
          fecha NVARCHAR(30) NOT NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          archivo NVARCHAR(260) NULL,
          total INT NULL, nuevas INT NULL, cambiadas INT NULL, renombradas INT NULL,
          reactivadas INT NULL, inactivadas INT NULL, pendientes_llegaron INT NULL
        );
      `);
      const sembradas = await sembrarMaestro(db);
      console.log(`🆕 Tabla única de referencias creada en SQL Server (MIGRACIÓN #65): ${sembradas.pendientes} pendientes y ${sembradas.bases} bases.`);
    }
  } catch (e) {
    console.error('⚠️ Error creando la tabla única de referencias en SQL Server (MIGRACIÓN #65):', e.message);
  }

  // MIGRACIÓN #66 en SQL Server: columnas maestro_id y enlace con la tabla
  // única. La limpieza de datos (renombres, uniones y borrados) se hace en
  // SQLite, que es la base en uso; si la app se pasa a SQL Server, los datos
  // llegan ya limpios con la migración de datos.
  try {
    let agregadas = 0;
    for (const [tabla] of TABLAS_CON_REFERENCIA_66) {
      const t = await db.get(`SELECT OBJECT_ID('calidad.${tabla}', 'U') AS id`);
      if (!t || t.id == null) continue;
      const col = await db.get(`SELECT COL_LENGTH('calidad.${tabla}', 'maestro_id') AS largo`);
      if (!col || col.largo == null) { await db.exec(`ALTER TABLE calidad.${tabla} ADD maestro_id INT NULL;`); agregadas++; }
    }
    if (agregadas) {
      const r = await ligarMaestro66(db);
      console.log('🔗 Tablas conectadas a la tabla única en SQL Server (MIGRACIÓN #66): ' + Object.entries(r.ligadas).map(([k, v]) => `${k} ${v}`).join(', '));
    }
  } catch (e) {
    console.error('⚠️ Error conectando las tablas con la tabla única en SQL Server (MIGRACIÓN #66):', e.message);
  }

  // MIGRACIÓN #67 en SQL Server (ver agregarPendientes67).
  try {
    const t67 = await db.get("SELECT OBJECT_ID('calidad.maestro_items', 'U') AS id");
    if (t67 && t67.id != null) {
      const agregadas = await agregarPendientes67(db);
      if (agregadas.length) console.log('➕ Referencias agregadas como pendientes del ERP en SQL Server (MIGRACIÓN #67): ' + agregadas.join(', '));
    }
  } catch (e) {
    console.error('⚠️ Error agregando referencias pendientes en SQL Server (MIGRACIÓN #67):', e.message);
  }

  // MIGRACIÓN #68 (Novedades de planta) en SQL Server: mismas tablas que la
  // versión SQLite (ver inicializarBaseDatos).
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.novedades', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.novedades (
          id INT IDENTITY(1,1) PRIMARY KEY,
          fecha NVARCHAR(10) NOT NULL,
          hora NVARCHAR(8) NULL,
          area_id INT NULL,
          area_nombre NVARCHAR(200) NULL,
          lugar NVARCHAR(100) NULL,
          tipo NVARCHAR(60) NOT NULL,
          descripcion NVARCHAR(400) NOT NULL,
          prioridad NVARCHAR(10) NOT NULL,
          responsable NVARCHAR(100) NULL,
          estado NVARCHAR(20) NOT NULL DEFAULT 'Abierta',
          reportado_por INT NULL,
          reportado_por_nombre NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL,
          corregido_en NVARCHAR(30) NULL,
          corregido_por INT NULL,
          corregido_por_nombre NVARCHAR(200) NULL,
          nota_correccion NVARCHAR(400) NULL,
          verificado_en NVARCHAR(30) NULL,
          verificado_por INT NULL,
          verificado_por_nombre NVARCHAR(200) NULL,
          veces_reabierta INT DEFAULT 0,
          eliminado INT DEFAULT 0,
          eliminado_por INT NULL,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_novedades_estado ON calidad.novedades(estado);
        CREATE INDEX idx_novedades_fecha ON calidad.novedades(fecha);
      END
    `);
    await db.exec(`
      IF OBJECT_ID('calidad.novedades_fotos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.novedades_fotos (
          id INT IDENTITY(1,1) PRIMARY KEY,
          novedad_id INT NOT NULL REFERENCES calidad.novedades(id),
          momento NVARCHAR(10) NOT NULL,
          archivo NVARCHAR(200) NOT NULL,
          nombre_original NVARCHAR(260) NULL,
          creado_en NVARCHAR(30) NULL,
          creado_por INT NULL,
          creado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0
        );
        CREATE INDEX idx_novedades_fotos_nov ON calidad.novedades_fotos(novedad_id);
      END
    `);
    await db.exec(`
      IF OBJECT_ID('calidad.novedades_eventos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.novedades_eventos (
          id INT IDENTITY(1,1) PRIMARY KEY,
          novedad_id INT NOT NULL REFERENCES calidad.novedades(id),
          accion NVARCHAR(30) NOT NULL,
          detalle NVARCHAR(MAX) NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          fecha NVARCHAR(30) NULL
        );
        CREATE INDEX idx_novedades_eventos_nov ON calidad.novedades_eventos(novedad_id);
      END
    `);
    // 30/11/2026 (pedido por Julio): tipos Máquina / Proceso y prioridad por
    // color. Pasa las que se hayan guardado con los nombres anteriores.
    await db.run("UPDATE novedades SET prioridad = 'Rojo' WHERE prioridad = 'Ya'");
    await db.run("UPDATE novedades SET prioridad = 'Amarillo' WHERE prioridad = 'Hoy'");
    await db.run("UPDATE novedades SET prioridad = 'Verde' WHERE prioridad = 'Semana'");
    await db.run("UPDATE novedades SET tipo = 'Máquina' WHERE tipo = 'Equipo / máquina'");
    await db.run("UPDATE novedades SET tipo = 'Proceso' WHERE tipo NOT IN ('Máquina', 'Proceso')");
  } catch (e) {
    console.error('⚠️ Error creando tablas de Novedades de planta en SQL Server (MIGRACIÓN #68):', e.message);
  }

  // MIGRACIÓN #69 en SQL Server (ver completarSnc69).
  try {
    const t69 = await db.get("SELECT OBJECT_ID('calidad.snc', 'U') AS id");
    if (t69 && t69.id != null) {
      const col69 = await db.get("SELECT COL_LENGTH('calidad.snc', 'verificacion_programada') AS largo");
      const nuevas = !col69 || col69.largo == null;
      if (nuevas) await db.exec('ALTER TABLE calidad.snc ADD verificacion_programada NVARCHAR(10) NULL;');
      const colC = await db.get("SELECT COL_LENGTH('calidad.snc', 'contencion') AS largo");
      if (!colC || colC.largo == null) await db.exec('ALTER TABLE calidad.snc ADD contencion NVARCHAR(MAX) NULL;');
      await db.exec(`
        IF OBJECT_ID('calidad.snc_verificaciones', 'U') IS NULL
        BEGIN
          CREATE TABLE calidad.snc_verificaciones (
            id INT IDENTITY(1,1) PRIMARY KEY,
            snc_id INT NOT NULL REFERENCES calidad.snc(id),
            fecha NVARCHAR(10) NULL,
            resultado NVARCHAR(MAX) NULL,
            eficaz NVARCHAR(2) NULL,
            usuario_id INT NULL,
            usuario_nombre NVARCHAR(200) NULL,
            creado_en NVARCHAR(30) NULL
          );
          CREATE INDEX idx_snc_verif_snc ON calidad.snc_verificaciones(snc_id);
        END
      `);
      await completarSnc69(db, nuevas);
    }
  } catch (e) {
    console.error('⚠️ Error actualizando Salidas no conformes en SQL Server (MIGRACIÓN #69):', e.message);
  }

  // MIGRACIÓN #70 en SQL Server (ver la versión SQLite): columna aditiva.
  try {
    const col70 = await db.get("SELECT COL_LENGTH('calidad.usuarios', 'debe_cambiar_contrasena') AS largo");
    if (col70 && col70.largo == null) {
      await db.exec('ALTER TABLE calidad.usuarios ADD debe_cambiar_contrasena INT NOT NULL DEFAULT 0;');
      console.log('➕ Columna debe_cambiar_contrasena agregada a usuarios en SQL Server (MIGRACIÓN #70)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando debe_cambiar_contrasena a usuarios en SQL Server (MIGRACIÓN #70):', e.message);
  }

  // MIGRACIÓN #71 en SQL Server (ver la versión SQLite): columnas aditivas.
  try {
    const t71 = await db.get("SELECT OBJECT_ID('calidad.novedades', 'U') AS id");
    if (t71 && t71.id != null) {
      for (const def of ['referencia NVARCHAR(100)', 'descripcion_referencia NVARCHAR(400)', 'maestro_id INT', 'lote NVARCHAR(100)', 'cantidad_producida INT', 'cantidad_no_conforme INT', 'defecto_codigo NVARCHAR(30)', 'defecto_descripcion NVARCHAR(300)', 'accion_inmediata NVARCHAR(400)', 'snc_id INT']) {
        const nombre = def.split(' ')[0];
        const c = await db.get(`SELECT COL_LENGTH('calidad.novedades', '${nombre}') AS largo`);
        if (!c || c.largo == null) await db.exec(`ALTER TABLE calidad.novedades ADD ${def} NULL;`);
      }
      await db.exec(`IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_novedades_referencia' AND object_id = OBJECT_ID('calidad.novedades'))
        CREATE INDEX idx_novedades_referencia ON calidad.novedades(referencia);`);
    }
  } catch (e) {
    console.error('⚠️ Error agregando campos a Novedades de planta en SQL Server (MIGRACIÓN #71):', e.message);
  }

  // MIGRACIÓN #72 (Inspección de almacén) en SQL Server: mismas tablas.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.inspecciones', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.inspecciones (
          id INT IDENTITY(1,1) PRIMARY KEY,
          uid NVARCHAR(64) NOT NULL UNIQUE,
          consecutivo NVARCHAR(30) NOT NULL UNIQUE,
          anio INT NOT NULL,
          numero INT NOT NULL,
          almacen NVARCHAR(40) NOT NULL,
          tipo NVARCHAR(20) NULL,
          acompanante NVARCHAR(120) NULL,
          observacion NVARCHAR(600) NULL,
          iniciada_en NVARCHAR(30) NULL,
          terminada_en NVARCHAR(30) NULL,
          auditor_id INT NULL,
          auditor_nombre NVARCHAR(200) NULL,
          estado NVARCHAR(20) NOT NULL DEFAULT 'En curso',
          firma_nombre NVARCHAR(120) NULL,
          firma_archivo NVARCHAR(260) NULL,
          indice INT NULL,
          cerrada_por_nombre NVARCHAR(200) NULL,
          pdf_guardado_en NVARCHAR(30) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL,
          eliminado INT DEFAULT 0,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_inspecciones_almacen ON calidad.inspecciones(almacen);
      END
    `);
    await db.exec(`
      IF OBJECT_ID('calidad.inspecciones_hallazgos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.inspecciones_hallazgos (
          id INT IDENTITY(1,1) PRIMARY KEY,
          uid NVARCHAR(64) NOT NULL UNIQUE,
          inspeccion_id INT NOT NULL REFERENCES calidad.inspecciones(id),
          slot NVARCHAR(40) NOT NULL,
          categoria NVARCHAR(60) NOT NULL,
          criticidad NVARCHAR(10) NOT NULL,
          descripcion NVARCHAR(600) NOT NULL,
          referencia NVARCHAR(100) NULL,
          lote NVARCHAR(100) NULL,
          cantidad INT NULL,
          creado_en NVARCHAR(30) NULL,
          creado_por INT NULL,
          creado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0
        );
        CREATE INDEX idx_insp_hallazgos_insp ON calidad.inspecciones_hallazgos(inspeccion_id);
        CREATE INDEX idx_insp_hallazgos_slot ON calidad.inspecciones_hallazgos(slot);
      END
    `);
    await db.exec(`
      IF OBJECT_ID('calidad.inspecciones_fotos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.inspecciones_fotos (
          id INT IDENTITY(1,1) PRIMARY KEY,
          hallazgo_id INT NOT NULL REFERENCES calidad.inspecciones_hallazgos(id),
          archivo NVARCHAR(260) NOT NULL,
          nombre_original NVARCHAR(260) NULL,
          creado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_insp_fotos_hallazgo ON calidad.inspecciones_fotos(hallazgo_id);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Inspección de almacén en SQL Server (MIGRACIÓN #72):', e.message);
  }

  // MIGRACIÓN #73 en SQL Server (ver la versión SQLite): tabla nueva.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.formatos_registros', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.formatos_registros (
          id NVARCHAR(64) NOT NULL PRIMARY KEY,
          form_type NVARCHAR(20) NOT NULL,
          status NVARCHAR(30) NOT NULL,
          referencia NVARCHAR(300) NULL,
          area NVARCHAR(200) NULL,
          fecha NVARCHAR(30) NULL,
          estado NVARCHAR(200) NULL,
          tipo NVARCHAR(100) NULL,
          data_json NVARCHAR(MAX) NULL,
          pdf_nombre NVARCHAR(260) NULL,
          pdf_carpeta NVARCHAR(100) NULL,
          creado_por INT NULL,
          creado_por_nombre NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por INT NULL,
          actualizado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0,
          eliminado_por INT NULL,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_formatos_registros_actualizado ON calidad.formatos_registros(actualizado_en);
        CREATE INDEX idx_formatos_registros_creador ON calidad.formatos_registros(creado_por);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de Formularios digitales en SQL Server (MIGRACIÓN #73):', e.message);
  }

  // MIGRACIÓN #74 en SQL Server (ver la versión SQLite): columna aditiva.
  try {
    const t74 = await db.get("SELECT OBJECT_ID('calidad.formatos_registros', 'U') AS id");
    if (t74 && t74.id != null) {
      const c74 = await db.get("SELECT COL_LENGTH('calidad.formatos_registros', 'img_nombre') AS largo");
      if (!c74 || c74.largo == null) {
        await db.exec('ALTER TABLE calidad.formatos_registros ADD img_nombre NVARCHAR(260) NULL;');
        console.log('➕ Columna img_nombre agregada a formatos_registros en SQL Server (MIGRACIÓN #74)');
      }
    }
  } catch (e) {
    console.error('⚠️ Error agregando img_nombre a formatos_registros en SQL Server (MIGRACIÓN #74):', e.message);
  }

  // MIGRACIÓN #75 en SQL Server (ver la versión SQLite): columna aditiva.
  try {
    const t75 = await db.get("SELECT OBJECT_ID('calidad.novedades', 'U') AS id");
    if (t75 && t75.id != null) {
      const c75 = await db.get("SELECT COL_LENGTH('calidad.novedades', 'img_nombre') AS largo");
      if (!c75 || c75.largo == null) {
        await db.exec('ALTER TABLE calidad.novedades ADD img_nombre NVARCHAR(260) NULL;');
        console.log('➕ Columna img_nombre agregada a novedades en SQL Server (MIGRACIÓN #75)');
      }
    }
  } catch (e) {
    console.error('⚠️ Error agregando img_nombre a novedades en SQL Server (MIGRACIÓN #75):', e.message);
  }

  // MIGRACIÓN #76 en SQL Server (ver la versión SQLite): tabla nueva.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.informativos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.informativos (
          id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
          consecutivo NVARCHAR(30) NOT NULL UNIQUE,
          anio INT NOT NULL,
          numero INT NOT NULL,
          fecha NVARCHAR(10) NOT NULL,
          hora NVARCHAR(8) NOT NULL,
          titulo NVARCHAR(200) NOT NULL,
          texto NVARCHAR(MAX) NOT NULL,
          foto_archivo NVARCHAR(260) NULL,
          img_nombre NVARCHAR(260) NULL,
          img_generada_en NVARCHAR(30) NULL,
          creado_por INT NULL,
          creado_por_nombre NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por_nombre NVARCHAR(200) NULL,
          eliminado INT DEFAULT 0,
          eliminado_por INT NULL,
          eliminado_por_nombre NVARCHAR(200) NULL,
          eliminado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_informativos_fecha ON calidad.informativos(fecha);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de Reporte informativo en SQL Server (MIGRACIÓN #76):', e.message);
  }

  // MIGRACIÓN #77 en SQL Server (ver la versión SQLite): tabla nueva.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.informativos_fotos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.informativos_fotos (
          id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
          informativo_id INT NOT NULL,
          archivo NVARCHAR(260) NOT NULL,
          orden INT NOT NULL DEFAULT 0,
          creado_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_informativos_fotos_inf ON calidad.informativos_fotos(informativo_id);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de fotos del Reporte informativo en SQL Server (MIGRACIÓN #77):', e.message);
  }

  // MIGRACIÓN #79 en SQL Server: se borra Producción por Fábrica (tablas,
  // permiso calidad.ver y alertas de sincronización). Solo hace algo
  // mientras exista alguna de esas tablas. El respaldo en SQL Server lo hace
  // el administrador de la base (no hay VACUUM INTO).
  try {
    let borradas = 0;
    for (const t of TABLAS_PRODUCCION_SQLSERVER) {
      const existe = await db.get(`SELECT OBJECT_ID('calidad.${t}', 'U') AS id`);
      if (existe && existe.id != null) {
        await db.exec(`DROP TABLE calidad.${t};`);
        borradas++;
      }
    }
    const codigo = "SELECT id FROM calidad.permisos WHERE codigo = 'calidad.ver'";
    await db.exec(`DELETE FROM calidad.rol_permisos WHERE permiso_id IN (${codigo}); DELETE FROM calidad.permisos WHERE id IN (${codigo});`);
    await db.exec(`IF OBJECT_ID('calidad.whatsapp_alertas_config', 'U') IS NOT NULL DELETE FROM calidad.whatsapp_alertas_config WHERE tipo IN ('sync_falla_consecutiva', 'sync_recuperacion');`);
    if (borradas) console.log(`🗑️ Producción por Fábrica eliminado en SQL Server (MIGRACIÓN #79): ${borradas} tabla(s).`);
  } catch (e) {
    console.error('⚠️ Error eliminando Producción por Fábrica en SQL Server (MIGRACIÓN #79):', e.message);
  }

  // MIGRACIÓN #80 en SQL Server: se retiran 'gestion.ver' y
  // 'configuracion.logo' (de los roles y del catálogo). El respaldo en SQL
  // Server lo hace el administrador de la base (no hay VACUUM INTO).
  try {
    const codigos80 = "SELECT id FROM calidad.permisos WHERE codigo IN ('gestion.ver', 'configuracion.logo')";
    await db.exec(`DELETE FROM calidad.rol_permisos WHERE permiso_id IN (${codigos80}); DELETE FROM calidad.permisos WHERE id IN (${codigos80});`);
  } catch (e) {
    console.error('⚠️ Error retirando permisos sin uso en SQL Server (MIGRACIÓN #80):', e.message);
  }

  // MIGRACIÓN #81 en SQL Server (ver la versión SQLite): marca de fecha de
  // verificación puesta a mano y SNC compartidas (posibles repetidas).
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.snc', 'verificacion_programada_manual') AS largo");
    const nueva = !existe || existe.largo == null;
    if (nueva) await db.exec('ALTER TABLE calidad.snc ADD verificacion_programada_manual INT NOT NULL DEFAULT 0;');
    await db.exec(`
      IF OBJECT_ID('calidad.snc_compartidas', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.snc_compartidas (
          snc_id INT NOT NULL REFERENCES calidad.snc(id),
          usuario_id INT NOT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          PRIMARY KEY (snc_id, usuario_id)
        );
      END
    `);
    if (nueva) await programarVerificaciones81(db);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #81 de Salidas no conformes en SQL Server:', e.message);
  }

  // MIGRACIÓN #82 en SQL Server (ver la versión SQLite): Metrología —
  // historial de inspecciones congelado y registro de cargas desde Excel.
  try {
    for (const [col, tipo] of COLUMNAS_INSP_82) {
      const existe = await db.get(`SELECT COL_LENGTH('calidad.moldes_medidas_detalle', '${col}') AS largo`);
      if (!existe || existe.largo == null) {
        await db.exec(`ALTER TABLE calidad.moldes_medidas_detalle ADD ${col} ${tipo === 'TEXT' ? 'NVARCHAR(50)' : 'FLOAT'} NULL;`);
      }
    }
    await db.exec(SQL_CONGELAR_MEDIDAS_82.replace(/moldes_medidas_detalle/g, 'calidad.moldes_medidas_detalle').replace(/moldes_cotas/g, 'calidad.moldes_cotas'));
    await db.exec(`
      IF OBJECT_ID('calidad.metrologia_cargas', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.metrologia_cargas (
          id INT IDENTITY(1,1) PRIMARY KEY,
          archivo NVARCHAR(260) NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          fecha NVARCHAR(30) NULL,
          resumen NVARCHAR(MAX) NULL
        );
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #82 de Metrología en SQL Server:', e.message);
  }

  // MIGRACIÓN #83 en SQL Server (ver la versión SQLite): SNC — causa raíz
  // verificada y causas descartadas por una verificación no eficaz.
  try {
    for (const [tabla, col, tipo] of [
      ['calidad.snc_ideas', 'descartada_verif_en', 'NVARCHAR(30)'],
      ['calidad.snc_verificaciones', 'causa_id', 'INT'],
      ['calidad.snc_verificaciones', 'causa_texto', 'NVARCHAR(500)'],
    ]) {
      const existe = await db.get(`SELECT COL_LENGTH('${tabla}', '${col}') AS largo`);
      if (!existe || existe.largo == null) await db.exec(`ALTER TABLE ${tabla} ADD ${col} ${tipo} NULL;`);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #83 de Salidas no conformes en SQL Server:', e.message);
  }

  // MIGRACIÓN #84 en SQL Server (ver la versión SQLite): verificación por acción.
  try {
    for (const [tabla, col, tipo] of [
      ['calidad.snc_verificaciones', 'accion_id', 'INT'],
      ['calidad.snc_acciones', 'verif_programada_manual', 'NVARCHAR(10)'],
    ]) {
      const existe = await db.get(`SELECT COL_LENGTH('${tabla}', '${col}') AS largo`);
      if (!existe || existe.largo == null) await db.exec(`ALTER TABLE ${tabla} ADD ${col} ${tipo} NULL;`);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #84 de Salidas no conformes en SQL Server:', e.message);
  }

  // MIGRACIÓN #85 en SQL Server (ver la versión SQLite): referencias de molde ocultas.
  try {
    for (const [col, tipo] of [['eliminada', 'INT NOT NULL DEFAULT 0'], ['eliminada_en', 'NVARCHAR(30) NULL'], ['eliminada_codigo', 'NVARCHAR(200) NULL'], ['pasada_a_id', 'INT NULL']]) {
      const existe = await db.get(`SELECT COL_LENGTH('calidad.moldes_referencias', '${col}') AS largo`);
      if (!existe || existe.largo == null) await db.exec(`ALTER TABLE calidad.moldes_referencias ADD ${col} ${tipo};`);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #85 de Metrología en SQL Server:', e.message);
  }

  // MIGRACIÓN #86 en SQL Server (ver la versión SQLite): observación de la inspección.
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.moldes_inspecciones', 'observacion') AS largo");
    if (!existe || existe.largo == null) await db.exec('ALTER TABLE calidad.moldes_inspecciones ADD observacion NVARCHAR(MAX) NULL;');
    await db.exec(`
      IF OBJECT_ID('calidad.moldes_observaciones_historial', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.moldes_observaciones_historial (
          id INT IDENTITY(1,1) PRIMARY KEY,
          inspeccion_id INT NOT NULL,
          texto_anterior NVARCHAR(MAX) NULL,
          texto_nuevo NVARCHAR(MAX) NULL,
          motivo NVARCHAR(1000) NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          fecha NVARCHAR(30) NULL
        );
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #86 de Metrología en SQL Server:', e.message);
  }

  // MIGRACIÓN #87 en SQL Server (ver la versión SQLite): máquina de la inspección.
  try {
    const existe = await db.get("SELECT COL_LENGTH('calidad.moldes_inspecciones', 'maquina') AS largo");
    if (!existe || existe.largo == null) await db.exec('ALTER TABLE calidad.moldes_inspecciones ADD maquina INT NULL;');
    await db.exec(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_moldes_insp_fecha_maquina' AND object_id = OBJECT_ID('calidad.moldes_inspecciones'))
        CREATE INDEX idx_moldes_insp_fecha_maquina ON calidad.moldes_inspecciones(fecha, maquina);
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #87 de Metrología en SQL Server:', e.message);
  }

  // MIGRACIÓN #88 en SQL Server (ver la versión SQLite): observación fija de la referencia.
  try {
    for (const [col, tipo] of [['observacion_fija', 'NVARCHAR(MAX) NULL'], ['observacion_fija_en', 'NVARCHAR(30) NULL'], ['observacion_fija_por', 'NVARCHAR(200) NULL']]) {
      const existe = await db.get(`SELECT COL_LENGTH('calidad.moldes_referencias', '${col}') AS largo`);
      if (!existe || existe.largo == null) await db.exec(`ALTER TABLE calidad.moldes_referencias ADD ${col} ${tipo};`);
    }
    await db.exec(`
      IF OBJECT_ID('calidad.moldes_observacion_fija_historial', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.moldes_observacion_fija_historial (
          id INT IDENTITY(1,1) PRIMARY KEY,
          referencia_id INT NOT NULL,
          texto_anterior NVARCHAR(MAX) NULL,
          texto_nuevo NVARCHAR(MAX) NULL,
          motivo NVARCHAR(1000) NULL,
          usuario_id INT NULL,
          usuario_nombre NVARCHAR(200) NULL,
          fecha NVARCHAR(30) NULL
        );
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #88 de Metrología en SQL Server:', e.message);
  }

  // MIGRACIÓN #90 en SQL Server (ver la versión SQLite): metas del Tablero de calidad.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.tablero_calidad_metas', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.tablero_calidad_metas (
          clave NVARCHAR(20) NOT NULL PRIMARY KEY,
          meta FLOAT NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por NVARCHAR(200) NULL
        );
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #90 del Tablero de calidad en SQL Server:', e.message);
  }

  // MIGRACIÓN #91 en SQL Server (ver la versión SQLite): reclamo a proveedor en SNC.
  try {
    for (const [col, tipo] of [
      ['origen', 'NVARCHAR(20)'], ['proveedor', 'NVARCHAR(200)'], ['oc_factura', 'NVARCHAR(100)'],
      ['lote_proveedor', 'NVARCHAR(100)'], ['fecha_recibo', 'NVARCHAR(10)'], ['iso_lote_id', 'NVARCHAR(100)'],
      ['reclamo_enviado', 'NVARCHAR(10)'], ['reclamo_limite', 'NVARCHAR(10)'], ['reclamo_enviado_por', 'NVARCHAR(200)'],
    ]) {
      const existe = await db.get(`SELECT COL_LENGTH('calidad.snc', '${col}') AS largo`);
      if (!existe || existe.largo == null) await db.exec(`ALTER TABLE calidad.snc ADD ${col} ${tipo} NULL;`);
    }
    await db.exec(`
      IF OBJECT_ID('calidad.snc_reclamo_respuestas', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.snc_reclamo_respuestas (
          id INT IDENTITY(1,1) PRIMARY KEY,
          snc_id INT NOT NULL REFERENCES calidad.snc(id),
          fecha_respuesta NVARCHAR(10) NULL,
          causa NVARCHAR(MAX) NULL,
          accion NVARCHAR(MAX) NULL,
          fecha_accion NVARCHAR(10) NULL,
          archivo NVARCHAR(300) NULL,
          nombre_original NVARCHAR(300) NULL,
          registrado_por_id INT NULL,
          registrado_por_nombre NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          verif_fecha NVARCHAR(10) NULL,
          verif_resultado NVARCHAR(MAX) NULL,
          verif_eficaz NVARCHAR(2) NULL,
          verif_usuario_nombre NVARCHAR(200) NULL,
          verif_en NVARCHAR(30) NULL
        );
        CREATE INDEX idx_snc_reclamo_resp_snc ON calidad.snc_reclamo_respuestas(snc_id);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #91 de Salidas no conformes en SQL Server:', e.message);
  }

  // MIGRACIÓN #92 en SQL Server (ver la versión SQLite): una sola tabla de
  // referencias. Pasa el plan de muestreo, el tipo de inspección y el estado
  // en Muestreo a maestro_items y renombra iso_referencias a
  // iso_referencias_antes_92. En SQL Server iso_lotes no tiene llave hacia
  // iso_referencias.
  try {
    const iso92 = await db.get("SELECT OBJECT_ID('calidad.iso_referencias', 'U') AS id");
    const respaldo92 = await db.get("SELECT OBJECT_ID('calidad.iso_referencias_antes_92', 'U') AS id");
    const maestro92 = await db.get("SELECT OBJECT_ID('calidad.maestro_items', 'U') AS id");
    if (iso92 && iso92.id != null && (!respaldo92 || respaldo92.id == null) && maestro92 && maestro92.id != null) {
      for (const [col, def] of [['plan_muestreo', "NVARCHAR(100) NULL DEFAULT N'General' WITH VALUES"], ['tipo_inspeccion', "NVARCHAR(20) NULL DEFAULT N'Normal' WITH VALUES"], ['muestreo_estado', "NVARCHAR(20) NULL DEFAULT N'Activo' WITH VALUES"]]) {
        const existe = await db.get(`SELECT COL_LENGTH('calidad.maestro_items', '${col}') AS largo`);
        if (!existe || existe.largo == null) await db.exec(`ALTER TABLE calidad.maestro_items ADD ${col} ${def};`);
      }
      await db.exec(`
        BEGIN TRANSACTION;
        UPDATE m SET m.plan_muestreo = ISNULL(r.tipo_producto, N'General'), m.tipo_inspeccion = ISNULL(r.tipo_inspeccion, N'Normal'),
               m.muestreo_estado = CASE WHEN r.estado = N'Inactivo' THEN N'Inactivo' ELSE N'Activo' END
          FROM calidad.maestro_items m JOIN calidad.iso_referencias r ON r.maestro_id = m.id;
        UPDATE calidad.maestro_items SET muestreo_estado = NULL
          WHERE (origen = N'BASE' OR activa = 0) AND id NOT IN (SELECT maestro_id FROM calidad.iso_referencias WHERE maestro_id IS NOT NULL);
        EXEC sp_rename 'calidad.iso_referencias', 'iso_referencias_antes_92';
        COMMIT TRANSACTION;
      `);
      console.log('🔗 Referencias de Muestreo unidas a la tabla única en SQL Server (MIGRACIÓN #92).');
    }
  } catch (e) {
    console.error('⚠️ Error uniendo las referencias de Muestreo en SQL Server (MIGRACIÓN #92):', e.message);
  }

  // MIGRACIÓN #95 en SQL Server (11/12/2026, pedido por Julio): Novedades de
  // planta — la descripción y "Qué se hizo de inmediato" pasan de 300 a 1.000
  // caracteres (en SQLite son TEXT y no tienen límite). Solo agranda las
  // columnas: no cambia datos.
  try {
    const tNov = await db.get("SELECT OBJECT_ID('calidad.novedades', 'U') AS id");
    if (tNov && tNov.id != null) {
      for (const [col, nulo] of [['descripcion', 'NOT NULL'], ['accion_inmediata', 'NULL']]) {
        const largo = await db.get(`SELECT COL_LENGTH('calidad.novedades', '${col}') AS largo`);
        // COL_LENGTH devuelve bytes (2 por carácter en NVARCHAR); -1 = MAX.
        if (largo && largo.largo != null && largo.largo !== -1 && largo.largo < 2000) {
          await db.exec(`ALTER TABLE calidad.novedades ALTER COLUMN ${col} NVARCHAR(1000) ${nulo};`);
        }
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #95 de Novedades en SQL Server:', e.message);
  }

  // MIGRACIÓN #96 en SQL Server (ver la versión SQLite): prefijos del flujo de rechazos.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.tablero_calidad_prefijos', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.tablero_calidad_prefijos (
          prefijo NVARCHAR(10) NOT NULL PRIMARY KEY,
          area NVARCHAR(60) NOT NULL,
          color NVARCHAR(10) NOT NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por NVARCHAR(200) NULL
        );
      END
      IF OBJECT_ID('calidad.tablero_calidad_ajustes', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.tablero_calidad_ajustes (
          clave NVARCHAR(60) NOT NULL PRIMARY KEY,
          valor NVARCHAR(400) NULL,
          actualizado_en NVARCHAR(30) NULL,
          actualizado_por NVARCHAR(200) NULL
        );
      END
    `);
    const n96 = await db.get('SELECT COUNT(*) AS n FROM tablero_calidad_prefijos');
    if (!n96 || !Number(n96.n)) {
      const { PREFIJOS_POR_DEFECTO } = require('../utils/flujoRechazos');
      for (const p of PREFIJOS_POR_DEFECTO) {
        await db.run('INSERT INTO tablero_calidad_prefijos (prefijo, area, color, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?, ?)', [p.prefijo, p.area, p.color, ahoraISO(), 'Sistema (MIGRACIÓN #96)']);
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #96 del Tablero de calidad en SQL Server:', e.message);
  }

  // MIGRACIÓN #97 en SQL Server (ver la versión SQLite): datos del lote de
  // Superficie/manual para el muestreo hecho desde Valores y Cableado.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.valores_muestreo_lotes', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.valores_muestreo_lotes (
          id_lote NVARCHAR(100) NOT NULL PRIMARY KEY,
          referencia NVARCHAR(200) NOT NULL,
          referencia_superficie NVARCHAR(200) NULL,
          cantidad_lote INT NULL,
          fecha_entrega NVARCHAR(30) NULL,
          maquina NVARCHAR(100) NULL,
          op NVARCHAR(100) NULL,
          operario NVARCHAR(200) NULL,
          origen NVARCHAR(20) NOT NULL DEFAULT N'Manual',
          creado_por NVARCHAR(200) NULL,
          creado_en NVARCHAR(30) NULL,
          actualizado_por NVARCHAR(200) NULL,
          actualizado_en NVARCHAR(30) NULL
        );
      END
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_valores_muestreo_lotes_ref' AND object_id = OBJECT_ID('calidad.valores_muestreo_lotes'))
      BEGIN
        CREATE INDEX idx_valores_muestreo_lotes_ref ON calidad.valores_muestreo_lotes(referencia);
      END
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #97 de muestreo de Valores y Cableado en SQL Server:', e.message);
  }

  // MIGRACIÓN #98 en SQL Server (ver la versión SQLite): duración real del
  // muestreo hecho desde Valores y Cableado.
  try {
    await db.exec(`IF COL_LENGTH('calidad.iso_muestreos', 'duracion_segundos') IS NULL ALTER TABLE calidad.iso_muestreos ADD duracion_segundos INT NULL;`);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #98 de duración de muestreos en SQL Server:', e.message);
  }

  // MIGRACIÓN #99 en SQL Server (ver la versión SQLite): foto de organización
  // del circuito en la canasta en elec_config_cableado.
  try {
    await db.exec(`IF OBJECT_ID('calidad.elec_config_cableado', 'U') IS NOT NULL AND COL_LENGTH('calidad.elec_config_cableado', 'foto_organizacion') IS NULL ALTER TABLE calidad.elec_config_cableado ADD foto_organizacion NVARCHAR(260) NULL;`);
  } catch (e) {
    console.error('Error en la MIGRACION #99 de foto de organizacion en SQL Server:', e.message);
  }

  const nuevos78 = await permisosValores78SonNuevos(db);
  const nuevo89 = await permisoVerObservacion89EsNuevo(db);
  const nuevo93 = await permisoVerTodasNovedades93EsNuevo(db);
  const nuevo97 = await permisoMuestrearValores97EsNuevo(db);
  const nuevo99 = await permisoFotoOrganizacion99EsNuevo(db);
  for (const p of PERMISOS_DISPONIBLES) {
    await db.run('INSERT OR IGNORE INTO permisos (codigo, descripcion) VALUES (?, ?)', [p.codigo, p.descripcion]);
  }
  await db.run("INSERT OR IGNORE INTO roles (nombre, descripcion, es_sistema) VALUES ('admin', 'Administrador total', 1)");
  // MIGRACIÓN #94: 'inspector' y 'operario' ya no se crean.
  for (const r of ROLES_POR_DEFECTO) {
    const rolRow = await db.get('SELECT id FROM roles WHERE nombre = ?', [r.nombre]);
    if (!rolRow) continue;
    for (const codigo of r.permisos) {
      const permRow = await db.get('SELECT id FROM permisos WHERE codigo = ?', [codigo]);
      if (permRow) {
        await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolRow.id, permRow.id]);
      }
    }
  }
  if (nuevos78) await repartirPermisosValores78(db);
  // MIGRACIÓN #89: ver repartirPermisoVerObservacion89() más arriba.
  if (nuevo89) await repartirPermisoVerObservacion89(db, false);
  // MIGRACIÓN #93: ver repartirPermisoVerTodasNovedades93() más arriba.
  if (nuevo93) await repartirPermisoVerTodasNovedades93(db, false);
  // MIGRACIÓN #97: ver repartirPermisoMuestrearValores97() más arriba.
  if (nuevo97) await repartirPermisoMuestrearValores97(db, false);
  // MIGRACIÓN #99: ver repartirPermisoFotoOrganizacion99() más arriba.
  if (nuevo99) await repartirPermisoFotoOrganizacion99(db, false);
  // MIGRACIÓN #94: ver eliminarRolesInspectorOperario94() más arriba.
  await eliminarRolesInspectorOperario94(db, false);

  const count = await db.get('SELECT COUNT(*) as total FROM usuarios');
  if (count.total === 0) {
    const adminRol = await db.get("SELECT id FROM roles WHERE nombre = 'admin'");
    await db.run('INSERT INTO usuarios (nombre, usuario, contrasena, rol_id, created_at, debe_cambiar_contrasena) VALUES (?, ?, ?, ?, ?, 1)',
      ['Administrador', 'admin', await bcrypt.hash('admin123', SALT_ROUNDS), adminRol.id, ahoraISO()]);
    // MIGRACIÓN #94: solo el administrador (ya no hay roles inspector/operario).
    console.log('👤 Usuario inicial admin creado (debe cambiar la contraseña al primer ingreso).');
  }

  await migrarContrasenasAntiguas();
  // importarCsvMetrologia() no se ejecuta aquí: es la carga inicial de planos
  // y cotas desde CSV, que ya se hizo en SQLite y llegó con la migración de
  // datos. Se revisa en el módulo M04 (Metrología).
  await recargarPermisos();
  console.log('✅ Base de datos lista (SQL Server).');
  return db;
}

async function inicializarBaseDatos() {
  // Migración a SQL Server (M00): con MOTOR_BD=sqlserver la app arranca
  // contra SQL Server; si no, sigue exactamente igual que siempre (SQLite).
  if (motorBd() === 'sqlserver') return inicializarSqlServer();

  const db = await open({
    filename: DB_PATH,
    driver: sqlite3.Database,
    mode: sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE
  });
  db.configure('busyTimeout', 5000);
  await db.run('PRAGMA journal_mode = WAL;');
  // Rendimiento (Fase 1, auditoría 10/12/2026): la base vive en la unidad de
  // red (P:), donde cada fsync es caro. Con WAL, synchronous=NORMAL sigue
  // protegiendo la base de corrupción ante un cierre de la app; solo podría
  // perderse la última transacción si se corta la energía del equipo en ese
  // instante (antes, con FULL, se esperaba el disco en cada guardado).
  // cache_size negativo = KB de memoria: 32 MB en vez de los 2 MB por
  // defecto, para no releer por red las mismas páginas.
  await db.run('PRAGMA synchronous = NORMAL;');
  await db.run('PRAGMA cache_size = -32768;');
  await db.run('PRAGMA foreign_keys = ON;');
  console.log('📦 Conexión a SQLite establecida (WAL mode, synchronous=NORMAL, cache=32MB, busyTimeout=5000ms, FK=ON).');
  setDb(db);

  // MIGRACIÓN #63 (24/11/2026): el módulo Reportes (Comunicados, Problemas y
  // Trazabilidad de soluciones) se eliminó con sus tablas. Las migraciones
  // viejas que creaban o cambiaban esas tablas (#25 a #48) se saltan cuando
  // ya existe la marca, para que no las vuelvan a crear en cada arranque.
  await db.exec('CREATE TABLE IF NOT EXISTS modulos_eliminados (nombre TEXT PRIMARY KEY, fecha DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const reportesEliminado = !!(await db.get("SELECT 1 AS si FROM modulos_eliminados WHERE nombre = 'reportes'"));
  // MIGRACIÓN #79 (04/12/2026): igual con "Producción por Fábrica" (marca
  // 'produccion'): las migraciones viejas de sus tablas (#20, #21, #22, #44
  // y #44b) se saltan para no volver a crearlas.
  const produccionEliminado = !!(await db.get("SELECT 1 AS si FROM modulos_eliminados WHERE nombre = 'produccion'"));
  // MIGRACIÓN #92 (09/12/2026): marca 'iso_referencias' = las referencias de
  // Muestreo ya viven en la tabla única (maestro_items) y iso_referencias
  // quedó como iso_referencias_antes_92. Con la marca, lo que creaba o
  // cambiaba iso_referencias (tabla base, #41 y #58) se salta.
  const isoReferenciasUnidas = !!(await db.get("SELECT 1 AS si FROM modulos_eliminados WHERE nombre = 'iso_referencias'"));
  if (!isoReferenciasUnidas) {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS iso_referencias (
        nombre TEXT PRIMARY KEY,
        tipo_producto TEXT NOT NULL,
        estado TEXT DEFAULT 'Activo'
      );
    `);
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT UNIQUE NOT NULL,
      descripcion TEXT,
      es_sistema INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS permisos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT UNIQUE NOT NULL,
      descripcion TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rol_permisos (
      rol_id INTEGER NOT NULL,
      permiso_id INTEGER NOT NULL,
      PRIMARY KEY (rol_id, permiso_id),
      FOREIGN KEY (rol_id) REFERENCES roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permiso_id) REFERENCES permisos(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      usuario TEXT UNIQUE NOT NULL,
      contrasena TEXT NOT NULL,
      rol_id INTEGER REFERENCES roles(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS recomendaciones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referencia TEXT NOT NULL,
      recomendacion TEXT NOT NULL,
      usuario_id INTEGER,
      usuario_nombre TEXT,
      fecha_creacion DATETIME DEFAULT CURRENT_TIMESTAMP,
      eliminada INTEGER DEFAULT 0,
      eliminada_por INTEGER,
      fecha_eliminacion DATETIME,
      FOREIGN KEY (usuario_id) REFERENCES usuarios(id),
      FOREIGN KEY (eliminada_por) REFERENCES usuarios(id)
    );
    CREATE TABLE IF NOT EXISTS referencias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo_base TEXT UNIQUE NOT NULL,
      creado_por INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (creado_por) REFERENCES usuarios(id)
    );
    CREATE TABLE IF NOT EXISTS versiones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referencia_id INTEGER NOT NULL,
      version TEXT NOT NULL,
      imagen_ruta TEXT,
      estado TEXT CHECK(estado IN ('activa', 'obsoleta')) DEFAULT 'activa',
      creado_por INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      necesita_prueba INTEGER DEFAULT 0,
      FOREIGN KEY (referencia_id) REFERENCES referencias(id),
      FOREIGN KEY (creado_por) REFERENCES usuarios(id)
    );
    -- seguimiento_cambios se quitó de aquí: se unificó en registro_cambios
    -- (ver MIGRACIÓN #8/#9 más abajo). Si esta línea llegara a faltar en
    -- este archivo alguna vez y alguien la reintrodujera sin querer, la
    -- MIGRACIÓN #9 la volvería a eliminar en el siguiente arranque.
     CREATE TABLE IF NOT EXISTS observaciones (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       referencia_id INTEGER NOT NULL UNIQUE,
       observacion TEXT,
       actualizado_por INTEGER,
       actualizado_en DATETIME,
       FOREIGN KEY (referencia_id) REFERENCES referencias(id) ON DELETE CASCADE,
       FOREIGN KEY (actualizado_por) REFERENCES usuarios(id)
     );
     CREATE TABLE IF NOT EXISTS whatsapp_registros (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       telefono TEXT NOT NULL,
       tipo TEXT NOT NULL,
       area_id INTEGER,
       area_nombre TEXT,
       entrada TEXT,
       salida TEXT,
       duracion TEXT,
       timestamp_entrada DATETIME,
       timestamp_salida DATETIME,
       cerrado_por_admin INTEGER DEFAULT 0
     );
     CREATE TABLE IF NOT EXISTS whatsapp_sesiones_activas (
       telefono TEXT PRIMARY KEY,
       area_id INTEGER,
       area_nombre TEXT,
       entrada TEXT,
       entrada_raw DATETIME
     );
     CREATE TABLE IF NOT EXISTS moldes_referencias (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       codigo_base TEXT UNIQUE NOT NULL,
       creado_por INTEGER,
       created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
       FOREIGN KEY (creado_por) REFERENCES usuarios(id)
     );
     CREATE TABLE IF NOT EXISTS moldes_versiones (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       referencia_id INTEGER NOT NULL,
       version TEXT NOT NULL,
       archivo_ruta TEXT,
       estado TEXT CHECK(estado IN ('activa', 'obsoleta')) DEFAULT 'activa',
       creado_por INTEGER,
       created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
       FOREIGN KEY (referencia_id) REFERENCES moldes_referencias(id) ON DELETE CASCADE,
       FOREIGN KEY (creado_por) REFERENCES usuarios(id)
     );
     CREATE TABLE IF NOT EXISTS moldes_cotas (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       referencia_id INTEGER NOT NULL,
       cota TEXT NOT NULL,
       medida_estandar REAL NOT NULL,
       tolerancia REAL NOT NULL,
       tolerancia_maxima REAL NOT NULL,
       tolerancia_minima REAL NOT NULL,
       FOREIGN KEY (referencia_id) REFERENCES moldes_referencias(id) ON DELETE CASCADE
     );
     CREATE TABLE IF NOT EXISTS moldes_inspecciones (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       referencia_id INTEGER NOT NULL,
       fecha TEXT NOT NULL,
       responsable TEXT NOT NULL,
       lote TEXT,
       molde TEXT,
       imagen_evidencia TEXT,
       creado_por INTEGER,
       created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
       FOREIGN KEY (referencia_id) REFERENCES moldes_referencias(id) ON DELETE CASCADE,
       FOREIGN KEY (creado_por) REFERENCES usuarios(id)
     );
     CREATE TABLE IF NOT EXISTS moldes_medidas_detalle (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       inspeccion_id INTEGER NOT NULL,
       cota_id INTEGER NOT NULL,
       medida_real REAL NOT NULL,
       estado TEXT CHECK(estado IN ('CONFORME', 'FUERA DE TOLERANCIA')) NOT NULL,
       imagen_evidencia TEXT,
       FOREIGN KEY (inspeccion_id) REFERENCES moldes_inspecciones(id) ON DELETE CASCADE,
       FOREIGN KEY (cota_id) REFERENCES moldes_cotas(id) ON DELETE CASCADE
     );
     -- moldes_seguimiento_cambios se quitó de aquí por la misma razón que
     -- seguimiento_cambios arriba: unificado en registro_cambios.
     -- Módulo de Garantías: estas 3 tablas ya existían con datos en base_datos.db,
     -- pero nunca se creaban aquí en el script de inicialización. Se agregan con
     -- IF NOT EXISTS (no toca ni borra nada de lo que ya tienes) para que el
     -- módulo también funcione en una instalación nueva o si se restaura una
     -- base de datos vacía.
     CREATE TABLE IF NOT EXISTS garantias (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       no_garantia TEXT,
       fecha_reporte TEXT,
       responsable TEXT,
       vendedor_distribuidor TEXT,
       memorando TEXT,
       op_pedido TEXT,
       cliente TEXT,
       nit_cliente TEXT,
       ciudad TEXT,
       remision TEXT,
       referencia TEXT,
       cantidad INTEGER,
       tipo_solicitud TEXT,
       observaciones TEXT,
       fecha_revision TEXT,
       estado TEXT,
       lote_fecha TEXT,
       problema TEXT,
       quien_aprobo_rechazo TEXT,
       observacion_calidad TEXT,
       tipo_circuito TEXT,
       fecha_creacion TEXT
     );
     CREATE TABLE IF NOT EXISTS clientes (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       nit TEXT,
       razon_social TEXT,
       codigo_vendedor TEXT,
       nombre_vendedor TEXT,
       ciudad TEXT
     );
     CREATE TABLE IF NOT EXISTS referencias_pt (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       referencia TEXT,
       linea_base TEXT,
       tipo_circuito TEXT
     );
     -- Módulo de Muestreos ISO 2859-1: viene de integrar una app aparte
     -- (iso2859-app) que ya tenía datos reales en uso (referencias,
     -- tipificación de defectos, lotes y muestreos). Todas las tablas usan
     -- el prefijo "iso_" para no chocar con nombres ya existentes en esta
     -- base de datos (por ejemplo, "referencias" ya es la tabla de
     -- referencias de circuitos SMD — nada que ver con las referencias de
     -- producto de este módulo). Los datos históricos de la app anterior se
     -- copian aparte con scripts/migrar_iso2859.js (no aquí), porque ese es
     -- un paso de una sola vez con su propio archivo fuente, no algo que
     -- deba correr en cada arranque del servidor.
     -- iso_referencias: desde la MIGRACIÓN #92 se crea más arriba solo si
     -- todavía no se unió a la tabla única (ver isoReferenciasUnidas).
     CREATE TABLE IF NOT EXISTS iso_planes_muestreo (
       producto TEXT PRIMARY KEY,
       nivel_inspeccion TEXT NOT NULL,
       nca_mayores REAL NOT NULL,
       nca_menores REAL NOT NULL,
       nca_criticos REAL NOT NULL
     );
     CREATE TABLE IF NOT EXISTS iso_tipificacion_defectos (
       id INTEGER PRIMARY KEY,
       codigo TEXT UNIQUE NOT NULL,
       area TEXT NOT NULL,
       descripcion TEXT,
       estado TEXT,
       severidad TEXT DEFAULT 'Menor' CHECK(severidad IN ('Crítico','Mayor','Menor'))
     );
     CREATE TABLE IF NOT EXISTS iso_areas (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       nombre TEXT NOT NULL,
       modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion','Ambos')),
       estado TEXT DEFAULT 'Activo'
     );
     CREATE TABLE IF NOT EXISTS iso_revisiones (
       id_revision INTEGER PRIMARY KEY AUTOINCREMENT,
       numero_revision TEXT UNIQUE NOT NULL,
       referencia TEXT NOT NULL,
       cantidad_programada INTEGER,
       maquina TEXT,
       fecha_inicio TEXT DEFAULT (datetime('now','localtime'))
     );
     CREATE TABLE IF NOT EXISTS iso_lotes (
       id_lote TEXT PRIMARY KEY,
       referencia TEXT NOT NULL REFERENCES iso_referencias(nombre),
       modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion')),
       cantidad_total INTEGER NOT NULL,
       metodo_en_proceso TEXT,
       fecha_creacion TEXT DEFAULT (datetime('now','localtime')),
       estado_final TEXT DEFAULT 'Pendiente' CHECK(estado_final IN ('Pendiente','Aceptado','Aceptado_con_obs','Rechazado','Cerrado_sin_auditoria','Reclasificado','Reparacion')),
       plan_actual TEXT DEFAULT 'Normal',
       id_revision INTEGER REFERENCES iso_revisiones(id_revision),
       proveedor TEXT,
       oc_factura TEXT,
       maquina TEXT,
       cierre_tipo TEXT CHECK(cierre_tipo IN ('automatico','manual')),
       cierre_motivo TEXT,
       cerrado_por TEXT,
       fecha_cierre TEXT
     );
     CREATE TABLE IF NOT EXISTS iso_muestreos (
       id_muestreo INTEGER PRIMARY KEY AUTOINCREMENT,
       id_lote TEXT NOT NULL REFERENCES iso_lotes(id_lote),
       tipo TEXT NOT NULL CHECK(tipo IN ('Primera_Pieza','En_Proceso','Final')),
       fecha_hora TEXT DEFAULT (datetime('now','localtime')),
       analista TEXT NOT NULL,
       cantidad_muestreada INTEGER NOT NULL,
       decision TEXT NOT NULL,
       observaciones TEXT,
       turno TEXT,
       area TEXT,
       operario TEXT,
       piezas_reclasificadas INTEGER DEFAULT 0,
       piezas_reparadas INTEGER DEFAULT 0
     );
     CREATE TABLE IF NOT EXISTS iso_defectos_encontrados (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       id_muestreo INTEGER NOT NULL REFERENCES iso_muestreos(id_muestreo),
       codigo_defecto TEXT NOT NULL REFERENCES iso_tipificacion_defectos(codigo),
       cantidad INTEGER NOT NULL DEFAULT 1
     );
     -- iso_historial_planes (y su índice idx_iso_historial_ref) se quitaron
     -- de aquí por la misma razón: unificado en registro_cambios.
     CREATE INDEX IF NOT EXISTS idx_iso_muestreo_lote ON iso_muestreos(id_lote);
     CREATE INDEX IF NOT EXISTS idx_iso_defecto_muestreo ON iso_defectos_encontrados(id_muestreo);
     CREATE INDEX IF NOT EXISTS idx_iso_lotes_referencia ON iso_lotes(referencia);
     CREATE INDEX IF NOT EXISTS idx_iso_lotes_modulo ON iso_lotes(modulo);
     CREATE INDEX IF NOT EXISTS idx_iso_muestreos_fecha ON iso_muestreos(fecha_hora);
   `);

  // MIGRACIÓN #1: moldes_medidas_detalle — agregar columna imagen_evidencia
  // (permite adjuntar una foto de evidencia a cada medida individual dentro
  // de una inspección de molde, no solo a la inspección completa).
  try {
    const colsMedidas = await db.all("PRAGMA table_info(moldes_medidas_detalle)");
    if (!colsMedidas.map(c => c.name).includes('imagen_evidencia')) {
      await db.run('ALTER TABLE moldes_medidas_detalle ADD COLUMN imagen_evidencia TEXT');
      console.log('➕ Columna imagen_evidencia agregada a moldes_medidas_detalle');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columna imagen_evidencia en moldes_medidas_detalle:', e.message);
  }

  // MIGRACIÓN #2: usuarios — agregar columna created_at
  // (instalaciones creadas antes de que esta columna existiera no la tenían;
  // se agrega para poder mostrar fecha de creación de cada usuario).
  try {
    const colsUsuarios = await db.all("PRAGMA table_info(usuarios)");
    if (!colsUsuarios.map(c => c.name).includes('created_at')) {
      await db.run('ALTER TABLE usuarios ADD COLUMN created_at DATETIME');
      console.log('➕ Columna created_at agregada a usuarios');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columna created_at en usuarios:', e.message);
  }

  // MIGRACIÓN #3: seguimiento_cambios — eliminar columna obsoleta
  // codigo_base y agregar referencia_id/motivo si faltan.
  // codigo_base quedó obsoleto al pasar a referenciar por id (más confiable
  // si el código de una referencia cambia); como SQLite (en las versiones
  // usadas aquí) no soporta DROP COLUMN, la única forma de quitarla es
  // recrear la tabla completa y migrar los datos fila por fila.
  // Esta migración deja de tener nada que hacer una vez que la tabla se
  // elimina del todo (ver MIGRACIÓN #9, más abajo) — se deja el bloque
  // completo (en vez de borrarlo) como referencia histórica de por qué la
  // tabla tenía la forma que tenía justo antes de unificarse en
  // registro_cambios, pero ya no debe ejecutar nada en instalaciones nuevas.
  try {
    const tablaSeg = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='seguimiento_cambios'");
    if (!tablaSeg) {
      // no-op: la tabla ya no existe (migrada a registro_cambios)
    } else {
    const colsSeg = await db.all("PRAGMA table_info(seguimiento_cambios)");
    const colNamesSeg = colsSeg.map(c => c.name);
    if (colNamesSeg.includes('codigo_base')) {
      console.log('🔄 Migrando tabla seguimiento_cambios (eliminando codigo_base obsoleto)...');
      await db.exec(`
        CREATE TABLE seguimiento_cambios_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          referencia_id INTEGER NOT NULL,
          tipo_cambio TEXT CHECK(tipo_cambio IN ('creacion', 'nueva_version', 'modificacion')) NOT NULL,
          cambio TEXT NOT NULL,
          hecho_por INTEGER NOT NULL,
          fecha_cambio DATETIME DEFAULT CURRENT_TIMESTAMP,
          motivo TEXT,
          FOREIGN KEY (referencia_id) REFERENCES referencias(id),
          FOREIGN KEY (hecho_por) REFERENCES usuarios(id)
        );
      `);
      const rows = await db.all('SELECT * FROM seguimiento_cambios');
      for (const row of rows) {
        let refId = row.referencia_id || 0;
        if ((!refId || refId === 0) && row.codigo_base) {
          const ref = await db.get('SELECT id FROM referencias WHERE codigo_base = ?', [row.codigo_base]);
          if (ref) refId = ref.id;
        }
        await db.run(
          'INSERT INTO seguimiento_cambios_new (id, referencia_id, tipo_cambio, cambio, hecho_por, fecha_cambio, motivo) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [row.id, refId, row.tipo_cambio, row.cambio, row.hecho_por, row.fecha_cambio, row.motivo || null]
        );
      }
      await db.run('DROP TABLE seguimiento_cambios');
      await db.run('ALTER TABLE seguimiento_cambios_new RENAME TO seguimiento_cambios');
      console.log('✅ Tabla seguimiento_cambios migrada correctamente.');
    } else {
      // Si no tiene codigo_base, solo verificar motivo y referencia_id
      if (!colNamesSeg.includes('referencia_id')) {
        await db.run('ALTER TABLE seguimiento_cambios ADD COLUMN referencia_id INTEGER');
        console.log('➕ Columna referencia_id agregada a seguimiento_cambios');
      }
      if (!colNamesSeg.includes('motivo')) {
        await db.run('ALTER TABLE seguimiento_cambios ADD COLUMN motivo TEXT');
        console.log('➕ Columna motivo agregada a seguimiento_cambios');
      }
    }
    }
  } catch (e) {
    console.error('⚠️ Error migrando seguimiento_cambios:', e.message);
  }

  // MIGRACIÓN #4: versiones — agregar columna necesita_prueba
  // (marca si una nueva versión de una referencia necesita pasar por
  // pruebas antes de darse por buena, distinto del estado activa/obsoleta).
  try {
    const columnsVer = await db.all("PRAGMA table_info(versiones)");
    const colNamesVer = columnsVer.map(c => c.name);
    if (!colNamesVer.includes('necesita_prueba')) {
      await db.run('ALTER TABLE versiones ADD COLUMN necesita_prueba INTEGER DEFAULT 0');
      console.log('➕ Columna necesita_prueba agregada a versiones');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columnas de versiones:', e.message);
  }

  // Insertar catálogo de permisos (antes se mira si los de la MIGRACIÓN #78 son nuevos)
  const nuevos78 = await permisosValores78SonNuevos(db);
  const nuevo89 = await permisoVerObservacion89EsNuevo(db);
  const nuevo93 = await permisoVerTodasNovedades93EsNuevo(db);
  const nuevo97 = await permisoMuestrearValores97EsNuevo(db);
  const nuevo99 = await permisoFotoOrganizacion99EsNuevo(db);
  for (const p of PERMISOS_DISPONIBLES) {
    await db.run('INSERT OR IGNORE INTO permisos (codigo, descripcion) VALUES (?, ?)', [p.codigo, p.descripcion]);
  }

  // Crear roles por defecto si no existen
  await db.run("INSERT OR IGNORE INTO roles (nombre, descripcion, es_sistema) VALUES ('admin', 'Administrador total', 1)");
  // MIGRACIÓN #94: 'inspector' y 'operario' ya no se crean.

  // Asignar permisos a roles por defecto
  const rolesDefault = ROLES_POR_DEFECTO;

  for (const r of rolesDefault) {
    const rolRow = await db.get('SELECT id FROM roles WHERE nombre = ?', [r.nombre]);
    if (rolRow) {
      for (const codigo of r.permisos) {
        const permRow = await db.get('SELECT id FROM permisos WHERE codigo = ?', [codigo]);
        if (permRow) {
          await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolRow.id, permRow.id]);
        }
      }
    }
  }
  // MIGRACIÓN #78: ver repartirPermisosValores78() más arriba.
  if (nuevos78) await repartirPermisosValores78(db);
  // MIGRACIÓN #89: ver repartirPermisoVerObservacion89() más arriba.
  if (nuevo89) await repartirPermisoVerObservacion89(db, true);
  // MIGRACIÓN #93: ver repartirPermisoVerTodasNovedades93() más arriba.
  if (nuevo93) await repartirPermisoVerTodasNovedades93(db, true);
  // MIGRACIÓN #97: ver repartirPermisoMuestrearValores97() más arriba.
  if (nuevo97) await repartirPermisoMuestrearValores97(db, true);
  // MIGRACIÓN #99: ver repartirPermisoFotoOrganizacion99() más arriba.
  if (nuevo99) await repartirPermisoFotoOrganizacion99(db, true);
  // MIGRACIÓN #94: ver eliminarRolesInspectorOperario94() más arriba.
  await eliminarRolesInspectorOperario94(db, true);

  // MIGRACIÓN #5: limpiar códigos de permiso obsoletos ('metrologia.crear',
  // 'metrologia.editar', 'metrologia.medir'). Eran de una versión anterior
  // del catálogo de permisos (settings/permisos.js): ya no los usa ninguna
  // ruta ni pantalla, pero seguían en la tabla `permisos` (y asignados a
  // admin/inspector) desde antes. Se borran junto con las asignaciones que
  // los referenciaban, para que el catálogo de permisos quede al día con lo
  // que el código realmente usa.
  try {
    const codigosObsoletos = ['metrologia.crear', 'metrologia.editar', 'metrologia.medir'];
    const placeholders = codigosObsoletos.map(() => '?').join(',');
    const filasObsoletas = await db.all(`SELECT id FROM permisos WHERE codigo IN (${placeholders})`, codigosObsoletos);
    if (filasObsoletas.length > 0) {
      const idsObsoletos = filasObsoletas.map(f => f.id);
      const idPlaceholders = idsObsoletos.map(() => '?').join(',');
      await db.run(`DELETE FROM rol_permisos WHERE permiso_id IN (${idPlaceholders})`, idsObsoletos);
      await db.run(`DELETE FROM permisos WHERE id IN (${idPlaceholders})`, idsObsoletos);
    }
  } catch (e) {
    console.error('⚠️ Error limpiando permisos obsoletos:', e.message);
  }

  // MIGRACIÓN #6: iso_lotes — agregar el estado 'Cerrado_sin_auditoria' y las
  // columnas que registran cómo se llegó a él (cierre_tipo, cierre_motivo,
  // cerrado_por, fecha_cierre).
  //
  // Nace de un problema real de uso: en Producción, un lote puede recibir
  // varias pasadas "En Proceso" sin que quede claro cuándo terminó esa
  // corrida, así que nunca llega a tener una Auditoría Final y se queda en
  // "Pendiente" para siempre. Este estado nuevo permite cerrar esos lotes
  // —a mano, o solo por inactividad (ver cerrarLotesInactivos en
  // data/iso2859.js)— sin fingir un veredicto de calidad que nunca se hizo:
  // es un estado aparte de Aceptado/Rechazado, no un sinónimo de ninguno
  // de los dos.
  //
  // SQLite no permite modificar un CHECK con ALTER TABLE, así que —igual que
  // la migración #3 con seguimiento_cambios— hay que recrear la tabla y
  // copiar los datos.
  try {
    const infoLotes = await db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='iso_lotes'");
    if (infoLotes && !infoLotes.sql.includes('Cerrado_sin_auditoria')) {
      console.log('🔄 Migrando tabla iso_lotes (agregando estado Cerrado_sin_auditoria)...');
      await db.exec(`
        CREATE TABLE iso_lotes_new (
          id_lote TEXT PRIMARY KEY,
          referencia TEXT NOT NULL REFERENCES iso_referencias(nombre),
          modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion')),
          cantidad_total INTEGER NOT NULL,
          metodo_en_proceso TEXT,
          fecha_creacion TEXT DEFAULT (datetime('now','localtime')),
          estado_final TEXT DEFAULT 'Pendiente' CHECK(estado_final IN ('Pendiente','Aceptado','Aceptado_con_obs','Rechazado','Cerrado_sin_auditoria')),
          plan_actual TEXT DEFAULT 'Normal',
          id_revision INTEGER REFERENCES iso_revisiones(id_revision),
          proveedor TEXT,
          oc_factura TEXT,
          maquina TEXT,
          cierre_tipo TEXT CHECK(cierre_tipo IN ('automatico','manual')),
          cierre_motivo TEXT,
          cerrado_por TEXT,
          fecha_cierre TEXT
        );
        INSERT INTO iso_lotes_new (id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina)
          SELECT id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina FROM iso_lotes;
        DROP TABLE iso_lotes;
        ALTER TABLE iso_lotes_new RENAME TO iso_lotes;
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_referencia ON iso_lotes(referencia);
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_modulo ON iso_lotes(modulo);
      `);
      console.log('✅ Tabla iso_lotes migrada correctamente.');
    }
  } catch (e) {
    console.error('⚠️ Error migrando iso_lotes:', e.message);
  }

  // MIGRACIÓN #7: garantias_tipificacion_problemas — catálogo de causales de
  // garantía (equivalente, para el módulo de Garantías, al catálogo de
  // defectos de ISO 2859-1). Antes el campo "Causal / Problema" era texto
  // libre; en la práctica siempre se escribía como "G## - DESCRIPCIÓN" con
  // un conjunto pequeño y estable de valores, así que se convierte en un
  // catálogo de verdad para poder ofrecerlo como autocompletar al
  // registrar una garantía, en vez de que cada quien lo vuelva a escribir
  // a mano cada vez (con el riesgo de errores de tipeo que eso trae).
  //
  // La siembra inicial sale de los valores que ya estaban en uso en la
  // tabla garantias (columna "problema"), separando "G12 - NO PRENDE" en
  // codigo="G12" y descripcion="NO PRENDE". Solo se siembra una vez, la
  // primera vez que se crea la tabla — después de eso, los códigos se
  // administran desde la pestaña "Catálogos" (ver routes/garantias.js).
  try {
    const infoProblemas = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='garantias_tipificacion_problemas'");
    if (!infoProblemas) {
      console.log('🔄 Creando tabla garantias_tipificacion_problemas...');
      await db.exec(`
        CREATE TABLE garantias_tipificacion_problemas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          codigo TEXT UNIQUE NOT NULL,
          descripcion TEXT NOT NULL,
          estado TEXT DEFAULT 'Activo' CHECK(estado IN ('Activo','Inactivo'))
        );
      `);
      const existentes = await db.all(
        "SELECT DISTINCT problema FROM garantias WHERE problema IS NOT NULL AND TRIM(problema) != ''"
      );
      const vistos = new Set();
      for (const { problema } of existentes) {
        const idx = problema.indexOf(' - ');
        const codigo = (idx === -1 ? problema : problema.slice(0, idx)).trim();
        const descripcion = (idx === -1 ? '' : problema.slice(idx + 3)).trim() || problema.trim();
        if (!codigo || vistos.has(codigo.toUpperCase())) continue;
        vistos.add(codigo.toUpperCase());
        await db.run(
          `INSERT OR IGNORE INTO garantias_tipificacion_problemas (codigo, descripcion) VALUES (?, ?)`,
          [codigo, descripcion]
        );
      }
      console.log(`✅ Tabla garantias_tipificacion_problemas creada y sembrada con ${vistos.size} causal(es) ya en uso.`);
    }
  } catch (e) {
    console.error('⚠️ Error creando garantias_tipificacion_problemas:', e.message);
  }

  // MIGRACIÓN #8: registro_cambios — bitácora única de cambios de todo el
  // sistema. Antes de esto, cada módulo que quería guardar su propio
  // historial tenía que crear su propia tabla (seguimiento_cambios,
  // moldes_seguimiento_cambios, iso_historial_planes...), y otros módulos
  // enteros (Catálogos, Roles, Usuarios, Garantías) no dejaban ningún
  // rastro de quién cambió qué. Esta tabla es el reemplazo: cualquier ruta
  // que necesite guardar "quién cambió qué y cuándo" llama a
  // data/auditoria.js -> registrarCambio(), sin crear una tabla nueva. La
  // columna `entidad` es la que permite filtrar por módulo/tabla en la
  // pantalla "📜 Registro de Cambios" (Public/gestion.html).
  //
  // Las tablas de historial que ya existían NO se eliminan ni dejan de
  // usarse — las pantallas que ya las leían (Historial de una referencia
  // SMD, pestaña "Cambios" de un molde) siguen funcionando igual. Lo que
  // se agrega es una escritura doble hacia adelante (ver data/referencias.js
  // e data/metrologia.js), más esta copia de una sola vez de lo que ya
  // tenían, para que el registro global no arranque vacío.
  try {
    const infoRegistro = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='registro_cambios'");
    if (!infoRegistro) {
      console.log('🔄 Creando tabla registro_cambios...');
      await db.exec(`
        CREATE TABLE registro_cambios (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          modulo TEXT NOT NULL,
          entidad TEXT NOT NULL,
          entidad_id TEXT,
          accion TEXT NOT NULL CHECK(accion IN ('Creación','Edición','Eliminación')),
          detalle TEXT,
          hecho_por INTEGER,
          hecho_por_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime')),
          FOREIGN KEY (hecho_por) REFERENCES usuarios(id)
        );
        CREATE INDEX idx_registro_cambios_entidad ON registro_cambios(entidad);
        CREATE INDEX idx_registro_cambios_fecha ON registro_cambios(fecha);
        CREATE INDEX idx_registro_cambios_usuario ON registro_cambios(hecho_por);
      `);

      // "inspeccion" se deja fuera a propósito: son lecturas/mediciones del
      // día a día, no cambios a un catálogo o a un plano — la propia
      // pantalla de Metrología ya las excluye de su tabla de "Cambios" hoy
      // (ver listarSeguimientoSinInspeccion en data/metrologia.js).
      const mapearAccion = (tipoCambio) => {
        if (!tipoCambio) return 'Edición';
        if (tipoCambio.startsWith('creacion')) return 'Creación';
        return 'Edición';
      };

      // El registro global se ordena por esta columna como texto, así que
      // todas las fechas tienen que quedar en el mismo formato ISO 8601 que
      // usa ahoraISO() (data/auditoria.js) para los cambios nuevos. Las
      // tablas viejas casi siempre ya están así, pero algunas filas antiguas
      // (de versiones de la app anteriores a que existiera ahoraISO()) tienen
      // formatos distintos (con "/" en vez de "-", sin segundos, etc.) que
      // ordenarían mal si se copiaran tal cual — se normalizan aquí, y si
      // alguna fecha no se puede interpretar, se usa "ahora" en vez de
      // perder la fila.
      const normalizarFecha = (valor) => {
        if (valor) {
          const d = new Date(valor);
          if (!isNaN(d.getTime())) return d.toISOString();
        }
        return ahoraISO();
      };

      const histSmd = await db.all(`
        SELECT s.tipo_cambio, s.cambio, s.motivo, s.hecho_por, s.fecha_cambio, r.codigo_base
        FROM seguimiento_cambios s LEFT JOIN referencias r ON s.referencia_id = r.id
      `);
      for (const h of histSmd) {
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, fecha) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ['Circuitos SMD', 'referencias', h.codigo_base || null, mapearAccion(h.tipo_cambio), h.motivo || h.cambio, h.hecho_por, normalizarFecha(h.fecha_cambio)]
        );
      }

      const histMoldes = await db.all(`
        SELECT s.tipo_cambio, s.cambio, s.motivo, s.hecho_por, s.fecha_cambio, r.codigo_base
        FROM moldes_seguimiento_cambios s LEFT JOIN moldes_referencias r ON s.referencia_id = r.id
        WHERE s.tipo_cambio != 'inspeccion'
      `);
      for (const h of histMoldes) {
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, fecha) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ['Metrología', 'moldes_referencias', h.codigo_base || null, mapearAccion(h.tipo_cambio), h.motivo || h.cambio, h.hecho_por, normalizarFecha(h.fecha_cambio)]
        );
      }

      const histPlanes = await db.all(`SELECT referencia, plan_anterior, plan_nuevo, justificacion, analista, fecha_cambio FROM iso_historial_planes`);
      for (const h of histPlanes) {
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por_nombre, fecha) VALUES (?, ?, ?, 'Edición', ?, ?, ?)`,
          ['Muestreos ISO 2859', 'iso_planes_muestreo (por referencia)', h.referencia, `Plan cambiado de "${h.plan_anterior}" a "${h.plan_nuevo}". Justificación: ${h.justificacion}`, h.analista, normalizarFecha(h.fecha_cambio)]
        );
      }

      const total = histSmd.length + histMoldes.length + histPlanes.length;
      console.log(`✅ Tabla registro_cambios creada. Se copiaron ${total} registro(s) histórico(s) (${histSmd.length} de Circuitos SMD, ${histMoldes.length} de Metrología, ${histPlanes.length} de cambios de plan ISO).`);
    }
  } catch (e) {
    console.error('⚠️ Error creando registro_cambios:', e.message);
  }

  // MIGRACIÓN #9: eliminar las 3 tablas de historial que quedaron
  // reemplazadas por registro_cambios (seguimiento_cambios,
  // moldes_seguimiento_cambios, iso_historial_planes). Antes de esto se
  // dejaban vivas "por si acaso" y se les escribía por partida doble (una
  // vez en su tabla de siempre y otra en registro_cambios); ahora que todo
  // el código que las leía y escribía ya se movió a leer/escribir
  // directamente en registro_cambios (ver data/referencias.js,
  // data/metrologia.js, data/iso2859.js), mantenerlas solo significaba
  // tener el mismo historial duplicado en dos lugares que se podían
  // desincronizar. `DROP TABLE IF EXISTS` hace que este paso sea seguro de
  // repetir en cada arranque: la primera vez borra las tablas, después de
  // eso no encuentra nada que borrar y no hace nada.
  //
  // IMPORTANTE: este bloque tiene que ir después de la MIGRACIÓN #8 (la
  // que crea registro_cambios y copia el historial viejo) para que ninguna
  // instalación pierda datos — si algún día se reordena este archivo, que
  // esta migración se quede después de esa.
  try {
    await db.exec(`
      DROP INDEX IF EXISTS idx_iso_historial_ref;
      DROP TABLE IF EXISTS seguimiento_cambios;
      DROP TABLE IF EXISTS moldes_seguimiento_cambios;
      DROP TABLE IF EXISTS iso_historial_planes;
    `);
  } catch (e) {
    console.error('⚠️ Error eliminando las tablas de historial ya unificadas en registro_cambios:', e.message);
  }

  // MIGRACIÓN #10: iso_lotes — agrega el estado 'Reclasificado'. Misma
  // razón y misma técnica que la #6 (SQLite no soporta modificar un CHECK
  // con ALTER TABLE, así que hay que recrear la tabla y copiar los datos).
  // No toca el veredicto Aceptado/Rechazado que calcula la Auditoría Final
  // (esa cuenta sigue siendo la fórmula de siempre, para no perder el
  // historial estadístico real): 'Reclasificado' es un estado aparte que
  // Calidad puede darle después, a mano, a un lote que salió Rechazado —
  // ver POST /api/iso2859/lotes/:id/reclasificar en routes/iso2859.js.
  try {
    const infoLotes10 = await db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='iso_lotes'");
    if (infoLotes10 && !infoLotes10.sql.includes('Reclasificado')) {
      console.log('🔄 Migrando tabla iso_lotes (agregando estado Reclasificado)...');
      await db.exec(`
        CREATE TABLE iso_lotes_new (
          id_lote TEXT PRIMARY KEY,
          referencia TEXT NOT NULL REFERENCES iso_referencias(nombre),
          modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion')),
          cantidad_total INTEGER NOT NULL,
          metodo_en_proceso TEXT,
          fecha_creacion TEXT DEFAULT (datetime('now','localtime')),
          estado_final TEXT DEFAULT 'Pendiente' CHECK(estado_final IN ('Pendiente','Aceptado','Aceptado_con_obs','Rechazado','Cerrado_sin_auditoria','Reclasificado')),
          plan_actual TEXT DEFAULT 'Normal',
          id_revision INTEGER REFERENCES iso_revisiones(id_revision),
          proveedor TEXT,
          oc_factura TEXT,
          maquina TEXT,
          cierre_tipo TEXT CHECK(cierre_tipo IN ('automatico','manual')),
          cierre_motivo TEXT,
          cerrado_por TEXT,
          fecha_cierre TEXT
        );
        INSERT INTO iso_lotes_new (id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina, cierre_tipo, cierre_motivo, cerrado_por, fecha_cierre)
          SELECT id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina, cierre_tipo, cierre_motivo, cerrado_por, fecha_cierre FROM iso_lotes;
        DROP TABLE iso_lotes;
        ALTER TABLE iso_lotes_new RENAME TO iso_lotes;
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_referencia ON iso_lotes(referencia);
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_modulo ON iso_lotes(modulo);
      `);
      console.log('✅ Tabla iso_lotes migrada correctamente (estado Reclasificado agregado).');
    }
  } catch (e) {
    console.error('⚠️ Error migrando iso_lotes (Reclasificado):', e.message);
  }

  // MIGRACIÓN #11: iso_muestreos — agrega piezas_reclasificadas y
  // piezas_reparadas. En un muestreo "En Proceso" la decisión sobre la
  // máquina (Seguir/Alerta/Parar) es una cosa; qué se hizo con las piezas
  // defectuosas que se encontraron es otra aparte — algunas se separan
  // para usarlas en otra referencia (reclasificadas) y otras se corrigen
  // (reparadas). Son columnas simples (no un CHECK como en iso_lotes), así
  // que un ALTER TABLE normal alcanza.
  try {
    const colsMuestreos = await db.all("PRAGMA table_info(iso_muestreos)");
    const nombresCols = colsMuestreos.map(c => c.name);
    if (!nombresCols.includes('piezas_reclasificadas')) {
      await db.run('ALTER TABLE iso_muestreos ADD COLUMN piezas_reclasificadas INTEGER DEFAULT 0');
      console.log('➕ Columna piezas_reclasificadas agregada a iso_muestreos');
    }
    if (!nombresCols.includes('piezas_reparadas')) {
      await db.run('ALTER TABLE iso_muestreos ADD COLUMN piezas_reparadas INTEGER DEFAULT 0');
      console.log('➕ Columna piezas_reparadas agregada a iso_muestreos');
    }
  } catch (e) {
    console.error('⚠️ Error agregando columnas de piezas a iso_muestreos:', e.message);
  }

  // MIGRACIÓN #12: iso_lotes — agrega el estado 'Reparacion' (misma técnica
  // que la #6 y la #10: recrear la tabla porque SQLite no deja modificar un
  // CHECK con ALTER TABLE). Es la otra disposición manual que Calidad puede
  // darle a un lote Rechazado en la Auditoría Final, junto con
  // 'Reclasificado' — ver POST /api/iso2859/lotes/:id/tratamiento.
  try {
    const infoLotes12 = await db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='iso_lotes'");
    if (infoLotes12 && !infoLotes12.sql.includes('Reparacion')) {
      console.log('🔄 Migrando tabla iso_lotes (agregando estado Reparacion)...');
      await db.exec(`
        CREATE TABLE iso_lotes_new (
          id_lote TEXT PRIMARY KEY,
          referencia TEXT NOT NULL REFERENCES iso_referencias(nombre),
          modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion')),
          cantidad_total INTEGER NOT NULL,
          metodo_en_proceso TEXT,
          fecha_creacion TEXT DEFAULT (datetime('now','localtime')),
          estado_final TEXT DEFAULT 'Pendiente' CHECK(estado_final IN ('Pendiente','Aceptado','Aceptado_con_obs','Rechazado','Cerrado_sin_auditoria','Reclasificado','Reparacion')),
          plan_actual TEXT DEFAULT 'Normal',
          id_revision INTEGER REFERENCES iso_revisiones(id_revision),
          proveedor TEXT,
          oc_factura TEXT,
          maquina TEXT,
          cierre_tipo TEXT CHECK(cierre_tipo IN ('automatico','manual')),
          cierre_motivo TEXT,
          cerrado_por TEXT,
          fecha_cierre TEXT
        );
        INSERT INTO iso_lotes_new (id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina, cierre_tipo, cierre_motivo, cerrado_por, fecha_cierre)
          SELECT id_lote, referencia, modulo, cantidad_total, metodo_en_proceso, fecha_creacion, estado_final, plan_actual, id_revision, proveedor, oc_factura, maquina, cierre_tipo, cierre_motivo, cerrado_por, fecha_cierre FROM iso_lotes;
        DROP TABLE iso_lotes;
        ALTER TABLE iso_lotes_new RENAME TO iso_lotes;
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_referencia ON iso_lotes(referencia);
        CREATE INDEX IF NOT EXISTS idx_iso_lotes_modulo ON iso_lotes(modulo);
      `);
      console.log('✅ Tabla iso_lotes migrada correctamente (estado Reparacion agregado).');
    }
  } catch (e) {
    console.error('⚠️ Error migrando iso_lotes (Reparacion):', e.message);
  }

  // MIGRACIÓN #13: whatsapp_numeros — administrar los números autorizados
  // del bot (y quién es administrador) desde una pantalla, en vez de solo
  // desde el .env. Se siembra una sola vez, la primera vez que se crea la
  // tabla, con los valores que ya venían de WHATSAPP_NUMEROS/
  // WHATSAPP_ADMIN_NUMERO (settings/config_whatsapp.js), para que el bot
  // siga funcionando exactamente igual sin que nadie tenga que volver a
  // escribir los números. De ahí en adelante, agregar/editar/desactivar un
  // número se hace desde Public/whatsapp_bot.html (ver routes/whatsapp.js),
  // y whatsapp_bot_service.js lee esta tabla en vez de config_whatsapp.js.
  try {
    const infoNumeros = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='whatsapp_numeros'");
    if (!infoNumeros) {
      console.log('🔄 Creando tabla whatsapp_numeros...');
      await db.exec(`
        CREATE TABLE whatsapp_numeros (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          telefono TEXT UNIQUE NOT NULL,
          nombre TEXT NOT NULL,
          es_admin INTEGER NOT NULL DEFAULT 0,
          activo INTEGER NOT NULL DEFAULT 1,
          creado_en TEXT DEFAULT (datetime('now','localtime'))
        );
      `);
      const { ALLOWED_NUMBERS, NOMBRES, ADMIN_NUMERO } = configWhatsapp;
      for (const telefono of ALLOWED_NUMBERS) {
        await db.run(
          'INSERT OR IGNORE INTO whatsapp_numeros (telefono, nombre, es_admin) VALUES (?, ?, ?)',
          [telefono, NOMBRES[telefono] || telefono, telefono === ADMIN_NUMERO ? 1 : 0]
        );
      }
      // Por si ADMIN_NUMERO no estuviera en ALLOWED_NUMBERS (no debería
      // pasar, pero así no se queda el bot sin nadie a quién avisarle).
      if (ADMIN_NUMERO && !ALLOWED_NUMBERS.includes(ADMIN_NUMERO)) {
        await db.run(
          'INSERT OR IGNORE INTO whatsapp_numeros (telefono, nombre, es_admin) VALUES (?, ?, 1)',
          [ADMIN_NUMERO, NOMBRES[ADMIN_NUMERO] || ADMIN_NUMERO]
        );
      }
      console.log(`✅ Tabla whatsapp_numeros creada y sembrada con ${ALLOWED_NUMBERS.length} número(s) ya autorizados.`);
    }
  } catch (e) {
    console.error('⚠️ Error creando whatsapp_numeros:', e.message);
  }

  // MIGRACIÓN #14: whatsapp_alertas_config — un interruptor activo/inactivo
  // (y, solo para 'pico_garantias', un umbral y una ventana de días) por
  // cada tipo de alerta de calidad que puede mandar el bot de WhatsApp.
  // Se siembra una sola vez con todas activas y el umbral de garantías en
  // 10 por semana (valor pedido por Julio). Administrable desde
  // Public/whatsapp_bot.html (ver routes/whatsapp.js).
  try {
    const infoAlertasConfig = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='whatsapp_alertas_config'");
    if (!infoAlertasConfig) {
      console.log('🔄 Creando tabla whatsapp_alertas_config...');
      await db.exec(`
        CREATE TABLE whatsapp_alertas_config (
          tipo TEXT PRIMARY KEY,
          activo INTEGER NOT NULL DEFAULT 1,
          umbral INTEGER,
          ventana_dias INTEGER,
          actualizado_en TEXT DEFAULT (datetime('now','localtime'))
        );
      `);
      const alertasIniciales = [
        { tipo: 'lote_rechazado_final', umbral: null, ventana_dias: null },
        { tipo: 'primera_pieza_rechazada', umbral: null, ventana_dias: null },
        { tipo: 'muestreo_parar', umbral: null, ventana_dias: null },
        { tipo: 'permiso_sensible', umbral: null, ventana_dias: null },
        { tipo: 'pico_garantias', umbral: 10, ventana_dias: 7 },
        { tipo: 'resumen_diario', umbral: null, ventana_dias: null },
        { tipo: 'resumen_quincenal', umbral: null, ventana_dias: null },
        { tipo: 'resumen_mensual', umbral: null, ventana_dias: null },
      ];
      for (const a of alertasIniciales) {
        await db.run(
          'INSERT OR IGNORE INTO whatsapp_alertas_config (tipo, activo, umbral, ventana_dias) VALUES (?, 1, ?, ?)',
          [a.tipo, a.umbral, a.ventana_dias]
        );
      }
      console.log('✅ Tabla whatsapp_alertas_config creada y sembrada (todas las alertas activas).');
    }
  } catch (e) {
    console.error('⚠️ Error creando whatsapp_alertas_config:', e.message);
  }

  // MIGRACIÓN #15: whatsapp_alertas_enviadas — bitácora liviana para no
  // repetir un envío. Sirve para dos cosas: (1) el aviso de "pico de
  // garantías" no se manda otra vez por la misma referencia dentro de la
  // misma semana aunque se sigan sumando garantías nuevas, y (2) los
  // resúmenes periódicos (diario/quincenal/mensual) no se duplican si el
  // servidor se reinicia justo en el minuto en que tocaba enviarlos.
  try {
    const infoAlertasEnviadas = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='whatsapp_alertas_enviadas'");
    if (!infoAlertasEnviadas) {
      console.log('🔄 Creando tabla whatsapp_alertas_enviadas...');
      await db.exec(`
        CREATE TABLE whatsapp_alertas_enviadas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipo TEXT NOT NULL,
          clave TEXT NOT NULL,
          fecha_envio TEXT DEFAULT (datetime('now','localtime')),
          UNIQUE(tipo, clave)
        );
      `);
      console.log('✅ Tabla whatsapp_alertas_enviadas creada.');
    }
  } catch (e) {
    console.error('⚠️ Error creando whatsapp_alertas_enviadas:', e.message);
  }

  // MIGRACIÓN #16: whatsapp_numero_permisos — qué comandos puede usar cada
  // número (ver settings/permisosBot.js). Se siembra una sola vez: todo
  // número activo recibe 'registro_entrada' (lo único que todos podían
  // hacer antes de esta migración), y los que ya eran es_admin=1 reciben
  // además todos los permisos de calidad — así nadie pierde, de un momento
  // a otro, acceso a algo que ya venía usando.
  try {
    const infoNumeroPermisos = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='whatsapp_numero_permisos'");
    if (!infoNumeroPermisos) {
      console.log('🔄 Creando tabla whatsapp_numero_permisos...');
      await db.exec(`
        CREATE TABLE whatsapp_numero_permisos (
          numero_id INTEGER NOT NULL REFERENCES whatsapp_numeros(id) ON DELETE CASCADE,
          permiso TEXT NOT NULL,
          PRIMARY KEY (numero_id, permiso)
        );
      `);
      const numeros = await db.all('SELECT id, es_admin FROM whatsapp_numeros');
      for (const n of numeros) {
        await db.run('INSERT OR IGNORE INTO whatsapp_numero_permisos (numero_id, permiso) VALUES (?, ?)', [n.id, 'registro_entrada']);
        if (n.es_admin) {
          for (const p of PERMISOS_BOT_DISPONIBLES) {
            await db.run('INSERT OR IGNORE INTO whatsapp_numero_permisos (numero_id, permiso) VALUES (?, ?)', [n.id, p.codigo]);
          }
        }
      }
      console.log(`✅ Tabla whatsapp_numero_permisos creada y sembrada para ${numeros.length} número(s).`);
    }
  } catch (e) {
    console.error('⚠️ Error creando whatsapp_numero_permisos:', e.message);
  }

  // MIGRACIÓN #17: agrega el tipo de alerta 'lote_tratamiento_aplicado' a
  // whatsapp_alertas_config — la tabla ya existe (creada en la #14), así
  // que aquí solo se inserta la fila nueva si todavía no está (INSERT OR
  // IGNORE), para que una instalación que ya venía de antes reciba este
  // tipo de alerta nuevo sin perder la configuración de las demás.
  try {
    await db.run(
      "INSERT OR IGNORE INTO whatsapp_alertas_config (tipo, activo, umbral, ventana_dias) VALUES ('lote_tratamiento_aplicado', 1, NULL, NULL)"
    );
  } catch (e) {
    console.error('⚠️ Error agregando la alerta lote_tratamiento_aplicado:', e.message);
  }

  // MIGRACIÓN #18: tablas del módulo "Valores y Cableado" (nuevo módulo de
  // Electrónica). A propósito NO se crea un catálogo de referencias/colores/
  // versiones aparte: ese ya existe (tablas `referencias` y `versiones` de
  // Circuitos SMD — confirmado con Julio que son el mismo producto, mismo
  // código, incluso la misma foto de circuito). Estas 4 tablas solo agregan
  // lo que Circuitos SMD no tenía: valores eléctricos medidos, rangos de
  // revisión, configuración de cableado (las 3 enganchadas a `versiones.id`,
  // porque ahí ya está resuelta la combinación referencia+color+versión), y
  // un catálogo de fotos de cableado por "forma de cableado" (esa foto se
  // repite entre varias referencias que comparten el mismo tipo de armado,
  // no es una foto por producto).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS elec_mediciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id INTEGER NOT NULL UNIQUE,
        voltaje_revision TEXT,
        amperaje_medias TEXT,
        amperaje_altas TEXT,
        potencia_medias TEXT,
        potencia_altas TEXT,
        FOREIGN KEY (version_id) REFERENCES versiones(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS elec_rangos_revision (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id INTEGER NOT NULL UNIQUE,
        voltaje_min TEXT,
        voltaje_max TEXT,
        amperaje_min_bajas TEXT,
        amperaje_min_altas TEXT,
        amperaje_max TEXT,
        potencia_min_bajas TEXT,
        potencia_min_altas TEXT,
        potencia_max TEXT,
        FOREIGN KEY (version_id) REFERENCES versiones(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS elec_config_cableado (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id INTEGER NOT NULL UNIQUE,
        cortar_puntas INTEGER DEFAULT 0,
        posicion_punto TEXT,
        empujar_cables INTEGER DEFAULT 0,
        forma_cableado TEXT,
        referencia_cable TEXT,
        no_aplica_medias INTEGER DEFAULT 0,
        FOREIGN KEY (version_id) REFERENCES versiones(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS elec_fotos_cableado (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        forma_cableado TEXT NOT NULL UNIQUE
      );
      CREATE INDEX IF NOT EXISTS idx_elec_config_forma ON elec_config_cableado(forma_cableado);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Valores y Cableado:', e.message);
  }

  // MIGRACIÓN #19: elec_config_cableado — agrega columna no_aplica_medias.
  // Julio señaló que algunas referencias no manejan valores de "Medias
  // (Bajas)" (solo Altas) por diseño, y antes esto se contaba como
  // "faltante" en la alerta roja de Valores y Cableado sin serlo
  // realmente. Este interruptor, marcado a mano por versión desde "Editar
  // Referencia", saca esos 4 campos (amperaje/potencia medias y sus
  // mínimos) de la cuenta de faltantes para esa versión, y la ficha los
  // muestra como "N/A" en vez de "—".
  try {
    const colsCableado = await db.all("PRAGMA table_info(elec_config_cableado)");
    if (!colsCableado.map(c => c.name).includes('no_aplica_medias')) {
      await db.run('ALTER TABLE elec_config_cableado ADD COLUMN no_aplica_medias INTEGER DEFAULT 0');
      console.log('➕ Columna no_aplica_medias agregada a elec_config_cableado');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columna no_aplica_medias en elec_config_cableado:', e.message);
  }

  // MIGRACIÓN #20: tablas del módulo "Producción por Fábrica" (rechazos +
  // lotes). Se sincronizan desde Calidad.xlsx / Lotes.xlsx —consultas de
  // Power Query hacia P:\3. Fabrica1\...\Calidad.xlsm, P:\4. Fabrica2\...\
  // Calidad.xlsm y P:\3. Fabrica1\...\Rendimiento.xlsm— por
  // scripts/sincronizar_produccion.js, enganchado a un ciclo de 6 horas en
  // app_circuitos.js (ver ejecutarSincronizacionProduccion).
  //
  // rechazos_produccion sí tiene una llave natural confiable dentro de cada
  // fábrica (fabrica + id_rechazo_origen, verificado sin duplicados contra
  // los datos reales), de ahí el UNIQUE: permite upsert real (si un rechazo
  // ya sincronizado cambia en el Excel —ej. se corrige el motivo—, se
  // actualiza en vez de duplicarse).
  //
  // lotes_produccion NO tiene esa llave (No_Lote se repite en el origen), así
  // que cada fila se identifica por el hash de su contenido completo
  // (hash_fila): confirmado con Julio (31/08) que la hoja de Lotes no
  // distingue Fábrica 1 de Fábrica 2 —la lista es la misma para ambas—, por
  // eso esta tabla no tiene columna de fábrica.
  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    await db.exec(`
      CREATE TABLE IF NOT EXISTS rechazos_produccion (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fabrica TEXT NOT NULL,
        id_rechazo_origen INTEGER NOT NULL,
        fecha_rechazo TEXT,
        linea_org TEXT,
        proceso_org TEXT,
        linea_rep TEXT,
        proceso_rep TEXT,
        lote_produccion TEXT,
        lote TEXT,
        referencia TEXT,
        cantidad INTEGER,
        motivo TEXT,
        observaciones TEXT,
        sincronizado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(fabrica, id_rechazo_origen)
      );
      CREATE TABLE IF NOT EXISTS lotes_produccion (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha_produccion TEXT,
        no_lote TEXT,
        referencia TEXT,
        color TEXT,
        voltaje INTEGER,
        codigo TEXT,
        cantidad INTEGER,
        hash_fila TEXT NOT NULL UNIQUE,
        sincronizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_rechazos_fabrica_fecha ON rechazos_produccion(fabrica, fecha_rechazo);
      CREATE INDEX IF NOT EXISTS idx_rechazos_motivo ON rechazos_produccion(motivo);
      CREATE INDEX IF NOT EXISTS idx_lotes_fecha ON lotes_produccion(fecha_produccion);
      CREATE INDEX IF NOT EXISTS idx_lotes_referencia ON lotes_produccion(referencia);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Producción por Fábrica:', e.message);
  }

  // MIGRACIÓN #21: índice para el cruce por lote (bueno vs. malo) entre
  // rechazos_produccion y lotes_produccion — se buscan/agrupan por
  // lote_produccion en cada carga del tablero (ver data/produccion.js,
  // obtenerLotesConDetalle / obtenerBuenoVsMaloPorMes), y esa columna no
  // tenía índice todavía.
  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    await db.exec(`
      CREATE INDEX IF NOT EXISTS idx_rechazos_lote_produccion ON rechazos_produccion(lote_produccion);
    `);
  } catch (e) {
    console.error('⚠️ Error creando índice de cruce por lote:', e.message);
  }

  // MIGRACIÓN #22: Julio agregó un archivo nuevo, Produccion.xlsx, y
  // simplificó Lotes.xlsx (01/09). El modelo de datos de producción cambió
  // de fondo:
  //   - Lotes.xlsx ya NO trae cantidad ni fecha — quedó como una tabla de
  //     solo consulta (No_Lote -> Referencia/Color/Voltaje/Código), con
  //     No_Lote ahora sí único de verdad (antes se repetía).
  //   - Produccion.xlsx (consulta nueva de Power Query hacia TEntregas en
  //     Rendimiento.xlsm de AMBAS fábricas) es la que de verdad trae
  //     cantidades: una fila por cada "entrega" de un lote entre estaciones
  //     del proceso (Preensamble/Ensamble/Resina/Calidad...), con su
  //     fábrica (columna Area). Verificado contra los datos reales (01/09):
  //     un mismo lote pasa por varias operaciones con la MISMA cantidad
  //     repartida en lotes parciales -- la cantidad buena final de un lote
  //     es la suma de sus filas en la operación "Calidad" (sin importar
  //     mayúsculas: "Calidad"/"CALIDAD"), no la suma de todas sus filas.
  //     Esto es clave porque MIENTRAS lotes_produccion no tenía fábrica,
  //     entregas_produccion sí la tiene -- así que ahora el % de desperdicio
  //     SÍ se puede calcular real por fábrica (ver data/produccion.js).
  //
  // Por eso lotes_produccion se reemplaza por dos tablas:
  //   - lotes: la tabla de consulta (reemplaza lo que hacía lotes_produccion
  //     antes, pero ahora no_lote es de verdad único, así que el upsert es
  //     directo por no_lote en vez de por hash de fila completa).
  //   - entregas_produccion: la tabla de hechos con las cantidades. Su llave
  //     natural es (fabrica + id_entrega) -- igual que rechazos_produccion,
  //     verificado 01/09 que Id_Entrega se numera por separado en cada
  //     fábrica (se repite el mismo número entre Fabrica1 y Fabrica2, nunca
  //     dentro de la misma). Un puñado de filas no traen Id_Entrega (dato
  //     faltante en el origen): esas se identifican por el hash de su
  //     contenido completo (hash_fila) en vez de romper el cruce -- ambas
  //     columnas admiten varios NULL sin chocar entre sí en SQLite.
  //
  // Julio confirmó (01/09) que está bien borrar lotes_produccion y
  // resincronizar todo desde cero: no se pierde información real, se
  // reconstruye desde los mismos Excel.
  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    await db.exec(`DROP TABLE IF EXISTS lotes_produccion;`);
  } catch (e) {
    console.error('⚠️ Error eliminando la tabla anterior lotes_produccion:', e.message);
  }

  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    await db.exec(`
      CREATE TABLE IF NOT EXISTS lotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        no_lote TEXT NOT NULL UNIQUE,
        referencia TEXT,
        color TEXT,
        voltaje INTEGER,
        codigo TEXT,
        sincronizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS entregas_produccion (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fabrica TEXT NOT NULL,
        id_entrega INTEGER,
        fecha_entrega TEXT,
        linea_entrega TEXT,
        lote_entrega TEXT,
        referencia_entrega TEXT,
        operacion_entrega TEXT,
        cantidad_buenas INTEGER,
        hash_fila TEXT,
        sincronizado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(fabrica, id_entrega),
        UNIQUE(hash_fila)
      );
      CREATE INDEX IF NOT EXISTS idx_lotes_referencia ON lotes(referencia);
      CREATE INDEX IF NOT EXISTS idx_entregas_lote ON entregas_produccion(lote_entrega);
      CREATE INDEX IF NOT EXISTS idx_entregas_fabrica_fecha ON entregas_produccion(fabrica, fecha_entrega);
      CREATE INDEX IF NOT EXISTS idx_entregas_referencia ON entregas_produccion(referencia_entrega);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas lotes / entregas_produccion:', e.message);
  }

  // MIGRACIÓN #23: referencias — agrega columnas activa/eliminado_por/
  // eliminado_en para el borrado suave (ver detalle en el HISTORIAL DE
  // MIGRACIONES más arriba). Una referencia nueva o ya existente nace con
  // activa=1 (el DEFAULT cubre tanto las filas ya creadas como las nuevas
  // que se sigan insertando con el INSERT de crearReferencia(), que no
  // menciona esta columna).
  try {
    const colsRef = await db.all('PRAGMA table_info(referencias)');
    const colNamesRef = colsRef.map(c => c.name);
    if (!colNamesRef.includes('activa')) {
      await db.run('ALTER TABLE referencias ADD COLUMN activa INTEGER DEFAULT 1');
      console.log('➕ Columna activa agregada a referencias');
    }
    if (!colNamesRef.includes('eliminado_por')) {
      await db.run('ALTER TABLE referencias ADD COLUMN eliminado_por INTEGER');
      console.log('➕ Columna eliminado_por agregada a referencias');
    }
    if (!colNamesRef.includes('eliminado_en')) {
      await db.run('ALTER TABLE referencias ADD COLUMN eliminado_en DATETIME');
      console.log('➕ Columna eliminado_en agregada a referencias');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columnas de borrado suave en referencias:', e.message);
  }

  // MIGRACIÓN #24: iso_muestreos — agrega piezas_rechazadas. Junto con
  // piezas_reclasificadas y piezas_reparadas (ver MIGRACIÓN #11), un
  // muestreo "En Proceso" con hallazgos ahora tiene las 3 opciones de qué
  // se hizo con las piezas defectuosas encontradas — antes solo estaban
  // reclasificar/reparar, y no había dónde anotar las que simplemente se
  // rechazaron/desecharon. El frontend (Public/js/iso2859/muestreo.js)
  // exige que las 3 sumen exactamente el total de hallazgos antes de dejar
  // guardar (ver validarPiezasVsHallazgos), y el backend
  // (routes/iso2859.js) vuelve a validar lo mismo para no confiar solo en
  // el frontend.
  try {
    const colsMuestreos = await db.all('PRAGMA table_info(iso_muestreos)');
    if (!colsMuestreos.map(c => c.name).includes('piezas_rechazadas')) {
      await db.run('ALTER TABLE iso_muestreos ADD COLUMN piezas_rechazadas INTEGER DEFAULT 0');
      console.log('➕ Columna piezas_rechazadas agregada a iso_muestreos');
    }
  } catch (e) {
    console.error('⚠️ Error verificando columna piezas_rechazadas en iso_muestreos:', e.message);
  }

  // MIGRACIÓN #25: trazabilidad_problemas / trazabilidad_anexos — nuevo
  // módulo pedido por Julio para el tablero de Producción: registrar causa
  // raíz y solución de los problemas que salen en el ranking de
  // "Referencias con mayor % de desperdicio" y en "Motivos de rechazo",
  // hacerles seguimiento con estado (Pendiente/En_Proceso/Implementado) y
  // poder ir agregándoles anexos/notas con el tiempo sin perder lo ya
  // escrito. `tipo_contexto` + `valor_contexto` + `fabrica` identifican de
  // qué problema se trata (una referencia puntual o un motivo de rechazo);
  // `semana` se calcula sola (semana ISO) al crear el registro, ya que
  // Producción no tiene ese concepto en sus datos (solo agrupa por mes).
  // `pct_desperdicio_inicial` guarda una foto del % de desperdicio (o de
  // las unidades, si es un motivo) que tenía en el momento de crearse, para
  // no perder ese dato de referencia aunque las cifras reales cambien
  // después. Un problema reabierto (mismo contexto, todavía Pendiente o
  // En_Proceso) se sigue editando sobre la misma fila; si el último para
  // ese contexto ya estaba Implementado y el problema vuelve a aparecer, se
  // crea uno nuevo (así queda evidencia de que la solución anterior no fue
  // suficiente).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaTrazabilidad = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='trazabilidad_problemas'");
    if (!tablaTrazabilidad) {
      await db.exec(`
        CREATE TABLE trazabilidad_problemas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          fabrica TEXT NOT NULL,
          tipo_contexto TEXT NOT NULL CHECK(tipo_contexto IN ('referencia','motivo')),
          valor_contexto TEXT NOT NULL,
          semana TEXT NOT NULL,
          pct_desperdicio_inicial REAL,
          causa_raiz TEXT,
          solucion TEXT,
          responsable TEXT,
          estado TEXT NOT NULL DEFAULT 'Pendiente' CHECK(estado IN ('Pendiente','En_Proceso','Implementado')),
          creado_por INTEGER,
          creado_por_nombre TEXT,
          created_at DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime')),
          cerrado_en DATETIME,
          FOREIGN KEY (creado_por) REFERENCES usuarios(id)
        );
        CREATE TABLE trazabilidad_anexos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          problema_id INTEGER NOT NULL REFERENCES trazabilidad_problemas(id),
          nota TEXT NOT NULL,
          autor_id INTEGER,
          autor_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime')),
          FOREIGN KEY (autor_id) REFERENCES usuarios(id)
        );
        CREATE INDEX idx_trazabilidad_contexto ON trazabilidad_problemas(fabrica, tipo_contexto, valor_contexto);
        CREATE INDEX idx_trazabilidad_estado ON trazabilidad_problemas(estado);
        CREATE INDEX idx_trazabilidad_anexos_problema ON trazabilidad_anexos(problema_id);
      `);
      console.log('🆕 Tablas trazabilidad_problemas y trazabilidad_anexos creadas.');
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas de trazabilidad de producción:', e.message);
  }

  // MIGRACIÓN #26: trazabilidad_causas / trazabilidad_medidas — Julio pidió
  // (03/09, antes de haber usado el módulo en producción todavía) que la
  // causa raíz y la solución dejaran de ser un solo campo de texto en
  // trazabilidad_problemas: ahora se pueden ir agregando VARIAS causas raíz
  // (cada una con quién la registró, automático) y VARIAS medidas/intentos
  // de solución (cada una con su propio estado: En_Proceso, Funciono o
  // No_Funciono), sin perder las anteriores. Las columnas causa_raiz/
  // solucion de trazabilidad_problemas y la tabla trazabilidad_anexos
  // quedan sin usarse desde el código nuevo (no se borran, para no
  // arriesgar nada si alguna instalación ya las tenía con datos) -- el
  // seguimiento de un caso ahora se hace por completo con la lista de
  // medidas. El estado GENERAL del caso (columna `estado` de
  // trazabilidad_problemas) deja de escribirse a mano desde el formulario:
  // se recalcula solo cada vez que se agrega una medida o se le cambia el
  // estado (ver recalcularEstadoProblema en data/trazabilidadProduccion.js)
  // -- Implementado si alguna medida quedó "Funcionó", En_Proceso si tiene
  // medidas pero ninguna funcionó todavía, Pendiente si no tiene ninguna.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaCausas = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='trazabilidad_causas'");
    if (!tablaCausas) {
      await db.exec(`
        CREATE TABLE trazabilidad_causas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          problema_id INTEGER NOT NULL REFERENCES trazabilidad_problemas(id),
          texto TEXT NOT NULL,
          autor_id INTEGER,
          autor_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime')),
          FOREIGN KEY (autor_id) REFERENCES usuarios(id)
        );
        CREATE TABLE trazabilidad_medidas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          problema_id INTEGER NOT NULL REFERENCES trazabilidad_problemas(id),
          texto TEXT NOT NULL,
          estado TEXT NOT NULL DEFAULT 'En_Proceso' CHECK(estado IN ('En_Proceso','Funciono','No_Funciono')),
          autor_id INTEGER,
          autor_nombre TEXT,
          creado_en DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime')),
          FOREIGN KEY (autor_id) REFERENCES usuarios(id)
        );
        CREATE INDEX idx_trazabilidad_causas_problema ON trazabilidad_causas(problema_id);
        CREATE INDEX idx_trazabilidad_medidas_problema ON trazabilidad_medidas(problema_id);
      `);
      console.log('🆕 Tablas trazabilidad_causas y trazabilidad_medidas creadas.');
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas trazabilidad_causas/trazabilidad_medidas:', e.message);
  }

  // MIGRACIÓN #27: responsable_id/responsable_nombre en trazabilidad_causas
  // y trazabilidad_medidas — Julio pidió (03/09, mismo día que la #26, antes
  // de usar el módulo en producción) que el responsable ya NO sea un campo
  // del problema en general, sino uno por cada causa raíz y cada medida
  // (quien detecta la causa, quien la investiga y quien ejecuta la medida no
  // siempre es la misma persona). Se elige de la lista de usuarios del
  // sistema (no texto libre) y queda aparte del autor automático (quién la
  // escribió y cuándo, eso no cambia). La columna `responsable` de
  // trazabilidad_problemas queda sin usarse desde el código nuevo (mismo
  // criterio que las demás migraciones de este módulo: no se borra).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsCausas = await db.all("PRAGMA table_info(trazabilidad_causas)");
    const nombresCausas = colsCausas.map((c) => c.name);
    if (!nombresCausas.includes('responsable_id')) {
      await db.exec('ALTER TABLE trazabilidad_causas ADD COLUMN responsable_id INTEGER REFERENCES usuarios(id)');
      await db.exec('ALTER TABLE trazabilidad_causas ADD COLUMN responsable_nombre TEXT');
      console.log('➕ Columnas responsable_id/responsable_nombre agregadas a trazabilidad_causas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando responsable a trazabilidad_causas:', e.message);
  }
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsMedidas = await db.all("PRAGMA table_info(trazabilidad_medidas)");
    const nombresMedidas = colsMedidas.map((c) => c.name);
    if (!nombresMedidas.includes('responsable_id')) {
      await db.exec('ALTER TABLE trazabilidad_medidas ADD COLUMN responsable_id INTEGER REFERENCES usuarios(id)');
      await db.exec('ALTER TABLE trazabilidad_medidas ADD COLUMN responsable_nombre TEXT');
      console.log('➕ Columnas responsable_id/responsable_nombre agregadas a trazabilidad_medidas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando responsable a trazabilidad_medidas:', e.message);
  }

  // MIGRACIÓN #28: causa_id en trazabilidad_medidas — Julio pidió (03/09,
  // mismo día, todavía sin uso real del módulo) que causas raíz y medidas
  // vuelvan a ser DOS listas separadas (no una sola línea de tiempo
  // mezclada), pero relacionadas: cada medida debe decir para cuál causa
  // raíz es. Columna nullable a propósito -- una medida vieja (de antes de
  // este cambio) puede quedar sin causa asociada; el frontend las agrupa
  // aparte ("Otras medidas") en vez de perderlas u obligar a adivinar de
  // cuál causa eran.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsMedidasCausaId = await db.all("PRAGMA table_info(trazabilidad_medidas)");
    if (!colsMedidasCausaId.map((c) => c.name).includes('causa_id')) {
      await db.exec('ALTER TABLE trazabilidad_medidas ADD COLUMN causa_id INTEGER REFERENCES trazabilidad_causas(id)');
      console.log('➕ Columna causa_id agregada a trazabilidad_medidas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando causa_id a trazabilidad_medidas:', e.message);
  }

  // MIGRACIÓN #29: trazabilidad_catalogo_causas / trazabilidad_catalogo_medidas
  // — catálogo administrable (pestaña Catálogos de Gestión) de causas raíz
  // posibles, cada una con sus propias medidas posibles ligadas. `activo`
  // sigue el mismo patrón de "nunca borrar de verdad" que ya usan otros
  // catálogos del sistema (defectos ISO, etc.) -- desactivar en vez de
  // eliminar cuando ya se usó en algún caso real o ya tiene medidas.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaCatalogoCausas = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='trazabilidad_catalogo_causas'");
    if (!tablaCatalogoCausas) {
      await db.exec(`
        CREATE TABLE trazabilidad_catalogo_causas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          texto TEXT NOT NULL,
          activo TEXT NOT NULL DEFAULT 'Activo' CHECK(activo IN ('Activo','Inactivo')),
          creado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE trazabilidad_catalogo_medidas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          causa_catalogo_id INTEGER NOT NULL REFERENCES trazabilidad_catalogo_causas(id),
          texto TEXT NOT NULL,
          activo TEXT NOT NULL DEFAULT 'Activo' CHECK(activo IN ('Activo','Inactivo')),
          creado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX idx_trazabilidad_catalogo_medidas_causa ON trazabilidad_catalogo_medidas(causa_catalogo_id);
      `);
      console.log('🆕 Tablas trazabilidad_catalogo_causas y trazabilidad_catalogo_medidas creadas.');
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas de catálogo de trazabilidad:', e.message);
  }

  // MIGRACIÓN #30: causa_catalogo_id en trazabilidad_causas — liga cada
  // causa ya registrada en un caso real con la causa del catálogo (#29) de
  // la que vino (o que se creó sola al escribir "Otra"). Nullable: una
  // causa de antes de esta migración queda sin esa relación (el frontend
  // simplemente no le sugiere medidas de catálogo a esas causas viejas).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsCausasCatalogo = await db.all("PRAGMA table_info(trazabilidad_causas)");
    if (!colsCausasCatalogo.map((c) => c.name).includes('causa_catalogo_id')) {
      await db.exec('ALTER TABLE trazabilidad_causas ADD COLUMN causa_catalogo_id INTEGER REFERENCES trazabilidad_catalogo_causas(id)');
      console.log('➕ Columna causa_catalogo_id agregada a trazabilidad_causas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando causa_catalogo_id a trazabilidad_causas:', e.message);
  }

  // MIGRACIÓN #31: limpieza de medidas "sueltas" (causa_id NULL, de antes de
  // la MIGRACIÓN #28) — Julio pidió (04/09) quitar por completo esa
  // situación: ya no había datos reales que le preocuparan, así que en vez
  // de seguir mostrándolas aparte en el frontend ("medidas sueltas"), se
  // borran directamente. Solo puede haber alguna la primera vez que corre
  // esta migración con datos de antes del 03/09 -- desde entonces toda
  // medida nueva siempre trae su causa_id (routes/produccion.js lo exige),
  // así que después de la primera vez esta consulta no encuentra nada y no
  // hace nada (es segura de correr en cada arranque). Se recalcula el
  // estado de cada caso afectado por si la medida borrada era la que lo
  // tenía en Implementado/En_Proceso.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const problemasAfectados = await db.all('SELECT DISTINCT problema_id FROM trazabilidad_medidas WHERE causa_id IS NULL');
    if (problemasAfectados.length > 0) {
      await db.run('DELETE FROM trazabilidad_medidas WHERE causa_id IS NULL');
      for (const { problema_id } of problemasAfectados) {
        const medidasRestantes = await db.all('SELECT estado FROM trazabilidad_medidas WHERE problema_id = ?', [problema_id]);
        let estado;
        if (medidasRestantes.some((m) => m.estado === 'Funciono')) estado = 'Implementado';
        else if (medidasRestantes.length > 0) estado = 'En_Proceso';
        else estado = 'Pendiente';
        await db.run(
          `UPDATE trazabilidad_problemas
             SET estado = ?,
                 cerrado_en = CASE WHEN ? = 'Implementado' THEN COALESCE(cerrado_en, datetime('now','localtime')) ELSE NULL END,
                 actualizado_en = datetime('now','localtime')
           WHERE id = ?`,
          [estado, estado, problema_id]
        );
      }
      console.log(`🧹 Migración #31: se eliminaron medidas sin causa raíz específica de ${problemasAfectados.length} caso(s) de Producción (datos de antes de la MIGRACIÓN #28) y se recalculó su estado.`);
    }
  } catch (e) {
    console.error('⚠️ Error en migración #31 (limpieza de medidas sin causa):', e.message);
  }

  // MIGRACIÓN #32: columna `encargado` en iso_areas (catálogo "Áreas de
  // Inspección", administrado desde Gestión -> Catálogos). Pedido por Julio
  // (04/09): además de reusar este mismo catálogo para el nuevo módulo de
  // "Reportes por Áreas" (identifica en qué área ocurrió el problema), cada
  // área necesita guardar quién es su encargado -- la persona a la que hay
  // que avisar. Columna de texto libre y nullable a propósito: Julio va a
  // llenarla él mismo desde la pantalla, área por área, así que las áreas
  // que ya existían quedan sin encargado hasta que él lo escriba (no hay
  // manera de adivinarlo).
  try {
    const colsIsoAreas = await db.all("PRAGMA table_info(iso_areas)");
    if (!colsIsoAreas.map((c) => c.name).includes('encargado')) {
      await db.exec('ALTER TABLE iso_areas ADD COLUMN encargado TEXT');
      console.log('➕ Columna encargado agregada a iso_areas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando encargado a iso_areas:', e.message);
  }

  // MIGRACIÓN #33: módulo "Reportes por Áreas" (pedido por Julio, 04/09).
  // Los 3 tipos de reporte (Rápido, Completo, Informativo) viven en UNA sola
  // tabla `reportes` con una columna `tipo` -- igual que trazabilidad_problemas
  // ya usa `tipo_contexto` para dos formas del mismo concepto. La razón:
  // "escalar" un Reporte Rápido a Completo es solo cambiar ese campo
  // (UPDATE reportes SET tipo='completo'), sin copiar filas ni perder el
  // historial de que empezó como Rápido (mismo id, misma fecha de creación).
  //
  // Reusa el catálogo `iso_areas` ("Áreas de Inspección" de Gestión ->
  // Catálogos, ver MIGRACIÓN #32 para el campo `encargado`) como catálogo de
  // áreas -- Julio pidió no duplicar un catálogo nuevo cuando ya existe uno
  // que representa lo mismo (dónde, en la planta, pasó algo).
  //
  // Columnas de `reportes` que no aplican a todos los tipos quedan NULL para
  // los que no las usan (mismo patrón que columnas nullable en otras tablas
  // de este archivo): urgencia/referencia/lote/estado son de rapido/completo;
  // titulo/contenido/fecha_vigencia son de informativo.
  //
  // Estados: 'rapido' usa Pendiente -> Revisado (se cierra sin escalar) o
  // pasa a tipo='completo' (y ahí el estado ya lo recalcula solo el mismo
  // criterio de trazabilidad_problemas: Pendiente/En_Proceso/Implementado
  // según las medidas). 'informativo' no usa esta columna -- su vigencia se
  // calcula sola comparando fecha_vigencia contra hoy, no se guarda aparte.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaReportes = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='reportes'");
    if (!tablaReportes) {
      await db.exec(`
        CREATE TABLE reportes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipo TEXT NOT NULL CHECK(tipo IN ('rapido','completo','informativo')),
          area_origen_id INTEGER REFERENCES iso_areas(id),
          referencia TEXT,
          lote TEXT,
          urgencia TEXT CHECK(urgencia IS NULL OR urgencia IN ('Baja','Media','Alta','Critica')),
          titulo TEXT,
          descripcion TEXT,
          estado TEXT CHECK(estado IS NULL OR estado IN ('Pendiente','Revisado','En_Proceso','Implementado')),
          fecha_vigencia TEXT,
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          created_at DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE reportes_causas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporte_id INTEGER NOT NULL REFERENCES reportes(id),
          texto TEXT NOT NULL,
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE reportes_medidas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporte_id INTEGER NOT NULL REFERENCES reportes(id),
          causa_id INTEGER NOT NULL REFERENCES reportes_causas(id),
          texto TEXT NOT NULL,
          estado TEXT NOT NULL DEFAULT 'En_Proceso' CHECK(estado IN ('En_Proceso','Funciono','No_Funciono')),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          creado_en DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE reportes_adjuntos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporte_id INTEGER NOT NULL REFERENCES reportes(id),
          archivo TEXT NOT NULL,
          nombre_original TEXT,
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE reportes_destinos (
          reporte_id INTEGER NOT NULL REFERENCES reportes(id),
          area_id INTEGER NOT NULL REFERENCES iso_areas(id),
          PRIMARY KEY (reporte_id, area_id)
        );
        CREATE INDEX idx_reportes_tipo ON reportes(tipo);
        CREATE INDEX idx_reportes_estado ON reportes(estado);
        CREATE INDEX idx_reportes_area ON reportes(area_origen_id);
        CREATE INDEX idx_reportes_causas_reporte ON reportes_causas(reporte_id);
        CREATE INDEX idx_reportes_medidas_reporte ON reportes_medidas(reporte_id);
        CREATE INDEX idx_reportes_adjuntos_reporte ON reportes_adjuntos(reporte_id);
        CREATE INDEX idx_reportes_destinos_area ON reportes_destinos(area_id);
      `);
      console.log('🆕 Tablas del módulo Reportes por Áreas creadas (reportes, reportes_causas, reportes_medidas, reportes_adjuntos, reportes_destinos).');
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas del módulo Reportes por Áreas:', e.message);
  }

  // MIGRACIÓN #34: columna `telefono` en usuarios. Pedido por Julio (07/09)
  // para unificar: en vez de mantener un catálogo aparte de contactos de
  // WhatsApp para avisos de Reportes por Áreas, cada usuario del sistema
  // (los que ya tienen cuenta y contraseña) puede tener su propio número, y
  // ese es el que se usa como destinatario al mandar el aviso de un Reporte
  // Rápido. Columna de texto libre y nullable a propósito -- un usuario
  // puede no tener número todavía, y no debería poder elegirse como
  // destinatario hasta que alguien se lo complete desde Gestión → Usuarios.
  // Formato esperado: solo el número con indicativo de país (ej.
  // "573001234567"), sin el sufijo "@c.us" que usa internamente
  // whatsapp-web.js -- ese sufijo se agrega solo al momento de enviar (ver
  // el mismo criterio que ya usa el comando "cerrar" del bot).
  try {
    const colsUsuarios = await db.all("PRAGMA table_info(usuarios)");
    if (!colsUsuarios.map((c) => c.name).includes('telefono')) {
      await db.exec('ALTER TABLE usuarios ADD COLUMN telefono TEXT');
      console.log('➕ Columna telefono agregada a usuarios');
    }
  } catch (e) {
    console.error('⚠️ Error agregando telefono a usuarios:', e.message);
  }

  // MIGRACIÓN #35: conectar Reportes por Áreas con los catálogos que ya
  // existen en otros módulos, pedido por Julio (07/09) para el nuevo
  // asistente de creación:
  //   - `reportes.defecto_id` (nullable): "el problema" de un Reporte
  //     Completo se elige del mismo catálogo de defectos que ya administra
  //     Muestreos ISO 2859 (iso_tipificacion_defectos) -- no se duplica un
  //     catálogo de "problemas" aparte.
  //   - `reportes_causas.causa_catalogo_id` (nullable): la causa raíz de un
  //     Reporte Completo se puede elegir del mismo catálogo compartido de
  //     causas/medidas que ya usa Seguimiento de Producción
  //     (trazabilidad_catalogo_causas) -- mismo criterio EXACTO que ya usa
  //     trazabilidad_causas.causa_catalogo_id (ver MIGRACIÓN #30): nullable
  //     porque también se puede escribir una causa nueva de una vez (queda
  //     sin id de catálogo, o se agrega sola al catálogo si se resuelve así
  //     desde el backend). No se agrega el equivalente a `reportes_medidas`
  //     porque tampoco existe en trazabilidad_medidas -- las medidas del
  //     catálogo solo prestan su texto, no dejan rastro del id elegido.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsReportes = await db.all("PRAGMA table_info(reportes)");
    if (!colsReportes.map((c) => c.name).includes('defecto_id')) {
      await db.exec('ALTER TABLE reportes ADD COLUMN defecto_id INTEGER REFERENCES iso_tipificacion_defectos(id)');
      console.log('➕ Columna defecto_id agregada a reportes');
    }
  } catch (e) {
    console.error('⚠️ Error agregando defecto_id a reportes:', e.message);
  }
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsReportesCausas = await db.all("PRAGMA table_info(reportes_causas)");
    if (!colsReportesCausas.map((c) => c.name).includes('causa_catalogo_id')) {
      await db.exec('ALTER TABLE reportes_causas ADD COLUMN causa_catalogo_id INTEGER REFERENCES trazabilidad_catalogo_causas(id)');
      console.log('➕ Columna causa_catalogo_id agregada a reportes_causas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando causa_catalogo_id a reportes_causas:', e.message);
  }
  // Julio pidió (07/09, en la misma conversación) que quedara amarrado
  // defecto↔causa: al elegir "el problema" en un Reporte Completo, el
  // selector de causa raíz debe traer SOLO las causas que ya se hayan
  // usado/agregado para ESE defecto en concreto -- no el catálogo entero.
  // Columna nullable porque las causas que ya existían (todas las de
  // Producción, que no tiene el concepto de "defecto") se quedan sin ligar
  // a ninguno -- no aparecen al filtrar por defecto, pero siguen intactas
  // para Seguimiento de Producción, que sigue viendo el catálogo completo
  // sin filtrar (ver listarCausasCatalogo en data/trazabilidadCatalogo.js).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsCatalogoCausas = await db.all("PRAGMA table_info(trazabilidad_catalogo_causas)");
    if (!colsCatalogoCausas.map((c) => c.name).includes('defecto_id')) {
      await db.exec('ALTER TABLE trazabilidad_catalogo_causas ADD COLUMN defecto_id INTEGER REFERENCES iso_tipificacion_defectos(id)');
      console.log('➕ Columna defecto_id agregada a trazabilidad_catalogo_causas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando defecto_id a trazabilidad_catalogo_causas:', e.message);
  }

  // MIGRACIÓN #36: elimina trazabilidad_anexos -- confirmado con Julio
  // (07/09) que esta tabla quedó sin usarse desde la MIGRACIÓN #26 (el
  // seguimiento de un caso se hace por completo con las listas de causas/
  // medidas) y nunca llegó a tener datos reales en producción. Se borra
  // directamente (no se desactiva, no hay nada real que preservar).
  try {
    const tablaAnexos = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='trazabilidad_anexos'");
    if (tablaAnexos) {
      await db.exec('DROP TABLE trazabilidad_anexos');
      console.log('🗑️ Tabla trazabilidad_anexos eliminada (sin uso).');
    }
  } catch (e) {
    console.error('⚠️ Error eliminando trazabilidad_anexos:', e.message);
  }

  // MIGRACIÓN #37: unifica causas raíz y medidas entre Trazabilidad de
  // Producción y Reportes por Áreas -- pedido por Julio (07/09): la misma
  // causa real (ej. un defecto que se ve tanto en el tablero de Producción
  // como en un Reporte de un área) se pueda vincular a los dos casos a la
  // vez y compartir el mismo historial de medidas, sin importar desde cuál
  // módulo se trabaje.
  //
  // trazabilidad_causas/trazabilidad_medidas (Producción) y reportes_causas/
  // reportes_medidas (Reportes) quedan reemplazadas por:
  //   - causas_raiz: una fila por causa real (ya no cuelga de un solo
  //     problema_id/reporte_id).
  //   - causas_raiz_casos: tabla puente -- a qué caso(s) está vinculada esa
  //     causa (tipo_caso 'problema' o 'reporte' + caso_id). Una causa con
  //     más de un vínculo es una causa compartida entre módulos.
  //   - medidas: cuelga de causa_id (no de un caso) -- así, si una causa
  //     está vinculada a dos casos, sus medidas se ven y se editan igual
  //     desde cualquiera de los dos.
  //
  // La vinculación entre módulos SIEMPRE es una acción explícita del
  // analista (ver vincularCausaExistente en data/causasRaiz.js) -- nunca
  // automática por coincidir el texto del catálogo: el mismo defecto puede
  // tener causas distintas según la fábrica/área (ejemplo de Julio: "I1
  // Incompleto" es falta de verificación en Fábrica, pero parámetros de
  // máquina en Inyección).
  //
  // Julio confirmó (07/09) que los registros que había en las 4 tablas
  // viejas eran solo pruebas -- se borran sin migrar nada.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaNueva = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='causas_raiz'");
    if (!tablaNueva) {
      await db.exec('DROP TABLE IF EXISTS trazabilidad_medidas');
      await db.exec('DROP TABLE IF EXISTS trazabilidad_causas');
      await db.exec('DROP TABLE IF EXISTS reportes_medidas');
      await db.exec('DROP TABLE IF EXISTS reportes_causas');
      await db.exec(`
        CREATE TABLE causas_raiz (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          texto TEXT NOT NULL,
          causa_catalogo_id INTEGER REFERENCES trazabilidad_catalogo_causas(id),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE causas_raiz_casos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          causa_id INTEGER NOT NULL REFERENCES causas_raiz(id),
          tipo_caso TEXT NOT NULL CHECK(tipo_caso IN ('problema','reporte')),
          caso_id INTEGER NOT NULL,
          vinculado_por_id INTEGER REFERENCES usuarios(id),
          vinculado_por_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime')),
          UNIQUE(causa_id, tipo_caso, caso_id)
        );
        CREATE TABLE medidas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          causa_id INTEGER NOT NULL REFERENCES causas_raiz(id),
          texto TEXT NOT NULL,
          estado TEXT NOT NULL DEFAULT 'En_Proceso' CHECK(estado IN ('En_Proceso','Funciono','No_Funciono')),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          creado_en DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX idx_causas_raiz_casos_causa ON causas_raiz_casos(causa_id);
        CREATE INDEX idx_causas_raiz_casos_caso ON causas_raiz_casos(tipo_caso, caso_id);
        CREATE INDEX idx_medidas_causa ON medidas(causa_id);
      `);
      console.log('🆕 Tablas causas_raiz, causas_raiz_casos y medidas creadas (reemplazan trazabilidad_causas/medidas y reportes_causas/medidas).');
    }
  } catch (e) {
    console.error('⚠️ Error creando tablas unificadas de causas/medidas:', e.message);
  }

  // MIGRACIÓN #38: módulo unificado "Problemas" -- Julio pidió (07-08/09)
  // rehacer por completo el diseño de la MIGRACIÓN #37. Aquel rediseño solo
  // tendía un puente entre Trazabilidad de Producción y Reportes por Áreas
  // (dos módulos separados que podían compartir una causa); lo que Julio
  // necesita de verdad es UN solo lugar donde quede registrado y bajo
  // seguimiento CUALQUIER problema de cualquier proceso, sin depender de la
  // memoria de nadie ("necesitamos mantenernos informados de todos los
  // problemas... no sé cómo poder hacerle seguimiento a todo sin depender
  // de la memoria").
  //
  // Por eso Trazabilidad de Producción (trazabilidad_problemas) y la parte
  // de causa raíz/medidas de Reportes por Áreas (reportes tipo 'rapido' y
  // 'completo') se fusionan en una sola tabla `problemas`, con:
  //   - `origen`: de dónde salió el registro -- 'produccion' (desde el
  //     tablero de Producción: rankings de desperdicio por referencia o
  //     motivos de rechazo), 'reporte' (una incidencia de línea reportada
  //     por un área) o 'general' (un problema que se detecta caminando la
  //     planta o revisando los "tops", sin abrir primero ni el tablero de
  //     Producción ni Reportes por Áreas -- se registra directo en el
  //     módulo Problemas).
  //   - Los campos de contexto de cada origen quedan juntos en la misma
  //     tabla (nullable los que no aplican a un origen, mismo criterio que
  //     ya usaba `reportes` con sus 3 tipos): fabrica/tipo_contexto/
  //     valor_contexto/semana/pct_desperdicio_inicial (de Producción) y
  //     area_origen_id/referencia/lote (de Reportes). `defecto_id`
  //     (catálogo compartido iso_tipificacion_defectos) y `descripcion`
  //     aplican a cualquier origen.
  //   - `criticidad`: Baja/Media/Alta -- Julio pidió explícitamente que NO
  //     hubiera un cuarto nivel "Crítica" -- para poder priorizar qué
  //     atacar primero al revisar la lista abierta, y para las alertas que
  //     pidió ("avisarme los que son críticos").
  //   - `estado`: Pendiente/En_Proceso/Implementado (mismo criterio de
  //     siempre, recalculado solo según las medidas) + 'Descartado' (nuevo
  //     -- para cuando, al revisar, se decide que no amerita seguimiento;
  //     antes no existía esa salida y quedaba forzado a "Pendiente" para
  //     siempre).
  //
  // Los "Reportes Informativos" (boletines entre áreas, no son problemas)
  // NO se tocan -- Julio confirmó que se quedan aparte, sin fusionar. La
  // tabla `reportes` sigue existiendo, de aquí en adelante solo con
  // registros tipo='informativo'.
  //
  // causas_raiz deja de colgar de causas_raiz_casos (la tabla puente de la
  // MIGRACIÓN #37 ya no hace falta -- con un solo tipo de caso no hay nada
  // que "puentear") y pasa a tener un `problema_id` directo. `medidas`
  // sigue colgando de `causa_id`, igual que antes.
  //
  // Julio confirmó (07-08/09) que todo lo que había en trazabilidad_problemas,
  // causas_raiz/causas_raiz_casos/medidas y los reportes tipo 'rapido'/
  // 'completo' de la tabla `reportes` eran pruebas -- se borran sin migrar
  // nada (mismo criterio que ya se usó en la MIGRACIÓN #37).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaProblemas = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='problemas'");
    if (!tablaProblemas) {
      await db.exec('DROP TABLE IF EXISTS causas_raiz_casos');
      await db.exec('DROP TABLE IF EXISTS medidas');
      await db.exec('DROP TABLE IF EXISTS causas_raiz');
      await db.exec('DROP TABLE IF EXISTS trazabilidad_problemas');
      // Reportes Rápido/Completo confirmados de prueba -- se borran sus
      // filas (Informativo no se toca; no se borra la tabla en sí).
      await db.exec("DELETE FROM reportes WHERE tipo IN ('rapido','completo')");

      await db.exec(`
        CREATE TABLE problemas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          origen TEXT NOT NULL CHECK(origen IN ('produccion','reporte','general')),
          fabrica TEXT,
          tipo_contexto TEXT CHECK(tipo_contexto IS NULL OR tipo_contexto IN ('referencia','motivo')),
          valor_contexto TEXT,
          semana TEXT,
          pct_desperdicio_inicial REAL,
          area_origen_id INTEGER REFERENCES iso_areas(id),
          referencia TEXT,
          lote TEXT,
          defecto_id INTEGER REFERENCES iso_tipificacion_defectos(id),
          descripcion TEXT,
          criticidad TEXT NOT NULL DEFAULT 'Media' CHECK(criticidad IN ('Baja','Media','Alta')),
          estado TEXT NOT NULL DEFAULT 'Pendiente' CHECK(estado IN ('Pendiente','En_Proceso','Implementado','Descartado')),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          creado_en DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime')),
          cerrado_en DATETIME
        );
        CREATE TABLE causas_raiz (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          problema_id INTEGER NOT NULL REFERENCES problemas(id),
          texto TEXT NOT NULL,
          causa_catalogo_id INTEGER REFERENCES trazabilidad_catalogo_causas(id),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE medidas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          causa_id INTEGER NOT NULL REFERENCES causas_raiz(id),
          texto TEXT NOT NULL,
          estado TEXT NOT NULL DEFAULT 'En_Proceso' CHECK(estado IN ('En_Proceso','Funciono','No_Funciono')),
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          responsable_id INTEGER REFERENCES usuarios(id),
          responsable_nombre TEXT,
          creado_en DATETIME DEFAULT (datetime('now','localtime')),
          actualizado_en DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX idx_problemas_origen ON problemas(origen);
        CREATE INDEX idx_problemas_estado ON problemas(estado);
        CREATE INDEX idx_problemas_criticidad ON problemas(criticidad);
        CREATE INDEX idx_problemas_contexto ON problemas(fabrica, tipo_contexto, valor_contexto);
        CREATE INDEX idx_causas_raiz_problema ON causas_raiz(problema_id);
        CREATE INDEX idx_medidas_causa ON medidas(causa_id);
      `);
      console.log('🆕 Módulo unificado "Problemas" creado (tabla problemas + causas_raiz/medidas rehechas) -- reemplaza trazabilidad_problemas y los Reportes tipo Rápido/Completo.');
    }
  } catch (e) {
    console.error('⚠️ Error creando el módulo unificado de Problemas:', e.message);
  }

  // MIGRACIÓN #39 (08/09, pedido por Julio): liga sola el Defecto de los
  // problemas de Producción que ya existían y se habían quedado sin uno --
  // Julio dudó de que "motivo de rechazo" y "Problema/Defecto" fueran cosas
  // distintas ("dos cosas tengo dudas por que defectos y motivo de rechazo
  // son diferentes"); revisando los datos reales, 257 de 314 motivos (82%)
  // coinciden con un Defecto del catálogo -- para él, en la práctica, son lo
  // mismo. Esta migración (y resolverDefectoIdPorMotivo() en
  // data/problemas.js, que hace lo mismo para cualquier problema NUEVO que
  // se cree de ahora en adelante) los liga automáticamente:
  //   1) por el texto completo exacto (mismo formato "CÓDIGO - DESCRIPCIÓN"
  //      en motivo y en Defecto);
  //   2) si no, por el código antes del " - " (para cuando el texto tiene
  //      alguna diferencia menor de redacción pero el código es el mismo).
  // A propósito NO tiene guarda de "ya se corrió antes" -- el UPDATE solo
  // toca filas con defecto_id todavía NULL, así que en cada arranque es
  // gratis (no encuentra nada que cambiar) salvo cuando de verdad hay algo
  // nuevo que ligar -- por ejemplo, el día que alguien dé de alta en el
  // catálogo uno de los códigos que Producción ya usa pero todavía no
  // existe ahí (D6, D14, D15, D19, K7, K22, K26, K28, K30, PT10, a la fecha
  // de esta migración), los problemas viejos con ese motivo quedan ligados
  // solos, sin tener que volver a tocar nada.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const porTexto = await db.run(`
      UPDATE problemas
      SET defecto_id = (
        SELECT d.id FROM iso_tipificacion_defectos d
        WHERE UPPER(TRIM(d.descripcion)) = UPPER(TRIM(problemas.valor_contexto))
        LIMIT 1
      )
      WHERE origen = 'produccion' AND tipo_contexto = 'motivo' AND defecto_id IS NULL
        AND valor_contexto IS NOT NULL AND TRIM(valor_contexto) != ''
        AND EXISTS (
          SELECT 1 FROM iso_tipificacion_defectos d
          WHERE UPPER(TRIM(d.descripcion)) = UPPER(TRIM(problemas.valor_contexto))
        )
    `);
    const porCodigo = await db.run(`
      UPDATE problemas
      SET defecto_id = (
        SELECT d.id FROM iso_tipificacion_defectos d
        WHERE UPPER(d.codigo) = UPPER(TRIM(SUBSTR(problemas.valor_contexto, 1, INSTR(problemas.valor_contexto, ' - ') - 1)))
        LIMIT 1
      )
      WHERE origen = 'produccion' AND tipo_contexto = 'motivo' AND defecto_id IS NULL
        AND valor_contexto IS NOT NULL AND INSTR(valor_contexto, ' - ') > 1
        AND EXISTS (
          SELECT 1 FROM iso_tipificacion_defectos d
          WHERE UPPER(d.codigo) = UPPER(TRIM(SUBSTR(problemas.valor_contexto, 1, INSTR(problemas.valor_contexto, ' - ') - 1)))
        )
    `);
    const totalLigados = (porTexto.changes || 0) + (porCodigo.changes || 0);
    if (totalLigados > 0) {
      console.log(`🔗 Migración #39: se ligó el Defecto de ${totalLigados} problema(s) de Producción que se habían quedado sin uno (${porTexto.changes || 0} por texto exacto, ${porCodigo.changes || 0} por código).`);
    }
  } catch (e) {
    console.error('⚠️ Error ligando Defecto por motivo (MIGRACIÓN #39):', e.message);
  }

  // MIGRACIÓN #40: elec_config_cableado.forma_cableado -- agrega FOREIGN
  // KEY hacia elec_fotos_cableado(forma_cableado). Al mapear qué tablas no
  // cruzaban entre sí (08/09) se verificó que las 56 formas de cableado
  // usadas en las 450 filas de elec_config_cableado son exactamente las
  // mismas 56 que ya tienen foto en elec_fotos_cableado -- cero huérfanas
  // -- así que se puede declarar la relación real sin perder ni romper
  // ningún dato. SQLite no permite agregar una FOREIGN KEY a una tabla
  // existente con ALTER TABLE, así que se reconstruye la tabla completa
  // (mismo patrón que ya se usó arriba para iso_lotes y seguimiento_cambios).
  try {
    const fksConfigCableado = await db.all('PRAGMA foreign_key_list(elec_config_cableado)');
    const yaConectada = fksConfigCableado.some(fk => fk.table === 'elec_fotos_cableado');
    if (!yaConectada) {
      await db.exec(`
        CREATE TABLE elec_config_cableado_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          version_id INTEGER NOT NULL UNIQUE,
          cortar_puntas INTEGER DEFAULT 0,
          posicion_punto TEXT,
          empujar_cables INTEGER DEFAULT 0,
          forma_cableado TEXT,
          referencia_cable TEXT,
          no_aplica_medias INTEGER DEFAULT 0,
          FOREIGN KEY (version_id) REFERENCES versiones(id) ON DELETE CASCADE,
          FOREIGN KEY (forma_cableado) REFERENCES elec_fotos_cableado(forma_cableado)
        );
        INSERT INTO elec_config_cableado_new SELECT * FROM elec_config_cableado;
        DROP TABLE elec_config_cableado;
        ALTER TABLE elec_config_cableado_new RENAME TO elec_config_cableado;
        CREATE INDEX IF NOT EXISTS idx_elec_config_forma ON elec_config_cableado(forma_cableado);
      `);
      console.log('🔗 elec_config_cableado.forma_cableado conectada a elec_fotos_cableado (FOREIGN KEY agregada).');
    }
  } catch (e) {
    console.error('⚠️ Error conectando elec_config_cableado con elec_fotos_cableado:', e.message);
  }

  // MIGRACIÓN #41: iso_referencias.tipo_producto -- agrega FOREIGN KEY
  // hacia iso_planes_muestreo(producto). Verificado 08/09: las 17.985
  // referencias tienen su tipo_producto cubierto por un plan de muestreo
  // -- cero huérfanas. Mismo motivo y mismo método que la MIGRACIÓN #40
  // (rebuild completo, SQLite no soporta agregar FK con ALTER TABLE).
  // (MIGRACIÓN #92: se salta cuando iso_referencias ya se unió a la tabla única.)
  if (!isoReferenciasUnidas) try {
    const fksIsoReferencias = await db.all('PRAGMA foreign_key_list(iso_referencias)');
    const yaConectada = fksIsoReferencias.some(fk => fk.table === 'iso_planes_muestreo');
    if (!yaConectada) {
      await db.exec(`
        CREATE TABLE iso_referencias_new (
          nombre TEXT PRIMARY KEY,
          tipo_producto TEXT NOT NULL REFERENCES iso_planes_muestreo(producto),
          estado TEXT DEFAULT 'Activo'
        );
        INSERT INTO iso_referencias_new SELECT * FROM iso_referencias;
        DROP TABLE iso_referencias;
        ALTER TABLE iso_referencias_new RENAME TO iso_referencias;
      `);
      console.log('🔗 iso_referencias.tipo_producto conectada a iso_planes_muestreo (FOREIGN KEY agregada).');
    }
  } catch (e) {
    console.error('⚠️ Error conectando iso_referencias con iso_planes_muestreo:', e.message);
  }

  // MIGRACIÓN #42 (08/09, pedido por Julio): 3 campos nuevos en el módulo
  // "Problemas", pensados para el reporte PDF de cada problema --
  //   - Cantidades: para un problema de Producción (origen='produccion') ya
  //     existe `pct_desperdicio_inicial` (una foto del % de desperdicio o de
  //     las unidades rechazadas, tomada del tablero de Producción en el
  //     momento -- MIGRACIÓN #24) y se sigue usando igual, sin pedir nada
  //     nuevo. Para un problema de Reporte de área o General
  //     (origen='reporte'/'general') no existía ningún dato de cantidad --
  //     se agregan `cantidad_total` y `cantidad_afectada` (Julio: "que yo le
  //     ponga la cantidad, pero que me genere solo el % de desperdicio" --
  //     con las dos, el % se calcula solo, nunca a mano, mismo criterio que
  //     ya usa data/garantias.js con sus porcentajes).
  //   - Tratamiento: disposición única -- Liberar/Rechazar/Reclasificar/
  //     Reparar -- que Julio pidió poder elegir SOLO al crear un problema de
  //     Reporte de área o General (no aplica a Producción, que no tiene esa
  //     decisión). A propósito SIN CHECK de SQLite (igual que
  //     iso_muestreos.decision): se valida en la app (ver TRATAMIENTOS en
  //     data/problemas.js), porque un problema de Producción nunca debe
  //     tener que cumplir esa restricción.
  //   - Evidencia gráfica: nueva tabla `problemas_adjuntos`, calcada de
  //     `reportes_adjuntos` (MIGRACIÓN #38) -- Julio pidió poder "agregar una
  //     foto" a un problema de Reporte de área o General, en cualquier
  //     momento (no solo al crearlo). Mismo patrón de siempre: multer +
  //     EVIDENCIAS_DIR + una fila por archivo (ver routes/problemas.js).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsProblemas = await db.all('PRAGMA table_info(problemas)');
    const nombresColsProblemas = colsProblemas.map((c) => c.name);
    if (!nombresColsProblemas.includes('cantidad_total')) {
      await db.run('ALTER TABLE problemas ADD COLUMN cantidad_total REAL');
      console.log('➕ Columna cantidad_total agregada a problemas');
    }
    if (!nombresColsProblemas.includes('cantidad_afectada')) {
      await db.run('ALTER TABLE problemas ADD COLUMN cantidad_afectada REAL');
      console.log('➕ Columna cantidad_afectada agregada a problemas');
    }
    if (!nombresColsProblemas.includes('tratamiento')) {
      await db.run('ALTER TABLE problemas ADD COLUMN tratamiento TEXT');
      console.log('➕ Columna tratamiento agregada a problemas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando cantidad_total/cantidad_afectada/tratamiento a problemas:', e.message);
  }
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const tablaProblemasAdjuntos = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='problemas_adjuntos'");
    if (!tablaProblemasAdjuntos) {
      await db.exec(`
        CREATE TABLE problemas_adjuntos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          problema_id INTEGER NOT NULL REFERENCES problemas(id),
          archivo TEXT NOT NULL,
          nombre_original TEXT,
          autor_id INTEGER REFERENCES usuarios(id),
          autor_nombre TEXT,
          fecha DATETIME DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX idx_problemas_adjuntos_problema ON problemas_adjuntos(problema_id);
      `);
      console.log('🆕 Tabla problemas_adjuntos creada (evidencia gráfica del módulo Problemas).');
    }
  } catch (e) {
    console.error('⚠️ Error creando problemas_adjuntos:', e.message);
  }

  // MIGRACIÓN #43 (08/09, pedido por Julio): rediseño del Reporte de
  // Problema a partir de la plantilla Excel que ya usaban en fábricas
  // ("Reporte No Conformidades de fabricas") -- revisado con varios mockups
  // antes de tocar nada (Julio: "podriamos revisar varios mockups antes de
  // modificarlo?"). 3 campos nuevos, los 3 opcionales y editables en
  // cualquier momento (mismo criterio que la evidencia gráfica de la
  // MIGRACIÓN #42: "en cualquier momento", no solo al crear):
  //   - Lista de verificación: Julio confirmó "el checklist es para todo" --
  //     aplica a los 3 orígenes (produccion/reporte/general), a diferencia de
  //     cantidades/tratamiento (MIGRACIÓN #42) que solo aplican a
  //     reporte/general. Son 4 preguntas FIJAS (no un catálogo editable, ver
  //     CHECKLIST_PREGUNTAS en data/problemas.js) -- por eso son columnas
  //     propias en vez de una tabla hija: no hace falta relacionar filas de
  //     "pregunta" con filas de "respuesta" cuando la lista de preguntas
  //     nunca cambia. Sin CHECK (mismo criterio que tratamiento en la
  //     MIGRACIÓN #42): 'Si'/'No'/NULL (todavía sin responder), validado en
  //     la app.
  //   - Acciones propuestas: Julio confirmó que ES el campo `medidas` que ya
  //     existe (por causa raíz) -- no se agrega nada nuevo, el reporte solo
  //     lo muestra bajo ese título.
  //   - "¿Qué se hizo para evitar que vuelva a pasar?": distinto de
  //     `medidas` (que son las acciones concretas, cada una con su propio
  //     seguimiento En_Proceso/Funcionó/No_Funcionó) -- este es un resumen
  //     libre de cierre/lección aprendida, sin seguimiento propio. Columna
  //     `prevencion`.
  //   - Firma: Julio confirmó "la firma que sea digital" -- Firma Calidad no
  //     necesita columna nueva (siempre es quien registró el problema,
  //     `autor_nombre`, ya existente). Firma Implicados sí es nueva
  //     (`firma_implicados_nombre` + su fecha) porque puede ser una persona
  //     distinta de quien registra, y no siempre está disponible de una vez.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsProblemasV43 = await db.all('PRAGMA table_info(problemas)');
    const nombresColsProblemasV43 = colsProblemasV43.map((c) => c.name);
    const columnasNuevasV43 = [
      ['chk_falla_funcional', 'TEXT'],
      ['chk_problema_visual', 'TEXT'],
      ['chk_retraso_tiempo', 'TEXT'],
      ['chk_fuera_tolerancias', 'TEXT'],
      ['prevencion', 'TEXT'],
      ['firma_implicados_nombre', 'TEXT'],
      ['firma_implicados_fecha', 'DATETIME'],
    ];
    for (const [columna, tipo] of columnasNuevasV43) {
      if (!nombresColsProblemasV43.includes(columna)) {
        await db.run(`ALTER TABLE problemas ADD COLUMN ${columna} ${tipo}`);
        console.log(`➕ Columna ${columna} agregada a problemas`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error agregando columnas del rediseño del Reporte de Problema (MIGRACIÓN #43):', e.message);
  }

  // MIGRACIÓN #44 (11/09): tabla singleton para estado de sincronización de
  // producción (alerta por fallos consecutivos). Guarda:
  // - fallos_consecutivos: contador de ciclos fallidos seguidos
  // - alerta_enviada: si ya se envió la alerta de "3 fallos consecutivos"
  // - ultimo_ciclo_exitoso: timestamp del último ciclo que completó OK
  // - ultima_actualizacion: timestamp de la última actualización del registro
  // La fila singleton usa id=1.
  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    const tablaEstado = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='sincronizacion_estado'");
    if (!tablaEstado) {
      console.log('🔄 Creando tabla sincronizacion_estado...');
      await db.exec(`
        CREATE TABLE sincronizacion_estado (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          fallos_consecutivos INTEGER NOT NULL DEFAULT 0,
          alerta_enviada INTEGER NOT NULL DEFAULT 0,
          ultimo_ciclo_exitoso DATETIME,
          ultima_actualizacion DATETIME DEFAULT (datetime('now','localtime'))
        );
      `);
      // Insertar fila singleton inicial
      await db.run('INSERT INTO sincronizacion_estado (id, fallos_consecutivos, alerta_enviada) VALUES (1, 0, 0)');
      console.log('✅ Tabla sincronizacion_estado creada con fila singleton inicial.');
    }
  } catch (e) {
    console.error('⚠️ Error creando tabla sincronizacion_estado:', e.message);
  }

  // MIGRACIÓN #44b: agregar tipos de alerta para sincronización de producción
  // (fallos consecutivos y recuperación) a whatsapp_alertas_config.
  if (!produccionEliminado) try { // MIGRACIÓN #79: Producción por Fábrica ya no existe
    await db.run(
      "INSERT OR IGNORE INTO whatsapp_alertas_config (tipo, activo, umbral, ventana_dias) VALUES ('sync_falla_consecutiva', 1, NULL, NULL)"
    );
    await db.run(
      "INSERT OR IGNORE INTO whatsapp_alertas_config (tipo, activo, umbral, ventana_dias) VALUES ('sync_recuperacion', 1, NULL, NULL)"
    );
    console.log('✅ Tipos de alerta sync_falla_consecutiva y sync_recuperacion agregados a whatsapp_alertas_config.');
  } catch (e) {
    console.error('⚠️ Error agregando tipos de alerta de sincronización:', e.message);
  }

  // MIGRACIÓN #45 (09/09, pedido por Julio): "Aviso rápido" -- un segundo
  // formulario, más corto, para avisar de inmediato que algo anda mal en
  // fábrica aunque todavía no se sepa la causa (a diferencia del formulario
  // completo de "Nuevo Problema", que Julio consideró "muy grande... la
  // gente no lo va a leer"). Crea un Problema real (mismo listado, mismo
  // banner de alertas críticas, causa raíz fija "Por determinar"), pero
  // marcado con esta columna para que el botón "Generar reporte" de su
  // detalle sepa mostrar una tarjeta simple (imagen, pensada para compartir
  // por chat) en vez del PDF formal completo -- ver generarTarjetaAviso en
  // Public/reportes.html (antes Public/problemas.html, MIGRACIÓN #50).
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsProblemasV45 = await db.all('PRAGMA table_info(problemas)');
    if (!colsProblemasV45.some((c) => c.name === 'es_aviso_rapido')) {
      await db.run('ALTER TABLE problemas ADD COLUMN es_aviso_rapido INTEGER DEFAULT 0');
      console.log('➕ Columna es_aviso_rapido agregada a problemas');
    }
  } catch (e) {
    console.error('⚠️ Error agregando columna es_aviso_rapido a problemas (MIGRACIÓN #45):', e.message);
  }

  // MIGRACIÓN #48 (09/09, pedido por Julio): la MIGRACIÓN #46 hizo que
  // es_aviso_rapido pasara de 1 a 0 cuando el problema ya tenía Defecto +
  // causa raíz real, pero era de un solo sentido -- si después borraban esa
  // causa real, se quedaba como "Reporte de área" para siempre. Julio pidió
  // que sí se revierta ("si se revierte quede como reporte rapido"). Para
  // poder revertir hace falta saber si el problema NACIÓ como Aviso rápido
  // (eso no cambia nunca), separado de si ESTÁ clasificado como uno en este
  // momento (eso sí puede subir y bajar) -- es_aviso_rapido pasa a ser el
  // segundo, y esta columna nueva guarda el primero. Ver reevaluarAvisoRapido
  // en data/problemas.js.
  if (!reportesEliminado) try { // MIGRACIÓN #63: el módulo Reportes ya no existe
    const colsProblemasV48 = await db.all('PRAGMA table_info(problemas)');
    if (!colsProblemasV48.some((c) => c.name === 'aviso_rapido_origen')) {
      await db.run('ALTER TABLE problemas ADD COLUMN aviso_rapido_origen INTEGER DEFAULT 0');
      console.log('➕ Columna aviso_rapido_origen agregada a problemas');
      // Los que ya existan con es_aviso_rapido = 1 obviamente nacieron como
      // Aviso rápido; los que la MIGRACIÓN #46 ya haya bajado a 0 antes de
      // que existiera esta columna no se pueden distinguir de un reporte
      // normal, así que se quedan sin la marca (no hay forma de recuperar
      // ese dato retroactivamente, y es preferible a marcar de más).
      await db.run('UPDATE problemas SET aviso_rapido_origen = 1 WHERE es_aviso_rapido = 1');
    }
  } catch (e) {
    console.error('⚠️ Error agregando columna aviso_rapido_origen a problemas (MIGRACIÓN #48):', e.message);
  }

  // MIGRACIÓN #51 (27/10, pedido por Julio): Valores y Cableado por tipo de
  // circuito. Hay 3 tipos de circuito según los cables que trae la lámpara
  // (blanco = tierra, azul = bajas, rojo = altas, amarillo = cambio de color
  // o direccional, negro = stop):
  //   - normal  (3 cables): Bajas y Altas, como siempre.
  //   - bicolor (4 cables): Color 1 (como siempre) y Color 2 (+ amarillo).
  //   - stop    (5 cables): Principal (como siempre), Stop (+ negro) y
  //                         Direccional (+ negro + amarillo).
  // La variante principal / Color 1 sigue guardándose en elec_mediciones y
  // elec_rangos_revision (no se mueve nada de lo que ya existe). Las
  // variantes extra van en la tabla nueva elec_valores_variante: una fila
  // por versión + variante + prueba (revision/minimo/maximo) + función
  // (bajas/altas). El voltaje sigue siendo uno por prueba.
  try {
    const colsConfig = await db.all('PRAGMA table_info(elec_config_cableado)');
    if (!colsConfig.map(c => c.name).includes('tipo_circuito')) {
      await db.run("ALTER TABLE elec_config_cableado ADD COLUMN tipo_circuito TEXT DEFAULT 'normal'");
      console.log('➕ Columna tipo_circuito agregada a elec_config_cableado');
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS elec_valores_variante (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id INTEGER NOT NULL,
        variante TEXT NOT NULL CHECK (variante IN ('color2', 'stop', 'direccional')),
        prueba TEXT NOT NULL CHECK (prueba IN ('revision', 'minimo', 'maximo')),
        funcion TEXT NOT NULL CHECK (funcion IN ('bajas', 'altas')),
        amperaje TEXT,
        potencia TEXT,
        UNIQUE (version_id, variante, prueba, funcion),
        FOREIGN KEY (version_id) REFERENCES versiones(id) ON DELETE CASCADE
      );
    `);
  } catch (e) {
    console.error('⚠️ Error preparando tipo de circuito en Valores y Cableado (MIGRACIÓN #51):', e.message);
  }

  // MIGRACIÓN #52 (03/11/2026, pedido por Julio): elec_fotos_cableado.url_foto
  // era el link de Google Drive de la app anterior. Las fotos de forma de
  // cableado ahora son archivos en CARPETA_FOTOS_CABLEADO (se buscan por el
  // nombre de la forma) y los 93 links ya se vaciaron con
  // scripts/revisar_fotos_cableado.js --vaciar-links, así que la columna se
  // quita. La tabla se queda: es el catálogo de formas (elec_config_cableado
  // apunta a ella). Por seguridad solo se quita si ya no le queda ningún
  // link con datos; si queda alguno, se avisa y no se toca.
  try {
    const colsFotos = (await db.all('PRAGMA table_info(elec_fotos_cableado)')).map(c => c.name);
    if (colsFotos.includes('url_foto')) {
      const { n } = await db.get("SELECT COUNT(*) AS n FROM elec_fotos_cableado WHERE url_foto IS NOT NULL AND TRIM(url_foto) <> ''");
      if (n > 0) {
        console.warn(`⚠️ elec_fotos_cableado.url_foto todavía tiene ${n} link(s) de Drive: no se quita la columna (correr scripts/revisar_fotos_cableado.js --vaciar-links).`);
      } else {
        await db.run('ALTER TABLE elec_fotos_cableado DROP COLUMN url_foto');
        console.log('➖ Columna url_foto (links de Google Drive) quitada de elec_fotos_cableado.');
      }
    }
  } catch (e) {
    console.error('⚠️ Error quitando url_foto de elec_fotos_cableado (MIGRACIÓN #52):', e.message);
  }

  // MIGRACIÓN #53 (10/11, pedido por Julio): módulo "Caja roja" -- registro
  // de piezas que van a la caja roja (referencia del maestro del ERP + lote
  // + cantidad, por área y fecha). `uid` lo genera la tablet al registrar:
  // si la tablet pierde la conexión, el registro queda guardado en la
  // tablet y se envía después; si un envío se repite (por ejemplo, la red se
  // cayó justo después de guardar), el UNIQUE de `uid` evita duplicarlo.
  // Borrado suave (eliminado=1), igual que referencias de Circuitos SMD.
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS caja_roja_registros (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid TEXT NOT NULL UNIQUE,
        fecha TEXT NOT NULL,
        hora_registro TEXT,
        area TEXT NOT NULL,
        usuario_id INTEGER,
        usuario_nombre TEXT,
        f120_id TEXT,
        referencia TEXT NOT NULL,
        descripcion TEXT,
        lote TEXT NOT NULL,
        cantidad INTEGER NOT NULL,
        sin_conexion INTEGER DEFAULT 0,
        recibido_en TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por INTEGER,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_caja_roja_fecha ON caja_roja_registros(fecha);
      CREATE INDEX IF NOT EXISTS idx_caja_roja_referencia ON caja_roja_registros(referencia);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tabla de Caja roja (MIGRACIÓN #53):', e.message);
  }

  // MIGRACIÓN #54 (17/11/2026, pedido por Julio): garantias.origen_app_id --
  // de qué ítem de la app aparte de Garantías (Firebase) vino cada fila,
  // como "<id remisión>/<id ítem>". La llena scripts/importar_garantias_app.js
  // para poder correrlo con cada respaldo nuevo sin duplicar. Las garantías
  // creadas en esta app la dejan vacía (NULL). Índice único: un ítem de la
  // otra app solo puede quedar una vez (SQLite permite varios NULL).
  try {
    const colsGarantias = await db.all('PRAGMA table_info(garantias)');
    if (!colsGarantias.some(c => c.name === 'origen_app_id')) {
      await db.exec('ALTER TABLE garantias ADD COLUMN origen_app_id TEXT');
      console.log('➕ Columna origen_app_id agregada a garantias (MIGRACIÓN #54).');
    }
    await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_garantias_origen_app ON garantias(origen_app_id)');
  } catch (e) {
    console.error('⚠️ Error agregando origen_app_id a garantias (MIGRACIÓN #54):', e.message);
  }

  // MIGRACIÓN #55 (17/11/2026, pedido por Julio): tipo de circuito de las
  // garantías creadas en la app (desde el 11/08/2026 se guardaban vacías y el
  // Tablero de Garantías mostraba la referencia completa). En cada arranque se
  // recalcula para las garantías creadas después del Excel (y las que estén
  // vacías) con la misma regla que al crear una (resolverTipoCircuito en
  // data/garantias.js), y solo se escribe donde el valor cambia. Así también
  // se corrigen las que una primera versión de esta migración dejó con el
  // valor crudo de referencias_pt (1075C en vez de 1075, como en el Excel).
  // No toca las garantías del Excel que ya tienen tipo.
  try {
    const { resolverTipoCircuito, cargarDatosTipoCircuito, FIN_HISTORIAL_EXCEL } = require('../data/garantias');
    const revisar = await db.all(
      "SELECT id, referencia, tipo_circuito FROM garantias WHERE tipo_circuito IS NULL OR TRIM(tipo_circuito) = '' OR fecha_creacion > ?",
      [FIN_HISTORIAL_EXCEL]);
    if (revisar.length) {
      const datosTipo = await cargarDatosTipoCircuito(db);
      let cambiadas = 0;
      for (const g of revisar) {
        const tipo = resolverTipoCircuito(g.referencia, datosTipo);
        if (tipo && tipo !== String(g.tipo_circuito || '').trim()) {
          await db.run('UPDATE garantias SET tipo_circuito = ? WHERE id = ?', [tipo, g.id]);
          cambiadas++;
        }
      }
      if (cambiadas) console.log(`➕ Tipo de circuito completado o corregido en ${cambiadas} garantía(s) (MIGRACIÓN #55).`);
    }
  } catch (e) {
    console.error('⚠️ Error completando tipo de circuito en garantías (MIGRACIÓN #55):', e.message);
  }

  // MIGRACIÓN #56 (23/11/2026, pedido por Julio): módulo "Liberación de
  // producto" -- un formato con encabezado (responsable, turno, área, fecha
  // y consecutivo LIB-AAAA-NNNN por año) y varios productos con su foto
  // original, referencia, lote, cantidad, estado y descripción corta. Solo
  // crea tablas nuevas; no toca ninguna existente. Borrado suave
  // (eliminado=1) como Caja roja. `revision` sube cada vez que quien lo
  // creó lo edita (el PDF muestra "Rev. N").
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS liberaciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        consecutivo TEXT NOT NULL UNIQUE,
        anio INTEGER NOT NULL,
        numero INTEGER NOT NULL,
        fecha TEXT NOT NULL,
        turno TEXT NOT NULL,
        area_id INTEGER,
        area_nombre TEXT,
        responsable_id INTEGER,
        responsable_nombre TEXT,
        revision INTEGER DEFAULT 0,
        creado_en TEXT,
        actualizado_en TEXT,
        actualizado_por INTEGER,
        actualizado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por INTEGER,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      -- El índice único del consecutivo lo crea la MIGRACIÓN #57 (por tipo,
      -- año y número); antes se creaba aquí por (año, número) y chocaba en
      -- cada arranque con LIB-AAAA-0001 y REC-AAAA-0001 a la vez.
      CREATE INDEX IF NOT EXISTS idx_liberaciones_fecha ON liberaciones(fecha);
      CREATE TABLE IF NOT EXISTS liberaciones_productos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        liberacion_id INTEGER NOT NULL REFERENCES liberaciones(id),
        orden INTEGER DEFAULT 0,
        referencia TEXT NOT NULL,
        descripcion_referencia TEXT,
        lote TEXT NOT NULL,
        cantidad INTEGER NOT NULL,
        estado TEXT NOT NULL,
        descripcion TEXT,
        foto_archivo TEXT,
        foto_nombre_original TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_liberaciones_productos_lib ON liberaciones_productos(liberacion_id);
      CREATE INDEX IF NOT EXISTS idx_liberaciones_productos_ref ON liberaciones_productos(referencia);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Liberación de producto (MIGRACIÓN #56):', e.message);
  }

  // MIGRACIÓN #57 (23/11/2026, pedido por Julio): cada documento de
  // Liberación de producto es de un solo tipo, 'Liberación' o 'Rechazo', y
  // cada tipo lleva su propio consecutivo (LIB-AAAA-NNNN y REC-AAAA-NNNN).
  // Agrega liberaciones.tipo, marca como 'Liberación' las que ya existían
  // (todas nacieron con consecutivo LIB-, así su número sigue contando en
  // la serie LIB y no choca con la nueva serie REC) y cambia el índice único
  // de (anio, numero) a (tipo, anio, numero).
  try {
    const colsLib = await db.all('PRAGMA table_info(liberaciones)');
    if (!colsLib.some(c => c.name === 'tipo')) {
      await db.exec('ALTER TABLE liberaciones ADD COLUMN tipo TEXT');
      console.log('➕ Columna tipo agregada a liberaciones (MIGRACIÓN #57).');
    }
    await db.run("UPDATE liberaciones SET tipo = 'Liberación' WHERE tipo IS NULL");
    await db.exec('DROP INDEX IF EXISTS idx_liberaciones_anio_numero');
    await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_liberaciones_tipo_anio_numero ON liberaciones(tipo, anio, numero)');
  } catch (e) {
    console.error('⚠️ Error agregando el tipo (liberación/rechazo) a liberaciones (MIGRACIÓN #57):', e.message);
  }

  // MIGRACIÓN #58 (23/11/2026, pedido por Julio): Muestreos ISO 2859 con la
  // norma ISO 2859-1 (utils/iso2859.js) y un solo módulo para proveedor y
  // producción.
  //   - iso_referencias: tipo de inspección por referencia (Normal /
  //     Reforzada / Reducida), si viene del maestro de Caja roja y su
  //     descripción. Las referencias del maestro se agregan solas
  //     (data/iso2859.js, sincronizarMaestro).
  //   - Plan 'General' (nivel II, NCA mayores 1,0, menores 2,5; críticos
  //     tolerancia cero) para las referencias del maestro.
  //   - Los planes que tenían los valores viejos (II; 0,5 / 2 / 5, que no son
  //     columnas de la norma) pasan a II; 0 / 1,0 / 2,5. Solo se cambian los
  //     que siguen exactamente con esos valores viejos.
  //   - iso_muestreos: cada muestreo guarda con qué plan se calculó (las
  //     columnas del formato de Julio), para que el historial no cambie si
  //     después se cambia el plan.
  try {
    // MIGRACIÓN #92: lo de iso_referencias se salta si ya se unió a la tabla única.
    if (!isoReferenciasUnidas) {
    const colsRef = (await db.all('PRAGMA table_info(iso_referencias)')).map(c => c.name);
    if (!colsRef.includes('tipo_inspeccion')) await db.exec("ALTER TABLE iso_referencias ADD COLUMN tipo_inspeccion TEXT DEFAULT 'Normal'");
    if (!colsRef.includes('en_maestro')) await db.exec('ALTER TABLE iso_referencias ADD COLUMN en_maestro INTEGER DEFAULT 0');
    if (!colsRef.includes('descripcion')) await db.exec('ALTER TABLE iso_referencias ADD COLUMN descripcion TEXT');
    }
    await db.run("INSERT OR IGNORE INTO iso_planes_muestreo (producto, nivel_inspeccion, nca_mayores, nca_menores, nca_criticos) VALUES ('General', 'II', 1.0, 2.5, 0)");
    await db.run(`UPDATE iso_planes_muestreo SET nivel_inspeccion = 'II', nca_criticos = 0, nca_mayores = 1.0, nca_menores = 2.5
                  WHERE nca_criticos = 0.5 AND nca_mayores = 2 AND nca_menores = 5`);
    // Tipo de inspección actual de cada referencia: el del lote más reciente
    // (antes vivía solo en los lotes).
    if (!isoReferenciasUnidas) {
    await db.run(`UPDATE iso_referencias SET tipo_inspeccion = (
        SELECT l.plan_actual FROM iso_lotes l WHERE l.referencia = iso_referencias.nombre ORDER BY l.fecha_creacion DESC LIMIT 1)
      WHERE (tipo_inspeccion IS NULL OR tipo_inspeccion = 'Normal')
        AND EXISTS (SELECT 1 FROM iso_lotes l WHERE l.referencia = iso_referencias.nombre AND l.plan_actual IN ('Reforzada', 'Reducida'))`);
    await db.run("UPDATE iso_referencias SET tipo_inspeccion = 'Normal' WHERE tipo_inspeccion IS NULL");
    await db.exec('CREATE INDEX IF NOT EXISTS idx_iso_referencias_maestro ON iso_referencias(en_maestro)');
    }

    const colsMue = (await db.all('PRAGMA table_info(iso_muestreos)')).map(c => c.name);
    const nuevas = [
      ['plan_muestreo', 'TEXT'], ['tipo_inspeccion', 'TEXT'], ['nivel_inspeccion', 'TEXT'], ['letra', 'TEXT'],
      ['muestra_tabla', 'INTEGER'], ['nca_criticos', 'REAL'], ['nca_mayores', 'REAL'], ['nca_menores', 'REAL'],
      ['ac_critico', 'INTEGER'], ['re_critico', 'INTEGER'], ['ac_mayor', 'INTEGER'], ['re_mayor', 'INTEGER'],
      ['ac_menor', 'INTEGER'], ['re_menor', 'INTEGER'], ['no_conformes', 'INTEGER'], ['criticidad', 'TEXT'],
    ];
    for (const [col, tipo] of nuevas) {
      if (!colsMue.includes(col)) await db.exec(`ALTER TABLE iso_muestreos ADD COLUMN ${col} ${tipo}`);
    }
  } catch (e) {
    console.error('⚠️ Error preparando Muestreos ISO 2859 con la norma (MIGRACIÓN #58):', e.message);
  }

  // MIGRACIÓN #59 (24/11/2026, pedido por Julio): Muestreos ISO 2859 con un
  // solo tipo, la Auditoría Final. Un lote en proceso se audita con la
  // cantidad que lleva hasta ese momento, así que cada muestreo guarda con
  // qué cantidad del lote se calculó (cantidad_lote).
  // MIGRACIÓN #60 (24/11/2026, autorizado por Julio): todo lo que había en
  // el módulo era de prueba. Se borran lotes, muestreos, defectos
  // encontrados y revisiones (NO los catálogos: referencias, planes,
  // defectos ni áreas). Corre una sola vez: va junto con la creación de la
  // columna cantidad_lote, que solo pasa la primera vez. Antes de borrar se
  // deja una copia completa de la base en db/respaldos.
  try {
    const colsMue59 = (await db.all('PRAGMA table_info(iso_muestreos)')).map(c => c.name);
    if (!colsMue59.includes('cantidad_lote')) {
      try {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos, { recursive: true });
        const destino = path.join(carpetaRespaldos, `antes_migracion60_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #60: ' + destino);
      } catch (e) {
        // Sin respaldo no se borra nada: se deja para el siguiente arranque.
        throw new Error('No se pudo hacer el respaldo antes de borrar los muestreos de prueba: ' + e.message);
      }
      await db.exec('BEGIN');
      try {
        await db.exec('ALTER TABLE iso_muestreos ADD COLUMN cantidad_lote INTEGER');
        const borrados = await db.get('SELECT (SELECT COUNT(*) FROM iso_lotes) AS lotes, (SELECT COUNT(*) FROM iso_muestreos) AS muestreos');
        await db.exec(`
          DELETE FROM iso_defectos_encontrados;
          DELETE FROM iso_muestreos;
          DELETE FROM iso_lotes;
          DELETE FROM iso_revisiones;
        `);
        await db.exec('COMMIT');
        console.log(`➕ Columna cantidad_lote en iso_muestreos (MIGRACIÓN #59). Datos de prueba borrados (MIGRACIÓN #60): ${borrados.lotes} lote(s) y ${borrados.muestreos} muestreo(s).`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    }
  } catch (e) {
    console.error('⚠️ Error en Muestreos ISO 2859 (MIGRACIONES #59 y #60):', e.message);
  }

  // MIGRACIÓN #61 (24/11/2026, pedido por Julio): módulo "Salidas No
  // Conformes" (SNC). Registro en planta, tratamientos, análisis de causa con
  // espina de pescado (6M) sin límite de ideas, posibles soluciones por cada
  // idea, plan de acción, verificación de eficacia y firmas. Solo crea
  // tablas nuevas; no toca ninguna existente. Borrado suave (eliminado=1).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS snc (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        consecutivo TEXT NOT NULL UNIQUE,
        anio INTEGER NOT NULL,
        numero INTEGER NOT NULL,
        fecha TEXT NOT NULL,
        hora TEXT NOT NULL,
        reporta_id INTEGER,
        reporta_nombre TEXT,
        area_id INTEGER,
        area_nombre TEXT,
        referencia TEXT NOT NULL,
        descripcion_referencia TEXT,
        lote TEXT,
        cantidad_producida INTEGER,
        cantidad_no_conforme INTEGER,
        defecto_codigo TEXT,
        defecto_descripcion TEXT,
        descripcion TEXT,
        chk_funcional TEXT,
        chk_visual TEXT,
        chk_retraso TEXT,
        chk_tolerancia TEXT,
        severidad TEXT,
        problema TEXT,
        porques TEXT,
        verificacion_fecha TEXT,
        verificacion_resultado TEXT,
        verificacion_eficaz TEXT,
        cerrado INTEGER DEFAULT 0,
        cerrado_en TEXT,
        cerrado_por_nombre TEXT,
        pdf_guardado_en TEXT,
        creado_en TEXT,
        actualizado_en TEXT,
        actualizado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_snc_anio_numero ON snc(anio, numero);
      CREATE INDEX IF NOT EXISTS idx_snc_fecha ON snc(fecha);
      CREATE TABLE IF NOT EXISTS snc_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        archivo TEXT NOT NULL,
        nombre_original TEXT,
        creado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_fotos_snc ON snc_fotos(snc_id);
      CREATE TABLE IF NOT EXISTS snc_tratamientos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        tratamiento TEXT NOT NULL,
        cantidad INTEGER,
        responsable TEXT,
        observacion TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_tratamientos_snc ON snc_tratamientos(snc_id);
      CREATE TABLE IF NOT EXISTS snc_ideas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        rama TEXT NOT NULL,
        texto TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'Idea',
        autor_nombre TEXT,
        creado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_ideas_snc ON snc_ideas(snc_id);
      CREATE TABLE IF NOT EXISTS snc_acciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        texto TEXT NOT NULL,
        tipo TEXT,
        responsable TEXT,
        area_nombre TEXT,
        fecha_compromiso TEXT,
        estado TEXT NOT NULL DEFAULT 'Pendiente',
        que_se_hizo TEXT,
        cerrada_en TEXT,
        creado_en TEXT,
        autor_nombre TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_acciones_snc ON snc_acciones(snc_id);
      CREATE TABLE IF NOT EXISTS snc_soluciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        idea_id INTEGER NOT NULL REFERENCES snc_ideas(id),
        texto TEXT NOT NULL,
        accion_id INTEGER REFERENCES snc_acciones(id),
        autor_nombre TEXT,
        creado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_soluciones_idea ON snc_soluciones(idea_id);
      CREATE TABLE IF NOT EXISTS snc_firmas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snc_id INTEGER NOT NULL REFERENCES snc(id),
        rol TEXT NOT NULL,
        nombre TEXT NOT NULL,
        cargo TEXT,
        archivo TEXT NOT NULL,
        firmado_en TEXT,
        registrado_por_id INTEGER,
        registrado_por_nombre TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_snc_firmas_snc ON snc_firmas(snc_id);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Salidas No Conformes (MIGRACIÓN #61):', e.message);
  }

  // MIGRACIÓN #62 (24/11/2026, pedido por Julio): un solo tratamiento para
  // toda la SNC (columna snc.tratamiento). Las que ya tenían tratamientos en
  // snc_tratamientos toman el primero. La tabla snc_tratamientos se conserva
  // (ya no se usa).
  try {
    const colsSnc = (await db.all('PRAGMA table_info(snc)')).map(c => c.name);
    if (colsSnc.length && !colsSnc.includes('tratamiento')) {
      await db.exec('ALTER TABLE snc ADD COLUMN tratamiento TEXT');
      await db.run(`UPDATE snc SET tratamiento = (SELECT t.tratamiento FROM snc_tratamientos t WHERE t.snc_id = snc.id ORDER BY t.id LIMIT 1)
                    WHERE tratamiento IS NULL`);
      console.log('➕ Columna tratamiento agregada a snc (MIGRACIÓN #62)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando el tratamiento único a snc (MIGRACIÓN #62):', e.message);
  }

  // MIGRACIÓN #63 (24/11/2026, pedido y autorizado por Julio): se elimina por
  // completo el módulo Reportes -- Comunicados, Problemas y la ventana de
  // Trazabilidad de soluciones de Producción por Fábrica. Corre una sola vez
  // (deja la marca 'reportes' en modulos_eliminados):
  //   1) copia completa de la base en db/respaldos (sin copia no se borra);
  //   2) las fotos/adjuntos (uploads/evidencias/problemas y /reportes) se
  //      MUEVEN a uploads/obsoletas, no se borran;
  //   3) se borran las tablas (hijas primero) y los permisos reportes.*,
  //      problemas.* y produccion.trazabilidad.* (de los roles y del
  //      catálogo de permisos).
  if (!reportesEliminado) {
    try {
      try {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
        const destino = path.join(carpetaRespaldos, `antes_migracion63_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #63: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo antes de borrar el módulo Reportes: ' + e.message);
      }

      // Adjuntos: se mueven (no se borran) a uploads/obsoletas. Se les pone
      // la fecha de hoy para que la limpieza automática de obsoletas (que
      // borra por fecha del archivo) los guarde los días completos.
      try {
        for (const sub of ['problemas', 'reportes']) {
          const origen = path.join(EVIDENCIAS_DIR, sub);
          if (!fs.existsSync(origen)) continue;
          if (!fs.existsSync(OBSOLETAS_DIR)) fs.mkdirSync(OBSOLETAS_DIR);
          let destino = path.join(OBSOLETAS_DIR, 'modulo_reportes_' + sub);
          if (fs.existsSync(destino)) destino += '_' + Date.now();
          fs.renameSync(origen, destino);
          const hoy = new Date();
          const tocar = (dir) => {
            for (const item of fs.readdirSync(dir)) {
              const ruta = path.join(dir, item);
              if (fs.statSync(ruta).isDirectory()) tocar(ruta);
              else fs.utimesSync(ruta, hoy, hoy);
            }
          };
          tocar(destino);
          console.log(`📁 Adjuntos de ${sub} movidos a ${destino}`);
        }
      } catch (e) {
        // Las fotos se pueden mover a mano; no detienen el borrado.
        console.error('⚠️ No se pudieron mover los adjuntos del módulo Reportes (MIGRACIÓN #63):', e.message);
      }

      const tablas = ['problemas_adjuntos', 'medidas', 'causas_raiz_casos', 'causas_raiz', 'problemas', 'reportes_adjuntos', 'reportes_destinos', 'reportes_medidas', 'reportes_causas', 'reportes', 'trazabilidad_anexos', 'trazabilidad_medidas', 'trazabilidad_causas', 'trazabilidad_problemas', 'trazabilidad_catalogo_medidas', 'trazabilidad_catalogo_causas'];
      await db.exec('PRAGMA foreign_keys = OFF');
      await db.exec('BEGIN');
      try {
        for (const t of tablas) await db.exec(`DROP TABLE IF EXISTS ${t}`);
        const codigos = "SELECT id FROM permisos WHERE codigo LIKE 'reportes.%' OR codigo LIKE 'problemas.%' OR codigo LIKE 'produccion.trazabilidad.%'";
        await db.run(`DELETE FROM rol_permisos WHERE permiso_id IN (${codigos})`);
        const borrados = await db.run(`DELETE FROM permisos WHERE id IN (${codigos})`);
        await db.run("INSERT OR IGNORE INTO modulos_eliminados (nombre) VALUES ('reportes')");
        await db.exec('COMMIT');
        console.log(`🗑️ Módulo Reportes eliminado (MIGRACIÓN #63): tablas borradas y ${borrados.changes || 0} permiso(s) quitados.`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        await db.exec('PRAGMA foreign_keys = ON');
      }
    } catch (e) {
      console.error('⚠️ Error eliminando el módulo Reportes (MIGRACIÓN #63):', e.message);
    }
  }

  // MIGRACIÓN #64 (26/11/2026, pedido por Julio): Caja roja permite editar
  // registros ya cargados. Se guarda quién y cuándo editó por última vez
  // (el detalle de cada cambio queda en registro_cambios).
  try {
    const colsCr = (await db.all('PRAGMA table_info(caja_roja_registros)')).map(c => c.name);
    if (colsCr.length && !colsCr.includes('editado_en')) {
      await db.exec(`
        ALTER TABLE caja_roja_registros ADD COLUMN editado_en TEXT;
        ALTER TABLE caja_roja_registros ADD COLUMN editado_por INTEGER;
        ALTER TABLE caja_roja_registros ADD COLUMN editado_por_nombre TEXT;
      `);
      console.log('➕ Columnas de edición agregadas a caja_roja_registros (MIGRACIÓN #64)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando columnas de edición a Caja roja (MIGRACIÓN #64):', e.message);
  }

  // MIGRACIÓN #65 (27/11/2026, pedido por Julio): tabla única de referencias
  // de la aplicación (maestro_items). Las referencias del ERP llegan con la
  // carga del CSV desde Gestión -> Referencias. Al crearla se siembran las
  // que la revisión con Julio dejó "pendientes de crear en el ERP" y las
  // bases (p. ej. moldes que sirven para todos los colores), desde
  // db/semilla_maestro_65.json. Los módulos todavía no se conectan aquí (paso 2).
  try {
    const existeMaestro = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='maestro_items'");
    if (!existeMaestro) {
      await db.exec(`
        CREATE TABLE maestro_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          referencia TEXT NOT NULL,
          clave TEXT NOT NULL UNIQUE,
          f120_id TEXT,
          descripcion TEXT,
          tipo TEXT,
          unidad TEXT,
          origen TEXT NOT NULL DEFAULT 'ERP' CHECK (origen IN ('ERP', 'PENDIENTE_ERP', 'BASE')),
          activa INTEGER NOT NULL DEFAULT 1,
          modulos TEXT,
          creado_en TEXT,
          actualizado_en TEXT
        );
        CREATE UNIQUE INDEX idx_maestro_f120 ON maestro_items(f120_id) WHERE f120_id IS NOT NULL;
        CREATE INDEX idx_maestro_origen ON maestro_items(origen, activa);
        CREATE TABLE maestro_cargas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          fecha TEXT NOT NULL,
          usuario_id INTEGER,
          usuario_nombre TEXT,
          archivo TEXT,
          total INTEGER, nuevas INTEGER, cambiadas INTEGER, renombradas INTEGER,
          reactivadas INTEGER, inactivadas INTEGER, pendientes_llegaron INTEGER
        );
      `);
      const sembradas = await sembrarMaestro(db);
      console.log(`🆕 Tabla única de referencias creada (MIGRACIÓN #65): ${sembradas.pendientes} pendientes de crear en el ERP y ${sembradas.bases} bases.`);
    }
  } catch (e) {
    console.error('⚠️ Error creando la tabla única de referencias (MIGRACIÓN #65):', e.message);
  }

  // MIGRACIÓN #66 (27/11/2026, decidido por Julio): aplica la revisión de
  // referencias y conecta Muestreo, Garantías, Circuitos SMD, Moldes, Caja
  // roja, SNC y Liberación con la tabla única (columna maestro_id). Corre una
  // sola vez y solo cuando ya se cargó el CSV del ERP. Antes deja una copia
  // completa de la base en db/respaldos; sin copia no se cambia nada.
  try {
    const colsIso66 = (await db.all('PRAGMA table_info(iso_referencias)')).map(c => c.name);
    if (colsIso66.length && !colsIso66.includes('maestro_id')) {
      const erp66 = await db.get("SELECT COUNT(*) AS n FROM maestro_items WHERE origen = 'ERP'");
      if (!erp66 || !erp66.n) {
        console.log('ℹ️ MIGRACIÓN #66 en espera: primero hay que cargar el CSV del ERP en Gestión -> Referencias.');
      } else {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
        const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const destino = path.join(carpetaRespaldos, `antes_migracion66_${sello}.db`);
        try {
          await db.run('VACUUM INTO ?', [destino]);
          console.log('💾 Respaldo antes de la MIGRACIÓN #66: ' + destino);
        } catch (e) {
          throw new Error('No se pudo hacer el respaldo antes de limpiar las referencias: ' + e.message);
        }
        const r = await limpiarReferencias66(db);
        fs.writeFileSync(path.join(carpetaRespaldos, `limpieza66_resultado_${sello}.json`), JSON.stringify(r, null, 1), 'utf-8');
        const sin = Object.entries(r.sinLigar).filter(([, v]) => v.registros).map(([k, v]) => `${k} ${v.registros}`).join(', ');
        console.log(`🔗 Referencias limpias y conectadas a la tabla única (MIGRACIÓN #66):
   Muestreo: ${r.muestreo.renombradas} renombradas, ${r.muestreo.unidas} unidas y borradas, ${r.muestreo.divididas} dividida(s)
   Garantías: referencia corregida en ${r.garantias.filas} garantías, ${r.garantias.borradas} borradas${r.garantias.noBorradas.length ? ' (NO se borraron: ' + r.garantias.noBorradas.join('; ') + ')' : ''}
   Circuitos SMD: ${r.smd.renombradas} renombradas${r.smd.choques.length ? ' (choques: ' + r.smd.choques.join('; ') + ')' : ''}
   Moldes: ${r.moldes.renombradas} renombradas, ${r.moldes.borradas} borrada(s)${r.moldes.choques.length ? ' (choques: ' + r.moldes.choques.join('; ') + ')' : ''}
   Sin ligar: ${sin || 'ninguno'}`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la limpieza de referencias (MIGRACIÓN #66). No se cambió nada:', e.message);
  }

  // MIGRACIÓN #67 (30/11/2026): ver agregarPendientes67.
  try {
    const agregadas = await agregarPendientes67(db);
    if (agregadas.length) console.log('➕ Referencias agregadas como pendientes del ERP (MIGRACIÓN #67): ' + agregadas.join(', '));
  } catch (e) {
    console.error('⚠️ Error agregando referencias pendientes (MIGRACIÓN #67):', e.message);
  }

  // MIGRACIÓN #68 (30/11/2026, pedido por Julio): módulo "Novedades de
  // planta" -- hallazgos de la ronda diaria de Calidad con foto, que se
  // comparten por WhatsApp desde el celular y se siguen en la app
  // (Abierta -> Corregida -> Verificada). Solo crea tablas nuevas.
  // novedades_fotos: 'antes' (al reportar) y 'despues' (evidencia de la
  // corrección). novedades_eventos: historial que se ve en el detalle.
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS novedades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL,
        hora TEXT,
        area_id INTEGER,
        area_nombre TEXT,
        lugar TEXT,
        tipo TEXT NOT NULL,
        descripcion TEXT NOT NULL,
        prioridad TEXT NOT NULL,
        responsable TEXT,
        estado TEXT NOT NULL DEFAULT 'Abierta',
        reportado_por INTEGER,
        reportado_por_nombre TEXT,
        creado_en TEXT,
        actualizado_en TEXT,
        corregido_en TEXT,
        corregido_por INTEGER,
        corregido_por_nombre TEXT,
        nota_correccion TEXT,
        verificado_en TEXT,
        verificado_por INTEGER,
        verificado_por_nombre TEXT,
        veces_reabierta INTEGER DEFAULT 0,
        eliminado INTEGER DEFAULT 0,
        eliminado_por INTEGER,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_novedades_estado ON novedades(estado);
      CREATE INDEX IF NOT EXISTS idx_novedades_fecha ON novedades(fecha);
      CREATE TABLE IF NOT EXISTS novedades_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novedad_id INTEGER NOT NULL REFERENCES novedades(id),
        momento TEXT NOT NULL,
        archivo TEXT NOT NULL,
        nombre_original TEXT,
        creado_en TEXT,
        creado_por INTEGER,
        creado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_novedades_fotos_nov ON novedades_fotos(novedad_id);
      CREATE TABLE IF NOT EXISTS novedades_eventos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novedad_id INTEGER NOT NULL REFERENCES novedades(id),
        accion TEXT NOT NULL,
        detalle TEXT,
        usuario_id INTEGER,
        usuario_nombre TEXT,
        fecha TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_novedades_eventos_nov ON novedades_eventos(novedad_id);
    `);
    // 30/11/2026 (pedido por Julio): tipos Máquina / Proceso y prioridad por
    // color. Pasa las que se hayan guardado con los nombres anteriores.
    await db.run("UPDATE novedades SET prioridad = 'Rojo' WHERE prioridad = 'Ya'");
    await db.run("UPDATE novedades SET prioridad = 'Amarillo' WHERE prioridad = 'Hoy'");
    await db.run("UPDATE novedades SET prioridad = 'Verde' WHERE prioridad = 'Semana'");
    await db.run("UPDATE novedades SET tipo = 'Máquina' WHERE tipo = 'Equipo / máquina'");
    await db.run("UPDATE novedades SET tipo = 'Proceso' WHERE tipo NOT IN ('Máquina', 'Proceso')");
  } catch (e) {
    console.error('⚠️ Error creando tablas de Novedades de planta (MIGRACIÓN #68):', e.message);
  }

  // MIGRACIÓN #69 (30/11/2026, pedido por Julio): ver completarSnc69.
  try {
    const cols69 = (await db.all('PRAGMA table_info(snc)')).map(c => c.name);
    if (cols69.length) {
      const nuevas = !cols69.includes('verificacion_programada');
      if (nuevas) await db.exec('ALTER TABLE snc ADD COLUMN verificacion_programada TEXT');
      if (!cols69.includes('contencion')) await db.exec('ALTER TABLE snc ADD COLUMN contencion TEXT');
      await db.exec(`
        CREATE TABLE IF NOT EXISTS snc_verificaciones (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snc_id INTEGER NOT NULL REFERENCES snc(id),
          fecha TEXT,
          resultado TEXT,
          eficaz TEXT,
          usuario_id INTEGER,
          usuario_nombre TEXT,
          creado_en TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_snc_verif_snc ON snc_verificaciones(snc_id);
      `);
      await completarSnc69(db, nuevas);
    }
  } catch (e) {
    console.error('⚠️ Error actualizando Salidas no conformes (MIGRACIÓN #69):', e.message);
  }

  // MIGRACIÓN #70 (01/12/2026, auditoría de seguridad H-01): marca de "debe
  // cambiar la contraseña". Solo agrega la columna (0 para todos los usuarios
  // que ya existen); no cambia ninguna contraseña. Los usuarios iniciales de
  // una base vacía (abajo) se crean con la marca en 1.
  try {
    const cols70 = (await db.all('PRAGMA table_info(usuarios)')).map(c => c.name);
    if (cols70.length && !cols70.includes('debe_cambiar_contrasena')) {
      await db.exec('ALTER TABLE usuarios ADD COLUMN debe_cambiar_contrasena INTEGER NOT NULL DEFAULT 0');
      console.log('➕ Columna debe_cambiar_contrasena agregada a usuarios (MIGRACIÓN #70)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando debe_cambiar_contrasena a usuarios (MIGRACIÓN #70):', e.message);
  }

  // MIGRACIÓN #71 (01/12/2026, pedido por Julio): Novedades de planta con
  // referencia, lote, cantidades, defecto, qué se hizo de inmediato y enlace
  // a la SNC creada desde la novedad. Solo agrega columnas (vacías).
  try {
    const cols71 = (await db.all('PRAGMA table_info(novedades)')).map(c => c.name);
    if (cols71.length) {
      const agregadas71 = [];
      for (const def of ['referencia TEXT', 'descripcion_referencia TEXT', 'maestro_id INTEGER', 'lote TEXT', 'cantidad_producida INTEGER', 'cantidad_no_conforme INTEGER', 'defecto_codigo TEXT', 'defecto_descripcion TEXT', 'accion_inmediata TEXT', 'snc_id INTEGER']) {
        const nombre = def.split(' ')[0];
        if (!cols71.includes(nombre)) { await db.exec(`ALTER TABLE novedades ADD COLUMN ${def}`); agregadas71.push(nombre); }
      }
      await db.exec('CREATE INDEX IF NOT EXISTS idx_novedades_referencia ON novedades(referencia)');
      if (agregadas71.length) console.log('➕ Novedades de planta: columnas nuevas (MIGRACIÓN #71): ' + agregadas71.join(', '));
    }
  } catch (e) {
    console.error('⚠️ Error agregando campos a Novedades de planta (MIGRACIÓN #71):', e.message);
  }

  // MIGRACIÓN #72 (01/12/2026, pedido por Julio): módulo "Inspección de
  // almacén". Solo hallazgos por slot (código escrito a mano), criticidad
  // por color, foto obligatoria, firma del responsable del almacén y PDF.
  // `uid` lo genera el celular (funciona sin señal; un reenvío no duplica).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS inspecciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid TEXT NOT NULL UNIQUE,
        consecutivo TEXT NOT NULL UNIQUE,
        anio INTEGER NOT NULL,
        numero INTEGER NOT NULL,
        almacen TEXT NOT NULL,
        tipo TEXT,
        acompanante TEXT,
        observacion TEXT,
        iniciada_en TEXT,
        terminada_en TEXT,
        auditor_id INTEGER,
        auditor_nombre TEXT,
        estado TEXT NOT NULL DEFAULT 'En curso',
        firma_nombre TEXT,
        firma_archivo TEXT,
        indice INTEGER,
        cerrada_por_nombre TEXT,
        pdf_guardado_en TEXT,
        creado_en TEXT,
        actualizado_en TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_inspecciones_almacen ON inspecciones(almacen);
      CREATE TABLE IF NOT EXISTS inspecciones_hallazgos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid TEXT NOT NULL UNIQUE,
        inspeccion_id INTEGER NOT NULL REFERENCES inspecciones(id),
        slot TEXT NOT NULL,
        categoria TEXT NOT NULL,
        criticidad TEXT NOT NULL,
        descripcion TEXT NOT NULL,
        referencia TEXT,
        lote TEXT,
        cantidad INTEGER,
        creado_en TEXT,
        creado_por INTEGER,
        creado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_insp_hallazgos_insp ON inspecciones_hallazgos(inspeccion_id);
      CREATE INDEX IF NOT EXISTS idx_insp_hallazgos_slot ON inspecciones_hallazgos(slot);
      CREATE TABLE IF NOT EXISTS inspecciones_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hallazgo_id INTEGER NOT NULL REFERENCES inspecciones_hallazgos(id),
        archivo TEXT NOT NULL,
        nombre_original TEXT,
        creado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_insp_fotos_hallazgo ON inspecciones_fotos(hallazgo_id);
    `);
  } catch (e) {
    console.error('⚠️ Error creando tablas de Inspección de almacén (MIGRACIÓN #72):', e.message);
  }

  // MIGRACIÓN #73 (01/12/2026, pedido por Julio): módulo "Formularios
  // digitales" (SG-F-011 Control y Entrega de Producto Nuevo / Modificado,
  // SG-F-006 Acta de Asistencia y Entrega por Explicación de Procesos),
  // traído de la app de formatos del puerto 3000. Cada formulario guardado
  // (borrador o con PDF) es una fila; el contenido completo del formulario
  // (campos, firmas e imágenes) va en data_json y el PDF queda en la
  // carpeta de formatos de Calidad (pdf_carpeta / pdf_nombre). El id lo
  // crea la tablet (UUID) para poder guardar sin conexión y subirlo
  // después. Solo crea una tabla nueva; no toca ninguna existente.
  // Borrado suave (eliminado=1).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS formatos_registros (
        id TEXT PRIMARY KEY,
        form_type TEXT NOT NULL,
        status TEXT NOT NULL,
        referencia TEXT,
        area TEXT,
        fecha TEXT,
        estado TEXT,
        tipo TEXT,
        data_json TEXT,
        pdf_nombre TEXT,
        pdf_carpeta TEXT,
        creado_por INTEGER,
        creado_por_nombre TEXT,
        creado_en TEXT,
        actualizado_en TEXT,
        actualizado_por INTEGER,
        actualizado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por INTEGER,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_formatos_registros_actualizado ON formatos_registros(actualizado_en);
      CREATE INDEX IF NOT EXISTS idx_formatos_registros_creador ON formatos_registros(creado_por);
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de Formularios digitales (MIGRACIÓN #73):', e.message);
  }

  // MIGRACIÓN #74 (02/12/2026, pedido por Julio): Formularios digitales
  // guarda también la imagen "Constancia de método" (PNG) de cada SG-F-011
  // en la carpeta Imagenes. img_nombre es el archivo de cada registro (único:
  // dos registros con la misma referencia no comparten imagen). Solo agrega
  // la columna (vacía).
  try {
    const cols74 = (await db.all('PRAGMA table_info(formatos_registros)')).map(c => c.name);
    if (cols74.length && !cols74.includes('img_nombre')) {
      await db.exec('ALTER TABLE formatos_registros ADD COLUMN img_nombre TEXT');
      console.log('➕ Columna img_nombre agregada a formatos_registros (MIGRACIÓN #74)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando img_nombre a formatos_registros (MIGRACIÓN #74):', e.message);
  }

  // MIGRACIÓN #75 (02/12/2026, pedido por Julio): cada novedad de planta
  // guarda una imagen "solo texto" (PNG) en la carpeta 8.No conformidades,
  // con el nombre de la referencia. img_nombre es el archivo de cada novedad
  // (único: dos novedades con la misma referencia no comparten imagen). Solo
  // agrega la columna (vacía).
  try {
    const cols75 = (await db.all('PRAGMA table_info(novedades)')).map(c => c.name);
    if (cols75.length && !cols75.includes('img_nombre')) {
      await db.exec('ALTER TABLE novedades ADD COLUMN img_nombre TEXT');
      console.log('➕ Columna img_nombre agregada a novedades (MIGRACIÓN #75)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando img_nombre a novedades (MIGRACIÓN #75):', e.message);
  }

  // MIGRACIÓN #76 (03/12/2026, pedido por Julio): módulo "Reporte
  // informativo" (comunicados de Calidad). Cada reporte tiene título, texto
  // y una foto opcional; al guardarlo la tablet arma una imagen (título,
  // foto y texto) que se guarda en la carpeta 20.Reporte Informativo y se
  // envía al WhatsApp de quien guardó. Consecutivo RI-AAAA-NNNN. Solo crea
  // una tabla nueva; no toca ninguna existente. Borrado suave (eliminado=1).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS informativos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        consecutivo TEXT NOT NULL UNIQUE,
        anio INTEGER NOT NULL,
        numero INTEGER NOT NULL,
        fecha TEXT NOT NULL,
        hora TEXT NOT NULL,
        titulo TEXT NOT NULL,
        texto TEXT NOT NULL,
        foto_archivo TEXT,
        img_nombre TEXT,
        img_generada_en TEXT,
        creado_por INTEGER,
        creado_por_nombre TEXT,
        creado_en TEXT,
        actualizado_en TEXT,
        actualizado_por_nombre TEXT,
        eliminado INTEGER DEFAULT 0,
        eliminado_por INTEGER,
        eliminado_por_nombre TEXT,
        eliminado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_informativos_fecha ON informativos(fecha);
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de Reporte informativo (MIGRACIÓN #76):', e.message);
  }

  // MIGRACIÓN #77 (03/12/2026, pedido por Julio): Reporte informativo con
  // varias fotos (hasta 4) por reporte. Tabla nueva; informativos.foto_archivo
  // se conserva y, si un reporte no tiene filas aquí, esa foto cuenta como la
  // primera (no se mueven datos existentes).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS informativos_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        informativo_id INTEGER NOT NULL REFERENCES informativos(id),
        archivo TEXT NOT NULL,
        orden INTEGER NOT NULL DEFAULT 0,
        creado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_informativos_fotos_inf ON informativos_fotos(informativo_id);
    `);
  } catch (e) {
    console.error('⚠️ Error creando la tabla de fotos del Reporte informativo (MIGRACIÓN #77):', e.message);
  }

  // MIGRACIÓN #79 (04/12/2026, pedido y autorizado por Julio): se elimina el
  // módulo "Producción por Fábrica" (rechazos y lotes sincronizados desde
  // Excel). Lo reemplaza el módulo de Productos no conformes (PNC), que lee
  // los archivos directamente y no guarda nada en la base. Corre una sola vez
  // (deja la marca 'produccion' en modulos_eliminados):
  //   1) copia completa de la base en db/respaldos (sin copia no se borra);
  //   2) se borran las tablas rechazos_produccion, entregas_produccion,
  //      lotes (la de Producción, no tiene relación con Consulta de lotes),
  //      lotes_produccion (vieja) y sincronizacion_estado;
  //   3) se quita el permiso calidad.ver (de los roles y del catálogo) y las
  //      alertas de WhatsApp de falla de sincronización.
  if (!produccionEliminado) {
    try {
      try {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
        const destino = path.join(carpetaRespaldos, `antes_migracion79_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #79: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo antes de borrar Producción por Fábrica: ' + e.message);
      }
      await db.exec('PRAGMA foreign_keys = OFF');
      await db.exec('BEGIN');
      try {
        for (const t of ['rechazos_produccion', 'entregas_produccion', 'lotes', 'lotes_produccion', 'sincronizacion_estado']) {
          await db.exec(`DROP TABLE IF EXISTS ${t}`);
        }
        const codigo = "SELECT id FROM permisos WHERE codigo = 'calidad.ver'";
        await db.run(`DELETE FROM rol_permisos WHERE permiso_id IN (${codigo})`);
        const borrados = await db.run(`DELETE FROM permisos WHERE id IN (${codigo})`);
        const tablaAlertas = await db.get("SELECT 1 AS si FROM sqlite_master WHERE type = 'table' AND name = 'whatsapp_alertas_config'");
        if (tablaAlertas) await db.run("DELETE FROM whatsapp_alertas_config WHERE tipo IN ('sync_falla_consecutiva', 'sync_recuperacion')");
        await db.run("INSERT OR IGNORE INTO modulos_eliminados (nombre) VALUES ('produccion')");
        await db.exec('COMMIT');
        console.log(`🗑️ Producción por Fábrica eliminado (MIGRACIÓN #79): tablas borradas y ${borrados.changes || 0} permiso(s) quitados.`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        await db.exec('PRAGMA foreign_keys = ON');
      }
    } catch (e) {
      console.error('⚠️ Error eliminando Producción por Fábrica (MIGRACIÓN #79):', e.message);
    }
  }

  // MIGRACIÓN #80 (04/12/2026, pedido y autorizado por Julio): se retiran
  // los permisos 'gestion.ver' (solo mostraba la tarjeta de WhatsApp en el
  // inicio; no abría Gestión) y 'configuracion.logo' (ninguna pantalla lo
  // usaba). Solo hace algo mientras alguno de los dos siga en la base:
  //   1) copia completa de la base en db/respaldos (sin copia no se borra);
  //   2) se quitan de los roles (rol_permisos) y del catálogo (permisos).
  // Ya no están en settings/permisos.js, así que no se vuelven a crear.
  try {
    const PERMISOS_RETIRADOS_80 = ['gestion.ver', 'configuracion.logo'];
    const marcas = PERMISOS_RETIRADOS_80.map(() => '?').join(', ');
    const quedan = await db.get(`SELECT COUNT(*) AS n FROM permisos WHERE codigo IN (${marcas})`, PERMISOS_RETIRADOS_80);
    if (quedan && quedan.n > 0) {
      try {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
        const destino = path.join(carpetaRespaldos, `antes_migracion80_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #80: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo antes de quitar los permisos: ' + e.message);
      }
      await db.exec('BEGIN');
      try {
        const deRoles = await db.run(`DELETE FROM rol_permisos WHERE permiso_id IN (SELECT id FROM permisos WHERE codigo IN (${marcas}))`, PERMISOS_RETIRADOS_80);
        const delCatalogo = await db.run(`DELETE FROM permisos WHERE codigo IN (${marcas})`, PERMISOS_RETIRADOS_80);
        await db.exec('COMMIT');
        console.log(`🗑️ Permisos retirados (MIGRACIÓN #80): ${delCatalogo.changes || 0} del catálogo y ${deRoles.changes || 0} asignación(es) a roles.`);
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    }
  } catch (e) {
    console.error('⚠️ Error retirando permisos sin uso (MIGRACIÓN #80):', e.message);
  }

  // MIGRACIÓN #81 (05/12/2026, pedido por Julio): Salidas no conformes.
  //   - verificacion_programada_manual: 1 si la fecha de verificación la
  //     puso una persona (ya no se recalcula sola al cambiar las acciones).
  //   - snc_compartidas: personas con acceso a una SNC que no registraron
  //     (al registrar una posible repetida eligieron "Es la misma").
  //   - una sola vez: programa la verificación de las SNC abiertas que ya
  //     tienen acciones y no tienen fecha.
  try {
    const colsSnc = (await db.all('PRAGMA table_info(snc)')).map(c => c.name);
    if (colsSnc.length) {
      const nueva = !colsSnc.includes('verificacion_programada_manual');
      if (nueva) {
        await db.exec('ALTER TABLE snc ADD COLUMN verificacion_programada_manual INTEGER DEFAULT 0;');
        console.log('➕ Columna verificacion_programada_manual agregada a snc (MIGRACIÓN #81)');
      }
      await db.exec(`
        CREATE TABLE IF NOT EXISTS snc_compartidas (
          snc_id INTEGER NOT NULL REFERENCES snc(id),
          usuario_id INTEGER NOT NULL,
          usuario_nombre TEXT,
          creado_en TEXT,
          PRIMARY KEY (snc_id, usuario_id)
        );
      `);
      if (nueva) await programarVerificaciones81(db);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #81 de Salidas no conformes:', e.message);
  }

  // MIGRACIÓN #82 (04/12/2026, pedido por Julio): Metrología.
  //   - moldes_medidas_detalle guarda la cota con la que se inspeccionó
  //     (insp_cota, insp_medida_estandar, insp_tolerancia, insp_tolerancia_
  //     maxima/minima). Una sola vez se llenan las medidas que ya existen con
  //     los valores actuales de su cota: así el historial no cambia cuando se
  //     actualicen las cotas desde el Excel nuevo.
  //   - metrologia_cargas: registro de la carga de cotas desde Excel. Si ya
  //     hay una, al arrancar ya no se importan los CSV viejos del escritorio.
  // Solo agrega columnas y una tabla: no borra nada.
  try {
    const colsMed = (await db.all('PRAGMA table_info(moldes_medidas_detalle)')).map(c => c.name);
    if (colsMed.length) {
      for (const [col, tipo] of COLUMNAS_INSP_82) {
        if (!colsMed.includes(col)) await db.exec(`ALTER TABLE moldes_medidas_detalle ADD COLUMN ${col} ${tipo};`);
      }
      const congeladas = await db.run(SQL_CONGELAR_MEDIDAS_82);
      if (congeladas && congeladas.changes) console.log(`🧊 Metrología: ${congeladas.changes} medida(s) de inspección guardaron su cota (MIGRACIÓN #82).`);
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS metrologia_cargas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        archivo TEXT,
        usuario_id INTEGER,
        usuario_nombre TEXT,
        fecha TEXT,
        resumen TEXT
      );
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #82 de Metrología:', e.message);
  }

  // MIGRACIÓN #83 (07/12/2026, pedido por Julio): Salidas no conformes.
  //   - snc_ideas.descartada_verif_en: fecha de la verificación "No eficaz"
  //     que descartó esa causa raíz (ya no se puede volver a marcar raíz).
  //   - snc_verificaciones.causa_id / causa_texto: qué causa raíz se verificó.
  // Solo agrega columnas: no cambia ni borra datos.
  try {
    for (const [tabla, col] of [['snc_ideas', 'descartada_verif_en'], ['snc_verificaciones', 'causa_id'], ['snc_verificaciones', 'causa_texto']]) {
      const cols = (await db.all(`PRAGMA table_info(${tabla})`)).map(c => c.name);
      if (cols.length && !cols.includes(col)) {
        await db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${col === 'causa_id' ? 'INTEGER' : 'TEXT'};`);
        console.log(`➕ Columna ${col} agregada a ${tabla} (MIGRACIÓN #83)`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #83 de Salidas no conformes:', e.message);
  }

  // MIGRACIÓN #84 (07/12/2026, pedido por Julio): Salidas no conformes —
  // la eficacia se verifica por acción.
  //   - snc_verificaciones.accion_id: la acción verificada (las anteriores,
  //     sin acción, quedan como "verificación general").
  //   - snc_acciones.verif_programada_manual: fecha para verificar esa acción
  //     puesta a mano (vacía = compromiso + 30 días).
  // Solo agrega columnas: no cambia ni borra datos.
  try {
    for (const [tabla, col, tipo] of [['snc_verificaciones', 'accion_id', 'INTEGER'], ['snc_acciones', 'verif_programada_manual', 'TEXT']]) {
      const cols = (await db.all(`PRAGMA table_info(${tabla})`)).map(c => c.name);
      if (cols.length && !cols.includes(col)) {
        await db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${tipo};`);
        console.log(`➕ Columna ${col} agregada a ${tabla} (MIGRACIÓN #84)`);
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #84 de Salidas no conformes:', e.message);
  }

  // MIGRACIÓN #85 (07/12/2026, pedido por Julio): Metrología — eliminar una
  // referencia que tiene inspecciones. Las inspecciones pasan a otra
  // referencia y la eliminada se OCULTA (no se borra): sus cotas guardan el
  // detalle de esas medidas (si se borraran, la base borraría las medidas).
  //   - eliminada (1 = oculta en todas las listas), eliminada_en,
  //     eliminada_codigo (su código original; el código se libera),
  //     pasada_a_id (referencia que recibió sus inspecciones).
  // Solo agrega columnas: no cambia ni borra datos.
  try {
    const colsRef = (await db.all('PRAGMA table_info(moldes_referencias)')).map(c => c.name);
    if (colsRef.length) {
      for (const [col, tipo] of [['eliminada', 'INTEGER DEFAULT 0'], ['eliminada_en', 'TEXT'], ['eliminada_codigo', 'TEXT'], ['pasada_a_id', 'INTEGER']]) {
        if (!colsRef.includes(col)) {
          await db.exec(`ALTER TABLE moldes_referencias ADD COLUMN ${col} ${tipo};`);
          console.log(`➕ Columna ${col} agregada a moldes_referencias (MIGRACIÓN #85)`);
        }
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #85 de Metrología:', e.message);
  }

  // MIGRACIÓN #86 (07/12/2026, pedido por Julio): Metrología — observación
  // de la inspección.
  //   - moldes_inspecciones.observacion: la escribe quien inspecciona.
  //   - moldes_observaciones_historial: cada edición posterior (solo con
  //     'metrologia.editar_observacion'): texto anterior, nuevo, motivo,
  //     quién y cuándo.
  // Solo agrega una columna y una tabla: no cambia ni borra datos.
  try {
    const colsInsp = (await db.all('PRAGMA table_info(moldes_inspecciones)')).map(c => c.name);
    if (colsInsp.length && !colsInsp.includes('observacion')) {
      await db.exec('ALTER TABLE moldes_inspecciones ADD COLUMN observacion TEXT;');
      console.log('➕ Columna observacion agregada a moldes_inspecciones (MIGRACIÓN #86)');
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS moldes_observaciones_historial (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        inspeccion_id INTEGER NOT NULL,
        texto_anterior TEXT,
        texto_nuevo TEXT,
        motivo TEXT,
        usuario_id INTEGER,
        usuario_nombre TEXT,
        fecha TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_moldes_obs_hist_insp ON moldes_observaciones_historial(inspeccion_id);
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #86 de Metrología:', e.message);
  }

  // MIGRACIÓN #87 (07/12/2026, pedido por Julio): Metrología — máquina en la
  // que se revisó la pieza (Máquina 1 a Máquina 21; se guarda el número).
  // Obligatoria al registrar desde ahora; las inspecciones anteriores quedan
  // sin máquina. La usa el tablero "Máquinas – Metrología" para contar las
  // inspecciones del día por máquina. Solo agrega una columna y un índice.
  try {
    const colsInsp = (await db.all('PRAGMA table_info(moldes_inspecciones)')).map(c => c.name);
    if (colsInsp.length && !colsInsp.includes('maquina')) {
      await db.exec('ALTER TABLE moldes_inspecciones ADD COLUMN maquina INTEGER;');
      console.log('➕ Columna maquina agregada a moldes_inspecciones (MIGRACIÓN #87)');
    }
    await db.exec('CREATE INDEX IF NOT EXISTS idx_moldes_insp_fecha_maquina ON moldes_inspecciones(fecha, maquina);');
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #87 de Metrología:', e.message);
  }

  // MIGRACIÓN #88 (07/12/2026, pedido por Julio): Metrología — observación
  // fija de la referencia ("novedad" que debe ver todo el que la vuelva a
  // inspeccionar). Reemplaza la observación por inspección para registros
  // nuevos (las ya guardadas se conservan).
  //   - moldes_referencias.observacion_fija / _en / _por: texto vigente,
  //     cuándo y quién lo cambió por última vez.
  //   - moldes_observacion_fija_historial: cada cambio (solo con
  //     'metrologia.editar_observacion'): texto anterior, nuevo, motivo,
  //     quién y cuándo.
  // Solo agrega columnas y una tabla: no cambia ni borra datos.
  try {
    const colsRef = (await db.all('PRAGMA table_info(moldes_referencias)')).map(c => c.name);
    for (const col of ['observacion_fija', 'observacion_fija_en', 'observacion_fija_por']) {
      if (colsRef.length && !colsRef.includes(col)) {
        await db.exec(`ALTER TABLE moldes_referencias ADD COLUMN ${col} TEXT;`);
        console.log(`➕ Columna ${col} agregada a moldes_referencias (MIGRACIÓN #88)`);
      }
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS moldes_observacion_fija_historial (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        referencia_id INTEGER NOT NULL,
        texto_anterior TEXT,
        texto_nuevo TEXT,
        motivo TEXT,
        usuario_id INTEGER,
        usuario_nombre TEXT,
        fecha TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_moldes_obs_fija_hist_ref ON moldes_observacion_fija_historial(referencia_id);
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #88 de Metrología:', e.message);
  }

  // MIGRACIÓN #90 (09/12/2026, pedido por Julio): Tablero de calidad — metas
  // fijas de % no conforme (una general y una por área). Una fila por clave
  // ('general' o el id del área: f1, f2, f3, nac, int, sup, cab, iny); meta
  // vacía (NULL) = sin meta (el tablero usa el promedio de 12 meses). Solo
  // las cambia quien tenga 'tablero_calidad.metas'; cada cambio queda en la
  // auditoría general. Solo crea una tabla: no cambia ni borra datos.
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS tablero_calidad_metas (
        clave TEXT PRIMARY KEY,
        meta REAL,
        actualizado_en TEXT,
        actualizado_por TEXT
      );
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #90 del Tablero de calidad:', e.message);
  }

  // MIGRACIÓN #91 (09/12/2026, pedido por Julio): Salidas no conformes —
  // reclamo a proveedor. Una SNC puede ser de origen Interno (como siempre)
  // o Proveedor; para Proveedor el análisis y la acción los hace el
  // proveedor, y Calidad registra su respuesta y verifica si fue eficaz.
  //   - snc.origen ('Interno' / 'Proveedor'; vacío = Interno), proveedor,
  //     oc_factura, lote_proveedor, fecha_recibo, iso_lote_id (lote de
  //     Muestreos ISO 2859-1 desde el que se creó), reclamo_enviado (fecha
  //     en que se envió), reclamo_limite (fecha límite de respuesta; por
  //     defecto 15 días) y reclamo_enviado_por.
  //   - snc_reclamo_respuestas: cada respuesta del proveedor (causa, acción,
  //     fecha de la acción, documento adjunto) con su verificación de
  //     eficacia. Si una sale "No eficaz", el proveedor debe responder otra vez.
  // Solo agrega columnas y una tabla: no cambia ni borra datos (las SNC que
  // ya existen quedan como Interno).
  try {
    const colsSnc = (await db.all('PRAGMA table_info(snc)')).map(c => c.name);
    if (colsSnc.length) {
      for (const col of ['origen', 'proveedor', 'oc_factura', 'lote_proveedor', 'fecha_recibo', 'iso_lote_id', 'reclamo_enviado', 'reclamo_limite', 'reclamo_enviado_por']) {
        if (!colsSnc.includes(col)) {
          await db.exec(`ALTER TABLE snc ADD COLUMN ${col} TEXT;`);
          console.log(`➕ Columna ${col} agregada a snc (MIGRACIÓN #91)`);
        }
      }
      await db.exec(`
        CREATE TABLE IF NOT EXISTS snc_reclamo_respuestas (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snc_id INTEGER NOT NULL REFERENCES snc(id),
          fecha_respuesta TEXT,
          causa TEXT,
          accion TEXT,
          fecha_accion TEXT,
          archivo TEXT,
          nombre_original TEXT,
          registrado_por_id INTEGER,
          registrado_por_nombre TEXT,
          creado_en TEXT,
          verif_fecha TEXT,
          verif_resultado TEXT,
          verif_eficaz TEXT,
          verif_usuario_nombre TEXT,
          verif_en TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_snc_reclamo_resp_snc ON snc_reclamo_respuestas(snc_id);
        CREATE INDEX IF NOT EXISTS idx_snc_iso_lote ON snc(iso_lote_id);
      `);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #91 de Salidas no conformes:', e.message);
  }

  // MIGRACIÓN #92 (09/12/2026, pedido por Julio): una sola tabla de
  // referencias. Lo que solo vivía en iso_referencias (plan de muestreo =
  // tipo de producto, tipo de inspección Normal/Reforzada/Reducida y si la
  // referencia se ofrece en Muestreo) pasa a la tabla única (maestro_items):
  //   - maestro_items.plan_muestreo (plan de iso_planes_muestreo; 'General'
  //     por defecto), tipo_inspeccion ('Normal' por defecto) y
  //     muestreo_estado ('Activo' se ofrece en Muestreo, 'Inactivo' no,
  //     vacío = no participa: bases e inactivas que nunca estuvieron).
  //   - Cada referencia ISO se pasa a su fila de la tabla única (por
  //     maestro_id o, si no lo tiene, por la referencia). Si no existe en la
  //     tabla única se crea como pendiente inactiva, para no perder su plan.
  //   - iso_lotes se recrea sin la llave hacia iso_referencias (los lotes y
  //     su historial no cambian: la referencia sigue escrita en el lote).
  //   - iso_referencias se renombra a iso_referencias_antes_92 (ninguna
  //     pantalla la usa; se borra en un paso aparte cuando Julio confirme) y
  //     queda la marca 'iso_referencias' en modulos_eliminados para que las
  //     migraciones viejas no la vuelvan a crear.
  // Antes deja una copia completa de la base en db/respaldos; sin copia no
  // se cambia nada. Todo va en una transacción: o queda todo o nada.
  if (!isoReferenciasUnidas) {
    try {
      const existeIso92 = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='iso_referencias'");
      if (existeIso92) {
        const carpetaRespaldos = path.join(__dirname, 'respaldos');
        if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
        const destino = path.join(carpetaRespaldos, `antes_migracion92_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
        try {
          await db.run('VACUUM INTO ?', [destino]);
          console.log('💾 Respaldo antes de la MIGRACIÓN #92: ' + destino);
        } catch (e) {
          throw new Error('No se pudo hacer el respaldo antes de unir las referencias: ' + e.message);
        }
        const r = await unirReferenciasIso92(db);
        console.log(`🔗 Referencias de Muestreo unidas a la tabla única (MIGRACIÓN #92): ${r.pasadas} con su plan${r.creadas.length ? `, ${r.creadas.length} creada(s) como pendiente inactiva (${r.creadas.slice(0, 10).join(', ')}${r.creadas.length > 10 ? '...' : ''})` : ''}${r.repetidas ? `, ${r.repetidas} repetida(s) con la misma referencia (se dejó la de nombre igual)` : ''}${r.lotesSinReferencia ? `, ${r.lotesSinReferencia} lote(s) con una referencia que no está en la tabla única (se conservan)` : ''}. La tabla vieja quedó como iso_referencias_antes_92.`);
      } else {
        await db.run("INSERT OR IGNORE INTO modulos_eliminados (nombre) VALUES ('iso_referencias')");
      }
    } catch (e) {
      console.error('⚠️ Error uniendo las referencias de Muestreo a la tabla única (MIGRACIÓN #92). No se cambió nada:', e.message);
    }
  }

  // MIGRACIÓN #96 (14/12/2026, pedido por Julio): Tablero de calidad — mapa
  // de flujo de rechazos. Tabla editable de prefijos del motivo -> área
  // origen y color (tablero_calidad_prefijos) y ajustes del tablero
  // (tablero_calidad_ajustes: umbral de "Otros"). Solo crea tablas; la
  // primera vez se cargan los prefijos que dio Julio (utils/flujoRechazos.js).
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS tablero_calidad_prefijos (
        prefijo TEXT PRIMARY KEY,
        area TEXT NOT NULL,
        color TEXT NOT NULL,
        actualizado_en TEXT,
        actualizado_por TEXT
      );
      CREATE TABLE IF NOT EXISTS tablero_calidad_ajustes (
        clave TEXT PRIMARY KEY,
        valor TEXT,
        actualizado_en TEXT,
        actualizado_por TEXT
      );
    `);
    const n96 = await db.get('SELECT COUNT(*) AS n FROM tablero_calidad_prefijos');
    if (!n96 || !Number(n96.n)) {
      const { PREFIJOS_POR_DEFECTO } = require('../utils/flujoRechazos');
      for (const p of PREFIJOS_POR_DEFECTO) {
        await db.run('INSERT OR IGNORE INTO tablero_calidad_prefijos (prefijo, area, color, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?, ?)', [p.prefijo, p.area, p.color, ahoraISO(), 'Sistema (MIGRACIÓN #96)']);
      }
      console.log(`➕ Tablero de calidad: ${PREFIJOS_POR_DEFECTO.length} prefijos del flujo de rechazos cargados (MIGRACIÓN #96).`);
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #96 del Tablero de calidad:', e.message);
  }

  // MIGRACIÓN #97 (14/12/2026, pedido por Julio): muestreo ISO desde la
  // ficha de Valores y Cableado. Guarda los datos del lote que vienen del
  // archivo de Superficie (fecha, línea/máquina, OP, operario) o del
  // registro manual, porque iso_lotes solo tiene referencia, cantidad y
  // máquina. La fila del muestreo en sí vive en iso_muestreos (mismas tablas
  // del módulo ISO), así el registro se ve también desde Muestreos ISO.
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS valores_muestreo_lotes (
        id_lote TEXT PRIMARY KEY,
        referencia TEXT NOT NULL,
        referencia_superficie TEXT,
        cantidad_lote INTEGER,
        fecha_entrega TEXT,
        maquina TEXT,
        op TEXT,
        operario TEXT,
        origen TEXT NOT NULL DEFAULT 'Manual',
        creado_por TEXT,
        creado_en TEXT,
        actualizado_por TEXT,
        actualizado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_valores_muestreo_lotes_ref ON valores_muestreo_lotes(referencia);
    `);
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #97 de muestreo de Valores y Cableado:', e.message);
  }

  // MIGRACIÓN #98 (15/12/2026, pedido por Julio): duración real del muestreo
  // desde Valores y Cableado. Se guarda en iso_muestreos (columna nullable,
  // los muestreos viejos y los de otros módulos quedan en NULL).
  try {
    const colsM98 = await db.all('PRAGMA table_info(iso_muestreos)');
    if (!colsM98.map(c => c.name).includes('duracion_segundos')) {
      await db.run('ALTER TABLE iso_muestreos ADD COLUMN duracion_segundos INTEGER');
      console.log('➕ Columna duracion_segundos agregada a iso_muestreos (MIGRACIÓN #98)');
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #98 de duración de muestreos:', e.message);
  }

  // MIGRACIÓN #99 (15/12/2026, pedido por Julio): nombre del archivo de la
  // foto de "organización del circuito en la canasta" por versión. Nullable:
  // las versiones que no tengan foto quedan en NULL.
  try {
    const colsM99 = await db.all('PRAGMA table_info(elec_config_cableado)');
    if (!colsM99.map(c => c.name).includes('foto_organizacion')) {
      await db.run('ALTER TABLE elec_config_cableado ADD COLUMN foto_organizacion TEXT');
      console.log('Columna foto_organizacion agregada a elec_config_cableado (MIGRACION #99)');
    }
  } catch (e) {
    console.error('Error en la MIGRACION #99 de foto de organizacion en canasta:', e.message);
  }

  // Usuarios por defecto si está vacío
  const count = await db.get('SELECT COUNT(*) as total FROM usuarios');
  if (count.total === 0) {
    const adminRol = await db.get("SELECT id FROM roles WHERE nombre = 'admin'");

    await db.run('INSERT INTO usuarios (nombre, usuario, contrasena, rol_id, created_at, debe_cambiar_contrasena) VALUES (?, ?, ?, ?, ?, 1)',
      ['Administrador', 'admin', await bcrypt.hash('admin123', SALT_ROUNDS), adminRol.id, ahoraISO()]);
    // MIGRACIÓN #94: solo el administrador (ya no hay roles inspector/operario).
    console.log('👤 Usuario inicial admin creado (debe cambiar la contraseña al primer ingreso).');
  }

  await migrarContrasenasAntiguas();
  await importarCsvMetrologia();
  await recargarPermisos();
  console.log('✅ Base de datos lista.');

  return db;
}

module.exports = { inicializarBaseDatos, esHashBcrypt, migrarContrasenasAntiguas };
