const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { LOGO_PATH } = require('../settings/paths');

// ======================== PDF DE SALIDA NO CONFORME (MIGRACIÓN #61) ========================
// 24/11/2026 (pedido por Julio), reorganizado con resumen al inicio:
//   Hoja 1 (vertical): Resumen (no conformidad, causa raíz, tratamiento,
//     plan de acción, verificación y estado), 1 Registro y 2 Evidencia
//     fotográfica (3 fotos por fila, originales sin recomprimir).
//   Hoja 2 (horizontal): 3 Análisis de causa: causa raíz, espina de pescado
//     y una caja por rama (6M) con todas sus ideas.
//   Hoja 3 (vertical): 4 Plan de acción (con "qué se hizo" en la tabla),
//     5 Verificación de eficacia (con su historial) y 6 Firmas.
// 30/11/2026 (pedido por Julio, MIGRACIÓN #69): el color de la SNC (Rojo /
// Amarillo / Verde, antes severidad) pinta la franja del encabezado, el punto
// junto al consecutivo y el borde del resumen. Se quitaron la descripción de
// la SNC y las "soluciones consideradas por causa"; el registro va en tres
// bloques (producto, cantidades y preguntas) y el responsable de cada acción
// sale sin el área.
// Código y versión del formato: SNC_CODIGO_FORMATO y SNC_VERSION_FORMATO en
// el .env (si no están, el encabezado no los muestra).
// Solo caracteres que la fuente estándar del PDF dibuja (nada de "·", "★"
// ni viñetas).

const M = 32;
const AZUL = '#2C43A2';
const TITULO = '#111B43';
const TEXTO = '#363D4A';
const MUTED = '#6E7787';
const BORDE = '#DFE3EA';
const FONDO = '#F7F8FA';
const ROJO = '#C53030';
const NARANJA = '#B85C00';
const VERDE = '#1E6B3A';

const COLOR_ESTADO = { Abierta: ['#EEF1F6', MUTED], 'Análisis': ['#E9F1FC', '#2B5EA7'], Acciones: ['#FFF4E6', NARANJA], 'Verificación': ['#EEF1FA', AZUL], Cerrada: ['#E8F6EE', VERDE] };
const COLOR_TRATAMIENTO = { Liberar: ['#E8F6EE', VERDE], Reparar: ['#FFF4E6', NARANJA], Reprocesar: ['#FFF4E6', NARANJA], Reclasificar: ['#E9F1FC', '#2B5EA7'], Rechazar: ['#FDECEC', ROJO] };
// 07/12/2026: la acción terminada se ve como "Realizada" (valor guardado 'Cerrada').
const TEXTO_ESTADO_ACCION = { Pendiente: 'Pendiente', En_curso: 'En curso', Cerrada: 'Realizada' };
const COLOR_ESTADO_ACCION = { Pendiente: ROJO, En_curso: NARANJA, Cerrada: VERDE };
const PRIORIDAD = { Raiz: 0, Probable: 1, Idea: 2, Descartada: 3 };
const AMARILLO = '#B7791F';
// Color de la SNC -> [fondo suave, color fuerte]. Acepta los nombres viejos.
const COLOR_SEV = {
  Rojo: ['#FDECEC', ROJO], Amarillo: ['#FFF6DB', AMARILLO], Verde: ['#E8F6EE', VERDE],
  'Crítica': ['#FDECEC', ROJO], Mayor: ['#FFF6DB', AMARILLO], Menor: ['#E8F6EE', VERDE],
};
const NOMBRE_SEV = { 'Crítica': 'Rojo', Mayor: 'Amarillo', Menor: 'Verde' };
const NIVEL_SEV = { Rojo: 'alta (rojo)', Amarillo: 'media (amarillo)', Verde: 'baja (verde)' };

function fechaCorta(iso) {
  if (!iso) return '';
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  return d ? `${d}/${m}/${a}` : '';
}
function fechaHora(iso) {
  if (!iso) return '';
  try {
    const partes = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
    const v = (t) => (partes.find(p => p.type === t) || {}).value || '';
    return `${v('day')}/${v('month')}/${v('year')} ${v('hour')}:${v('minute')}`;
  } catch (e) { return String(iso).slice(0, 16).replace('T', ' '); }
}
const numero = (n) => Number(n || 0).toLocaleString('es-CO');
const siNo = (v) => (v === 'Si' ? 'Sí' : v === 'No' ? 'No' : '-');
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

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
  // Rendimiento (Fase 1): al convertir formatos raros (TIFF, BMP, HEIC...) no
  // se usa el tamaño original de la foto; 1400 px es de sobra para el PDF y
  // evita buffers de decenas de MB.
  try { return await sharp(ruta).rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); } catch (e) { return null; }
}

async function dibujarImagen(doc, fuente, x, y, w, h) {
  if (!fuente) return false;
  try { doc.image(fuente, x, y, { fit: [w, h], align: 'center', valign: 'center' }); return true; } catch (e) {
    try { const alt = await sharp(fuente).rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); doc.image(alt, x, y, { fit: [w, h], align: 'center', valign: 'center' }); return true; } catch (e2) { return false; }
  }
}

