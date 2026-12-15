// ======================== Reporte de Inspección (Metrología) como IMAGEN ========================
// Julio primero pidió PDF y luego cambió de opinión: quiere que el reporte
// que se manda por WhatsApp al guardar una inspección de un molde sea una
// sola IMAGEN compacta (una captura, no un PDF de varias páginas con mucho
// espacio en blanco). Este archivo solo arma el HTML del reporte — quien lo
// convierte a imagen es whatsapp_bot_service.js (generarImagenInspeccion),
// reutilizando el navegador que whatsapp-web.js ya tiene abierto para la
// sesión de WhatsApp (client.pupBrowser) en vez de agregar Puppeteer como
// dependencia aparte (whatsapp-web.js ya lo trae adentro, y en un
// node_modules anidado que este archivo no podría' require()'ar
// directamente sin ese atajo).
//
// A diferencia de utils/pdfInspeccionMetrologia.js (que ya no se usa desde
// que se cambió a imagen, pero se deja en el proyecto por si más adelante
// se quiere volver a ofrecer como opción), acá no hay que preocuparse por
// saltos de página: es una sola imagen tan alta como haga falta el
// contenido, así que el layout es un documento HTML normal de arriba a
// abajo, sin ninguna lógica de paginación.
const fs = require('fs');
const path = require('path');

const EXTENSIONES_IMAGEN = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'];

function esArchivoImagen(ruta) {
  if (!ruta) return false;
  return EXTENSIONES_IMAGEN.includes(path.extname(ruta).toLowerCase());
}

function mimeDeArchivo(ruta) {
  const ext = path.extname(ruta).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  return 'image/jpeg';
}

// El plano y las fotos de evidencia se insertan como data URI (base64)
// directamente en el HTML en vez de como <img src="file://..."> — así el
// HTML queda autocontenido y no depende de que Chrome tenga permiso de
// leer rutas de archivo locales al renderizarlo.
function imagenComoDataUri(ruta) {
  if (!ruta || !esArchivoImagen(ruta) || !fs.existsSync(ruta)) return null;
  try {
    const buffer = fs.readFileSync(ruta);
    return `data:${mimeDeArchivo(ruta)};base64,${buffer.toString('base64')}`;
  } catch (e) {
    return null;
  }
}

