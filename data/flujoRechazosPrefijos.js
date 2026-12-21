const { getDb, enTransaccion } = require('../db/connection');
const { ahoraISO } = require('../utils/fechas');
const { registrarCambio } = require('./auditoria');
const { completar: completarIds, completarDefectos } = require('../utils/enlaces'); // MIGRACIÓN #111 y #116
const { PREFIJOS_POR_DEFECTO, UMBRAL_OTROS_POR_DEFECTO, ES_DETECTA } = require('../utils/flujoRechazos');

// ======================== PREFIJOS DEL MAPA DE FLUJO DE RECHAZOS ========================
// 14/12/2026 (pedido por Julio, MIGRACIÓN #96): tabla editable de prefijos
// del código del motivo -> área origen (y su color), y el umbral de "Otros"
// (MIGRACIÓN #110: fila 'flujo_umbral_otros' de tablero_calidad_metas;
// antes en la tabla tablero_calidad_ajustes, que se borró). Se edita en el
// Tablero de calidad con 'tablero_calidad.prefijos'; cada cambio queda en la
// auditoría. Área "=DETECTA" = es del área que lo detectó (mala manipulación).

const CLAVE_UMBRAL = 'flujo_umbral_otros';

async function listar() {
  const db = getDb();
  let filas = [];
  try {
    filas = await db.all('SELECT prefijo, area, color FROM tablero_calidad_prefijos ORDER BY prefijo');
  } catch (e) {
    // Si la MIGRACIÓN #96 no alcanzó a correr, se usa la tabla por defecto.
    return { prefijos: PREFIJOS_POR_DEFECTO, umbral: UMBRAL_OTROS_POR_DEFECTO, actualizado: null };
  }
  const aj = await db.get(`SELECT meta AS valor, actualizado_en, actualizado_por FROM tablero_calidad_metas WHERE clave = '${CLAVE_UMBRAL}'`).catch(() => null);
  const umbral = aj && aj.valor != null && Number.isFinite(Number(aj.valor)) ? Number(aj.valor) : UMBRAL_OTROS_POR_DEFECTO;
  return { prefijos: filas.length ? filas : PREFIJOS_POR_DEFECTO, umbral, actualizado: aj && aj.actualizado_en ? { en: aj.actualizado_en, por: aj.actualizado_por } : null };
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
function limpiar(lista) {
  if (!Array.isArray(lista) || !lista.length) { const e = new Error('La tabla de prefijos no puede quedar vacía.'); e.status = 400; throw e; }
  if (lista.length > 200) { const e = new Error('Son demasiados prefijos (máximo 200).'); e.status = 400; throw e; }
  const vistos = new Set();
  return lista.map((p, i) => {
    const prefijo = String(p && p.prefijo || '').trim().toUpperCase();
    const area = String(p && p.area || '').trim().replace(/\s+/g, ' ');
    const color = String(p && p.color || '').trim();
    if (!/^[A-ZÑ]{1,6}$/.test(prefijo)) { const e = new Error(`Fila ${i + 1}: el prefijo debe tener solo letras (de 1 a 6).`); e.status = 400; throw e; }
    if (vistos.has(prefijo)) { const e = new Error(`El prefijo ${prefijo} está repetido.`); e.status = 400; throw e; }
    vistos.add(prefijo);
    if (!area || area.length > 60) { const e = new Error(`Prefijo ${prefijo}: escribe el área origen (máximo 60 caracteres).`); e.status = 400; throw e; }
    if (!COLOR.test(color)) { const e = new Error(`Prefijo ${prefijo}: el color debe ser como #2a6fd6.`); e.status = 400; throw e; }
    return { prefijo, area: area === ES_DETECTA ? ES_DETECTA : area, color: color.toLowerCase() };
  });
}

async function guardar(lista, umbral, usuario) {
  const nuevos = limpiar(lista);
  const u = Number(umbral);
  if (!Number.isInteger(u) || u < 0 || u > 100000) { const e = new Error('El umbral de "Otros" debe ser un número entero entre 0 y 100.000.'); e.status = 400; throw e; }
  const antes = await listar();
  const ahora = ahoraISO();
  const quien = (usuario && usuario.nombre) || null;
  await enTransaccion(async (db) => {
    await db.run('DELETE FROM tablero_calidad_prefijos');
    for (const p of nuevos) {
      // MIGRACIÓN #111: area_id = área del catálogo con ese nombre (si no
      // existe, queda sin enlace).
      await db.run('INSERT INTO tablero_calidad_prefijos (prefijo, area, color, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?, ?)', [p.prefijo, p.area, p.color, ahora, quien]);
      await completarIds('tablero_calidad_prefijos', p.prefijo, db);
    }
    // MIGRACIÓN #116: el catálogo de defectos toma el área de su prefijo.
    try { await completarDefectos(db); } catch (e) { console.error('⚠️ No se pudo recalcular el área de los defectos:', e.message); }
    const ya = await db.get('SELECT clave FROM tablero_calidad_metas WHERE clave = ?', [CLAVE_UMBRAL]);
    if (ya) await db.run('UPDATE tablero_calidad_metas SET meta = ?, actualizado_en = ?, actualizado_por = ? WHERE clave = ?', [u, ahora, quien, CLAVE_UMBRAL]);
    else await db.run('INSERT INTO tablero_calidad_metas (clave, meta, actualizado_en, actualizado_por) VALUES (?, ?, ?, ?)', [CLAVE_UMBRAL, u, ahora, quien]);
  });
  // Auditoría: qué cambió.
  const txt = (p) => `${p.prefijo}=${p.area === ES_DETECTA ? 'área que detecta' : p.area}`;
  const viejo = new Map(antes.prefijos.map(p => [String(p.prefijo).toUpperCase(), p]));
  const cambios = [];
  for (const p of nuevos) {
    const v = viejo.get(p.prefijo);
    if (!v) cambios.push(`nuevo ${txt(p)}`);
    else if (v.area !== p.area || String(v.color).toLowerCase() !== p.color) cambios.push(`${p.prefijo}: ${v.area === ES_DETECTA ? 'área que detecta' : v.area} → ${p.area === ES_DETECTA ? 'área que detecta' : p.area}${String(v.color).toLowerCase() !== p.color ? ` (color ${p.color})` : ''}`);
    viejo.delete(p.prefijo);
  }
  for (const v of viejo.values()) cambios.push(`quitado ${txt(v)}`);
  if (antes.umbral !== u) cambios.push(`umbral de "Otros" ${antes.umbral} → ${u}`);
  if (cambios.length) {
    await registrarCambio({ modulo: 'Tablero de calidad', entidad: 'tablero_calidad_prefijos', entidadId: null, accion: 'Edición',
      detalle: 'Prefijos del flujo de rechazos: ' + cambios.join('; ').slice(0, 1800), usuarioId: usuario ? usuario.id : null, usuarioNombre: quien });
  }
  return { cambios: cambios.length, ...(await listar()) };
}

module.exports = { listar, guardar };
