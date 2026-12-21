// ========================================================================
// Explicación de cada permiso para Gestión → Roles (04/12/2026, diseño
// elegido por Julio: "se ve como P2, explica como P1").
//
// Por cada módulo: qué hace cada permiso en palabras simples (Para quién /
// Va a ver / Va a poder / No podrá) y un dibujo del módulo por bloques que
// se pintan "lo ve" o "no lo ve" según los permisos marcados.
//
// IMPORTANTE: estos textos se escribieron leyendo lo que exige el servidor
// (routes/*.js) y lo que muestra cada pantalla (Public/js/*/app.js y los
// .html). Si se cambia lo que hace un permiso en el código, hay que
// actualizar aquí su explicación. Este archivo NO da ni quita permisos:
// solo los explica; quien decide es el servidor.
//
// Un permiso nuevo que no esté aquí no se pierde: el editor lo muestra en
// "Otros permisos" con la descripción que trae de settings/permisos.js.
// ========================================================================
(function () {
  // t(o, 'a', 'b') = ¿tiene alguno de esos permisos marcados?
  const t = (o, ...codigos) => codigos.some(c => !!o[c]);

  // 04/12/2026: mismas áreas y colores del inicio (index.html).
  const AREAS = {
    planta: { nombre: 'Calidad en planta', color: '#00753A', tinte: '#E0F2E8' },
    garantias: { nombre: 'Garantías', color: '#B00000', tinte: '#FFECEC' },
    graficas: { nombre: 'Gráficas', color: '#A35208', tinte: '#FDEEDB' },
    electronica: { nombre: 'Electrónica', color: '#233685', tinte: '#EEF1FA' },
    piezas: { nombre: 'Piezas plásticas', color: '#005E9C', tinte: '#E0EEF8' },
    consultas: { nombre: 'Consultas', color: '#22272F', tinte: '#EEF0F4' },
    bot: { nombre: 'Bot', color: '#0E7490', tinte: '#E0F2F4' },
    sistema: { nombre: 'Administración del sistema', color: '#363D4A', tinte: '#EEF0F4' }
  };

  const MODULOS = [
    // ------------------------------------------------------------ Caja roja
    {
      id: 'caja', area: 'planta', nombre: 'Caja roja', icono: 'fa-solid fa-box',
      perms: [
        { codigo: 'caja_roja.registrar', titulo: 'Registrar piezas', para: 'quien está en planta y aparta piezas en la caja roja.',
          vera: ['Caja roja en su inicio', 'La pestaña Cargar registros', 'En Consultar, solo sus propios registros'],
          hace: ['Registrar piezas con referencia, cantidad y lote', 'Corregir los registros que él mismo hizo', 'Registrar sin señal: se envían al volver la red'],
          nopuede: ['ver lo que registraron otras personas', 'ver el reporte semanal', 'eliminar registros'] },
        { codigo: 'caja_roja.ver', titulo: 'Consultar todo y ver el reporte semanal', para: 'jefes, analistas y Calidad que revisan todas las áreas.',
          vera: ['En Consultar, los registros de todas las personas y áreas', 'La pestaña Reporte semanal'],
          hace: ['Filtrar por fechas, área y referencia', 'Exportar a CSV', 'Sacar el resumen semanal en PDF'],
          nopuede: ['registrar piezas', 'editar o eliminar registros'] },
        { codigo: 'caja_roja.gestion', titulo: 'Corregir y eliminar lo de cualquiera', para: 'solo quien administra Caja roja.',
          vera: ['Todo lo de Consultar y el Reporte semanal', 'Editar y Eliminar en todos los registros'],
          hace: ['Corregir registros de cualquier persona', 'Eliminar registros'],
          aviso: 'Puede cambiar y borrar registros de otras personas.' }
      ],
      presets: [['Operario', ['caja_roja.registrar']], ['Supervisor', ['caja_roja.registrar', 'caja_roja.ver']], ['Administrador', ['caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion']]],
      acceso: o => t(o, 'caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion'),
      bloques: [
        { n: 'Pestaña Cargar registros', ic: 'fa-plus', col: 'span 2', h: 54, ve: o => t(o, 'caja_roja.registrar'), por: ['caja_roja.registrar'] },
        { n: o => t(o, 'caja_roja.ver', 'caja_roja.gestion') ? 'Consultar (todos)' : 'Consultar (solo lo suyo)', ic: 'fa-magnifying-glass', col: 'span 2', h: 54, ve: o => t(o, 'caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion'), por: ['caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion'] },
        { n: 'Reporte semanal', ic: 'fa-chart-column', col: 'span 2', h: 54, ve: o => t(o, 'caja_roja.ver', 'caja_roja.gestion'), por: ['caja_roja.ver', 'caja_roja.gestion'] },
        { n: 'Formulario: referencia, cantidad y lote', ic: 'fa-box', col: 'span 3', h: 96, ve: o => t(o, 'caja_roja.registrar'), por: ['caja_roja.registrar'] },
        { n: 'Registros de todas las personas', ic: 'fa-table-list', col: 'span 3', h: 96, ve: o => t(o, 'caja_roja.ver', 'caja_roja.gestion'), por: ['caja_roja.ver', 'caja_roja.gestion'] },
        { n: 'Exportar CSV y resumen PDF', ic: 'fa-file-arrow-down', col: 'span 3', h: 56, ve: o => t(o, 'caja_roja.ver', 'caja_roja.gestion'), por: ['caja_roja.ver', 'caja_roja.gestion'] },
        { n: 'Editar y eliminar de otros', ic: 'fa-pen-to-square', col: 'span 3', h: 56, ve: o => t(o, 'caja_roja.gestion'), por: ['caja_roja.gestion'] }
      ]
    },
    // ------------------------------------------------- Liberación de producto
    {
      id: 'lib', area: 'planta', nombre: 'Liberación de producto', icono: 'fa-solid fa-clipboard-check',
      perms: [
        { codigo: 'liberacion.registrar', titulo: 'Hacer liberaciones y rechazos', para: 'quien libera o rechaza producto en planta.',
          vera: ['La pestaña Registrar', 'Sus propias liberaciones y rechazos'],
          hace: ['Crear liberaciones y rechazos con fotos', 'Sacar el PDF', 'Editar los que él creó'],
          nopuede: ['ver los de otras personas', 'eliminar'] },
        { codigo: 'liberacion.ver', titulo: 'Consultar las de todos', para: 'jefes y Calidad que revisan.',
          vera: ['Las liberaciones y rechazos de todas las personas'], hace: ['Buscar por documento o por referencia', 'Abrir los PDF'],
          nopuede: ['crear ni editar'] },
        { codigo: 'liberacion.gestion', titulo: 'Eliminar liberaciones', para: 'solo quien administra el módulo.',
          vera: ['Las liberaciones de todas las personas', 'El botón Eliminar'], hace: ['Eliminar liberaciones y rechazos (queda en el registro de cambios)'],
          aviso: 'Puede borrar documentos de otras personas.' }
      ],
      presets: [['Inspector', ['liberacion.registrar']], ['Jefe', ['liberacion.ver']], ['Administrador', ['liberacion.registrar', 'liberacion.ver', 'liberacion.gestion']]],
      acceso: o => t(o, 'liberacion.registrar', 'liberacion.ver', 'liberacion.gestion'),
      bloques: [
        { n: 'Pestaña Registrar', ic: 'fa-plus', col: 'span 3', h: 54, ve: o => t(o, 'liberacion.registrar'), por: ['liberacion.registrar'] },
        { n: o => t(o, 'liberacion.ver', 'liberacion.gestion') ? 'Liberados (todos)' : 'Liberados (solo los suyos)', ic: 'fa-magnifying-glass', col: 'span 3', h: 54, ve: o => t(o, 'liberacion.registrar', 'liberacion.ver', 'liberacion.gestion'), por: ['liberacion.registrar', 'liberacion.ver', 'liberacion.gestion'] },
        { n: 'Formulario con fotos', ic: 'fa-camera', col: 'span 3', h: 96, ve: o => t(o, 'liberacion.registrar'), por: ['liberacion.registrar'] },
        { n: 'Editar las suyas', ic: 'fa-pen', col: 'span 3', h: 96, ve: o => t(o, 'liberacion.registrar'), por: ['liberacion.registrar'] },
        { n: 'Ver PDF', ic: 'fa-file-pdf', col: 'span 3', h: 56, ve: o => t(o, 'liberacion.registrar', 'liberacion.ver', 'liberacion.gestion'), por: ['liberacion.registrar', 'liberacion.ver', 'liberacion.gestion'] },
        { n: 'Botón Eliminar', ic: 'fa-trash', col: 'span 3', h: 56, ve: o => t(o, 'liberacion.gestion'), por: ['liberacion.gestion'] }
      ]
    },
    // ------------------------------------------------------------- Muestreo
    {
      id: 'iso', area: 'planta', nombre: 'Muestreo', icono: 'fa-solid fa-flask',
      perms: [
        { codigo: 'iso2859.ver', titulo: 'Ver tablero e historial', para: 'quien consulta resultados: jefes y Calidad.',
          vera: ['La pestaña Dashboard', 'La pestaña Historial'], hace: ['Consultar resultados', 'Compartir la imagen de un muestreo'],
          nopuede: ['muestrear ni crear lotes'] },
        { codigo: 'iso2859.crear_lote', grupo: 'Qué puede hacer', titulo: 'Crear lotes', para: 'quien abre los lotes que se van a auditar.',
          vera: ['La pestaña Nuevo muestreo'], hace: ['Crear lotes y revisiones de inspección'], nopuede: ['registrar el resultado del muestreo'] },
        { codigo: 'iso2859.muestrear', titulo: 'Hacer muestreos', para: 'inspectores que auditan el lote.',
          vera: ['La pestaña Nuevo muestreo'], hace: ['Registrar la auditoría del lote', 'Cerrar lotes y elegir el tratamiento de un rechazo'] },
        { codigo: 'iso2859.cambiar_plan', titulo: 'Cambiar el plan de muestreo', para: 'quien decide si una referencia pasa a Normal, Reforzada o Reducida.',
          vera: ['La opción de cambiar plan'], hace: ['Cambiar el plan de muestreo de una referencia'] },
        { codigo: 'iso2859.reportes', titulo: 'Reportes PDF', para: 'quien necesita los reportes formales.',
          vera: ['La pestaña Reportes'], hace: ['Descargar los PDF de muestreos, lotes y trazabilidad'] },
        { codigo: 'iso2859.gestion', grupo: 'Todo el módulo', titulo: 'Todo en Muestreo', para: 'solo quien administra el módulo.',
          vera: ['Todas las pestañas'], hace: ['Todo lo anterior junto, sin marcar uno por uno'], aviso: 'Equivale a tener todos los permisos de Muestreo.' }
      ],
      presets: [['Consulta', ['iso2859.ver']], ['Inspector', ['iso2859.ver', 'iso2859.crear_lote', 'iso2859.muestrear']], ['Jefe de calidad', ['iso2859.ver', 'iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.cambiar_plan', 'iso2859.reportes']]],
      acceso: o => t(o, 'iso2859.ver', 'iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.cambiar_plan', 'iso2859.reportes', 'iso2859.gestion'),
      notaAcceso: 'Con cualquiera de estos permisos le aparece Muestreo en el inicio; adentro solo ve las pestañas que se le dan.',
      bloques: [
        { n: 'Dashboard', ic: 'fa-chart-line', col: 'span 2', h: 80, ve: o => t(o, 'iso2859.ver', 'iso2859.gestion') || (t(o, 'iso2859.cambiar_plan') && !t(o, 'iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.reportes')), por: ['iso2859.ver', 'iso2859.gestion', 'iso2859.cambiar_plan'] },
        { n: 'Nuevo muestreo', ic: 'fa-plus', col: 'span 2', h: 80, ve: o => t(o, 'iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.gestion'), por: ['iso2859.crear_lote', 'iso2859.muestrear', 'iso2859.gestion'] },
        { n: 'Historial', ic: 'fa-table-list', col: 'span 2', h: 80, ve: o => t(o, 'iso2859.ver', 'iso2859.gestion'), por: ['iso2859.ver', 'iso2859.gestion'] },
        { n: 'Registrar resultado del lote', ic: 'fa-flask', col: 'span 3', h: 72, ve: o => t(o, 'iso2859.muestrear', 'iso2859.gestion'), por: ['iso2859.muestrear', 'iso2859.gestion'] },
        { n: 'Cambiar plan de muestreo', ic: 'fa-sliders', col: 'span 3', h: 72, ve: o => t(o, 'iso2859.cambiar_plan', 'iso2859.gestion'), por: ['iso2859.cambiar_plan', 'iso2859.gestion'] },
        { n: 'Reportes PDF', ic: 'fa-file-pdf', col: '1 / -1', h: 56, ve: o => t(o, 'iso2859.reportes', 'iso2859.gestion'), por: ['iso2859.reportes', 'iso2859.gestion'] }
      ]
    },
    // --------------------------------------------------- Novedades de planta
    {
      id: 'nov', area: 'planta', nombre: 'Novedades de planta', icono: 'fa-solid fa-binoculars',
      perms: [
        { codigo: 'novedades.reportar', titulo: 'Reportar novedades', para: 'quien hace la ronda en planta.',
          vera: ['Novedades en su inicio', 'Las novedades que él reportó y su Análisis (todas, si además tiene "Ver todas")'], hace: ['Reportar hallazgos con foto', 'Editar las que él reportó', 'Compartir por WhatsApp'],
          nopuede: ['editar las de otros', 'eliminar'] },
        // 10/12/2026 (MIGRACIÓN #93): ver las de todos.
        { codigo: 'novedades.ver_todas', titulo: 'Ver todas las novedades', para: 'supervisores y Calidad, que siguen lo que reportan todos.',
          vera: ['Las novedades de todas las personas', 'El Análisis con todas las novedades'], hace: ['Consultar las novedades de otros'], nopuede: ['editar ni eliminar las de otros (eso es "Editar y eliminar cualquiera")'],
          nota: 'Sin este permiso, quien reporta ve solo lo que él reportó.' },
        { codigo: 'novedades.gestion', titulo: 'Editar y eliminar cualquiera', para: 'solo quien administra el módulo.',
          vera: ['Todo el módulo'], hace: ['Reportar', 'Editar cualquier novedad', 'Eliminar novedades'], aviso: 'Puede cambiar y borrar novedades de otras personas.' }
      ],
      presets: [['Ronda de planta', ['novedades.reportar']], ['Supervisor', ['novedades.reportar', 'novedades.ver_todas']], ['Administrador', ['novedades.reportar', 'novedades.ver_todas', 'novedades.gestion']]],
      acceso: o => t(o, 'novedades.reportar', 'novedades.gestion'),
      notaAcceso: 'El botón «Pasar a SNC» aparece solo si además tiene «Registrar salidas no conformes».',
      bloques: [
        { n: o => t(o, 'novedades.ver_todas', 'novedades.gestion') ? 'Lista de novedades (todas)' : 'Lista de novedades (solo las suyas)', ic: 'fa-list', col: 'span 3', h: 80, ve: o => t(o, 'novedades.reportar', 'novedades.gestion'), por: ['novedades.reportar', 'novedades.ver_todas', 'novedades.gestion'] },
        { n: 'Análisis', ic: 'fa-chart-column', col: 'span 3', h: 80, ve: o => t(o, 'novedades.reportar', 'novedades.gestion'), por: ['novedades.reportar', 'novedades.gestion'] },
        { n: 'Reportar con foto', ic: 'fa-camera', col: 'span 3', h: 72, ve: o => t(o, 'novedades.reportar', 'novedades.gestion'), por: ['novedades.reportar', 'novedades.gestion'] },
        { n: 'Pasar a SNC', ic: 'fa-arrow-right', col: 'span 3', h: 72, ve: o => t(o, 'snc.registrar') && t(o, 'novedades.reportar', 'novedades.gestion'), por: ['snc.registrar'] },
        { n: 'Editar y eliminar de otros', ic: 'fa-pen-to-square', col: '1 / -1', h: 56, ve: o => t(o, 'novedades.gestion'), por: ['novedades.gestion'] }
      ]
    },
    // ------------------------------------------------- Inspección de almacén
    {
      id: 'insp', area: 'planta', nombre: 'Inspección de almacén', icono: 'fa-solid fa-warehouse',
      perms: [
        { codigo: 'inspecciones.registrar', titulo: 'Hacer inspecciones', para: 'quien inspecciona los almacenes.',
          vera: ['Las inspecciones de todos y sus PDF'], hace: ['Hacer inspecciones con hallazgos y foto', 'Cerrarlas con la firma del almacén', 'Trabajar sin señal'],
          nopuede: ['seguir la inspección de otra persona', 'reabrir o eliminar'] },
        { codigo: 'inspecciones.ver', titulo: 'Consultar inspecciones', para: 'jefes de almacén y Calidad.',
          vera: ['Las inspecciones de todos y sus PDF'], hace: ['Consultar los informes'], nopuede: ['inspeccionar'] },
        { codigo: 'inspecciones.gestion', titulo: 'Administrar inspecciones', para: 'solo quien administra el módulo.',
          vera: ['Todo el módulo'], hace: ['Trabajar en inspecciones de otros', 'Reabrir y eliminar inspecciones'], aviso: 'Puede reabrir y borrar inspecciones de otras personas.' }
      ],
      presets: [['Inspector', ['inspecciones.registrar']], ['Jefe de almacén', ['inspecciones.ver']], ['Administrador', ['inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion']]],
      acceso: o => t(o, 'inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'),
      bloques: [
        { n: 'Lista de inspecciones', ic: 'fa-list', col: 'span 3', h: 80, ve: o => t(o, 'inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'), por: ['inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'] },
        { n: 'Ver PDF', ic: 'fa-file-pdf', col: 'span 3', h: 80, ve: o => t(o, 'inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'), por: ['inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'] },
        { n: 'Nueva inspección y hallazgos', ic: 'fa-plus', col: 'span 3', h: 72, ve: o => t(o, 'inspecciones.registrar', 'inspecciones.gestion'), por: ['inspecciones.registrar', 'inspecciones.gestion'] },
        { n: 'Firma y cierre', ic: 'fa-signature', col: 'span 3', h: 72, ve: o => t(o, 'inspecciones.registrar', 'inspecciones.gestion'), por: ['inspecciones.registrar', 'inspecciones.gestion'] },
        { n: 'Reabrir y eliminar', ic: 'fa-rotate-left', col: '1 / -1', h: 56, ve: o => t(o, 'inspecciones.gestion'), por: ['inspecciones.gestion'] }
      ]
    },
    // ------------------------------------------------- Salidas no conformes
    {
      id: 'snc', area: 'planta', nombre: 'Salidas no conformes', icono: 'fa-solid fa-triangle-exclamation',
      perms: [
        { codigo: 'snc.registrar', titulo: 'Registrar salidas no conformes', para: 'quien reporta y trabaja una SNC.',
          vera: ['Las SNC que él registró'], hace: ['Registrar SNC con fotos', 'Aportar al análisis de causas, acciones y firmas en las suyas', 'Pasar una novedad de planta a SNC'],
          nopuede: ['ver las SNC de otras personas', 'cerrar, reabrir ni eliminar'] },
        { codigo: 'snc.ver', titulo: 'Entrar a Salidas no conformes', para: 'quien solo necesita tener el módulo en su inicio.',
          vera: ['El módulo en su inicio', 'Ninguna SNC (solo vería las que él registrara)'], hace: ['Entrar al módulo'],
          nopuede: ['ver las SNC de otras personas', 'registrar'],
          nota: 'Por decisión de Julio (04/12/2026) este permiso solo deja entrar. Para ver las SNC de todos hace falta «Administrar».' },
        { codigo: 'snc.gestion', titulo: 'Administrar salidas no conformes', para: 'Calidad, que hace el seguimiento de todas.',
          vera: ['Todas las SNC', 'El panel de seguimiento (causas, acciones y verificaciones)'], hace: ['Editar cualquier SNC', 'Cerrar, reabrir y eliminar'],
          aviso: 'Puede cerrar y borrar SNC de otras personas.' }
      ],
      presets: [['Reporta', ['snc.registrar']], ['Calidad', ['snc.registrar', 'snc.gestion']]],
      acceso: o => t(o, 'snc.registrar', 'snc.ver', 'snc.gestion'),
      bloques: [
        { n: 'Registrar SNC', ic: 'fa-plus', col: 'span 3', h: 72, ve: o => t(o, 'snc.registrar'), por: ['snc.registrar'] },
        { n: o => t(o, 'snc.gestion') ? 'Lista: todas las SNC' : 'Lista: solo las suyas', ic: 'fa-list', col: 'span 3', h: 72, ve: o => t(o, 'snc.registrar', 'snc.ver', 'snc.gestion'), por: ['snc.registrar', 'snc.ver', 'snc.gestion'] },
        { n: 'Análisis, acciones y firmas', ic: 'fa-diagram-project', col: 'span 3', h: 72, ve: o => t(o, 'snc.registrar', 'snc.gestion'), por: ['snc.registrar', 'snc.gestion'] },
        { n: 'Panel de seguimiento', ic: 'fa-bell', col: 'span 3', h: 72, ve: o => t(o, 'snc.gestion'), por: ['snc.gestion'] },
        { n: 'Cerrar, reabrir y eliminar', ic: 'fa-lock', col: '1 / -1', h: 56, ve: o => t(o, 'snc.gestion'), por: ['snc.gestion'] }
      ]
    },
    // -------------------------------------------------- Formularios digitales
    {
      id: 'form', area: 'planta', nombre: 'Formularios digitales', icono: 'fa-solid fa-file-signature',
      perms: [
        { codigo: 'formatos.registrar', titulo: 'Llenar formularios', para: 'quien diligencia los formatos de Calidad.',
          vera: ['Formularios digitales en su inicio', 'Sus propios formularios guardados'], hace: ['Llenar formularios y generar el PDF', 'Editar los que él creó', 'Borrar los suyos que aún no tienen PDF'],
          nopuede: ['ver los formularios de otras personas'] },
        { codigo: 'formatos.ver', titulo: 'Consultar los de todos', para: 'jefes y Calidad que revisan.', vera: ['Los formularios guardados de todas las personas'], hace: ['Abrir y descargar los PDF'], nopuede: ['llenar ni editar'] },
        { codigo: 'formatos.gestion', titulo: 'Editar y eliminar cualquiera', para: 'solo quien administra los formatos.', vera: ['Todos los formularios'], hace: ['Editar y eliminar formularios de cualquier persona'], aviso: 'Puede cambiar y borrar formularios de otras personas.' }
      ],
      presets: [['Diligencia', ['formatos.registrar']], ['Revisa', ['formatos.ver']], ['Administrador', ['formatos.registrar', 'formatos.ver', 'formatos.gestion']]],
      acceso: o => t(o, 'formatos.registrar', 'formatos.ver', 'formatos.gestion'),
      bloques: [
        { n: 'Llenar formulario', ic: 'fa-file-signature', col: 'span 3', h: 88, ve: o => t(o, 'formatos.registrar'), por: ['formatos.registrar'] },
        { n: o => t(o, 'formatos.ver', 'formatos.gestion') ? 'Guardados: de todos' : 'Guardados: solo los suyos', ic: 'fa-folder-open', col: 'span 3', h: 88, ve: o => t(o, 'formatos.registrar', 'formatos.ver', 'formatos.gestion'), por: ['formatos.registrar', 'formatos.ver', 'formatos.gestion'] },
        { n: 'Editar y eliminar de otros', ic: 'fa-pen-to-square', col: '1 / -1', h: 56, ve: o => t(o, 'formatos.gestion'), por: ['formatos.gestion'] }
      ]
    },
    // ---------------------------------------------------- Reporte informativo
    {
      id: 'info', area: 'planta', nombre: 'Reporte informativo', icono: 'fa-solid fa-bullhorn',
      perms: [
        { codigo: 'informativo.crear', titulo: 'Crear reportes informativos', para: 'Calidad, que hace los comunicados.',
          vera: ['Reporte informativo en su inicio', 'Todos los reportes'], hace: ['Crear reportes con foto (imagen para WhatsApp y para la carpeta)', 'Editar y eliminar los suyos'] },
        { codigo: 'informativo.ver', titulo: 'Consultar reportes', para: 'quien solo necesita leerlos.', vera: ['Todos los reportes y sus imágenes'], hace: ['Consultar y enviárselos a su WhatsApp'], nopuede: ['crear ni editar'] }
      ],
      presets: [['Consulta', ['informativo.ver']], ['Crea reportes', ['informativo.crear']]],
      acceso: o => t(o, 'informativo.crear', 'informativo.ver'),
      bloques: [
        { n: 'Lista de reportes', ic: 'fa-list', col: 'span 3', h: 96, ve: o => t(o, 'informativo.crear', 'informativo.ver'), por: ['informativo.crear', 'informativo.ver'] },
        { n: 'Crear reporte con foto', ic: 'fa-plus', col: 'span 3', h: 96, ve: o => t(o, 'informativo.crear'), por: ['informativo.crear'] }
      ]
    },
    // ------------------------------------------------------ Garantías
    {
      id: 'gar', area: 'garantias', nombre: 'Cargar garantías', icono: 'fa-solid fa-file-arrow-up',
      perms: [
        { codigo: 'garantias.ver', titulo: 'Ver garantías', para: 'quien consulta las garantías registradas.',
          vera: ['La lista de garantías'], hace: ['Buscar y filtrar garantías'], nopuede: ['crear, editar ni eliminar'] },
        { codigo: 'garantias.crear', grupo: 'Qué puede hacer', titulo: 'Registrar garantías', para: 'quien recibe las garantías.', vera: ['El botón Nueva entrada de mercancía'], hace: ['Registrar garantías nuevas'], nopuede: ['ver la lista si no tiene «Ver», «Editar» o «Eliminar»'] },
        { codigo: 'garantias.editar', titulo: 'Editar garantías', para: 'quien revisa y corrige.', vera: ['La lista de garantías', 'El botón Editar'], hace: ['Cambiar estado, causal y datos de una garantía'] },
        { codigo: 'garantias.eliminar', titulo: 'Eliminar garantías', para: 'solo quien administra.', vera: ['La lista de garantías', 'El botón Eliminar'], hace: ['Eliminar garantías'], aviso: 'Puede borrar garantías registradas por otras personas.' },
        { codigo: 'garantias.importar', titulo: 'Importar desde la app de Garantías', para: 'quien pasa a esta app lo revisado en la app de Garantías.', vera: ['El botón Importar desde app de Garantías'], hace: ['Subir el respaldo de la app de Garantías, revisar qué se cargaría y cargarlo'], nota: 'Solo carga ítems ya revisados por Calidad allá y nunca duplica. Antes de cargar se hace una copia de la base.' }
      ],
      presets: [['Consulta', ['garantias.ver']], ['Recibe garantías', ['garantias.ver', 'garantias.crear']], ['Administrador', ['garantias.ver', 'garantias.crear', 'garantias.editar', 'garantias.eliminar']]],
      acceso: o => t(o, 'garantias.ver', 'garantias.crear', 'garantias.editar', 'garantias.eliminar', 'garantias.importar'),
      notaAcceso: 'Con cualquiera de estos permisos le aparece Cargar garantías en el inicio; adentro solo ve lo que se le da.',
      bloques: [
        { n: 'Lista de garantías', ic: 'fa-list', col: 'span 3', h: 88, ve: o => t(o, 'garantias.ver', 'garantias.editar', 'garantias.eliminar'), por: ['garantias.ver', 'garantias.editar', 'garantias.eliminar'] },
        { n: 'Nueva garantía', ic: 'fa-plus', col: 'span 3', h: 88, ve: o => t(o, 'garantias.crear'), por: ['garantias.crear'] },
        { n: 'Importar desde app de Garantías', ic: 'fa-file-import', col: '1 / -1', h: 48, ve: o => t(o, 'garantias.importar'), por: ['garantias.importar'] },
        { n: 'Botón Editar', ic: 'fa-pen', col: 'span 2', h: 56, ve: o => t(o, 'garantias.editar'), por: ['garantias.editar'] },
        { n: 'Botón Eliminar', ic: 'fa-trash', col: 'span 2', h: 56, ve: o => t(o, 'garantias.eliminar'), por: ['garantias.eliminar'] },
        { n: 'Buscar y filtrar', ic: 'fa-magnifying-glass', col: 'span 2', h: 56, ve: o => t(o, 'garantias.ver', 'garantias.editar', 'garantias.eliminar'), por: ['garantias.ver', 'garantias.editar', 'garantias.eliminar'] }
      ]
    },
    // ------------------------------------------------ Tablero de calidad
    // 09/12/2026 (pedido por Julio): cruce de no conformes y producción.
    {
      id: 'tcal', area: 'graficas', nombre: 'Tablero de calidad', icono: 'fa-solid fa-chart-pie',
      perms: [
        { codigo: 'tablero_calidad.ver', titulo: 'Ver el Tablero de calidad', para: 'jefes y supervisores que siguen el % no conforme.',
          vera: ['Tablero de calidad en su inicio', 'El % no conforme por área y línea, por color, por motivo y por semana o mes', 'La tabla de lotes con lo producido y lo no conforme de cada lote', 'Un cuadro en el Resumen con las garantías aprobadas y sus problemas más frecuentes (sin datos del cliente)'],
          hace: ['Filtrar por periodo, área, color, referencia o lote', 'Volver a leer los archivos (Actualizar datos)'], nopuede: ['cambiar datos: todo es de consulta'],
          nota: 'Muestra datos de Producción y de Productos no conformes aunque no tenga permiso de esos módulos.' },
        // 09/12/2026 (MIGRACIÓN #90): metas fijas de % no conforme.
        { codigo: 'tablero_calidad.metas', titulo: 'Definir las metas', para: 'el jefe de calidad.',
          vera: ['El botón Metas en el Tablero de calidad'],
          hace: ['Fijar la meta de % no conforme general y la de cada área', 'Dejar un área sin meta (el tablero usa el promedio de 12 meses)'], nopuede: ['cambiar datos de producción ni de no conformes'],
          nota: 'Necesita también "Ver el Tablero de calidad". Cada cambio queda en la auditoría.' },
        // 14/12/2026 (MIGRACIÓN #96): flujo de rechazos.
        { codigo: 'tablero_calidad.prefijos', titulo: 'Editar los prefijos del flujo de rechazos', para: 'el jefe de calidad.',
          vera: ['El botón Prefijos en la pestaña Flujo de rechazos'],
          hace: ['Decidir a qué área origen va cada prefijo del motivo (S, I, PT...)', 'Cambiar los colores y el umbral de "Otros"'], nopuede: ['cambiar los rechazos ni la producción'],
          nota: 'Necesita también "Ver el Tablero de calidad". Cada cambio queda en la auditoría.' }
      ],
      presets: [['Consulta', ['tablero_calidad.ver']], ['Jefe de calidad', ['tablero_calidad.ver', 'tablero_calidad.metas']]],
      acceso: o => t(o, 'tablero_calidad.ver'),
      bloques: [
        { n: 'Indicadores y filtros', ic: 'fa-gauge', col: '1 / -1', h: 64, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Por área y línea', ic: 'fa-industry', col: 'span 2', h: 64, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Por color', ic: 'fa-palette', col: 'span 2', h: 64, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Motivos y tendencia', ic: 'fa-chart-line', col: 'span 2', h: 64, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Ranking', ic: 'fa-ranking-star', col: 'span 2', h: 64, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Flujo de rechazos', ic: 'fa-diagram-project', col: 'span 2', h: 56, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] },
        { n: 'Botón Prefijos', ic: 'fa-sliders', col: 'span 2', h: 56, ve: o => t(o, 'tablero_calidad.prefijos'), por: ['tablero_calidad.prefijos'] },
        { n: 'Botón Metas', ic: 'fa-bullseye', col: 'span 2', h: 56, ve: o => t(o, 'tablero_calidad.metas'), por: ['tablero_calidad.metas'] },
        { n: 'Lotes', ic: 'fa-boxes-stacked', col: '1 / -1', h: 56, ve: o => t(o, 'tablero_calidad.ver'), por: ['tablero_calidad.ver'] }
      ]
    },
    // ------------------------------------------------ Productos no conformes
    {
      id: 'pnc', area: 'graficas', nombre: 'Productos no conformes', icono: 'fa-solid fa-ban',
      perms: [
        { codigo: 'pnc.consultar', titulo: 'Consultar PNC', para: 'quien analiza los productos no conformes.',
          vera: ['Productos no conformes en su inicio', 'Las pestañas Consulta y Análisis'], hace: ['Buscar y analizar los PNC de fábricas y procesos'], nopuede: ['volver a leer los archivos'] },
        { codigo: 'pnc.actualizar', titulo: 'Actualizar datos', para: 'quien sabe cuándo cambiaron los archivos de Calidad.',
          vera: ['El botón Actualizar datos'], hace: ['Volver a leer los archivos de PNC'] }
      ],
      presets: [['Consulta', ['pnc.consultar']], ['Consulta y actualiza', ['pnc.consultar', 'pnc.actualizar']]],
      acceso: o => t(o, 'pnc.consultar', 'pnc.actualizar'),
      bloques: [
        { n: 'Consulta', ic: 'fa-magnifying-glass', col: 'span 3', h: 96, ve: o => t(o, 'pnc.consultar', 'pnc.actualizar'), por: ['pnc.consultar', 'pnc.actualizar'] },
        { n: 'Análisis', ic: 'fa-chart-column', col: 'span 3', h: 96, ve: o => t(o, 'pnc.consultar', 'pnc.actualizar'), por: ['pnc.consultar', 'pnc.actualizar'] },
        { n: 'Botón Actualizar datos', ic: 'fa-rotate', col: '1 / -1', h: 56, ve: o => t(o, 'pnc.actualizar'), por: ['pnc.actualizar'] }
      ]
    },
    // ------------------------------------------------------------ Producción
    // 05/12/2026: routes/produccion.js. La pestaña % No conforme pide además
    // pnc.consultar o pnc.actualizar (muestra datos de PNC).
    {
      id: 'produccion', area: 'graficas', nombre: 'Producción', icono: 'fa-solid fa-industry',
      perms: [
        { codigo: 'produccion.consultar', titulo: 'Consultar producción', para: 'quien analiza lo producido por fábrica y proceso.',
          vera: ['Producción en su inicio', 'Las pestañas Resumen, Rankings, Tablas y Registros', '% No conforme, solo si también tiene permiso de Productos no conformes'], hace: ['Buscar y analizar lo producido en los 9 libros de rendimiento'], nopuede: ['volver a leer los archivos'] },
        { codigo: 'produccion.actualizar', titulo: 'Actualizar datos', para: 'quien sabe cuándo cambiaron los libros de rendimiento.',
          vera: ['El botón Actualizar datos'], hace: ['Volver a leer los libros de rendimiento'] }
      ],
      presets: [['Consulta', ['produccion.consultar']], ['Consulta y actualiza', ['produccion.consultar', 'produccion.actualizar']]],
      acceso: o => t(o, 'produccion.consultar', 'produccion.actualizar'),
      bloques: [
        { n: 'Resumen y rankings', ic: 'fa-chart-column', col: 'span 3', h: 96, ve: o => t(o, 'produccion.consultar', 'produccion.actualizar'), por: ['produccion.consultar', 'produccion.actualizar'] },
        { n: 'Tablas y registros', ic: 'fa-table', col: 'span 3', h: 96, ve: o => t(o, 'produccion.consultar', 'produccion.actualizar'), por: ['produccion.consultar', 'produccion.actualizar'] },
        { n: '% No conforme', ic: 'fa-percent', col: 'span 3', h: 56, ve: o => t(o, 'produccion.consultar', 'produccion.actualizar') && t(o, 'pnc.consultar', 'pnc.actualizar'), por: ['produccion.consultar', 'pnc.consultar'] },
        { n: 'Botón Actualizar datos', ic: 'fa-rotate', col: 'span 3', h: 56, ve: o => t(o, 'produccion.actualizar'), por: ['produccion.actualizar'] }
      ]
    },
    {
      id: 'tgar', area: 'graficas', nombre: 'Tablero de garantías', icono: 'fa-solid fa-clipboard-list',
      perms: [
        { codigo: 'garantias.dashboard', titulo: 'Ver el tablero de garantías', para: 'jefes y Calidad que siguen los indicadores.',
          vera: ['Tablero de garantías en su inicio', 'Indicadores, gráficas y tendencias'], hace: ['Filtrar el tablero', 'Actualizar el archivo CSV para Excel'], nopuede: ['crear ni editar garantías'] }
      ],
      presets: [],
      acceso: o => t(o, 'garantias.dashboard'),
      bloques: [
        { n: 'Indicadores', ic: 'fa-gauge', col: 'span 2', h: 72, ve: o => t(o, 'garantias.dashboard'), por: ['garantias.dashboard'] },
        { n: 'Gráficas', ic: 'fa-chart-column', col: 'span 4', h: 72, ve: o => t(o, 'garantias.dashboard'), por: ['garantias.dashboard'] },
        { n: 'Tabla de detalle', ic: 'fa-table-list', col: '1 / -1', h: 72, ve: o => t(o, 'garantias.dashboard'), por: ['garantias.dashboard'] }
      ]
    },
    // --------------------------------------------------------- Circuitos SMD
    {
      id: 'smd', area: 'electronica', nombre: 'Circuitos SMD', icono: 'fa-solid fa-bolt',
      perms: [
        { codigo: 'referencias.ver', titulo: 'Ver circuitos', para: 'todos los que consultan circuitos. Sin esto no ve el módulo.',
          vera: ['Circuitos SMD en su inicio', 'La lista de referencias y la foto del circuito'], hace: ['Buscar una referencia y ver su foto y versiones'], nopuede: ['crear ni cambiar referencias'] },
        { codigo: 'observaciones.ver', grupo: 'Observaciones y recomendaciones (también se usan en Valores y cableado)', titulo: 'Ver observaciones', para: 'quien necesita las notas de cada referencia.',
          vera: ['Las observaciones de la referencia'], hace: ['Leerlas'] },
        { codigo: 'observaciones.editar', titulo: 'Editar observaciones', para: 'quien mantiene las notas.', vera: ['El botón para editar la observación'], hace: ['Escribir y cambiar observaciones'] },
        { codigo: 'recomendaciones.ver', titulo: 'Ver recomendaciones', para: 'quien quiere leer lo que sugieren los demás.', vera: ['Todas las recomendaciones de la referencia'], hace: ['Leerlas'] },
        { codigo: 'recomendaciones.crear', titulo: 'Enviar recomendaciones', para: 'operarios y técnicos que proponen mejoras.', vera: ['El campo para escribir una recomendación'], hace: ['Enviar recomendaciones'] },
        { codigo: 'recomendaciones.eliminar', titulo: 'Eliminar recomendaciones', para: 'solo quien administra.', vera: ['El botón Eliminar en cada recomendación'], hace: ['Borrar recomendaciones'], aviso: 'Puede borrar recomendaciones de otras personas.' }
      ],
      presets: [['Operario', ['referencias.ver', 'observaciones.ver', 'recomendaciones.crear']], ['Técnico', ['referencias.ver', 'observaciones.ver', 'observaciones.editar', 'recomendaciones.ver', 'recomendaciones.crear']]],
      acceso: o => t(o, 'referencias.ver'),
      bloques: [
        { n: 'Lista de referencias', ic: 'fa-list', col: 'span 2', h: 120, ve: o => t(o, 'referencias.ver'), por: ['referencias.ver'] },
        { n: 'Foto del circuito', ic: 'fa-microchip', col: 'span 4', h: 120, ve: o => t(o, 'referencias.ver'), por: ['referencias.ver'] },
        { n: o => t(o, 'observaciones.editar') ? 'Observaciones (puede editar)' : 'Observaciones', ic: 'fa-comment', col: 'span 3', h: 64, ve: o => t(o, 'referencias.ver') && t(o, 'observaciones.ver'), por: ['observaciones.ver', 'observaciones.editar'] },
        { n: 'Recomendaciones', ic: 'fa-comments', col: 'span 3', h: 64, ve: o => t(o, 'referencias.ver') && t(o, 'recomendaciones.ver', 'recomendaciones.crear'), por: ['recomendaciones.ver', 'recomendaciones.crear'] },
        { n: 'Escribir recomendación', ic: 'fa-pen', col: 'span 3', h: 52, ve: o => t(o, 'referencias.ver') && t(o, 'recomendaciones.crear'), por: ['recomendaciones.crear'] },
        { n: 'Eliminar recomendaciones', ic: 'fa-trash', col: 'span 3', h: 52, ve: o => t(o, 'referencias.ver') && t(o, 'recomendaciones.eliminar'), por: ['recomendaciones.eliminar'] }
      ]
    },
    // -------------------------------------------------- Valores y cableado
    {
      id: 'vyc', area: 'electronica', nombre: 'Valores y cableado', icono: 'fa-solid fa-plug',
      perms: [
        { codigo: 'valores_cableado.ver', grupo: 'Paso 1 · Acceso', titulo: 'Entrar al módulo', para: 'todos los que usan Valores y cableado. Sin esto no ve nada de lo de abajo.',
          vera: ['Valores y cableado en su inicio', 'La lista de referencias'], hace: ['Buscar una referencia'], nopuede: ['ver la ficha si no marcas las partes del paso 2'] },
        { codigo: 'valores_cableado.especificaciones', grupo: 'Paso 2 · Qué partes de la ficha ve', titulo: 'Especificaciones de cableado', para: 'quien arma el cableado.', vera: ['Cortar puntas, referencia del cable, posición del punto y empujar cables'], hace: ['Solo consultar'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.foto_circuito', titulo: 'Foto del circuito', para: 'quien compara la tarjeta con la foto.', vera: ['La foto de la tarjeta'], hace: ['Ampliar la foto'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.foto_cableado', titulo: 'Foto de la forma de cableado', para: 'quien arma el cableado.', vera: ['Cómo deben quedar los cables'], hace: ['Ampliar la foto'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.foto_organizacion_canastas', titulo: 'Foto de organización en la canasta', para: 'quien organiza el circuito dentro de la canasta.', vera: ['La foto de cómo va organizado el circuito en la canasta'], hace: ['Ampliar la foto'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.revision', titulo: 'Valores de revisión (14 V)', para: 'quien prueba la pieza.', vera: ['Los valores para revisar a 14 V'], hace: ['Solo consultar'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.prueba_minimo', titulo: 'Prueba mínimo', para: 'quien prueba la pieza.', vera: ['Los valores con voltaje mínimo'], hace: ['Solo consultar'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.prueba_maximo', titulo: 'Prueba máximo', para: 'quien prueba la pieza.', vera: ['Los valores con voltaje máximo'], hace: ['Solo consultar'], dep: 'valores_cableado.ver' },
        { codigo: 'valores_cableado.observaciones', titulo: 'Observaciones y recomendaciones', para: 'quien necesita las notas del equipo.', vera: ['El panel de observaciones y recomendaciones'], hace: ['Leerlas'], dep: 'valores_cableado.ver',
          nota: 'Necesita también «Ver observaciones» o los de recomendaciones (en Circuitos SMD).' },
        { codigo: 'valores_cableado.muestrear', grupo: 'Paso 3 · Muestreo ISO 2859 (opcional)', titulo: 'Hacer muestreo', para: 'quien audita lotes de producción desde la ficha, sin entrar a Muestreo.',
          vera: ['El botón flotante «Hacer muestreo» en la ficha', 'El panel para escribir el lote, la cantidad y los defectos'],
          hace: ['Buscar el lote en el libro de Superficie y traer sus datos', 'Calcular el plan ISO 2859-1 (letra, n, Ac/Re)', 'Registrar los hallazgos y la decisión del lote', 'Ver el historial de muestreos de esa referencia'],
          dep: 'valores_cableado.ver',
          nota: 'El muestreo queda también en Muestreo (Auditoría Final). Se puede quitar por rol cuando ya no deba muestrear desde aquí.' },
        { codigo: 'valores_cableado.gestion', grupo: 'Paso 4 · Si también va a editar', titulo: 'Crear y editar valores, cableado y fotos', para: 'solo quien mantiene los valores.',
          vera: ['Toda la ficha', 'El botón Editar'], hace: ['Cambiar valores eléctricos, cableado y fotos'], dep: 'valores_cableado.ver', aviso: 'Lo que cambie lo ven todos los demás.' }
      ],
      presets: [['Operario de cableado', ['valores_cableado.ver', 'valores_cableado.especificaciones', 'valores_cableado.foto_circuito', 'valores_cableado.foto_cableado', 'valores_cableado.foto_organizacion_canastas']], ['Probador', ['valores_cableado.ver', 'valores_cableado.foto_circuito', 'valores_cableado.revision', 'valores_cableado.prueba_minimo', 'valores_cableado.prueba_maximo']], ['Inspector de muestreo', ['valores_cableado.ver', 'valores_cableado.muestrear']], ['Consulta todo', ['valores_cableado.ver', 'valores_cableado.especificaciones', 'valores_cableado.foto_circuito', 'valores_cableado.foto_cableado', 'valores_cableado.foto_organizacion_canastas', 'valores_cableado.revision', 'valores_cableado.prueba_minimo', 'valores_cableado.prueba_maximo', 'valores_cableado.observaciones']]],
      acceso: o => t(o, 'valores_cableado.ver'),
      bloques: (function () {
        const parte = (c) => (o) => t(o, 'valores_cableado.ver') && t(o, c, 'valores_cableado.gestion');
        return [
          { n: 'Especificaciones de cableado', ic: 'fa-clipboard-list', col: '1 / -1', h: 64, ve: parte('valores_cableado.especificaciones'), por: ['valores_cableado.especificaciones', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Foto del circuito', ic: 'fa-microchip', col: 'span 2', h: 96, ve: parte('valores_cableado.foto_circuito'), por: ['valores_cableado.foto_circuito', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Forma de cableado', ic: 'fa-plug', col: 'span 2', h: 96, ve: parte('valores_cableado.foto_cableado'), por: ['valores_cableado.foto_cableado', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Organización en canasta', ic: 'fa-box-open', col: 'span 2', h: 96, ve: parte('valores_cableado.foto_organizacion_canastas'), por: ['valores_cableado.foto_organizacion_canastas', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Revisión 14 V', ic: 'fa-bolt', col: 'span 2', h: 80, ve: parte('valores_cableado.revision'), por: ['valores_cableado.revision', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Prueba mínimo', ic: 'fa-bolt', col: 'span 2', h: 80, ve: parte('valores_cableado.prueba_minimo'), por: ['valores_cableado.prueba_minimo', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Prueba máximo', ic: 'fa-bolt', col: 'span 2', h: 80, ve: parte('valores_cableado.prueba_maximo'), por: ['valores_cableado.prueba_maximo', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Observaciones', ic: 'fa-comment-dots', col: '1 / -1', h: 56, ve: parte('valores_cableado.observaciones'), por: ['valores_cableado.observaciones', 'valores_cableado.gestion', 'valores_cableado.ver'] },
          { n: 'Botón «Hacer muestreo»', ic: 'fa-vial', col: '1 / -1', h: 56, ve: o => t(o, 'valores_cableado.ver') && t(o, 'valores_cableado.muestrear'), por: ['valores_cableado.muestrear', 'valores_cableado.ver'] },
          { n: 'Botón Editar valores', ic: 'fa-pen', col: '1 / -1', h: 48, ve: o => t(o, 'valores_cableado.ver') && t(o, 'valores_cableado.gestion'), por: ['valores_cableado.gestion', 'valores_cableado.ver'] }
        ];
      })()
    },
    // ------------------------------------------------- Crear referencia (SMD)
    {
      id: 'cref', area: 'electronica', nombre: 'Crear referencia', icono: 'fa-solid fa-plus',
      perms: [
        { codigo: 'referencias.crear', titulo: 'Crear referencias', para: 'quien da de alta circuitos nuevos.',
          vera: ['La pestaña Crear Referencia'], hace: ['Crear una referencia con su primera versión y foto'] },
        { codigo: 'referencias.editar', titulo: 'Corregir referencias', para: 'quien mantiene los datos de los circuitos.',
          vera: ['Editar Referencia → Modificación de versión', 'En Circuitos SMD, el botón «Prueba hecha»'], hace: ['Cambiar datos y foto de una versión sin crear otra', 'Enlazar una foto que ya está en el disco', 'Marcar que una versión ya se probó'] },
        { codigo: 'versiones.crear', titulo: 'Subir versiones nuevas', para: 'quien registra un cambio de diseño del circuito.',
          vera: ['Editar Referencia → Nueva versión'], hace: ['Subir una versión nueva (la anterior pasa a obsoleta)'] },
        { codigo: 'referencias.eliminar', titulo: 'Eliminar y restaurar referencias', para: 'solo quien administra.',
          vera: ['Editar Referencia y la papelera de eliminadas'], hace: ['Ocultar referencias y restaurarlas'], aviso: 'Una referencia eliminada deja de verse en Circuitos SMD y en Valores y cableado.' }
      ],
      presets: [['Técnico', ['referencias.crear', 'referencias.editar', 'versiones.crear']], ['Administrador', ['referencias.crear', 'referencias.editar', 'versiones.crear', 'referencias.eliminar']]],
      acceso: o => t(o, 'referencias.crear', 'referencias.editar', 'versiones.crear', 'referencias.eliminar'),
      notaAcceso: 'Con cualquiera de estos permisos le aparece el módulo en el inicio; adentro solo ve las pestañas que se le dan.',
      bloques: [
        { n: 'Crear referencia nueva', ic: 'fa-plus', col: 'span 3', h: 80, ve: o => t(o, 'referencias.crear'), por: ['referencias.crear'] },
        { n: 'Modificación de versión', ic: 'fa-pen', col: 'span 3', h: 80, ve: o => t(o, 'referencias.editar'), por: ['referencias.editar'] },
        { n: 'Nueva versión', ic: 'fa-code-branch', col: 'span 3', h: 72, ve: o => t(o, 'versiones.crear'), por: ['versiones.crear'] },
        { n: 'Papelera: eliminar y restaurar', ic: 'fa-trash-can', col: 'span 3', h: 72, ve: o => t(o, 'referencias.eliminar'), por: ['referencias.eliminar'] }
      ]
    },
    // ------------------------------------------------------------ Metrología
    {
      id: 'met', area: 'piezas', nombre: 'Metrología y planos de molde', icono: 'fa-solid fa-ruler-combined',
      perms: [
        { codigo: 'metrologia.ver', titulo: 'Ver metrología y planos', para: 'todos los que usan Metrología.',
          vera: ['Metrología en su inicio', 'Las referencias de molde, sus planos y el detalle de cada inspección'], hace: ['Consultar planos y cotas'], nopuede: ['registrar medidas'] },
        { codigo: 'metrologia.inspeccionar', titulo: 'Medir piezas', para: 'quien mide la pieza contra el plano.',
          vera: ['El formulario de medidas'], hace: ['Registrar medidas y enviar el reporte'] },
        { codigo: 'metrologia.historial', titulo: 'Ver el historial de inspecciones', para: 'quien revisa resultados anteriores.', vera: ['El historial de inspecciones'], hace: ['Consultar inspecciones pasadas'] },
        { codigo: 'metrologia.eliminar_inspecciones', titulo: 'Eliminar inspecciones del historial', para: 'solo quien debe borrar registros de inspección guardados.', vera: ['El botón Eliminar en cada inspección del historial'], hace: ['Borrar una inspección guardada con sus medidas y fotos de evidencia'], nota: 'El permiso es aparte de ver el historial. Pide confirmación; la acción no se puede deshacer y queda en la auditoría.' },
        { codigo: 'metrologia.ver_observacion', titulo: 'Ver la observación', para: 'quien debe enterarse de las novedades de cada referencia antes de medir.',
          vera: ['El aviso "Novedad de esta referencia" (texto, quién y cuándo)', 'La observación de inspecciones anteriores en el historial, el detalle y el tablero de máquinas'], hace: ['Leer la novedad'], nopuede: ['editarla ni ver el historial de cambios'] },
        { codigo: 'metrologia.editar_observacion', titulo: 'Editar la observación y ver los cambios', para: 'quien deja avisos (novedades) sobre una referencia de molde.',
          vera: ['Todo lo de Ver la observación', 'Los botones Agregar observación y Editar', 'El historial de cambios de cada observación'], hace: ['Escribir, cambiar o quitar la novedad de la referencia', 'Corregir la observación de inspecciones anteriores'], nota: 'Incluye ver la observación. Pide un motivo; cada cambio queda registrado (texto anterior, nuevo, quién y cuándo).' },
        { codigo: 'metrologia.gestion', grupo: 'Todo el módulo', titulo: 'Todo en Metrología', para: 'solo quien administra Metrología y los planos de molde.',
          vera: ['Todo Metrología, todo Crear referencia (planos) y Máquinas – Metrología'], hace: ['Todo lo de Metrología, de Crear referencia (planos) y del tablero de máquinas, sin marcar uno por uno'], aviso: 'Equivale a tener todos los permisos de Metrología y de planos.' }
      ],
      presets: [['Consulta', ['metrologia.ver', 'metrologia.historial', 'metrologia.ver_observacion']], ['Metrólogo', ['metrologia.ver', 'metrologia.inspeccionar', 'metrologia.historial', 'metrologia.ver_observacion']]],
      acceso: o => t(o, 'metrologia.ver', 'metrologia.gestion'),
      bloques: [
        { n: 'Referencias y planos', ic: 'fa-ruler-combined', col: 'span 3', h: 104, ve: o => t(o, 'metrologia.ver', 'metrologia.gestion'), por: ['metrologia.ver', 'metrologia.gestion'] },
        { n: 'Registrar medidas', ic: 'fa-pen-ruler', col: 'span 3', h: 104, ve: o => t(o, 'metrologia.inspeccionar', 'metrologia.gestion'), por: ['metrologia.inspeccionar', 'metrologia.gestion'] },
        { n: 'Historial de inspecciones', ic: 'fa-clock-rotate-left', col: '1 / -1', h: 64, ve: o => t(o, 'metrologia.historial', 'metrologia.gestion'), por: ['metrologia.historial', 'metrologia.gestion'] },
        { n: 'Eliminar inspecciones del historial', ic: 'fa-trash', col: '1 / -1', h: 56, ve: o => t(o, 'metrologia.eliminar_inspecciones', 'metrologia.gestion'), por: ['metrologia.eliminar_inspecciones', 'metrologia.gestion'] },
        { n: 'Ver la observación de la referencia', ic: 'fa-eye', col: '1 / -1', h: 48, ve: o => t(o, 'metrologia.ver_observacion', 'metrologia.editar_observacion', 'metrologia.gestion'), por: ['metrologia.ver_observacion', 'metrologia.editar_observacion', 'metrologia.gestion'] },
        { n: 'Editar la observación y ver sus cambios', ic: 'fa-comment-dots', col: '1 / -1', h: 56, ve: o => t(o, 'metrologia.editar_observacion', 'metrologia.gestion'), por: ['metrologia.editar_observacion', 'metrologia.gestion'] }
      ]
    },
    // ------------------------------------------- Crear referencia (planos)
    {
      id: 'crefm', area: 'piezas', nombre: 'Crear referencia (planos)', icono: 'fa-solid fa-compass-drafting',
      perms: [
        { codigo: 'metrologia.crear_referencia', titulo: 'Crear referencias de molde', para: 'quien da de alta moldes nuevos.',
          vera: ['La pestaña Crear Referencia'], hace: ['Crear referencias de molde con su plano'] },
        { codigo: 'metrologia.versiones', titulo: 'Subir y cambiar planos', para: 'quien mantiene los planos al día.',
          vera: ['Editar Referencia → Nueva versión y reemplazo del plano'], hace: ['Subir un plano nuevo o corregir el actual'] },
        { codigo: 'metrologia.editar_cotas', titulo: 'Agregar y editar cotas', para: 'quien define las medidas y tolerancias.', vera: ['La edición de cotas'], hace: ['Agregar y cambiar cotas y tolerancias'] },
        { codigo: 'metrologia.eliminar_cotas', titulo: 'Eliminar cotas', para: 'solo quien administra los planos.', vera: ['El botón Eliminar en cada cota'], hace: ['Borrar cotas y tolerancias'], nota: 'Pide un motivo. Si la cota ya tiene medidas en inspecciones, la app no deja borrarla.' },
        { codigo: 'metrologia.auditoria', titulo: 'Ver el registro de cambios del molde', para: 'quien audita los cambios en los planos.', vera: ['El registro de cambios de cada referencia de molde'], hace: ['Ver quién cambió qué y cuándo'] }
      ],
      presets: [['Planos', ['metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas']], ['Administrador de planos', ['metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas', 'metrologia.eliminar_cotas', 'metrologia.auditoria']]],
      acceso: o => t(o, 'metrologia.crear_referencia', 'metrologia.versiones', 'metrologia.editar_cotas', 'metrologia.eliminar_cotas', 'metrologia.auditoria', 'metrologia.gestion'),
      notaAcceso: 'Con cualquiera de estos permisos le aparece el módulo en el inicio; adentro solo ve lo que se le da.',
      bloques: [
        { n: 'Crear referencia de molde', ic: 'fa-plus', col: 'span 3', h: 72, ve: o => t(o, 'metrologia.crear_referencia', 'metrologia.gestion'), por: ['metrologia.crear_referencia', 'metrologia.gestion'] },
        { n: 'Subir o cambiar plano', ic: 'fa-file-arrow-up', col: 'span 3', h: 72, ve: o => t(o, 'metrologia.versiones', 'metrologia.gestion'), por: ['metrologia.versiones', 'metrologia.gestion'] },
        { n: 'Editar cotas', ic: 'fa-pen', col: 'span 2', h: 64, ve: o => t(o, 'metrologia.editar_cotas', 'metrologia.gestion'), por: ['metrologia.editar_cotas', 'metrologia.gestion'] },
        { n: 'Eliminar cotas', ic: 'fa-trash', col: 'span 2', h: 64, ve: o => t(o, 'metrologia.eliminar_cotas', 'metrologia.gestion'), por: ['metrologia.eliminar_cotas', 'metrologia.gestion'] },
        { n: 'Registro de cambios', ic: 'fa-clock-rotate-left', col: 'span 2', h: 64, ve: o => t(o, 'metrologia.auditoria', 'metrologia.gestion'), por: ['metrologia.auditoria', 'metrologia.gestion'] }
      ]
    },
    // ------------------------------------------- Máquinas – Metrología
    // 07/12/2026 (pedido por Julio): tablero de las 22 máquinas.
    {
      id: 'maqm', area: 'piezas', nombre: 'Máquinas – Metrología', icono: 'fa-solid fa-gears',
      perms: [
        { codigo: 'metrologia.tablero_maquinas', titulo: 'Ver el tablero de máquinas', para: 'supervisores y quien sigue las inspecciones en planta.',
          vera: ['Máquinas – Metrología en su inicio', 'Las 22 máquinas con cuántas inspecciones tienen en el día y si fueron conformes', 'Las inspecciones y medidas de cada máquina'],
          hace: ['Consultar las inspecciones de hoy o de otro día por máquina'], nopuede: ['registrar ni cambiar inspecciones'] }
      ],
      presets: [['Consulta', ['metrologia.tablero_maquinas']]],
      acceso: o => t(o, 'metrologia.tablero_maquinas', 'metrologia.gestion'),
      bloques: [
        { n: 'Las 22 máquinas del día', ic: 'fa-gears', col: '1 / -1', h: 96, ve: o => t(o, 'metrologia.tablero_maquinas', 'metrologia.gestion'), por: ['metrologia.tablero_maquinas', 'metrologia.gestion'] },
        { n: 'Inspecciones y medidas de cada máquina', ic: 'fa-ruler', col: '1 / -1', h: 56, ve: o => t(o, 'metrologia.tablero_maquinas', 'metrologia.gestion'), por: ['metrologia.tablero_maquinas', 'metrologia.gestion'] }
      ]
    },
    // ----------------------------------------------------- Consulta de lotes
    {
      id: 'lotes', area: 'consultas', nombre: 'Consulta de lotes', icono: 'fa-solid fa-boxes-stacked',
      perms: [
        { codigo: 'lotes.consultar', titulo: 'Buscar lotes', para: 'quien necesita saber de dónde salió un lote.',
          vera: ['Consulta de lotes en su inicio'], hace: ['Buscar un lote en los libros de producción'], nopuede: ['volver a leer los libros'] },
        { codigo: 'lotes.actualizar', titulo: 'Actualizar datos', para: 'quien sabe cuándo cambiaron los libros de producción.', vera: ['El botón Actualizar datos'], hace: ['Volver a leer los libros de producción'] }
      ],
      presets: [['Consulta', ['lotes.consultar']], ['Consulta y actualiza', ['lotes.consultar', 'lotes.actualizar']]],
      acceso: o => t(o, 'lotes.consultar', 'lotes.actualizar'),
      bloques: [
        { n: 'Buscar lote', ic: 'fa-magnifying-glass', col: '1 / -1', h: 96, ve: o => t(o, 'lotes.consultar', 'lotes.actualizar'), por: ['lotes.consultar', 'lotes.actualizar'] },
        { n: 'Botón Actualizar datos', ic: 'fa-rotate', col: '1 / -1', h: 56, ve: o => t(o, 'lotes.actualizar'), por: ['lotes.actualizar'] }
      ]
    },
    // ------------------------------------------------ Inventario de almacenes
    {
      id: 'inv', area: 'consultas', nombre: 'Inventario de almacenes', icono: 'fa-solid fa-cubes',
      perms: [
        { codigo: 'inventario.consultar', titulo: 'Consultar inventario', para: 'quien necesita saber qué hay en el Almacén 3 y el 15.',
          vera: ['Inventario en su inicio'], hace: ['Buscar por familia o código y filtrar'], nopuede: ['volver a leer los archivos'] },
        { codigo: 'inventario.actualizar', titulo: 'Actualizar datos', para: 'quien sabe cuándo cambiaron los archivos de inventario.', vera: ['El botón Actualizar datos'], hace: ['Volver a leer los archivos de inventario'] }
      ],
      presets: [['Consulta', ['inventario.consultar']], ['Consulta y actualiza', ['inventario.consultar', 'inventario.actualizar']]],
      acceso: o => t(o, 'inventario.consultar', 'inventario.actualizar'),
      bloques: [
        { n: 'Buscar en el inventario', ic: 'fa-magnifying-glass', col: '1 / -1', h: 96, ve: o => t(o, 'inventario.consultar', 'inventario.actualizar'), por: ['inventario.consultar', 'inventario.actualizar'] },
        { n: 'Botón Actualizar datos', ic: 'fa-rotate', col: '1 / -1', h: 56, ve: o => t(o, 'inventario.actualizar'), por: ['inventario.actualizar'] }
      ]
    },
    // --------------------------------------------------- Registros de WhatsApp
    {
      id: 'wa', area: 'bot', nombre: 'Registros de WhatsApp', icono: 'fa-brands fa-whatsapp',
      perms: [
        { codigo: 'whatsapp.bot.ver', titulo: 'Ver registros del bot', para: 'quien revisa lo que llega por WhatsApp.',
          vera: ['Registros de WhatsApp en su inicio', 'Sesiones y registros del bot'], hace: ['Consultar registros por área'], nopuede: ['cambiar números ni alertas'] },
        { codigo: 'whatsapp.bot.gestionar', titulo: 'Administrar el bot de WhatsApp', para: 'solo quien administra el bot.',
          vera: ['Números, permisos del bot y alertas'], hace: ['Cerrar sesiones y mandar el resumen', 'Agregar números y darles permisos en el bot', 'Configurar alertas'],
          aviso: 'Permiso delicado: al darlo se avisa por WhatsApp.' }
      ],
      presets: [['Consulta', ['whatsapp.bot.ver']], ['Administrador', ['whatsapp.bot.ver', 'whatsapp.bot.gestionar']]],
      acceso: o => t(o, 'whatsapp.bot.ver'),
      bloques: [
        { n: 'Sesiones y registros', ic: 'fa-list', col: '1 / -1', h: 88, ve: o => t(o, 'whatsapp.bot.ver'), por: ['whatsapp.bot.ver'] },
        { n: 'Números y permisos del bot', ic: 'fa-address-book', col: 'span 3', h: 64, ve: o => t(o, 'whatsapp.bot.gestionar'), por: ['whatsapp.bot.gestionar'] },
        { n: 'Alertas y resumen', ic: 'fa-bell', col: 'span 3', h: 64, ve: o => t(o, 'whatsapp.bot.gestionar'), por: ['whatsapp.bot.gestionar'] }
      ]
    },
    // ---------------------------------------------- Administración del sistema
    {
      id: 'admin', area: 'sistema', nombre: 'Gestión y sistema', icono: 'fa-solid fa-gear', sub: 'No es un módulo del inicio',
      perms: [
        { codigo: 'portal.volver', grupo: 'Para todos', titulo: 'Botón para volver al inicio', para: 'casi todos los roles.',
          vera: ['El botón para volver al inicio dentro de cada módulo'], hace: ['Pasar de un módulo a otro sin cerrar sesión'],
          nota: 'Sin este permiso la persona se queda dentro del módulo donde entró.' },
        { codigo: 'usuarios.gestionar', grupo: 'Gestión', titulo: 'Administrar usuarios', para: 'solo administradores.', vera: ['Gestión → Usuarios', 'El botón de engranaje en el inicio'], hace: ['Crear, editar y eliminar usuarios', 'Cambiar contraseñas y roles'], aviso: 'Permiso delicado: al darlo se avisa por WhatsApp.' },
        { codigo: 'roles.gestionar', titulo: 'Administrar roles y permisos', para: 'solo administradores.', vera: ['Gestión → Roles (esta pantalla)', 'El botón de engranaje en el inicio'], hace: ['Crear y editar roles', 'Dar permisos (solo los que él mismo tiene)'], aviso: 'Permiso delicado: al darlo se avisa por WhatsApp.' },
        { codigo: 'catalogos.gestionar', titulo: 'Editar catálogos', para: 'quien mantiene las listas del sistema.', vera: ['Gestión → Catálogos y Referencias', 'El botón de engranaje en el inicio'],
          hace: ['Editar defectos, causales de garantías, áreas, planes de muestreo', 'Cambiar el plan de las referencias de Muestreo'], aviso: 'Permiso delicado: al darlo se avisa por WhatsApp.' },
        { codigo: 'maestro.editar', titulo: 'Agregar y editar referencias', para: 'quien mantiene la tabla única de referencias.', vera: ['Gestión → Referencias'], hace: ['Agregar referencias nuevas a mano', 'Editar la descripción, el ID del ERP, el tipo, la unidad y si está activa'],
          nota: 'Si no tiene ningún otro permiso de Gestión, solo ve la pestaña Referencias.' },
        { codigo: 'auditoria.ver', titulo: 'Ver el registro de cambios', para: 'quien audita lo que se hace en la app.', vera: ['Gestión → Registro de cambios'], hace: ['Ver quién cambió qué en todos los módulos'] }
      ],
      presets: [],
      acceso: o => t(o, 'usuarios.gestionar', 'roles.gestionar', 'catalogos.gestionar', 'maestro.editar', 'auditoria.ver'),
      vacioTxt: 'No entra a Gestión.',
      bloques: [
        { n: 'Botón volver al inicio (en módulos)', ic: 'fa-house', col: '1 / -1', h: 52, ve: o => t(o, 'portal.volver'), por: ['portal.volver'], siempre: true },
        { n: 'Botón de engranaje en el inicio', ic: 'fa-gear', col: '1 / -1', h: 52, ve: o => t(o, 'usuarios.gestionar', 'roles.gestionar', 'catalogos.gestionar'), por: ['usuarios.gestionar', 'roles.gestionar', 'catalogos.gestionar'] },
        { n: 'Roles', ic: 'fa-users', col: 'span 2', h: 64, ve: o => t(o, 'roles.gestionar'), por: ['roles.gestionar'] },
        { n: 'Usuarios', ic: 'fa-user', col: 'span 2', h: 64, ve: o => t(o, 'usuarios.gestionar'), por: ['usuarios.gestionar'] },
        { n: 'Catálogos', ic: 'fa-clipboard-list', col: 'span 2', h: 64, ve: o => t(o, 'catalogos.gestionar'), por: ['catalogos.gestionar'] },
        { n: 'Referencias', ic: 'fa-barcode', col: 'span 3', h: 64, ve: o => t(o, 'maestro.editar', 'catalogos.gestionar'), por: ['maestro.editar', 'catalogos.gestionar'] },
        { n: 'Registro de cambios', ic: 'fa-clock-rotate-left', col: 'span 3', h: 64, ve: o => t(o, 'auditoria.ver'), por: ['auditoria.ver'] }
      ]
    }
  ];

  window.PERMISOS_EXPLICADOS = { AREAS, MODULOS, SENSIBLES: ['usuarios.gestionar', 'roles.gestionar', 'whatsapp.bot.gestionar', 'catalogos.gestionar'] };
})();
