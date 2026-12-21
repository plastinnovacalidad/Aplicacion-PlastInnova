// ======================== MIGRACIONES SQLITE (DIVISIÓN PASO 2, 19/12/2026) ========================
//
// inicializarBaseDatos() movida tal cual desde db/init.js sin cambiar lógica.
// Es la función que usa la app al arrancar: si MOTOR_BD=sqlserver delega en
// inicializarSqlServer() (db/migraciones_sqlserver.js); si no, trabaja SQLite.
// Los ayudantes/constantes compartidos se importan de db/init_helpers.js.

const {
  COLUMNAS_INSP_82, DB_PATH, PERMISOS_BOT_DISPONIBLES, PERMISOS_DISPONIBLES, ROLES_POR_DEFECTO, SALT_ROUNDS, SQL_CONGELAR_MEDIDAS_82, agregarPendientes67, ahoraISO, bcrypt, completarSnc69, configWhatsapp, crearTablaLotes_113, eliminarRolesInspectorOperario94, enlacesPorId_111, enlazarLotes_114, fs, importarCsvMetrologia, limpiarReferencias66, limpiezaFase1Sqlite, limpiezaFase2Sqlite, limpiezaPruebas_112, migrarContrasenasAntiguas, motorBd, open, organizarBaseFase1_109, organizarBaseFase2_110, path, permisoEliminarInspecciones101EsNuevo, permisoFotoOrganizacion99EsNuevo, permisoMuestrearValores97EsNuevo, permisoVerObservacion89EsNuevo, permisoVerTodasNovedades93EsNuevo, permisosValores78SonNuevos, programarVerificaciones81, recargarPermisos, renombrarReferenciasErp102, repartirPermisoEliminarInspecciones101, repartirPermisoFotoOrganizacion99, repartirPermisoMuestrearValores97, repartirPermisoVerObservacion89, repartirPermisoVerTodasNovedades93, repartirPermisosValores78, revisionLotes_115, catalogoPrefijos_116, sembrarMaestro, setDb, sqlite3,
} = require('./init_helpers');
const { inicializarSqlServer } = require('./migraciones_sqlserver');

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

  // MIGRACIÓN #109 (18/12/2026, organización de la base, Fase 1): ya no hay
  // tabla de marcas (modulos_eliminados). Se quitó el código viejo del
  // arranque que creaba o borraba las tablas de los módulos retirados
  // (Reportes #25-#48 y #63, Producción por Fábrica #20-#22, #44 y #79, y
  // la tabla iso_referencias #41, #58 y #92): esas tablas ya no existen y
  // una base nueva nace sin ellas.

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
       -- FASE 2 (auditoría 17/12/2026): fecha normalizada AAAA-MM-DD (MIGRACIÓN #107)
       fecha_reporte_iso TEXT,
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
     -- referencias_pt se borró en la MIGRACIÓN #110: el tipo de circuito y la
     -- línea base viven en maestro_items.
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
     -- Las referencias de Muestreo viven en la tabla única maestro_items
     -- (MIGRACIÓN #92). Desde la MIGRACIÓN #109 no hay iso_revisiones.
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
     CREATE TABLE IF NOT EXISTS iso_lotes (
       id_lote TEXT PRIMARY KEY,
       referencia TEXT NOT NULL,
       modulo TEXT NOT NULL CHECK(modulo IN ('Recepcion','Produccion')),
       cantidad_total INTEGER NOT NULL,
       metodo_en_proceso TEXT,
       fecha_creacion TEXT DEFAULT (datetime('now','localtime')),
       estado_final TEXT DEFAULT 'Pendiente' CHECK(estado_final IN ('Pendiente','Aceptado','Aceptado_con_obs','Rechazado','Cerrado_sin_auditoria','Reclasificado','Reparacion')),
       plan_actual TEXT DEFAULT 'Normal',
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
  const nuevo101 = await permisoEliminarInspecciones101EsNuevo(db);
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
  // MIGRACIÓN #101: ver repartirPermisoEliminarInspecciones101() más arriba.
  if (nuevo101) await repartirPermisoEliminarInspecciones101(db, true);
  // MIGRACIÓN #94: ver eliminarRolesInspectorOperario94() más arriba.
  await eliminarRolesInspectorOperario94(db, true);
  // MIGRACIÓN #102: ver renombrarReferenciasErp102() más arriba.
  await renombrarReferenciasErp102(db, true);
  // FASE 1 (auditoría 17/12/2026): limpieza de datos, MIGRACIONES #103-#106.
  await limpiezaFase1Sqlite(db);
  // MIGRACIÓN #109: ver organizarBaseFase1_109() más arriba.
  await organizarBaseFase1_109(db, true);
  // MIGRACIÓN #110: ver organizarBaseFase2_110() más arriba.
  await organizarBaseFase2_110(db, true);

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

      // 19/12/2026: en una base nueva las tablas viejas de historial no
      // existen; se copia solo de las que haya (antes fallaba con un aviso).
      const existeTablaVieja = async (t) => !!(await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name = ?", [t]));
      const histSmd = !(await existeTablaVieja('seguimiento_cambios')) ? [] : await db.all(`
        SELECT s.tipo_cambio, s.cambio, s.motivo, s.hecho_por, s.fecha_cambio, r.codigo_base
        FROM seguimiento_cambios s LEFT JOIN referencias r ON s.referencia_id = r.id
      `);
      for (const h of histSmd) {
        await db.run(
          `INSERT INTO registro_cambios (modulo, entidad, entidad_id, accion, detalle, hecho_por, fecha) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ['Circuitos SMD', 'referencias', h.codigo_base || null, mapearAccion(h.tipo_cambio), h.motivo || h.cambio, h.hecho_por, normalizarFecha(h.fecha_cambio)]
        );
      }

      const histMoldes = !(await existeTablaVieja('moldes_seguimiento_cambios')) ? [] : await db.all(`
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

      const histPlanes = !(await existeTablaVieja('iso_historial_planes')) ? [] : await db.all(`SELECT referencia, plan_anterior, plan_nuevo, justificacion, analista, fecha_cambio FROM iso_historial_planes`);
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
    // Paridad con SQL Server (MIGRACIÓN #117, 19/12/2026): índices por
    // referencia y tipo_circuito para joins/búsquedas por igualdad.
    await db.exec('CREATE INDEX IF NOT EXISTS idx_garantias_referencia ON garantias(referencia)');
    await db.exec('CREATE INDEX IF NOT EXISTS idx_garantias_tipo_circuito ON garantias(tipo_circuito)');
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
  // FASE 2 (auditoría 17/12/2026): antes esta migración releía en cada
  // arranque todas las garantías creadas después del Excel (más de 800) para
  // recalcularles el tipo. Esa pasada ya se hizo en la base real; en cada
  // arranque solo se revisan las que siguen con el tipo vacío; las nuevas ya
  // nacen con el tipo resuelto al crearlas (data/garantias.js e importador).
  // MIGRACIÓN #109: se quitó la marca 'migracion55_post_excel' (ya no existe
  // la tabla modulos_eliminados).
  try {
    const { resolverTipoCircuito, cargarDatosTipoCircuito } = require('../data/garantias');
    const revisar = await db.all(
      "SELECT id, referencia, tipo_circuito FROM garantias WHERE tipo_circuito IS NULL OR TRIM(tipo_circuito) = ''");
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
    await db.run("INSERT OR IGNORE INTO iso_planes_muestreo (producto, nivel_inspeccion, nca_mayores, nca_menores, nca_criticos) VALUES ('General', 'II', 1.0, 2.5, 0)");
    await db.run(`UPDATE iso_planes_muestreo SET nivel_inspeccion = 'II', nca_criticos = 0, nca_mayores = 1.0, nca_menores = 2.5
                  WHERE nca_criticos = 0.5 AND nca_mayores = 2 AND nca_menores = 5`);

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
  // toda la SNC (columna snc.tratamiento). La tabla vieja snc_tratamientos
  // se borró en la MIGRACIÓN #109.
  try {
    const colsSnc = (await db.all('PRAGMA table_info(snc)')).map(c => c.name);
    if (colsSnc.length && !colsSnc.includes('tratamiento')) {
      await db.exec('ALTER TABLE snc ADD COLUMN tratamiento TEXT');
      console.log('➕ Columna tratamiento agregada a snc (MIGRACIÓN #62)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando el tratamiento único a snc (MIGRACIÓN #62):', e.message);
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
  //   - (La tabla metrologia_cargas que se creaba aquí se borró en la
  //     MIGRACIÓN #109: los CSV viejos ya no se leen porque hay referencias.)
  // Solo agrega columnas: no borra nada.
  try {
    const colsMed = (await db.all('PRAGMA table_info(moldes_medidas_detalle)')).map(c => c.name);
    if (colsMed.length) {
      for (const [col, tipo] of COLUMNAS_INSP_82) {
        if (!colsMed.includes(col)) await db.exec(`ALTER TABLE moldes_medidas_detalle ADD COLUMN ${col} ${tipo};`);
      }
      const congeladas = await db.run(SQL_CONGELAR_MEDIDAS_82);
      if (congeladas && congeladas.changes) console.log(`🧊 Metrología: ${congeladas.changes} medida(s) de inspección guardaron su cota (MIGRACIÓN #82).`);
    }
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

  // MIGRACIÓN #92 (09/12/2026): columnas de Muestreo en la tabla única
  // (plan de muestreo, tipo de inspección y estado en Muestreo). La unión
  // con la vieja iso_referencias ya se hizo; desde la MIGRACIÓN #109 aquí
  // solo queda asegurar las columnas (una base nueva nace sin ellas).
  try {
    const colsMaestro92 = (await db.all('PRAGMA table_info(maestro_items)')).map(c => c.name);
    if (colsMaestro92.length) {
      if (!colsMaestro92.includes('plan_muestreo')) await db.exec("ALTER TABLE maestro_items ADD COLUMN plan_muestreo TEXT DEFAULT 'General'");
      if (!colsMaestro92.includes('tipo_inspeccion')) await db.exec("ALTER TABLE maestro_items ADD COLUMN tipo_inspeccion TEXT DEFAULT 'Normal'");
      if (!colsMaestro92.includes('muestreo_estado')) await db.exec("ALTER TABLE maestro_items ADD COLUMN muestreo_estado TEXT DEFAULT 'Activo'");
      // MIGRACIÓN #110: tipo de circuito y línea base (antes en referencias_pt).
      if (!colsMaestro92.includes('tipo_circuito')) await db.exec('ALTER TABLE maestro_items ADD COLUMN tipo_circuito TEXT');
      if (!colsMaestro92.includes('linea_base')) await db.exec('ALTER TABLE maestro_items ADD COLUMN linea_base TEXT');
    }
    // 18/12/2026: enlace con la tabla única (maestro_id) en las tablas que lo
    // usan. En la base real lo agregó la MIGRACIÓN #66, que no corre en una
    // base nueva; aquí se asegura con la misma columna e índice.
    if (colsMaestro92.length) {
      for (const tabla of ['garantias', 'referencias', 'moldes_referencias', 'caja_roja_registros', 'liberaciones_productos', 'snc']) {
        const colsT = (await db.all(`PRAGMA table_info(${tabla})`)).map(c => c.name);
        if (colsT.length && !colsT.includes('maestro_id')) {
          await db.exec(`ALTER TABLE ${tabla} ADD COLUMN maestro_id INTEGER REFERENCES maestro_items(id)`);
          await db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_maestro ON ${tabla}(maestro_id)`);
        }
      }
    }
    // MIGRACIÓN #110: causal de la garantía enlazada al catálogo de defectos.
    const colsGar110 = (await db.all('PRAGMA table_info(garantias)')).map(c => c.name);
    if (colsGar110.length && !colsGar110.includes('problema_id')) {
      await db.exec('ALTER TABLE garantias ADD COLUMN problema_id INTEGER REFERENCES iso_tipificacion_defectos(id)');
    }
  } catch (e) {
    console.error('⚠️ Error agregando las columnas de Muestreo a la tabla única (MIGRACIÓN #92):', e.message);
  }

  // MIGRACIÓN #96 (14/12/2026, pedido por Julio): Tablero de calidad — mapa
  // de flujo de rechazos. Tabla editable de prefijos del motivo -> área
  // origen y color (tablero_calidad_prefijos). El umbral de "Otros" vive en
  // tablero_calidad_metas desde la MIGRACIÓN #110. Solo crea tablas; la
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

  // MIGRACIÓN #100 (16/12/2026, pedido por Julio): Novedades de planta se ven
  // por rol. Se guarda el rol de quien reporta al crear la novedad; los
  // reportes viejos se completan con el rol actual de quien los reportó. Así
  // cada persona ve lo suyo y lo de sus compañeros de rol.
  try {
    const colsM100 = await db.all('PRAGMA table_info(novedades)');
    if (!colsM100.map(c => c.name).includes('reportado_por_rol')) {
      await db.run('ALTER TABLE novedades ADD COLUMN reportado_por_rol INTEGER');
      await db.run(`UPDATE novedades SET reportado_por_rol = (
        SELECT u.rol_id FROM usuarios u WHERE u.id = novedades.reportado_por
      ) WHERE reportado_por_rol IS NULL`);
      console.log('➕ Columna reportado_por_rol agregada a novedades (MIGRACIÓN #100)');
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #100 del rol en Novedades de planta:', e.message);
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
  // FASE 2 (auditoría 17/12/2026): #107 fecha_reporte_iso, #108 fechas de
  // auditoría uniformes y estadísticas (ANALYZE la primera vez).
  await limpiezaFase2Sqlite(db);
  // MIGRACIÓN #111: ver enlacesPorId_111() más arriba (al final: todas las
  // tablas ya existen).
  await enlacesPorId_111(db, true);
  // MIGRACIÓN #112: ver limpiezaPruebas_112() más arriba.
  await limpiezaPruebas_112(db, true);
  // MIGRACIÓN #113: ver crearTablaLotes_113() más arriba.
  await crearTablaLotes_113(db, true);
  // MIGRACIÓN #114: ver enlazarLotes_114() más arriba.
  await enlazarLotes_114(db, true);
  // MIGRACIÓN #115: ver revisionLotes_115() más arriba.
  await revisionLotes_115(db, true);
  // MIGRACIÓN #116: ver catalogoPrefijos_116() en db/init_helpers.js.
  await catalogoPrefijos_116(db, true);
  try {
    await db.run('PRAGMA optimize');
  } catch (e) {
    console.error('⚠️ Error en PRAGMA optimize:', e.message);
  }
  await recargarPermisos();
  console.log('✅ Base de datos lista.');

  return db;
}

module.exports = { inicializarBaseDatos };