function escapeHtml(texto) {
  return String(texto === null || texto === undefined ? '' : texto)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Mismo motivo que en pdfInspeccionMetrologia.js: los valores vienen de
// columnas REAL de SQLite y traen ruido de punto flotante
// (82.80000000000001 en vez de 82.8) — se redondea a 3 decimales.
function formatearNumero(n) {
  if (n === null || n === undefined || n === '') return '-';
  const num = Number(n);
  if (isNaN(num)) return escapeHtml(n);
  return String(Math.round(num * 1000) / 1000);
}

function colorEstado(estado) {
  const v = (estado || '').toString().toUpperCase();
  if (v === 'CONFORME') return { bg: '#E9FBF0', color: '#22874C' };
  if (v === 'FUERA DE TOLERANCIA') return { bg: '#FFF0F0', color: '#C53030' };
  return { bg: '#EDF1F7', color: '#4A5568' };
}

function construirHtmlReporteInspeccion(codigo, inspeccion, medidas, planoRuta) {
  const todasConformes = medidas.length > 0 && medidas.every(m => (m.estado || '').toUpperCase() === 'CONFORME');
  const resultadoGeneral = medidas.length === 0 ? 'SIN MEDIDAS' : (todasConformes ? 'CONFORME' : 'FUERA DE TOLERANCIA');
  const colorGeneral = colorEstado(resultadoGeneral);

  const planoDataUri = imagenComoDataUri(planoRuta);
  let planoHtml;
  if (planoDataUri) {
    planoHtml = `<img src="${planoDataUri}" class="plano-img" alt="Plano">`;
  } else if (!planoRuta) {
    planoHtml = `<div class="nota">Esta referencia no tiene un plano activo cargado.</div>`;
  } else if (!esArchivoImagen(planoRuta)) {
    planoHtml = `<div class="nota">El plano de esta referencia está en formato PDF — consúltelo en el módulo de Metrología del sistema.</div>`;
  } else {
    planoHtml = `<div class="nota">El archivo del plano no se encontró en el servidor.</div>`;
  }

  const filasTabla = medidas.map(m => {
    const c = colorEstado(m.estado);
    return `
      <tr>
        <td>${escapeHtml(m.cota)}</td>
        <td class="num">${formatearNumero(m.medida_estandar)}</td>
        <td class="num">${formatearNumero(m.tolerancia_minima)} - ${formatearNumero(m.tolerancia_maxima)}</td>
        <td class="num">${formatearNumero(m.medida_real)}</td>
        <td><span class="badge" style="background:${c.bg};color:${c.color};">${escapeHtml(m.estado)}</span></td>
      </tr>`;
  }).join('');

  const conFoto = medidas
    .map(m => ({ m, dataUri: imagenComoDataUri(m.imagen_evidencia) }))
    .filter(x => x.dataUri);
  const fotosHtml = conFoto.length === 0 ? '' : `
    <div class="seccion-titulo">Fotos de evidencia (${conFoto.length})</div>
    <div class="fotos-grid">
      ${conFoto.map(({ m, dataUri }) => `
        <div class="foto-item">
          <div class="foto-label">${escapeHtml(m.cota)}</div>
          <img src="${dataUri}" class="foto-img" alt="Evidencia ${escapeHtml(m.cota)}">
        </div>
      `).join('')}
    </div>
  `;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; width: 620px; background: #ffffff; color: #1A202C; }
  .header { background: #2C43A2; color: #fff; padding: 12px 16px; }
  .header h1 { margin: 0; font-size: 15px; font-weight: 700; }
  .header .fecha { font-size: 9px; color: #D8DEF3; margin-top: 2px; }
  .panel { padding: 10px 16px 6px; }
  .panel-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 14px; font-size: 11px; }
  .panel-grid .label { color: #718096; font-weight: 700; }
  .resultado { display: inline-block; padding: 3px 10px; border-radius: 10px; font-weight: 700; font-size: 10px; margin-top: 6px; }
  .seccion-titulo { font-size: 12px; font-weight: 700; margin: 8px 16px 4px; padding-left: 8px; border-left: 3px solid #2C43A2; }
  .plano-wrap { padding: 4px 16px 10px; text-align: center; }
  .plano-img { max-width: 100%; max-height: 260px; border: 1px solid #DCE3ED; border-radius: 4px; }
  .nota { font-size: 10px; color: #718096; padding: 0 16px 8px; }
  table { width: calc(100% - 32px); margin: 0 16px 10px; border-collapse: collapse; font-size: 10.5px; }
  th { background: #2C43A2; color: #fff; padding: 5px 6px; text-align: left; font-size: 9.5px; }
  td { padding: 4px 6px; border-bottom: 1px solid #EDF1F7; }
  td.num { text-align: right; }
  .badge { padding: 2px 8px; border-radius: 8px; font-weight: 700; font-size: 9px; white-space: nowrap; }
  .fotos-grid { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 12px; }
  .foto-item { width: 90px; }
  .foto-label { font-size: 9px; font-weight: 700; margin-bottom: 2px; }
  .foto-img { width: 90px; height: 90px; object-fit: cover; border-radius: 4px; border: 1px solid #DCE3ED; }
  .pie { padding: 8px 16px; font-size: 8.5px; color: #A0AEC0; border-top: 1px solid #EDF1F7; }
</style>
</head>
<body>
  <div class="header">
    <h1>PLAST INNOVA — Reporte de Inspección: ${escapeHtml(codigo)}</h1>
    <div class="fecha">Generado: ${new Date().toLocaleString('es-CO')}</div>
  </div>
  <div class="panel">
    <div class="panel-grid">
      <div><span class="label">Fecha:</span> ${escapeHtml(inspeccion.fecha)}</div>
      <div><span class="label">Responsable:</span> ${escapeHtml(inspeccion.responsable)}</div>
      <div><span class="label">Lote:</span> ${escapeHtml(inspeccion.lote || '-')}</div>
      <div><span class="label">Registrado por:</span> ${escapeHtml(inspeccion.creado_por_nombre || '-')}</div>
    </div>
    <div class="resultado" style="background:${colorGeneral.bg}; color:${colorGeneral.color};">Resultado general: ${resultadoGeneral}</div>
  </div>
  <div class="seccion-titulo">Plano de referencia</div>
  <div class="plano-wrap">${planoHtml}</div>
  <div class="seccion-titulo">Medidas registradas (${medidas.length})</div>
  <table>
    <thead><tr><th>Cota</th><th>Med. Est.</th><th>Tolerancia</th><th>Med. Real</th><th>Estado</th></tr></thead>
    <tbody>${filasTabla}</tbody>
  </table>
  ${fotosHtml}
  <div class="pie">Plast-Innova S.A. · Sistema de Calidad · Documento generado automáticamente</div>
</body>
</html>`;
}

// ======================== REPORTE RÁPIDO COMO IMAGEN (10/12/2026) ========================
// Pedido por Julio: el reporte de una inspección ya no se manda en PDF sino
// como UNA imagen, con los mismos datos del "Reporte rápido" en PDF
// (utils/pdfInspeccionMetrologia.js): decisión CONFORME / NO CONFORME,
// datos de la inspección, acción y la tabla de desviaciones. (10/12/2026,
// Julio: sin los cuadros de medidas/conformes/desviaciones ni la observación
// de la inspección; solo la observación que se escribe al enviar.) Solo se genera al tocar "Enviar a mi WhatsApp" (al
// guardar ya no se envía nada). `nota`: observación opcional que se escribe
// al enviar; sale en la imagen con el nombre de quien la escribió y NO
// cambia la inspección guardada.
let LOGO_PATH = null;
try { ({ LOGO_PATH } = require('../settings/paths')); } catch (e) { LOGO_PATH = null; }

function estadoRapido(medidas) {
  if (!medidas || medidas.length === 0) return 'REQUIERE SEGUIMIENTO';
  return medidas.every(m => (m.estado || '').toUpperCase() === 'CONFORME') ? 'CONFORME' : 'NO CONFORME';
}

function diferenciaFuera(m) {
  const real = Number(m.medida_real), minimo = Number(m.tolerancia_minima), maximo = Number(m.tolerancia_maxima);
  if ([real, minimo, maximo].some(Number.isNaN)) return '-';
  if (real > maximo) return `+${formatearNumero(real - maximo)}`;
  if (real < minimo) return `-${formatearNumero(minimo - real)}`;
  return '0';
}

function textoConSaltos(t) {
  return escapeHtml(t).replace(/\r?\n/g, '<br>');
}

function construirHtmlReporteRapido(codigo, inspeccion, medidas, planoRuta, nota) {
  medidas = medidas || [];
  const noConformes = medidas.filter(m => (m.estado || '').toUpperCase() !== 'CONFORME');
  const estado = estadoRapido(medidas);
  const tono = estado === 'CONFORME' ? { c: '#22874C', bg: '#E9FBF0' } : estado === 'NO CONFORME' ? { c: '#C53030', bg: '#FFF0F0' } : { c: '#B7791F', bg: '#FFF7E6' };
  const detalle = estado === 'CONFORME'
    ? `Las ${medidas.length} medidas cumplen el plano vigente.`
    : estado === 'NO CONFORME'
      ? `${noConformes.length} cota(s) requieren corrección antes de liberar producción.`
      : 'No hay medidas registradas para tomar una decisión de liberación.';
  const accion = estado === 'CONFORME'
    ? 'Liberar la referencia y conservar este reporte como evidencia de inspección.'
    : estado === 'NO CONFORME'
      ? 'No liberar producción. Ajustar el molde y repetir las medidas señaladas.'
      : 'Registrar las medidas para definir si la referencia se puede liberar.';
  // 10/12/2026 (Julio): el tratamiento lo elige quien envía el reporte
  // (Liberar / Rechazar / Reclasificar / Reparar). Si no viene (envío
  // automático a administradores) queda la acción sugerida de antes.
  const TONOS_TRAT = { Liberar: '#22874C', Rechazar: '#C53030', Reclasificar: '#2B5EA7', Reparar: '#B85C00' };
  const tratamiento = nota && TONOS_TRAT[nota.tratamiento] ? nota.tratamiento : null;
  const logo = imagenComoDataUri(LOGO_PATH);
  // 11/12/2026 (Julio): sin los cuadros de referencia, fecha de inspección
  // ni inspector; el inspector pasa abajo junto a la línea de evidencia.
  const datos = [
    ['Lote', inspeccion.lote || '-'],
    ...(inspeccion.maquina ? [['Máquina', `Máquina ${inspeccion.maquina}`]] : []),
  ];
  const notaTxt = nota && nota.texto && String(nota.texto).trim();
  const fotos = medidas.filter(m => m.imagen_evidencia).length;
  // 10/12/2026 (Julio, mockup del lienzo): las cotas no conformes van como
  // renglones grandes (nombre, rango permitido, medida real y cuánto se
  // pasó) en vez de la tabla pequeña de "Desviaciones".
  const textoDesvio = (m) => {
    const d = diferenciaFuera(m);
    if (d.startsWith('+')) return `${d} sobre el máximo`;
    if (d.startsWith('-') && d !== '-') return `${d.replace('-', '−')} bajo el mínimo`;
    return 'Fuera de tolerancia';
  };
  const filas = noConformes.map(m => {
    const tol = m.tolerancia !== null && m.tolerancia !== undefined && m.tolerancia !== '' ? ` ± ${formatearNumero(m.tolerancia)}` : '';
    return `
    <div class="nc">
      <div class="nc-txt">
        <div class="nc-cota">${escapeHtml(m.cota)}</div>
        <div class="nc-rango">Permitido ${formatearNumero(m.tolerancia_minima)} – ${formatearNumero(m.tolerancia_maxima)} (${formatearNumero(m.medida_estandar)}${tol})</div>
      </div>
      <div class="nc-med">
        <div class="nc-real">${formatearNumero(m.medida_real)}</div>
        <div class="nc-dif">${escapeHtml(textoDesvio(m))}</div>
      </div>
    </div>`;
  }).join('');
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; width: 640px; background: #fff; color: #1A202C; }
  .cab { display: flex; align-items: center; gap: 14px; padding: 14px 20px; border-bottom: 4px solid #2C43A2; }
  .cab img { height: 34px; }
  .cab h1 { margin: 0; font-size: 18px; color: #111B43; }
  .cab .sub { font-size: 12px; color: #6E7787; margin-top: 2px; }
  .decision { margin: 16px 20px 12px; padding: 14px 18px; border-radius: 10px; background: ${tono.bg}; border-left: 7px solid ${tono.c}; }
  .decision .et { font-size: 11px; font-weight: 700; color: #6E7787; letter-spacing: .04em; }
  .decision .est { font-size: 30px; font-weight: 800; color: ${tono.c}; line-height: 1.15; }
  .decision .det { font-size: 14px; color: #363D4A; margin-top: 2px; }
  .datos { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; margin: 0 20px 12px; }
  .dato { background: #F7F8FA; border: 1px solid #E2E6EE; border-radius: 8px; padding: 7px 10px; }
  .dato span { display: block; font-size: 10.5px; font-weight: 700; color: #6E7787; text-transform: uppercase; letter-spacing: .03em; }
  .dato b { font-size: 15px; color: #111B43; }
  .tarjetas { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 0 20px 12px; }
  .tarjeta { border-radius: 8px; padding: 8px; text-align: center; background: #F7F8FA; border: 1px solid #E2E6EE; }
  .tarjeta span { display: block; font-size: 10.5px; font-weight: 700; color: #6E7787; letter-spacing: .04em; }
  .tarjeta b { font-size: 26px; }
  .accion { margin: 0 20px 12px; padding: 10px 14px; border-radius: 8px; background: #F5F9FC; font-size: 14px; }
  .accion b { color: #2C43A2; }
  .trat { margin: 0 20px 12px; padding: 10px 16px; border-radius: 8px; color: #fff; display: flex; align-items: baseline; justify-content: center; gap: 10px; }
  .trat span { font-size: 12px; font-weight: 700; letter-spacing: .05em; opacity: .9; }
  .trat b { font-size: 24px; font-weight: 800; text-transform: uppercase; letter-spacing: .03em; }
  .caja-obs { margin: 0 20px 12px; padding: 10px 14px; border-radius: 8px; background: #FFF8E1; border-left: 5px solid #D99A00; font-size: 14px; }
  .caja-obs .quien { font-size: 11.5px; color: #8A6D00; margin-top: 4px; }
  .sec { margin: 4px 20px 6px; padding-left: 8px; border-left: 4px solid #2C43A2; font-size: 15px; font-weight: 700; color: #111B43; }
  table { width: calc(100% - 40px); margin: 0 20px 12px; border-collapse: collapse; font-size: 13.5px; }
  th { background: #2C43A2; color: #fff; padding: 7px 8px; text-align: left; font-size: 12px; }
  th.num { text-align: right; }
  td { padding: 7px 8px; border-bottom: 1px solid #EDF1F7; }
  tr:nth-child(even) td { background: #FAFBFD; }
  td.num { text-align: right; white-space: nowrap; }
  td.dif { color: #C53030; font-weight: 700; }
  .sec-nc { border-left-color: #C53030; color: #C53030; }
  .ncs { display: flex; flex-direction: column; gap: 8px; margin: 0 20px 12px; }
  .nc { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border-radius: 10px; background: #FFF4F4; border: 1.5px solid #F3B8B8; }
  .nc-txt { flex: 1; min-width: 0; }
  .nc-cota { font-size: 17px; font-weight: 700; color: #1A202C; overflow-wrap: anywhere; }
  .nc-rango { font-size: 13px; color: #4E5666; margin-top: 2px; }
  .nc-med { text-align: right; flex-shrink: 0; }
  .nc-real { font-size: 26px; font-weight: 800; color: #C53030; line-height: 1.05; }
  .nc-dif { font-size: 12.5px; font-weight: 700; color: #C53030; margin-top: 2px; white-space: nowrap; }
  .evid { margin: 0 20px 12px; font-size: 12px; color: #6E7787; }
  .pie { padding: 9px 20px; font-size: 11px; color: #A0AEC0; border-top: 1px solid #EDF1F7; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="cab">
    ${logo ? `<img src="${logo}" alt="Plast Innova">` : ''}
    <div><h1>Reporte rápido de inspección</h1><div class="sub">Metrología · ${escapeHtml(codigo)}</div></div>
  </div>
  <div class="decision"><div class="et">DECISIÓN DE INSPECCIÓN</div><div class="est">${estado}</div><div class="det">${escapeHtml(detalle)}</div></div>
  <div class="datos">${datos.map(([e, v]) => `<div class="dato"><span>${escapeHtml(e)}</span><b>${escapeHtml(v)}</b></div>`).join('')}</div>
  ${tratamiento
    ? `<div class="trat" style="background:${TONOS_TRAT[tratamiento]}"><b>${escapeHtml(tratamiento)}</b></div>`
    : `<div class="accion"><b>ACCIÓN:</b> ${escapeHtml(accion)}</div>`}
  ${notaTxt ? `<div class="caja-obs">${textoConSaltos(notaTxt)}<div class="quien">${escapeHtml(nota.autor || '')}${nota.fecha ? ' · ' + escapeHtml(nota.fecha) : ''}</div></div>` : ''}
  ${noConformes.length ? `<div class="sec sec-nc">Cotas no conformes (${noConformes.length})</div>
  <div class="ncs">${filas}</div>` : ''}
  <div class="evid">Inspector: ${escapeHtml(inspeccion.responsable || '-')} · Evidencia en el sistema: ${planoRuta ? 'Plano activo disponible' : 'Sin plano activo'} · ${fotos} archivo(s) de evidencia.</div>
  <div class="pie"><span>Plast-Innova S.A. · Sistema de Calidad · Metrología</span><span>Documento generado automáticamente</span></div>
</body>
</html>`;
}

module.exports = { construirHtmlReporteInspeccion, construirHtmlReporteRapido, esArchivoImagen };
