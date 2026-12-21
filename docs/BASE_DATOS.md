# Base de datos — Mapa, Fases 1-3 y decisiones pendientes

**Fecha:** 19/12/2026 (actualizado 21/12/2026)
**Alcance de este documento:** auditoría de la base de datos (Fase 1: limpieza,
Fase 2: datos y rendimiento, Fase 3: organización). La Fase 2 se aplicó y
probó en la copia de prueba del puerto 3002 (SQL Server `ensayo_calidad`).
La app viva del puerto 3001 (SQLite) se reinició la mañana del 18/12/2026
(proceso `npm start` de las 08:16) y aplicó la Fase 2 en su arranque normal;
ese mismo día se probaron en 3002 la división de `init.js`, M-2 y B-2
(§7-§8), cuyos cambios de código aplicarán en la viva en su próximo reinicio.
Este documento no autoriza por sí solo ningún borrado adicional: la limpieza
de respaldos aplicada quedó registrada en §5.

---

## 1. Motores y dónde vive cada cosa

| Entorno | Puerto | Motor | Base | Arranque |
|---|---|---|---|---|
| Viva (producción) | 3001 | SQLite | `db/base_datos.db` (8,6 MB, WAL) | `iniciar_app.cmd` (`MOTOR_BD=sqlite`) |
| Prueba | 3002 | SQL Server local | base `ensayo_calidad`, esquema `calidad` | `iniciar_prueba_sqlserver.cmd` (`MOTOR_BD=sqlserver`, `SIN_WHATSAPP=1`, `SIN_TAREAS_AUTOMATICAS=1`) |

- La elección del motor es `motorBd()`/`esSqlServer()` en `db/connection.js`
  (variable `MOTOR_BD` del `.env` o del entorno).
- En SQL Server, `db/sqlserver/adaptador.js` traduce `?`, fechas y tipos para
  que `data/` y `routes/` no cambien: las columnas `DATE` llegan a la app como
  texto `AAAA-MM-DD` y las `DATETIME2` como `AAAA-MM-DD HH:MM:SS` en hora local
  de Colombia.
- El esquema SQL Server de referencia es `db/sqlserver/01_crear_tablas.sql`
  (+ `02_relaciones.sql`); el cargador de datos es
  `db/sqlserver/migrar_a_sqlserver.js` (copia las columnas comunes a ambos
  motores).
- Las migraciones viven en `db/init.js` (más de 6.400 líneas): rama SQLite en
  `inicializarBaseDatos()` y rama SQL Server en `inicializarSqlServer()`.
  Regla del proyecto: **no se editan migraciones viejas; se agregan nuevas**.

## 2. Fase 1 (ya aplicada en ambos motores) — resumen

Migraciones #103-#106, funciones `limpiezaFase1Sqlite()` y
`limpiezaFase1SqlServer()` en `db/init.js`:

- **#103** `referencias_pt` deduplicada conservando el tipo de circuito válido
  (54.310 → 2.512 filas en SQLite; 2.483 en la copia SQL Server al momento de
  la migración).
- **#104** Tabla archivada `iso_referencias_antes_92` fuera de la base
  (respaldo en `db/respaldos/archivo/`) y llave foránea obsoleta eliminada.
- **#105** 30 fechas de garantías mal escritas corregidas (con registro en
  `registro_cambios`). Lista compartida en
  `scripts/corregir_fechas_garantias.js` (`CORRECCIONES`).
- **#106** 18 `whatsapp_registros` huérfanos: `area_id` a NULL conservando
  `area_nombre`.

## 3. Fase 2 (datos y rendimiento) — qué se hizo

Funciones `limpiezaFase2Sqlite()` y `limpiezaFase2SqlServer()` en
`db/init.js`, llamadas después de la Fase 1 en cada arranque. Son
idempotentes: un segundo arranque no repite cambios (verificado en 3002 el
18/12/2026).

### #107 — `garantias.fecha_reporte_iso`

- **Columna nueva** con la fecha de reporte normalizada `AAAA-MM-DD`:
  SQLite `TEXT`, SQL Server `DATE NULL`. El texto original sigue intacto en
  `fecha_reporte`.
- **Relleno:** se recalcula desde `fecha_reporte` donde no coincide (no solo
  los NULL), para que una corrección posterior no deje el valor viejo.
  Normalizador compartido `normalizarFechaReporte()` en `utils/fechas.js`:
  acepta `AAAA-MM-DD` (con o sin hora) y `D/M/AAAA`, valida la fecha real de
  calendario y descarta años < 2020 (mal escritos). Lo que no se puede leer
  queda en NULL y los consumidores usan su respaldo anterior.
- **Índice** `idx_garantias_fecha_reporte_iso` en ambos motores.
- **Escrituras nuevas ya la llenan:** `crearGarantia()` en
  `data/garantias.js` y el importador de la app de Garantías en
  `utils/importarGarantiasApp.js`. El script
  `scripts/corregir_fechas_garantias.js` también la mantiene al día cuando
  corrige `fecha_reporte`. (`actualizarGarantia()` no toca `fecha_reporte`,
  por eso no necesitó cambio.)
- **Consumidores adaptados** (prefieren la columna y conservan el respaldo):
  `data/calidad.js` (`obtenerTendencias`), `utils/tableroCalidad.js`
  (`filtrarGarantias`), `data/tableroCalidadGarantias.js` (`listarAprobadas`),
  `utils/csvGarantias.js` (`generarCsv`), `utils/reporteGarantias.js`
  (`armarFilas`) y `Public/dashboard_garantias.html` (agrupa por año/mes con
  la fecha normalizada, muestra el texto original).
- **Resultado en 3002 (SQL Server):** 4.253/4.253 garantías con
  `fecha_reporte_iso` (= `fecha_reporte`, 0 sin coincidir), índice creado.
  En la copia SQLite de prueba: 4.226 llenadas y 7 en NULL (las de
  `0004-04-23` previas a la corrección #105; en la base viva, ya corregidas
  en Fase 1, se llenarán al reiniciar).
- **Reversión en SQL Server:** `ALTER TABLE calidad.garantias DROP COLUMN
  fecha_reporte_iso;` (el índice cae con la columna). Respaldo previo en
  `db/respaldos/sqlserver_fase2_2026-12-18-12-36-59/`.

### #108 — `registro_cambios.fecha` uniforme

- **SQLite:** las filas heredadas en hora local de Colombia sin `Z`
  (`AAAA-MM-DD HH:MM:SS`, 172 en la copia revisada el 17/12) se pasan a UTC
  ISO (`...+5h`, Colombia no tiene horario de verano). Las que ya terminan en
  `Z` no se tocan. Los escritos nuevos ya usaban UTC ISO (`ahoraISO()` en
  `data/auditoria.js`, `new Date().toISOString()` en las migraciones).
- **SQL Server:** sin cambio de datos; `fecha` es `DATETIME2(0)` en hora
  local de Colombia y así se mantiene.
- **Lectura por días:** `listarCambios()` en `data/auditoria.js` ahora arma
  los límites según el motor. SQLite (UTC): el día local empieza a las
  `05:00Z` y termina al día siguiente `04:59:59.999Z`. SQL Server: compara
  contra `AAAA-MM-DD 00:00:00` / `23:59:59` locales. Verificado: en la copia
  SQLite, el filtro del 20/08/2026 devuelve las 172 filas heredadas ya
  convertidas; en 3002 el conteo de la app coincide con el SQL directo
  (140 = 140 para el 17/12/2026).

### Optimización de la migración #55 (solo SQLite)

Antes, cada arranque releía las garantías creadas después del Excel
(850 filas) para recalcularles el tipo de circuito, además de cargar los
datos de referencia. Ahora esa pasada posterior al Excel se hace **una sola
vez** (marca `migracion55_post_excel` en `modulos_eliminados`) y en cada
arranque solo se revisan las garantías con el tipo vacío (0 al momento de
la revisión). Las garantías nuevas ya nacen con el tipo resuelto al
crearlas. En SQL Server la #55 no existe como pasada de arranque.

### Estadísticas para el optimizador

- **SQLite:** `ANALYZE` la primera vez (crea `sqlite_stat1`) y
  `PRAGMA optimize` al final de cada inicialización.
- **SQL Server:** `UPDATE STATISTICS ... WITH FULLSCAN` en `garantias`,
  `registro_cambios`, `referencias_pt` y `maestro_items` en cada arranque
  (tablas pequeñas; verificado por `sys.stats.last_updated`).

### Verificación Fase 2 (18/12/2026)

- Copia temporal SQLite: columna e índice creados, 4.226 fechas llenadas,
  172 fechas de auditoría convertidas, `integrity_check` OK, segunda pasada
  sin cambios.
- SQL Server 3002: respaldo previo exportado, reinicio con mensajes
  `#107` (columna, índice, 4.253 completadas, estadísticas), HTTP 200,
  segundo reinicio sin mensajes de cambio.
- Escritura nueva probada en transacción con rollback en 3002: una
  garantía creada con `2026-12-18` y otra con `18/12/2026` nacieron con
  `fecha_reporte_iso = 2026-12-18`; el rollback no dejó filas (4.253 antes
  y después).
- Consumidores probados contra 3002: `obtenerTendencias` (158 garantías en
  dic-2026) y `listarAprobadas` (3.268 aprobadas, todas con fecha
  normalizada).
