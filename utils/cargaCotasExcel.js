// ======================== CARGA DE COTAS DESDE EXCEL (METROLOGÍA) ========================
// 04/12/2026 (pedido por Julio): carga ÚNICA de las cotas actualizadas desde
// el Excel "Base_de_datos_Planos" (hoja "BD medidas") y de la ruta nueva de
// los planos (carpeta de red 30.14 Planos de producto). Después de aplicarla,
// las cotas se siguen editando en la app como siempre.
//
// Cómo funciona:
//   1. revisar(): lee el Excel subido (sin guardarlo en disco), recorre la
//      carpeta de planos y arma una VISTA PREVIA de lo que cambiaría. No
//      escribe nada en la base.
//   2. aplicar(): vuelve a calcular el plan contra la base TAL COMO ESTÉ en
//      ese momento (por si alguien editó algo entre la vista previa y la
//      confirmación) y lo aplica todo en una sola transacción.
//
// Reglas (decididas por Julio):
//   - El Excel manda: letras, medidas, tolerancias (2 decimales) y cantidad
//     de cotas de cada referencia que está en el Excel.
//   - Las referencias de la app que NO están en el Excel conservan sus
//     cotas; solo su plano pasa a la carpeta nueva si ahí está su PDF
//     (05/12/2026, pedido por Julio). Se busca por el nombre del archivo que
//     tienen hoy y, si no, por el código de la referencia.
//   - Las referencias del Excel que no existen en la app se crean (enlazadas
//     al maestro si su código está ahí), con su plano V1 si se encontró.
//   - Nunca se borra una cota que tenga mediciones guardadas (la base las
//     borraría en cascada): se reutiliza esa fila para una cota del Excel.
//     El historial de inspecciones ya quedó "congelado" (MIGRACIÓN #82),
//     así que cambiar la fila no altera lo que se midió.
//   - El plano activo se cambia a la carpeta nueva solo si hoy apunta a la
//     carpeta vieja ("Fotos planos") o a un archivo que ya no existe. Si
//     alguien subió una versión desde la app, esa se respeta.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDb } = require('../db/connection');
const { CARPETA_PLANOS_PRODUCTO } = require('../settings/paths');

const MAX_PREVIAS = 10;
const VIGENCIA_PREVIA_MS = 30 * 60 * 1000;
const previas = new Map(); // id -> { usuarioId, creado, archivo, refs }

// ---------------------------------------------------------------- utilidades
const compacto = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const bajo = (s) => String(s == null ? '' : s).trim().toLowerCase();
const letra = (s) => String(s == null ? '' : s).trim().toUpperCase();
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const igualNum = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;

// Nombre de archivo de plano -> clave para comparar: sin ".pdf" (aunque
// venga repetido o con espacio, como "Iny_Str1007. pdf"), sin mayúsculas,
// espacios ni signos.
function clavePlano(nombre) {
  let s = String(nombre == null ? '' : nombre).trim();
  while (/\.\s*pdf$/i.test(s)) s = s.replace(/\.\s*pdf$/i, '');
  return compacto(s);
}

function valorCelda(celda) {
  const v = celda ? celda.value : null;
  if (v == null) return null;
  if (typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return v.result == null || (typeof v.result === 'object' && v.result.error) ? null : v.result;
    if (v.richText) return v.richText.map(t => t.text).join('');
    if ('text' in v) return v.text;
    if (v.error) return null;
    return null;
  }
  return v;
}

