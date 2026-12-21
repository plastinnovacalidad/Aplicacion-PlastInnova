const { getDb, enTransaccion } = require('../db/connection');
const { completar: completarIds } = require('../utils/enlaces'); // MIGRACIÓN #114: lote_id

// ======================== NOVEDADES DE PLANTA (MIGRACIÓN #68) ========================
// Hallazgos de la ronda diaria de Calidad (pedido por Julio, 30/11/2026):
// se reportan rápido con foto, se comparten por WhatsApp al chat que uno
// elija (desde el celular, no por el bot) y se siguen en la app:
// Abierta -> Corregida -> Verificada. Ver routes/novedades.js.

// 30/11/2026 (pedido por Julio): solo dos tipos, Máquina o Proceso.
const TIPOS = ['Máquina', 'Proceso'];
// Prioridad por color (pedido por Julio, 30/11/2026): código guardado ->
// cuándo hay que corregir. El color es el punto de la tarjeta y del mensaje.
const PRIORIDADES = { Rojo: 'Corregir ya', Amarillo: 'Corregir hoy', Verde: 'Corregir esta semana' };
const ESTADOS = ['Abierta', 'Corregida', 'Verificada'];
const MOMENTOS_FOTO = ['antes', 'despues'];

const ahora = () => new Date().toISOString();
// Fecha y hora locales del servidor (Colombia).
function fechaHoraLocal() {
  const d = new Date();
  return {
    fecha: d.toLocaleDateString('sv-SE'),
    hora: d.toTimeString().slice(0, 8),
  };
}

// Mismo catálogo de áreas que Liberación, ISO 2859 y SNC (iso_areas).
function listarAreasActivas() {
  return getDb().all("SELECT id, nombre FROM iso_areas WHERE estado = 'Activo' ORDER BY nombre");
}
function buscarArea(id) {
  return getDb().get("SELECT id, nombre FROM iso_areas WHERE id = ? AND estado = 'Activo'", [id]);
}

async function registrarEvento(db, novedadId, accion, detalle, usuario) {
  await db.run(
    'INSERT INTO novedades_eventos (novedad_id, accion, detalle, usuario_id, usuario_nombre, fecha) VALUES (?, ?, ?, ?, ?, ?)',
    [novedadId, accion, detalle || null, usuario ? usuario.id : null, usuario ? usuario.nombre : null, ahora()]
  );
}

// Campos que llena el formulario. 01/12/2026 (MIGRACIÓN #71, pedido por
// Julio a partir de los mensajes de Andrea en el grupo): referencia (de la
// tabla única), lote y cantidades (solo si se marcan sus casillas), defecto
// (catálogo de defectos o texto libre) y qué se hizo de inmediato.
const CAMPOS = ['area_id', 'area_nombre', 'lugar', 'tipo', 'descripcion', 'prioridad', 'responsable',
  'referencia', 'descripcion_referencia', 'maestro_id', 'lote', 'cantidad_producida', 'cantidad_no_conforme',
  'defecto_codigo', 'defecto_descripcion', 'accion_inmediata'];
const valoresDe = (datos) => CAMPOS.map(c => (datos[c] === undefined ? null : datos[c]));

async function crearNovedad(datos, usuario) {
  return enTransaccion(async (db) => {
    const { fecha, hora } = fechaHoraLocal();
    const r = await db.run(
      `INSERT INTO novedades (fecha, hora, ${CAMPOS.join(', ')},
         estado, reportado_por, reportado_por_nombre, reportado_por_rol, creado_en, actualizado_en, eliminado)
       VALUES (?, ?, ${CAMPOS.map(() => '?').join(', ')}, 'Abierta', ?, ?, ?, ?, ?, 0)`,
      [fecha, hora, ...valoresDe(datos), usuario.id, usuario.nombre, usuario.rol_id == null ? null : Number(usuario.rol_id), ahora(), ahora()]
    );
    await completarIds('novedades', r.lastID, db);
    await registrarEvento(db, r.lastID, 'Reportada', null, usuario);
    return r.lastID;
  });
}

async function actualizarNovedad(id, datos, usuario) {
  return enTransaccion(async (db) => {
    await db.run(
      `UPDATE novedades SET ${CAMPOS.map(c => `${c} = ?`).join(', ')}, actualizado_en = ? WHERE id = ? AND eliminado = 0`,
      [...valoresDe(datos), ahora(), id]
    );
    await completarIds('novedades', id, db);
    await registrarEvento(db, id, 'Editada', datos.cambios || null, usuario);
  });
}

