/* =====================================================================
   Plast Innova · Usuario de SOLO LECTURA para la consulta libre con IA (M11)
   17/12/2026

   Qué hace: crea el usuario calidad_ia y le da permiso de LEER solo las
   tablas que la IA puede consultar (las mismas de TABLAS_PERMITIDAS en
   data/consultaLibreIA.js). No puede ver usuarios, contraseñas, roles ni
   teléfonos, ni escribir, borrar o crear nada.

   Cómo usarlo:
     1. Abre este archivo en Management Studio, conectado como administrador.
     2. Cambia la contraseña de la línea CREATE LOGIN (entre comillas) por
        una tuya. No la escribas en ningún otro lado salvo en el .env.
     3. Arriba, en la lista de bases, deja la base de la app (ensayo_calidad
        para la prueba). Presiona F5.
     4. En el .env de la app agrega:
          MSSQL_IA_USER=calidad_ia
          MSSQL_IA_PASSWORD=la contraseña que pusiste
   Se puede correr más de una vez: lo que ya existe no se vuelve a crear.
   ===================================================================== */
SET NOCOUNT ON;

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'calidad_ia')
    CREATE LOGIN calidad_ia WITH PASSWORD = N'CAMBIA_ESTA_CONTRASENA', CHECK_POLICY = ON, DEFAULT_DATABASE = [master];

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'calidad_ia')
    CREATE USER calidad_ia FOR LOGIN calidad_ia WITH DEFAULT_SCHEMA = calidad;

DECLARE @tablas TABLE (nombre SYSNAME);
INSERT INTO @tablas (nombre) VALUES
  (N'garantias'),
  (N'iso_areas'), (N'iso_lotes'), (N'iso_muestreos'), (N'iso_defectos_encontrados'),
  (N'iso_planes_muestreo'), (N'maestro_items'), (N'iso_tipificacion_defectos'),
  (N'moldes_referencias'), (N'moldes_versiones'), (N'moldes_cotas'), (N'moldes_inspecciones'), (N'moldes_medidas_detalle'),
  (N'elec_config_cableado'), (N'elec_fotos_cableado'), (N'elec_mediciones'), (N'elec_rangos_revision'),
  (N'clientes'), (N'Referencias'), (N'Versiones'), (N'observaciones'), (N'recomendaciones'),
  (N'registro_cambios'), (N'whatsapp_registros'),
  (N'produccion_lotes'), (N'produccion_lotes_registros');

DECLARE @t SYSNAME, @sql NVARCHAR(400), @n INT = 0;
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT nombre FROM @tablas WHERE OBJECT_ID(N'calidad.' + QUOTENAME(nombre), 'U') IS NOT NULL;
OPEN c;
FETCH NEXT FROM c INTO @t;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @sql = N'GRANT SELECT ON calidad.' + QUOTENAME(@t) + N' TO calidad_ia;';
  EXEC sp_executesql @sql;
  SET @n += 1;
  FETCH NEXT FROM c INTO @t;
END
CLOSE c; DEALLOCATE c;

PRINT CONCAT(N'Listo: calidad_ia puede leer ', @n, N' tablas (y nada más).');
