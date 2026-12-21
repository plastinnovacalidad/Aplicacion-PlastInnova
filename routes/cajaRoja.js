const express = require('express');
const { validarToken, requerirPermiso, requerirPermisoAlternativo, tienePermiso } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errores');
const { registrarCambio } = require('../data/auditoria');
const cajaRoja = require('../data/cajaRoja');
const pdfToolkit = require('../utils/pdfIso2859');
const hallazgos = require('../utils/cajaRojaHallazgos');
const whatsappUsuario = require('../utils/whatsappUsuario');

const router = express.Router();

// ======================== CAJA ROJA (MIGRACIÓN #53) ========================
// Permisos:
//   caja_roja.registrar -> cargar registros y ver los propios
//   caja_roja.ver       -> ver/exportar los registros de todos
//   caja_roja.gestion   -> editar/eliminar registros de todos y reemplazar el maestro
//   (MIGRACIÓN #64) con 'registrar' se pueden editar los registros propios.
const PERMISOS_MODULO = ['caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion'];
const puedeEntrar = requerirPermisoAlternativo(PERMISOS_MODULO);

const MAX_REGISTROS_POR_ENVIO = 100;

// Referencias para la tablet (30/11/2026: salen de la tabla única de
// referencias, ver data/cajaRoja.js -> leerMaestroCentral). La tablet manda
// la versión que ya tiene guardada; si coincide, no se vuelve a descargar todo.
router.get('/caja-roja/maestro', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const maestro = await cajaRoja.leerMaestroCentral();
  if (req.query.version && maestro.actualizado && req.query.version === maestro.actualizado) {
    return res.json({ sinCambios: true, actualizado: maestro.actualizado, total: maestro.total });
  }
  res.json({ actualizado: maestro.actualizado, total: maestro.total, items: maestro.items });
}));

// 30/11/2026: las referencias ya no se cargan aquí sino en Gestión ->
// Referencias (tabla única). Se deja la ruta para avisarle a quien la use.
router.post('/caja-roja/maestro', validarToken, (req, res) => {
  res.status(410).json({ error: 'Las referencias ahora se cargan en Gestión → Referencias (tabla única).' });
});

// Áreas para la tablet (catálogo activo + históricas de Caja roja). Mismo
// permiso de acceso al módulo que el maestro; la tablet las guarda para
// poder seguir registrando sin conexión con las últimas áreas descargadas.
router.get('/caja-roja/areas', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  res.json(await cajaRoja.obtenerAreasCajaRoja());
}));

// Valida y normaliza un registro que manda la tablet. Devuelve el registro
// listo para guardar o { error }.
function prepararRegistro(r, usuario, mapaMaestro, areasValidas) {
  if (!r || typeof r !== 'object') return { error: 'Registro vacío' };
  const uid = String(r.uid || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(uid)) return { error: 'Identificador inválido' };
  const fecha = String(r.fecha || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { error: 'Fecha inválida' };
  const hora = String(r.hora_registro || '');
  if (hora && !/^\d{2}:\d{2}(:\d{2})?$/.test(hora)) return { error: 'Hora inválida' };
  const area = String(r.area || '').trim();
  if (!areasValidas.has(area)) return { error: 'Área inválida' };
  const referencia = String(r.referencia || '').trim().toUpperCase();
  if (!referencia || referencia.length > 100) return { error: 'Referencia inválida' };
  const lote = String(r.lote || '').trim().toUpperCase();
  // 25/11/2026: el lote ya no es obligatorio (se guarda vacío si no viene).
  if (lote.length > 100) return { error: 'Lote demasiado largo' };
  const cantidad = Number(r.cantidad);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 1000000) return { error: 'Cantidad inválida' };

  // El código del ERP y la descripción se toman del maestro del servidor
  // cuando la referencia existe ahí (no de lo que mande la tablet).
  // 30/11/2026: el ID, la descripción y el enlace salen de la tabla única
  // (por la referencia, sin importar mayúsculas ni espacios de sobra). Si una
  // tablet sin conexión manda una referencia que no está, el registro se
  // guarda igual (no se pierde) y queda sin enlazar.
  const delMaestro = mapaMaestro.get(referencia.replace(/\s+/g, ' '));
  return {
    registro: {
      uid, fecha, hora_registro: hora || null, area,
      // Quien registra es siempre el usuario de la sesión, no un nombre
      // que venga escrito desde la tablet.
      usuario_id: usuario.id, usuario_nombre: usuario.nombre,
      f120_id: delMaestro ? delMaestro.f120_id : (String(r.f120_id || '').slice(0, 30) || null),
      referencia,
      descripcion: delMaestro ? delMaestro.descripcion : (String(r.descripcion || '').slice(0, 300) || null),
      maestro_id: delMaestro ? delMaestro.id : null,
      lote, cantidad,
      sin_conexion: !!r.sin_conexion,
    },
  };
}