async function cambiarEstado(id, nuevo, usuario, nota) {
  return enTransaccion(async (db) => {
    const t = ahora();
    if (nuevo === 'Corregida') {
      await db.run(
        `UPDATE novedades SET estado = 'Corregida', corregido_en = ?, corregido_por = ?, corregido_por_nombre = ?, nota_correccion = ?, actualizado_en = ?
         WHERE id = ? AND eliminado = 0`,
        [t, usuario.id, usuario.nombre, nota || null, t, id]
      );
      await registrarEvento(db, id, 'Corregida', nota, usuario);
    } else if (nuevo === 'Verificada') {
      await db.run(
        `UPDATE novedades SET estado = 'Verificada', verificado_en = ?, verificado_por = ?, verificado_por_nombre = ?, actualizado_en = ?
         WHERE id = ? AND eliminado = 0`,
        [t, usuario.id, usuario.nombre, t, id]
      );
      await registrarEvento(db, id, 'Verificada', nota, usuario);
    } else if (nuevo === 'Abierta') {
      await db.run(
        // Al reabrir se limpia la corrección anterior (queda en el historial)
        // para que la próxima corrección se registre de cero.
        `UPDATE novedades SET estado = 'Abierta', verificado_en = NULL, verificado_por = NULL, verificado_por_nombre = NULL,
           corregido_en = NULL, corregido_por = NULL, corregido_por_nombre = NULL, nota_correccion = NULL,
           veces_reabierta = COALESCE(veces_reabierta, 0) + 1, actualizado_en = ? WHERE id = ? AND eliminado = 0`,
        [t, id]
      );
      await registrarEvento(db, id, 'Reabierta', nota, usuario);
    }
  });
}

async function eliminarNovedad(id, usuario) {
  const t = ahora();
  await getDb().run(
    'UPDATE novedades SET eliminado = 1, eliminado_por = ?, eliminado_por_nombre = ?, eliminado_en = ? WHERE id = ? AND eliminado = 0',
    [usuario.id, usuario.nombre, t, id]
  );
}

// MIGRACIÓN #75: nombre de la imagen de la novedad en 8.No conformidades.
function guardarImagen(id, imgNombre) {
  return getDb().run('UPDATE novedades SET img_nombre = ? WHERE id = ? AND eliminado = 0', [imgNombre, id]);
}

function buscarNovedad(id) {
  return getDb().get('SELECT * FROM novedades WHERE id = ? AND eliminado = 0', [id]);
}

async function obtenerCompleta(id, alcance) {
  const db = getDb();
  const n = await db.get('SELECT * FROM novedades WHERE id = ? AND eliminado = 0', [id]);
  if (!n) return null;
  n.fotos = await db.all(
    'SELECT id, momento, creado_en, creado_por_nombre FROM novedades_fotos WHERE novedad_id = ? AND eliminado = 0 ORDER BY momento, id',
    [id]
  );
  n.eventos = await db.all('SELECT accion, detalle, usuario_nombre, fecha FROM novedades_eventos WHERE novedad_id = ? ORDER BY id', [id]);
  n.repeticion = (await calcularRepeticiones([n], alcance)).get(n.id) || 0;
  if (n.snc_id) {
    const s = await db.get('SELECT id, consecutivo FROM snc WHERE id = ? AND eliminado = 0', [n.snc_id]);
    n.snc_consecutivo = s ? s.consecutivo : null;
    if (!s) n.snc_id = null;
  }
  return n;
}

// "Se repite" (MIGRACIÓN #71): cuántas novedades anteriores, en los
// DIAS_REPETICION días antes, tienen la misma referencia y el mismo defecto
// (por código del catálogo, o por el texto si se escribió a mano).
const DIAS_REPETICION = 30;
const claveDefecto = (n) => (n.defecto_codigo ? 'C:' + String(n.defecto_codigo).toUpperCase() : 'T:' + String(n.defecto_descripcion || '').trim().toLowerCase());
function restarDias(fecha, dias) {
  const [a, m, d] = String(fecha).split('-').map(Number);
  const f = new Date(a, m - 1, d - dias);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}
