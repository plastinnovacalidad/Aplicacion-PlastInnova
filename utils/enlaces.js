// ======================== ENLACES POR ID (MIGRACIÓN #111) ========================
// 18/12/2026 (pedido por Julio, organización de la base, Fase 3): varias
// tablas guardaban solo el nombre de un usuario, de un área o de una
// referencia. Ahora guardan también su id (analista_id, area_id, autor_id,
// maestro_id...). El texto se queda tal cual (decidido por Julio: se borrará
// más adelante, cuando todas las pantallas lean el id).
//
// Este archivo tiene, en un solo lugar:
//   - qué columna de id se llena desde qué columna de texto (ENLACES);
//   - cómo se busca cada id a partir del texto (sin distinguir tildes,
//     mayúsculas ni espacios de más), con los alias que decidió Julio;
//   - completar(): llena los ids de UNA fila después de guardarla (lo usan
//     los módulos al crear o editar);
//   - completarTabla(): llena los ids vacíos de toda una tabla (lo usa la
//     MIGRACIÓN #111 en db/init.js).
// Un fallo aquí nunca debe tumbar el guardado: completar() solo avisa en
// consola.
const { getDb } = require('../db/connection');

const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .trim().replace(/\s+/g, ' ').toUpperCase();
const sinEspacios = (s) => norm(s).replace(/ /g, '');
// Igual que la clave de maestro_items (data/maestroItems.js, claveDe).
const claveReferencia = (s) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toUpperCase();

// Alias decididos por Julio (18/12/2026). Usuarios: texto -> usuario (login).
const ALIAS_USUARIOS = {
  'JULIO LOPEZ': 'JulioLopez',
  'ANDREA RODIGUEZ': 'AndreaR',
  'ANDEA RODRIGUEZ': 'AndreaR',
};
// Áreas: texto -> nombre del área en el catálogo (iso_areas).
const ALIAS_AREAS = {
  'INYECCION 1': 'Inyección',
  'INYECCION 2': 'Inyección',
  'CROMO': 'Cromado',
};
// Metas del Tablero de calidad: clave de la meta -> área del catálogo.
// 'general' no es un área.
const AREA_DE_META = {
  f1: 'Fábrica 1', f2: 'Fábrica 2', f3: 'Fábrica 3', f4: 'Fábrica 4',
  sup: 'Superficie', cab: 'Cableado', iny: 'Inyección', nac: 'Nacional', int: 'Internacional',
};

// Qué se enlaza: tabla -> { pk, campos: [[columna id, tipo, columna texto]] }.
// tipo: usuario | area | maestro | meta.
const ENLACES = {
  iso_muestreos: { pk: 'id_muestreo', campos: [['analista_id', 'usuario', 'analista'], ['area_id', 'area', 'area']] },
  moldes_inspecciones: { pk: 'id', campos: [['responsable_id', 'usuario', 'responsable']] },
  valores_muestreo_lotes: { pk: 'id_lote', campos: [['creado_por_id', 'usuario', 'creado_por'], ['maestro_id', 'maestro', 'referencia']] },
  snc_acciones: { pk: 'id', campos: [['autor_id', 'usuario', 'autor_nombre'], ['area_id', 'area', 'area_nombre']] },
  snc_ideas: { pk: 'id', campos: [['autor_id', 'usuario', 'autor_nombre']] },
  snc_soluciones: { pk: 'id', campos: [['autor_id', 'usuario', 'autor_nombre']] },
  garantias: { pk: 'id', campos: [['aprobado_por_id', 'usuario', 'quien_aprobo_rechazo']] },
  caja_roja_registros: { pk: 'id', campos: [['area_id', 'area', 'area']] },
  formatos_registros: { pk: 'id', campos: [['area_id', 'area', 'area']] },
  iso_lotes: { pk: 'id_lote', campos: [['maestro_id', 'maestro', 'referencia']] },
  recomendaciones: { pk: 'id', campos: [['maestro_id', 'maestro', 'referencia']] },
  inspecciones_hallazgos: { pk: 'id', campos: [['maestro_id', 'maestro', 'referencia']] },
  tablero_calidad_prefijos: { pk: 'prefijo', campos: [['area_id', 'area', 'area']] },
  tablero_calidad_metas: { pk: 'clave', campos: [['area_id', 'meta', 'clave']] },
};
// A qué tabla apunta cada tipo de id.
const TABLA_DE_TIPO = { usuario: 'usuarios', area: 'iso_areas', maestro: 'maestro_items', meta: 'iso_areas' };

