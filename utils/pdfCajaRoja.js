// ======================== PDF: RESUMEN SEMANAL DE CAJA ROJA ========================
// Pedido por Julio (27/11/2026): un documento (no una imagen) con el resumen
// de la semana de Caja roja, y por cada fábrica las 10 referencias que más
// fueron a caja roja y los días en que se cargó. Usa el mismo toolkit visual
// de los demás reportes PDF de la app (utils/pdfIso2859.js): encabezado azul
// con logo, tarjetas, títulos de sección y tablas.
//
// Lo genera GET /api/caja-roja/resumen-pdf (routes/cajaRoja.js) y lo pide el
// botón "Resumen PDF" de la pestaña Reporte semanal.
const pdf = require('./pdfIso2859');

const { MARGEN, COLORES } = pdf;
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TOP = 10;

const num = (n) => Number(n || 0).toLocaleString('es-CO');
const pct = (parte, total) => {
  if (!total) return '0 %';
  const v = (parte / total) * 100;
  return `${(v < 10 ? v.toFixed(1) : Math.round(v)).toString().replace('.', ',')} %`;
};
const fechaUTC = (txt) => new Date(txt + 'T00:00:00Z');
const textoFecha = (d) => d.toISOString().slice(0, 10);
const ddmm = (txt) => { const [a, m, d] = txt.split('-'); return `${d}/${m}/${a}`; };

function semanaIso(txt) {
  const t = fechaUTC(txt);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const inicio = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - inicio) / 86400000 + 1) / 7);
}

function textoRango(desde, hasta) {
  const a = fechaUTC(desde), b = fechaUTC(hasta);
  const da = a.getUTCDate(), db = b.getUTCDate(), ma = a.getUTCMonth(), mb = b.getUTCMonth();
  if (ma === mb) return `${da} al ${db} de ${MESES[mb]} de ${b.getUTCFullYear()}`;
  if (a.getUTCFullYear() === b.getUTCFullYear()) return `${da} de ${MESES[ma]} al ${db} de ${MESES[mb]} de ${b.getUTCFullYear()}`;
  return `${da} de ${MESES[ma]} de ${a.getUTCFullYear()} al ${db} de ${MESES[mb]} de ${b.getUTCFullYear()}`;
}

function recortar(doc, texto, ancho) {
  let t = String(texto || '');
  if (doc.widthOfString(t) <= ancho) return t;
  while (t.length > 1 && doc.widthOfString(t + '…') > ancho) t = t.slice(0, -1);
  return t + '…';
}

// Pie propio (el del toolkit dice "Muestreos ISO 2859-1"). Igual que allá,
// se baja el margen inferior mientras se dibuja para que PDFKit no abra
// una página nueva por escribir debajo del margen.
function dibujarPie(doc, texto) {
  const ancho = pdf.anchoUtil(doc);
  const y = doc.page.height - 46;
  const margen = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.moveTo(MARGEN, y).lineTo(MARGEN + ancho, y).strokeColor(COLORES.grisBorde).lineWidth(0.5).stroke();
  doc.font('Helvetica').fontSize(8).fillColor(COLORES.gris);
  doc.text('Plast-Innova S.A.  ·  Sistema de Calidad  ·  Caja roja', MARGEN, y + 8, { width: ancho / 2, lineBreak: false });
  doc.text(texto, MARGEN + ancho / 2, y + 8, { width: ancho / 2, align: 'right', lineBreak: false });
  doc.page.margins.bottom = margen;
}