- **3001:** quedó intacta durante las pruebas en 3002. El 18/12/2026 a las
  08:16 la viva se reinició por fuera de esta sesión (`npm start`) y aplicó
  la Fase 2 en SQLite sola: columna `fecha_reporte_iso` creada, fechas de
  auditoría heredadas convertidas (0 sin `Z`), `sqlite_stat1` creado y
  marca `migracion55_post_excel` insertada. En ese arranque el código en
  disco aún tenía el paso 1 de la división sin exportar
  `COLUMNAS_INSP_82` (el error se detectó en el reinicio de 3002 y se
  corrigió de inmediato); la migración #82 quedó así saltada solo en ese
  arranque (sus columnas ya existían de antes) y correrá limpia en el
  próximo reinicio de la viva.

## 4. Mapa de tablas y relaciones

Conteos al 18/12/2026, solo lectura. Ambos motores tienen las **mismas 68
tablas** (SQLite: 41.355 filas en total; SQL Server de prueba: 40.787). Las
diferencias de conteo son esperadas: el 3002 es una copia de prueba tomada el
17/12 que además recibió actividad de pruebas (p. ej. `iso_lotes` 171 allá vs
223 en la viva; `garantias` 4.253 vs 4.233). **No uses el 3002 como fuente de
verdad de producción.**

> **Nota (18/12/2026, tarde):** este mapa es la foto de la mañana. Después se
> cargaron datos reales frescos en `ensayo_calidad`: hoy ambos motores tienen
> **60 tablas y 39.245 filas** (las limpiezas pendientes quedaron aplicadas) y
> los conteos coinciden; la base de producción `calidad_produccion` se creó con
> esa misma foto. La tabla de abajo se conserva como referencia histórica.

| Tabla | SQLite (3001) | SQL Server (3002) |
|---|---:|---:|
| Referencias | 591 | 591 |
| Versiones | 612 | 612 |
| caja_roja_registros | 662 | 655 |
| clientes | 1.708 | 1.708 |
| elec_config_cableado | 612 | 612 |
| elec_fotos_cableado | 99 | 99 |
| elec_mediciones | 612 | 612 |
| elec_rangos_revision | 612 | 612 |
| elec_valores_variante | 69 | 69 |
| formatos_registros | 6 | 6 |
| garantias | 4.233 | 4.253 |
| garantias_tipificacion_problemas | 19 | 19 |
| informativos | 8 | 6 |
| informativos_fotos | 6 | 5 |
| inspecciones | 5 | 5 |
| inspecciones_fotos | 9 | 9 |
| inspecciones_hallazgos | 9 | 9 |
| iso_areas | 20 | 20 |
| iso_defectos_encontrados | 59 | 54 |
| iso_lotes | 223 | 171 |
| iso_muestreos | 225 | 173 |
| iso_planes_muestreo | 31 | 31 |
| iso_revisiones | 0 | 0 |
| iso_tipificacion_defectos | 304 | 304 |
| liberaciones | 12 | 12 |
| liberaciones_productos | 19 | 19 |
| maestro_cargas | 1 | 1 |
| maestro_items | 21.631 | 21.631 |
| metrologia_cargas | 1 | 1 |
| modulos_eliminados | 3 | 3 |
| moldes_cotas | 1.197 | 1.197 |
| moldes_inspecciones | 234 | 159 |
| moldes_medidas_detalle | 620 | 402 |
| moldes_observacion_fija_historial | 10 | 9 |
| moldes_observaciones_historial | 0 | 0 |
| moldes_referencias | 427 | 427 |
| moldes_versiones | 432 | 432 |
| novedades | 40 | 30 |
| novedades_eventos | 56 | 44 |
| novedades_fotos | 20 | 11 |
| observaciones | 72 | 72 |
| permisos | 85 | 85 |
| recomendaciones | 5 | 5 |
| referencias_pt | 2.512 | 2.483 |
| registro_cambios | 2.663 | 2.608 |
| rol_permisos | 188 | 188 |
| roles | 6 | 6 |
| snc | 7 | 8 |
| snc_acciones | 5 | 7 |
| snc_compartidas | 0 | 0 |
| snc_firmas | 3 | 4 |
| snc_fotos | 8 | 9 |
| snc_ideas | 29 | 43 |
| snc_reclamo_respuestas | 0 | 0 |
| snc_soluciones | 12 | 14 |
| snc_tratamientos | 1 | 1 |
| snc_verificaciones | 2 | 4 |
| tablero_calidad_ajustes | 0 | 0 |
| tablero_calidad_metas | 9 | 9 |
| tablero_calidad_prefijos | 17 | 17 |
| usuarios | 11 | 11 |
| valores_muestreo_lotes | 180 | 131 |
| whatsapp_alertas_config | 9 | 9 |
| whatsapp_alertas_enviadas | 2 | 0 |
| whatsapp_numero_permisos | 4 | 4 |
| whatsapp_numeros | 4 | 4 |
| whatsapp_registros | 81 | 48 |
| whatsapp_sesiones_activas | 3 | 4 |

### Relaciones clave (llaves foráneas)

