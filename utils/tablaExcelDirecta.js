// ======================== LECTURA DIRECTA DE TABLAS DE EXCEL ========================
// 04/12/2026: lector compartido para los módulos que consultan libros de
// Excel de la NAS sin abrirlos en Excel (lo usa Productos no conformes).
// Lee el archivo una sola vez a memoria (como una copia): nunca lo escribe
// ni lo bloquea, así que funciona aunque esté abierto en Excel (se ve lo
// último GUARDADO). Toma una tabla por su nombre y devuelve sus filas con
// los valores guardados (los de las fórmulas, ya calculados).
// Misma lógica que ya usan utils/lotesDirecto.js y utils/inventarioDirecto.js
// (esos dos se dejaron como estaban para no tocar módulos que funcionan).
const fs = require('fs');
const path = require('path');

let JSZip;
try { JSZip = require('jszip'); } catch (e) { JSZip = null; } // viene con exceljs

// ---------------------------------------------------------------- lectura de una tabla de Excel
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodificar(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTIDADES[e];
  });
}
function textoDe(xml) {
  return decodificar([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
}
function columnaANumero(letras) {
  let n = 0;
  for (const ch of letras) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function refARango(ref) {
  const m = String(ref).match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) throw new Error('Rango de tabla inválido: ' + ref);
  return { c1: columnaANumero(m[1]), f1: Number(m[2]), c2: columnaANumero(m[3] || m[1]), f2: Number(m[4] || m[2]) };
}
const atributo = (tag, nombre) => { const m = tag.match(new RegExp(`\\b${nombre}="([^"]*)"`)); return m ? m[1] : null; };
function rutaZip(base, destino) {
  if (destino.startsWith('/')) return destino.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(base), destino));
}

// Lee la tabla f.tabla del libro f.ruta y devuelve { filas: [{ campo: valor }],
// es1904, faltantes }. f.mapa: campo -> nombre de columna de la tabla.
// f.opcionales (lista de campos): si esa columna no existe no es error, el
// campo queda vacío y se informa en 'faltantes'.
async function leerTabla(f) {
  if (!JSZip) throw new Error('Falta la librería jszip en el servidor.');
  const buffer = await fs.promises.readFile(f.ruta);        // solo lectura; no bloquea el archivo
  const zip = await JSZip.loadAsync(buffer);
  const leer = async (p) => { const x = zip.file(p); return x ? x.async('string') : null; };

  const wb = await leer('xl/workbook.xml');
  const relsWb = await leer('xl/_rels/workbook.xml.rels');
  if (!wb || !relsWb) throw new Error('El archivo no es un libro de Excel válido.');
  const es1904 = /date1904="(1|true)"/.test(wb);
  const rels = {};
  for (const m of relsWb.matchAll(/<Relationship\b[^>]*>/g)) rels[atributo(m[0], 'Id')] = atributo(m[0], 'Target');

  let hoja = null, tablaXml = null;
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const destino = rels[atributo(m[0], 'r:id')];
    if (!destino) continue;
    const pHoja = rutaZip('xl/workbook.xml', destino);
    const relsHoja = await leer(path.posix.join(path.posix.dirname(pHoja), '_rels', path.posix.basename(pHoja) + '.rels'));
    if (!relsHoja) continue;
    for (const r of relsHoja.matchAll(/<Relationship\b[^>]*>/g)) {
      const t = atributo(r[0], 'Target');
      if (!t || !/tables\//.test(t)) continue;
      const x = await leer(rutaZip(pHoja, t));
      if (x && (atributo(x, 'displayName') === f.tabla || atributo(x, 'name') === f.tabla)) { hoja = pHoja; tablaXml = x; break; }
    }
    if (hoja) break;
  }
  if (!hoja) throw new Error(`No se encontró la tabla "${f.tabla}" en el libro.`);

  const rango = refARango(atributo(tablaXml.match(/<table\b[^>]*>/)[0], 'ref'));
  const nombresTabla = [...tablaXml.matchAll(/<tableColumn\b[^>]*>/g)].map(m => decodificar(atributo(m[0], 'name') || ''));
  const queCampo = new Map();
  const faltantes = [];
  const opcionales = new Set(f.opcionales || []);
  for (const [campo, columna] of Object.entries(f.mapa)) {
    const i = nombresTabla.findIndex(n => n.trim() === columna.trim());
    if (i < 0) {
      if (opcionales.has(campo)) { faltantes.push(columna); continue; }
      throw new Error(`No se encontró la columna "${columna}" en la tabla ${f.tabla}.`);
    }
    queCampo.set(rango.c1 + i, campo);
  }

  const ssXml = await leer('xl/sharedStrings.xml');
  const compartidos = ssXml ? [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textoDe(m[1])) : [];
  const xml = await leer(hoja);
  if (!xml) throw new Error('No se pudo leer la hoja de la tabla.');

  const salida = [];
  const reFila = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const reCelda = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = reFila.exec(xml))) {
    const nFila = Number(atributo(m[1], 'r'));
    if (!nFila || nFila <= rango.f1 || nFila > rango.f2 || !m[2]) continue;
    const reg = {};
    let c;
    reCelda.lastIndex = 0;
    while ((c = reCelda.exec(m[2]))) {
      const ref = atributo(c[1], 'r');
      const campo = ref ? queCampo.get(columnaANumero(ref.replace(/\d+/g, ''))) : null;
      if (!campo || c[2] == null) continue;
      const tipo = atributo(c[1], 't');
      let v = null;
      if (tipo === 'inlineStr') v = textoDe(c[2]);
      else {
        const vm = c[2].match(/<v>([\s\S]*?)<\/v>/);
        if (vm) {
          if (tipo === 's') v = compartidos[Number(vm[1])];
          else if (tipo === 'str') v = decodificar(vm[1]);
          else if (tipo === 'b' || tipo === 'e') v = null;
          else v = Number(vm[1]);
        }
      }
      reg[campo] = v;
    }
    salida.push(reg);
  }
  return { filas: salida, es1904, faltantes };
}


// Número de serie de Excel -> 'AAAA-MM-DD'.
function fechaDeSerie(n, es1904) {
  const dias = Math.floor(n) + (es1904 ? 1462 : 0);
  return new Date(Date.UTC(1899, 11, 30) + dias * 86400000).toISOString().slice(0, 10);
}

module.exports = { leerTabla, fechaDeSerie };
