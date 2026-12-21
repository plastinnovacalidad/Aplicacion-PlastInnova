// ======================== AYUDANTES DE db/init.js (DIVISIÓN PASO 2, 19/12/2026) ========================
//
// Extraído tal cual de db/init.js sin cambiar lógica (Fase 3 de la auditoría,
// división paso 2). Aquí viven los require, constantes y funciones auxiliares
// que usan las migraciones de SQLite y SQL Server. Las funciones grandes de
// inicialización quedaron en db/migraciones_sqlite.js y db/migraciones_sqlserver.js.
// Vive en db/ para que __dirname y los require relativos se resuelvan igual.

const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const { DB_PATH, SALT_ROUNDS } = require('../settings/paths');
const { PERMISOS_DISPONIBLES } = require('../settings/permisos');
const { ahoraISO, normalizarFechaReporte } = require('../utils/fechas');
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
//   #7 - garantias_tipificacion_problemas: catálogo de causales de garantía
//        (se borró en la MIGRACIÓN #110: las causales son defectos del área
//        GARANTIA en iso_tipificacion_defectos)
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
//   #100 - novedades: agrega reportado_por_rol (rol de quien reportó al
//        momento de crear la novedad, para que cada persona vea lo suyo y lo
//        de su mismo rol). Los reportes viejos se completan con el rol
//        actual de quien los reportó.
//   #101 - metrología: permiso nuevo 'metrologia.eliminar_inspecciones' para
//        borrar inspecciones guardadas del historial (con sus medidas y fotos
//        de evidencia). Se asigna una sola vez a los roles que ya tenían
//        'metrologia.gestion' (acceso completo al módulo).
//   #102 - referencias (Valores y Cableado): las 8 de 1063BI y las 6 de 111
//        pasan al nombre del ERP (SUP/1063IB/AMAH/MUL, SUP/0111/RO/MUL...),
//        quedan unidas a su ficha del ERP y se borran sus 14 fichas
//        provisionales de la tabla maestra. Ver renombrarReferenciasErp102().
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

