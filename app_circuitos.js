// dotenv: carga el archivo .env (rutas de carpetas, archivos CSV, etc.) antes
// de leer cualquier variable de entorno. Si el .env no existe, simplemente no
// carga nada y el código sigue usando los valores por defecto de siempre.
require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');

const { DB_PATH, CARPETAS_FOTOS, CARPETA_FOTOS_CABLEADO, OBSOLETAS_DIR, DIAS_RETENCION_OBSOLETAS, DIAS_INACTIVIDAD_CIERRE_LOTES_ISO, PORT, RAIZ_PROYECTO } = require('./settings/paths');
const { inicializarBaseDatos } = require('./db/init');
const { getDb, motorBd } = require('./db/connection');
const { manejadorDeErrores } = require('./middleware/errores');
const comprimirRespuestas = require('./middleware/compresion');
const { limpiarObsoletas } = require('./utils/archivos');
const { cerrarLotesInactivos } = require('./data/iso2859');
const { iniciarServidor, vigilarVencimiento } = require('./utils/servidorHttps');

const app = express();

// Cabeceras de seguridad básicas (helmet). Se desactiva el Content-Security-
// Policy por defecto de helmet porque las páginas de este sistema usan
// estilos y scripts "inline" (atributos onclick, <style> en el mismo HTML);
// activar el CSP estricto por defecto rompería la interfaz actual. Queda
// como una mejora futura aparte, más invasiva, si se quiere endurecer más.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  // HSTS apagado a propósito: con HTTPS activo, esa cabecera obliga al
  // navegador de la tablet a no volver a usar http:// en este equipo por
  // meses. Si algún día el certificado falla y hay que volver a http://
  // (HTTPS_DESACTIVADO=1), las tablets quedarían sin poder entrar.
  hsts: false,
}));

// CORS: esta app no tiene un frontend en otro dominio ni se consume desde
// otros sitios, así que no hay ningún origen externo que deba poder leer
// las respuestas de la API desde el navegador. Se deja explícito (en vez de
// no decir nada) para que quede claro que es una decisión tomada a
// propósito, y sea fácil abrir un origen puntual el día que haga falta.
app.use(cors({ origin: false }));

// Rendimiento (Fase 1, auditoría 10/12/2026): comprime HTML, JS, CSS y las
// respuestas JSON con gzip/brotli (zlib nativo, sin dependencias nuevas).
// Va antes de los archivos estáticos y de las rutas para que todo pase por
// aquí; las imágenes, PDFs y descargas binarias se dejan intactas.
app.use(comprimirRespuestas());

app.use(express.json());
// La carpeta de archivos estáticos se llama "Public" (con mayúscula) en el
// proyecto; antes el código decía 'public' en minúscula, que en Windows no
// se nota (el sistema de archivos no distingue mayúsculas), pero en Linux o
// Mac sí rompería. Se usa la ruta completa y con el nombre real para que
// funcione igual sin importar el sistema operativo.
app.use(express.static(path.join(RAIZ_PROYECTO, 'Public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      // El HTML se sigue pidiendo siempre (no se guarda), para que un cambio
      // de pantalla se vea apenas se recarga.
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      return;
    }
    // Rendimiento (Fase 1, auditoría 10/12/2026): antes todo salía con
    // max-age=0 y el navegador de la tablet revalidaba cada archivo en cada
    // carga (otra vez por la red). Las librerías de vendor y las imágenes
    // cambian poco y se guardan 1 día; el JS/CSS propio, 5
    // minutos: suficiente para no volver a bajarlo al pasar de una pantalla
    // a otra, y corto para que un arreglo se vea casi de inmediato.
    const ruta = filePath.replace(/\\/g, '/');
    if (/\/vendor\//i.test(ruta)) {
      res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    } else if (/\.(?:png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot)$/i.test(ruta)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300');
    }
  }
}));

// Assets de marca (logos, isotipo) servidos directo desde la carpeta que
// entregó publicidad ("Plast Innova design system/assets"), en vez de
// mantener una copia aparte en Public/img — así solo hay un lugar donde
// vive el logo oficial, y si algún día lo actualizan ahí, se refleja en
// toda la app sin tocar código. Se expone solo la subcarpeta "assets" (no
// toda la carpeta del manual de marca), para no publicar por HTTP los
// documentos internos de guía/tokens/componentes que trae esa carpeta.
// Rendimiento (Fase 1): los assets de marca se guardan 1 día en el
// navegador (cambian poco y se sirven desde la red).
app.use('/marca', express.static(path.join(RAIZ_PROYECTO, 'Plast Innova design system', 'assets'), { maxAge: '1d' }));

