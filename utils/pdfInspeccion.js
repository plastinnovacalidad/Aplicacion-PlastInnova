const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { LOGO_PATH } = require('../settings/paths');

// ======================== PDF DE INSPECCIÓN DE ALMACÉN (MIGRACIÓN #72) ========================
// 01/12/2026 (pedido por Julio). Hoja carta vertical:
//   Encabezado (logo, almacén, consecutivo), resumen (hallazgos por color,
//   índice comparado con la inspección anterior del mismo almacén, slots y
//   reincidencias), datos de la inspección, hallazgos por categoría, cada
//   hallazgo ordenado por slot con sus fotos, observación y firmas.
// Solo caracteres que la fuente estándar del PDF dibuja (nada de "·" ni
// emojis).

const M = 32;
const AZUL = '#2C43A2';
const TITULO = '#111B43';
const TEXTO = '#363D4A';
const MUTED = '#6E7787';
const BORDE = '#DFE3EA';
const FONDO = '#F7F8FA';
const COLOR = { Rojo: ['#FDECEC', '#C53030'], Amarillo: ['#FFF6DB', '#B7791F'], Verde: ['#E8F6EE', '#1E6B3A'] };

function fechaHora(iso) {
  if (!iso) return '';
  try {
    const p = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
    const v = (t) => (p.find(x => x.type === t) || {}).value || '';
    return `${v('day')}/${v('month')}/${v('year')} ${v('hour')}:${v('minute')}`;
  } catch (e) { return String(iso).slice(0, 16).replace('T', ' '); }
}
function duracion(a, b) {
  if (!a || !b) return '';
  const min = Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
const numero = (n) => Number(n || 0).toLocaleString('es-CO');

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
  try { return await sharp(ruta).rotate().resize(900, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer(); } catch (e) { return null; }
}

async function generarPdfInspeccion(i, { carpetaFotos, carpetaFirmas, puntos }, salida) {
  const doc = new PDFDocument({ autoFirstPage: false, info: { Title: `${i.consecutivo} - Inspección ${i.almacen}`, Author: 'Plast Innova S.A.' } });
  doc.pipe(salida);
  const P = { w: 612, h: 792 };
  P.ancho = P.w - M * 2;
  P.limite = P.h - M - 14;
  let y = 0;
  let pagina = 0;
  const r = i.resumen;

  const nuevaPagina = () => {
    doc.addPage({ size: 'LETTER', margin: M });
    pagina += 1;
    if (fs.existsSync(LOGO_PATH)) { try { doc.image(LOGO_PATH, M, M - 2, { fit: [110, 36], valign: 'center' }); } catch (e) { /* sin logo */ } }
    texto(doc, 'Informe de inspección de almacén', M + 124, M + 1, { fuente: 'Helvetica-Bold', tam: 15, color: TITULO });
    texto(doc, `Aseguramiento de calidad | Plast Innova S.A. | ${i.almacen}`, M + 124, M + 20, { tam: 8.5, color: MUTED });
    const wC = 150, xC = M + P.ancho - wC;
    caja(doc, xC, M - 2, wC, 44, { fondo: '#EEF1FA', borde: '#B0BCE6', radio: 6 });
    texto(doc, 'CONSECUTIVO', xC + 10, M + 4, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED });
    texto(doc, i.consecutivo, xC + 10, M + 14, { fuente: 'Helvetica-Bold', tam: 14, color: AZUL });
    texto(doc, i.estado, xC + 10, M + 30, { fuente: 'Helvetica-Bold', tam: 7, color: i.estado === 'Cerrada' ? COLOR.Verde[1] : COLOR.Amarillo[1] });
    doc.save().rect(M, M + 48, P.ancho, 3).fill(AZUL).restore();
    // Pie
    const margen = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save().moveTo(M, P.h - M - 4).lineTo(M + P.ancho, P.h - M - 4).lineWidth(0.5).stroke(BORDE).restore();
    texto(doc, `${i.consecutivo} | ${i.almacen} | Inspección de almacén | Plast Innova S.A.`, M, P.h - M + 2, { tam: 7, color: MUTED });
    texto(doc, `Página ${pagina}`, M, P.h - M + 2, { tam: 7, color: MUTED, width: P.ancho, align: 'right' });
    doc.page.margins.bottom = margen;
    y = M + 62;
  };
  const asegurar = (h) => { if (y + h > P.limite) nuevaPagina(); };
  const seccion = (t, conSiguiente = 40) => {
    asegurar(24 + conSiguiente);
    caja(doc, M, y, P.ancho, 18, { fondo: '#EEF1FA', radio: 4 });
    texto(doc, t, M + 8, y + 5, { fuente: 'Helvetica-Bold', tam: 9.5, color: AZUL });
    y += 24;
  };
  const celda = (et, val, x, w, h = 32, color = TITULO) => {
    caja(doc, x, y, w, h, { fondo: FONDO, borde: BORDE });
    texto(doc, et.toUpperCase(), x + 6, y + 5, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED, width: w - 12, ellipsis: true });
    texto(doc, val == null || val === '' ? '-' : val, x + 6, y + 16, { fuente: 'Helvetica-Bold', tam: 9, color, width: w - 12, ellipsis: true });
  };
  const fila = (celdas, h = 32) => {
    asegurar(h + 6);
    const gap = 6;
    const total = celdas.reduce((a, c) => a + (c[2] || 1), 0);
    const util = P.ancho - gap * (celdas.length - 1);
    let x = M;
    for (const [e, v, peso, color] of celdas) {
      const w = util * (peso || 1) / total;
      celda(e, v, x, w, h, color);
      x += w + gap;
    }
    y += h + 6;
  };

  nuevaPagina();

  // ---- Resumen
  {
    const reincidentes = i.hallazgos.filter(h => h.repite).length;
    let comp = 'Primera inspección de este almacén';
    let colorComp = MUTED;
    if (i.anterior) {
      const dif = r.indice - Number(i.anterior.indice || 0);
      comp = `Anterior ${i.anterior.consecutivo}: ${numero(i.anterior.indice)} (${dif < 0 ? 'mejoró' : dif > 0 ? 'empeoró' : 'igual'})`;
      colorComp = dif < 0 ? COLOR.Verde[1] : dif > 0 ? COLOR.Rojo[1] : MUTED;
    }
    const hR = 74;
    caja(doc, M, y, P.ancho, hR, { fondo: '#F4F6FC', borde: '#B0BCE6', radio: 6 });
    texto(doc, 'RESUMEN', M + 10, y + 8, { fuente: 'Helvetica-Bold', tam: 8, color: AZUL });
    const cols = 4, gap = 8, wc = (P.ancho - 20 - gap * (cols - 1)) / cols;
    const yy = y + 24;
    const bloque = (k, titulo, valor, sub, color = TITULO) => {
      const x = M + 10 + k * (wc + gap);
      texto(doc, titulo.toUpperCase(), x, yy, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED, width: wc });
      texto(doc, valor, x, yy + 10, { fuente: 'Helvetica-Bold', tam: 16, color, width: wc });
      if (sub) doc.font('Helvetica').fontSize(7.5).fillColor(sub.color || MUTED).text(sub.t, x, yy + 30, { width: wc, height: 18, ellipsis: true });
    };
    bloque(0, 'Hallazgos', numero(r.total), null);
    // Puntos de color con su conteo, debajo del total.
    {
      let x = M + 10;
      for (const c of ['Rojo', 'Amarillo', 'Verde']) {
        doc.save().circle(x + 4, yy + 35, 4).fill(COLOR[c][1]).restore();
        texto(doc, String(r.porColor[c] || 0), x + 11, yy + 31, { fuente: 'Helvetica-Bold', tam: 8, color: TITULO });
        x += 34;
      }
    }
    bloque(1, 'Índice (más alto = peor)', numero(r.indice), { t: comp, color: colorComp });
    bloque(2, 'Slots con hallazgo', numero(r.slots), null);
    bloque(3, 'Slots que se repiten', numero(reincidentes), { t: reincidentes ? 'Ya tenían hallazgo antes' : 'Ninguno', color: reincidentes ? COLOR.Rojo[1] : MUTED }, reincidentes ? COLOR.Rojo[1] : TITULO);
    y += hR + 12;
    texto(doc, `Índice: cada hallazgo rojo suma ${puntos.Rojo}, amarillo ${puntos.Amarillo} y verde ${puntos.Verde}.`, M, y - 6, { tam: 6.5, color: MUTED });
    y += 6;
  }

  // ---- Datos
  seccion('1. Datos de la inspección');
  fila([['Almacén', i.almacen], ['Tipo', i.tipo], ['Auditor', i.auditor_nombre, 1.4], ['Acompañó (almacén)', i.acompanante, 1.4]]);
  fila([['Inicio', fechaHora(i.iniciada_en)], ['Fin', fechaHora(i.terminada_en)], ['Duración', duracion(i.iniciada_en, i.terminada_en)], ['Firmó', i.firma_nombre]]);

  // ---- Por categoría
  seccion('2. Hallazgos por categoría', 20);
  {
    const cats = Object.entries(r.porCategoria).sort((a, b) => b[1] - a[1]);
    if (!cats.length) { texto(doc, 'Sin hallazgos.', M, y, { tam: 9, color: MUTED }); y += 18; }
    const max = Math.max(1, ...cats.map(c => c[1]));
    for (const [cat, n] of cats) {
      asegurar(16);
      texto(doc, cat, M, y + 2, { tam: 8.5, color: TEXTO, width: 170, ellipsis: true });
      const wB = (P.ancho - 220) * n / max;
      caja(doc, M + 180, y + 1, Math.max(4, wB), 10, { fondo: AZUL, radio: 2 });
      texto(doc, String(n), M + 186 + wB, y + 2, { fuente: 'Helvetica-Bold', tam: 8.5, color: TITULO });
      y += 15;
    }
    y += 6;
  }

  // ---- Hallazgos
  seccion('3. Hallazgos por slot', 60);
  const hFoto = 120, porFila = 3, gapF = 6;
  const wFoto = (P.ancho - 16 - gapF * (porFila - 1)) / porFila;
  let n = 0;
  for (const h of i.hallazgos) {
    n += 1;
    const [fondo, fuerte] = COLOR[h.criticidad] || [FONDO, TITULO];
    const extra = [h.referencia ? `Ref. ${h.referencia}` : null, h.lote ? `Lote ${h.lote}` : null, h.cantidad != null ? `Cantidad ${numero(h.cantidad)}` : null].filter(Boolean).join('   |   ');
    const hDesc = alto(doc, h.descripcion, P.ancho - 20, 'Helvetica', 9);
    const filasFotos = Math.ceil(h.fotos.length / porFila);
    const hTotal = 26 + hDesc + (extra ? 14 : 0) + (h.repite ? 14 : 0) + filasFotos * (hFoto + gapF) + 8;
    asegurar(Math.min(hTotal, 26 + hDesc + hFoto + 40));
    const y0 = y;
    // Encabezado del hallazgo con el color de su criticidad.
    caja(doc, M, y, P.ancho, 20, { fondo, radio: 4 });
    doc.save().circle(M + 11, y + 10, 5).fill(fuerte).restore();
    texto(doc, `${n}. Slot ${h.slot}`, M + 22, y + 5.5, { fuente: 'Helvetica-Bold', tam: 10, color: TITULO });
    texto(doc, `${h.categoria}  |  ${h.criticidad}`, M + 150, y + 6, { fuente: 'Helvetica-Bold', tam: 8.5, color: fuerte, width: P.ancho - 160, align: 'right' });
    y += 26;
    doc.font('Helvetica').fontSize(9).fillColor(TEXTO).text(h.descripcion, M + 8, y, { width: P.ancho - 20 });
    y += hDesc + 4;
    if (extra) { texto(doc, extra, M + 8, y, { tam: 8, color: MUTED }); y += 14; }
    if (h.repite) {
      texto(doc, `Se repite: este slot ya tuvo ${h.repite.veces} hallazgo(s) antes (último en ${h.repite.ultima.consecutivo}).`, M + 8, y, { fuente: 'Helvetica-Bold', tam: 8, color: COLOR.Rojo[1] });
      y += 14;
    }
    for (let k = 0; k < h.fotos.length; k += porFila) {
      asegurar(hFoto + gapF);
      for (let j = 0; j < porFila && k + j < h.fotos.length; j++) {
        const x = M + 8 + j * (wFoto + gapF);
        caja(doc, x, y, wFoto, hFoto, { fondo: FONDO, borde: BORDE });
        const img = await imagenSegura(path.join(carpetaFotos, h.fotos[k + j].archivo));
        if (img) { try { doc.image(img, x + 3, y + 3, { fit: [wFoto - 6, hFoto - 6], align: 'center', valign: 'center' }); } catch (e) { /* foto dañada */ } }
        else texto(doc, 'Foto no disponible', x, y + hFoto / 2, { tam: 8, color: MUTED, width: wFoto, align: 'center' });
      }
      y += hFoto + gapF;
    }
    // Línea de color a la izquierda del hallazgo (si quedó en la misma hoja).
    if (y > y0) doc.save().rect(M, y0 + 20, 3, y - y0 - 20).fill(fuerte).restore();
    y += 8;
  }
  if (!i.hallazgos.length) { texto(doc, 'No se registraron hallazgos.', M, y, { tam: 9, color: MUTED }); y += 18; }

  // ---- Observación y firmas
  if (i.observacion) {
    seccion('4. Observación general', 30);
    const h = alto(doc, i.observacion, P.ancho - 16) + 12;
    asegurar(h);
    caja(doc, M, y, P.ancho, h, { fondo: '#FFFFFF', borde: BORDE });
    doc.font('Helvetica').fontSize(9).fillColor(TEXTO).text(i.observacion, M + 8, y + 6, { width: P.ancho - 16 });
    y += h + 8;
  }
  seccion(i.observacion ? '5. Firmas' : '4. Firmas', 90);
  {
    const wF = (P.ancho - 30) / 2;
    asegurar(90);
    // Auditor: queda su nombre (inició sesión en la app).
    doc.save().moveTo(M, y + 54).lineTo(M + wF, y + 54).lineWidth(0.8).stroke(TEXTO).restore();
    texto(doc, i.auditor_nombre || '-', M, y + 58, { fuente: 'Helvetica-Bold', tam: 9, color: TITULO, width: wF, align: 'center' });
    texto(doc, 'Auditor (Calidad)', M, y + 70, { tam: 7.5, color: MUTED, width: wF, align: 'center' });
    // Responsable del almacén: firma con el dedo.
    const xR = M + wF + 30;
    if (i.firma_archivo) {
      const ruta = path.join(carpetaFirmas, i.firma_archivo);
      if (fs.existsSync(ruta)) { try { doc.image(ruta, xR, y, { fit: [wF, 50], align: 'center', valign: 'center' }); } catch (e) { /* firma dañada */ } }
    }
    doc.save().moveTo(xR, y + 54).lineTo(xR + wF, y + 54).lineWidth(0.8).stroke(TEXTO).restore();
    texto(doc, i.firma_nombre || 'Sin firma', xR, y + 58, { fuente: 'Helvetica-Bold', tam: 9, color: TITULO, width: wF, align: 'center' });
    texto(doc, `Responsable del ${i.almacen}${i.terminada_en ? ' | ' + fechaHora(i.terminada_en) : ''}`, xR, y + 70, { tam: 7.5, color: MUTED, width: wF, align: 'center' });
    y += 90;
  }

  const terminado = new Promise((ok, mal) => { salida.on('finish', ok); doc.on('error', mal); });
  doc.end();
  await terminado;
}

module.exports = { generarPdfInspeccion };
