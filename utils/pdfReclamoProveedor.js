const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { LOGO_PATH } = require('../settings/paths');

// ======================== PDF "RECLAMO AL PROVEEDOR" (MIGRACIÓN #91) ========================
// 09/12/2026 (pedido por Julio): lo que se le envía al proveedor cuando una
// salida no conforme es de origen Proveedor. Solo lleva lo que el proveedor
// necesita: datos de la entrega, qué se encontró (cantidades, defecto,
// fotos), qué se hizo con el material, qué le pedimos y hasta cuándo, y un
// espacio para su respuesta (o sus respuestas ya registradas, con nuestra
// verificación). NO lleva el análisis de causa ni el plan de acción internos.
// Código y versión del formato: RECLAMO_CODIGO_FORMATO y
// RECLAMO_VERSION_FORMATO en el .env (si no están, no se muestran).
// Solo caracteres que la fuente estándar del PDF dibuja.

const M = 36;
const AZUL = '#2C43A2';
const TITULO = '#111B43';
const TEXTO = '#363D4A';
const MUTED = '#6E7787';
const BORDE = '#DFE3EA';
const FONDO = '#F7F8FA';
const ROJO = '#C53030';
const VERDE = '#1E6B3A';
const NARANJA = '#B85C00';
const AMARILLO = '#B7791F';

const NIVEL_SEV = { Rojo: ['Alta', ROJO], Amarillo: ['Media', AMARILLO], Verde: ['Baja', VERDE], 'Crítica': ['Alta', ROJO], Mayor: ['Media', AMARILLO], Menor: ['Baja', VERDE] };
// Qué se hizo con el material, dicho para el proveedor.
const DISPOSICION = {
  Rechazar: 'Rechazado: se devuelve al proveedor',
  Liberar: 'Liberado por Plast Innova (aceptado con la no conformidad)',
  Reparar: 'Reparado por Plast Innova',
  Reprocesar: 'Reprocesado por Plast Innova',
  Reclasificar: 'Reclasificado por Plast Innova',
};

function fechaCorta(iso) {
  if (!iso) return '';
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  return d ? `${d}/${m}/${a}` : '';
}
const numero = (n) => Number(n || 0).toLocaleString('es-CO');
function descDefecto(codigo, desc) {
  let d = String(desc || '');
  if (codigo && d.toUpperCase().startsWith(String(codigo).toUpperCase())) d = d.slice(String(codigo).length).replace(/^\s*[-:]\s*/, '');
  return d;
}
const textoDefecto = (s) => [s.defecto_codigo, descDefecto(s.defecto_codigo, s.defecto_descripcion)].filter(Boolean).join(' - ');

function caja(doc, x, y, w, h, { fondo, borde, radio = 5, grosor } = {}) {
  doc.save();
  if (grosor) doc.lineWidth(grosor);
  doc.roundedRect(x, y, w, h, radio);
  if (fondo && borde) doc.fillAndStroke(fondo, borde);
  else if (fondo) doc.fill(fondo);
  else if (borde) doc.stroke(borde);
  doc.restore();
}
function texto(doc, t, x, y, o = {}) {
  const { fuente = 'Helvetica', tam = 9, color = TEXTO, ...resto } = o;
  doc.font(fuente).fontSize(tam).fillColor(color).text(t == null ? '' : String(t), x, y, { lineBreak: false, ...resto });
}
function alto(doc, t, w, fuente = 'Helvetica', tam = 9) {
  doc.font(fuente).fontSize(tam);
  return doc.heightOfString(String(t || ''), { width: w });
}
async function imagenSegura(ruta) {
  if (!ruta || !fs.existsSync(ruta)) return null;
  const ext = path.extname(ruta).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') return ruta;
  // Rendimiento (Fase 1): máximo 1400 px al convertir formatos no JPG/PNG.
  try { return await sharp(ruta).rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); } catch (e) { return null; }
}
async function dibujarImagen(doc, fuente, x, y, w, h) {
  if (!fuente) return false;
  try { doc.image(fuente, x, y, { fit: [w, h], align: 'center', valign: 'center' }); return true; } catch (e) {
    try { const alt = await sharp(fuente).rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); doc.image(alt, x, y, { fit: [w, h], align: 'center', valign: 'center' }); return true; } catch (e2) { return false; }
  }
}