function numero(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

const fmt = (n) => String(r6(Number(n))).replace('.', ',');

// ---------------------------------------------------------------- lectura del Excel
async function leerExcel(buffer) {
  const ExcelJS = require('exceljs');
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(buffer);
  } catch (e) {
    const err = new Error('El archivo no es un Excel (.xlsx) válido.');
    err.status = 400;
    throw err;
  }

  const encabezados = (hoja) => {
    const fila = hoja.getRow(1);
    const cols = {};
    fila.eachCell({ includeEmpty: false }, (celda, n) => {
      const t = compacto(valorCelda(celda));
      if (!t) return;
      if (cols.referencia == null && t.includes('referencia')) cols.referencia = n;
      else if (cols.archivo == null && (t === 'ref' || t.includes('archivo') || t.includes('nombreplano'))) cols.archivo = n;
      else if (cols.cota == null && t === 'cota') cols.cota = n;
      else if (cols.estandar == null && t.includes('estandar')) cols.estandar = n;
      else if (cols.tolerancia == null && t.startsWith('tolerancia')) cols.tolerancia = n;
    });
    return cols;
  };

  let hoja = libro.worksheets.find(h => compacto(h.name) === 'bdmedidas');
  if (!hoja) hoja = libro.worksheets.find(h => { const c = encabezados(h); return c.referencia && c.cota && c.estandar && c.tolerancia; });
  if (!hoja) {
    const err = new Error('No se encontró la hoja "BD medidas" (con las columnas Bd Referencia, Ref, Cota, Medida Estandar y Tolerancia).');
    err.status = 400;
    throw err;
  }
  const cols = encabezados(hoja);
  const faltan = ['referencia', 'cota', 'estandar', 'tolerancia'].filter(k => !cols[k]);
  if (faltan.length) {
    const nombres = { referencia: 'Bd Referencia', cota: 'Cota', estandar: 'Medida Estandar', tolerancia: 'Tolerancia' };
    const err = new Error('A la hoja "' + hoja.name + '" le faltan columnas: ' + faltan.map(k => nombres[k]).join(', ') + '.');
    err.status = 400;
    throw err;
  }

  // Agrupa por referencia, en el orden del Excel.
  const refs = new Map();
  const invalidas = [];
  for (let n = 2; n <= hoja.rowCount; n++) {
    const fila = hoja.getRow(n);
    const codigo = String(valorCelda(fila.getCell(cols.referencia)) ?? '').trim();
    const cota = String(valorCelda(fila.getCell(cols.cota)) ?? '').trim();
    const estRaw = valorCelda(fila.getCell(cols.estandar));
    const tolRaw = valorCelda(fila.getCell(cols.tolerancia));
    const archivo = cols.archivo ? String(valorCelda(fila.getCell(cols.archivo)) ?? '').trim() : '';
    if (!codigo && !cota && (estRaw == null || estRaw === '') && (tolRaw == null || tolRaw === '')) continue; // fila vacía
    const clave = bajo(codigo);
    if (!refs.has(clave)) refs.set(clave, { codigo, archivo: '', cotas: [], errores: [] });
    const r = refs.get(clave);
    if (archivo && !/^#/.test(archivo) && !r.archivo) r.archivo = archivo;
    const est = numero(estRaw);
    const tol = numero(tolRaw);
    let problema = null;
    if (!codigo) problema = 'sin referencia';
    else if (!cota) problema = 'sin letra de cota';
    else if (est == null || est <= 0) problema = 'medida estándar inválida';
    else if (tol == null || tol < 0) problema = 'tolerancia inválida';
    if (problema) {
      invalidas.push({ fila: n, referencia: codigo || '(vacía)', cota: cota || '', problema });
      if (codigo) r.errores.push('fila ' + n + ': ' + problema);
      continue;
    }
    r.cotas.push({ cota, est: r6(est), tol: r6(tol) });
  }
  if (!refs.size) {
    const err = new Error('La hoja "' + hoja.name + '" no tiene filas con cotas.');
    err.status = 400;
    throw err;
  }
  return { hoja: hoja.name, refs: [...refs.values()].filter(r => r.codigo), invalidas };
}

// ---------------------------------------------------------------- carpeta de planos
// Recorre la carpeta base y sus subcarpetas DIRECTAS (🟢 1001, 🟢 1002, …).
// No entra más hondo: ahí quedan versiones viejas (ej. "VERSIÓN 1.0").
function escanearPlanos(base = CARPETA_PLANOS_PRODUCTO) {
  let entradas;
  try {
    entradas = fs.readdirSync(base, { withFileTypes: true });
  } catch (e) {
    const err = new Error('No se pudo leer la carpeta de planos (' + base + '). Revisa que la unidad de red esté conectada en el servidor.');
    err.status = 503;
    err.publico = true;
    throw err;
  }
  const porClave = new Map(); // clave -> [{ ruta, carpeta }]
  let total = 0;
  const agregar = (dir, nombre, carpeta) => {
    if (!/\.\s*pdf$/i.test(nombre)) return;
    const k = clavePlano(nombre);
    if (!k) return;
    if (!porClave.has(k)) porClave.set(k, []);
    porClave.get(k).push({ ruta: path.join(dir, nombre), carpeta });
    total++;
  };
  for (const e of entradas) {
    if (e.isFile()) agregar(base, e.name, '');
    else if (e.isDirectory()) {
      const dir = path.join(base, e.name);
      let hijos = [];
      try { hijos = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { continue; }
      for (const h of hijos) if (h.isFile()) agregar(dir, h.name, e.name);
    }
  }
  return { base, porClave, total };
}

function buscarPlano(ref, planos) {
  const candidatos = (ref.archivo && planos.porClave.get(clavePlano(ref.archivo))) || planos.porClave.get(compacto(ref.codigo)) || [];
  if (candidatos.length === 1) return { ruta: candidatos[0].ruta };
  if (candidatos.length > 1) {
    // Mismo nombre en dos carpetas (ej. el circuito de 1035 y 1035H): se
    // elige la carpeta cuyo número aparece en la referencia (la más larga).
    const kRef = compacto(ref.codigo);
    const conCarpeta = candidatos
      .map(c => ({ ...c, k: compacto(String(c.carpeta).split('-')[0]) }))
      .filter(c => c.k && kRef.includes(c.k))
      .sort((a, b) => b.k.length - a.k.length);
    if (conCarpeta.length && (conCarpeta.length === 1 || conCarpeta[0].k.length > conCarpeta[1].k.length)) return { ruta: conCarpeta[0].ruta };
    return { ambiguo: candidatos.map(c => c.ruta) };
  }
  return null;
}

const esCarpetaVieja = (ruta) => /[\\/]fotos planos[\\/]/i.test(String(ruta || ''));

// ---------------------------------------------------------------- plan
async function leerEstadoBase() {
  const db = getDb();
  const refs = await db.all('SELECT id, codigo_base FROM moldes_referencias');
  const versiones = await db.all("SELECT id, referencia_id, version, archivo_ruta FROM moldes_versiones WHERE LOWER(estado) = 'activa' ORDER BY id DESC");
  const cotas = await db.all(`
    SELECT c.id, c.referencia_id, c.cota, c.medida_estandar, c.tolerancia,
           (SELECT COUNT(*) FROM moldes_medidas_detalle m WHERE m.cota_id = c.id) AS mediciones
    FROM moldes_cotas c ORDER BY c.id ASC`);
  const versionDe = new Map();
  for (const v of versiones) if (!versionDe.has(v.referencia_id)) versionDe.set(v.referencia_id, v);
  const cotasDe = new Map();
  for (const c of cotas) {
    if (!cotasDe.has(c.referencia_id)) cotasDe.set(c.referencia_id, []);
    cotasDe.get(c.referencia_id).push(c);
  }
  const porBajo = new Map();
  const porCompacto = new Map();
  for (const r of refs) {
    porBajo.set(bajo(r.codigo_base), r);
    const k = compacto(r.codigo_base);
    porCompacto.set(k, porCompacto.has(k) ? null : r); // null = ambiguo
  }
  return { refs, versionDe, cotasDe, porBajo, porCompacto };
}

// Empareja las cotas actuales con las del Excel: primero por letra; las que
// sobran, reutilizando primero las filas que tienen mediciones (para no
// tener que borrarlas).
function planCotas(actuales, nuevas) {
  const libres = actuales.map(c => ({ ...c }));
  const pares = [];
  const sinPar = [];
  for (const n of nuevas) {
    const i = libres.findIndex(c => letra(c.cota) === letra(n.cota));
    if (i >= 0) pares.push({ fila: libres.splice(i, 1)[0], nueva: n });
    else sinPar.push(n);
  }
  libres.sort((a, b) => (b.mediciones > 0) - (a.mediciones > 0) || a.id - b.id);
  const cambios = [];
  for (const n of sinPar) {
    const fila = libres.shift();
    if (fila) pares.push({ fila, nueva: n });
    else cambios.push({ tipo: 'nueva', nueva: n });
  }
  for (const p of pares) {
    const igual = p.fila.cota === p.nueva.cota && igualNum(p.fila.medida_estandar, p.nueva.est) && igualNum(p.fila.tolerancia, p.nueva.tol);
    cambios.push({ tipo: igual ? 'igual' : 'cambia', fila: p.fila, nueva: p.nueva });
  }
  for (const f of libres) cambios.push({ tipo: f.mediciones > 0 ? 'conserva' : 'quita', fila: f });
  return cambios;
}

function calcularPlan(excelRefs, estado, planos) {
  const vistos = new Set();
  const items = [];
  for (const x of excelRefs) {
    let ref = estado.porBajo.get(bajo(x.codigo)) || null;
    if (!ref) ref = estado.porCompacto.get(compacto(x.codigo)) || null;
    if (ref) vistos.add(ref.id);
    const plano = buscarPlano(x, planos);
    const item = { codigo: x.codigo, refId: ref ? ref.id : null, codigoApp: ref ? ref.codigo_base : null, errores: x.errores, archivoExcel: x.archivo };
    if (x.errores.length) { item.accion = 'omitida'; items.push(item); continue; }

    item.planoRuta = plano && plano.ruta ? plano.ruta : null;
    item.planoAmbiguo = plano && plano.ambiguo ? plano.ambiguo : null;

    if (!ref) {
      item.accion = 'nueva';
      item.cotas = x.cotas.map(n => ({ tipo: 'nueva', nueva: n }));
      item.plano = item.planoRuta ? 'crear' : 'sin_plano';
    } else {
      item.cotas = planCotas(estado.cotasDe.get(ref.id) || [], x.cotas);
      const v = estado.versionDe.get(ref.id) || null;
      item.versionId = v ? v.id : null;
      item.rutaActual = v ? v.archivo_ruta : null;
      if (!item.planoRuta) item.plano = 'sin_plano';
      else if (!v) item.plano = 'crear';
      else if (path.resolve(String(v.archivo_ruta || '')) === path.resolve(item.planoRuta)) item.plano = 'igual';
      else if (!v.archivo_ruta || esCarpetaVieja(v.archivo_ruta) || !fs.existsSync(v.archivo_ruta)) item.plano = 'repuntar';
      else item.plano = 'conserva';
      const hayCambioCotas = item.cotas.some(c => c.tipo !== 'igual');
      item.accion = hayCambioCotas || ['crear', 'repuntar'].includes(item.plano) ? 'actualiza' : 'igual';
    }
    items.push(item);
  }
  // 05/12/2026 (pedido por Julio): referencias de la app que no están en el
  // Excel. Sus cotas no se tocan; solo se cambia el plano a la carpeta nueva
  // con las mismas reglas de arriba.
  const fueraRefs = estado.refs.filter(r => !vistos.has(r.id)).sort((a, b) => a.codigo_base.localeCompare(b.codigo_base));
  for (const ref of fueraRefs) {
    const v = estado.versionDe.get(ref.id) || null;
    const nombreActual = v && v.archivo_ruta ? path.win32.basename(String(v.archivo_ruta)).replace(/\.[^.]+$/, '') : '';
    const plano = buscarPlano({ codigo: ref.codigo_base, archivo: nombreActual }, planos);
    const item = {
      codigo: ref.codigo_base, refId: ref.id, codigoApp: ref.codigo_base, errores: [], archivoExcel: '',
      fueraExcel: true, cotas: [], versionId: v ? v.id : null, rutaActual: v ? v.archivo_ruta : null,
      planoRuta: plano && plano.ruta ? plano.ruta : null, planoAmbiguo: plano && plano.ambiguo ? plano.ambiguo : null,
    };
    if (!item.planoRuta) item.plano = 'sin_plano';
    else if (!v) item.plano = 'crear';
    else if (path.resolve(String(v.archivo_ruta || '')) === path.resolve(item.planoRuta)) item.plano = 'igual';
    else if (!v.archivo_ruta || esCarpetaVieja(v.archivo_ruta) || !fs.existsSync(v.archivo_ruta)) item.plano = 'repuntar';
    else item.plano = 'conserva';
    item.accion = ['crear', 'repuntar'].includes(item.plano) ? 'solo_plano' : 'igual';
    items.push(item);
  }
  const fuera = fueraRefs.map(r => r.codigo_base);
  return { items, fuera };
}

function resumir(plan, extra) {
  const cuenta = (f) => plan.items.filter(f).length;
  const cotas = { cambia: 0, nueva: 0, quita: 0, conserva: 0, igual: 0 };
  for (const it of plan.items) for (const c of it.cotas || []) cotas[c.tipo]++;
  const linea = (c) => c.cota + ' ' + fmt(c.est) + ' ±' + fmt(c.tol);
  const lineaFila = (f) => f.cota + ' ' + fmt(f.medida_estandar) + ' ±' + fmt(f.tolerancia);
  const detalle = plan.items.filter(it => it.accion !== 'igual').map(it => ({
    codigo: it.codigo,
    codigoApp: it.codigoApp,
    accion: it.accion,
    fueraExcel: !!it.fueraExcel,
    errores: it.errores,
    plano: it.plano,
    planoRuta: it.planoRuta,
    rutaActual: it.rutaActual || null,
    cotas: (it.cotas || []).filter(c => c.tipo !== 'igual').map(c => ({
      tipo: c.tipo,
      antes: c.fila ? lineaFila(c.fila) : null,
      despues: c.nueva ? linea(c.nueva) : null,
      mediciones: c.fila ? c.fila.mediciones : 0,
    })),
  }));
  return {
    ...extra,
    referencias: {
      enExcel: cuenta(i => !i.fueraExcel),
      iguales: cuenta(i => !i.fueraExcel && i.accion === 'igual'),
      actualizadas: cuenta(i => i.accion === 'actualiza'),
      nuevas: cuenta(i => i.accion === 'nueva'),
      omitidas: cuenta(i => i.accion === 'omitida'),
      fueraDelExcel: plan.fuera.length,
      fueraConPlanoNuevo: cuenta(i => i.accion === 'solo_plano'),
    },
    cotas,
    planos: {
      repuntados: cuenta(i => i.plano === 'repuntar'),
      creados: cuenta(i => i.plano === 'crear'),
      iguales: cuenta(i => i.plano === 'igual'),
      conservados: plan.items.filter(i => i.plano === 'conserva').map(i => ({ codigo: i.codigoApp, ruta: i.rutaActual, rutaExcel: i.planoRuta })),
      sinPlano: plan.items.filter(i => i.plano === 'sin_plano').map(i => ({ codigo: i.codigo, archivo: i.archivoExcel || (i.rutaActual ? path.win32.basename(String(i.rutaActual)) : ''), ambiguo: i.planoAmbiguo, fueraExcel: !!i.fueraExcel })),
    },
    fueraDelExcel: plan.fuera,
    // Referencias nuevas cuyo código trae espacios (ej. "Iny/Ref/1023 v",
    // "Iny/Rep/1070 - 50 07"): suelen ser un código cortado o escrito
    // distinto al de la app; se avisan para revisarlas antes de aplicar.
    codigosRaros: plan.items.filter(i => i.accion === 'nueva' && /\s/.test(i.codigo)).map(i => i.codigo),
    detalle,
  };
}

// ---------------------------------------------------------------- API
function limpiarPrevias() {
  const ahora = Date.now();
  for (const [id, p] of previas) if (ahora - p.creado > VIGENCIA_PREVIA_MS) previas.delete(id);
  while (previas.size > MAX_PREVIAS) previas.delete(previas.keys().next().value);
}

async function revisar({ buffer, nombreArchivo, usuarioId }) {
  const excel = await leerExcel(buffer);
  const planos = escanearPlanos();
  const estado = await leerEstadoBase();
  const plan = calcularPlan(excel.refs, estado, planos);
  limpiarPrevias();
  const id = crypto.randomBytes(12).toString('hex');
  previas.set(id, { usuarioId, creado: Date.now(), archivo: nombreArchivo, refs: excel.refs, hoja: excel.hoja });
  return {
    id,
    ...resumir(plan, {
      archivo: nombreArchivo,
      hoja: excel.hoja,
      carpetaPlanos: planos.base,
      pdfsEnCarpeta: planos.total,
      filasInvalidas: excel.invalidas,
    }),
  };
}

// usuario: { id, nombre }. data: el módulo data/metrologia (se recibe para
// reutilizar crearReferencia/crearVersion/crearCota/insertarSeguimiento).
async function aplicar({ id, usuario, data, enTransaccion }) {
  limpiarPrevias();
  const previa = previas.get(id);
  if (!previa || previa.usuarioId !== usuario.id) {
    const err = new Error('La vista previa ya no está disponible (vence a los 30 minutos). Vuelve a revisar el archivo.');
    err.status = 410;
    throw err;
  }
  const planos = escanearPlanos();
  const motivoBase = 'Actualización desde Excel (' + previa.archivo + ')';

  const resultado = await enTransaccion(async () => {
    const db = getDb();
    const estado = await leerEstadoBase();
    const plan = calcularPlan(previa.refs, estado, planos);
    const resumen = resumir(plan, { archivo: previa.archivo, hoja: previa.hoja, carpetaPlanos: planos.base, pdfsEnCarpeta: planos.total });

    for (const it of plan.items) {
      if (it.accion === 'igual' || it.accion === 'omitida') continue;
      const notas = [];
      let refId = it.refId;
      if (it.accion === 'nueva') {
        const r = await data.crearReferencia(it.codigo, usuario.id);
        refId = r.lastID;
        notas.push('Referencia creada');
      }
      for (const c of it.cotas) {
        const n = c.nueva;
        if (c.tipo === 'nueva') {
          await data.crearCota(refId, n.cota, n.est, n.tol, r6(n.est + n.tol), r6(n.est - n.tol));
          notas.push('nueva ' + n.cota + ' ' + fmt(n.est) + ' ±' + fmt(n.tol));
        } else if (c.tipo === 'cambia') {
          await data.actualizarCota(c.fila.id, n.cota, n.est, n.tol, r6(n.est + n.tol), r6(n.est - n.tol));
          notas.push(c.fila.cota + ' ' + fmt(c.fila.medida_estandar) + ' ±' + fmt(c.fila.tolerancia) + ' → ' + n.cota + ' ' + fmt(n.est) + ' ±' + fmt(n.tol));
        } else if (c.tipo === 'quita') {
          await db.run('DELETE FROM moldes_cotas WHERE id = ? AND NOT EXISTS (SELECT 1 FROM moldes_medidas_detalle m WHERE m.cota_id = ?)', [c.fila.id, c.fila.id]);
          notas.push('se quita ' + c.fila.cota + ' ' + fmt(c.fila.medida_estandar) + ' ±' + fmt(c.fila.tolerancia));
        }
      }
      if (it.plano === 'crear') {
        const res = await data.crearVersion(refId, 'V1', it.planoRuta, 'activa', usuario.id);
        if (data.retirarOtrasVersionesActivas) await data.retirarOtrasVersionesActivas(refId, res.lastID);
        notas.push('plano V1: ' + it.planoRuta);
      } else if (it.plano === 'repuntar') {
        await data.actualizarArchivoVersion(it.planoRuta, it.versionId);
        notas.push('plano: ' + (it.rutaActual || '(sin archivo)') + ' → ' + it.planoRuta);
      }
      let detalle = motivoBase + ': ' + notas.join('; ');
      if (detalle.length > 1900) detalle = detalle.slice(0, 1897) + '...';
      await data.insertarSeguimiento(refId, it.accion === 'nueva' ? 'creacion_excel' : 'actualizacion_excel', null, detalle, usuario.id);
    }

    const textoResumen = JSON.stringify({ referencias: resumen.referencias, cotas: resumen.cotas, planos: { repuntados: resumen.planos.repuntados, creados: resumen.planos.creados, sinPlano: resumen.planos.sinPlano.length, conservados: resumen.planos.conservados.length } });
    await db.run(
      'INSERT INTO metrologia_cargas (archivo, usuario_id, usuario_nombre, fecha, resumen) VALUES (?, ?, ?, ?, ?)',
      [previa.archivo, usuario.id, usuario.nombre || null, new Date().toISOString(), textoResumen]
    );
    return resumen;
  });

  previas.delete(id);
  return resultado;
}

module.exports = { revisar, aplicar, clavePlano, escanearPlanos, leerExcel };