// Recibe uno o varios registros (la tablet envía de a lotes lo que tenga
// pendiente). Cada uno responde por separado: guardado, duplicado (ya había
// llegado antes, no se repite) o rechazado (con el motivo).
router.post('/caja-roja/registros', validarToken, requerirPermiso('caja_roja.registrar'), asyncHandler(async (req, res) => {
  const lista = Array.isArray(req.body && req.body.registros) ? req.body.registros : [];
  if (!lista.length) return res.status(400).json({ error: 'No se recibieron registros' });
  if (lista.length > MAX_REGISTROS_POR_ENVIO) {
    return res.status(400).json({ error: `Máximo ${MAX_REGISTROS_POR_ENVIO} registros por envío` });
  }
  const mapaMaestro = (await cajaRoja.leerMaestroCentral()).porClave;
  const areasValidas = new Set(await cajaRoja.listarAreasValidas());
  const resultados = [];
  const guardados = [];
  for (const r of lista) {
    const { registro, error } = prepararRegistro(r, req.usuario, mapaMaestro, areasValidas);
    if (error) { resultados.push({ uid: r && r.uid, estado: 'rechazado', error }); continue; }
    const nuevo = await cajaRoja.insertarRegistro(registro);
    resultados.push({ uid: registro.uid, estado: nuevo ? 'guardado' : 'duplicado' });
    if (nuevo) guardados.push(registro);
  }
  // 09/12/2026 (pedido por Julio): ya no se manda un WhatsApp cada vez que
  // se guardan registros (antes, desde el 02/12/2026, iba un mensaje corto a
  // quien registró). Por WhatsApp solo sale el resumen semanal en PDF, con el
  // botón "Resumen PDF a mi WhatsApp" (GET /caja-roja/resumen-pdf?whatsapp=1).
  // "whatsapp: null" se deja en la respuesta para que la tablet no muestre
  // ningún aviso.
  res.json({ resultados, whatsapp: null });
}));

// Consulta. Quien solo tiene 'caja_roja.registrar' ve únicamente lo que
// registró él mismo; con 'caja_roja.ver' o 'caja_roja.gestion' ve todo.
router.get('/caja-roja/registros', validarToken, puedeEntrar, asyncHandler(async (req, res) => {
  const fechaValida = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const veTodo = tienePermiso(req.usuario.rol_id, 'caja_roja.ver') || tienePermiso(req.usuario.rol_id, 'caja_roja.gestion');
  const areasValidas = new Set(await cajaRoja.listarAreasValidas());
  const registros = await cajaRoja.listarRegistros({
    desde: fechaValida(req.query.desde),
    hasta: fechaValida(req.query.hasta),
    area: areasValidas.has(req.query.area) ? req.query.area : null,
    usuarioId: veTodo ? null : req.usuario.id,
  });
  res.json({ registros, soloPropios: !veTodo });
}));

// Reporte semanal (o de cualquier rango hasta 92 días): totales, piezas por
// referencia, por fábrica y por día, más los totales del período anterior
// del mismo largo (la semana anterior, si se pide una semana) para comparar.
// Solo para quien ve los registros de todos.
const DIA_MS = 24 * 60 * 60 * 1000;
const fechaUTC = (txt) => new Date(txt + 'T00:00:00Z');
const textoFecha = (d) => d.toISOString().slice(0, 10);