async function generarPdfSnc(s, { carpetaFotos, carpetaFirmas, ramas }, salida) {
  const doc = new PDFDocument({ autoFirstPage: false, info: { Title: `${s.consecutivo} - Salida no conforme`, Author: 'Plast Innova S.A.' } });
  doc.pipe(salida);
  const codigoFormato = String(process.env.SNC_CODIGO_FORMATO || '').trim();
  const versionFormato = String(process.env.SNC_VERSION_FORMATO || '').trim();
  const lineaFormato = [codigoFormato && `Código: ${codigoFormato}`, versionFormato && `Versión: ${versionFormato}`].filter(Boolean).join(' | ');
  const nombreRama = (c) => (ramas.find(r => r.codigo === c) || {}).nombre || c;
  const raiz = s.ideas.find(i => i.estado === 'Raiz');
  // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor. El análisis y la acción
  // son del proveedor: en vez de la espina y el plan de acción, va el
  // reclamo (envío, respuestas y su verificación).
  const esProv = s.origen === 'Proveedor';
  const respuestas = [...(s.respuestas || [])].sort((a, b) => Number(a.id) - Number(b.id));
  const ultimaResp = respuestas[respuestas.length - 1] || null;
  const colorSnc = NOMBRE_SEV[s.severidad] || s.severidad || '';
  const [fondoSev, fuerteSev] = COLOR_SEV[colorSnc] || ['#EEF1FA', AZUL];
  let pagina = 0;
  let y = 0;
  let P = { w: 612, h: 792, ancho: 548, limite: 742 };

  const pie = () => {
    const margen = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save().moveTo(M, P.h - M - 4).lineTo(M + P.ancho, P.h - M - 4).lineWidth(0.5).stroke(BORDE).restore();
    texto(doc, [s.consecutivo, s.referencia, 'Reporte de salida no conforme', lineaFormato, 'Plast Innova S.A.'].filter(Boolean).join(' | '), M, P.h - M + 2, { tam: 7, color: MUTED, width: P.ancho - 60, ellipsis: true });
    texto(doc, `Página ${pagina}`, M, P.h - M + 2, { tam: 7, color: MUTED, width: P.ancho, align: 'right' });
    doc.page.margins.bottom = margen;
    doc.x = M;
  };

  const nuevaPagina = (layout = 'portrait') => {
    doc.addPage({ size: 'LETTER', layout, margin: M });
    pagina += 1;
    P = layout === 'landscape' ? { w: 792, h: 612 } : { w: 612, h: 792 };
    P.ancho = P.w - M * 2;
    P.limite = P.h - M - 14;
    if (fs.existsSync(LOGO_PATH)) { try { doc.image(LOGO_PATH, M, M - 2, { fit: [110, 36], valign: 'center' }); } catch (e) { /* sin logo */ } }
    texto(doc, 'Reporte de salida no conforme', M + 124, M + 1, { fuente: 'Helvetica-Bold', tam: 15, color: TITULO });
    texto(doc, `Aseguramiento de calidad | Plast Innova S.A. | Ref. ${s.referencia}`, M + 124, M + 20, { tam: 8.5, color: MUTED, width: P.ancho - 290, ellipsis: true });
    if (lineaFormato) texto(doc, lineaFormato, M + 124, M + 32, { fuente: 'Helvetica-Bold', tam: 7.5, color: TEXTO, width: P.ancho - 290, ellipsis: true });
    const wC = 150, xC = M + P.ancho - wC;
    const [fondoE, colorE] = COLOR_ESTADO[s.estado] || COLOR_ESTADO.Abierta;
    caja(doc, xC, M - 2, wC, 44, { fondo: '#EEF1FA', borde: '#B0BCE6', radio: 6 });
    texto(doc, 'CONSECUTIVO', xC + 10, M + 4, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED });
    if (COLOR_SEV[colorSnc]) {
      doc.save().circle(xC + 15, M + 21, 5).fill(fuerteSev).restore();
      texto(doc, s.consecutivo, xC + 25, M + 14, { fuente: 'Helvetica-Bold', tam: 14, color: AZUL });
    } else texto(doc, s.consecutivo, xC + 10, M + 14, { fuente: 'Helvetica-Bold', tam: 14, color: AZUL });
    doc.font('Helvetica-Bold').fontSize(7);
    const wE = doc.widthOfString(s.estado) + 12;
    caja(doc, xC + wC - wE - 8, M + 28, wE, 11, { fondo: fondoE, radio: 5.5 });
    texto(doc, s.estado, xC + wC - wE - 8, M + 30.5, { fuente: 'Helvetica-Bold', tam: 7, color: colorE, width: wE, align: 'center' });
    doc.save().rect(M, M + 47, P.ancho, 6).fill(COLOR_SEV[colorSnc] ? fuerteSev : AZUL).restore();
    pie();
    y = M + 60;
  };

  const asegurar = (h) => { if (y + h > P.limite) nuevaPagina(); };

  // Sección con barra de título, como las tarjetas del formulario.
  // `conSiguiente`: alto mínimo de lo que va justo debajo, para que el
  // título nunca quede solo al final de una hoja.
  // 01/12/2026 (pedido por Julio): el color de la criticidad predomina en
  // el informe: las barras de sección van con el fondo y el texto del color.
  const seccion = (t, conSiguiente = 40) => {
    asegurar(24 + conSiguiente);
    caja(doc, M, y, P.ancho, 18, { fondo: fondoSev, radio: 4 });
    doc.save().rect(M, y, 4, 18).fill(fuerteSev).restore();
    texto(doc, t, M + 10, y + 5, { fuente: 'Helvetica-Bold', tam: 9.5, color: fuerteSev });
    y += 24;
  };

  const celda = (etiqueta, valor, x, w, h = 32, color = TITULO) => {
    caja(doc, x, y, w, h, { fondo: FONDO, borde: BORDE });
    texto(doc, etiqueta.toUpperCase(), x + 6, y + 5, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED, width: w - 12, ellipsis: true });
    texto(doc, valor == null || valor === '' ? '-' : valor, x + 6, y + 16, { fuente: 'Helvetica-Bold', tam: 9, color, width: w - 12, ellipsis: true });
  };

  const fila = (celdas, h = 32) => {
    asegurar(h + 6);
    const gap = 6;
    const total = celdas.reduce((a, c) => a + (c[2] || 1), 0);
    const anchoUtil = P.ancho - gap * (celdas.length - 1);
    let x = M;
    for (const [e, v, peso, color] of celdas) {
      const w = anchoUtil * (peso || 1) / total;
      celda(e, v, x, w, h, color);
      x += w + gap;
    }
    y += h + 6;
  };

  // Título pequeño dentro de una sección (bloques del registro).
  const subtitulo = (t, conSiguiente = 38) => {
    asegurar(14 + conSiguiente);
    texto(doc, t.toUpperCase(), M, y + 2, { fuente: 'Helvetica-Bold', tam: 7.5, color: AZUL });
    doc.font('Helvetica-Bold').fontSize(7.5);
    const wT = doc.widthOfString(t.toUpperCase());
    doc.save().moveTo(M + wT + 6, y + 6).lineTo(M + P.ancho, y + 6).lineWidth(0.5).stroke('#D3DAF0').restore();
    y += 14;
  };

  const parrafo = (etiqueta, t) => {
    const h = alto(doc, t || '-', P.ancho - 16) + 22;
    asegurar(h + 6);
    caja(doc, M, y, P.ancho, h, { fondo: '#FFFFFF', borde: BORDE });
    texto(doc, etiqueta.toUpperCase(), M + 8, y + 6, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED });
    doc.font('Helvetica').fontSize(9).fillColor(TEXTO).text(t || '-', M + 8, y + 16, { width: P.ancho - 16 });
    y += h + 6;
  };

  // ======================= HOJA 1: resumen, registro y fotos
  nuevaPagina('portrait');

  // ---- Resumen: lo que quien abre el reporte necesita ver primero.
  {
    const pct = s.cantidad_producida ? (s.cantidad_no_conforme * 100 / s.cantidad_producida) : 0;
    const pctTxt = pct.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const cerradas = s.acciones.filter(a => a.estado === 'Cerrada').length;
    const porTipo = ['Contención', 'Correctiva', 'Preventiva'].map(t => [t, s.acciones.filter(a => a.tipo === t).length]).filter(([, n]) => n)
      .map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ');
    const [, colorT] = COLOR_TRATAMIENTO[s.tratamiento] || [FONDO, TITULO];
    // 07/12/2026 (MIGRACIÓN #84): la eficacia se verifica por acción.
    const nEfic = s.acciones.filter(a => a.verif_resultado === 'Si').length;
    const nNoEfic = s.acciones.filter(a => a.verif_resultado === 'No').length;
    const nPorVerif = s.acciones.filter(a => a.por_verificar).length;
    const verif = nEfic ? [plural(nEfic, 'acción eficaz', 'acciones eficaces'), VERDE] : nNoEfic && !nPorVerif ? ['Ninguna eficaz', ROJO] : ['Pendiente', MUTED];
    const rec = s.reclamo || {};
    const colorRec = { 'Por enviar': MUTED, 'Esperando respuesta': rec.vencido ? ROJO : NARANJA, 'Por verificar': AZUL, Eficaz: VERDE }[rec.estado] || MUTED;
    const celdas = esProv ? [
      ['No conformidad', textoDefecto(s) || '-', TITULO, `${numero(s.cantidad_no_conforme)} de ${numero(s.cantidad_producida)} recibidas (${pctTxt} %) | Criticidad ${NIVEL_SEV[colorSnc] || '-'}`],
      ['Proveedor', s.proveedor || '-', TITULO, [s.oc_factura && `OC/factura ${s.oc_factura}`, s.lote_proveedor && `Lote ${s.lote_proveedor}`].filter(Boolean).join(' | ')],
      ['Tratamiento', s.tratamiento || 'Sin tratamiento', colorT, `Para las ${numero(s.cantidad_no_conforme)} piezas no conformes`],
      ['Reclamo', rec.estado || '-', colorRec, s.reclamo_enviado ? `Enviado ${fechaCorta(s.reclamo_enviado)} | Límite ${fechaCorta(rec.limite || s.reclamo_limite)}${rec.vencido ? ' (vencido)' : ''}` : 'Sin enviar'],
      ['Causa (proveedor)', ultimaResp ? ultimaResp.causa : 'Sin respuesta', ultimaResp ? NARANJA : MUTED, ultimaResp ? `Respuesta del ${fechaCorta(ultimaResp.fecha_respuesta)}` : ''],
      ['Estado', s.cerrado ? 'Cerrada' : s.estado, (COLOR_ESTADO[s.estado] || COLOR_ESTADO.Abierta)[1], s.cerrado ? `${fechaHora(s.cerrado_en)} por ${s.cerrado_por_nombre || '-'}` : `Reportada el ${fechaCorta(s.fecha)} ${s.hora || ''}`],
    ] : [
      ['No conformidad', textoDefecto(s) || '-', TITULO, `${numero(s.cantidad_no_conforme)} de ${numero(s.cantidad_producida)} piezas (${pctTxt} %) | Criticidad ${NIVEL_SEV[colorSnc] || '-'}`],
      ['Causa raíz', raiz ? raiz.texto : 'Sin causa raíz marcada', raiz ? NARANJA : MUTED, raiz ? `Rama: ${nombreRama(raiz.rama)}` : ''],
      ['Tratamiento', s.tratamiento || 'Sin tratamiento', colorT, `Para las ${numero(s.cantidad_no_conforme)} piezas no conformes`],
      ['Plan de acción', s.acciones.length ? `${cerradas} de ${plural(s.acciones.length, 'acción realizada', 'acciones realizadas')}` : 'Sin acciones', s.acciones.length && cerradas === s.acciones.length ? VERDE : s.acciones.length ? NARANJA : MUTED, porTipo],
      ['Verificación de eficacia', verif[0], verif[1], `${nEfic} eficaz · ${nNoEfic} no eficaz · ${nPorVerif} por verificar`],
      ['Estado', s.cerrado ? 'Cerrada' : s.estado, (COLOR_ESTADO[s.estado] || COLOR_ESTADO.Abierta)[1], s.cerrado ? `${fechaHora(s.cerrado_en)} por ${s.cerrado_por_nombre || '-'}` : `Reportada el ${fechaCorta(s.fecha)} ${s.hora || ''}`],
    ];
    const gap = 8, cols = 3, pad = 10;
    const wCel = (P.ancho - pad * 2 - gap * (cols - 1)) / cols;
    const altoCelda = (c) => 12 + Math.min(alto(doc, c[1], wCel, 'Helvetica-Bold', 9.5), 34) + (c[3] ? 2 + Math.min(alto(doc, c[3], wCel, 'Helvetica', 7.5), 18) : 0);
    const filas = [celdas.slice(0, 3), celdas.slice(3)];
    const altos = filas.map(f => Math.max(...f.map(altoCelda)));
    const hTotal = 24 + altos[0] + altos[1] + 12 + pad;
    caja(doc, M, y, P.ancho, hTotal, { fondo: '#F4F6FC', borde: COLOR_SEV[colorSnc] ? fuerteSev : '#B0BCE6', radio: 6, grosor: COLOR_SEV[colorSnc] ? 1.5 : undefined });
    texto(doc, 'RESUMEN', M + pad, y + 9, { fuente: 'Helvetica-Bold', tam: 8, color: AZUL });
    let yy = y + 24;
    filas.forEach((f, k) => {
      f.forEach((c, j) => {
        const x = M + pad + j * (wCel + gap);
        texto(doc, c[0].toUpperCase(), x, yy, { fuente: 'Helvetica-Bold', tam: 6, color: MUTED, width: wCel });
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(c[2]).text(c[1], x, yy + 10, { width: wCel, height: 34, ellipsis: true });
        const hv = Math.min(alto(doc, c[1], wCel, 'Helvetica-Bold', 9.5), 34);
        if (c[3]) doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(c[3], x, yy + 12 + hv, { width: wCel, height: 18, ellipsis: true });
      });
      yy += altos[k] + (k === 0 ? 12 : 0);
      if (k === 0) doc.save().moveTo(M + pad, yy - 6).lineTo(M + P.ancho - pad, yy - 6).lineWidth(0.5).stroke('#D3DAF0').restore();
    });
    y += hTotal + 12;
  }

  // ---- 1. Registro
  seccion('1. Registro de la salida no conforme');
  fila([['Reporta', s.reporta_nombre, 1.5], ['Fecha y hora', `${fechaCorta(s.fecha)} ${s.hora || ''}`], ['Área', s.area_nombre, 1.2], ['Lote', s.lote, 0.9]]);
  fila([['Defecto', textoDefecto(s)]]);
  if (String(s.descripcion || '').trim()) parrafo('Descripción del problema', String(s.descripcion).trim());
  if (esProv) {
    subtitulo('Proveedor');
    fila([['Proveedor', s.proveedor, 2], ['OC o factura', s.oc_factura], ['Lote del proveedor', s.lote_proveedor], ['Fecha de recibo', fechaCorta(s.fecha_recibo)]]);
  }

  subtitulo('Producto');
  fila([['Referencia', s.referencia, 1], ['Descripción de la referencia', s.descripcion_referencia, 3]]);

  subtitulo('Cantidades');
  {
    const pct = s.cantidad_producida ? (s.cantidad_no_conforme * 100 / s.cantidad_producida) : 0;
    fila([[esProv ? 'Cantidad recibida' : 'Cantidad producida', numero(s.cantidad_producida)], ['Cantidad no conforme', numero(s.cantidad_no_conforme)],
      ['% no conforme', pct.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' %', 1, pct >= 5 ? ROJO : TITULO]]);
  }

  y += 4;

  // ---- 2. Evidencia fotográfica: 3 por fila para que quepan en la hoja 1.
  const hFo = 140;
  seccion('2. Evidencia fotográfica', s.fotos.length ? hFo : 16);
  if (!s.fotos.length) { texto(doc, 'Sin fotos.', M, y, { tam: 9, color: MUTED }); y += 18; }
  else {
    const porFila = 3, gapF = 8;
    const wFo = (P.ancho - gapF * (porFila - 1)) / porFila;
    for (let i = 0; i < s.fotos.length; i += porFila) {
      asegurar(hFo + 8);
      for (let j = 0; j < porFila && i + j < s.fotos.length; j++) {
        const x = M + j * (wFo + gapF);
        caja(doc, x, y, wFo, hFo, { fondo: FONDO, borde: BORDE });
        const fuente = await imagenSegura(path.join(carpetaFotos, s.fotos[i + j].archivo));
        const ok = await dibujarImagen(doc, fuente, x + 3, y + 3, wFo - 6, hFo - 6);
        if (!ok) texto(doc, 'No se pudo cargar la foto', x, y + hFo / 2, { tam: 8, color: MUTED, width: wFo, align: 'center' });
      }
      y += hFo + 8;
    }
  }


  // 01/12/2026 (pedido por Julio): las preguntas van debajo de las fotos.
  subtitulo('Preguntas', 34);
  const preguntas = [['¿Faltas que impiden su funcionalidad?', s.chk_funcional], ['¿Problema visual?', s.chk_visual], ['¿Genera retrasos de tiempo?', s.chk_retraso], ['¿Medidas fuera de tolerancia?', s.chk_tolerancia]];
  const wP = (P.ancho - 18) / 4;
  preguntas.forEach(([p, v], i) => {
    const x = M + i * (wP + 6);
    caja(doc, x, y, wP, 26, { fondo: v === 'Si' ? '#FDECEC' : FONDO, borde: BORDE });
    texto(doc, p, x + 6, y + 5, { tam: 6.5, color: MUTED, width: wP - 12, ellipsis: true });
    texto(doc, siNo(v), x + 6, y + 14, { fuente: 'Helvetica-Bold', tam: 9, color: v === 'Si' ? ROJO : TITULO });
  });
  y += 32;

  if (esProv) {
    // ======================= HOJA 2 (vertical): reclamo al proveedor y firmas
    nuevaPagina('portrait');
    seccion('3. Reclamo al proveedor');
    const rec = s.reclamo || {};
    fila([['Enviado', s.reclamo_enviado ? `${fechaCorta(s.reclamo_enviado)}${s.reclamo_enviado_por ? ' - ' + s.reclamo_enviado_por : ''}` : 'Sin enviar', 1.4],
      ['Fecha límite de respuesta', fechaCorta(rec.limite || s.reclamo_limite), 1, rec.vencido ? ROJO : TITULO],
      ['Estado del reclamo', rec.estado || '-', 1, rec.estado === 'Eficaz' ? VERDE : rec.vencido ? ROJO : TITULO],
      ['Lote de Muestreos', s.iso_lote_id || '-']]);
    if (!respuestas.length) { texto(doc, 'Sin respuestas del proveedor todavía.', M, y, { tam: 9, color: MUTED }); y += 18; }
    respuestas.forEach((r, n) => {
      subtitulo(`Respuesta ${n + 1} - ${fechaCorta(r.fecha_respuesta)}${r.registrado_por_nombre ? ' (registró ' + r.registrado_por_nombre + ')' : ''}`, 60);
      parrafo('Causa encontrada por el proveedor', r.causa);
      parrafo('Acción del proveedor', r.accion + (r.fecha_accion ? `\nFecha de implementación: ${fechaCorta(r.fecha_accion)}` : '') + (r.tiene_archivo ? `\nDocumento adjunto: ${r.nombre_original || 'sí'}` : ''));
      if (r.verif_eficaz) parrafo(`Verificación de eficacia (${fechaCorta(r.verif_fecha)} - ${r.verif_usuario_nombre || '-'})`, `${r.verif_eficaz === 'Si' ? 'EFICAZ' : 'NO EFICAZ'}: ${r.verif_resultado || ''}`);
      else parrafo('Verificación de eficacia', 'Pendiente');
    });
    y += 4;
    seccion('4. Firmas', s.firmas.length ? 94 : 16);
    await dibujarFirmas();
    const terminadoP = new Promise((ok, mal) => { salida.on('finish', ok); doc.on('error', mal); });
    doc.end();
    await terminadoP;
    return;
  }

  // ======================= HOJA 2 (horizontal): análisis de causa
  nuevaPagina('landscape');
  seccion('3. Análisis de causa (espina de pescado 6M)');
  caja(doc, M, y, P.ancho, 24, { fondo: raiz ? '#FFF4E6' : FONDO, borde: raiz ? NARANJA : BORDE });
  texto(doc, 'CAUSA RAÍZ', M + 8, y + 9, { fuente: 'Helvetica-Bold', tam: 6.5, color: MUTED });
  texto(doc, raiz ? `${nombreRama(raiz.rama)}: ${raiz.texto}` : 'Sin causa raíz marcada', M + 70, y + 8, { fuente: 'Helvetica-Bold', tam: 9.5, color: raiz ? NARANJA : MUTED, width: P.ancho - 80, ellipsis: true });
  y += 32;
  // La espina toma el espacio que dejan las cajas (entre 190 y 290 de alto).
  const disponible = P.limite - y;
  const necesarioCajas = altoCajasRamas(doc, s, ramas, P.ancho);
  const hEspina = Math.max(190, Math.min(290, disponible - necesarioCajas - 8));
  dibujarEspina(doc, s, ramas, M, y, P.ancho, hEspina);
  y += hEspina + 8;
  y = dibujarCajasRamas(doc, s, ramas, M, y, P.ancho, P.limite);

  // ======================= HOJA 3 (vertical): plan de acción, verificación y firmas
  nuevaPagina('portrait');
  seccion('4. Plan de acción');
  if (!s.acciones.length) { texto(doc, 'Sin acciones registradas.', M, y, { tam: 9, color: MUTED }); y += 18; }
  else {
    const cols = [['#', 16], ['Acción', 140], ['Tipo', 58], ['Responsable', 86], ['Fecha', 54], ['Estado', 58], ['¿Qué se hizo?', P.ancho - 412]];
    const cabeza = () => {
      caja(doc, M, y, P.ancho, 16, { fondo: '#EEF1F6', radio: 3 });
      let x = M;
      for (const [c, w] of cols) { texto(doc, c, x + 4, y + 4.5, { fuente: 'Helvetica-Bold', tam: 7, color: MUTED, width: w - 8 }); x += w; }
      y += 18;
    };
    cabeza();
    s.acciones.forEach((a, n) => {
      const celdas = [
        [String(n + 1), 'Helvetica-Bold', MUTED],
        [a.texto, 'Helvetica-Bold', TITULO],
        [a.tipo || '-', 'Helvetica', TEXTO],
        [a.responsable || '-', 'Helvetica', TEXTO],
        [`Compromiso\n${fechaCorta(a.fecha_compromiso) || '-'}`, 'Helvetica', TEXTO],
        [`${TEXTO_ESTADO_ACCION[a.estado] || a.estado}${a.estado === 'Cerrada' && a.cerrada_en ? '\n' + fechaCorta(String(a.cerrada_en).slice(0, 10)) : ''}${a.verif_resultado === 'Si' ? '\nEficaz' : a.verif_resultado === 'No' ? '\nNo eficaz' : a.por_verificar ? '\nPor verificar' : ''}`, 'Helvetica-Bold', a.verif_resultado === 'No' ? ROJO : (COLOR_ESTADO_ACCION[a.estado] || TEXTO)],
        [a.que_se_hizo || '-', 'Helvetica', a.que_se_hizo ? TEXTO : MUTED],
      ];
      const h = Math.max(...celdas.map(([v, f], i) => alto(doc, v, cols[i][1] - 8, f, 8))) + 8;
      if (y + h > P.limite) { nuevaPagina(); cabeza(); }
      let x = M;
      celdas.forEach(([v, f, color], i) => {
        doc.font(f).fontSize(8).fillColor(color).text(v, x + 4, y + 4, { width: cols[i][1] - 8 });
        x += cols[i][1];
      });
      y += h;
      doc.save().moveTo(M, y).lineTo(M + P.ancho, y).lineWidth(0.5).stroke(BORDE).restore();
    });
    y += 10;
  }

  seccion('5. Verificación de eficacia');
  fila([['Última verificación', fechaCorta(s.verificacion_fecha) || (s.verificacion_programada ? `Próxima: ${fechaCorta(s.verificacion_programada)}` : '')],
    ['¿Alguna acción eficaz?', s.hay_eficaz_para_cerrar ? 'Sí' : 'No', 1, s.hay_eficaz_para_cerrar ? VERDE : TITULO],
    ['Cierre', s.cerrado ? `${fechaHora(s.cerrado_en)} - ${s.cerrado_por_nombre || ''}` : 'Sin cerrar', 2]]);
  // Historial: todas las verificaciones (funcionaran o no), la más reciente primero.
  const verifs = s.verificaciones || [];
  if (!verifs.length) parrafo('Resultado de la verificación', s.verificacion_resultado);
  else {
    const colsV = [['Fecha', 64], ['Resultado', 62], ['Qué se revisó y qué se encontró', P.ancho - 226], ['Registró', 100]];
    const cabezaV = () => {
      caja(doc, M, y, P.ancho, 16, { fondo: '#EEF1F6', radio: 3 });
      let x = M;
      for (const [c, w] of colsV) { texto(doc, c, x + 4, y + 4.5, { fuente: 'Helvetica-Bold', tam: 7, color: MUTED, width: w - 8 }); x += w; }
      y += 18;
    };
    asegurar(40);
    cabezaV();
    verifs.forEach((v) => {
      const celdas = [
        [fechaCorta(v.fecha) || '-', 'Helvetica', TEXTO],
        [v.eficaz === 'Si' ? 'Eficaz' : v.eficaz === 'No' ? 'No eficaz' : '-', 'Helvetica-Bold', v.eficaz === 'Si' ? VERDE : v.eficaz === 'No' ? ROJO : TEXTO],
        [`${v.accion_texto ? `Acción: ${v.accion_texto}\n` : 'Verificación general del plan\n'}${v.causa_texto ? `Causa: ${v.causa_texto}\n` : ''}${v.resultado || '-'}`, 'Helvetica', TEXTO],
        [`${v.usuario_nombre || '-'}\n${fechaHora(v.creado_en)}`, 'Helvetica', MUTED],
      ];
      const h = Math.max(...celdas.map(([t, f], i) => alto(doc, t, colsV[i][1] - 8, f, 8))) + 8;
      if (y + h > P.limite) { nuevaPagina(); cabezaV(); }
      let x = M;
      celdas.forEach(([t, f, color], i) => { doc.font(f).fontSize(8).fillColor(color).text(t, x + 4, y + 4, { width: colsV[i][1] - 8 }); x += colsV[i][1]; });
      y += h;
      doc.save().moveTo(M, y).lineTo(M + P.ancho, y).lineWidth(0.5).stroke(BORDE).restore();
    });
    y += 10;
  }

  seccion('6. Firmas', s.firmas.length ? 94 : 16);
  await dibujarFirmas();

  const terminado = new Promise((ok, mal) => { salida.on('finish', ok); doc.on('error', mal); });
  doc.end();
  await terminado;

  async function dibujarFirmas() {
  if (s.firmas.length) {
    const porFila = 3;
    const wF = (P.ancho - 16 * (porFila - 1)) / porFila;
    for (let i = 0; i < s.firmas.length; i += porFila) {
      asegurar(94);
      const grupo = s.firmas.slice(i, i + porFila);
      for (let j = 0; j < grupo.length; j++) {
        const f = grupo[j];
        const x = M + j * (wF + 16);
        await dibujarImagen(doc, path.join(carpetaFirmas, f.archivo), x, y, wF, 50);
        doc.save().moveTo(x, y + 54).lineTo(x + wF, y + 54).lineWidth(0.8).stroke(TEXTO).restore();
        texto(doc, f.nombre, x, y + 58, { fuente: 'Helvetica-Bold', tam: 8.5, color: TITULO, width: wF, align: 'center', ellipsis: true });
        texto(doc, `${f.rol === 'Calidad' ? 'Calidad' : 'Implicado'}${f.cargo ? ' - ' + f.cargo : ''}`, x, y + 69, { tam: 7.5, color: MUTED, width: wF, align: 'center', ellipsis: true });
        texto(doc, fechaHora(f.firmado_en), x, y + 78, { tam: 6.5, color: MUTED, width: wF, align: 'center' });
      }
      y += 94;
    }
  } else { texto(doc, 'Sin firmas.', M, y, { tam: 9, color: MUTED }); y += 16; }
  }
}

