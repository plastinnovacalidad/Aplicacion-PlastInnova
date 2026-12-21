// ======================== PERMISOS DISPONIBLES ========================
// Catálogo de permisos que se siembra en la base de datos al iniciar
// (tabla `permisos`). Vive aparte porque tanto db/init.js (para crearlos)
// como, en teoría, cualquier pantalla de administración futura, lo pueden
// necesitar.
const PERMISOS_DISPONIBLES = [
  { codigo: 'referencias.ver',        descripcion: 'Ver referencias e imágenes' },
  { codigo: 'referencias.crear',      descripcion: 'Crear nuevas referencias' },
  { codigo: 'referencias.editar',     descripcion: 'Editar datos de referencias' },
  // Borrado suave: oculta la referencia de las listas/búsquedas del día a
  // día, pero no borra nada de verdad (versiones, fotos y auditoría siguen
  // intactas) — quien tiene este permiso también puede restaurarla después.
  { codigo: 'referencias.eliminar',   descripcion: 'Eliminar (ocultar) y restaurar referencias de Circuitos SMD' },
  { codigo: 'versiones.crear',        descripcion: 'Subir nuevas versiones de imagen' },
  { codigo: 'recomendaciones.ver',    descripcion: 'Ver todas las recomendaciones' },
  { codigo: 'recomendaciones.crear',  descripcion: 'Enviar recomendaciones' },
  { codigo: 'recomendaciones.eliminar', descripcion: 'Eliminar recomendaciones' },
  { codigo: 'usuarios.gestionar',     descripcion: 'Crear/editar/eliminar usuarios' },
  { codigo: 'roles.gestionar',        descripcion: 'Crear/editar/eliminar roles y permisos' },
  // 04/12/2026 (MIGRACIÓN #80, pedido por Julio): se retiraron
  // 'configuracion.logo' (ninguna pantalla lo usaba) y 'gestion.ver' (solo
  // mostraba la tarjeta de WhatsApp en el inicio; no abría Gestión).
  { codigo: 'observaciones.ver',      descripcion: 'Ver observaciones de referencias' },
  { codigo: 'observaciones.editar',   descripcion: 'Editar observaciones de referencias' },
  { codigo: 'garantias.ver',          descripcion: 'Ver módulo y tablero de garantías' },
  { codigo: 'garantias.crear',        descripcion: 'Crear nuevas garantías' },
  { codigo: 'garantias.editar',       descripcion: 'Editar garantías' },
  { codigo: 'garantias.eliminar',     descripcion: 'Eliminar garantías' },
  { codigo: 'garantias.dashboard',    descripcion: 'Ver tablero analítico (Dashboard) de garantías' },
  // 09/12/2026 (pedido por Julio): Tablero de calidad (PNC × Producción).
  { codigo: 'tablero_calidad.ver',    descripcion: 'Ver el Tablero de calidad (cruce de productos no conformes y producción)' },
  // 09/12/2026 (pedido por Julio, MIGRACIÓN #90): metas fijas del Tablero de calidad.
  { codigo: 'tablero_calidad.metas',  descripcion: 'Definir las metas de % no conforme del Tablero de calidad (general y por área)' },
  // 14/12/2026 (pedido por Julio, MIGRACIÓN #96): flujo de rechazos.
  { codigo: 'tablero_calidad.prefijos', descripcion: 'Editar los prefijos de motivo y áreas origen del mapa de flujo de rechazos (Tablero de calidad)' },
  // 09/12/2026 (pedido por Julio): botón "Importar desde app de Garantías".
  { codigo: 'garantias.importar',     descripcion: 'Importar garantías desde la app de Garantías (subir el respaldo y cargar)' },
  { codigo: 'portal.volver',          descripcion: 'Ver botón para volver al portal principal' },
  { codigo: 'whatsapp.bot.ver',       descripcion: 'Ver registros y sesiones del bot de WhatsApp' },
  { codigo: 'whatsapp.bot.gestionar', descripcion: 'Gestionar sesiones y resumen del bot de WhatsApp' },
  { codigo: 'metrologia.ver',             descripcion: 'Ver módulo de metrología y planos' },
  { codigo: 'metrologia.inspeccionar',    descripcion: 'Realizar inspecciones y registrar medidas' },
  { codigo: 'metrologia.versiones',       descripcion: 'Subir y gestionar nuevas versiones de planos' },
  { codigo: 'metrologia.historial',       descripcion: 'Ver historial de inspecciones' },
  { codigo: 'metrologia.auditoria',       descripcion: 'Ver registro de cambios y auditoría' },
  { codigo: 'metrologia.crear_referencia',descripcion: 'Crear nuevas referencias de moldes' },
  { codigo: 'metrologia.editar_cotas',    descripcion: 'Agregar o editar cotas y tolerancias' },
  { codigo: 'metrologia.eliminar_cotas',  descripcion: 'Eliminar cotas y tolerancias' },
  // 16/12/2026 (pedido por Julio): eliminar inspecciones guardadas del
  // historial de Metrología de planos (con sus medidas y fotos de evidencia).
  { codigo: 'metrologia.eliminar_inspecciones', descripcion: 'Eliminar inspecciones del historial de metrología (con sus medidas y fotos de evidencia)' },
  // 07/12/2026 (pedido por Julio): corregir la observación de una inspección
  // ya guardada (con motivo; cada cambio queda registrado).
  // 07/12/2026 (MIGRACIÓN #88): también escribe/cambia la observación fija de cada referencia.
  // 09/12/2026: incluye ver la observación y su historial de cambios.
  { codigo: 'metrologia.editar_observacion', descripcion: 'Escribir o cambiar la observación fija de una referencia y ver su historial de cambios (y corregir la de inspecciones anteriores)' },
  // 09/12/2026 (MIGRACIÓN #89, pedido por Julio): solo ver la observación
  // (texto, quién y cuándo), sin historial ni edición.
  { codigo: 'metrologia.ver_observacion', descripcion: 'Ver la observación fija de una referencia (y la de inspecciones anteriores), sin editarla' },
  // 07/12/2026 (pedido por Julio): tablero "Máquinas – Metrología" (cuántas
  // inspecciones tiene cada una de las 22 máquinas en el día y si fueron
  // conformes). Solo consulta.
  { codigo: 'metrologia.tablero_maquinas', descripcion: 'Ver el tablero de máquinas de metrología (inspecciones del día por máquina)' },
  // Antes se usaba en el frontend (Public/metrologia.html) sin estar en este
  // catálogo, así que ninguna pantalla de administración podía asignarlo o
  // quitarlo a propósito — quedaba como un permiso "invisible". Funciona
  // como interruptor maestro: quien lo tenga puede hacer cualquier cosa en
  // metrología sin necesitar además cada permiso específico de arriba.
  { codigo: 'metrologia.gestion',         descripcion: 'Acceso completo a todas las funciones de metrología (equivale a tener todos los permisos de este módulo)' },
  // Módulo de Muestreos ISO 2859-1 (Recepción y Producción).
  { codigo: 'iso2859.ver',           descripcion: 'Ver módulo de muestreos ISO 2859, dashboard e historial' },
  { codigo: 'iso2859.crear_lote',    descripcion: 'Crear lotes y revisiones de inspección' },
  { codigo: 'iso2859.muestrear',     descripcion: 'Realizar muestreos (Primera Pieza, En Proceso, Auditoría Final)' },
  { codigo: 'iso2859.cambiar_plan',  descripcion: 'Cambiar el plan de muestreo (Normal/Reforzada/Reducida) de una referencia' },
  { codigo: 'iso2859.reportes',      descripcion: 'Ver y descargar reportes PDF de muestreos, lotes y trazabilidad' },
  { codigo: 'iso2859.gestion',       descripcion: 'Acceso completo a todas las funciones de muestreos ISO 2859 (equivale a tener todos los permisos de este módulo)' },
  // Pestaña "Catálogos" dentro de Gestión: editar catálogos de referencia
  // (defectos ISO 2859, causales de garantías, áreas de inspección, planes
  // de muestreo, y ahora también causas raíz posibles y sus medidas
  // posibles de Producción) desde la propia aplicación, sin tener que abrir
  // la base de datos con un programa aparte. Es un permiso separado de los
  // "gestion" de cada módulo porque cruza varios módulos a la vez.
  { codigo: 'catalogos.gestionar',   descripcion: 'Editar catálogos del sistema (defectos ISO, causales de garantías, áreas, planes de muestreo, causas y medidas de Producción)' },
  // MIGRACIÓN #65 (27/11/2026): tabla única de referencias. Consultarla no
  // pide permiso. MIGRACIÓN #109 (18/12/2026): ya no se carga el CSV del
  // ERP; las referencias se agregan y editan a mano con este permiso (antes
  // 'maestro.cargar').
  { codigo: 'maestro.editar',        descripcion: 'Agregar y editar referencias de la tabla única de referencias (Gestión → Referencias)' },
  // Pestaña "Registro de Cambios" dentro de Gestión: ver la bitácora global
  // de quién creó/editó/eliminó qué en todo el sistema (catálogos, roles,
  // usuarios, garantías, referencias SMD, planos de metrología, planes de
  // muestreo ISO). Es de solo lectura — no permite deshacer ni editar nada,
  // por eso es un permiso aparte y más liviano que 'catalogos.gestionar'.
  { codigo: 'auditoria.ver',         descripcion: 'Ver el registro global de cambios (auditoría) de todo el sistema' },
  // 04/12/2026: 'calidad.ver' (Producción por Fábrica) se quitó con el
  // módulo; la MIGRACIÓN #79 lo borra de los roles y del catálogo.
  // Módulo "Valores y Cableado" (Electrónica): ficha de valores eléctricos
  // medidos y configuración de cableado por referencia/color/versión de
  // Circuitos SMD. '.ver' es de solo lectura; '.gestion' habilita editar los
  // valores/cableado y subir fotos de cableado (crear la referencia+color+
  // versión en sí y su foto de circuito se sigue haciendo desde la pantalla
  // de Referencias de Circuitos SMD — es el mismo catálogo, no se duplica
  // esa pantalla aquí).
  { codigo: 'valores_cableado.ver',  descripcion: 'Ver el módulo de Valores y Cableado (valores eléctricos y configuración de cableado)' },
  { codigo: 'valores_cableado.gestion', descripcion: 'Crear/editar valores eléctricos, configuración de cableado y fotos de cableado en el módulo de Valores y Cableado' },
  // MIGRACIÓN #78 (03/12/2026, pedido por Julio): qué partes de la ficha ve
  // cada quien. 'valores_cableado.ver' sigue siendo para entrar y ver la lista;
  // 'valores_cableado.gestion' ve todo.
  { codigo: 'valores_cableado.especificaciones', descripcion: 'Valores y Cableado: ver las especificaciones de cableado (cortar puntas, referencia cable, posición punto, empujar cables)' },
  { codigo: 'valores_cableado.foto_circuito',    descripcion: 'Valores y Cableado: ver la foto del circuito' },
  { codigo: 'valores_cableado.foto_cableado',    descripcion: 'Valores y Cableado: ver la foto de la forma de cableado' },
  { codigo: 'valores_cableado.foto_organizacion_canastas', descripcion: 'Valores y Cableado: ver la foto de la organización del circuito en la canasta' },
  { codigo: 'valores_cableado.revision',         descripcion: 'Valores y Cableado: ver los valores de Revisión (14 V)' },
  { codigo: 'valores_cableado.prueba_minimo',    descripcion: 'Valores y Cableado: ver los valores de Prueba Mínimo' },
  { codigo: 'valores_cableado.prueba_maximo',    descripcion: 'Valores y Cableado: ver los valores de Prueba Máximo' },
  { codigo: 'valores_cableado.observaciones',    descripcion: 'Valores y Cableado: ver el panel de Observaciones y Recomendaciones (además se necesitan observaciones.ver / recomendaciones.*)' },
  // MIGRACIÓN #97 (14/12/2026, pedido por Julio): registrar muestreos ISO
  // 2859-1 desde la propia ficha de Valores y Cableado (botón "Hacer
  // muestreo"), sin tener que entrar al módulo de Muestreos ISO. Es un
  // permiso aparte para poder dar solo lectura a quien no muestrea.
  { codigo: 'valores_cableado.muestrear',        descripcion: 'Valores y Cableado: registrar muestreos ISO 2859-1 (plan, hallazgos y decisión) desde la ficha' },
  // MIGRACIÓN #63 (24/11/2026, pedido por Julio): se eliminó por completo
  // el módulo Reportes (Comunicados, Problemas y Trazabilidad de
  // soluciones), con sus tablas. Sus permisos (reportes.*, problemas.* y
  // produccion.trazabilidad.*) se quitaron de esta lista y la migración los
  // borra de la base y de los roles.
  // Módulo "Caja roja" (MIGRACIÓN #53, 10/11, pedido por Julio): registro
  // de piezas que van a la caja roja (referencia + lote + cantidad, por
  // área). Tres permisos separados para poder dar a un operario solo la
  // capacidad de registrar, sin ver lo que registraron los demás ni poder
  // borrar nada.
  { codigo: 'caja_roja.registrar',  descripcion: 'Registrar piezas en Caja roja (pestaña Cargar registros)' },
  { codigo: 'caja_roja.ver',        descripcion: 'Consultar y exportar los registros de Caja roja de todas las áreas' },
  { codigo: 'caja_roja.gestion',    descripcion: 'Editar y eliminar registros de Caja roja de cualquier persona y actualizar el maestro de referencias (CSV del ERP)' },
  // Módulo "Liberación de producto" (MIGRACIÓN #56, 23/11/2026, pedido por
  // Julio): formato con fotos y PDF. Un registro solo lo puede editar quien
  // lo creó (con liberacion.registrar); 'gestion' solo elimina.
  { codigo: 'liberacion.registrar', descripcion: 'Crear liberaciones de producto, ver las propias y editar las que creó' },
  { codigo: 'liberacion.ver',       descripcion: 'Consultar las liberaciones de producto de todas las personas (sin editar)' },
  { codigo: 'liberacion.gestion',   descripcion: 'Eliminar liberaciones de producto' },
  // Salidas No Conformes (MIGRACIÓN #61, 24/11/2026). El análisis (ideas,
  // soluciones, acciones, firmas) es de trabajo en equipo: lo puede hacer
  // cualquiera con snc.registrar. 'gestion' además edita el registro de
  // cualquier persona, reabre y elimina.
  { codigo: 'snc.registrar', descripcion: 'Registrar salidas no conformes, aportar al análisis de causas, acciones y firmas' },
  { codigo: 'snc.ver',       descripcion: 'Consultar las salidas no conformes (sin editar)' },
  { codigo: 'snc.gestion',   descripcion: 'Editar cualquier salida no conforme, cerrarla o reabrirla y eliminarla' },
  // Novedades de planta (MIGRACIÓN #68, 30/11/2026, pedido por Julio):
  // hallazgos de la ronda diaria. Cualquiera con acceso al módulo reporta.
  { codigo: 'novedades.reportar', descripcion: 'Novedades de planta: ver, reportar con foto, compartir y marcar como corregida' },
  { codigo: 'novedades.gestion',  descripcion: 'Novedades de planta: verificar (cerrar), reabrir, editar cualquiera y eliminar' },
  // 10/12/2026 (pedido por Julio, MIGRACIÓN #93): sin este permiso, quien
  // solo reporta ve únicamente las novedades que reportó.
  { codigo: 'novedades.ver_todas', descripcion: 'Novedades de planta: ver las novedades de todos (sin este permiso, solo las que reportó)' },
  // Inspección de almacén (MIGRACIÓN #72, 01/12/2026, pedido por Julio).
  { codigo: 'inspecciones.registrar', descripcion: 'Inspección de almacén: hacer inspecciones, registrar hallazgos con foto y cerrarlas con la firma del almacén' },
  { codigo: 'inspecciones.ver',       descripcion: 'Inspección de almacén: consultar inspecciones e informes (sin editar)' },
  { codigo: 'inspecciones.gestion',   descripcion: 'Inspección de almacén: trabajar en inspecciones de otros, reabrirlas y eliminarlas' },
  // Formularios digitales (MIGRACIÓN #73, 01/12/2026, pedido por Julio):
  // SG-F-011, SG-F-006 y Explicación de procesos, con PDF en la carpeta de
  // formatos de Calidad. Un formulario lo edita quien lo creó (con
  // formatos.registrar); 'gestion' edita y elimina el de cualquier persona.
  { codigo: 'formatos.registrar', descripcion: 'Formularios digitales: llenar formularios, generar el PDF, ver los propios y editar los que creó' },
  { codigo: 'formatos.ver',       descripcion: 'Formularios digitales: consultar los formularios guardados de todas las personas (sin editar)' },
  { codigo: 'formatos.gestion',   descripcion: 'Formularios digitales: editar y eliminar los formularios de cualquier persona' },
  // Reporte informativo (MIGRACIÓN #76, 03/12/2026, pedido por Julio):
  // comunicados de Calidad con foto y texto que salen como imagen.
  { codigo: 'informativo.crear', descripcion: 'Reporte informativo: crear reportes (imagen a WhatsApp y a la carpeta), editar y eliminar los propios y ver todos' },
  { codigo: 'informativo.ver',   descripcion: 'Reporte informativo: consultar los reportes y sus imágenes (sin crear)' },
  // Consulta de lotes (03/12/2026, pedido por Julio): lotes de los libros
  // de producción de la NAS (lectura directa, sin Excel ni base de datos).
  { codigo: 'lotes.consultar',  descripcion: 'Consulta de lotes: buscar un lote en los libros de producción' },
  { codigo: 'lotes.actualizar', descripcion: 'Consulta de lotes: además, volver a leer los libros de producción (Actualizar datos)' },
  // Inventario de almacenes (03/12/2026, pedido por Julio): Almacén 3 y
  // Almacén 15 leídos directamente de sus libros (sin Excel ni base de datos).
  { codigo: 'inventario.consultar',  descripcion: 'Inventario de almacenes: consultar el inventario del Almacén 3 y del Almacén 15' },
  { codigo: 'inventario.actualizar', descripcion: 'Inventario de almacenes: además, volver a leer los archivos de inventario (Actualizar datos)' },
  // Productos no conformes (04/12/2026, pedido por Julio): PNC de 8 archivos
  // de calidad leídos directamente (sin Excel ni base de datos).
  { codigo: 'pnc.consultar',  descripcion: 'Productos no conformes: consultar y analizar los PNC de fábricas, alistamiento, inyección, cableado y superficie' },
  { codigo: 'pnc.actualizar', descripcion: 'Productos no conformes: además, volver a leer los archivos (Actualizar datos)' },
  // Producción (05/12/2026, pedido por Julio): lo producido en planta, de los
  // 9 libros de rendimiento leídos directamente (sin Excel ni base de datos).
  { codigo: 'produccion.consultar',  descripcion: 'Producción: consultar y analizar lo producido (el % no conforme pide además permiso de Productos no conformes)' },
  { codigo: 'produccion.actualizar', descripcion: 'Producción: además, volver a leer los archivos de rendimiento (Actualizar datos)' },
];

module.exports = { PERMISOS_DISPONIBLES };