router.get('/caja-roja/resumen', validarToken, requerirPermisoAlternativo(['caja_roja.ver', 'caja_roja.gestion']), asyncHandler(async (req, res) => {
  const { desde, hasta } = req.query;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(desde || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(hasta || ''))) {
    return res.status(400).json({ error: 'Indica las fechas desde y hasta' });
  }
  const dias = Math.round((fechaUTC(hasta) - fechaUTC(desde)) / DIA_MS) + 1;
  if (!(dias >= 1 && dias <= 92)) return res.status(400).json({ error: 'El rango debe ser de 1 a 92 días' });
  const areasValidas = new Set(await cajaRoja.listarAreasValidas());
  const area = areasValidas.has(req.query.area) ? req.query.area : null;

  const actual = await cajaRoja.resumenRegistros({ desde, hasta, area });
  const antDesde = textoFecha(new Date(fechaUTC(desde).getTime() - dias * DIA_MS));
  const antHasta = textoFecha(new Date(fechaUTC(desde).getTime() - DIA_MS));
  const anterior = await cajaRoja.resumenRegistros({ desde: antDesde, hasta: antHasta, area });
  // 27/11/2026 (pedido por Julio): tendencia de 8 semanas y "qué cambió"
  // (utils/cajaRojaHallazgos.js). La tendencia solo aplica a una semana.
  const tendencia = dias === 7 ? await tendenciaSemanal(desde, hasta, area) : null;

  res.json({
    desde, hasta, area,
    ...actual,
    // porArea y porReferencia de la semana anterior: para la variación por
    // fábrica y por referencia. Los totales siguen en el mismo lugar de antes.
    anterior: { desde: antDesde, hasta: antHasta, ...anterior.totales, porArea: anterior.porArea, porReferencia: anterior.porReferencia },
    tendencia,
    promedioAnterior: hallazgos.promedioAnterior(tendencia),
    hallazgos: hallazgos.calcularHallazgos({ actual, anterior, tendencia, area }),
  });
}));

// Piezas de las últimas 8 semanas (la pedida es la última). Una sola consulta.
async function tendenciaSemanal(desde, hasta, area) {
  const filas = await cajaRoja.piezasPorFecha({ desde: hallazgos.inicioTendencia(desde), hasta, area });
  return hallazgos.armarTendencia(desde, filas);
}

// MIGRACIÓN #64 (26/11/2026, pedido por Julio): editar un registro ya
// cargado. 'gestion' edita cualquiera; 'registrar' solo los que cargó él
// mismo (de cualquier fecha). Cada cambio queda en registro_cambios con el
// antes y el después.
router.put('/caja-roja/registros/:id', validarToken, requerirPermisoAlternativo(['caja_roja.registrar', 'caja_roja.gestion']), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Id inválido' });
  const registro = await cajaRoja.buscarRegistro(id);
  if (!registro) return res.status(404).json({ error: 'Registro no encontrado' });
  const esGestion = tienePermiso(req.usuario.rol_id, 'caja_roja.gestion');
  if (!esGestion && Number(registro.usuario_id) !== Number(req.usuario.id)) {
    return res.status(403).json({ error: 'Solo puedes editar los registros que cargaste tú' });
  }

  const b = req.body || {};
  const fecha = String(b.fecha || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: 'Fecha inválida' });
  const area = String(b.area || '').trim();
  if (!area) return res.status(400).json({ error: 'Área inválida' });
  if (area !== registro.area) {
    const areasValidas = new Set(await cajaRoja.listarAreasValidas());
    if (!areasValidas.has(area)) return res.status(400).json({ error: 'Área inválida' });
  }
  const referencia = String(b.referencia || '').trim().toUpperCase();
  if (!referencia || referencia.length > 100) return res.status(400).json({ error: 'Referencia inválida' });
  const lote = String(b.lote || '').trim().toUpperCase();
  if (lote.length > 100) return res.status(400).json({ error: 'Lote demasiado largo' });
  const cantidad = Number(b.cantidad);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 1000000) return res.status(400).json({ error: 'Cantidad inválida' });

  // Si cambia la referencia, tiene que existir en el maestro; el ID y la
  // descripción salen de ahí. Si no cambia, se dejan como estaban.
  let f120Id = registro.f120_id, descripcion = registro.descripcion, maestroId = registro.maestro_id || null;
  const enMaestro = await cajaRoja.buscarEnMaestro(referencia);
  if (referencia !== registro.referencia) {
    // 30/11/2026: la referencia nueva tiene que estar activa en la tabla única.
    // También se aceptan las pendientes de crear en el ERP (las mismas que ofrece la tablet).
    if (!enMaestro || !['ERP', 'PENDIENTE_ERP'].includes(enMaestro.origen) || !enMaestro.activa) return res.status(400).json({ error: 'Esa referencia no está en la tabla de referencias' });
    f120Id = enMaestro.f120_id; descripcion = enMaestro.descripcion;
  }
  if (enMaestro) maestroId = enMaestro.id;

  const antes = { fecha: registro.fecha, area: registro.area, referencia: registro.referencia, lote: registro.lote || '', cantidad: Number(registro.cantidad) };
  const despues = { fecha, area, referencia, lote, cantidad };
  const nombres = { fecha: 'Fecha', area: 'Área', referencia: 'Referencia', lote: 'Lote', cantidad: 'Cantidad' };
  const mostrar = (v) => (v === '' || v == null ? '(vacío)' : String(v));
  const cambios = Object.keys(nombres).filter(k => antes[k] !== despues[k])
    .map(k => `${nombres[k]} ${mostrar(antes[k])} → ${mostrar(despues[k])}`);
  if (!cambios.length) return res.json({ success: true, sinCambios: true, registro });

  await cajaRoja.actualizarRegistro(id, { fecha, area, f120_id: f120Id, referencia, descripcion, lote, cantidad, maestro_id: maestroId }, req.usuario.id, req.usuario.nombre);
  await registrarCambio({
    modulo: 'Caja roja', entidad: 'caja_roja_registros', entidadId: id, accion: 'Edición',
    detalle: `${cambios.join('; ')} (registrado por ${registro.usuario_nombre || '—'})`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true, registro: await cajaRoja.buscarRegistro(id) });
}));