async function usuarioId(texto, db = getDb()) {
  const t = norm(texto);
  if (!t) return null;
  const usuarios = await db.all('SELECT id, nombre, usuario FROM usuarios');
  const alias = ALIAS_USUARIOS[t];
  if (alias) {
    const u = usuarios.find(x => norm(x.usuario) === norm(alias));
    if (u) return u.id;
  }
  const exacto = usuarios.find(x => norm(x.nombre) === t || norm(x.usuario) === t);
  if (exacto) return exacto.id;
  const se = sinEspacios(texto);
  const pegado = usuarios.filter(x => sinEspacios(x.nombre) === se || sinEspacios(x.usuario) === se);
  return pegado.length === 1 ? pegado[0].id : null;
}

// Incluye las áreas inactivas (las del Tablero se crearon inactivas).
async function areaId(texto, db = getDb()) {
  const t = norm(texto);
  if (!t) return null;
  const areas = await db.all('SELECT id, nombre FROM iso_areas');
  const buscado = norm(ALIAS_AREAS[t] || texto);
  const exacta = areas.find(a => norm(a.nombre) === buscado);
  if (exacta) return exacta.id;
  // "Fábrica 1" -> "Fabrica 1 (Stops/Aros)": se compara sin lo que va entre paréntesis.
  const base = (n) => norm(n).replace(/\s*\(.*\)\s*$/, '');
  const porBase = areas.filter(a => base(a.nombre) === buscado);
  return porBase.length === 1 ? porBase[0].id : null;
}

async function maestroId(referencia, db = getDb()) {
  const clave = claveReferencia(referencia);
  if (!clave) return null;
  const f = await db.get('SELECT id FROM maestro_items WHERE clave = ?', [clave]);
  return f ? f.id : null;
}

async function areaDeMeta(clave, db = getDb()) {
  const nombre = AREA_DE_META[String(clave || '').trim().toLowerCase()];
  return nombre ? areaId(nombre, db) : null;
}

const BUSCAR = { usuario: usuarioId, area: areaId, maestro: maestroId, meta: areaDeMeta };

// Llena los ids de una fila ya guardada (al crear o editar). Recalcula
// siempre, así una edición del texto también cambia el id.
async function completar(tabla, pkValor, db = getDb()) {
  if (pkValor == null) return;
  if (ENLACES_LOTE[tabla]) await completarLote(tabla, pkValor, db); // MIGRACIÓN #114
  const def = ENLACES[tabla];
  if (!def) return;
  try {
    const fila = await db.get(`SELECT ${def.campos.map(c => c[2]).join(', ')} FROM ${tabla} WHERE ${def.pk} = ?`, [pkValor]);
    if (!fila) return;
    const sets = [], valores = [];
    for (const [colId, tipo, colTexto] of def.campos) {
      sets.push(`${colId} = ?`);
      valores.push(await BUSCAR[tipo](fila[colTexto], db));
    }
    await db.run(`UPDATE ${tabla} SET ${sets.join(', ')} WHERE ${def.pk} = ?`, [...valores, pkValor]);
  } catch (e) {
    console.error(`⚠️ No se pudieron llenar los ids de ${tabla} (${pkValor}):`, e.message);
  }
}