async function calcularRepeticiones(filas, alcance) {
  const res = new Map();
  const conRef = filas.filter(n => n.referencia);
  if (!conRef.length) return res;
  const refs = [...new Set(conRef.map(n => n.referencia))];
  const desde = restarDias(conRef.map(n => n.fecha).sort()[0], DIAS_REPETICION);
  const cond = ['eliminado = 0', 'fecha >= ?', `referencia IN (${refs.map(() => '?').join(',')})`];
  const p = [desde, ...refs];
  agregarAlcance(cond, p, alcance, '');
  const otras = await getDb().all(
    `SELECT id, fecha, referencia, defecto_codigo, defecto_descripcion FROM novedades
     WHERE ${cond.join(' AND ')}`, p);
  for (const n of conRef) {
    const limite = restarDias(n.fecha, DIAS_REPETICION);
    const k = claveDefecto(n);
    const antes = otras.filter(o => o.id < n.id && o.referencia === n.referencia && o.fecha >= limite && o.fecha <= n.fecha && claveDefecto(o) === k).length;
    if (antes) res.set(n.id, antes);
  }
  return res;
}

// Enlace con la SNC creada desde la novedad ("Pasar a SNC").
function vincularSnc(id, sncId, usuario) {
  return enTransaccion(async (db) => {
    await db.run('UPDATE novedades SET snc_id = ?, actualizado_en = ? WHERE id = ? AND eliminado = 0', [sncId, ahora(), id]);
    const s = await db.get('SELECT consecutivo FROM snc WHERE id = ?', [sncId]);
    await registrarEvento(db, id, 'Pasó a SNC', s ? s.consecutivo : null, usuario);
  });
}

function fotosDeNovedad(id, momento) {
  return getDb().all('SELECT id, archivo, nombre_original FROM novedades_fotos WHERE novedad_id = ? AND momento = ? AND eliminado = 0 ORDER BY id', [id, momento]);
}

// MIGRACIÓN #100 (16/12/2026, pedido por Julio): Novedades de planta se ven
// por rol. Cada persona ve las que reportó y las de quienes comparten su rol
// (reportado_por_rol se guarda al crear, con el rol de quien reporta). El
// permiso 'novedades.ver_todas' sigue mostrando todas. El alcance que llega
// desde las rutas es { rolId, usuarioId } o null (ve todas).
function agregarAlcance(cond, p, alcance, alias) {
  if (!alcance) return;
  const pre = alias ? `${alias}.` : '';
  if (alcance.rolId == null) {
    // Sin rol no se juntan con otros: solo las propias.
    cond.push(`${pre}reportado_por = ?`);
    p.push(alcance.usuarioId);
    return;
  }
  cond.push(`(${pre}reportado_por_rol = ? OR ${pre}reportado_por = ?)`);
  p.push(alcance.rolId, alcance.usuarioId);
}

function puedeVerNovedad(n, u, verTodas) {
  if (!n) return false;
  if (verTodas) return true;
  if (!u) return false;
  if (Number(n.reportado_por) === Number(u.id)) return true;
  return u.rol_id != null && n.reportado_por_rol != null && Number(n.reportado_por_rol) === Number(u.rol_id);
}