async function generarPdfReclamo(s, { carpetaFotos }, salida) {
  const doc = new PDFDocument({ autoFirstPage: false, info: { Title: `Reclamo ${s.consecutivo} - ${s.proveedor || ''}`, Author: 'Plast Innova S.A.' } });
  doc.pipe(salida);
  const codigo = String(process.env.RECLAMO_CODIGO_FORMATO || '').trim();
  const version = String(process.env.RECLAMO_VERSION_FORMATO || '').trim();
  const lineaFormato = [codigo && `Código: ${codigo}`, version && `Versión: ${version}`].filter(Boolean).join(' | ');
  const W = 612, H = 792, ANCHO = W - M * 2, LIMITE = H - M - 16;
  let pagina = 0;
  let y = 0;

  const pie = () => {
    const margen = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save().moveTo(M, H - M - 4).lineTo(M + ANCHO, H - M - 4).lineWidth(0.5).stroke(BORDE).restore();
    texto(doc, ['Reclamo ' + s.consecutivo, s.proveedor, lineaFormato, 'Plast Innova S.A. - Aseguramiento de calidad'].filter(Boolean).join(' | '), M, H - M + 2, { tam: 7, color: MUTED, width: ANCHO - 60, ellipsis: true });
    texto(doc, `Página ${pagina}`, M, H - M + 2, { tam: 7, color: MUTED, width: ANCHO, align: 'right' });
    doc.page.margins.bottom = margen;
    doc.x = M;
  };
  const nuevaPagina = () => {
    doc.addPage({ size: 'LETTER', margin: M });
    pagina += 1;
    if (fs.existsSync(LOGO_PATH)) { try { doc.image(LOGO_PATH, M, M - 2, { fit: [110, 36], valign: 'center' }); } catch (e) { /* sin logo */ } }
    texto(doc, 'Reclamo a proveedor', M + 124, M + 1, { fuente: 'Helvetica-Bold', tam: 16, color: TITULO });
    texto(doc, 'Aseguramiento de calidad | Plast Innova S.A.', M + 124, M + 21, { tam: 8.5, color: MUTED, width: ANCHO - 290 });
    if (lineaFormato) texto(doc, lineaFormato, M + 124, M + 33, { fuente: 'Helvetica-Bold', tam: 7.5, color: TEXTO, width: ANCHO - 290, ellipsis: true });
    const wC = 160, xC = M + ANCHO - wC;
    caja(doc, xC, M - 2, wC, 44, { fondo: '#EEF1FA', borde: '#B0BCE6', radio: 6 });
    texto(doc, 'RECLAMO N.', xC + 10, M + 4, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED });
    texto(doc, s.consecutivo, xC + 10, M + 14, { fuente: 'Helvetica-Bold', tam: 14, color: AZUL });
    texto(doc, s.reclamo_enviado ? `Enviado el ${fechaCorta(s.reclamo_enviado)}` : `Fecha: ${fechaCorta(s.fecha)}`, xC + 10, M + 31, { tam: 7.5, color: MUTED, width: wC - 20 });
    doc.save().rect(M, M + 47, ANCHO, 5).fill(AZUL).restore();
    pie();
    y = M + 60;
  };
  const asegurar = (h) => { if (y + h > LIMITE) nuevaPagina(); };
  const seccion = (t, conSiguiente = 40) => {
    asegurar(24 + conSiguiente);
    caja(doc, M, y, ANCHO, 18, { fondo: '#EEF1FA', radio: 4 });
    doc.save().rect(M, y, 4, 18).fill(AZUL).restore();
    texto(doc, t, M + 10, y + 5, { fuente: 'Helvetica-Bold', tam: 9.5, color: AZUL });
    y += 24;
  };
  const fila = (celdas, h = 32) => {
    asegurar(h + 6);
    const gap = 6;
    const total = celdas.reduce((a, c) => a + (c[2] || 1), 0);
    const util = ANCHO - gap * (celdas.length - 1);
    let x = M;
    for (const [e, v, peso, color] of celdas) {
      const w = util * (peso || 1) / total;
      caja(doc, x, y, w, h, { fondo: FONDO, borde: BORDE });
      texto(doc, e.toUpperCase(), x + 6, y + 5, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED, width: w - 12, ellipsis: true });
      texto(doc, v == null || v === '' ? '-' : v, x + 6, y + 16, { fuente: 'Helvetica-Bold', tam: 9, color: color || TITULO, width: w - 12, height: 11, ellipsis: true });
      x += w + gap;
    }
    y += h + 6;
  };
  const parrafo = (etiqueta, t, { color = TEXTO, fondo = '#FFFFFF', borde = BORDE } = {}) => {
    const h = alto(doc, t || '-', ANCHO - 16) + 22;
    asegurar(h + 6);
    caja(doc, M, y, ANCHO, h, { fondo, borde });
    texto(doc, etiqueta.toUpperCase(), M + 8, y + 6, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED });
    doc.font('Helvetica').fontSize(9).fillColor(color).text(t || '-', M + 8, y + 16, { width: ANCHO - 16 });
    y += h + 6;
  };
  // Caja en blanco para que el proveedor escriba.
  const enBlanco = (etiqueta, h) => {
    asegurar(h + 6);
    caja(doc, M, y, ANCHO, h, { fondo: '#FFFFFF', borde: '#B9C1CF' });
    texto(doc, etiqueta.toUpperCase(), M + 8, y + 6, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED });
    for (let ly = y + 30; ly < y + h - 6; ly += 16) doc.save().moveTo(M + 8, ly).lineTo(M + ANCHO - 8, ly).lineWidth(0.4).stroke('#E3E7EE').restore();
    y += h + 6;
  };

  nuevaPagina();

  // Párrafo de presentación.
  {
    const t = `Señores ${s.proveedor || 'proveedor'}: en la revisión del material recibido encontramos la no conformidad que se describe abajo. Les pedimos analizar la causa y tomar una acción correctiva para que no se repita.`;
    doc.font('Helvetica').fontSize(9.5).fillColor(TEXTO).text(t, M, y, { width: ANCHO });
    y += alto(doc, t, ANCHO, 'Helvetica', 9.5) + 10;
  }

  // ---- 1. Proveedor y entrega
  seccion('1. Proveedor y entrega');
  fila([['Proveedor', s.proveedor, 2], ['OC o factura', s.oc_factura], ['Lote del proveedor', s.lote_proveedor], ['Fecha de recibo', fechaCorta(s.fecha_recibo)]]);
  fila([['Detectado en', s.area_nombre], ['Fecha del hallazgo', fechaCorta(s.fecha)], ['Reportó', s.reporta_nombre], ['Lote interno', s.iso_lote_id || s.lote]]);

  // ---- 2. Producto y no conformidad
  seccion('2. Producto y no conformidad');
  fila([['Referencia', s.referencia, 1], ['Descripción', s.descripcion_referencia, 2.4]]);
  {
    const pct = s.cantidad_producida ? (s.cantidad_no_conforme * 100 / s.cantidad_producida) : 0;
    const [nivel, colorNivel] = NIVEL_SEV[s.severidad] || ['-', TITULO];
    fila([['Cantidad recibida', s.cantidad_producida ? numero(s.cantidad_producida) : ''], ['Cantidad no conforme', s.cantidad_no_conforme ? numero(s.cantidad_no_conforme) : '', 1, ROJO],
      ['% no conforme', s.cantidad_producida ? pct.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' %' : ''], ['Criticidad', nivel, 1, colorNivel]]);
  }
  parrafo('Defecto encontrado', textoDefecto(s) || '-', { color: TITULO });
  if (String(s.descripcion || '').trim()) parrafo('Descripción del problema', String(s.descripcion).trim(), { color: TITULO });
  parrafo('Qué se hizo con el material', DISPOSICION[s.tratamiento] || 'Por definir');

  // ---- 3. Evidencia
  const fotos = s.fotos || [];
  const hFo = 150;
  seccion('3. Evidencia fotográfica', fotos.length ? hFo : 16);
  if (!fotos.length) { texto(doc, 'Sin fotos.', M, y, { tam: 9, color: MUTED }); y += 18; }
  else {
    const porFila = 3, gapF = 8;
    const wFo = (ANCHO - gapF * (porFila - 1)) / porFila;
    for (let i = 0; i < fotos.length; i += porFila) {
      asegurar(hFo + 8);
      for (let j = 0; j < porFila && i + j < fotos.length; j++) {
        const x = M + j * (wFo + gapF);
        caja(doc, x, y, wFo, hFo, { fondo: FONDO, borde: BORDE });
        const fuente = await imagenSegura(path.join(carpetaFotos, fotos[i + j].archivo));
        const ok = await dibujarImagen(doc, fuente, x + 3, y + 3, wFo - 6, hFo - 6);
        if (!ok) texto(doc, 'No se pudo cargar la foto', x, y + hFo / 2, { tam: 8, color: MUTED, width: wFo, align: 'center' });
      }
      y += hFo + 8;
    }
  }

  // ---- 4. Lo que solicitamos
  seccion('4. Lo que solicitamos', 70);
  {
    const limite = s.reclamo && s.reclamo.limite ? fechaCorta(s.reclamo.limite) : null;
    const pedidos = [
      '1. Análisis de la causa raíz de la no conformidad.',
      '2. Acción correctiva para que no se repita, con su responsable y la fecha en que se implementa.',
      '3. Si aplica, la acción sobre el material que tengan en inventario o en tránsito.',
      limite ? `Respuesta a más tardar el ${limite}, al área de Calidad de Plast Innova S.A.` : 'Respuesta dentro de los 15 días siguientes a este reclamo, al área de Calidad de Plast Innova S.A.',
    ];
    const t = pedidos.join('\n');
    const h = alto(doc, t, ANCHO - 20, 'Helvetica', 9.5) + 16;
    asegurar(h + 6);
    caja(doc, M, y, ANCHO, h, { fondo: '#FFF8EC', borde: '#F2C98A' });
    doc.font('Helvetica').fontSize(9.5).fillColor(TEXTO).text(pedidos.slice(0, 3).join('\n'), M + 10, y + 8, { width: ANCHO - 20 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NARANJA).text(pedidos[3], M + 10, doc.y + 2, { width: ANCHO - 20 });
    y += h + 8;
  }

  // ---- 5. Respuesta del proveedor
  const respuestas = [...(s.respuestas || [])].sort((a, b) => Number(a.id) - Number(b.id));
  seccion('5. Respuesta del proveedor', respuestas.length ? 80 : 200);
  respuestas.forEach((r, n) => {
    asegurar(90);
    texto(doc, `RESPUESTA ${n + 1}${r.fecha_respuesta ? ' - recibida el ' + fechaCorta(r.fecha_respuesta) : ''}`, M, y + 2, { fuente: 'Helvetica-Bold', tam: 8, color: AZUL });
    y += 14;
    parrafo('Causa encontrada por el proveedor', r.causa);
    parrafo('Acción correctiva', r.accion + (r.fecha_accion ? `\nFecha de implementación: ${fechaCorta(r.fecha_accion)}` : ''));
    if (r.verif_eficaz) {
      const ok = r.verif_eficaz === 'Si';
      parrafo(`Verificación de Plast Innova (${fechaCorta(r.verif_fecha)})`, `${ok ? 'EFICAZ' : 'NO EFICAZ'}: ${r.verif_resultado || ''}`,
        { color: ok ? VERDE : ROJO, fondo: ok ? '#E8F6EE' : '#FDECEC', borde: ok ? '#A8D5B9' : '#F0B4B4' });
    } else {
      parrafo('Verificación de Plast Innova', 'Pendiente: se verifica con las siguientes entregas.', { color: MUTED });
    }
  });
  // Espacio para que el proveedor responda (si aún falta su respuesta).
  const esperando = !s.reclamo || s.reclamo.estado === 'Por enviar' || s.reclamo.estado === 'Esperando respuesta';
  if (esperando) {
    if (respuestas.length) {
      asegurar(40);
      texto(doc, 'La última acción no fue eficaz: les pedimos una nueva respuesta.', M, y + 2, { fuente: 'Helvetica-Bold', tam: 9, color: ROJO });
      y += 18;
    }
    enBlanco('Causa raíz encontrada', 78);
    enBlanco('Acción correctiva', 78);
    asegurar(48);
    const wF = (ANCHO - 12) / 3;
    [['Fecha de implementación'], ['Responsable (nombre y cargo)'], ['Firma y fecha']].forEach(([e], i) => {
      const x = M + i * (wF + 6);
      caja(doc, x, y, wF, 42, { fondo: '#FFFFFF', borde: '#B9C1CF' });
      texto(doc, e.toUpperCase(), x + 6, y + 6, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED, width: wF - 12 });
    });
    y += 48;
  }

  const terminado = new Promise((ok, mal) => { salida.on('finish', ok); doc.on('error', mal); });
  doc.end();
  await terminado;
}

module.exports = { generarPdfReclamo };