// Llena los ids vacíos de toda la tabla (MIGRACIÓN #111). prefijo = 'calidad.'
// en SQL Server. Devuelve { columna: { enlazadas, sinEnlace } }.
async function completarTabla(tabla, db, prefijo = '') {
  const def = ENLACES[tabla];
  const res = {};
  for (const [colId, tipo, colTexto] of def.campos) {
    const valores = await db.all(`SELECT ${colTexto} AS v, COUNT(*) AS n FROM ${prefijo}${tabla}
      WHERE ${colId} IS NULL AND ${colTexto} IS NOT NULL GROUP BY ${colTexto}`);
    let enlazadas = 0, sinEnlace = 0;
    for (const { v, n } of valores) {
      if (String(v).trim() === '') continue;
      const id = await BUSCAR[tipo](v, db);
      if (id == null) { sinEnlace += Number(n); continue; }
      await db.run(`UPDATE ${prefijo}${tabla} SET ${colId} = ? WHERE ${colTexto} = ? AND ${colId} IS NULL`, [id, v]);
      enlazadas += Number(n);
    }
    res[colId] = { enlazadas, sinEnlace };
  }
  return res;
}

// ======================== LOTES (MIGRACIÓN #114) ========================
// 19/12/2026 (organización de la base, Fase 4, decidido por Julio): los
// módulos que guardan un lote de producción guardan también su lote_id
// (tabla produccion_lotes, que se llena con los libros de producción; ver
// utils/lotesBase.js). El texto escrito no cambia.
//   - Si el texto es un lote completo (C1030001468) se enlaza tal cual.
//   - En Caja roja y Liberaciones suelen escribir solo el consecutivo
//     ("1468"): se busca el lote de producción de ESA referencia que termina
//     en ese consecutivo, y se enlaza solo si hay uno único.
//   - Si no está en producción queda sin lote_id (solo texto) y se vuelve a
//     buscar cada vez que se actualiza la tabla de lotes (completarLotes).
// Metrología no se enlaza: su "lote" (085-4) no es el lote de producción.
const ENLACES_LOTE = {
  iso_lotes: { pk: 'id_lote', texto: 'id_lote' },
  valores_muestreo_lotes: { pk: 'id_lote', texto: 'id_lote' },
  caja_roja_registros: { pk: 'id', texto: 'lote', referencia: 'referencia' },
  liberaciones_productos: { pk: 'id', texto: 'lote', referencia: 'referencia' },
  garantias: { pk: 'id', texto: 'lote_fecha' },
  snc: { pk: 'id', texto: 'lote' },
  novedades: { pk: 'id', texto: 'lote' },
};
// Lote de producción completo: letra + 10 dígitos (C1030001468).
const LOTE_COMPLETO = /^[A-Z]\d{10}$/;

async function loteId(texto, db = getDb(), referencia = null) {
  const k = claveReferencia(texto);
  if (!k) return null;
  const f = await db.get('SELECT id FROM produccion_lotes WHERE lote = ?', [k]);
  if (f) return f.id;
  const ref = claveReferencia(referencia);
  if (!ref || !/^\d{1,6}$/.test(k)) return null;
  const consecutivo = k.padStart(6, '0');
  const candidatos = await db.all(
    `SELECT DISTINCT l.id, l.lote FROM produccion_lotes l
     JOIN produccion_lotes_registros r ON r.lote_id = l.id
     WHERE r.referencia = ? AND l.lote LIKE ?`, [ref, '_____' + consecutivo]);
  const validos = candidatos.filter(c => LOTE_COMPLETO.test(c.lote));
  return validos.length === 1 ? validos[0].id : null;
}

// lote_id de UNA fila ya guardada (al crear o editar). Recalcula siempre.
async function completarLote(tabla, pkValor, db = getDb()) {
  const dl = ENLACES_LOTE[tabla];
  if (!dl || pkValor == null) return;
  try {
    const fila = await db.get(
      `SELECT ${dl.texto} AS t${dl.referencia ? `, ${dl.referencia} AS r` : ''} FROM ${tabla} WHERE ${dl.pk} = ?`, [pkValor]);
    if (!fila) return;
    const id = await loteId(fila.t, db, fila.r);
    await db.run(`UPDATE ${tabla} SET lote_id = ? WHERE ${dl.pk} = ?`, [id, pkValor]);
  } catch (e) {
    console.error(`⚠️ No se pudo llenar el lote_id de ${tabla} (${pkValor}):`, e.message);
  }
}