// Resumen semanal en PDF (pedido por Julio, 27/11/2026): página general con
// el resumen por fábrica y el top 10 de la semana, y una página por fábrica
// con los días en que se cargó y su top 10 de referencias. Ver
// utils/pdfCajaRoja.js. Mismo permiso que el reporte semanal.
router.get('/caja-roja/resumen-pdf', validarToken, requerirPermisoAlternativo(['caja_roja.ver', 'caja_roja.gestion']), asyncHandler(async (req, res) => {
  const { desde, hasta } = req.query;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(desde || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(hasta || ''))) {
    return res.status(400).json({ error: 'Indica las fechas desde y hasta' });
  }
  const dias = Math.round((fechaUTC(hasta) - fechaUTC(desde)) / DIA_MS) + 1;
  if (dias !== 7) return res.status(400).json({ error: 'El resumen en PDF es por semana (7 días)' });
  const registros = await cajaRoja.listarRegistros({ desde, hasta });
  const antDesde = textoFecha(new Date(fechaUTC(desde).getTime() - 7 * DIA_MS));
  const antHasta = textoFecha(new Date(fechaUTC(desde).getTime() - DIA_MS));
  const registrosAnterior = await cajaRoja.listarRegistros({ desde: antDesde, hasta: antHasta });
  // 27/11/2026: tendencia de 8 semanas y "qué cambió", lo mismo que la pantalla.
  const tendencia = await tendenciaSemanal(desde, hasta, null);
  const resumenActual = await cajaRoja.resumenRegistros({ desde, hasta, area: null });
  const resumenAnterior = await cajaRoja.resumenRegistros({ desde: antDesde, hasta: antHasta, area: null });
  const listaHallazgos = hallazgos.calcularHallazgos({ actual: resumenActual, anterior: resumenAnterior, tendencia, area: null });
  const { dibujarResumenCajaRoja, semanaIso } = require('../utils/pdfCajaRoja');
  const areasPdf = [...new Set([
    ...resumenActual.porArea.map(a => a.area),
    ...resumenAnterior.porArea.map(a => a.area),
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const nombreDescarga = `caja_roja_resumen_semana_${semanaIso(desde)}_${desde.slice(0, 4)}.pdf`;

  // Se arma el PDF completo en memoria para poder guardarlo también en la
  // carpeta de registros (pedido por Julio, 27/11/2026) además de mandarlo.
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ margin: pdfToolkit.MARGEN, size: 'A4', bufferPages: true });
  const partes = [];
  doc.on('data', (c) => partes.push(c));
  const terminado = new Promise((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });
  dibujarResumenCajaRoja(doc, {
    desde, hasta, areas: areasPdf, registros, registrosAnterior,
    tendencia, promedioAnterior: hallazgos.promedioAnterior(tendencia), hallazgos: listaHallazgos,
  });
  doc.end();
  await terminado;
  const buffer = Buffer.concat(partes);

  // Copia en la carpeta compartida. Si no se puede guardar (unidad P: sin
  // conexión, archivo abierto), igual se entrega el PDF y se avisa.
  const guardado = await guardarPdfEnCarpeta(buffer, desde, hasta, semanaIso(desde));
  if (guardado.archivo) res.setHeader('X-Archivo-Guardado', encodeURIComponent(guardado.archivo));
  if (guardado.error) res.setHeader('X-Error-Guardado', encodeURIComponent(guardado.error));
  // 02/12/2026: con ?whatsapp=1 (botón "Resumen PDF a mi WhatsApp") el bot
  // también le manda el PDF a quien lo pidió. X-Whatsapp: "ok" o el motivo.
  if (req.query.whatsapp === '1') {
    const w = await whatsappUsuario.enviarEnSegundoPlano(req.usuario,
      { buffer, mimetype: 'application/pdf', nombre: nombreDescarga },
      `Caja roja - Resumen semana ${semanaIso(desde)} (${desde} al ${hasta})`, 'Resumen de caja roja');
    res.setHeader('X-Whatsapp', w.programado ? 'ok' : encodeURIComponent(w.motivo || 'No se pudo enviar'));
  }
  res.setHeader('Access-Control-Expose-Headers', 'X-Archivo-Guardado, X-Error-Guardado, X-Whatsapp');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${nombreDescarga}"`);
  res.send(buffer);
}));

