// ======================== MIGRACIONES SQL SERVER (DIVISIÓN PASO 2, 19/12/2026) ========================
//
// inicializarSqlServer() movida tal cual desde db/init.js sin cambiar lógica.
// Los ayudantes/constantes compartidos se importan de db/init_helpers.js.

const {
  COLUMNAS_INSP_82, PERMISOS_DISPONIBLES, ROLES_POR_DEFECTO, SALT_ROUNDS, SQL_CONGELAR_MEDIDAS_82, TABLAS_CON_REFERENCIA_66, agregarPendientes67, ahoraISO, bcrypt, completarSnc69, crearTablaLotes_113, eliminarRolesInspectorOperario94, enlacesPorId_111, enlazarLotes_114, importarCsvMetrologia, ligarMaestro66, limpiezaFase1SqlServer, limpiezaFase2SqlServer, limpiezaPruebas_112, migrarContrasenasAntiguas, organizarBaseFase1_109, organizarBaseFase2_110, permisoEliminarInspecciones101EsNuevo, permisoFotoOrganizacion99EsNuevo, permisoMuestrearValores97EsNuevo, permisoVerObservacion89EsNuevo, permisoVerTodasNovedades93EsNuevo, permisosValores78SonNuevos, programarVerificaciones81, recargarPermisos, renombrarReferenciasErp102, repartirPermisoEliminarInspecciones101, repartirPermisoFotoOrganizacion99, repartirPermisoMuestrearValores97, repartirPermisoVerObservacion89, repartirPermisoVerTodasNovedades93, repartirPermisosValores78, revisionLotes_115, catalogoPrefijos_116, sembrarMaestro, setDb,
} = require('./init_helpers');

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
  // borran más abajo). Con la #79 tampoco cuentan las 5 de Producción por
  // Fábrica: quedan las 36 que crea db/sqlserver/01_crear_tablas.sql (las
  // demás las crean las migraciones de abajo). Corregido el 16/12/2026:
  // antes pedía 40 y frenaba una base recién creada con el script 01.
  const TABLAS_REPORTES_SQLSERVER = ['problemas_adjuntos', 'medidas', 'causas_raiz', 'problemas', 'reportes_adjuntos', 'reportes_destinos', 'reportes', 'trazabilidad_medidas', 'trazabilidad_causas', 'trazabilidad_problemas', 'trazabilidad_catalogo_medidas', 'trazabilidad_catalogo_causas'];
  // MIGRACIÓN #79: tampoco cuentan las de Producción por Fábrica (se borran más abajo).
  const TABLAS_PRODUCCION_SQLSERVER = ['rechazos_produccion', 'entregas_produccion', 'lotes', 'lotes_produccion', 'sincronizacion_estado'];
  const tablas = await db.get(`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID('calidad') AND name NOT IN (${[...TABLAS_REPORTES_SQLSERVER, ...TABLAS_PRODUCCION_SQLSERVER].map(t => `'${t}'`).join(', ')})`);
  if (!tablas || tablas.n < 36) {
    throw new Error(`En SQL Server el esquema "calidad" tiene ${tablas ? tablas.n : 0} de 36 tablas. Ejecuta db/sqlserver/01_crear_tablas.sql y la migración de datos.`);
  }

  // MIGRACIÓN #51 en SQL Server (16/12/2026, revisión de la migración con
  // Julio): Valores y Cableado por tipo de circuito (Color 2, Stop y
  // Direccional). Hasta hoy solo existía en SQLite (ver inicializarBaseDatos):
  // sin esto, en SQL Server no se guardaban las variantes. Mismas columnas
  // y misma llave única que la versión SQLite (la usa el ON CONFLICT de
  // data/valoresCableado.js, que el adaptador convierte en MERGE).
  try {
    await db.exec(`
      IF COL_LENGTH('calidad.elec_config_cableado', 'tipo_circuito') IS NULL
        ALTER TABLE calidad.elec_config_cableado ADD tipo_circuito NVARCHAR(20) NULL CONSTRAINT DF_elec_config_cableado_tipo_circuito DEFAULT ('normal');
      IF OBJECT_ID('calidad.elec_valores_variante', 'U') IS NULL
      BEGIN
        CREATE TABLE calidad.elec_valores_variante (
          id INT IDENTITY(1,1) PRIMARY KEY,
          version_id INT NOT NULL,
          variante NVARCHAR(20) NOT NULL CONSTRAINT CK_elec_valores_variante_variante CHECK (variante IN ('color2', 'stop', 'direccional')),
          prueba NVARCHAR(20) NOT NULL CONSTRAINT CK_elec_valores_variante_prueba CHECK (prueba IN ('revision', 'minimo', 'maximo')),
          funcion NVARCHAR(10) NOT NULL CONSTRAINT CK_elec_valores_variante_funcion CHECK (funcion IN ('bajas', 'altas')),
          amperaje NVARCHAR(100) NULL,
          potencia NVARCHAR(100) NULL,
          CONSTRAINT UQ_elec_valores_variante UNIQUE (version_id, variante, prueba, funcion)
        );
      END
    `);
  } catch (e) {
    console.error('⚠️ Error preparando tipo de circuito en Valores y Cableado en SQL Server (MIGRACIÓN #51):', e.message);
  }
  // La relación con versiones va aparte: si no se pudiera crear, la tabla
  // igual queda lista para guardar.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.FK_elec_valores_variante_version', 'F') IS NULL AND OBJECT_ID('calidad.Versiones', 'U') IS NOT NULL
        ALTER TABLE calidad.elec_valores_variante ADD CONSTRAINT FK_elec_valores_variante_version FOREIGN KEY (version_id) REFERENCES calidad.Versiones(id) ON DELETE CASCADE;
    `);
  } catch (e) {
    console.error('⚠️ No se pudo crear la relación de elec_valores_variante con versiones en SQL Server (MIGRACIÓN #51):', e.message);
  }

  // MIGRACIÓN #52 en SQL Server (16/12/2026, revisión de la migración con
  // Julio): se quita elec_fotos_cableado.url_foto (links viejos de Google
  // Drive), igual que en SQLite (ver inicializarBaseDatos). En la base de
  // ensayo era obligatoria y la copia de datos no podía cargar la tabla.
  // Primero se quitan su valor por defecto y sus restricciones CHECK.
  try {
    await db.exec(`
      IF COL_LENGTH('calidad.elec_fotos_cableado', 'url_foto') IS NOT NULL
      BEGIN
        DECLARE @sql NVARCHAR(MAX) = N'';
        SELECT @sql = @sql + N'ALTER TABLE calidad.elec_fotos_cableado DROP CONSTRAINT ' + QUOTENAME(dc.name) + N'; '
          FROM sys.default_constraints dc
          JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
         WHERE dc.parent_object_id = OBJECT_ID('calidad.elec_fotos_cableado') AND c.name = 'url_foto';
        SELECT @sql = @sql + N'ALTER TABLE calidad.elec_fotos_cableado DROP CONSTRAINT ' + QUOTENAME(cc.name) + N'; '
          FROM sys.check_constraints cc
          JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID('calidad.elec_fotos_cableado') AND c.name = 'url_foto';
        SELECT @sql = @sql + N'DROP INDEX ' + QUOTENAME(i.name) + N' ON calidad.elec_fotos_cableado; '
          FROM sys.indexes i
          JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
          JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE i.object_id = OBJECT_ID('calidad.elec_fotos_cableado') AND c.name = 'url_foto'
           AND i.is_primary_key = 0 AND i.is_unique_constraint = 0;
        EXEC sp_executesql @sql;
        ALTER TABLE calidad.elec_fotos_cableado DROP COLUMN url_foto;
        PRINT 'url_foto quitada';
      END
    `);
  } catch (e) {
    console.error('⚠️ Error quitando url_foto de elec_fotos_cableado en SQL Server (MIGRACIÓN #52):', e.message);
  }

  // 21/12/2026: se quita la relación whatsapp_registros.telefono ->
  // whatsapp_numeros (venía de 02_relaciones.sql; en SQLite nunca existió).
  // El bot guarda a veces el identificador interno de WhatsApp (no el número)
  // y SQL Server rechazaba la entrada, lo que tumbaba la app.
  try {
    await db.exec(`
      IF OBJECT_ID('calidad.FK_whatsapp_registros_telefono', 'F') IS NOT NULL
        ALTER TABLE calidad.whatsapp_registros DROP CONSTRAINT FK_whatsapp_registros_telefono;
    `);
  } catch (e) {
    console.error('⚠️ Error quitando FK_whatsapp_registros_telefono en SQL Server:', e.message);
  }

  // Índices de Valores y Cableado en SQL Server (17/12/2026, revisión de la
  // migración con Julio): la lista de Valores y Cableado tardaba 25 s porque
  // SQL Server unía las tablas con un método que espera una reserva de
  // memoria. Con índices en las columnas de unión puede buscar directo. Solo
  // crea el índice si la columna no es ya la primera de algún índice (las
  // UNIQUE(version_id) del script 01 ya cuentan). En SQLite no aplica.
  try {
    const INDICES_VALORES = [
      ['Versiones', 'referencia_id'],
      ['elec_mediciones', 'version_id'],
      ['elec_rangos_revision', 'version_id'],
      ['elec_config_cableado', 'version_id'],
      ['elec_valores_variante', 'version_id'],
    ];
    for (const [t, col] of INDICES_VALORES) {
      await db.exec(`
        IF OBJECT_ID('calidad.${t}', 'U') IS NOT NULL
          AND COL_LENGTH('calidad.${t}', '${col}') IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM sys.index_columns ic
              JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
             WHERE ic.object_id = OBJECT_ID('calidad.${t}') AND ic.key_ordinal = 1 AND c.name = '${col}')
          CREATE INDEX idx_${t}_${col} ON calidad.${t}(${col});
      `);
    }
  } catch (e) {
    console.error('⚠️ Error creando índices de Valores y Cableado en SQL Server:', e.message);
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
  } catch (e) {
    console.error('⚠️ Error preparando Muestreos ISO 2859 con la norma en SQL Server (MIGRACIÓN #58):', e.message);
  }
  // Columnas de la norma en iso_muestreos: paso aparte (16/12/2026) para que
  // se creen aunque lo de arriba falle (antes, un error previo las dejaba sin
  // crear y la copia de datos no podía cargar iso_muestreos).
  try {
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
    console.error('⚠️ Error agregando las columnas de la norma a iso_muestreos en SQL Server (MIGRACIÓN #58):', e.message);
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

  // MIGRACIÓN #117 (19/12/2026, auditoría de opcionales): relaciones e
  // índices que faltaban en SQL Server. En SQLite las tablas de
  // TABLAS_CON_REFERENCIA_66 tienen FK e índice por maestro_id; en SQL Server
  // solo se habían agregado las columnas. Aquí se crean las FK y los índices
  // que falten (idempotente, sin tocar datos) y se avisa si hay huérfanos.
  // También se agregan índices en garantias(referencia) y
  // garantias(tipo_circuito) para joins/búsquedas por igualdad.
  try {
    const TABLAS_MAESTRO_117 = [
      ['garantias', 'idx_garantias_maestro', 'FK_garantias_maestro_id'],
      ['Referencias', 'idx_referencias_maestro', 'FK_Referencias_maestro_id'],
      ['moldes_referencias', 'idx_moldes_referencias_maestro', 'FK_moldes_referencias_maestro_id'],
      ['caja_roja_registros', 'idx_caja_roja_registros_maestro', 'FK_caja_roja_registros_maestro_id'],
      ['liberaciones_productos', 'idx_liberaciones_productos_maestro', 'FK_liberaciones_productos_maestro_id'],
      ['snc', 'idx_snc_maestro', 'FK_snc_maestro_id'],
    ];
    for (const [tabla, idxNombre, fkNombre] of TABLAS_MAESTRO_117) {
      const obj = await db.get(`SELECT OBJECT_ID('calidad.${tabla}', 'U') AS id`);
      if (!obj || obj.id == null) continue;
      const col = await db.get(`SELECT COL_LENGTH('calidad.${tabla}', 'maestro_id') AS largo`);
      if (!col || col.largo == null) continue;

      const fk = await db.get(`
        SELECT fk.name
          FROM sys.foreign_keys fk
          JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
          JOIN sys.columns c ON c.object_id = fkc.parent_object_id AND c.column_id = fkc.parent_column_id
         WHERE fk.parent_object_id = OBJECT_ID('calidad.${tabla}')
           AND fk.referenced_object_id = OBJECT_ID('calidad.maestro_items')
           AND c.name = 'maestro_id'`);
      if (!fk) {
        const huerfanos = await db.get(`
          SELECT COUNT(*) AS n
            FROM calidad.${tabla} t
           WHERE t.maestro_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM calidad.maestro_items m WHERE m.id = t.maestro_id)`);
        if (huerfanos && Number(huerfanos.n) > 0) {
          console.error(`⚠️ No se crea ${fkNombre}: ${huerfanos.n} fila(s) de ${tabla} apuntan a maestro_items inexistente.`);
        } else {
          await db.exec(`
            ALTER TABLE calidad.${tabla} WITH CHECK
              ADD CONSTRAINT ${fkNombre} FOREIGN KEY (maestro_id)
              REFERENCES calidad.maestro_items(id);`);
        }
      }

      const idx = await db.get(`
        SELECT 1 AS si
          FROM sys.indexes i
          JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
          JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE i.object_id = OBJECT_ID('calidad.${tabla}')
           AND ic.key_ordinal = 1 AND c.name = 'maestro_id'`);
      if (!idx) {
        await db.exec(`CREATE INDEX ${idxNombre} ON calidad.${tabla}(maestro_id);`);
      }
    }

    for (const [columna, idxNombre] of [
      ['referencia', 'idx_garantias_referencia'],
      ['tipo_circuito', 'idx_garantias_tipo_circuito'],
    ]) {
      await db.exec(`
        IF OBJECT_ID('calidad.garantias', 'U') IS NOT NULL
           AND COL_LENGTH('calidad.garantias', '${columna}') IS NOT NULL
           AND NOT EXISTS (
             SELECT 1
               FROM sys.indexes i
               JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
               JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
              WHERE i.object_id = OBJECT_ID('calidad.garantias')
                AND ic.key_ordinal = 1 AND c.name = '${columna}')
          CREATE INDEX ${idxNombre} ON calidad.garantias(${columna});`);
    }
  } catch (e) {
    console.error('⚠️ Error creando FKs/índices de la auditoría en SQL Server (MIGRACIÓN #117):', e.message);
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

  // MIGRACIÓN #100 en SQL Server (ver la versión SQLite): rol de quien
  // reportó la novedad de planta.
  try {
    const t100 = await db.get("SELECT OBJECT_ID('calidad.novedades', 'U') AS id");
    if (t100 && t100.id != null) {
      const c100 = await db.get("SELECT COL_LENGTH('calidad.novedades', 'reportado_por_rol') AS largo");
      if (!c100 || c100.largo == null) {
        await db.exec('ALTER TABLE calidad.novedades ADD reportado_por_rol INT NULL;');
        await db.exec(`UPDATE n SET n.reportado_por_rol = (
          SELECT u.rol_id FROM calidad.usuarios u WHERE u.id = n.reportado_por
        ) FROM calidad.novedades AS n WHERE n.reportado_por_rol IS NULL;`);
        console.log('➕ Columna reportado_por_rol agregada a novedades en SQL Server (MIGRACIÓN #100)');
      }
    }
  } catch (e) {
    console.error('⚠️ Error en la MIGRACIÓN #100 del rol en Novedades de planta en SQL Server:', e.message);
  }

  const nuevos78 = await permisosValores78SonNuevos(db);
  const nuevo89 = await permisoVerObservacion89EsNuevo(db);
  const nuevo93 = await permisoVerTodasNovedades93EsNuevo(db);
  const nuevo97 = await permisoMuestrearValores97EsNuevo(db);
  const nuevo99 = await permisoFotoOrganizacion99EsNuevo(db);
  const nuevo101 = await permisoEliminarInspecciones101EsNuevo(db);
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
  // MIGRACIÓN #101: ver repartirPermisoEliminarInspecciones101() más arriba.
  if (nuevo101) await repartirPermisoEliminarInspecciones101(db, false);
  // MIGRACIÓN #94: ver eliminarRolesInspectorOperario94() más arriba.
  await eliminarRolesInspectorOperario94(db, false);
  // MIGRACIÓN #102: ver renombrarReferenciasErp102() más arriba.
  await renombrarReferenciasErp102(db, false);
  // FASE 1 (auditoría 17/12/2026): limpieza de datos, MIGRACIONES #103-#106.
  await limpiezaFase1SqlServer(db);
  // FASE 2 (auditoría 17/12/2026): datos y rendimiento, MIGRACIONES #107-#108.
  await limpiezaFase2SqlServer(db);
  // MIGRACIÓN #109: ver organizarBaseFase1_109() más arriba.
  await organizarBaseFase1_109(db, false);
  // MIGRACIÓN #110: ver organizarBaseFase2_110() más arriba.
  await organizarBaseFase2_110(db, false);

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
  // MIGRACIÓN #111: ver enlacesPorId_111() más arriba.
  await enlacesPorId_111(db, false);
  // MIGRACIÓN #112: ver limpiezaPruebas_112() más arriba.
  await limpiezaPruebas_112(db, false);
  // MIGRACIÓN #113: ver crearTablaLotes_113() más arriba.
  await crearTablaLotes_113(db, false);
  // MIGRACIÓN #114: ver enlazarLotes_114() más arriba.
  await enlazarLotes_114(db, false);
  // MIGRACIÓN #115: ver revisionLotes_115() más arriba.
  await revisionLotes_115(db, false);
  // MIGRACIÓN #116: ver catalogoPrefijos_116() en db/init_helpers.js.
  await catalogoPrefijos_116(db, false);
  await recargarPermisos();
  console.log('✅ Base de datos lista (SQL Server).');
  return db;
}

module.exports = { inicializarSqlServer };