// Encabezado igual al de los demás PDF (azul con logo) pero sin la línea
// "Generado: fecha y hora" (pedido por Julio, 27/11/2026).
function dibujarEncabezado(doc, subtitulo) {
  const ancho = pdf.anchoUtil(doc);
  const alto = 58;
  doc.roundedRect(MARGEN, MARGEN, ancho, alto, 8).fill(COLORES.azul);
  let logo = false;
  try {
    const { RAIZ_PROYECTO } = require('../settings/paths');
    const ruta = require('path').join(RAIZ_PROYECTO, 'Plast Innova design system', 'assets', 'app-logo.png');
    if (require('fs').existsSync(ruta)) { doc.image(ruta, MARGEN + 16, MARGEN + 17, { height: 24 }); logo = true; }
  } catch (e) { /* sin logo: solo texto */ }
  if (!logo) doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text('PLAST INNOVA', MARGEN + 16, MARGEN + 20);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(12)
    .text(subtitulo, MARGEN + 16, MARGEN + 22, { width: ancho - 32, align: 'right' });
  return MARGEN + alto + 20;
}

// Variación contra la semana pasada: "+5 (+25 %)", "-3 (-10 %)", "Igual",
// "Nueva" (no hubo la semana pasada) o "—" (no hubo en ninguna).
// Para las tarjetas de arriba: solo el porcentaje (el número completo no
// cabía en una línea de la tarjeta y se montaba sobre lo de abajo).
function variacionPct(actual, anterior) {
  actual = Number(actual) || 0; anterior = Number(anterior) || 0;
  if (!actual && !anterior) return '—';
  if (!anterior) return 'Nueva';
  const dif = actual - anterior;
  if (!dif) return 'Igual';
  return `${dif > 0 ? '+' : '-'}${pct(Math.abs(dif), anterior)}`;
}
function variacionDif(actual, anterior) {
  const dif = (Number(actual) || 0) - (Number(anterior) || 0);
  return dif > 0 ? `+${num(dif)}` : dif < 0 ? `-${num(-dif)}` : '0';
}

function variacion(actual, anterior) {
  actual = Number(actual) || 0; anterior = Number(anterior) || 0;
  if (!actual && !anterior) return '—';
  if (!anterior) return 'Nueva';
  const dif = actual - anterior;
  if (!dif) return 'Igual';
  const p = Math.round((dif / anterior) * 100);
  return `${dif > 0 ? '+' : '-'}${num(Math.abs(dif))} (${p > 0 ? '+' : '-'}${Math.abs(p)} %)`;
}

// Agrupa los registros de la semana: totales, por fábrica, por día y por referencia.
function agrupar(registros) {
  const porArea = new Map();
  for (const r of registros) {
    // 18/12/2026: se agrupa por el área del catálogo (area_catalogo, ver
    // data/cajaRoja.js); si no viene, por el texto guardado.
    const nombreArea = r.area_catalogo || r.area;
    if (!porArea.has(nombreArea)) porArea.set(nombreArea, { area: nombreArea, piezas: 0, registros: 0, refs: new Map(), dias: new Map(), lotes: new Set() });
    const a = porArea.get(nombreArea);
    const cant = Number(r.cantidad) || 0;
    a.piezas += cant; a.registros++;
    if (r.lote) a.lotes.add(r.lote);
    if (!a.refs.has(r.referencia)) a.refs.set(r.referencia, { referencia: r.referencia, descripcion: r.descripcion || '', piezas: 0, registros: 0, lotes: new Set() });
    const ref = a.refs.get(r.referencia);
    ref.piezas += cant; ref.registros++;
    if (r.lote) ref.lotes.add(r.lote);
    if (!a.dias.has(r.fecha)) a.dias.set(r.fecha, { piezas: 0, registros: 0, personas: new Set() });
    const d = a.dias.get(r.fecha);
    d.piezas += cant; d.registros++;
    if (r.usuario_nombre) d.personas.add(r.usuario_nombre);
  }
  return porArea;
}