// Carpeta donde queda una copia de cada resumen semanal que se pide.
// Se puede cambiar con RUTA_PDF_CAJA_ROJA en el .env (02/12/2026: la carpeta
// pasó a llamarse "1.Registros Caja Roja"; antes "...Caja Roja L"). El archivo se llama
// por la semana y sus fechas; si se vuelve a pedir la misma semana, se
// reemplaza por la versión nueva (con los registros que haya en ese momento).
const RUTA_PDF_CAJA_ROJA = process.env.RUTA_PDF_CAJA_ROJA
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\1.Registros Caja Roja';

// Rendimiento (01/12/2026): escritura asíncrona (antes writeFileSync y
// renameSync en la NAS bloqueaban el servidor mientras escribía). Mismo
// resultado: { archivo } o { error } con los mismos mensajes; nunca lanza.
async function guardarPdfEnCarpeta(buffer, desde, hasta, semana) {
  const fs = require('fs');
  const path = require('path');
  try {
    const info = await fs.promises.stat(RUTA_PDF_CAJA_ROJA);
    if (!info.isDirectory()) throw new Error('no es carpeta');
  } catch (e) {
    return { error: `No se encontró la carpeta ${RUTA_PDF_CAJA_ROJA} (¿unidad P: conectada?)` };
  }
  const nombre = `Caja roja ${desde.slice(0, 4)}-S${String(semana).padStart(2, '0')} (${desde} al ${hasta}).pdf`;
  const ruta = path.join(RUTA_PDF_CAJA_ROJA, nombre);
  const temporal = ruta + '.tmp';
  try {
    await fs.promises.writeFile(temporal, buffer);
    await fs.promises.rename(temporal, ruta);
    return { archivo: nombre };
  } catch (e) {
    await fs.promises.unlink(temporal).catch(() => { /* nada que limpiar */ });
    if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) {
      return { error: `No se pudo reemplazar "${nombre}": puede estar abierto. Ciérralo y vuelve a generarlo.` };
    }
    return { error: `No se pudo guardar en la carpeta: ${e.message}` };
  }
}

router.delete('/caja-roja/registros/:id', validarToken, requerirPermiso('caja_roja.gestion'), asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Id inválido' });
  const registro = await cajaRoja.buscarRegistro(id);
  if (!registro) return res.status(404).json({ error: 'Registro no encontrado' });
  await cajaRoja.eliminarRegistro(id, req.usuario.id, req.usuario.nombre);
  await registrarCambio({
    modulo: 'Caja roja', entidad: 'caja_roja_registros', entidadId: id, accion: 'Eliminación',
    detalle: `${registro.fecha} · ${registro.area} · ${registro.referencia} · ${registro.lote ? 'Lote ' + registro.lote : 'Sin lote'} · Cant. ${registro.cantidad} (registrado por ${registro.usuario_nombre || '—'})`,
    usuarioId: req.usuario.id, usuarioNombre: req.usuario.nombre,
  });
  res.json({ success: true });
}));

module.exports = router;