- **Referencias (tabla única):** `maestro_items` es el eje ERP. En SQLite
  enlazan con FK `garantias.maestro_id`, `Referencias.maestro_id`,
  `moldes_referencias.maestro_id`, `caja_roja_registros.maestro_id`,
  `liberaciones_productos.maestro_id` y `snc.maestro_id` hacia
  `maestro_items.id`. En SQL Server esas FK las crea la **MIGRACIÓN #117**
  (19/12/2026, OpenCode) si no hay filas huérfanas. Desde la #111 también
  apuntan a `maestro_items` `iso_lotes`, `valores_muestreo_lotes`,
  `recomendaciones` e `inspecciones_hallazgos` (columna + FK + índice), y
  `produccion_lotes` (#113). `novedades.maestro_id` sigue sin FK en ambos
  motores.
- **Circuitos SMD:** `Referencias` → `Versiones` → `elec_config_cableado`,
  `elec_mediciones`, `elec_rangos_revision`, `elec_valores_variante`
  (por `version_id`); `elec_config_cableado.forma_cableado` →
  `elec_fotos_cableado.forma_cableado`.
- **Metrología / moldes:** `moldes_referencias` → `moldes_versiones`,
  `moldes_cotas`, `moldes_inspecciones` → `moldes_medidas_detalle`;
  `creado_por` → `usuarios`.
- **Muestreo ISO:** `iso_lotes` ↔ `iso_muestreos` (`id_lote`/`id_muestreo`)
  (`iso_revisiones` e `iso_lotes.id_revision` se borraron en la #109); defectos tipificados por
  código (`iso_defectos_encontrados.codigo_defecto` →
  `iso_tipificacion_defectos.codigo`); áreas `iso_areas` usadas por
  `whatsapp_registros.area_id` y `whatsapp_sesiones_activas.area_id`.
- **Garantías:** `garantias.problema_id` →
  `iso_tipificacion_defectos.id` (#110; `garantias_tipificacion_problemas`
  se borró); `origen_app_id` único parcial
  (índice `idx_garantias_origen_app`) marca las filas venidas de la app de
  Garantías. Índices por `referencia` y `tipo_circuito` en ambos motores
  desde la #117; `idx_garantias_maestro` en ambos.
- **SNC:** `snc` → acciones, compartidas, firmas, fotos, ideas, reclamos,
  soluciones (con `accion_id` e `idea_id`), tratamientos y verificaciones;
  casi todo con `snc_id`.
- **Seguridad:** `usuarios.rol_id` → `roles`; `rol_permisos` une `roles` y
  `permisos`.
- **Auditoría:** `registro_cambios.hecho_por` → `usuarios.id` (nullable:
  los registros del sistema no tienen usuario).
- **WhatsApp:** `whatsapp_numero_permisos.numero_id` → `whatsapp_numeros`;
  en SQL Server además `whatsapp_registros.telefono` →
  `whatsapp_numeros.telefono` (en SQLite esa FK no está).

Total de FK declaradas al 21/12/2026: 78 en SQLite (62 tablas) y 79 en SQL
Server (`ensayo_calidad`, 68 tablas; incluye las 6 `maestro_id` de la #117 y
la FK extra de WhatsApp). Las migraciones #111-#117 agregaron las demás
relaciones (ids de usuario/área/referencia, `lote_id`, `produccion_lotes`,
`iso_tipificacion_defectos.area_id`); ver §10.

### Índices relevantes

- `garantias`: PK, `idx_garantias_origen_app` (único parcial),
  `idx_garantias_fecha_reporte_iso` (Fase 2); SQLite además
  `idx_garantias_maestro`.
- `registro_cambios`: por `entidad`, por `fecha`, por `hecho_por`.
- `referencias_pt`: tabla borrada en la #110 (sus datos pasaron a `maestro_items`).
- `maestro_items`: por `f120_id` y por `origen`.
- `iso_lotes`: por `referencia` y por `modulo`.
- `modulos_eliminados`: tabla borrada en la #109.

## 5. Respaldos: inventario y política propuesta (Fase 3)

Inventario al 18/12/2026 (`db/respaldos/`, **1.373,7 MB** antes de la limpieza
aprobada ese mismo día; después de la limpieza y de los respaldos del día
quedó en **1.384,3 MB**):

| Carpeta | Contenido | Tamaño |
|---|---|---:|
| `diario/` | 22 copias diarias SQLite (`base_datos_AAAA-MM-DD.db`; incluye la del 18/12 al probar el script) | 671,8 MB |
| `diario_sqlserver/` | 3 copias SQL Server: diaria de ensayo (33,7 MB) + `antes_express_2026-12-18` de `ensayo_calidad` (45,1 MB) y de `practica_calidad` (4,7 MB) | 83,5 MB |
| `base64/` | espejo incremental de firmas/imágenes M-2 (`base64\` de los formatos de entrega) | 0,3 MB (15 archivos) |
| raíz | 33 archivos: copias `antes_*` previas a migraciones/cargas | 647,7 MB |
| `archivo/` | Tablas archivadas al eliminarlas (#104: `iso_referencias_antes_92`) | 7,6 MB |
| `sqlserver_fase1_2026-12-17-17-45-28/` | Exportaciones previas a Fase 1 en 3002 | 8,2 MB |
| `sqlserver_fase2_2026-12-18-12-36-59/` | Exportaciones previas a Fase 2 en 3002 | 3,4 MB |
| `sqlserver_m2_2026-12-18-13-18-53/` | Exportaciones previas a M-2 en 3002 | 0,5 MB |

Cómo se respalda hoy:

- `scripts/respaldar_base.js` hace la copia diaria según `MOTOR_BD` del `.env`:
  - **SQLite:** `VACUUM INTO` a `diario/base_datos_AAAA-MM-DD.db`, copia
    también a la red `P:` (`Respaldos App Plast Innova`) y, en ambos lados,
    borra las diarias de más de **30 días** con su nombre
    (`base_datos_AAAA-MM-DD.db`). Solo toca `diario/` (y su espejo en red).
  - **SQL Server (nuevo 18/12/2026):** `BACKUP DATABASE ... WITH COPY_ONLY,
    INIT, CHECKSUM` a `diario_sqlserver/sqlserver_<base>_AAAA-MM-DD.bak`;
    verifica con `RESTORE VERIFYONLY ... WITH CHECKSUM` y copia a
    `P:\...\Respaldos App Plast Innova\SQLServer\`. Rota a 30 días solo sus
    propios `.bak`. Prueba del 18/12/2026 con `ensayo_calidad`: 45,1 MB,
    0,3 s, verificación válida y SHA-256 igual local/red.
    - La carpeta `db/respaldos/diario_sqlserver/` necesita permiso Modify
      para `NT Service\MSSQLSERVER` (concedido con `icacls ... /grant
      "NT Service\MSSQLSERVER:(OI)(CI)M"`); si falta, `BACKUP` falla con
      error de sistema operativo 5.
    - El respaldo usa `MSSQL_USER` (`migrador`, db_owner, con permiso
      `BACKUP DATABASE`); la verificación usa `sqlcmd -E` (sesión Windows
      sysadmin) porque `RESTORE VERIFYONLY` exige permiso `CREATE DATABASE`,
      que `migrador` no tiene.
- **Firmas/imágenes M-2 (`base64\`), agregado el 18/12/2026:** el mismo
  script copia `<CARPETA_FORMATOS_ENTREGAS>\base64` a `db/respaldos/base64/`
  y a `P:\...\Respaldos App Plast Innova\base64/` con un **espejo
  incremental** (solo copia los archivos que faltan; los nombres son hash
  del contenido, nunca se sobrescribe ni se borra). Si la carpeta no existe
  (M-2 aún no extraído en esa ruta), solo anota un aviso y sigue.
  Prueba del 18/12/2026 en 3002: 15 archivos / 0,3 MB en local y en red.
- **Tarea programada (18/12/2026):** `Plast Innova - Respaldo diario`
  (Programador de tareas, diaria **6:30 a.m.**) ejecuta
  `respaldar_diario.cmd` como `CALIDAD-1\produ`, "solo cuando el usuario
  haya iniciado sesión", sin cerrar ni reiniciar la app. Escribe en
  `db/respaldos/diario/registro.log`. Prueba real: resultado 0 y copia
  SQLite de 8,7 MB local y en red. Si el usuario no tiene sesión abierta la
  tarea no corre (y `P:` depende de la unidad mapeada de ese usuario).
- Las copias `antes_*` de la raíz las crean las migraciones/scripts de carga
  puntuales y **nadie las borra automáticamente**.

Herramienta nueva de Fase 3: **`scripts/limpiar_respaldos.js`**. Por defecto
es solo lectura (dry-run): imprime el inventario y propone candidatas. Solo
con `--aplicar` borra tres categorías seguras: diarias SQLite
(`diario/base_datos_AAAA-MM-DD.db`) y diarias SQL Server
(`diario_sqlserver/sqlserver_<base>_AAAA-MM-DD.bak`) de más de 30 días, y
duplicados exactos por hash SHA-256 en la raíz (conserva una copia). Las
copias previas (`antes_*`, `*_antes_*` como `antes_importar_garantias_*`,
`antes_express`, `antes_migracion*`, `antes_split2*`), las carpetas
`sqlserver_fase*`, `archivo/`, `base64/` y los JSON de resultado se conservan
siempre; a partir de 90 días solo se listan como "para revisar a mano" sin
borrarlas. Acepta `--raiz=<carpeta>` para probar el informe en otra carpeta.

Resultado de la primera corrida en seco (18/12/2026):

- **1 candidata:** `diario/base_datos_2026-11-17.db` (44,0 MB, más de 30
  días). Es lo único que se recuperaría hoy con `--aplicar`.
- **0 duplicados exactos** en la raíz por hash (hay archivos del mismo
  tamaño, pero el contenido difiere: p. ej. las dos `antes_migracion99*`).
- **3 para revisar a mano:** archivos laterales `-shm`/`-wal`/`-journal` de
  copias de la raíz. Ojo: el `-wal` de `antes_fase1_manual_2026-12-17...`
  (4,0 MB) puede contener transacciones de esa copia; no se borra a ciegas.
- Ninguna copia `antes_*` supera los 90 días (la más vieja es del
  22/10/2026), así que por edad todavía no hay candidatas ahí.

Corrida en seco del 19/12/2026 con el código actualizado: **0 candidatas**
(ninguna diaria supera 30 días) y **4 para revisar a mano** (laterales
`-wal`/`-shm`/`-journal` de la raíz y `antes_split2_init_2026-12-19.js`).
Probado con `--aplicar` sobre una carpeta falsa: borró solo las diarias
SQLite/SQL Server viejas y un duplicado exacto, y conservó
`antes_express_*`, `antes_importar_garantias_*`, `antes_migracion*`,
`sqlserver_fase*`, `archivo/` y `base64/`. En la carpeta real no se ejecutó
`--aplicar` (no había nada que borrar).

### Política — aplicada lo seguro el 18/12/2026; resto pendiente de revisión

| Grupo | Propuesta |
|---|---|
| `diario/` local y en red | Mantener 30 días como ya hace `respaldar_base.js`. Evaluar si local basta con 14 días y la red guarda 30: `diario/` pesaba 706,9 MB antes de la limpieza porque las copias anteriores a la compactación eran de ~44 MB. |
| `diario_sqlserver/` local y en red | Mantener 30 días solo para las diarias `sqlserver_<base>_AAAA-MM-DD.bak` (misma rotación de `respaldar_base.js`). Las copias previas (`antes_importar_garantias_*`, `antes_express`, `antes_migracion*`, `antes_split2*`, etc.) se conservan siempre; desde 90 días solo se avisan para revisión manual. |
| Raíz `antes_*` | Conservar mínimo 90 días desde la migración/carga que la originó; a partir de ahí, revisión caso a caso (la más reciente por migración se conserva siempre). |
| `sqlserver_fase1_*`, `sqlserver_fase2_*` | Conservar mínimo 90 días y hasta cerrar la decisión sobre SQL Server (§6). |
| `archivo/` | Conservar permanente: es la evidencia de las tablas que se eliminaron de la base (#104). |
| Laterales `-wal/-shm/-journal` de copias | Revisar uno a uno con la copia dueña a la vista; no borrar en bloque. |

Aplicado el 18/12/2026 con aprobación explícita:
`node scripts/limpiar_respaldos.js --aplicar` borró **solo**
`diario/base_datos_2026-11-17.db` (44,0 MB, más de 30 días; su espejo en la
red `P:` sigue la misma rotación de 30 días). Nada más se borró.

## 6. Decisión sobre SQL Server — PENDIENTE (recomendación)

Hechos al 18/12/2026: el adaptador funciona (3002 sirve con Fase 1 y Fase 2
aplicadas, mismas 68 tablas), pero la producción sigue en SQLite con una
base de 8,6 MB y ~41 mil filas. Mantener dos motores duplica el costo por
cambio: cada migración se escribe dos veces en `db/init.js` y hay que probar
dos ramas (p. ej. fechas UTC en SQLite vs hora local en SQL Server).

Opciones:

1. **Conservar 3002 como espejo de prueba (recomendado por ahora).** Sirve
   para ensayar migraciones sin tocar la viva. Costo: seguir pagando la
   doble rama en cada cambio de esquema.
2. **Congelar:** dejar SQL Server como está (sin nuevas migraciones), solo
   para consulta/reversión. Costo: la copia se desactualiza y pierde valor
   de prueba con el tiempo (ya diverge en conteos).
3. **Retirar:** apagar 3002 y confiar en copias SQLite temporales para
   ensayar. Costo: se pierde el entorno que validó las Fases 1-2.

**Recomendación:** opción 1 por ahora, con fecha de revisión (p. ej. al
cerrar el primer trimestre de 2027 o cuando una migración SQLite duela por
concurrencia/tamaño). Migrar producción a SQL Server solo tendría sentido
con una necesidad concreta (crecimiento, concurrencia real, respaldo
centralizado administrado) y un plan de corte con ventana y reversión.
Nada de esto se decidió en esta pasada: 3002 sigue activo tal cual.

**Rumbo acordado el 18/12/2026:** el usuario indicó que la idea es pasar
producción a SQL Server y retirar SQLite. Se empezó por el respaldo nativo
(§5). Antes del corte falta: resolver la edición licenciada, crear la base
de producción separada de `ensayo_calidad`, adaptar la importación desde la
app de Garantías (hoy solo SQLite), probar los flujos que 3002 no cubrió y
fijar la base de la copia de prueba 3002. (Al 19/12/2026 ya quedaron
resueltos la edición Express, la base de producción, el lanzador de corte y
la importación desde la app de Garantías; ver más abajo.)

**Cambio de edición hecho el 18/12/2026 (Express):** se respaldaron
`ensayo_calidad` (45,1 MB) y `practica_calidad` (4,7 MB) como
`db/respaldos/diario_sqlserver/*_antes_express_2026-12-18.bak`
(verificados y copiados a `P:\...\SQLServer\`). Se desinstaló la instancia
Developer, se instaló **SQL Server 2022 Express (16.0.1000.6)** como
instancia default `MSSQLSERVER` con collation `Modern_Spanish_CI_AS`,
autenticación mixta y TCP/1433, y se restauró `ensayo_calidad`
(68 tablas). `practica_calidad` no se restauró: queda solo su `.bak`.
`sa` quedó habilitado con una contraseña aleatoria no guardada; no se usa
(la app usa `migrador`/`calidadj`/`calidad_ia`). **`lector_calidad` fue
eliminado el 19/12/2026:** no tenía login ni objetos/esquemas/roles propios
(solo permisos `CONNECT`/`SELECT`); se ejecutó `DROP USER [lector_calidad]` en
`ensayo_calidad` y en `calidad_produccion`, y se verificó 0 usuarios y 0
logins con ese nombre.
Ojo: el instalador que da el fwlink de Microsoft hoy es de SQL Server
2025 Express y su `SETUP.EXE` falla al arrancar en este equipo; se usó el
media directo 2022 `SQLEXPR_x64_ENU.exe` (16.0.1000.6).

**Datos reales frescos en 3002 (18/12/2026):** con 3002 detenido se cargó
`ensayo_calidad` desde la copia consistente `db/respaldos/diario/base_datos_2026-12-18.db`
(`SQLITE_PATH=... node db/sqlserver/migrar_a_sqlserver.js --vaciar`):
**60 tablas, 39.245 filas**, idénticas a la SQLite viva (garantías 4.233,
maestro_items 21.632, registro_cambios 2.731, clientes 1.708). 3002 volvió a
arrancar y conecta como `calidadj` a `ensayo_calidad`.
3002 sigue en modo **prueba aislada**: lee de `P:` (fotos/plantillas) pero
escribe PDF/CSV/Excel en `salidas_prueba_sqlserver`, sin WhatsApp, sin tareas
automáticas y con `sesiones_prueba_sqlserver.json`. Para el "interruptor"
de corte falta un lanzador propio con rutas reales, WhatsApp/tareas activos y
la base de producción.

**Base de producción, restauración probada y corte (18/12/2026):**

- Respaldo SQL Server fresco tras cargar los datos reales:
  `db/respaldos/diario_sqlserver/sqlserver_ensayo_calidad_2026-12-18.bak`
  (34,7 MB, verificado, copia en `P:\...\SQLServer\` con el mismo SHA-256
  `8272EBB3...583514`).
- **Restauración probada** desde ese `.bak` en una base temporal
  (`ensayo_restauracion_20261218`): 60 tablas, 39.245 filas, mismos conteos,
  modelo `SIMPLE`, dueño `CALIDAD-1\produ`, y el login `calidadj` pudo leer.
  La base temporal se eliminó después de verificar.
- **Base de producción separada:** `calidad_produccion` en la misma instancia
  Express, creada restaurando el mismo `.bak` con archivos propios
  (`...\DATA\calidad_produccion.mdf/.ldf`), `SIMPLE`, 60 tablas / 39.245
  filas, usuarios `calidadj` (lectura/escritura/ddl), `migrador` (db_owner) y
  `calidad_ia` ya enlazados a sus logins. Sus datos son el corte del 18/12
  a las ~15:10; en el corte real se refrescan desde una copia fresca.
- **Lanzador de corte:** `iniciar_app_sqlserver.cmd` (copia de
  `iniciar_app.cmd`: puerto 3001, espera de `P:`, mismas carpetas reales de
  salida, WhatsApp, tareas automáticas, sesiones y reintento), con
  `MOTOR_BD=sqlserver` y `MSSQL_DATABASE=calidad_produccion`. Probado en seco
  con el 3001 ocupado: detecta el puerto y no abre otra app.
- `iniciar_prueba_sqlserver.cmd` quedó con `MSSQL_DATABASE=ensayo_calidad`
  fijo, para que el 3002 siga en la base de ensayo aunque el `.env` cambie a
  `calidad_produccion`.

**Corte (cuando se decida) — corregido el 19/12/2026 (auditoría):**

1. Cerrar la app de SQLite (crítico: un solo motor activo; no correr
   WhatsApp/Excel duplicados).
2. Abrir **`preparar_corte_sqlserver.cmd`**. Pide escribir `SI` y hace, en
   orden, deteniéndose si algo falla: revisa que el 3001 esté cerrado;
   respaldo fresco de SQLite; corre las migraciones de arranque contra
   `calidad_produccion` (`scripts/preparar_esquema_sqlserver.js`, sin
   servidor web ni WhatsApp) para que tenga las tablas y columnas nuevas;
   copia **todos** los datos con `migrar_a_sqlserver.js --vaciar`; y vuelve a
   correr las migraciones. **Este paso es obligatorio:** `calidad_produccion`
   tiene los datos y el esquema del 18/12 a las ~15:10 (sin las migraciones
   #111-#117 ni las tablas de lotes); sin él, producción arrancaría con datos
   viejos o la copia se detendría por tablas que no existen. Si termina con
   error (tablas DIFERENTES o NO CARGADAS), **no hacer el corte**.
3. En `.env` cambiar `MOTOR_BD=sqlserver` y `MSSQL_DATABASE=calidad_produccion`
   (para que la tarea diaria respalde SQL Server).
4. Abrir `iniciar_app_sqlserver.cmd` y probar.

**Reversión:** cerrar esa ventana, devolver el `.env` a
`MOTOR_BD=sqlite`/`MSSQL_DATABASE=ensayo_calidad` y abrir `iniciar_app.cmd`.
SQLite queda como estaba al momento del corte: **lo que se registre en SQL
Server después del corte no está en SQLite** (habría que copiarlo a mano).

**Pendientes anotados el 18/12/2026 (actualizados el 21/12/2026):**

- **RESUELTO el 19/12/2026:** adaptar "Importar desde app de Garantías"
  (`routes/garantias.js` / `utils/importarGarantiasApp.js`) para SQL Server
  (ver el detalle en "Importar desde app de Garantías en SQL Server" abajo).
- **RESUELTO el 19/12/2026:** eliminar el usuario huérfano `lector_calidad`
  (ver §6) y cubrir `base64` en el respaldo diario (el espejo incremental de
  `scripts/respaldar_base.js` lo hace en local y en `P:`; ver §5 y §8).
- **Descartado:** auto-arranque de la app al iniciar sesión; el usuario borró
  la tarea y el computador permanece encendido (decisión del 19/12/2026).
- **RESUELTO el 21/12/2026:** hacer el corte real (se cerró 3001, `.env` a
  SQL Server y se abrió `iniciar_app_sqlserver.cmd`; ver §11).
- **RESUELTO el 21/12/2026:** la consola `scripts/importar_garantias_app.js`
  ya funciona con los dos motores (ver §13, "Cierre de pendientes menores").
  El botón de la app ya funcionaba en ambos.

**Importar desde app de Garantías en SQL Server (19/12/2026):**

- **Alcance:** el botón "Importar desde app de Garantías" de Cargar Garantías
  (y sus rutas `POST /api/garantias/importar-app/simular` y `/aplicar`) ya
  funciona con `MOTOR_BD=sqlserver`. El frontend
  (`Public/js/garantias/importar-app.js`) no cambió.
- **Cambios:**
  - `routes/garantias.js`: se quitó el bloqueo que respondía "La importación
    solo funciona con la base SQLite."; si falla la copia previa se registra
    el error en consola y se responde 500 sin cargar nada.
  - `utils/importarGarantiasApp.js`:
    - `planificar()` lee las columnas de `garantias` con `sys.columns` en SQL
      Server (antes `PRAGMA table_info`, que solo existe en SQLite); en SQLite
      sigue igual.
    - `aplicarPlan()` solo si faltara `origen_app_id` usa DDL de SQL Server
      (`IF COL_LENGTH(...)`, índice único filtrado `idx_garantias_origen_app`);
      la rama SQLite quedó intacta.
    - `copiaDeSeguridad()` elige según el motor. **SQLite:** igual que antes,
      `VACUUM INTO` en `db/respaldos/base_datos_antes_importar_garantias_*.db`.
      **SQL Server:** `BACKUP DATABASE ... WITH COPY_ONLY, INIT, CHECKSUM` en
      `db/respaldos/diario_sqlserver/sqlserver_<base>_antes_importar_garantias_<sello>.bak`,
      hecho con el login `MSSQL_USER` (`migrador`, db_owner; `calidadj` no
      tiene permiso de respaldo) y verificado con
      `RESTORE VERIFYONLY ... WITH CHECKSUM` por `sqlcmd` con la sesión de
      Windows (`-E`), igual que `scripts/respaldar_base.js`. Si no hay copia o
      no pasa la verificación, la ruta responde 500 y no carga nada.
    - La copia de importación es **solo local** (no se copia a la red) y el
      nombre no coincide con el patrón del respaldo diario, así que la
      rotación de 30 días no la borra. El respaldo diario de SQL Server usa la
      misma carpeta y el mismo permiso de escritura de la cuenta del servicio
      (`NT Service\MSSQLSERVER` sobre `db/respaldos/diario_sqlserver`).
- **Pruebas (sin tocar 3001):**
  - `node --check utils/importarGarantiasApp.js` y `node --check
    routes/garantias.js`: OK.
  - **SQLite, sobre copia temporal** de
    `db/respaldos/diario/base_datos_2026-12-19.db` (nunca la base viva):
    simulación v1 = 2 nuevos, 0 ya cargados, 1 sin revisar; al aplicar creó
    `G1594` con 2 ítems (`Aprobada`/`Rechazada`, causales `G12 - NO PRENDE` /
    `G1 - FILTRACION DE AGUA`, `fecha_reporte_iso` y `problema_id`), e hizo su
    copia `base_datos_antes_importar_garantias_*.db`. La v2 simuló 1 nuevo, 2
    ya cargados y 1 cambio de estado; al aplicar cargó el ítem nuevo con el
    mismo `G1594` y actualizó el estado del ítem cambiado; repetirla respondió
    "nada nuevo".
  - **SQL Server en 3002 (`ensayo_calidad`)**, tras reiniciar solo 3002 con
    `iniciar_prueba_sqlserver.cmd` (PID 11664; 3001 siguió con PID 20736):
    con el respaldo JSON sintético `PRUEBA_SQL_20261219_A` (remisión 990001,
    cliente "PRUEBA IMPORTAR SQLSERVER 19/12/2026"), `simular` dio 200 con
    2 nuevos / 1 sin revisar; `aplicar` dio 200 en 1,65 s, creó `G1594` con
    2 ítems y el `.bak` de 115,3 MB
    `sqlserver_ensayo_calidad_antes_importar_garantias_20261219_082408.bak`
    (verificado también por fuera con `RESTORE VERIFYONLY`: "The backup set on
    file 1 is valid"). Repetir `aplicar` dio `nadaNuevo: true` sin crear otro
    `.bak`. La v2 dio 200 (`nuevos:1, yaCargados:2, cambios:1`), cargó el
    tercer ítem con el mismo `G1594` y actualizó el primer ítem a
    `Rechazada`, con otro `.bak` verificado
    (`..._antes_importar_garantias_20261219_082409.bak`); repetirla dio
    `nadaNuevo: true`. Sin token, `simular` respondió 401. El log de 3002 no
    mostró errores.
  - **Datos de prueba en `ensayo_calidad`:** quedaron 3 filas sintéticas
    (`id` 4275-4277, `no_garantia` G1594, `origen_app_id`
    `PRUEBA_SQL_20261219_A/P1..P3`), sus 3 entradas en `registro_cambios` y
    los 2 `.bak` de prueba de ~115 MB en `db/respaldos/diario_sqlserver`.
    3002 queda con estos datos de prueba: refrescar desde una copia fresca
    antes de usarlo para otras validaciones.
  - **3001 no se tocó:** ni proceso, ni base, ni `.env`; el corte sigue
    pendiente por decisión del usuario.

**Hallazgos del 18/12/2026 (importantes para el corte):**

- La instancia ya es **SQL Server 2022 Express Edition**: edición gratuita
  y permitida para producción, límite 10 GB por base (los datos actuales
  son ~9 MB). El login de Windows `CALIDAD-1\produ` es sysadmin y sirve
  para crear la base de producción y dar permisos; `migrador` solo es
  db_owner de `ensayo_calidad` y no puede crear bases.
- `ensayo_calidad` quedó en modelo de recuperación `SIMPLE` (sin
  respaldos de log). Para la base de producción con solo respaldo diario
  completo conviene `SIMPLE` igual.

**Ajustes del 19/12/2026 en la copia 3002 (SQL Server):**

- **Lentitud de 25 s en Valores y Cableado (y bloqueos al refrescar
  Muestreos/Caja Roja): memoria de SQL Server.** Con el equipo bajo presión
  (Chrome, Node y otras aplicaciones dejaban ~0,8-1,2 GB de RAM libre de
  7,5 GB), SQL Server recibía avisos de memoria baja del sistema y bajaba su
  memoria objetivo a ~228-239 MB; el semáforo de concesión de consultas
  (`resource_semaphore_id=0`) quedaba en ~5.280 KB y
  `GET /api/valores-cableado/productos` esperaba en `RESOURCE_SEMAPHORE`
  ~25,7 s (con `forced_grant_count` subiendo). La consulta es liviana en sí
  (612 filas; concesión serial requerida ~2,1 MB / deseada ~15 MB).
  - **Corrección aplicada (instancia `MSSQLSERVER`):**
    `EXEC sp_configure 'show advanced options', 1; RECONFIGURE; EXEC sp_configure 'min server memory (MB)', 512; RECONFIGURE;`
    Es dinámico y persistente; afecta toda la instancia (`ensayo_calidad` y
    `calidad_produccion`). Deja un piso de 512 MB para que SQL Server no se
    encoja por debajo de lo necesario para dar memoria a las consultas.
    Reversión: `EXEC sp_configure 'min server memory (MB)', 0; RECONFIGURE;`
    (volvería el problema). No se cambió `max server memory`.
  - **Verificación:** con el piso activo, la memoria objetivo quedó en 512 MB
    o más (semáforo de consultas entre ~152 MB y ~698 MB, 0 concesiones
    pendientes y sin subir las forzadas); `/api/valores-cableado/productos`
    respondió en ~0,2-0,9 s y ya no hubo esperas de 25 s. En Chrome headless
    contra 3002: Valores y Cableado listo en 0,21-0,39 s (6 recargas),
    Muestreos con 229 filas listo en 0,26-0,56 s (8 recargas) y Caja Roja con
    service worker listo en 0,13-0,45 s (10 recargas), sin errores ni
    diálogos. Las consultas de Muestreos (`ORDER BY m.fecha_hora,
    m.id_muestreo`) y de Caja Roja (`ORDER BY clave` sobre `maestro_items`)
    también ordenan y necesitan concesión de memoria, por lo que el mismo
    piso las protege. Ojo: con 7,5 GB en el equipo, si vuelve la presión de
    memoria conviene liberar aplicaciones pesadas.
- **`LENGTH()` de SQLite en SQL Server:** el buscador de problemas de
  Garantías (`GET /api/garantias/problemas/buscar?q=G12`) fallaba porque
  `data/garantias.js` ordena con `LENGTH(codigo)` y SQL Server no tiene
  `LENGTH`. Se agregó la traducción `LENGTH(expr)` → `LEN(expr)` en
  `db/sqlserver/adaptador.js` (solo código SQL, no textos entre comillas),
  documentada en el encabezado del adaptador. `node --check` OK; 3002 se
  reinició con el cambio y el endpoint devolvió HTTP 200 con
  `[{"id":230,"codigo":"G12","descripcion":"NO PRENDE","estado":"Activo"}]`.
  SQLite sigue usando `LENGTH`; el cambio es solo del adaptador SQL Server.

## 7. División de `db/init.js` — paso 1 realizado (18/12/2026)

`db/init.js` superaba las 6.400 líneas y es archivo crítico. Con aprobación
explícita se hizo el **paso 1 (menor riesgo, movimiento tal cual, sin
reescribir lógica)**: las funciones de la migración #81
(`sumarDias81`, `programarVerificaciones81`), sus constantes
(`COLUMNAS_INSP_82`, `SQL_CONGELAR_MEDIDAS_82`) y las de Fase 1 (#103-#106)
y Fase 2 (#107-#108) de ambos motores se movieron a
**`db/fases_limpieza.js`** (449 líneas movidas; `init.js` quedó en ~5.980
líneas). El archivo nuevo vive en `db/` a propósito: `__dirname/respaldos`
y los `require` relativos se resuelven igual. `init.js` importa el bloque
en el mismo lugar donde estaba.

Verificación que lo cazó todo: el primer reinicio de prueba en 3002 mostró
`COLUMNAS_INSP_82 is not defined` (la constante había quedado en el archivo
nuevo sin exportar); se corrigió exportándola y el arranque quedó limpio.
Las funciones movidas también se probaron sobre copia SQLite temporal.

**Paso 2 - HECHO el 19/12/2026 (OpenCode):** `init.js` quedó como
orquestador (1.011 bytes) y el resto se movió tal cual a
`db/init_helpers.js` (ayudantes/constantes compartidos),
`db/migraciones_sqlite.js` (`inicializarBaseDatos`) y
`db/migraciones_sqlserver.js` (`inicializarSqlServer`). Respaldo previo:
`db/respaldos/antes_split2_init_2026-12-19.js` (292.402 bytes). La #116 del
catálogo y la #117 se agregaron ya sobre los archivos divididos. Verificado:
`node --check` en los cuatro archivos, `require('./db/init')` con las mismas
6 exportaciones (`inicializarBaseDatos`, `esHashBcrypt`,
`migrarContrasenasAntiguas`, `limpiezaFase1Sqlite`, `limpiezaFase2Sqlite`,
`limpiezaFase2SqlServer`), migración completa sobre copia temporal SQLite con
integridad OK y arranque completo de 3002 el 19/12/2026 (sin errores). El
3001 arrancó el 21/12/2026 06:04 con los archivos divididos y respondió HTTP
200. Texto original del pendiente: extraer `inicializarSqlServer()` e
`inicializarBaseDatos()` a `db/migraciones_sqlserver.js` /
`db/migraciones_sqlite.js`, dejando `init.js` como orquestador.

## 8. Pendientes de la auditoría — M-2 y B-2 resueltos en la copia de prueba

- **M-2 `formatos_registros` con base64 — RESUELTO en 3002 el 18/12/2026.**
  Las firmas e imágenes grandes dentro de `data_json` (data URLs) ahora se
  guardan como archivos en `<CARPETA_FORMATOS_ENTREGAS>/base64/` con nombre
  por hash (`utils/formatosBase64.js`); en la base queda la marca
  `__archivo_b64__:<hash>.<ext>` y al leerlos se reponen las data URLs, así
  la tablet no cambia. En la copia de prueba: `data_json` bajó de 540.456 a
  55.885 caracteres (29 payloads → 15 archivos únicos, 364 KB), ida y vuelta
  sin diferencias, y las escrituras nuevas (`crearRegistro`/
  `actualizarRegistro`) ya extraen solas. Respaldo previo en
  `db/respaldos/sqlserver_m2_2026-12-18-13-18-53/`. En la viva (3001) el
  código aplicará al reiniciar; la extracción de las filas vivas se corre
  cuando se decida (mismo mecanismo, con `CARPETA_FORMATOS_ENTREGAS` de
  producción apuntando a `P:`). Ojo: mientras tanto, en 3002 los archivos
  viven en `salidas_prueba_sqlserver/4.Entregas de producto/base64/`.
  **Cobertura de producción (revisada el 19/12/2026):** la base SQLite viva
  sigue con 5 filas de `formatos_registros` (25 data URL, ~0,39 MB) todas
  inline y 0 marcas; en `P:\...\4.Entregas de producto` no existe la carpeta
  `base64` (solo `Imagenes` y `PDF`), así que la app las lee inline igual y el
  espejo de respaldo de `base64` aún no tiene origen en producción (el
  espejo está probado y listo en `scripts/respaldar_base.js`). Se creó
  **`scripts/extraer_formatos_base64.js`** (solo SQLite, dry-run por
  defecto): con `--aplicar` hace copia `VACUUM INTO` verificada en
  `db/respaldos/base_datos_antes_extraer_base64_<sello>.db`, extrae los
  archivos al mismo formato M-2, comprueba que cada fila se expanda idéntica
  y actualiza `data_json` en una transacción. Probado sobre copia temporal de
  la base viva con `CARPETA_FORMATOS_ENTREGAS` temporal: 5 filas, 25 data URL
  → 10 archivos (0,29 MB escritos/reutilizados), copia previa verificada y
  segunda corrida con 0 pendientes. **No se ejecutó contra 3001 ni contra
  `P:`:** falta autorización y ventana de mantenimiento para correrlo en
  producción; después, el respaldo diario espejará `base64` automáticamente.
- **B-2 Numeración `no_garantia` — RESUELTO en código el 18/12/2026.**
  `obtenerSiguienteNumeroGarantia()` en `data/garantias.js` ya no lee solo
  la última fila por `id` (había 3.383 valores vacíos y filas importadas
  fuera de orden): ahora es `max(G<N>) + 1` sobre toda la tabla, mínimo
  `G1250`. Las filas de una misma remisión siguen compartiendo número a
  propósito. Verificado: `G1594` en la copia SQLite y `G1598` en 3002;
  insertar una fila vacía o menor al final ya no lo regresa.
- **RESUELTO (#117, 19/12/2026) — FK `maestro_id` en SQL Server** (§4).
- **RESUELTO (#117, 19/12/2026) — índices por `referencia`/`tipo_circuito`
  en `garantias`** (ambos motores).
- **Bajo — Copia 3002 desactualizada frente a 3001:** desde el 17/12 los
  conteos ya divergen (operación real vs pruebas). Al usar 3002 para
  conclusiones, hay que decir “en la copia de prueba”, como en este doc.

## 9. Cómo se verificó esta entrega

- Sintaxis: `node --check` en todos los JS tocados (`db/init.js`,
  `db/fases_limpieza.js`, `data/garantias.js`, `data/auditoria.js`,
  `data/calidad.js`, `data/tableroCalidadGarantias.js`, `data/formatos.js`,
  `routes/formatos.js`, `utils/fechas.js`, `utils/formatosBase64.js`,
  `utils/csvGarantias.js`, `utils/tableroCalidad.js`,
  `utils/reporteGarantias.js`, `utils/importarGarantiasApp.js`,
  `scripts/corregir_fechas_garantias.js`, `scripts/limpiar_respaldos.js`;
  el JS inline de `Public/dashboard_garantias.html` compiló con `vm.Script`).
- SQLite: migración completa sobre copia temporal de la base del 17/12
  (Fase 2 corrida dos veces, filtro de auditoría por día local, integridad OK).
- SQL Server 3002: respaldo previo, dos reinicios (primero aplica, segundo
  confirma idempotencia), HTTP 200 en ambos puertos, `listarCambios`,
  `obtenerTendencias`, `listarAprobadas` y una escritura con rollback.
- Respaldos: `node scripts/limpiar_respaldos.js` en seco y, con aprobación,
  `--aplicar` (solo la diaria >30 días, 44,0 MB).
- M-2/B-2/división (18/12/2026): roundtrip de base64 sin diferencias,
  numeración probada en copia SQLite y en 3002, extracción aplicada en
  `ensayo_calidad` con respaldo previo, reinicio de 3002 con el código
  dividido (el primer arranque detectó `COLUMNAS_INSP_82` sin exportar;
  corregido y arranque limpio, HTTP 200, endpoints con token 401 sin token
  en vez de 500) y funciones movidas probadas sobre copia SQLite.
- Conteos de §4: lectura directa de ambos motores el 18/12/2026.
- Ajustes del 19/12/2026: `node --check db/sqlserver/adaptador.js`; 3002
  reiniciado con `iniciar_prueba_sqlserver.cmd`; `GET
  /api/garantias/problemas/buscar?q=G12` HTTP 200; recargas medidas con Chrome
  headless vía CDP (6 Valores, 8 Muestreos, 10 Caja Roja); estado de memoria
  de SQL Server consultado por DMV antes y después del piso de 512 MB.
- Importación desde app de Garantías en SQL Server (19/12/2026):
  `node --check` en `utils/importarGarantiasApp.js` y `routes/garantias.js`;
  prueba completa de `simular`/`aplicar` (v1, repetición, v2 con ítem nuevo y
  cambio de estado, repetición, 401 sin token) contra 3002, con `.bak`
  verificado por `RESTORE VERIFYONLY`; regresión SQLite equivalente sobre
  copia temporal de la base del 19/12. 3001 sin tocar.
- Cierre de auditoría (19-21/12/2026): `node --check` en `db/init.js`,
  `db/init_helpers.js`, `db/migraciones_sqlite.js`,
  `db/migraciones_sqlserver.js`, `scripts/extraer_formatos_base64.js` y
  `scripts/limpiar_respaldos.js`; división paso 2 probada sobre copia
  temporal SQLite (índices `idx_garantias_referencia` y
  `idx_garantias_tipo_circuito` presentes, integridad OK) y arranque completo
  de 3002 el 19/12/2026; respaldo `.bak` previo de `ensayo_calidad`
  (`sqlserver_ensayo_calidad_antes_split2_20261219_085113.bak` y
  `..._antes_migracion116_20261219_085320.bak`, verificados) y comprobación en
  SQL Server de las 6 FK nuevas y los 2 índices; `extraer_formatos_base64.js`
  probado en copia temporal (dry-run, aplicar y dry-run final);
  `limpiar_respaldos.js` en seco sobre `db/respaldos` (0 candidatas) y con
  `--aplicar` sobre una carpeta falsa; el 21/12/2026 se comprobó la base viva
  de 3001 (índices nuevos, integridad OK, 5 formatos aún inline) y HTTP 200
  en 3001 y 3002, sin reiniciar ni modificar 3001 desde esta revisión.
- Sin commits: el repositorio ya traía cambios sin confirmar de trabajo
  paralelo; esta pasada no sobrescribió nada ajeno ni hizo commit.

## 10. Organización de la base (#109-#117) y auditoría SQL Server — 19/12/2026

Migraciones de arranque nuevas (todas en SQLite y SQL Server; las de datos
hacen respaldo previo en SQLite, guardan lo borrado en un JSON en
`db/respaldos/` y quedan en `registro_cambios`):

| # | Qué hace |
|---|---|
| 109 | Fase 1: borra tablas en desuso (`iso_revisiones`, `snc_tratamientos`, `maestro_cargas`, `metrologia_cargas`, `modulos_eliminados`), quita `iso_lotes.id_revision`, permiso `maestro.cargar` → `maestro.editar`. |
| 110 | Fase 2: `garantias.problema_id` → catálogo de defectos; umbral de "Otros" a `tablero_calidad_metas`; tipo de circuito y línea base a `maestro_items`; borra `garantias_tipificacion_problemas`, `tablero_calidad_ajustes`, `referencias_pt`. |
| 111 | Fase 3: columnas de id junto al texto (analista_id, area_id, responsable_id, autor_id, maestro_id…; ver `utils/enlaces.js`) y 13 áreas inactivas para el Tablero. El texto se conserva como foto histórica (decisión de Julio del 19/12). |
| 112 | Limpieza de datos de prueba (metrología, recomendaciones, formato) y nombre de usuario "Julio López". |
| 113 | Tablas `produccion_lotes` y `produccion_lotes_registros` (no se llaman `lotes`: ese nombre lo borra la #79 en SQL Server). Las llena `utils/lotesBase.js` con lo que lee *Consulta de lotes* de los libros de la NAS (al arrancar y con "Actualizar datos"), por tramos de 2.000 lotes en transacciones cortas. Nunca borra lotes. |
| 114 | `lote_id` en Muestreos ISO, Valores, Caja roja, Liberaciones, Garantías, SNC y Novedades (Caja roja y Liberaciones: referencia + consecutivo si da un único lote). Lo que no está en producción queda como texto y se reintenta en cada actualización de la tabla de lotes. |
| 115 | Revisión de lotes según el Excel de Julio: correcciones, lotes vaciados, 6 lotes de prueba de Muestreo borrados y 848 lotes históricos de garantías ("Garantías (histórico)"). Corre una vez (marca en auditoría). |
| 116 | Catálogo de defectos con `prefijo` y `area_id` (área origen del prefijo del Tablero); prefijos CD, F, PP, TR; códigos i26/k14/k24 a mayúscula. Corre una vez. |
| 117 | (OpenCode) FK e índices `maestro_id` en SQL Server e índices de `garantias` por referencia y tipo de circuito. Ojo: está dentro del bloque de la #66, así que se ejecuta antes que la #109. |

**Auditoría SQL Server (19/12/2026) — corregido:**

- `copiar_datos_a_sqlserver.cmd` quedó fijo en `ensayo_calidad` (antes usaba
  la base del `.env` con `--vaciar`: después del corte habría borrado
  producción).
- Procedimiento de corte reescrito (§6) con `preparar_corte_sqlserver.cmd` y
  `scripts/preparar_esquema_sqlserver.js`.
- `iniciar_app_sqlserver.cmd` pasó a fin de línea Windows (CRLF): con solo LF,
  `cmd` puede fallar en los `goto` a etiquetas.
- Adaptador: `dd/mm/aaaa` ya no se convierte a `aaaa-mm-dd` cuando el
  parámetro va a una columna de texto (se mira la columna de cada `?` y su
  tipo en `INFORMATION_SCHEMA`; si no se sabe, se hace como antes). Antes
  cambiaba textos libres como el lote/fecha de garantías: en ensayo la #115
  vació 19 de 21 garantías porque las 2 con fecha ya no coincidían.
- Tabla de lotes: guardado por tramos (ver #113) para no bloquear la app.

**Auditoría SQL Server — pendiente:**

- La copia de prueba 3002 comparte `uploads/` (fotos, planos, obsoletas) con
  producción: en 3002 no borrar ni reemplazar fotos.
- #117: ubicación/numeración (dentro de la #66; su lista se llama
  `TABLAS_MAESTRO_117`); en SQLite sus índices están dentro del `try` de la #54.
- Migraciones #109-#116 en SQL Server sin transacción (repetibles, no atómicas).
- `respaldar_diario.cmd`: **RESUELTO el 21/12/2026**, quedó en CRLF en el
  disco de trabajo (ver §13).
- Probar en 3002: arranque con la #116, botón "Actualizar datos" de
  *Consulta de lotes* (primera carga) y `preparar_corte_sqlserver.cmd` contra
  una base de ensayo antes del corte real. (3002 se cerró el 21/12/2026 sin
  hacer esas pruebas; el corte real sí se hizo.)

## 11. Corte de producción a SQL Server — 21/12/2026

**Resultado:** la app de producción (puerto 3001) quedó abierta sobre SQL
Server, base `calidad_produccion`, con el `.env` en `MOTOR_BD=sqlserver` y
`MSSQL_DATABASE=calidad_produccion`. El 3002 de ensayo sigue en
`ensayo_calidad`. La base SQLite viva y sus respaldos no se borraron.

**Procedimiento seguido:**

1. Se cerró el 3001 de SQLite y se hizo un respaldo fresco con
   `respaldar_base.js`: `db/respaldos/diario/base_datos_2026-12-21.db`
   (46,7 MB, integridad OK, copia en la red). Ese respaldo fue la fuente de
   la copia a SQL Server.
2. `preparar_esquema_sqlserver.js` preparó el esquema de `calidad_produccion`.
3. La primera corrida de `migrar_a_sqlserver.js --vaciar` falló: al fallar
   una tabla con identidad, `SET IDENTITY_INSERT ... ON` quedaba activo en la
   sesión y hacía fallar las tablas siguientes; además el vaciado no
   comprobaba que las tablas quedaran en cero. Se corrigió el script:
   `pool: { max: 1 }`, apagado explícito de `IDENTITY_INSERT` tras el
   rollback y verificación de cero filas después de vaciar (si queda alguna,
   se detiene antes de mezclar datos).
4. Se repitió el respaldo/tabla con el respaldo de las 06:57 y el reintento
   terminó OK: 62 tablas y 325.664 filas copiadas. Se volvió a ejecutar
   `preparar_esquema_sqlserver.js` (OK) y quedó `db/sqlserver/reporte_migracion.txt`.
5. Entre las 06:57 y el corte, el 3001 de SQLite volvió a arrancar por un
   momento (07:08) y alcanzó a escribir 14 lotes, 1 muestreo y 1 registro de
   cambios. Por instrucción del usuario ("continua sin esos cambios"), el
   corte se hizo con el respaldo de las 06:57; esos datos siguen en la base
   SQLite viva y no están en SQL Server.
6. Se cambió el `.env` (con respaldo previo en `db/respaldos/`) y se abrió
   `iniciar_app_sqlserver.cmd`.

**Error corregido al arrancar:** el primer arranque sobre SQL Server mostró
`Column 'iso_lotes.fecha_creacion' is invalid in the HAVING clause` en
`cerrarLotesInactivos` (`data/iso2859.js`): en SQL Server una columna de
`HAVING` debe estar agregada o en `GROUP BY`. Se cambió a
`COALESCE(MAX(m.fecha_hora), MAX(l.fecha_creacion))`, que es equivalente en
SQLite y válido en SQL Server. `node --check data/iso2859.js` OK y, tras el
reinicio, el error no volvió a aparecer.

**Verificación con la app abierta (21/12/2026, ~07:25):**

- 3001 escuchando (PID de node 9320, lanzado desde `iniciar_app_sqlserver.cmd`),
  HTTP 200; 3002 HTTP 200. `calidad_produccion` ONLINE.
- 62 tablas en ambos motores, mismos nombres. Al comparar contra el respaldo
  de las 06:57, 61 tablas tenían el mismo conteo; `caja_roja_registros` pasó
  de 686 a 693 por uso real de la app sobre SQL Server (7 registros nuevos),
  lo que confirma escritura de producción funcionando.
- 0 llaves foráneas deshabilitadas. Quedan 2 FK no confiables en
  `whatsapp_registros` (`FK_whatsapp_registros_area_id` y
  `FK_whatsapp_registros_telefono`): las 166 filas históricas de esa tabla
  tienen teléfonos que no coinciden con `whatsapp_numeros.telefono` (allí
  están con sufijo `@c.us`); las FK quedaron activas solo para datos nuevos,
  sin tocar los históricos. Es un dato heredado de SQLite, no un fallo del
  corte; si se quiere validar también lo histórico, hay que decidir cómo
  normalizar esos teléfonos.
- Respaldo diario real ejecutado con el `.env` de SQL Server:
  `db/respaldos/diario_sqlserver/sqlserver_calidad_produccion_2026-12-21.bak`
  (124,8 MB) y copia en
  `P:\...\Respaldos App Plast Innova\SQLServer\...`, verificado con
  `RESTORE VERIFYONLY WITH CHECKSUM` OK. Avisó que no existe la carpeta de
  `base64` de M-2; no se extrajo nada (resuelto el mismo 21/12/2026; ver §12).
- La tarea programada de las 06:30 usará SQL Server en la próxima corrida.

**Pendiente / a tener en cuenta:** la extracción M-2 en producción sigue sin
hacerse; la importación desde la app de Garantías no se probó con datos reales
de producción (solo `simular`/`aplicar` en 3002 según lo documentado arriba);
no se hizo commit.
*(Actualización 21/12/2026: lo de M-2 y la importación en producción quedó resuelto en §12.)*

## 12. Cierre de pendientes del corte — 21/12/2026 (app abierta)

Se trabajó con el 3001 de producción encendido (SQL Server, `calidad_produccion`).
Antes de tocar datos se hizo y verificó un respaldo adicional:
`db/respaldos/diario_sqlserver/sqlserver_calidad_produccion_antes_mtto_21-12_20261221_073003.bak`
(125,4 MB, `RESTORE VERIFYONLY WITH CHECKSUM` OK).

### M-2: extracción de base64 de `formatos_registros`

- `scripts/extraer_formatos_base64.js` se amplió para SQL Server (sin quitar
  SQLite): con `MOTOR_BD=sqlserver` lee `calidad.formatos_registros`, hace
  `BACKUP DATABASE ... WITH COPY_ONLY, CHECKSUM` + `RESTORE VERIFYONLY WITH
  CHECKSUM` antes de escribir y actualiza `data_json` en una transacción,
  comprobando que la fila no cambió entre la lectura y el UPDATE. `node --check`
  OK; el dry-run inicial dio 5 filas, 25 data URL y 0,39 MB de base64 inline.
- `--aplicar` en producción: copia previa verificada
  `sqlserver_calidad_produccion_antes_extraer_base64_20261221_073109.bak`
  (124,9 MB); **5 filas actualizadas**, 25 data URL convertidas en **10
  archivos únicos** (0,25 MB) en
  `P:\1. Equipo Produccion\15.3 Calidad\15.3.3 Proyecto Calidad Nuevo\Formatos\4.Entregas de producto\base64\`.
  Los `data_json` bajaron de 456.295 a 47.000 caracteres en total (la fila más
  grande pasó de 347.460 a 7.061). La ida y vuelta (expandir desde los
  archivos) quedó idéntica a la original en las 5 filas comparadas contra el
  respaldo SQLite; el dry-run final da 0 pendientes, 5 filas con marcas y 10
  archivos.
- El respaldo diario `scripts/respaldar_base.js` ejecutado después ya no avisa
  por la carpeta `base64`: las 10 aparecen en `db/respaldos/base64/` y en
  `P:\...\Respaldos App Plast Innova\base64/` (faltan 0).

### `whatsapp_registros`: filas de prueba huérfanas y FK

- Las 166 filas de `whatsapp_registros` tenían teléfonos que no existen en
  `whatsapp_numeros.telefono` (0 coincidencias; 0 huérfanas por `area_id` y 0
  con teléfono nulo), y no había tablas hijas apuntándoles.
- Por instrucción del usuario ("son pruebas"), se borraron las 166 filas en una
  transacción con `XACT_ABORT ON`, y se validaron las dos FK con
  `ALTER TABLE ... WITH CHECK CHECK CONSTRAINT`. Resultado: `whatsapp_registros`
  quedó con 0 filas y las dos FK (`FK_whatsapp_registros_area_id` y
  `FK_whatsapp_registros_telefono`) quedaron habilitadas y confiables
  (`is_disabled=0`, `is_not_trusted=0`). En total quedaron 79 FK, 0
  deshabilitadas, 0 no confiables. El respaldo SQLite conserva las filas
  históricas sin tocar.

### Importación desde la app de Garantías en producción

- Se probó por HTTP contra el 3001 real con la sesión activa de administrador y
  el respaldo más reciente de la app aparte:
  `respaldo-garantias-a5829-2026-12-16_064424.json` (40 remisiones, 113 ítems).
- `POST /api/garantias/importar-app/simular` → HTTP 200: `nuevos: 0`,
  `yaCargados: 109`, `sinRevisar: 4`, `cambios: 0`; sin referencias sin enlazar
  ni motivos sin causal. Los 109 ítems revisados ya estaban cargados y los 4
  sin revisar no se importan por la regla de la app.
- `POST /api/garantias/importar-app/aplicar` → HTTP 200:
  `{ success: true, nadaNuevo: true, cargadas: [], estadosActualizados: 0 }`.
  `garantias` siguió en 4.233 y con `origen_app_id` en 109; no se alteraron
  datos ni se insertaron ítems sintéticos. La ruta de escritura real con ítems
  nuevos ya estaba probada en 3002; con el respaldo real actual no hay ítems
  nuevos que cargar.
- No se hizo commit. La app 3001 sigue abierta (PID node 9320, HTTP 200).

## 13. Cierre 3002, recuperación desde SQLite viva y retiro (21/12/2026)

- **3002 de ensayo cerrado:** se terminó el proceso node PID 23008 y su cmd
  padre PID 2736; el puerto 3002 quedó libre y el 3001 sigue abierto (PID 9320,
  HTTP 200). `ensayo_calidad` quedó solo con datos base (374 filas: catálogos,
  permisos, áreas, 6 `maestro_items`, 1 plan de muestreo y 2 registros de
  sistema de las migraciones #111/#116); no quedan garantías, muestreos, caja
  roja, WhatsApp ni ítems sintéticos de prueba. Los `.bak` de prueba del 19/12
  siguen en `db/respaldos/diario_sqlserver` (no se tocaron).
- **SQLite viva:** al comparar la base SQLite viva (incluido su WAL) contra el
  respaldo de las 06:57 se revisaron las 64 tablas: solo hubo altas (0 filas
  borradas o modificadas) en 7 tablas:
  - 19 filas de `caja_roja_registros` de Andrea Rodríguez entre 07:09:39 y
    07:21:39, que no estaban en SQL Server (SQL Server ya tenía otras con ids
    687+ desde las 07:22).
  - 1 lote ISO `D5025000149` (muestra de Valores y Cableado de Julisa Perdomo
    a las 07:10:20), con su `iso_muestreos`, `valores_muestreo_lotes` y
    `registro_cambios`.
  - 14 `produccion_lotes` y 14 `produccion_lotes_registros` de Fábrica 3
    (creados en SQLite a las 07:10:44) que ya existían equivalentes en SQL
    Server con los mismos ids y valores (creados a las 07:27:12); no se
    duplicaron.
- **Recuperación en SQL Server:** respaldo previo verificado
  `sqlserver_calidad_produccion_antes_recuperar_sqlite_20261221_074715.bak`
  (124,4 MB). En una transacción se insertaron las 19 filas de caja roja
  (nuevos ids 740-758), el lote `D5025000149`, el muestreo con id 383 (el 382
  de SQL Server ya pertenecía a `D1025001026`), su registro de
  `valores_muestreo_lotes` y el `registro_cambios` id 2799 apuntando al
  muestreo 383, con fecha local 07:10:20. Se verificaron campo a campo contra
  SQLite (la fecha de `registro_cambios` quedó en hora local, consistente con
  el resto de la tabla). FKs: 79 en total, 0 deshabilitadas y 0 no confiables.
- **Retiro de SQLite viva:** se guardó una copia final consistente en
  `db/respaldos/base_datos_sqlite_retirada_20261221_075014.db` (46,75 MB,
  `integrity_check` OK, 62 tablas comparadas sin diferencias). Los archivos
  vivos `db/base_datos.db`, `-wal` y `-shm` se borraron una vez cerrado
  DBeaver (21/12/2026); ya no queda la SQLite viva en `db/`. No se tocaron los
  respaldos diarios (06:57, etc.).
- **Comentario de `iniciar_app_sqlserver.cmd` actualizado:** se quitó el aviso
  viejo de "todavía no se ha usado en producción" y las instrucciones previas
  al corte; ahora indica el uso diario (doble clic o `npm start`) y cómo
  revertir.
- No se hizo commit; la app 3001 sigue abierta (HTTP 200).

### Cierre de pendientes menores — 21/12/2026

- **Consola de importación de Garantías con SQL Server:**
  `scripts/importar_garantias_app.js` ya no se detiene con
  `MOTOR_BD=sqlserver`. Con el `.env` actual usa `db/sqlserver/adaptador.js`
  y la base/usuario de la app (`MSSQL_DATABASE`, `MSSQL_APP_USER`); con
  `MOTOR_BD=sqlite` sigue abriendo `db/base_datos.db` como antes. Sin
  `--aplicar` solo lee; con `--aplicar` escribe en la base del `.env` (en
  producción, `calidad_produccion`) y antes hace la copia `.bak` verificada
  de `utils/importarGarantiasApp.js`. `node --check` OK y simulación contra
  `calidad_produccion`: 40 remisiones, 0 nuevos, 109 ya cargados y 4 sin
  revisar, igual que el informe de §12. No se corrió `--aplicar` porque no
  había nada nuevo que cargar.
- **`respaldar_diario.cmd` en CRLF:** convertido a fin de línea Windows
  (34 líneas, sin BOM). Como el repo usa `core.autocrlf=true`, Git guarda LF
  en el índice y el archivo queda CRLF en el disco de trabajo (no genera
  diff de contenido).
- **Reinicio diario:** no hay tarea programada de reinicio/inicio (decisión
  del 21/12/2026: el equipo permanece encendido). La única tarea de la app es
  `Plast Innova - Respaldo diario` (6:30 a. m.; la de hoy corrió aún con
  SQLite y la próxima, 22/12/2026, ya usará SQL Server).
  `reinicio_diario.cmd` quedó corregido para abrir con
  `iniciar_app_sqlserver.cmd` (antes `iniciar_app.cmd`) si se usa a mano.
- **Deuda técnica anotada (sin cambio):** las migraciones #109–#116 en SQL
  Server no van dentro de una transacción; son repetibles (comprueban qué
  falta y solo actúan sobre lo pendiente), así que si una falla a mitad se
  completa en el siguiente arranque. No se tocaron.