// ------------------------------------------------- "Qué cambió" y tendencia
// 27/11/2026 (pedido por Julio): las mismas frases y la misma tendencia de 8
// semanas que muestra la pestaña Reporte semanal (utils/cajaRojaHallazgos.js).
const ESTILO_HALLAZGO = {
  alerta: { etiqueta: 'ALERTA', bg: COLORES.rojoBg, color: COLORES.rojo },
  mejora: { etiqueta: 'MEJORA', bg: COLORES.verdeBg, color: COLORES.verde },
  dato: { etiqueta: 'DATO', bg: COLORES.azulClaro, color: COLORES.azul },
};

function dibujarHallazgos(doc, y, lista, redibujar) {
  if (!Array.isArray(lista) || !lista.length) return y;
  const ancho = pdf.anchoUtil(doc);
  const anchoEtiqueta = 52;
  const anchoTexto = ancho - anchoEtiqueta - 10;
  y = pdf.saltoPaginaSiNecesario(doc, y, 60, redibujar);
  y = pdf.dibujarTituloSeccion(doc, y, 'Qué cambió frente a la semana pasada');
  for (const h of lista) {
    const est = ESTILO_HALLAZGO[h.tipo] || ESTILO_HALLAZGO.dato;
    doc.font('Helvetica').fontSize(9);
    const alto = Math.max(15, doc.heightOfString(h.texto, { width: anchoTexto }));
    y = pdf.saltoPaginaSiNecesario(doc, y, alto + 8, redibujar);
    doc.roundedRect(MARGEN, y, anchoEtiqueta - 4, 14, 7).fill(est.bg);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(est.color)
      .text(est.etiqueta, MARGEN, y + 4, { width: anchoEtiqueta - 4, align: 'center', lineBreak: false });
    doc.font('Helvetica').fontSize(9).fillColor(COLORES.texto)
      .text(h.texto, MARGEN + anchoEtiqueta + 6, y + 2, { width: anchoTexto });
    y += alto + 8;
  }
  return y + 10;
}