// Llena los lote_id vacíos de todas las tablas (MIGRACIÓN #114 y después de
// cada actualización de la tabla de lotes). prefijo = 'calidad.' en SQL
// Server. Devuelve { tabla: { enlazadas, sinEnlace } }.
async function completarLotes(db = getDb(), prefijo = '') {
  const res = {};
  for (const [tabla, dl] of Object.entries(ENLACES_LOTE)) {
    const grupo = dl.referencia ? `${dl.texto}, ${dl.referencia}` : dl.texto;
    const valores = await db.all(
      `SELECT ${dl.texto} AS t${dl.referencia ? `, ${dl.referencia} AS r` : ''}, COUNT(*) AS n FROM ${prefijo}${tabla}
       WHERE lote_id IS NULL AND ${dl.texto} IS NOT NULL GROUP BY ${grupo}`);
    let enlazadas = 0, sinEnlace = 0;
    for (const v of valores) {
      if (String(v.t).trim() === '') continue;
      const id = await loteId(v.t, db, v.r);
      if (id == null) { sinEnlace += Number(v.n); continue; }
      if (dl.referencia) {
        await db.run(`UPDATE ${prefijo}${tabla} SET lote_id = ? WHERE lote_id IS NULL AND ${dl.texto} = ?
          AND (${dl.referencia} = ? OR (${dl.referencia} IS NULL AND ? IS NULL))`, [id, v.t, v.r, v.r]);
      } else {
        await db.run(`UPDATE ${prefijo}${tabla} SET lote_id = ? WHERE lote_id IS NULL AND ${dl.texto} = ?`, [id, v.t]);
      }
      enlazadas += Number(v.n);
    }
    res[tabla] = { enlazadas, sinEnlace };
  }
  return res;
}

// ======================== CATÁLOGO DE DEFECTOS ↔ PREFIJOS (MIGRACIÓN #116) ========================
// 19/12/2026 (organización de la base, punto 2, decidido por Julio): cada
// defecto del catálogo (iso_tipificacion_defectos) guarda su prefijo (las
// letras del código: PT16 -> PT, TR1 -> TR) y el área origen de ese prefijo
// según la tabla del Tablero de calidad (tablero_calidad_prefijos.area_id).
// Igual que el Tablero, el prefijo se compara COMPLETO (TR no es T). Si el
// prefijo no está en la tabla, o es "=DETECTA" (mala manipulación), el
// defecto queda sin área. El texto "area" del catálogo no cambia (lo usan
// Garantías y Muestreos). Se recalcula al crear o editar un defecto y al
// guardar la tabla de prefijos.
const letrasDeCodigo = (codigo) => {
  const m = String(codigo == null ? '' : codigo).trim().match(/^[A-Za-zÑñ]+/);
  return m ? m[0].toUpperCase() : null;
};
async function completarDefectos(db = getDb(), prefijo = '') {
  const prefijos = new Map((await db.all(`SELECT prefijo, area_id FROM ${prefijo}tablero_calidad_prefijos`))
    .map(r => [String(r.prefijo).toUpperCase(), r.area_id == null ? null : Number(r.area_id)]));
  const defectos = await db.all(`SELECT id, codigo, prefijo, area_id FROM ${prefijo}iso_tipificacion_defectos`);
  let cambiados = 0, sinArea = 0;
  for (const d of defectos) {
    const letras = letrasDeCodigo(d.codigo);
    const areaId = letras && prefijos.has(letras) ? prefijos.get(letras) : null;
    if (areaId == null) sinArea++;
    if ((d.prefijo || null) === letras && (d.area_id == null ? null : Number(d.area_id)) === areaId) continue;
    await db.run(`UPDATE ${prefijo}iso_tipificacion_defectos SET prefijo = ?, area_id = ? WHERE id = ?`, [letras, areaId, d.id]);
    cambiados++;
  }
  return { cambiados, sinArea, total: defectos.length };
}

module.exports = { ENLACES, ENLACES_LOTE, completarDefectos, letrasDeCodigo, TABLA_DE_TIPO, AREA_DE_META, usuarioId, areaId, maestroId, areaDeMeta, loteId, completar, completarLote, completarTabla, completarLotes, norm };