// MIGRACIÓN #101 (16/12/2026, pedido por Julio): Metrología — permiso nuevo
// 'metrologia.eliminar_inspecciones' para borrar inspecciones guardadas del
// historial. Es una acción destructiva, así que la primera vez (cuando el
// permiso todavía no existe) se asigna solo a los roles que ya tienen
// 'metrologia.gestion' (acceso completo al módulo); después se reparte desde
// Gestión. En SQLite se hace antes una copia de la base.
async function permisoEliminarInspecciones101EsNuevo(db) {
  return !(await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.eliminar_inspecciones'"));
}
async function repartirPermisoEliminarInspecciones101(db, esSqlite) {
  try {
    const gestion = await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.gestion'");
    const nuevo = await db.get("SELECT id FROM permisos WHERE codigo = 'metrologia.eliminar_inspecciones'");
    if (!gestion || !nuevo) return;
    const roles = await db.all('SELECT DISTINCT rp.rol_id FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_id = ?', [gestion.id]);
    if (!roles.length) return;
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion101_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [destino]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #101: ' + destino);
    }
    for (const { rol_id: rolId } of roles) {
      await db.run('INSERT OR IGNORE INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, nuevo.id]);
    }
    console.log(`➕ Metrología: 'Eliminar inspecciones' asignado a ${roles.length} rol(es) con acceso completo al módulo (MIGRACIÓN #101).`);
  } catch (e) {
    console.error("⚠️ Error asignando 'metrologia.eliminar_inspecciones' (MIGRACIÓN #101):", e.message);
  }
}

// MIGRACIÓN #109 (18/12/2026, pedido por Julio): organización de la base de
// datos, Fase 1 (limpieza). Decidido en el tablero de organización:
//   - Se borran tablas que ya no se usan: iso_revisiones (las revisiones no
//     se programan; ninguna pantalla las usaba), snc_tratamientos (su dato
//     ya vive en snc.tratamiento desde la #62), maestro_cargas (historial de
//     la carga del CSV del ERP, que se quitó: las referencias se agregan a
//     mano en Gestión -> Referencias), metrologia_cargas (marca de la carga
//     de cotas desde Excel; ya no hace falta) y modulos_eliminados (marcas de
//     módulos retirados; se quitó el código viejo que las leía).
//   - iso_lotes se recrea sin la columna id_revision (estaba vacía en todos
//     los lotes); los lotes y su historial no cambian.
//   - El permiso 'maestro.cargar' pasa a 'maestro.editar' (agregar y editar
//     referencias a mano), con los mismos roles que lo tenían.
// En SQLite antes se hace una copia completa de la base y se guardan las
// filas de las tablas borradas en un JSON en db/respaldos. Todo va en una
// transacción: o queda todo o nada. Corre mientras quede algo por hacer.
const TABLAS_BORRAR_109 = ['iso_revisiones', 'snc_tratamientos', 'maestro_cargas', 'metrologia_cargas', 'modulos_eliminados'];
async function organizarBaseFase1_109(db, esSqlite) {
  try {
    const existentes = [];
    for (const t of TABLAS_BORRAR_109) {
      const fila = esSqlite
        ? await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [t])
        : await db.get(`SELECT OBJECT_ID('calidad.${t}', 'U') AS name`);
      if (fila && fila.name) existentes.push(t);
    }
    const conRevision = esSqlite
      ? (await db.all('PRAGMA table_info(iso_lotes)')).some(c => c.name === 'id_revision')
      : !!((await db.get("SELECT COL_LENGTH('calidad.iso_lotes', 'id_revision') AS largo")) || {}).largo;
    const cargar = await db.get("SELECT id FROM permisos WHERE codigo = 'maestro.cargar'");
    if (!existentes.length && !conRevision && !cargar) return;

    const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion109_${sello}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #109: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
      const archivo = {};
      for (const t of existentes) archivo[t] = await db.all(`SELECT * FROM ${t}`);
      fs.writeFileSync(path.join(carpetaRespaldos, `migracion109_tablas_borradas_${sello}.json`), JSON.stringify(archivo, null, 1), 'utf-8');
    }

    const filas = {};
    for (const t of existentes) filas[t] = Number(((await db.get(`SELECT COUNT(*) AS n FROM ${esSqlite ? '' : 'calidad.'}${t}`)) || {}).n) || 0;
    const ahora = new Date().toISOString();

    if (esSqlite) {
      const fkAntes = (await db.all('PRAGMA foreign_key_check')).length;
      await db.exec('PRAGMA foreign_keys = OFF');
      await db.exec('BEGIN');
      try {
        if (conRevision) {
          const tabla = await db.get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'iso_lotes'");
          const indices = await db.all("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'iso_lotes' AND sql IS NOT NULL");
          const sqlNuevo = tabla.sql
            .replace(/^CREATE TABLE\s+"?iso_lotes"?/i, 'CREATE TABLE iso_lotes_new')
            .replace(/\s*"?id_revision"?\s+INTEGER(\s+REFERENCES\s+"?iso_revisiones"?\s*\(\s*"?id_revision"?\s*\))?\s*,/i, '');
          if (/id_revision/i.test(sqlNuevo) || !/iso_lotes_new/.test(sqlNuevo)) throw new Error('no se pudo quitar id_revision de iso_lotes');
          const columnas = (await db.all('PRAGMA table_info(iso_lotes)')).map(c => c.name).filter(c => c !== 'id_revision');
          const lista = columnas.map(c => `"${c}"`).join(', ');
          await db.exec(sqlNuevo);
          await db.exec(`INSERT INTO iso_lotes_new (${lista}) SELECT ${lista} FROM iso_lotes`);
          const n1 = await db.get('SELECT COUNT(*) AS n FROM iso_lotes');
          const n2 = await db.get('SELECT COUNT(*) AS n FROM iso_lotes_new');
          if (Number(n1.n) !== Number(n2.n)) throw new Error('la copia de los lotes no quedó completa');
          await db.exec('DROP TABLE iso_lotes');
          await db.exec('ALTER TABLE iso_lotes_new RENAME TO iso_lotes');
          for (const ix of indices) await db.exec(ix.sql);
        }
        for (const t of existentes) await db.exec(`DROP TABLE IF EXISTS ${t}`);
        await pasarPermisoMaestro109(db, cargar);
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
           VALUES ('Sistema', 'base de datos', NULL, 'Eliminación', ?, NULL, ?, ?)`,
          [detalle109(existentes, filas, conRevision, cargar), 'Sistema (MIGRACIÓN #109)', ahora]);
        const fkDespues = (await db.all('PRAGMA foreign_key_check')).length;
        if (fkDespues > fkAntes) throw new Error(`quedarían ${fkDespues - fkAntes} registro(s) huérfano(s)`);
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        await db.exec('PRAGMA foreign_keys = ON');
      }
    } else {
      await db.exec('BEGIN TRANSACTION');
      try {
        if (conRevision) {
          const fks = await db.all(`SELECT fk.name AS nombre FROM sys.foreign_keys fk
            JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
            JOIN sys.columns c ON c.object_id = fc.parent_object_id AND c.column_id = fc.parent_column_id
            WHERE fk.parent_object_id = OBJECT_ID('calidad.iso_lotes') AND c.name = 'id_revision'`);
          for (const fk of fks) await db.exec(`ALTER TABLE calidad.iso_lotes DROP CONSTRAINT [${fk.nombre}]`);
          await db.exec('ALTER TABLE calidad.iso_lotes DROP COLUMN id_revision');
        }
        for (const t of existentes) await db.exec(`IF OBJECT_ID('calidad.${t}', 'U') IS NOT NULL DROP TABLE calidad.${t}`);
        await pasarPermisoMaestro109(db, cargar);
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
           VALUES ('Sistema', 'base de datos', NULL, 'Eliminación', ?, NULL, ?, ?)`,
          [detalle109(existentes, filas, conRevision, cargar), 'Sistema (MIGRACIÓN #109)', ahora]);
        await db.exec('COMMIT TRANSACTION');
      } catch (e) {
        await db.exec('ROLLBACK TRANSACTION').catch(() => {});
        throw e;
      }
    }
    console.log(`🧹 Organización de la base, Fase 1 (MIGRACIÓN #109)${esSqlite ? '' : ' en SQL Server'}: ${detalle109(existentes, filas, conRevision, cargar)}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #109 (organización de la base, Fase 1)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}
// Los roles que tenían 'maestro.cargar' reciben 'maestro.editar' (que ya
// sembró PERMISOS_DISPONIBLES) y 'maestro.cargar' se borra.
async function pasarPermisoMaestro109(db, cargar) {
  if (!cargar) return;
  const editar = await db.get("SELECT id FROM permisos WHERE codigo = 'maestro.editar'");
  if (editar) {
    const roles = await db.all('SELECT rol_id FROM rol_permisos WHERE permiso_id = ?', [cargar.id]);
    for (const { rol_id: rolId } of roles) {
      const ya = await db.get('SELECT 1 AS si FROM rol_permisos WHERE rol_id = ? AND permiso_id = ?', [rolId, editar.id]);
      if (!ya) await db.run('INSERT INTO rol_permisos (rol_id, permiso_id) VALUES (?, ?)', [rolId, editar.id]);
    }
  }
  await db.run('DELETE FROM rol_permisos WHERE permiso_id = ?', [cargar.id]);
  await db.run('DELETE FROM permisos WHERE id = ?', [cargar.id]);
}
function detalle109(existentes, filas, conRevision, cargar) {
  const partes = [];
  if (existentes.length) partes.push('tablas borradas: ' + existentes.map(t => `${t} (${filas[t]} fila(s))`).join(', '));
  if (conRevision) partes.push('iso_lotes sin la columna id_revision');
  if (cargar) partes.push("permiso 'maestro.cargar' cambiado por 'maestro.editar'");
  return partes.join('; ') + '.';
}

// MIGRACIÓN #110 (18/12/2026, pedido por Julio): organización de la base de
// datos, Fase 2 (catálogos únicos). Decidido en el tablero de organización:
//   - Un solo catálogo de defectos: garantias.problema_id pasa a apuntar a
//     iso_tipificacion_defectos (las causales G son defectos del área
//     GARANTIA) y se llena en todas las garantías con el código del texto de
//     la causal ("G12 - NO PRENDE" -> G12). El texto no cambia. Se borra
//     garantias_tipificacion_problemas.
//   - El umbral de "Otros" del flujo de rechazos pasa a una fila de
//     tablero_calidad_metas (clave 'flujo_umbral_otros') y se borra
//     tablero_calidad_ajustes.
//   - maestro_items recibe tipo_circuito y linea_base desde referencias_pt
//     (solo las referencias que existen en la tabla única). referencias_pt se
//     borra; sus filas (todas) quedan en un JSON en db/respaldos.
// En SQLite antes se hace una copia completa de la base. Todo va en una
// transacción: o queda todo o nada. Corre mientras quede algo por hacer.
const TABLAS_BORRAR_110 = ['garantias_tipificacion_problemas', 'tablero_calidad_ajustes', 'referencias_pt'];
const CLAVE_UMBRAL_110 = 'flujo_umbral_otros';
async function organizarBaseFase2_110(db, esSqlite) {
  try {
    const existe = async (t) => {
      const f = esSqlite
        ? await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [t])
        : await db.get(`SELECT OBJECT_ID('calidad.${t}', 'U') AS name`);
      return !!(f && f.name);
    };
    const cols = async (t) => esSqlite
      ? (await db.all(`PRAGMA table_info(${t})`)).map(c => c.name)
      : (await db.all(`SELECT c.name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.${t}')`)).map(c => c.name);
    const existentes = [];
    for (const t of TABLAS_BORRAR_110) if (await existe(t)) existentes.push(t);
    const colsGar = await cols('garantias');
    let fkVieja = false;
    if (esSqlite) {
      const sqlGar = await db.get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'garantias'");
      fkVieja = !!(sqlGar && /garantias_tipificacion_problemas/i.test(sqlGar.sql));
    } else {
      const fk = await db.get(`SELECT TOP 1 OBJECT_NAME(fk.referenced_object_id) AS tabla FROM sys.foreign_keys fk
        JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
        JOIN sys.columns c ON c.object_id = fc.parent_object_id AND c.column_id = fc.parent_column_id
        WHERE fk.parent_object_id = OBJECT_ID('calidad.garantias') AND c.name = 'problema_id'`);
      fkVieja = !!(fk && fk.tabla === 'garantias_tipificacion_problemas');
    }
    if (!existentes.length && !fkVieja) {
      // Ya hecho (o base nueva): solo se aseguran las columnas nuevas en SQL
      // Server (en SQLite lo hace el bloque de columnas de la tabla única).
      if (!esSqlite) {
        const colsMae = await cols('maestro_items');
        if (colsMae.length && !colsMae.includes('tipo_circuito')) await db.exec('ALTER TABLE calidad.maestro_items ADD tipo_circuito NVARCHAR(30) NULL');
        if (colsMae.length && !colsMae.includes('linea_base')) await db.exec('ALTER TABLE calidad.maestro_items ADD linea_base NVARCHAR(30) NULL');
        if (colsGar.length && !colsGar.includes('problema_id')) await db.exec('ALTER TABLE calidad.garantias ADD problema_id INT NULL');
      }
      return;
    }

    const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const p = esSqlite ? '' : 'calidad.';
    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion110_${sello}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #110: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }
    // Las filas de las tablas que se borran quedan en un JSON (también en SQL Server).
    const archivo = {};
    for (const t of existentes) archivo[t] = await db.all(`SELECT * FROM ${p}${t}`);
    const carpetaArchivo = path.join(__dirname, 'respaldos');
    if (!fs.existsSync(carpetaArchivo)) fs.mkdirSync(carpetaArchivo);
    fs.writeFileSync(path.join(carpetaArchivo, `migracion110_tablas_borradas${esSqlite ? '' : '_sqlserver'}_${sello}.json`), JSON.stringify(archivo, null, 1), 'utf-8');

    const res = { tipos: 0, sinTabla: 0, causales: 0, sinCausal: 0, umbral: null };
    const pasos = async () => {
      // 1. Tipo de circuito y línea base en la tabla única.
      const colsMae = await cols('maestro_items');
      if (colsMae.length) {
        if (!colsMae.includes('tipo_circuito')) await db.exec(`ALTER TABLE ${p}maestro_items ADD ${esSqlite ? 'COLUMN tipo_circuito TEXT' : 'tipo_circuito NVARCHAR(30) NULL'}`);
        if (!colsMae.includes('linea_base')) await db.exec(`ALTER TABLE ${p}maestro_items ADD ${esSqlite ? 'COLUMN linea_base TEXT' : 'linea_base NVARCHAR(30) NULL'}`);
        if (existentes.includes('referencias_pt')) {
          const valido = (v) => { const s = String(v == null ? '' : v).trim(); return s && !s.startsWith('#') ? s : null; };
          const pt = await db.all(`SELECT referencia, linea_base, tipo_circuito FROM ${p}referencias_pt ORDER BY id`);
          const porClave = new Map();
          for (const r of pt) {
            const k = String(r.referencia || '').trim().replace(/\s+/g, ' ').toUpperCase();
            if (k && !porClave.has(k)) porClave.set(k, r);
          }
          const maestro = await db.all(`SELECT id, clave, tipo_circuito, linea_base FROM ${p}maestro_items`);
          const enTabla = new Set();
          for (const m of maestro) {
            const r = porClave.get(m.clave);
            if (!r) continue;
            enTabla.add(m.clave);
            const tipo = m.tipo_circuito || valido(r.tipo_circuito);
            const linea = m.linea_base || valido(r.linea_base);
            if (tipo !== (m.tipo_circuito || null) || linea !== (m.linea_base || null)) {
              await db.run(`UPDATE ${p}maestro_items SET tipo_circuito = ?, linea_base = ? WHERE id = ?`, [tipo, linea, m.id]);
              res.tipos++;
            }
          }
          res.sinTabla = porClave.size - enTabla.size;
        }
      }
      // 2. Causal de cada garantía -> catálogo de defectos.
      if (esSqlite && fkVieja) {
        const tabla = await db.get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'garantias'");
        const indices = await db.all("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'garantias' AND sql IS NOT NULL");
        const seq = await db.get("SELECT seq FROM sqlite_sequence WHERE name = 'garantias'").catch(() => null);
        const sqlNuevo = tabla.sql
          .replace(/^CREATE TABLE\s+"?garantias"?/i, 'CREATE TABLE garantias_new')
          .replace(/REFERENCES\s+"?garantias_tipificacion_problemas"?\s*\(\s*"?id"?\s*\)/i, 'REFERENCES iso_tipificacion_defectos(id)');
        if (/garantias_tipificacion_problemas/i.test(sqlNuevo) || !/garantias_new/.test(sqlNuevo)) throw new Error('no se pudo cambiar la llave de garantias.problema_id');
        const lista = colsGar.map(c => `"${c}"`).join(', ');
        await db.exec(sqlNuevo);
        await db.exec(`INSERT INTO garantias_new (${lista}) SELECT ${lista} FROM garantias`);
        const n1 = await db.get('SELECT COUNT(*) AS n FROM garantias');
        const n2 = await db.get('SELECT COUNT(*) AS n FROM garantias_new');
        if (Number(n1.n) !== Number(n2.n)) throw new Error('la copia de las garantías no quedó completa');
        await db.exec('DROP TABLE garantias');
        await db.exec('ALTER TABLE garantias_new RENAME TO garantias');
        for (const ix of indices) await db.exec(ix.sql);
        if (seq && seq.seq != null) await db.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'garantias'", [seq.seq]);
      } else if (!esSqlite && fkVieja) {
        const fks = await db.all(`SELECT fk.name AS nombre FROM sys.foreign_keys fk
          JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
          JOIN sys.columns c ON c.object_id = fc.parent_object_id AND c.column_id = fc.parent_column_id
          WHERE fk.parent_object_id = OBJECT_ID('calidad.garantias') AND c.name = 'problema_id'`);
        for (const fk of fks) await db.exec(`ALTER TABLE calidad.garantias DROP CONSTRAINT [${fk.nombre}]`);
      }
      if (!colsGar.includes('problema_id')) {
        await db.exec(esSqlite ? 'ALTER TABLE garantias ADD COLUMN problema_id INTEGER REFERENCES iso_tipificacion_defectos(id)' : 'ALTER TABLE calidad.garantias ADD problema_id INT NULL');
      }
      const defectos = new Map((await db.all(`SELECT id, codigo FROM ${p}iso_tipificacion_defectos`)).map(d => [String(d.codigo).trim().toUpperCase(), d.id]));
      const textos = await db.all(`SELECT problema, COUNT(*) AS n FROM ${p}garantias GROUP BY problema`);
      for (const t of textos) {
        const m = String(t.problema || '').trim().match(/^([A-Za-z]+\d+)\b/);
        const id = m ? (defectos.get(m[1].toUpperCase()) || null) : null;
        if (t.problema == null) await db.run(`UPDATE ${p}garantias SET problema_id = NULL WHERE problema IS NULL`);
        else await db.run(`UPDATE ${p}garantias SET problema_id = ? WHERE problema = ?`, [id, t.problema]);
        if (id) res.causales += Number(t.n); else res.sinCausal += Number(t.n);
      }
      if (!esSqlite && fkVieja) {
        await db.exec('ALTER TABLE calidad.garantias WITH CHECK ADD CONSTRAINT FK_garantias_problema_id FOREIGN KEY (problema_id) REFERENCES calidad.iso_tipificacion_defectos (id)');
      }
      // 3. Umbral de "Otros" -> tablero_calidad_metas.
      if (existentes.includes('tablero_calidad_ajustes')) {
        const aj = await db.get(`SELECT valor, actualizado_en, actualizado_por FROM ${p}tablero_calidad_ajustes WHERE clave = ?`, [CLAVE_UMBRAL_110]);
        const v = aj && aj.valor != null && Number.isFinite(Number(aj.valor)) ? Number(aj.valor) : null;
        if (v != null) {
          const ya = await db.get(`SELECT clave FROM ${p}tablero_calidad_metas WHERE clave = ?`, [CLAVE_UMBRAL_110]);
          if (!ya) await db.run(`INSERT INTO ${p}tablero_calidad_metas (clave, meta, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?)`, [CLAVE_UMBRAL_110, v, aj.actualizado_en || null, aj.actualizado_por || null]);
          res.umbral = v;
        }
      }
      // 4. Borrar las tablas.
      for (const t of existentes) await db.exec(esSqlite ? `DROP TABLE IF EXISTS ${t}` : `IF OBJECT_ID('calidad.${t}', 'U') IS NOT NULL DROP TABLE calidad.${t}`);
      await db.run(
        `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Eliminación', ?, NULL, ?, ?)`,
        [detalle110(existentes, archivo, res), 'Sistema (MIGRACIÓN #110)', new Date().toISOString()]);
    };

    if (esSqlite) {
      const fkAntes = (await db.all('PRAGMA foreign_key_check')).length;
      await db.exec('PRAGMA foreign_keys = OFF');
      await db.exec('BEGIN');
      try {
        await pasos();
        const fkDespues = (await db.all('PRAGMA foreign_key_check')).length;
        if (fkDespues > fkAntes) throw new Error(`quedarían ${fkDespues - fkAntes} registro(s) huérfano(s)`);
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        await db.exec('PRAGMA foreign_keys = ON');
      }
    } else {
      await db.exec('BEGIN TRANSACTION');
      try {
        await pasos();
        await db.exec('COMMIT TRANSACTION');
      } catch (e) {
        await db.exec('ROLLBACK TRANSACTION').catch(() => {});
        throw e;
      }
    }
    console.log(`🧹 Organización de la base, Fase 2 (MIGRACIÓN #110)${esSqlite ? '' : ' en SQL Server'}: ${detalle110(existentes, archivo, res)}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #110 (organización de la base, Fase 2)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}
function detalle110(existentes, archivo, res) {
  const partes = [];
  partes.push(`causal enlazada al catálogo de defectos en ${res.causales} garantía(s)${res.sinCausal ? ` (${res.sinCausal} sin código de causal)` : ''}`);
  partes.push(`tipo de circuito / línea base llenados en ${res.tipos} referencia(s) de la tabla única${res.sinTabla ? ` (${res.sinTabla} de referencias_pt no están en la tabla única; quedan en el JSON)` : ''}`);
  if (res.umbral != null) partes.push(`umbral de "Otros" (${res.umbral}) pasado a tablero_calidad_metas`);
  if (existentes.length) partes.push('tablas borradas: ' + existentes.map(t => `${t} (${(archivo[t] || []).length} fila(s))`).join(', '));
  return partes.join('; ') + '.';
}

// MIGRACIÓN #111 (18/12/2026, pedido por Julio): organización de la base de
// datos, Fase 3 (enlaces por id). Las tablas que solo guardaban el nombre
// de un usuario, un área o una referencia reciben su columna de id
// (analista_id, area_id, autor_id, aprobado_por_id, responsable_id,
// creado_por_id, maestro_id). Qué se enlaza y cómo se busca cada id está en
// utils/enlaces.js (ENLACES y alias decididos por Julio). Los ids se llenan
// con los datos actuales la vez que se crea la columna; después los llena
// cada módulo al guardar. El texto NO se toca (se borrará más adelante).
// También se crean, INACTIVAS, las áreas del Tablero de calidad que no
// existían en el catálogo, para enlazar prefijos y metas sin que aparezcan
// en las listas de áreas de las demás pantallas ni del bot.
// Corre al final del arranque (todas las tablas ya existen). En SQLite antes
// se hace una copia completa de la base; todo va en una transacción.
const AREAS_NUEVAS_111 = ['Aros metálicos', 'Circuitos THT', 'Control y calidad', 'Ensamble', 'Garantías', 'Pre ensamble',
  'Problemas de cable', 'Proveedor led', 'Proveedor tarjetas', 'Proveedor tornillos', 'Resina', 'Nacional', 'Internacional'];
async function enlacesPorId_111(db, esSqlite) {
  const enl = require('../utils/enlaces');
  try {
    const p = esSqlite ? '' : 'calidad.';
    const cols = async (t) => esSqlite
      ? (await db.all(`PRAGMA table_info(${t})`)).map(c => c.name)
      : (await db.all(`SELECT c.name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.${t}')`)).map(c => c.name);
    const faltan = [];
    for (const [tabla, def] of Object.entries(enl.ENLACES)) {
      const c = await cols(tabla);
      if (!c.length) continue;
      for (const [colId, tipo] of def.campos) if (!c.includes(colId)) faltan.push([tabla, colId, tipo]);
    }
    const nombres = new Set((await db.all(`SELECT nombre FROM ${p}iso_areas`)).map(a => enl.norm(a.nombre)));
    const areasFaltan = AREAS_NUEVAS_111.filter(n => !nombres.has(enl.norm(n)));
    if (!faltan.length && !areasFaltan.length) return;

    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion111_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #111: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }

    const pasos = async () => {
      for (const n of areasFaltan) {
        await db.run(`INSERT INTO ${p}iso_areas (nombre, modulo, estado) VALUES (?, 'Ambos', 'Inactivo')`, [n]);
      }
      for (const [tabla, colId, tipo] of faltan) {
        const ref = enl.TABLA_DE_TIPO[tipo];
        if (esSqlite) {
          await db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${colId} INTEGER REFERENCES ${ref}(id)`);
          await db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_${colId} ON ${tabla}(${colId})`);
        } else {
          await db.exec(`ALTER TABLE calidad.${tabla} ADD ${colId} INT NULL CONSTRAINT FK_${tabla}_${colId} FOREIGN KEY REFERENCES calidad.${ref}(id)`);
          await db.exec(`CREATE INDEX idx_${tabla}_${colId} ON calidad.${tabla}(${colId})`);
        }
      }
      const resumen = {};
      for (const tabla of [...new Set(faltan.map(f => f[0]))]) resumen[tabla] = await enl.completarTabla(tabla, db, p);
      const detalle = detalle111(areasFaltan, faltan, resumen);
      await db.run(
        `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Edición', ?, NULL, ?, ?)`,
        [detalle, 'Sistema (MIGRACIÓN #111)', new Date().toISOString()]);
      return detalle;
    };

    let detalle;
    if (esSqlite) {
      await db.exec('BEGIN');
      try {
        detalle = await pasos();
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    } else {
      await db.exec('BEGIN TRANSACTION');
      try {
        detalle = await pasos();
        await db.exec('COMMIT TRANSACTION');
      } catch (e) {
        await db.exec('ROLLBACK TRANSACTION').catch(() => {});
        throw e;
      }
    }
    console.log(`🔗 Organización de la base, Fase 3 (MIGRACIÓN #111)${esSqlite ? '' : ' en SQL Server'}: ${detalle}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #111 (enlaces por id)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}
function detalle111(areasFaltan, faltan, resumen) {
  const partes = [];
  if (areasFaltan.length) partes.push(`${areasFaltan.length} área(s) nuevas inactivas (${areasFaltan.join(', ')})`);
  if (faltan.length) partes.push(`${faltan.length} columna(s) de id nuevas`);
  const llenas = [];
  for (const [tabla, cols] of Object.entries(resumen)) {
    for (const [col, r] of Object.entries(cols)) {
      if (r.enlazadas || r.sinEnlace) llenas.push(`${tabla}.${col} ${r.enlazadas}${r.sinEnlace ? ` (${r.sinEnlace} sin enlace)` : ''}`);
    }
  }
  if (llenas.length) partes.push('enlazadas: ' + llenas.join(', '));
  return partes.join('; ') + '.';
}

// MIGRACIÓN #112 (18/12/2026, pedido por Julio; organización de la base,
// opción A): limpieza de datos de prueba que quedaron sin enlace en la #111.
//   - 9 inspecciones de metrología de prueba (ids 1 a 9, agosto 2026,
//     responsables "Julio", "1", "2", "yo") con sus medidas.
//   - Recomendaciones de prueba 19 ("Referencia prueba") y 21 ("123").
//   - Formato SG-F-011 de prueba r1796230426335_jbdv17h30i (referencia "asd").
//   - La referencia SUP/1028H/AB/MUL se crea en la tabla maestra como
//     "Pendiente de crear en el ERP" y se enlazan sus lotes.
//   - El usuario JulioLopez pasa a llamarse "Julio López" (el login no cambia).
// Cada borrado comprueba que la fila sea la de prueba (no borra si alguien
// reutilizó el id). Las filas borradas quedan en un JSON en db/respaldos y en
// SQLite se hace antes una copia completa. Los archivos en disco (fotos de
// medidas, PDF e imagen del formato) NO se borran: sus nombres quedan en el
// JSON. Corre mientras quede algo por hacer; luego no hace nada.
const PRUEBAS_112 = {
  inspecciones: "id BETWEEN 1 AND 9 AND fecha IN ('2026-08-11', '2026-08-12') AND responsable IN ('Julio', '1', '2', 'yo')",
  recomendaciones: "(id = 19 AND referencia = 'Referencia prueba') OR (id = 21 AND referencia = '123')",
  formato: "id = 'r1796230426335_jbdv17h30i' AND referencia = 'asd'",
};
const REF_PENDIENTE_112 = 'SUP/1028H/AB/MUL';
async function limpiezaPruebas_112(db, esSqlite) {
  try {
    const p = esSqlite ? '' : 'calidad.';
    const insp = await db.all(`SELECT * FROM ${p}moldes_inspecciones WHERE ${PRUEBAS_112.inspecciones}`);
    const recs = await db.all(`SELECT * FROM ${p}recomendaciones WHERE ${PRUEBAS_112.recomendaciones}`);
    const forms = await db.all(`SELECT * FROM ${p}formatos_registros WHERE ${PRUEBAS_112.formato}`);
    const usaRef = (await db.get(`SELECT COUNT(*) AS n FROM ${p}iso_lotes WHERE referencia = ?`, [REF_PENDIENTE_112])).n
      + (await db.get(`SELECT COUNT(*) AS n FROM ${p}valores_muestreo_lotes WHERE referencia = ?`, [REF_PENDIENTE_112])).n;
    const tieneRef = await db.get(`SELECT id FROM ${p}maestro_items WHERE clave = ?`, [REF_PENDIENTE_112]);
    const sinEnlace = tieneRef
      ? (await db.get(`SELECT COUNT(*) AS n FROM ${p}iso_lotes WHERE referencia = ? AND maestro_id IS NULL`, [REF_PENDIENTE_112])).n
        + (await db.get(`SELECT COUNT(*) AS n FROM ${p}valores_muestreo_lotes WHERE referencia = ? AND maestro_id IS NULL`, [REF_PENDIENTE_112])).n
      : 0;
    const usuario = await db.get(`SELECT id FROM ${p}usuarios WHERE usuario = 'JulioLopez' AND nombre = 'JulioLopez'`);
    const crearRef = !tieneRef && Number(usaRef) > 0;
    if (!insp.length && !recs.length && !forms.length && !crearRef && !Number(sinEnlace) && !usuario) return;

    const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const carpetaRespaldos = path.join(__dirname, 'respaldos');
    if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
    if (esSqlite) {
      const destino = path.join(carpetaRespaldos, `antes_migracion112_${sello}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #112: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }
    const idsInsp = insp.map(i => Number(i.id));
    const medidas = idsInsp.length
      ? await db.all(`SELECT * FROM ${p}moldes_medidas_detalle WHERE inspeccion_id IN (${idsInsp.join(', ')})`) : [];
    const obsHist = idsInsp.length
      ? await db.all(`SELECT * FROM ${p}moldes_observaciones_historial WHERE inspeccion_id IN (${idsInsp.join(', ')})`).catch(() => []) : [];
    if (insp.length || recs.length || forms.length) {
      const archivo = {
        nota: 'Filas de prueba borradas por la MIGRACIÓN #112. Los archivos en disco (fotos, PDF, imagen) no se borraron.',
        moldes_inspecciones: insp, moldes_medidas_detalle: medidas, moldes_observaciones_historial: obsHist,
        recomendaciones: recs, formatos_registros: forms,
      };
      fs.writeFileSync(path.join(carpetaRespaldos, `migracion112_pruebas_borradas${esSqlite ? '' : '_sqlserver'}_${sello}.json`), JSON.stringify(archivo, null, 1), 'utf-8');
    }

    const pasos = async () => {
      const partes = [];
      if (idsInsp.length) {
        const lista = idsInsp.join(', ');
        if (obsHist.length) await db.run(`DELETE FROM ${p}moldes_observaciones_historial WHERE inspeccion_id IN (${lista})`);
        await db.run(`DELETE FROM ${p}moldes_medidas_detalle WHERE inspeccion_id IN (${lista})`);
        await db.run(`DELETE FROM ${p}moldes_inspecciones WHERE id IN (${lista})`);
        partes.push(`${idsInsp.length} inspección(es) de metrología de prueba (${medidas.length} medida(s))`);
      }
      if (recs.length) {
        await db.run(`DELETE FROM ${p}recomendaciones WHERE ${PRUEBAS_112.recomendaciones}`);
        partes.push(`${recs.length} recomendación(es) de prueba`);
      }
      if (forms.length) {
        await db.run(`DELETE FROM ${p}formatos_registros WHERE ${PRUEBAS_112.formato}`);
        partes.push('1 formato SG-F-011 de prueba');
      }
      let maestroId = tieneRef ? tieneRef.id : null;
      if (crearRef) {
        const ahora = new Date().toISOString();
        await db.run(
          `INSERT INTO ${p}maestro_items (referencia, clave, origen, activa, modulos, plan_muestreo, tipo_inspeccion, muestreo_estado, creado_en, actualizado_en)
           VALUES (?, ?, 'PENDIENTE_ERP', 1, 'Muestreo', 'Circuito Cableado', 'Normal', 'Activo', ?, ?)`,
          [REF_PENDIENTE_112, REF_PENDIENTE_112, ahora, ahora]);
        maestroId = (await db.get(`SELECT id FROM ${p}maestro_items WHERE clave = ?`, [REF_PENDIENTE_112])).id;
        partes.push(`referencia ${REF_PENDIENTE_112} creada como pendiente del ERP`);
      }
      if (maestroId) {
        let n = 0;
        for (const t of ['iso_lotes', 'valores_muestreo_lotes']) {
          const r = await db.run(`UPDATE ${p}${t} SET maestro_id = ? WHERE referencia = ? AND maestro_id IS NULL`, [maestroId, REF_PENDIENTE_112]);
          n += (r && r.changes) || 0;
        }
        if (n) partes.push(`${n} lote(s) enlazados a ${REF_PENDIENTE_112}`);
      }
      if (usuario) {
        await db.run(`UPDATE ${p}usuarios SET nombre = ? WHERE id = ?`, ['Julio López', usuario.id]);
        partes.push('usuario JulioLopez ahora se llama "Julio López"');
      }
      const detalle = partes.join('; ') + '.';
      await db.run(
        `INSERT INTO ${p}registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Edición', ?, NULL, ?, ?)`,
        [detalle, 'Sistema (MIGRACIÓN #112)', new Date().toISOString()]);
      return detalle;
    };

    let detalle;
    if (esSqlite) {
      await db.exec('BEGIN');
      try {
        detalle = await pasos();
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    } else {
      await db.exec('BEGIN TRANSACTION');
      try {
        detalle = await pasos();
        await db.exec('COMMIT TRANSACTION');
      } catch (e) {
        await db.exec('ROLLBACK TRANSACTION').catch(() => {});
        throw e;
      }
    }
    console.log(`🧹 Organización de la base, opción A (MIGRACIÓN #112)${esSqlite ? '' : ' en SQL Server'}: ${detalle}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #112 (limpieza de pruebas)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}

// MIGRACIÓN #113 (19/12/2026, pedido por Julio; organización de la base,
// Fase 4): tabla de lotes de producción. Solo crea las tablas, vacías; las
// llena utils/lotesBase.js con lo que lee "Consulta de lotes" de los libros
// de producción de la NAS (al arrancar y con el botón "Actualizar datos").
//   produccion_lotes            un lote por fila (lote único), referencia
//                               enlazada a maestro_items, primera y última
//                               fecha y libros de donde viene.
//   produccion_lotes_registros  las filas de los libros (origen, fecha,
//                               referencia, cantidad, línea, proceso).
// No se llama "lotes" porque ese nombre era de la tabla vieja de Producción
// por Fábrica que la MIGRACIÓN #79 borra en SQL Server.
async function crearTablaLotes_113(db, esSqlite) {
  try {
    if (esSqlite) {
      const existe = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'produccion_lotes_registros'");
      if (existe) return;
      await db.exec(`
        CREATE TABLE IF NOT EXISTS produccion_lotes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lote TEXT NOT NULL UNIQUE,
          referencia TEXT,
          maestro_id INTEGER REFERENCES maestro_items(id),
          fecha_primera TEXT,
          fecha_ultima TEXT,
          origenes TEXT,
          creado_en TEXT,
          actualizado_en TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_produccion_lotes_referencia ON produccion_lotes(referencia);
        CREATE INDEX IF NOT EXISTS idx_produccion_lotes_maestro_id ON produccion_lotes(maestro_id);
        CREATE TABLE IF NOT EXISTS produccion_lotes_registros (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lote_id INTEGER NOT NULL REFERENCES produccion_lotes(id),
          origen TEXT NOT NULL,
          fecha TEXT,
          referencia TEXT,
          cantidad REAL,
          linea TEXT,
          proceso TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_produccion_lotes_registros_lote ON produccion_lotes_registros(lote_id, origen);
      `);
    } else {
      const existe = await db.get("SELECT OBJECT_ID('calidad.produccion_lotes_registros', 'U') AS id");
      if (existe && existe.id != null) return;
      await db.exec(`
        IF OBJECT_ID('calidad.produccion_lotes', 'U') IS NULL
        BEGIN
          CREATE TABLE calidad.produccion_lotes (
            id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_produccion_lotes PRIMARY KEY,
            lote NVARCHAR(100) NOT NULL CONSTRAINT UQ_produccion_lotes_lote UNIQUE,
            referencia NVARCHAR(100) NULL,
            maestro_id INT NULL CONSTRAINT FK_produccion_lotes_maestro_id FOREIGN KEY REFERENCES calidad.maestro_items(id),
            fecha_primera NVARCHAR(30) NULL,
            fecha_ultima NVARCHAR(30) NULL,
            origenes NVARCHAR(300) NULL,
            creado_en NVARCHAR(40) NULL,
            actualizado_en NVARCHAR(40) NULL
          );
          CREATE INDEX idx_produccion_lotes_referencia ON calidad.produccion_lotes(referencia);
          CREATE INDEX idx_produccion_lotes_maestro_id ON calidad.produccion_lotes(maestro_id);
        END
        CREATE TABLE calidad.produccion_lotes_registros (
          id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_produccion_lotes_registros PRIMARY KEY,
          lote_id INT NOT NULL CONSTRAINT FK_produccion_lotes_registros_lote_id FOREIGN KEY REFERENCES calidad.produccion_lotes(id),
          origen NVARCHAR(50) NOT NULL,
          fecha NVARCHAR(30) NULL,
          referencia NVARCHAR(100) NULL,
          cantidad DECIMAL(18,4) NULL,
          linea NVARCHAR(100) NULL,
          proceso NVARCHAR(100) NULL
        );
        CREATE INDEX idx_produccion_lotes_registros_lote ON calidad.produccion_lotes_registros(lote_id, origen);
      `);
    }
    console.log(`🗃️ Tabla de lotes de producción creada${esSqlite ? '' : ' en SQL Server'} (MIGRACIÓN #113). Se llena al leer los libros de producción.`);
  } catch (e) {
    console.error(`⚠️ Error creando la tabla de lotes (MIGRACIÓN #113)${esSqlite ? '' : ' en SQL Server'}:`, e.message);
  }
}

// MIGRACIÓN #114 (19/12/2026, pedido por Julio; organización de la base,
// Fase 4, segunda parte): lote_id en los módulos que guardan un lote de
// producción (Muestreos ISO, Valores y Cableado, Caja roja, Liberaciones,
// Garantías, SNC y Novedades), apuntando a produccion_lotes (#113). El
// texto del lote no cambia. Cómo se busca cada lote: ver ENLACES_LOTE y
// loteId() en utils/enlaces.js (lote completo, o en Caja roja y
// Liberaciones referencia + consecutivo si da un único lote). Lo que no
// está en producción queda sin lote_id y se vuelve a buscar cada vez que se
// actualiza la tabla de lotes. Metrología no se enlaza (otro formato).
// Corre una sola vez (mientras falte alguna columna lote_id). En SQLite
// antes se hace una copia de la base; queda en la auditoría.
async function enlazarLotes_114(db, esSqlite) {
  const enl = require('../utils/enlaces');
  try {
    const p = esSqlite ? '' : 'calidad.';
    const cols = async (t) => esSqlite
      ? (await db.all(`PRAGMA table_info(${t})`)).map(c => c.name)
      : (await db.all(`SELECT c.name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.${t}')`)).map(c => c.name);
    if (!(await cols('produccion_lotes')).length) return;   // falta la #113
    const faltan = [];
    for (const tabla of Object.keys(enl.ENLACES_LOTE)) {
      const c = await cols(tabla);
      if (c.length && !c.includes('lote_id')) faltan.push(tabla);
    }
    if (!faltan.length) return;

    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion114_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #114: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }

    const pasos = async () => {
      for (const tabla of faltan) {
        if (esSqlite) {
          await db.exec(`ALTER TABLE ${tabla} ADD COLUMN lote_id INTEGER REFERENCES produccion_lotes(id)`);
          await db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_lote_id ON ${tabla}(lote_id)`);
        } else {
          await db.exec(`ALTER TABLE calidad.${tabla} ADD lote_id INT NULL CONSTRAINT FK_${tabla}_lote_id FOREIGN KEY REFERENCES calidad.produccion_lotes(id)`);
          await db.exec(`CREATE INDEX idx_${tabla}_lote_id ON calidad.${tabla}(lote_id)`);
        }
      }
      // Para buscar rápido por referencia + consecutivo.
      if (esSqlite) {
        await db.exec('CREATE INDEX IF NOT EXISTS idx_produccion_lotes_registros_referencia ON produccion_lotes_registros(referencia)');
      } else {
        await db.exec(`IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_produccion_lotes_registros_referencia')
          CREATE INDEX idx_produccion_lotes_registros_referencia ON calidad.produccion_lotes_registros(referencia)`);
      }
      const resumen = await enl.completarLotes(db, p);
      const partes = Object.entries(resumen)
        .filter(([, r]) => r.enlazadas || r.sinEnlace)
        .map(([t, r]) => `${t} ${r.enlazadas}${r.sinEnlace ? ` (${r.sinEnlace} sin lote en producción)` : ''}`);
      const detalle = `lote_id agregado en ${faltan.length} tabla(s)${partes.length ? '; enlazados: ' + partes.join(', ') : ''}.`;
      await db.run(
        `INSERT INTO ${p}registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Edición', ?, NULL, ?, ?)`,
        [detalle, 'Sistema (MIGRACIÓN #114)', new Date().toISOString()]);
      return detalle;
    };

    let detalle;
    if (esSqlite) {
      await db.exec('BEGIN');
      try {
        detalle = await pasos();
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    } else {
      detalle = await pasos();
    }
    console.log(`🔗 Organización de la base, Fase 4 (MIGRACIÓN #114)${esSqlite ? '' : ' en SQL Server'}: ${detalle}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #114 (lotes de los módulos)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}

// MIGRACIÓN #115 (19/12/2026, pedido por Julio; revisión de "Lotes sin
// enlace", Excel revisado por Julio): limpieza de lotes escritos.
//   1. Correcciones de lote en garantías (letra o cero de más/de menos) y en
//      Muestreos ISO (T1033000347 -> S1033000347, con su muestreo).
//   2. Lotes que no son lote (S/L, SL, SIN FECHA, pruebas, otro formato):
//      se vacía el lote; los registros se quedan.
//   3. Se borran 6 lotes de prueba de Muestreos ISO con sus muestreos y
//      defectos (las filas quedan en un JSON).
//   4. Lotes de garantías con formato de producción (letra + 10 dígitos)
//      que no están en los libros: se crean en produccion_lotes como
//      "Garantías (histórico)" y quedan enlazados. Si luego aparecen en un
//      libro, se completan con sus datos (utils/lotesBase.js).
// Cada cambio comprueba el valor actual (si alguien ya lo cambió, no se
// toca). Corre una vez: queda marcada en la auditoría.
const ORIGEN_HISTORICO_115 = 'Garantías (histórico)';
const CORRECCIONES_GARANTIAS_115 = [
  [1687, 'R1059000070', 'P1059000070'], [1851, 'S1063000487', 'L1063000487'], [1866, 'L1033000783', 'R1033000783'],
  [1887, 'R1060000562', 'P1060000562'], [1908, 'S1055000799', 'P1055000799'], [1910, 'S1060000749', 'P1060000749'],
  [1922, 'S1060000776', 'P1060000776'], [276, 'S1002000332', 'L1002000332'], [31, 'S1002000500', 'L1002000500'],
  [630, 'S1049000304', 'L1049000304'], [884, 'R1060000678', 'P1060000678'], [893, 'S1036000914', 'L1036000914'],
  [895, 'S1060000592', 'P1060000592'], [896, 'S1059000334', 'P1059000334'], [911, 'S1060000553', 'P1060000553'],
  [912, 'S1075000232', 'P1075000232'], [218, 'N1054000051', 'S1054000051'], [1076, 'N1054000059', 'S1054000059'],
  [1117, 'S01039000524', 'S1039000524'], [1214, 'L102000537', 'L1002000537'],
];
const VACIAR_GARANTIAS_115 = [
  [425, 'S/L'], [879, 'SIN FECHA'], [883, 'S/L'], [887, 'S/L'], [894, 'S/L'], [905, 'S/L'], [907, 'S/L'], [925, 'S/L'],
  [931, 'S/L'], [943, 'S/L'], [944, 'SL'], [945, 'S/L'], [946, 'S/L'], [947, 'SL'], [4093, 'SINJDJFJF'], [4094, 'UDJDU'],
  [9, 'S301000001'], [642, '1075000065'], [877, '24/06/2022'], [878, '18/08/2022'], [1585, 'S302000064'],
];
const VACIAR_NOVEDADES_115 = [[27, '140-1'], [30, '141-13'], [38, '223-35'], [42, '151-1'], [44, '068-1']];
const VACIAR_CAJA_ROJA_115 = [[95, '9O6']];   // lote es NOT NULL: queda ''
const RENOMBRAR_ISO_115 = [['T1033000347', 'S1033000347']];
const BORRAR_ISO_115 = ['Yeyeye', 'Oubifiy', 'V6f6', '52245245', '7287278', '1246757457'];
async function revisionLotes_115(db, esSqlite) {
  try {
    const p = esSqlite ? '' : 'calidad.';
    const hecha = await db.get(`SELECT COUNT(*) AS n FROM ${p}registro_cambios WHERE hecho_por_nombre = 'Sistema (MIGRACIÓN #115)'`);
    if (hecha && Number(hecha.n)) return;
    const existeTabla = async (t) => esSqlite
      ? !!(await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [t]))
      : !!((await db.get(`SELECT OBJECT_ID('calidad.${t}', 'U') AS id`)) || {}).id;
    if (!(await existeTabla('produccion_lotes')) || !(await existeTabla('garantias'))) return;

    // Lo que de verdad hay por hacer (cada cosa con su valor actual).
    const corr = [];
    for (const [id, viejo, nuevo] of CORRECCIONES_GARANTIAS_115) {
      const g = await db.get(`SELECT id FROM ${p}garantias WHERE id = ? AND lote_fecha = ?`, [id, viejo]);
      if (g) corr.push([id, viejo, nuevo]);
    }
    const vaciarG = [];
    for (const [id, viejo] of VACIAR_GARANTIAS_115) if (await db.get(`SELECT id FROM ${p}garantias WHERE id = ? AND lote_fecha = ?`, [id, viejo])) vaciarG.push([id, viejo]);
    const vaciarN = [];
    for (const [id, viejo] of VACIAR_NOVEDADES_115) if (await db.get(`SELECT id FROM ${p}novedades WHERE id = ? AND lote = ?`, [id, viejo]).catch(() => null)) vaciarN.push([id, viejo]);
    const vaciarC = [];
    for (const [id, viejo] of VACIAR_CAJA_ROJA_115) if (await db.get(`SELECT id FROM ${p}caja_roja_registros WHERE id = ? AND lote = ?`, [id, viejo]).catch(() => null)) vaciarC.push([id, viejo]);
    const renombrar = [];
    for (const [viejo, nuevo] of RENOMBRAR_ISO_115) {
      const v = await db.get(`SELECT id_lote FROM ${p}iso_lotes WHERE id_lote = ?`, [viejo]);
      const n = await db.get(`SELECT id_lote FROM ${p}iso_lotes WHERE id_lote = ?`, [nuevo]);
      if (v && !n) renombrar.push([viejo, nuevo]);
    }
    const lista = BORRAR_ISO_115.map(() => '?').join(', ');
    const lotesIso = await db.all(`SELECT * FROM ${p}iso_lotes WHERE id_lote IN (${lista})`, BORRAR_ISO_115);
    const muestreos = lotesIso.length ? await db.all(`SELECT * FROM ${p}iso_muestreos WHERE id_lote IN (${lista})`, BORRAR_ISO_115) : [];
    const idsM = muestreos.map(m => Number(m.id_muestreo));
    const defectos = idsM.length ? await db.all(`SELECT * FROM ${p}iso_defectos_encontrados WHERE id_muestreo IN (${idsM.join(', ')})`) : [];
    const valoresIso = lotesIso.length ? await db.all(`SELECT * FROM ${p}valores_muestreo_lotes WHERE id_lote IN (${lista})`, BORRAR_ISO_115) : [];

    if (!corr.length && !vaciarG.length && !vaciarN.length && !vaciarC.length && !renombrar.length && !lotesIso.length) {
      // Base nueva o ya revisada: solo faltaría lo histórico, que también se
      // hace abajo si hay garantías; si no hay nada, no se marca.
      const hay = await db.get(`SELECT COUNT(*) AS n FROM ${p}garantias WHERE lote_id IS NULL AND lote_fecha IS NOT NULL`);
      if (!hay || !Number(hay.n)) return;
    }

    const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const carpetaRespaldos = path.join(__dirname, 'respaldos');
    if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
    if (esSqlite) {
      const destino = path.join(carpetaRespaldos, `antes_migracion115_${sello}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #115: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }
    fs.writeFileSync(path.join(carpetaRespaldos, `migracion115_cambios${esSqlite ? '' : '_sqlserver'}_${sello}.json`), JSON.stringify({
      nota: 'MIGRACIÓN #115: lotes corregidos y vaciados (valor anterior) y lotes de prueba de Muestreos ISO borrados.',
      garantias_corregidas: corr, garantias_vaciadas: vaciarG, novedades_vaciadas: vaciarN, caja_roja_vaciada: vaciarC,
      iso_renombrados: renombrar, iso_lotes: lotesIso, iso_muestreos: muestreos, iso_defectos_encontrados: defectos, valores_muestreo_lotes: valoresIso,
    }, null, 1), 'utf-8');

    const pasos = async () => {
      const partes = [];
      for (const [id, viejo, nuevo] of corr) await db.run(`UPDATE ${p}garantias SET lote_fecha = ?, lote_id = NULL WHERE id = ? AND lote_fecha = ?`, [nuevo, id, viejo]);
      if (corr.length) partes.push(`${corr.length} lote(s) de garantías corregidos`);
      for (const [id, viejo] of vaciarG) await db.run(`UPDATE ${p}garantias SET lote_fecha = NULL, lote_id = NULL WHERE id = ? AND lote_fecha = ?`, [id, viejo]);
      for (const [id, viejo] of vaciarN) await db.run(`UPDATE ${p}novedades SET lote = NULL, lote_id = NULL WHERE id = ? AND lote = ?`, [id, viejo]);
      for (const [id, viejo] of vaciarC) await db.run(`UPDATE ${p}caja_roja_registros SET lote = '', lote_id = NULL WHERE id = ? AND lote = ?`, [id, viejo]);
      const vaciados = vaciarG.length + vaciarN.length + vaciarC.length;
      if (vaciados) partes.push(`${vaciados} lote(s) vaciados (${vaciarG.length} garantías, ${vaciarN.length} novedades, ${vaciarC.length} caja roja)`);
      // Renombrar un lote de Muestreo: copia con el nombre nuevo, se mueven
      // sus hijos y se borra el viejo (así no se rompen las llaves).
      for (const [viejo, nuevo] of renombrar) {
        const cols = esSqlite
          ? (await db.all(`PRAGMA table_info(iso_lotes)`)).map(c => c.name)
          : (await db.all(`SELECT c.name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.iso_lotes')`)).map(c => c.name);
        const otras = cols.filter(c => c !== 'id_lote' && c !== 'lote_id');
        await db.run(`INSERT INTO ${p}iso_lotes (id_lote, ${otras.join(', ')}) SELECT ?, ${otras.join(', ')} FROM ${p}iso_lotes WHERE id_lote = ?`, [nuevo, viejo]);
        await db.run(`UPDATE ${p}iso_muestreos SET id_lote = ? WHERE id_lote = ?`, [nuevo, viejo]);
        await db.run(`UPDATE ${p}valores_muestreo_lotes SET id_lote = ? WHERE id_lote = ?`, [nuevo, viejo]).catch(() => {});
        await db.run(`UPDATE ${p}snc SET iso_lote_id = ? WHERE iso_lote_id = ?`, [nuevo, viejo]).catch(() => {});
        await db.run(`DELETE FROM ${p}iso_lotes WHERE id_lote = ?`, [viejo]);
        partes.push(`lote de Muestreo ${viejo} pasó a ${nuevo}`);
      }
      if (lotesIso.length) {
        if (idsM.length) await db.run(`DELETE FROM ${p}iso_defectos_encontrados WHERE id_muestreo IN (${idsM.join(', ')})`);
        await db.run(`DELETE FROM ${p}iso_muestreos WHERE id_lote IN (${lista})`, BORRAR_ISO_115);
        await db.run(`DELETE FROM ${p}valores_muestreo_lotes WHERE id_lote IN (${lista})`, BORRAR_ISO_115);
        await db.run(`DELETE FROM ${p}iso_lotes WHERE id_lote IN (${lista})`, BORRAR_ISO_115);
        partes.push(`${lotesIso.length} lote(s) de prueba de Muestreo borrados (${muestreos.length} muestreo(s), ${defectos.length} defecto(s))`);
      }
      // Lotes históricos de garantías.
      const enl = require('../utils/enlaces');
      const claveL = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
      const existentes = new Set((await db.all(`SELECT lote FROM ${p}produccion_lotes`)).map(r => r.lote));
      const garantias = await db.all(
        `SELECT g.lote_fecha, g.referencia, g.fecha_reporte, m.clave AS clave_maestro, g.maestro_id
         FROM ${p}garantias g LEFT JOIN ${p}maestro_items m ON m.id = g.maestro_id
         WHERE g.lote_id IS NULL AND g.lote_fecha IS NOT NULL ORDER BY g.id DESC`);
      const nuevos = new Map();
      for (const g of garantias) {
        const lote = claveL(g.lote_fecha);
        if (!/^[A-Z]\d{10}$/.test(lote) || existentes.has(lote) || nuevos.has(lote)) continue;
        nuevos.set(lote, { referencia: claveL(g.clave_maestro || g.referencia).slice(0, 100) || null, maestro_id: g.maestro_id || null });
      }
      const ahora = new Date().toISOString();
      for (const [lote, d] of nuevos) {
        await db.run(`INSERT INTO ${p}produccion_lotes (lote, referencia, maestro_id, fecha_primera, fecha_ultima, origenes, creado_en, actualizado_en)
          VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)`, [lote, d.referencia, d.maestro_id, ORIGEN_HISTORICO_115, ahora, ahora]);
        const f = await db.get(`SELECT id FROM ${p}produccion_lotes WHERE lote = ?`, [lote]);
        await db.run(`INSERT INTO ${p}produccion_lotes_registros (lote_id, origen, fecha, referencia, cantidad, linea, proceso)
          VALUES (?, ?, NULL, ?, NULL, NULL, NULL)`, [f.id, ORIGEN_HISTORICO_115, d.referencia]);
      }
      if (nuevos.size) partes.push(`${nuevos.size} lote(s) históricos de garantías creados en la tabla de lotes`);
      const res = await enl.completarLotes(db, p);
      const enlazadas = Object.values(res).reduce((a, x) => a + x.enlazadas, 0);
      if (enlazadas) partes.push(`${enlazadas} registro(s) enlazados a su lote`);
      if (!partes.length) return null;
      const detalle = partes.join('; ') + '.';
      await db.run(
        `INSERT INTO ${p}registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Edición', ?, NULL, ?, ?)`,
        [detalle, 'Sistema (MIGRACIÓN #115)', ahora]);
      return detalle;
    };

    let detalle;
    if (esSqlite) {
      await db.exec('BEGIN');
      try {
        detalle = await pasos();
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    } else {
      detalle = await pasos();
    }
    if (detalle) console.log(`🧹 Revisión de lotes (MIGRACIÓN #115)${esSqlite ? '' : ' en SQL Server'}: ${detalle}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #115 (revisión de lotes)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}

// MIGRACIÓN #102 (17/12/2026, pedido por Julio): 14 referencias de
// Circuitos SMD (Valores y Cableado) estaban escritas distinto al ERP
// ("SUP/1063BI/AM/AH/MUL" -> "SUP/1063IB/AMAH/MUL"; "SUP/111/RO/MUL" ->
// "SUP/0111/RO/MUL"). Pasan al nombre del ERP y quedan unidas a su ficha del
// ERP en la tabla maestra; sus versiones, valores y fotos no cambian (van
// por el id de la referencia). Las 14 fichas provisionales ("PENDIENTE_ERP")
// que tenían se borran (decisión de Julio); el respaldo de la #92
// (iso_referencias_antes_92) que las apuntaba pasa a apuntar a la del ERP.
// No se tocan las rutas de las imágenes (archivos en disco, carpeta E:\1063BI)
// ni el historial de auditoría. Corre mientras exista alguno de los nombres
// viejos; si algo no cuadra (falta la ficha del ERP o el nombre nuevo ya lo
// usa otra referencia) no cambia nada y lo avisa. En SQLite se hace antes una
// copia de la base. Queda en la auditoría.
// La lista RENOMBRES_102 vive en db/fases_limpieza.js (la usa también la
// MIGRACIÓN #104) y se importa más abajo con las fases de limpieza.
// Tablas que apuntan a maestro_items: si alguna (fuera de referencias y del
// respaldo de la #92) usa una ficha provisional, esa ficha no se borra.
const TABLAS_CON_MAESTRO_102 = ['garantias', 'moldes_referencias', 'caja_roja_registros', 'liberaciones_productos', 'snc', 'novedades'];
async function renombrarReferenciasErp102(db, esSqlite) {
  try {
    // 19/12/2026: si no está ninguno de los nombres viejos (base nueva, o ya
    // se hizo) no hay nada que hacer. Antes, en una base nueva, la consulta
    // de abajo fallaba porque referencias todavía no tenía maestro_id.
    const viejos = RENOMBRES_102.map(([viejo]) => viejo);
    const hayViejos = await db.get(`SELECT COUNT(*) AS n FROM referencias WHERE codigo_base IN (${viejos.map(() => '?').join(', ')})`, viejos);
    if (!hayViejos || !Number(hayViejos.n)) return;
    const cambios = [];
    for (const [viejo, nuevo] of RENOMBRES_102) {
      const ref = await db.get('SELECT id, maestro_id FROM referencias WHERE codigo_base = ?', [viejo]);
      if (!ref) continue;
      const erp = await db.get('SELECT id FROM maestro_items WHERE clave = ?', [nuevo]);
      if (!erp) {
        console.error(`⚠️ MIGRACIÓN #102 en espera: no está "${nuevo}" en la tabla maestra (ERP). No se cambió ninguna referencia.`);
        return;
      }
      const ocupado = await db.get('SELECT id FROM referencias WHERE codigo_base = ? AND id <> ?', [nuevo, ref.id]);
      if (ocupado) {
        console.error(`⚠️ MIGRACIÓN #102 en espera: ya hay otra referencia llamada "${nuevo}". No se cambió ninguna referencia.`);
        return;
      }
      const provisional = await db.get("SELECT id FROM maestro_items WHERE clave = ? AND origen = 'PENDIENTE_ERP'", [viejo]);
      cambios.push({ viejo, nuevo, refId: ref.id, erpId: erp.id, provisionalId: provisional ? provisional.id : null });
    }
    if (!cambios.length) return;

    // Fichas provisionales que todavía usa otra tabla: esas no se borran.
    const conservar = new Set();
    for (const c of cambios.filter(x => x.provisionalId)) {
      for (const t of TABLAS_CON_MAESTRO_102) {
        let fila = null;
        try { fila = await db.get(`SELECT 1 AS hay FROM ${t} WHERE maestro_id = ?`, [c.provisionalId]); } catch (e) { fila = null; }
        if (fila) { conservar.add(c.provisionalId); break; }
      }
    }
    let hayRespaldo92 = true;
    try { await db.get('SELECT maestro_id FROM iso_referencias_antes_92 WHERE 1 = 0'); } catch (e) { hayRespaldo92 = false; }

    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const copia = path.join(carpetaRespaldos, `antes_migracion102_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      await db.run('VACUUM INTO ?', [copia]);
      console.log('💾 Respaldo antes de la MIGRACIÓN #102: ' + copia);
    }
    let borradas = 0;
    await db.exec('BEGIN');
    try {
      for (const c of cambios) {
        await db.run('UPDATE referencias SET codigo_base = ?, maestro_id = ? WHERE id = ?', [c.nuevo, c.erpId, c.refId]);
        if (c.provisionalId && hayRespaldo92) {
          await db.run('UPDATE iso_referencias_antes_92 SET maestro_id = ? WHERE maestro_id = ?', [c.erpId, c.provisionalId]);
        }
        if (c.provisionalId && !conservar.has(c.provisionalId)) {
          const r = await db.run("DELETE FROM maestro_items WHERE id = ? AND origen = 'PENDIENTE_ERP'", [c.provisionalId]);
          borradas += (r && r.changes) || 0;
        }
        await db.run('INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          ['Valores y Cableado', 'referencias', c.nuevo, 'Edición', `Referencia "${c.viejo}" renombrada a "${c.nuevo}" (nombre del ERP) y unida a su ficha del ERP (MIGRACIÓN #102).${c.provisionalId ? (conservar.has(c.provisionalId) ? ' La ficha provisional se conservó porque otra tabla la usa.' : ' Se borró su ficha provisional de la tabla maestra.') : ''}`, null, 'Sistema (MIGRACIÓN #102)', ahoraISO()]);
      }
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
    console.log(`✏️ ${cambios.length} referencia(s) de Valores y Cableado pasaron al nombre del ERP (1063BI -> 1063IB, 111 -> 0111) y se borraron ${borradas} ficha(s) provisional(es) de la tabla maestra (MIGRACIÓN #102).`);
    if (conservar.size) console.log(`ℹ️ MIGRACIÓN #102: ${conservar.size} ficha(s) provisional(es) no se borraron porque otra tabla las usa.`);
  } catch (e) {
    console.error('⚠️ Error renombrando las referencias 1063BI y 111 (MIGRACIÓN #102). No se cambió nada:', e.message);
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
// MIGRACIÓN #116 (19/12/2026, pedido por Julio; organización de la base,
// punto 2): catálogo de defectos unido a los prefijos del Tablero de calidad.
//   1. Prefijos que faltaban en la tabla del Tablero: CD -> Cromo,
//      F -> Marcadora, PP -> Proveedor perfiles, TR -> Troquelado (las 3
//      últimas se crean como áreas INACTIVAS). Color gris.
//   2. Códigos en minúscula del catálogo: i26, k14, k24 -> I26, K14, K24
//      (solo si ningún registro los usa y no existe ya el código en mayúscula).
//   3. Columnas prefijo y area_id en iso_tipificacion_defectos, llenas con
//      completarDefectos() (utils/enlaces.js).
// Corre una vez (queda marcada en la auditoría). En SQLite antes se hace
// una copia de la base.
const PREFIJOS_NUEVOS_116 = [['CD', 'Cromo'], ['F', 'Marcadora'], ['PP', 'Proveedor perfiles'], ['TR', 'Troquelado']];
const AREAS_NUEVAS_116 = ['Marcadora', 'Proveedor perfiles', 'Troquelado'];
const CODIGOS_MAYUSCULA_116 = ['i26', 'k14', 'k24'];
async function catalogoPrefijos_116(db, esSqlite) {
  const enl = require('../utils/enlaces');
  try {
    const p = esSqlite ? '' : 'calidad.';
    const hecha = await db.get(`SELECT COUNT(*) AS n FROM ${p}registro_cambios WHERE hecho_por_nombre = 'Sistema (MIGRACIÓN #116)'`);
    if (hecha && Number(hecha.n)) return;
    const cols = async (t) => esSqlite
      ? (await db.all(`PRAGMA table_info(${t})`)).map(c => c.name)
      : (await db.all(`SELECT c.name FROM sys.columns c WHERE c.object_id = OBJECT_ID('calidad.${t}')`)).map(c => c.name);
    const colsDef = await cols('iso_tipificacion_defectos');
    const colsPref = await cols('tablero_calidad_prefijos');
    if (!colsDef.length || !colsPref.length) return;

    if (esSqlite) {
      const carpetaRespaldos = path.join(__dirname, 'respaldos');
      if (!fs.existsSync(carpetaRespaldos)) fs.mkdirSync(carpetaRespaldos);
      const destino = path.join(carpetaRespaldos, `antes_migracion116_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
      try {
        await db.run('VACUUM INTO ?', [destino]);
        console.log('💾 Respaldo antes de la MIGRACIÓN #116: ' + destino);
      } catch (e) {
        throw new Error('No se pudo hacer el respaldo: ' + e.message);
      }
    }

    const pasos = async () => {
      const partes = [];
      const ahora = new Date().toISOString();
      // 1. Áreas y prefijos nuevos.
      const nombres = new Set((await db.all(`SELECT nombre FROM ${p}iso_areas`)).map(a => enl.norm(a.nombre)));
      const areasCreadas = [];
      for (const n of AREAS_NUEVAS_116) {
        if (nombres.has(enl.norm(n))) continue;
        await db.run(`INSERT INTO ${p}iso_areas (nombre, modulo, estado) VALUES (?, 'Ambos', 'Inactivo')`, [n]);
        areasCreadas.push(n);
      }
      if (areasCreadas.length) partes.push(`${areasCreadas.length} área(s) nuevas inactivas (${areasCreadas.join(', ')})`);
      const existentes = new Set((await db.all(`SELECT prefijo FROM ${p}tablero_calidad_prefijos`)).map(r => String(r.prefijo).toUpperCase()));
      const prefCreados = [];
      if (existentes.size) {   // si la tabla está vacía, el Tablero usa la tabla por defecto: no se toca
        for (const [pref, area] of PREFIJOS_NUEVOS_116) {
          if (existentes.has(pref)) continue;
          await db.run(`INSERT INTO ${p}tablero_calidad_prefijos (prefijo, area, color, actualizado_en, actualizado_por) VALUES (?, ?, '#9aa6b4', ?, 'Sistema (MIGRACIÓN #116)')`, [pref, area, ahora]);
          const areaId = await enl.areaId(area, db);
          if (areaId) await db.run(`UPDATE ${p}tablero_calidad_prefijos SET area_id = ? WHERE prefijo = ?`, [areaId, pref]);
          prefCreados.push(`${pref}=${area}`);
        }
      }
      if (prefCreados.length) partes.push(`prefijos nuevos en el Tablero: ${prefCreados.join(', ')}`);
      // 2. Códigos en minúscula.
      const pasados = [];
      for (const viejo of CODIGOS_MAYUSCULA_116) {
        const nuevo = viejo.toUpperCase();
        const fila = await db.get(`SELECT id, descripcion FROM ${p}iso_tipificacion_defectos WHERE codigo = ?`, [viejo]);
        if (!fila || fila.codigo === nuevo) continue;
        if (await db.get(`SELECT id FROM ${p}iso_tipificacion_defectos WHERE codigo = ? AND id <> ?`, [nuevo, fila.id])) continue;
        const usos = await db.get(`SELECT
            (SELECT COUNT(*) FROM ${p}iso_defectos_encontrados WHERE codigo_defecto = ?) +
            (SELECT COUNT(*) FROM ${p}snc WHERE defecto_codigo = ?) +
            (SELECT COUNT(*) FROM ${p}novedades WHERE defecto_codigo = ?) AS n`, [viejo, viejo, viejo]);
        if (usos && Number(usos.n)) { console.warn(`⚠️ MIGRACIÓN #116: ${viejo} no se pasó a mayúscula porque hay registros que lo usan.`); continue; }
        const desc = String(fila.descripcion || '').startsWith(viejo) ? nuevo + String(fila.descripcion).slice(viejo.length) : fila.descripcion;
        await db.run(`UPDATE ${p}iso_tipificacion_defectos SET codigo = ?, descripcion = ? WHERE id = ?`, [nuevo, desc, fila.id]);
        pasados.push(`${viejo}->${nuevo}`);
      }
      if (pasados.length) partes.push(`códigos a mayúscula: ${pasados.join(', ')}`);
      // 3. Columnas y llenado.
      if (!colsDef.includes('prefijo')) {
        await db.exec(esSqlite ? 'ALTER TABLE iso_tipificacion_defectos ADD COLUMN prefijo TEXT' : 'ALTER TABLE calidad.iso_tipificacion_defectos ADD prefijo NVARCHAR(10) NULL');
      }
      if (!colsDef.includes('area_id')) {
        if (esSqlite) {
          await db.exec('ALTER TABLE iso_tipificacion_defectos ADD COLUMN area_id INTEGER REFERENCES iso_areas(id)');
          await db.exec('CREATE INDEX IF NOT EXISTS idx_iso_tipificacion_defectos_area_id ON iso_tipificacion_defectos(area_id)');
        } else {
          await db.exec('ALTER TABLE calidad.iso_tipificacion_defectos ADD area_id INT NULL CONSTRAINT FK_iso_tipificacion_defectos_area_id FOREIGN KEY REFERENCES calidad.iso_areas(id)');
          await db.exec('CREATE INDEX idx_iso_tipificacion_defectos_area_id ON calidad.iso_tipificacion_defectos(area_id)');
        }
      }
      const r = await enl.completarDefectos(db, p);
      partes.push(`catálogo de defectos: ${r.total - r.sinArea} de ${r.total} con área origen por su prefijo`);
      const detalle = partes.join('; ') + '.';
      await db.run(
        `INSERT INTO ${p}registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, hecho_por_nombre, fecha)
         VALUES ('Sistema', 'base de datos', NULL, 'Edición', ?, NULL, ?, ?)`,
        [detalle, 'Sistema (MIGRACIÓN #116)', ahora]);
      return detalle;
    };

    let detalle;
    if (esSqlite) {
      await db.exec('BEGIN');
      try {
        detalle = await pasos();
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    } else {
      detalle = await pasos();
    }
    console.log(`🏷️ Catálogo de defectos y prefijos (MIGRACIÓN #116)${esSqlite ? '' : ' en SQL Server'}: ${detalle}`);
  } catch (e) {
    console.error(`⚠️ Error en la MIGRACIÓN #116 (catálogo y prefijos)${esSqlite ? '' : ' en SQL Server'}. No se cambió nada:`, e.message);
  }
}

// FASE 3 (18/12/2026): paso 1 de la division de db/init.js. Las funciones
// de la MIGRACION #81 y de las Fases 1-2 (#103-#108, ambos motores) se
// movieron tal cual a db/fases_limpieza.js; este require queda en el
// mismo lugar para no cambiar el orden de carga ni de ejecucion.
const { programarVerificaciones81, COLUMNAS_INSP_82, SQL_CONGELAR_MEDIDAS_82, limpiezaFase1Sqlite, limpiezaFase1SqlServer, limpiezaFase2Sqlite, limpiezaFase2SqlServer, RENOMBRES_102 } = require('./fases_limpieza');

module.exports = {
  AREAS_NUEVAS_111, catalogoPrefijos_116, BORRAR_ISO_115, CLAVE_UMBRAL_110, COLUMNAS_INSP_82, CORRECCIONES_GARANTIAS_115, DB_PATH, ORIGEN_HISTORICO_115, PENDIENTES_67, PERMISOS_BOT_DISPONIBLES, PERMISOS_DISPONIBLES, PERMISOS_VALORES_78, PRUEBAS_112, REF_PENDIENTE_112, RENOMBRAR_ISO_115, RENOMBRES_102, ROLES_POR_DEFECTO, SALT_ROUNDS, SQL_CONGELAR_MEDIDAS_82, TABLAS_BORRAR_109, TABLAS_BORRAR_110, TABLAS_CON_MAESTRO_102, TABLAS_CON_REFERENCIA_66, VACIAR_CAJA_ROJA_115, VACIAR_GARANTIAS_115, VACIAR_NOVEDADES_115, agregarPendientes67, ahoraISO, bcrypt, claveReferencia66, completarSnc69, configWhatsapp, crearTablaLotes_113, detalle109, detalle110, detalle111, eliminarRolesInspectorOperario94, enlacesPorId_111, enlazarLotes_114, esHashBcrypt, fs, getDb, importarCsvMetrologia, ligarMaestro66, limpiarReferencias66, limpiezaFase1SqlServer, limpiezaFase1Sqlite, limpiezaFase2SqlServer, limpiezaFase2Sqlite, limpiezaPruebas_112, migrarContrasenasAntiguas, motorBd, normalizarFechaReporte, open, organizarBaseFase1_109, organizarBaseFase2_110, pasarPermisoMaestro109, path, permisoEliminarInspecciones101EsNuevo, permisoFotoOrganizacion99EsNuevo, permisoMuestrearValores97EsNuevo, permisoVerObservacion89EsNuevo, permisoVerTodasNovedades93EsNuevo, permisosValores78SonNuevos, programarVerificaciones81, recargarPermisos, renombrarReferenciasErp102, repartirPermisoEliminarInspecciones101, repartirPermisoFotoOrganizacion99, repartirPermisoMuestrearValores97, repartirPermisoVerObservacion89, repartirPermisoVerTodasNovedades93, repartirPermisosValores78, revisionLotes_115, sembrarMaestro, setDb, sqlite3,
};