// Espina de pescado: 3 ramas arriba y 3 abajo, cabeza con el problema. En
// cada rama se ven las ideas que quepan según el alto (primero la causa raíz
// y las probables); todas están en las cajas de abajo.
function dibujarEspina(doc, s, ramas, x0, y0, w, h) {
  caja(doc, x0, y0, w, h, { fondo: '#FFFFFF', borde: BORDE, radio: 6 });
  const yEje = y0 + h / 2;
  const xCabeza = x0 + w - 150;
  doc.save().moveTo(x0 + 16, yEje).lineTo(xCabeza, yEje).lineWidth(3.5).stroke('#1F2F6E').restore();
  caja(doc, xCabeza, yEje - 38, 140, 76, { fondo: '#FDECEC', borde: ROJO, radio: 6 });
  const problema = s.problema || descDefecto(s.defecto_codigo, s.defecto_descripcion) || 'Salida no conforme';
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#8F1F1F').text(problema, xCabeza + 8, yEje - 30, { width: 124, height: 50, align: 'center', ellipsis: true });
  texto(doc, s.consecutivo, xCabeza + 8, yEje + 24, { tam: 7.5, color: '#8F1F1F', width: 124, align: 'center' });

  const largoEje = xCabeza - (x0 + 16);
  const maxRenglones = Math.max(3, Math.floor((h / 2 - 30) / 13));
  ramas.forEach((r, i) => {
    const arriba = i < 3;
    const col = i % 3;
    const xFin = x0 + 16 + largoEje * (0.30 + col * 0.33);
    const xIni = xFin - 60;
    const yIni = arriba ? y0 + 22 : y0 + h - 22;
    doc.save().moveTo(xIni, yIni).lineTo(xFin, yEje).lineWidth(1.8).stroke(AZUL).restore();
    const todas = s.ideas.filter(x => x.rama === r.codigo);
    const visibles = todas.filter(x => x.estado !== 'Descartada').sort((a, b) => PRIORIDAD[a.estado] - PRIORIDAD[b.estado]);
    texto(doc, `${r.nombre} (${todas.length})`, xIni - 70, arriba ? y0 + 7 : y0 + h - 16, { fuente: 'Helvetica-Bold', tam: 8.5, color: AZUL, width: 140, align: 'center' });
    const xEnLinea = (yy) => xIni + (xFin - xIni) * (yy - yIni) / (yEje - yIni);
    const renglon = (t, k, opciones) => {
      const yy = arriba ? yIni + 8 + k * 13 : yIni - 17 - k * 13;
      const xl = xEnLinea(yy + 4) - 5;
      const ancho = Math.min(175, xl - x0 - 6);
      texto(doc, t, xl - ancho, yy, { tam: 7.5, width: ancho, height: 10, ellipsis: true, align: 'right', ...opciones });
    };
    const cupo = visibles.length > maxRenglones ? maxRenglones - 1 : maxRenglones;
    const mostrar = visibles.slice(0, cupo);
    mostrar.forEach((idea, k) => {
      const esRaiz = idea.estado === 'Raiz';
      renglon((esRaiz ? '(Raíz) ' : '') + idea.texto, k, { fuente: esRaiz ? 'Helvetica-Bold' : 'Helvetica', color: esRaiz ? NARANJA : idea.estado === 'Probable' ? VERDE : TEXTO });
    });
    if (visibles.length > mostrar.length) renglon(`+${visibles.length - mostrar.length} más`, mostrar.length, { color: MUTED });
  });
}