// ======================== RUTAS ========================
// Cada módulo de negocio vive en su propio archivo bajo routes/ (y su
// correspondiente data/*.js con las consultas SQL). Todas siguen montadas
// bajo /api, exactamente con las mismas rutas de siempre — el frontend no
// necesita ningún cambio.
app.use('/api', require('./routes/auth'));
app.use('/api', require('./routes/roles'));
app.use('/api', require('./routes/usuarios'));
app.use('/api', require('./routes/referencias'));
app.use('/api', require('./routes/observaciones'));
app.use('/api', require('./routes/recomendaciones'));
app.use('/api', require('./routes/garantias'));
app.use('/api', require('./routes/whatsapp'));
app.use('/api', require('./routes/metrologia'));
app.use('/api', require('./routes/iso2859'));
app.use('/api', require('./routes/auditoria'));
// 24/11/2026: se quitó el módulo Calidad General (routes/calidad.js y
// Public/calidad.html). data/calidad.js se conserva: lo usa el bot de
// WhatsApp para los resúmenes y reportes periódicos.
app.use('/api', require('./routes/valoresCableado'));
// 04/12/2026: se quitó Producción por Fábrica (routes/produccion.js,
// Public/produccion.html y la sincronización con Excel/PowerShell) con sus
// tablas (MIGRACIÓN #79). Lo reemplaza Productos no conformes (routes/pnc.js).
// 24/11/2026: se quitó el módulo Reportes (Comunicados, Problemas y
// Trazabilidad de soluciones) con sus tablas (MIGRACIÓN #63).
app.use('/api', require('./routes/cajaRoja'));
app.use('/api', require('./routes/liberaciones'));
app.use('/api', require('./routes/snc'));
app.use('/api', require('./routes/novedades'));
app.use('/api', require('./routes/inspecciones'));
app.use('/api', require('./routes/formatos'));
// MIGRACIÓN #76 (03/12/2026): Reporte informativo.
app.use('/api', require('./routes/informativo'));
// 03/12/2026: Consulta de lotes. Lee directamente los libros de producción
// de la NAS (sin Excel). La versión que usaba Lotes General.xlsx + Excel
// (routes/lotes.js) se retiró por decisión de Julio y ya no se carga.
app.use('/api', require('./routes/lotesDirecto'));
// 03/12/2026: Inventario de almacenes (Almacén 3 y 15, lectura directa).
app.use('/api', require('./routes/inventario'));
// 04/12/2026: Productos no conformes (PNC): 8 archivos de calidad, lectura directa.
app.use('/api', require('./routes/pnc'));
// 05/12/2026: Producción (9 libros de rendimiento, lectura directa; no es el
// módulo anterior "Producción por Fábrica", que se eliminó en la MIGRACIÓN #79).
app.use('/api', require('./routes/produccion'));
// 09/12/2026: Tablero de calidad (cruce de PNC y Producción, solo lectura).
app.use('/api', require('./routes/tableroCalidad'));
// MIGRACIÓN #65 (27/11/2026): tabla única de referencias.
app.use('/api', require('./routes/maestro'));

// Cualquier /api/... que no coincidió con ninguna ruta de arriba (ej. una URL
// mal escrita) responde con JSON en vez de la página HTML de error por
// defecto de Express, que es lo que espera el frontend.
app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// Manejador de errores centralizado: debe ir después de todas las rutas.
// Cualquier error que una ruta no haya manejado por su cuenta (por ejemplo,
// uno que llegue a través de asyncHandler) termina respondiendo aquí con el
// mismo formato de siempre ({ error: mensaje }), en vez de tumbar el
// servidor o mostrar una página de error genérica.
app.use(manejadorDeErrores);

// ======================== INICIAR SERVIDOR ========================
// Copia de prueba con SQL Server (iniciar_prueba_sqlserver.cmd): SIN_WHATSAPP=1
// no arranca el bot (la sesión de WhatsApp es una sola y la usa la app
// normal) y SIN_TAREAS_AUTOMATICAS=1 no corre las tareas programadas
// (limpieza de obsoletas, cierre de lotes ISO, sincronización con Excel),
// para que la copia de prueba no haga doble trabajo ni toque archivos
// compartidos. Sin esas variables, todo funciona igual que siempre.
const SIN_WHATSAPP = process.env.SIN_WHATSAPP === '1';
const SIN_TAREAS_AUTOMATICAS = process.env.SIN_TAREAS_AUTOMATICAS === '1';

