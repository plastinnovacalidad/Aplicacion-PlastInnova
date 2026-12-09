// ========================================================================
// Imagen para compartir el resultado de un muestreo ISO 2859-1 (24/11/2026,
// pedido por Julio, opción A del mockup): tarjeta vertical 1080 x 1350 px
// en PNG, pensada para mandarla por WhatsApp.
//
// Se arma un SVG con los datos que quedaron GUARDADOS en el muestreo (plan,
// letra, muestra, Ac/Re, cantidad del lote con la que se calculó) y sharp
// lo convierte a PNG. No usa el navegador del bot de WhatsApp (a diferencia
// de imagenResumenReporte.js), así funciona aunque el bot esté apagado.
// ========================================================================
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ANCHO = 1080;
const ALTO_MINIMO = 1350;
const MARGEN = 60;
const FUENTE = "'Segoe UI', 'Segoe UI Semibold', Arial, Helvetica, sans-serif";
const LOGO_PATH = path.join(__dirname, '..', 'Plast Innova design system', 'assets', 'logo-horizontal-ng.png');

// Carpeta de formatos donde se guarda una copia de cada imagen (pedido por
// Julio, 24/11/2026): subcarpetas Aceptados / Rechazados según el resultado
// del muestreo. Se puede cambiar con CARPETA_IMAGENES_MUESTREO en el .env.
const CARPETA_IMAGENES = process.env.CARPETA_IMAGENES_MUESTREO
  || 'P:\\1. Equipo Produccion\\15.3 Calidad\\15.3.3 Proyecto Calidad Nuevo\\Formatos\\5.Formato de muestreo';

const TEXTO_TRATAMIENTO = { Reclasificado: 'Reclasificado', Reparacion: 'En reparación' };

// Tratamiento que aplica a ESTE muestreo: solo la última auditoría del lote
// lleva el tratamiento del lote (Reclasificado / En reparación); si no, el
// resultado del muestreo (Aceptado / Rechazado).
function tratamientoDe(m) {
  const esUltimo = m.ultimo_final_id != null && Number(m.ultimo_final_id) === Number(m.id_muestreo);
  if (esUltimo && TEXTO_TRATAMIENTO[m.estado_final]) return { texto: TEXTO_TRATAMIENTO[m.estado_final], motivo: m.cierre_motivo || '' };
  return null;
}

const COLORES = {
  marca: '#1f2f6e',
  azul: '#2c43a2',
  texto: '#1d2433',
  gris: '#6b7489',
  linea: '#e3e7f0',
  okFondo: '#e8f6ee', okFuerte: '#2f9e5b', okTexto: '#1e6b3a',
  maloFondo: '#fdecec', maloFuerte: '#c53030', maloTexto: '#8f1f1f',
};