function ideasPorRama(s, ramas) {
  return ramas.map(r => s.ideas.filter(i => i.rama === r.codigo).sort((a, b) => (PRIORIDAD[a.estado] - PRIORIDAD[b.estado]) || (a.id - b.id)));
}
// 07/12/2026 (MIGRACIÓN #83): la causa raíz que se verificó y no fue eficaz.
const etiquetaIdea = (i) => `${i.estado === 'Raiz' ? '(Raíz) ' : i.estado === 'Probable' ? '(Probable) ' : ''}${i.texto}${i.descartada_verif_en ? ' (raíz no eficaz)' : ''}`;

function anchoTextoCaja(ramas, w) {
  const gap = 6;
  return (w - gap * (ramas.length - 1)) / ramas.length - 12;
}

// Alto que necesitan las cajas de las ramas para mostrar todas las ideas.
function altoCajasRamas(doc, s, ramas, w) {
  const anchoTexto = anchoTextoCaja(ramas, w);
  const altoIdea = (i) => alto(doc, etiquetaIdea(i), anchoTexto, i.estado === 'Raiz' ? 'Helvetica-Bold' : 'Helvetica', 7.5) + 3;
  return Math.max(40, ...ideasPorRama(s, ramas).map(ideas => 20 + ideas.reduce((t, i) => t + altoIdea(i), 0) + 4));
}