inicializarBaseDatos().then(() => {
  // whatsapp_bot_service ya fue requerido dentro de routes/whatsapp.js; Node
  // cachea el módulo, así que esta es la misma instancia (comportamiento de
  // siempre: un solo cliente de WhatsApp compartido).
  if (SIN_WHATSAPP) {
    console.log('📵 Bot de WhatsApp desactivado en esta copia (SIN_WHATSAPP=1).');
  } else {
    const whatsappService = require('./whatsapp_bot_service');
    whatsappService.iniciarBotWhatsApp(getDb());
  }

  // Antes: app.listen(PORT). Ahora arranca con HTTPS si el certificado
  // existe (ver utils/servidorHttps.js); si no, sigue en http:// igual que
  // siempre.
  iniciarServidor(app, PORT, (protocolo) => {
    console.log(`\n🚀 Servidor en ${protocolo}://localhost:${PORT}`);
    if (protocolo === 'https') {
      console.log(`🔒 HTTPS activo. Las direcciones http:// redirigen solas a https://.`);
      // Aviso 30 días antes de que venza el certificado (consola y, en la
      // app normal, WhatsApp al administrador).
      vigilarVencimiento(SIN_WHATSAPP ? null : (mensaje) => {
        require('./whatsapp_bot_service').enviarAlerta('certificado_https_por_vencer', mensaje);
      });
    }
    console.log(motorBd() === 'sqlserver'
      ? `📁 BD: SQL Server ${process.env.MSSQL_SERVER} / ${process.env.MSSQL_DATABASE}`
      : `📁 BD: ${DB_PATH}`);
    console.log(`📁 Carpetas activas:`);
    CARPETAS_FOTOS.forEach((c, i) => console.log(`   [${i}] ${c}`));
    console.log(`📁 Fotos de cableado: ${CARPETA_FOTOS_CABLEADO}`);
    console.log(`📁 Obsoletas: ${OBSOLETAS_DIR} (se borra lo de más de ${DIAS_RETENCION_OBSOLETAS} días)\n`);

    // Rendimiento (Fase 2, auditoría 10/12/2026): deja leídos los Excel de
    // Lotes, Inventario, PNC y Producción para que la primera persona que
    // abra esas pantallas no espere la lectura completa desde P:. Va aparte
    // del bloque de tareas de abajo para que también corra con
    // SIN_TAREAS_AUTOMATICAS=1 (así se puede probar sin tocar nada más).
    if (process.env.SIN_PRECALENTADO !== '1') {
      require('./utils/precalentarExcel').programar();
    }
  });

  if (SIN_TAREAS_AUTOMATICAS) {
    console.log('⏸️  Tareas automáticas desactivadas en esta copia (SIN_TAREAS_AUTOMATICAS=1).');
    return;
  }

  // Limpieza de uploads/obsoletas: una vez al arrancar y luego cada 24 horas,
  // para que la carpeta no crezca sin límite con fotos y planos que ya
  // fueron reemplazados por una versión nueva hace mucho tiempo.
  // Rendimiento (01/12/2026): la limpieza es asíncrona y la primera corrida
  // se hace un minuto después de arrancar (con el servidor ya atendiendo),
  // no durante el arranque. Sigue repitiéndose cada 24 horas, sin cruzarse
  // dos corridas.
  let limpiezaObsoletasEnCurso = false;
  const ejecutarLimpiezaObsoletas = async () => {
    if (limpiezaObsoletasEnCurso) return;
    limpiezaObsoletasEnCurso = true;
    try {
      const borrados = await limpiarObsoletas(DIAS_RETENCION_OBSOLETAS);
      if (borrados > 0) console.log(`🧹 Limpieza de obsoletas: ${borrados} archivo(s) con más de ${DIAS_RETENCION_OBSOLETAS} días eliminado(s).`);
    } catch (e) {
      console.error('⚠️ Error en la limpieza de obsoletas:', e.message);
    } finally {
      limpiezaObsoletasEnCurso = false;
    }
  };
  setTimeout(ejecutarLimpiezaObsoletas, 60 * 1000);
  setInterval(ejecutarLimpiezaObsoletas, 24 * 60 * 60 * 1000);

  // Cierre automático de lotes de Muestreos ISO 2859-1 que llevan
  // DIAS_INACTIVIDAD_CIERRE_LOTES_ISO días "Pendientes" sin ningún muestreo
  // nuevo (ver cerrarLotesInactivos en data/iso2859.js para el porqué): una
  // vez al arrancar y luego cada 24 horas, igual que la limpieza de
  // obsoletas de arriba.
  const ejecutarCierreLotesInactivosIso = async () => {
    try {
      const cerrados = await cerrarLotesInactivos(DIAS_INACTIVIDAD_CIERRE_LOTES_ISO);
      if (cerrados > 0) console.log(`🔒 Muestreos ISO 2859-1: ${cerrados} lote(s) cerrado(s) por ${DIAS_INACTIVIDAD_CIERRE_LOTES_ISO} día(s) sin actividad.`);
    } catch (e) {
      console.error('⚠️ Error cerrando lotes inactivos de ISO 2859-1:', e.message);
    }
  };
  ejecutarCierreLotesInactivosIso();
  setInterval(ejecutarCierreLotesInactivosIso, 24 * 60 * 60 * 1000);

  // 09/12/2026: "Reporte Garantias.xlsx" (todas las garantías, para
  // Estadísticas). Se revisa al arrancar y cada hora; además se actualiza
  // al guardar garantías (ver utils/reporteGarantias.js).
  require('./utils/reporteGarantias').iniciar();

  // 04/12/2026: aquí estaba el ciclo de sincronización con Excel de
  // Producción por Fábrica (cada 6 horas); se quitó con el módulo (MIGRACIÓN #79).
});