function x(t) {
  return String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Corta un texto a `max` caracteres con "…".
function cortar(t, max) {
  const s = String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

// Parte un texto en renglones de hasta `porLinea` caracteres (por palabras),
// máximo `maxLineas`; el último lleva "…" si sobra texto.
function partirLineas(t, porLinea, maxLineas) {
  const palabras = String(t || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lineas = [];
  let actual = '';
  for (const p of palabras) {
    const prueba = actual ? actual + ' ' + p : p;
    if (prueba.length <= porLinea) { actual = prueba; continue; }
    if (actual) lineas.push(actual);
    actual = p.length > porLinea ? p.slice(0, porLinea) : p;
  }
  if (actual) lineas.push(actual);
  if (lineas.length > maxLineas) {
    const recorte = lineas.slice(0, maxLineas);
    recorte[maxLineas - 1] = cortar(recorte[maxLineas - 1] + ' ' + lineas[maxLineas], porLinea);
    if (!recorte[maxLineas - 1].endsWith('…')) recorte[maxLineas - 1] = cortar(recorte[maxLineas - 1], porLinea - 1) + '…';
    return recorte;
  }
  return lineas;
}

const numero = (n) => Number(n || 0).toLocaleString('es-CO');
const porcentaje = (v) => Number(v || 0).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TURNOS = { Manana: 'Mañana', Tarde: 'Tarde', Noche: 'Noche' };

function fechaHora(fh) {
  const s = String(fh || '').replace('T', ' ');
  const [f, h] = s.split(' ');
  if (!f) return '';
  const [a, m, d] = f.split('-');
  return `${d}/${m}/${a}${h ? ' · ' + h.slice(0, 5) : ''}`;
}

// Quita el código repetido al inicio de la descripción del catálogo
// ("I4 - MAL REBABADO" -> "MAL REBABADO").
function descripcionDefecto(d) {
  let desc = String(d.descripcion || '').trim();
  const cod = String(d.codigo_defecto || '').trim();
  if (cod && desc.toUpperCase().startsWith(cod.toUpperCase())) desc = desc.slice(cod.length).replace(/^\s*[-–:·]\s*/, '');
  return desc;
}

let logoCache = null;
async function logoDataUrl() {
  if (logoCache !== null) return logoCache;
  try {
    if (!fs.existsSync(LOGO_PATH)) { logoCache = ''; return logoCache; }
    const buf = await sharp(LOGO_PATH).resize({ height: 84 }).png().toBuffer();
    const meta = await sharp(buf).metadata();
    logoCache = { url: `data:image/png;base64,${buf.toString('base64')}`, ancho: meta.width, alto: meta.height };
  } catch (e) { logoCache = ''; }
  return logoCache;
}

// muestreo: fila de obtenerMuestreoConLote (m.* + datos del lote).
// defectos: filas de obtenerDefectosDeMuestreo (codigo_defecto, cantidad,
// descripcion, severidad).
async function generarImagenMuestreo(muestreo, defectos = []) {
  const m = muestreo;
  const aceptado = m.decision !== 'Rechazado';
  const conPlan = !!m.letra;
  const muestra = Number(m.cantidad_muestreada) || 0;

  const cuenta = { 'Crítico': 0, Mayor: 0, Menor: 0 };
  defectos.forEach(d => { const sev = cuenta[d.severidad] != null ? d.severidad : 'Menor'; cuenta[sev] += Number(d.cantidad) || 1; });
  const noConformes = m.no_conformes != null ? Number(m.no_conformes) : (cuenta['Crítico'] + cuenta.Mayor + cuenta.Menor);
  const pct = muestra ? noConformes * 100 / muestra : 0;

  const clases = [
    { nombre: 'Críticos', n: cuenta['Crítico'], ac: m.ac_critico, re: m.re_critico },
    { nombre: 'Mayores', n: cuenta.Mayor, ac: m.ac_mayor, re: m.re_mayor },
    { nombre: 'Menores', n: cuenta.Menor, ac: m.ac_menor, re: m.re_menor },
  ];
  const excedidas = clases.filter(c => c.re != null && c.n >= c.re);

  const partes = [];
  let y = 0;

  // ---- Encabezado ----
  const logo = await logoDataUrl();
  partes.push(`<rect x="0" y="0" width="${ANCHO}" height="160" fill="${COLORES.marca}"/>`);
  if (logo) {
    const alto = 70;
    const ancho = Math.round(logo.ancho * alto / logo.alto);
    partes.push(`<image x="${MARGEN}" y="45" width="${ancho}" height="${alto}" href="${logo.url}"/>`);
  } else {
    partes.push(`<text x="${MARGEN}" y="100" font-size="44" font-weight="700" font-style="italic" fill="#ffffff">PLAST INNOVA</text>`);
  }
  partes.push(`<text x="${ANCHO - MARGEN}" y="72" text-anchor="end" font-size="32" font-weight="700" fill="#ffffff">Muestreo ISO 2859-1</text>`);
  partes.push(`<text x="${ANCHO - MARGEN}" y="114" text-anchor="end" font-size="28" fill="#d5dcf2">${x(fechaHora(m.fecha_hora))}</text>`);
  y = 160;

  // ---- Franja del veredicto ----
  const fondo = aceptado ? COLORES.okFondo : COLORES.maloFondo;
  const fuerte = aceptado ? COLORES.okFuerte : COLORES.maloFuerte;
  const textoV = aceptado ? COLORES.okTexto : COLORES.maloTexto;
  const trat = tratamientoDe(m);
  let altoFranja = !aceptado && excedidas.length ? 230 : 196;
  if (trat) altoFranja += 42;
  partes.push(`<rect x="0" y="${y}" width="${ANCHO}" height="${altoFranja}" fill="${fondo}"/>`);
  partes.push(`<rect x="0" y="${y + altoFranja - 10}" width="${ANCHO}" height="10" fill="${fuerte}"/>`);
  const cx = MARGEN + 52, cy = y + 92;
  partes.push(`<circle cx="${cx}" cy="${cy}" r="50" fill="none" stroke="${fuerte}" stroke-width="9"/>`);
  partes.push(aceptado
    ? `<path d="M ${cx - 24} ${cy + 2} L ${cx - 6} ${cy + 20} L ${cx + 26} ${cy - 18}" fill="none" stroke="${fuerte}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M ${cx - 20} ${cy - 20} L ${cx + 20} ${cy + 20} M ${cx + 20} ${cy - 20} L ${cx - 20} ${cy + 20}" fill="none" stroke="${fuerte}" stroke-width="10" stroke-linecap="round"/>`);
  const tx = MARGEN + 132;
  partes.push(`<text x="${tx}" y="${y + 92}" font-size="64" font-weight="700" fill="${textoV}">${aceptado ? 'LOTE ACEPTADO' : 'LOTE RECHAZADO'}</text>`);
  partes.push(`<text x="${tx}" y="${y + 144}" font-size="30" fill="${textoV}">${numero(noConformes)} no conforme${noConformes === 1 ? '' : 's'} en ${numero(muestra)} piezas · ${porcentaje(pct)} %</text>`);
  if (!aceptado && excedidas.length) {
    const razon = excedidas.length === 1
      ? `${excedidas[0].nombre}: ${excedidas[0].n} ≥ Re ${excedidas[0].re}`
      : 'Superan su Re: ' + excedidas.map(c => `${c.nombre} (${c.n})`).join(', ');
    partes.push(`<text x="${tx}" y="${y + 186}" font-size="27" font-weight="700" fill="${textoV}">${x(cortar(razon, 56))}</text>`);
  }
  if (trat) {
    const yt = y + altoFranja - 32;
    const linea = `Tratamiento: ${trat.texto}${trat.motivo ? ' — ' + trat.motivo : ''}`;
    partes.push(`<text x="${tx}" y="${yt}" font-size="27" font-weight="700" fill="${COLORES.marca}">${x(cortar(linea, 56))}</text>`);
  }
  y += altoFranja + 34;

  // ---- Renglones etiqueta / valor ----
  const renglon = (etiqueta, valor) => {
    partes.push(`<text x="${MARGEN}" y="${y + 34}" font-size="28" fill="${COLORES.gris}">${x(etiqueta)}</text>`);
    partes.push(`<text x="${ANCHO - MARGEN}" y="${y + 34}" text-anchor="end" font-size="30" font-weight="700" fill="${COLORES.texto}">${x(valor)}</text>`);
    partes.push(`<rect x="${MARGEN}" y="${y + 54}" width="${ANCHO - MARGEN * 2}" height="2" fill="${COLORES.linea}"/>`);
    y += 62;
  };
  const tituloSeccion = (t) => {
    partes.push(`<text x="${MARGEN}" y="${y + 40}" font-size="28" font-weight="700" fill="${COLORES.azul}">${x(t)}</text>`);
    y += 56;
  };

  renglon('Lote', cortar(m.id_lote, 40));
  renglon('Referencia', cortar(m.referencia, 40));
  renglon('Cantidad del lote', numero(m.cantidad_lote != null ? m.cantidad_lote : m.cantidad_total));
  const lugar = [m.maquina, m.area, TURNOS[m.turno] || m.turno].filter(Boolean).join(' · ');
  if (lugar) renglon('Máquina · Área · Turno', cortar(lugar, 44));

  tituloSeccion('Plan de muestreo');
  renglon('Inspección · Nivel · Letra', conPlan ? `${m.tipo_inspeccion || 'Normal'} · ${m.nivel_inspeccion || 'II'} · ${m.letra}` : '—');
  renglon('Muestra', `${numero(muestra)} piezas`);

  // ---- Casillas por clase ----
  y += 18;
  const gap = 24;
  const anchoCasilla = Math.floor((ANCHO - MARGEN * 2 - gap * 2) / 3);
  clases.forEach((c, i) => {
    const xi = MARGEN + i * (anchoCasilla + gap);
    const excede = c.re != null && c.n >= c.re;
    const bg = excede ? COLORES.maloFondo : (c.n > 0 ? '#f3f5fa' : '#f6f7f9');
    const borde = excede ? COLORES.maloFuerte : '#dfe4ee';
    const colorNum = excede ? COLORES.maloFuerte : (c.n > 0 ? COLORES.texto : '#9aa3b5');
    partes.push(`<rect x="${xi}" y="${y}" width="${anchoCasilla}" height="170" rx="16" fill="${bg}" stroke="${borde}" stroke-width="${excede ? 4 : 2}"/>`);
    partes.push(`<text x="${xi + anchoCasilla / 2}" y="${y + 78}" text-anchor="middle" font-size="68" font-weight="700" fill="${colorNum}">${numero(c.n)}</text>`);
    partes.push(`<text x="${xi + anchoCasilla / 2}" y="${y + 120}" text-anchor="middle" font-size="28" font-weight="700" fill="${COLORES.texto}">${c.nombre}</text>`);
    partes.push(`<text x="${xi + anchoCasilla / 2}" y="${y + 154}" text-anchor="middle" font-size="26" fill="${COLORES.gris}">${c.ac != null ? `Ac ${c.ac} / Re ${c.re}` : '—'}</text>`);
  });
  y += 170 + 20;

  // ---- Defectos ----
  if (defectos.length) {
    tituloSeccion('Defectos encontrados');
    const MAX = 6;
    defectos.slice(0, MAX).forEach(d => {
      partes.push(`<text x="${MARGEN}" y="${y + 30}" font-size="27" font-weight="700" fill="${COLORES.texto}">${x(cortar(d.codigo_defecto, 8))}</text>`);
      partes.push(`<text x="${MARGEN + 120}" y="${y + 30}" font-size="27" fill="${COLORES.texto}">${x(cortar(descripcionDefecto(d), 42))}</text>`);
      partes.push(`<text x="${ANCHO - MARGEN - 170}" y="${y + 30}" font-size="24" fill="${COLORES.gris}">${x(d.severidad || '')}</text>`);
      partes.push(`<text x="${ANCHO - MARGEN}" y="${y + 30}" text-anchor="end" font-size="27" font-weight="700" fill="${COLORES.texto}">${numero(d.cantidad)}</text>`);
      y += 44;
    });
    if (defectos.length > MAX) {
      partes.push(`<text x="${MARGEN}" y="${y + 28}" font-size="25" fill="${COLORES.gris}">+${defectos.length - MAX} más</text>`);
      y += 40;
    }
  }

  // ---- Observación ----
  if (m.observaciones && String(m.observaciones).trim()) {
    tituloSeccion('Observación');
    partirLineas(m.observaciones, 56, 4).forEach(l => {
      partes.push(`<text x="${MARGEN}" y="${y + 28}" font-size="27" fill="${COLORES.texto}">${x(l)}</text>`);
      y += 40;
    });
  }

  // ---- Pie ----
  const alto = Math.max(ALTO_MINIMO, y + 110);
  const yPie = alto - 80;
  partes.push(`<rect x="0" y="${yPie}" width="${ANCHO}" height="80" fill="#f4f6fa"/>`);
  partes.push(`<rect x="0" y="${yPie}" width="${ANCHO}" height="2" fill="${COLORES.linea}"/>`);
  partes.push(`<text x="${MARGEN}" y="${yPie + 50}" font-size="26" fill="${COLORES.gris}">Inspector: <tspan font-weight="700" fill="${COLORES.texto}">${x(cortar(m.analista, 34))}</tspan></text>`);
  partes.push(`<text x="${ANCHO - MARGEN}" y="${yPie + 50}" text-anchor="end" font-size="26" fill="${COLORES.gris}">Muestreo #${x(m.id_muestreo)}</text>`);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ANCHO}" height="${alto}" viewBox="0 0 ${ANCHO} ${alto}" font-family="${FUENTE}">
<rect x="0" y="0" width="${ANCHO}" height="${alto}" fill="#ffffff"/>
${partes.join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

// Nombre del archivo: "REF - Tratamiento - AAAA-MM-DD - #id.png" (la "/" de
// la referencia y demás caracteres que Windows no acepta pasan a "-").
function nombreArchivo(m) {
  const limpio = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  const trat = tratamientoDe(m);
  const estado = trat ? trat.texto : (m.decision === 'Rechazado' ? 'Rechazado' : 'Aceptado');
  const fecha = String(m.fecha_hora || '').replace('T', ' ').slice(0, 10);
  return `${limpio(m.referencia) || 'SIN-REF'} - ${estado} - ${fecha} - #${m.id_muestreo}.png`;
}

// Guarda (o reemplaza) la imagen del muestreo en la carpeta de formatos.
// Escribe primero un temporal y luego lo renombra; borra versiones viejas
// del mismo muestreo con otro nombre (p. ej. "Rechazado" -> "Reclasificado").
// Devuelve la ruta relativa a la carpeta (ej. "Rechazados\\X.png").
async function guardarImagenEnCarpeta(m, defectos, moverArchivo) {
  const sub = m.decision === 'Rechazado' ? 'Rechazados' : 'Aceptados';
  const dir = path.join(CARPETA_IMAGENES, sub);
  // Sin mkdir "recursive": con una unidad de red desconectada puede quedarse
  // dando vueltas y bloquear el servidor. Se exige que exista la carpeta de
  // Formatos (la de arriba) y solo se crean "5.Formato de muestreo" y la
  // subcarpeta si faltan.
  const padre = path.dirname(CARPETA_IMAGENES);
  if (!fs.existsSync(padre)) {
    const e = new Error(`No se encuentra la carpeta ${padre}`);
    e.code = 'ENOENT';
    throw e;
  }
  if (!fs.existsSync(CARPETA_IMAGENES)) fs.mkdirSync(CARPETA_IMAGENES);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  const nombre = nombreArchivo(m);
  const destino = path.join(dir, nombre);
  const temporal = destino + '.tmp';
  const png = await generarImagenMuestreo(m, defectos);
  fs.writeFileSync(temporal, png);
  try {
    moverArchivo(temporal, destino);
  } catch (e) {
    try { fs.unlinkSync(temporal); } catch (e2) { /* ya no estaba */ }
    throw e;
  }
  const sufijo = ` - #${m.id_muestreo}.png`;
  try {
    fs.readdirSync(dir).filter(f => f.endsWith(sufijo) && f !== nombre).forEach(f => {
      try { fs.unlinkSync(path.join(dir, f)); } catch (e) { console.error('⚠️ No se pudo borrar la imagen anterior', f, e.message); }
    });
  } catch (e) { /* no se pudo listar: se deja como está */ }
  return path.join(sub, nombre);
}

module.exports = { generarImagenMuestreo, guardarImagenEnCarpeta, nombreArchivo, CARPETA_IMAGENES };