function dibujarTendencia(doc, y, tendencia, promedio, redibujar) {
  if (!Array.isArray(tendencia) || !tendencia.length) return y;
  const ancho = pdf.anchoUtil(doc);
  const altoBarras = 90;
  y = pdf.saltoPaginaSiNecesario(doc, y, altoBarras + 80, redibujar);
  y = pdf.dibujarTituloSeccion(doc, y, `Piezas a caja roja · últimas ${tendencia.length} semanas`);
  // Leyenda
  doc.rect(MARGEN, y + 1, 8, 8).fill(COLORES.azul);
  doc.font('Helvetica').fontSize(8).fillColor(COLORES.gris).text('Esta semana', MARGEN + 12, y + 1, { lineBreak: false });
  doc.rect(MARGEN + 80, y + 1, 8, 8).fill('#8FA2E0');
  doc.fillColor(COLORES.gris).text('Semana pasada', MARGEN + 92, y + 1, { lineBreak: false });
  if (promedio) {
    doc.moveTo(MARGEN + 170, y + 5).lineTo(MARGEN + 184, y + 5).dash(3, { space: 2 }).strokeColor(COLORES.rojo).lineWidth(1.2).stroke().undash();
    doc.fillColor(COLORES.gris).text(`Promedio de las ${promedio.semanas} semanas anteriores con registros: ${num(promedio.piezas)} piezas`, MARGEN + 190, y + 1, { lineBreak: false });
  }
  y += 18;
  const espacio = 10;
  const n = tendencia.length;
  const anchoBarra = (ancho - espacio * (n - 1)) / n;
  const max = Math.max(1, ...tendencia.map(s => s.piezas), promedio ? promedio.piezas : 0) * 1.15;
  const base = y + 14 + altoBarras;
  tendencia.forEach((s, i) => {
    const x = MARGEN + i * (anchoBarra + espacio);
    const alto = s.piezas ? Math.max(2, (s.piezas / max) * altoBarras) : 0;
    const color = i === n - 1 ? COLORES.azul : i === n - 2 ? '#8FA2E0' : '#C9D2EE';
    if (alto) doc.rect(x, base - alto, anchoBarra, alto).fill(color);
    doc.font(i === n - 1 ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(COLORES.texto)
      .text(s.piezas ? num(s.piezas) : '—', x, base - alto - 11, { width: anchoBarra, align: 'center', lineBreak: false });
    doc.font(i === n - 1 ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(i === n - 1 ? COLORES.azul : COLORES.texto)
      .text(`S${s.semana}`, x, base + 4, { width: anchoBarra, align: 'center', lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(COLORES.gris)
      .text(ddmm(s.desde).slice(0, 5), x, base + 14, { width: anchoBarra, align: 'center', lineBreak: false });
  });
  doc.moveTo(MARGEN, base).lineTo(MARGEN + ancho, base).strokeColor(COLORES.grisBorde).lineWidth(0.5).stroke();
  if (promedio) {
    const yp = base - (promedio.piezas / max) * altoBarras;
    doc.moveTo(MARGEN, yp).lineTo(MARGEN + ancho, yp).dash(4, { space: 3 }).strokeColor(COLORES.rojo).lineWidth(1.2).stroke().undash();
    doc.lineWidth(0.5);
  }
  return base + 34;
}

/**
 * datos: { desde, hasta, areas: [nombres de fábricas en orden], registros, registrosAnterior,
 *          tendencia, promedioAnterior, hallazgos } (los tres últimos: utils/cajaRojaHallazgos.js)
 */
function dibujarResumenCajaRoja(doc, datos) {
  const { desde, hasta, areas, registros } = datos;
  const ancho = pdf.anchoUtil(doc);
  const semana = semanaIso(desde);
  const rango = textoRango(desde, hasta);
  const titulo = `Caja roja · Resumen semana ${semana}`;
  const pie = `Semana ${semana} · ${rango}`;
  const dias = Array.from({ length: 7 }, (_, i) => textoFecha(new Date(fechaUTC(desde).getTime() + i * 86400000)));

  dibujarPie(doc, pie);
  doc.on('pageAdded', () => dibujarPie(doc, pie));

  const porArea = agrupar(registros);
  // Semana pasada (mismas fábricas y referencias) para comparar.
  const registrosAnt = datos.registrosAnterior || [];
  const porAreaAnt = agrupar(registrosAnt);
  const totAnt = registrosAnt.reduce((s, r) => s + (Number(r.cantidad) || 0), 0);
  const refsAntTot = new Map();
  registrosAnt.forEach(r => refsAntTot.set(r.referencia, (refsAntTot.get(r.referencia) || 0) + (Number(r.cantidad) || 0)));
  const antDesde = textoFecha(new Date(fechaUTC(desde).getTime() - 7 * 86400000));
  const antHasta = textoFecha(new Date(fechaUTC(desde).getTime() - 86400000));
  const notaAnterior = `Semana pasada: semana ${semanaIso(antDesde)}, del ${ddmm(antDesde)} al ${ddmm(antHasta)}.`;
  const totPiezas = registros.reduce((s, r) => s + (Number(r.cantidad) || 0), 0);
  const totRefs = new Set(registros.map(r => r.referencia)).size;

  // ---------------------------------------------------------- página 1
  let y = dibujarEncabezado(doc, titulo);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(COLORES.texto).text(`Semana ${semana} · ${rango}`, MARGEN, y);
  doc.font('Helvetica').fontSize(9).fillColor(COLORES.gris).text(`Lunes ${ddmm(desde)} a domingo ${ddmm(hasta)}`, MARGEN, y + 18);
  y += 42;

  y = pdf.dibujarTarjetasResumen(doc, y, [
    { etiqueta: 'PIEZAS A CAJA ROJA', valor: num(totPiezas), color: COLORES.azul },
    { etiqueta: 'SEMANA PASADA', valor: num(totAnt), color: COLORES.gris },
    { etiqueta: `VARIACIÓN (${variacionDif(totPiezas, totAnt)} PIEZAS)`, valor: variacionPct(totPiezas, totAnt), color: totPiezas > totAnt ? COLORES.rojo : totPiezas < totAnt ? COLORES.verde : COLORES.gris },
    { etiqueta: 'REGISTROS', valor: num(registros.length), color: COLORES.azul },
  ]);

  const continuacion = (d2) => dibujarEncabezado(d2, `${titulo} (continuación)`);
  y = dibujarHallazgos(doc, y, datos.hallazgos, continuacion);
  y = dibujarTendencia(doc, y, datos.tendencia, datos.promedioAnterior, continuacion);

  y = pdf.saltoPaginaSiNecesario(doc, y, 150, continuacion);
  const colsFab = [
    { label: 'Área', ancho: 160 },
    { label: 'Piezas', ancho: 48, align: 'right' },
    { label: 'Sem. pasada', ancho: 65, align: 'right' },
    { label: 'Variación', ancho: 70, align: 'right' },
    { label: '% del total', ancho: 55, align: 'right' },
    { label: 'Registros', ancho: 55, align: 'right' },
    { label: 'Días', ancho: ancho - 453, align: 'right' },
  ];
  const continuarAreas = (d2) => {
    let y2 = dibujarEncabezado(d2, `${titulo} (continuación)`);
    y2 = pdf.dibujarTituloSeccion(d2, y2, 'Resumen por área');
    return pdf.dibujarTablaEncabezado(d2, y2, colsFab);
  };
  y = pdf.dibujarTituloSeccion(doc, y, 'Resumen por área');
  y = pdf.dibujarTablaEncabezado(doc, y, colsFab);
  areas.forEach((nombre, i) => {
    // El catálogo tiene muchas áreas: la tabla continúa en otra página si no cabe.
    y = pdf.saltoPaginaSiNecesario(doc, y, 22, continuarAreas);
    const a = porArea.get(nombre);
    const pa = porAreaAnt.get(nombre);
    const antA = pa ? pa.piezas : 0;
    const nombreCelda = recortar(doc, nombre, colsFab[0].ancho - 10);
    y = pdf.dibujarTablaFila(doc, y, colsFab, a
      ? [nombreCelda, num(a.piezas), num(antA), variacion(a.piezas, antA), pct(a.piezas, totPiezas), num(a.registros), `${a.dias.size} de 7`]
      : [nombreCelda, '0', num(antA), variacion(0, antA), '0 %', '0', 'Sin registros'], i);
  });
  y = pdf.saltoPaginaSiNecesario(doc, y, 22, continuarAreas);
  y = pdf.dibujarTablaFila(doc, y, colsFab, ['Total', num(totPiezas), num(totAnt), variacion(totPiezas, totAnt), totPiezas ? '100 %' : '0 %', num(registros.length), ''], 1);
  doc.font('Helvetica').fontSize(8).fillColor(COLORES.gris).text(notaAnterior, MARGEN, y + 6);
  y += 26;

  if (!registros.length) {
    doc.font('Helvetica').fontSize(10).fillColor(COLORES.gris).text('No hubo registros de caja roja en esta semana.', MARGEN, y);
    return;
  }

  // Top 10 general (todas las áreas), para ver de un vistazo lo que más salió.
  const refsTot = new Map();
  for (const r of registros) {
    if (!refsTot.has(r.referencia)) refsTot.set(r.referencia, { referencia: r.referencia, descripcion: r.descripcion || '', piezas: 0, areas: new Set() });
    const x = refsTot.get(r.referencia);
    x.piezas += Number(r.cantidad) || 0; x.areas.add(r.area_catalogo || r.area);
  }
  const topGeneral = [...refsTot.values()].sort((a, b) => b.piezas - a.piezas || a.referencia.localeCompare(b.referencia)).slice(0, TOP);
  y = pdf.saltoPaginaSiNecesario(doc, y, 90, (d2) => dibujarEncabezado(d2, `${titulo} (continuación)`));
  y = pdf.dibujarTituloSeccion(doc, y, `${topGeneral.length === 1 ? 'Referencia' : `Top ${topGeneral.length} referencias`} de la semana (todas las áreas)`);
  // 27/11/2026: "% acum." (Pareto) para ver cuántas referencias explican la mayoría de las piezas.
  const colsTopG = [
    { label: '#', ancho: 22 },
    { label: 'Referencia', ancho: 100 },
    { label: 'Descripción', ancho: ancho - 22 - 100 - 45 - 62 - 62 - 44 - 85 },
    { label: 'Piezas', ancho: 45, align: 'right' },
    { label: 'Sem. pasada', ancho: 62, align: 'right' },
    { label: 'Variación', ancho: 62, align: 'right' },
    { label: '% acum.', ancho: 44, align: 'right' },
    { label: 'Áreas', ancho: 85 },
  ];
  let acumulado = 0;
  y = pdf.dibujarTablaEncabezado(doc, y, colsTopG);
  topGeneral.forEach((r, i) => {
    y = pdf.saltoPaginaSiNecesario(doc, y, 20, (d2) => pdf.dibujarTablaEncabezado(d2, dibujarEncabezado(d2, `${titulo} (continuación)`), colsTopG));
    doc.font('Helvetica').fontSize(8.5);
    // Los nombres largos del catálogo se abrevian para que quepan en la
    // columna (Fabrica 1 (Stops/Aros) → F1, Almacén 3 (...) → Alm 3,
    // Inyección 2 → Iny 2); si aun así no caben varias áreas juntas, se
    // recortan con puntos suspensivos.
    const abrev = (n) => {
      const f = /^F[aá]brica\s+(\d+)/i.exec(n);
      if (f) return `F${f[1]}`;
      const a = /^Almac[eé]n\s+(\d+)/i.exec(n);
      if (a) return `Alm ${a[1]}`;
      const i = /^Inyecci[oó]n\s+(\d+)/i.exec(n);
      if (i) return `Iny ${i[1]}`;
      return n;
    };
    const areasTexto = [...r.areas].map(abrev).sort((p, q) => p.localeCompare(q, 'es')).join(', ');
    const areasCelda = recortar(doc, areasTexto, colsTopG[7].ancho - 10);
    const antR = refsAntTot.get(r.referencia) || 0;
    acumulado += r.piezas;
    y = pdf.dibujarTablaFila(doc, y, colsTopG, [i + 1, recortar(doc, r.referencia, colsTopG[1].ancho - 10), recortar(doc, r.descripcion, colsTopG[2].ancho - 10), num(r.piezas), num(antR), variacion(r.piezas, antR), pct(acumulado, totPiezas), areasCelda], i);
  });

  // ------------------------------------------- una página por área
  for (const nombre of areas) {
    const a = porArea.get(nombre);
    if (!a) continue;
    doc.addPage();
    y = dibujarEncabezado(doc, `${titulo} · ${nombre}`);
    const pa = porAreaAnt.get(nombre);
    const antA = pa ? pa.piezas : 0;
    doc.font('Helvetica-Bold').fontSize(18).fillColor(COLORES.texto).text(nombre, MARGEN, y);
    doc.font('Helvetica').fontSize(9).fillColor(COLORES.gris).text(`Semana ${semana} · ${rango}`, MARGEN, y + 24);
    y += 44;

    y = pdf.dibujarTarjetasResumen(doc, y, [
      { etiqueta: 'PIEZAS', valor: num(a.piezas), color: COLORES.azul },
      { etiqueta: 'SEMANA PASADA', valor: num(antA), color: COLORES.gris },
      { etiqueta: `VARIACIÓN (${variacionDif(a.piezas, antA)} PIEZAS)`, valor: variacionPct(a.piezas, antA), color: a.piezas > antA ? COLORES.rojo : a.piezas < antA ? COLORES.verde : COLORES.gris },
      { etiqueta: 'REGISTROS · LOTES', valor: `${num(a.registros)} · ${num(a.lotes.size)}`, color: COLORES.azul },
    ]);

    // Días en que se cargó
    y = pdf.dibujarTituloSeccion(doc, y, `Días en que se cargó (${a.dias.size} de 7)`);
    const colsDia = [
      { label: 'Día', ancho: 85 },
      { label: 'Fecha', ancho: 75 },
      { label: 'Registros', ancho: 65, align: 'right' },
      { label: 'Piezas', ancho: 65, align: 'right' },
      { label: 'Registró', ancho: ancho - 290 },
    ];
    y = pdf.dibujarTablaEncabezado(doc, y, colsDia);
    dias.forEach((f, i) => {
      const d = a.dias.get(f);
      doc.font('Helvetica').fontSize(8.5);
      y = pdf.dibujarTablaFila(doc, y, colsDia, d
        ? [DIAS[i], ddmm(f), num(d.registros), num(d.piezas), recortar(doc, [...d.personas].join(', '), colsDia[4].ancho - 10)]
        : [DIAS[i], ddmm(f), '—', '—', 'Sin registros'], i);
    });
    y += 18;

    // Top 10 referencias del área
    const top = [...a.refs.values()].sort((p, q) => q.piezas - p.piezas || p.referencia.localeCompare(q.referencia)).slice(0, TOP);
    y = pdf.saltoPaginaSiNecesario(doc, y, 80, (d2) => dibujarEncabezado(d2, `${titulo} · ${nombre} (continuación)`));
    y = pdf.dibujarTituloSeccion(doc, y, `${top.length === 1 ? 'Referencia que fue' : `Top ${top.length} referencias que más fueron`} a caja roja${a.refs.size > TOP ? ` (de ${a.refs.size})` : ''}`);
    const colsTop = [
      { label: '#', ancho: 24 },
      { label: 'Referencia', ancho: 130 },
      { label: 'Descripción', ancho: ancho - 24 - 130 - 50 - 60 - 85 - 40 },
      { label: 'Piezas', ancho: 50, align: 'right' },
      { label: 'Sem. pasada', ancho: 60, align: 'right' },
      { label: 'Variación', ancho: 85, align: 'right' },
      { label: 'Lotes', ancho: 40, align: 'right' },
    ];
    y = pdf.dibujarTablaEncabezado(doc, y, colsTop);
    top.forEach((r, i) => {
      y = pdf.saltoPaginaSiNecesario(doc, y, 20, (d2) => pdf.dibujarTablaEncabezado(d2, dibujarEncabezado(d2, `${titulo} · ${nombre} (continuación)`), colsTop));
      doc.font('Helvetica').fontSize(8.5);
      const refAnt = pa && pa.refs.get(r.referencia) ? pa.refs.get(r.referencia).piezas : 0;
      y = pdf.dibujarTablaFila(doc, y, colsTop, [i + 1, r.referencia, recortar(doc, r.descripcion, colsTop[2].ancho - 10), num(r.piezas), num(refAnt), variacion(r.piezas, refAnt), num(r.lotes.size)], i);
    });
    if (a.refs.size > TOP) {
      const resto = [...a.refs.values()].sort((p, q) => q.piezas - p.piezas).slice(TOP);
      const piezasResto = resto.reduce((s, r) => s + r.piezas, 0);
      doc.font('Helvetica').fontSize(8.5).fillColor(COLORES.gris)
        .text(`Las otras ${resto.length} referencias suman ${num(piezasResto)} piezas (${pct(piezasResto, a.piezas)} del área).`, MARGEN, y + 8);
      y += 14;
    }
    doc.font('Helvetica').fontSize(8).fillColor(COLORES.gris).text(notaAnterior, MARGEN, y + 8);
  }
}

module.exports = { dibujarResumenCajaRoja, semanaIso };