async function listarNovedades(f = {}) {
  const cond = ['n.eliminado = 0'];
  const p = [];
  // MIGRACIÓN #100: sin 'Ver todas', las propias y las de su mismo rol.
  agregarAlcance(cond, p, f.alcance, 'n');
  if (f.estado) { cond.push('n.estado = ?'); p.push(f.estado); }
  if (f.areaId) { cond.push('n.area_id = ?'); p.push(f.areaId); }
  if (f.tipo) { cond.push('n.tipo = ?'); p.push(f.tipo); }
  if (f.desde) { cond.push('n.fecha >= ?'); p.push(f.desde); }
  if (f.hasta) { cond.push('n.fecha <= ?'); p.push(f.hasta); }
  // 02/12/2026: filtros exactos que manda la pestaña Análisis al tocar un
  // problema o una referencia del top (misma clave que usa estadisticas()).
  if (f.referencia) { cond.push('UPPER(TRIM(n.referencia)) = ?'); p.push(claveTexto(f.referencia)); }
  if (f.defectoCodigo) { cond.push('n.defecto_codigo = ?'); p.push(f.defectoCodigo); }
  if (f.defectoTexto) { cond.push("(n.defecto_codigo IS NULL OR n.defecto_codigo = '') AND UPPER(TRIM(n.defecto_descripcion)) = ?"); p.push(claveTexto(f.defectoTexto)); }
  if (f.q) {
    cond.push('(n.descripcion LIKE ? OR n.lugar LIKE ? OR n.responsable LIKE ? OR n.reportado_por_nombre LIKE ? OR n.referencia LIKE ? OR n.lote LIKE ? OR n.defecto_descripcion LIKE ? OR CAST(n.id AS VARCHAR(20)) = ?)');
    for (let i = 0; i < 7; i++) p.push(`%${f.q}%`);
    p.push(f.q.replace(/^#/, ''));
  }
  const filas = await getDb().all(
    `SELECT n.id, n.fecha, n.hora, n.area_id, n.area_nombre, n.lugar, n.tipo, n.descripcion, n.prioridad, n.responsable, n.estado,
            n.reportado_por, n.reportado_por_nombre, n.creado_en, n.corregido_en, n.corregido_por_nombre, n.verificado_en, n.verificado_por_nombre,
            n.referencia, n.lote, n.cantidad_producida, n.cantidad_no_conforme, n.defecto_codigo, n.defecto_descripcion, n.snc_id
     FROM novedades n
     WHERE ${cond.join(' AND ')}
     ORDER BY n.id DESC
     LIMIT 500`, p);
  if (!filas.length) return filas;
  // Primera foto de "antes" y de "después" de cada novedad, para la miniatura.
  const ids = filas.map(n => n.id);
  const fotos = await getDb().all(
    `SELECT novedad_id, momento, MIN(id) AS foto_id, COUNT(*) AS total FROM novedades_fotos
     WHERE eliminado = 0 AND novedad_id IN (${ids.map(() => '?').join(',')})
     GROUP BY novedad_id, momento`, ids);
  const mapa = new Map();
  fotos.forEach(f => {
    const x = mapa.get(f.novedad_id) || {};
    x[f.momento] = { id: f.foto_id, total: Number(f.total) };
    mapa.set(f.novedad_id, x);
  });
  const repeticiones = await calcularRepeticiones(filas, f.alcance);
  return filas.map(n => ({ ...n, fotos: mapa.get(n.id) || {}, repeticion: repeticiones.get(n.id) || 0 }));
}

// ---------------------------------------------------------------- Análisis (02/12/2026)
// Pedido por Julio: qué fábricas/áreas presentan más novedades y, dentro,
// los problemas (defectos) y referencias que más se repiten. Solo lectura.
// Se agrupa en JS (pocas filas por período) para que sirva igual con SQL
// Server. La clave de texto usa mayúsculas solo de la A a la Z, como UPPER
// de SQLite, para que el filtro de la lista encuentre lo mismo.
function claveTexto(t) {
  return String(t == null ? '' : t).trim().replace(/[a-z]+/g, (m) => m.toUpperCase());
}

async function estadisticas(f = {}) {
  const cond = ['eliminado = 0'];
  const p = [];
  // MIGRACIÓN #100: sin 'Ver todas', las propias y las de su mismo rol.
  agregarAlcance(cond, p, f.alcance, '');
  if (f.desde) { cond.push('fecha >= ?'); p.push(f.desde); }
  if (f.hasta) { cond.push('fecha <= ?'); p.push(f.hasta); }
  if (f.tipo) { cond.push('tipo = ?'); p.push(f.tipo); }
  const filas = await getDb().all(
    `SELECT id, area_id, area_nombre, estado, referencia, defecto_codigo, defecto_descripcion, cantidad_no_conforme
     FROM novedades WHERE ${cond.join(' AND ')}`, p);
  const piezas = (r) => Number(r.cantidad_no_conforme) || 0;
  const ordenar = (a, b) => b.n - a.n || b.piezas - a.piezas || String(a.nombre).localeCompare(String(b.nombre), 'es');
  const TOP = 10;

  // Top de áreas: siempre con todas las áreas (para comparar).
  const porArea = new Map();
  for (const r of filas) {
    const k = r.area_id == null ? 'sin' : String(r.area_id);
    const x = porArea.get(k) || { area_id: r.area_id, nombre: r.area_nombre || 'Sin área', n: 0, piezas: 0 };
    x.n++; x.piezas += piezas(r);
    porArea.set(k, x);
  }
  const areas = [...porArea.values()].sort(ordenar);

  // Problemas, referencias y resumen: de toda la planta o del área elegida.
  const enAlcance = f.areaId ? filas.filter(r => Number(r.area_id) === Number(f.areaId)) : filas;
  const porDefecto = new Map();
  const porRef = new Map();
  let sinDefecto = 0, sinReferencia = 0;
  const resumen = { total: enAlcance.length, piezas: 0, Abierta: 0, Corregida: 0, Verificada: 0 };
  for (const r of enAlcance) {
    resumen.piezas += piezas(r);
    if (resumen[r.estado] != null) resumen[r.estado]++;
    const cod = String(r.defecto_codigo || '').trim();
    const desc = String(r.defecto_descripcion || '').trim();
    if (cod || desc) {
      const k = cod ? 'c:' + cod : 'd:' + claveTexto(desc);
      const x = porDefecto.get(k) || { defecto_codigo: cod || null, defecto_texto: cod ? null : desc, nombre: cod ? (desc ? `${cod} - ${desc}` : cod) : desc, n: 0, piezas: 0, _escrituras: new Map() };
      x.n++; x.piezas += piezas(r);
      // Sin código, se muestra la forma de escribirlo que más se repite.
      if (!cod) {
        x._escrituras.set(desc, (x._escrituras.get(desc) || 0) + 1);
        const [masUsada] = [...x._escrituras.entries()].sort((p1, p2) => p2[1] - p1[1])[0];
        x.nombre = masUsada; x.defecto_texto = masUsada;
      }
      porDefecto.set(k, x);
    } else sinDefecto++;
    const ref = String(r.referencia || '').trim();
    if (ref) {
      const k = claveTexto(ref);
      const x = porRef.get(k) || { referencia: ref, nombre: ref, n: 0, piezas: 0 };
      x.n++; x.piezas += piezas(r);
      porRef.set(k, x);
    } else sinReferencia++;
  }
  const problemas = [...porDefecto.values()].map(({ _escrituras, ...x }) => x).sort(ordenar);
  const referencias = [...porRef.values()].sort(ordenar);
  return {
    resumen,
    areas: areas.slice(0, TOP), total_areas: areas.length,
    problemas: problemas.slice(0, TOP), total_problemas: problemas.length, sin_defecto: sinDefecto,
    referencias: referencias.slice(0, TOP), total_referencias: referencias.length, sin_referencia: sinReferencia,
  };
}

async function contarPorEstado() {
  const filas = await getDb().all('SELECT estado, COUNT(*) AS n FROM novedades WHERE eliminado = 0 GROUP BY estado');
  const r = { Abierta: 0, Corregida: 0, Verificada: 0 };
  filas.forEach(f => { r[f.estado] = Number(f.n); });
  return r;
}

async function agregarFoto(novedadId, momento, archivo, nombreOriginal, usuario) {
  const r = await getDb().run(
    `INSERT INTO novedades_fotos (novedad_id, momento, archivo, nombre_original, creado_en, creado_por, creado_por_nombre, eliminado)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    [novedadId, momento, archivo, nombreOriginal || null, ahora(), usuario.id, usuario.nombre]
  );
  return r.lastID;
}

function buscarFoto(novedadId, fotoId) {
  return getDb().get('SELECT * FROM novedades_fotos WHERE id = ? AND novedad_id = ? AND eliminado = 0', [fotoId, novedadId]);
}

function contarFotos(novedadId, momento) {
  return getDb().get('SELECT COUNT(*) AS n FROM novedades_fotos WHERE novedad_id = ? AND momento = ? AND eliminado = 0', [novedadId, momento]);
}

async function eliminarFoto(novedadId, fotoId) {
  await getDb().run('UPDATE novedades_fotos SET eliminado = 1 WHERE id = ? AND novedad_id = ?', [fotoId, novedadId]);
}

module.exports = {
  TIPOS, PRIORIDADES, ESTADOS, MOMENTOS_FOTO, estadisticas,
  listarAreasActivas, buscarArea,
  crearNovedad, actualizarNovedad, cambiarEstado, eliminarNovedad,
  buscarNovedad, obtenerCompleta, listarNovedades, contarPorEstado, puedeVerNovedad,
  agregarFoto, buscarFoto, contarFotos, eliminarFoto,
  vincularSnc, fotosDeNovedad, DIAS_REPETICION, guardarImagen,
};