// Una caja por rama con TODAS sus ideas (causa raíz y probables primero;
// descartadas al final, tachadas). Si no caben en la hoja, se indica cuántas
// faltan. Devuelve la y donde terminan las cajas.
function dibujarCajasRamas(doc, s, ramas, x0, y0, w, yMax) {
  const gap = 6;
  const wC = (w - gap * (ramas.length - 1)) / ramas.length;
  const anchoTexto = anchoTextoCaja(ramas, w);
  const lista = ideasPorRama(s, ramas);
  const altoIdea = (i) => alto(doc, etiquetaIdea(i), anchoTexto, i.estado === 'Raiz' ? 'Helvetica-Bold' : 'Helvetica', 7.5) + 3;
  const h = Math.min(altoCajasRamas(doc, s, ramas, w), yMax - y0);
  ramas.forEach((r, k) => {
    const x = x0 + k * (wC + gap);
    const ideas = lista[k];
    const tieneRaiz = ideas.some(i => i.estado === 'Raiz');
    caja(doc, x, y0, wC, h, { fondo: '#FFFFFF', borde: tieneRaiz ? NARANJA : BORDE, grosor: tieneRaiz ? 1.5 : 1 });
    caja(doc, x, y0, wC, 16, { fondo: tieneRaiz ? '#FFF4E6' : '#EEF1FA', radio: 5 });
    texto(doc, `${r.nombre} (${ideas.length})`, x + 6, y0 + 4.5, { fuente: 'Helvetica-Bold', tam: 8, color: tieneRaiz ? NARANJA : AZUL, width: wC - 12, ellipsis: true });
    let yy = y0 + 20;
    if (!ideas.length) texto(doc, 'Sin ideas', x + 6, yy, { tam: 7.5, color: MUTED });
    for (let n = 0; n < ideas.length; n++) {
      const i = ideas[n];
      const hi = altoIdea(i);
      if (yy + hi > y0 + h - 12 && n < ideas.length - 1) {
        texto(doc, `+${ideas.length - n} más`, x + 6, yy, { tam: 7.5, color: MUTED });
        break;
      }
      const color = i.estado === 'Raiz' ? NARANJA : i.estado === 'Probable' ? VERDE : i.estado === 'Descartada' ? '#A0A7B4' : TEXTO;
      doc.font(i.estado === 'Raiz' ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).fillColor(color).text(etiquetaIdea(i), x + 6, yy, { width: anchoTexto });
      if (i.estado === 'Descartada') {
        const wLinea = Math.min(anchoTexto, doc.widthOfString(etiquetaIdea(i)));
        doc.save().moveTo(x + 6, yy + 3.5).lineTo(x + 6 + wLinea, yy + 3.5).lineWidth(0.5).stroke('#A0A7B4').restore();
      }
      yy += hi;
    }
  });
  return y0 + h;
}

module.exports = { generarPdfSnc };
