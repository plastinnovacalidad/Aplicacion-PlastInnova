// ========================================================================
// Productos no conformes (04/12/2026, pedido por Julio).
//
// Revisa los PNC que se cargan en 8 archivos de calidad (Fábricas 1-3,
// Locales, Internacional, Inyección, Cableado y Superficie). El servidor los
// lee directamente, sin Excel ni base de datos.
//
// Organización (revisión UX del 04/12/2026), de lo general a lo detallado:
//   - Filtros arriba, para todas las pestañas: búsqueda, periodo rápido,
//     origen, motivo y (en "Más filtros") proceso y línea. Los filtros
//     activos se ven como etiquetas con × para quitarlos uno por uno.
//   - Resumen: indicadores con comparación contra el periodo anterior,
//     tendencia por mes, Pareto de motivos, origen y proceso (gráficas).
//   - Rankings: top 10 por origen, motivo, referencia, proceso, línea y lote.
//   - Tablas: tabla dinámica (filas = una dimensión; columnas = origen o mes).
//   - Registros: la lista de PNC, uno por uno.
// Resumen, Rankings y Tablas se pueden ver como "Barras" (texto con barras de
// progreso) o como "Gráficas" (05/12/2026, pedido por Julio; reemplaza al
// selector Cantidad/Registros: todo se mide por cantidad de piezas y los
// registros salen como dato secundario).
// Tocar una barra, una gráfica o una fila aplica ese filtro en todo el módulo.
// Backend: routes/pnc.js y utils/pncDirecto.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['pnc.consultar', 'pnc.actualizar'];
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  // Colores del design system (CHART_COLORS) en el mismo orden de orígenes,
  // para que cada origen tenga siempre el mismo color en todas las gráficas.
  const ORDEN_ORIGENES = ['f1', 'f2', 'f3', 'loc', 'int', 'iny', 'cab', 'sup'];
  const COLOR_ORIGEN = { f1: '#2c43a2', f2: '#ff0000', f3: '#0071bc', loc: '#009245', int: '#f7931e', iny: '#8799da', cab: '#9aa3b2', sup: '#1a2864' };
  const AZUL = '#2c43a2', ROJO = '#df0000', REJILLA = '#dfe3ea', MUTED = '#6e7787';
  const DIM = {
    origen: { titulo: 'Origen', icono: 'fa-industry' },
    motivo: { titulo: 'Motivo', icono: 'fa-triangle-exclamation' },
    referencia: { titulo: 'Referencia', icono: 'fa-barcode' },
    proceso: { titulo: 'Proceso', icono: 'fa-gears' },
    linea: { titulo: 'Línea', icono: 'fa-diagram-project' },
    lote: { titulo: 'Lote', icono: 'fa-boxes-stacked' },
    mes: { titulo: 'Mes', icono: 'fa-calendar' },
  };

  // ------------------------------------------------------------ estado
  const F = { q: '', origen: '', motivo: '', proceso: '', linea: '', lado: 'origen', periodo: 'mes', anio: '', desde: '', hasta: '' };
  const metrica = 'cantidad';
  // Vista de cada pestaña (se recuerda mientras la página esté abierta).
  const vistas = { resumen: 'graficas', rankings: 'barras', tablas: 'barras' };
  let pestana = 'resumen';
  let tablaFilas = 'motivo', tablaCols = '';
  let tablaOrden = { col: null, asc: false };
  let nombresOrigen = {};      // id -> nombre
  let opciones = { anios: [], motivos: [], procesos: { origen: [], reporta: [] }, lineas: { origen: [], reporta: [] } };
  let puedeActualizar = false;
  const vigente = { resumen: false, rankings: false, tablas: false, registros: false };
  let secuencia = 0;
  let graficas = [];
  let ultimoAnalisis = null;
  let filas = [], ultimo = null, ultimaTabla = null;
  let sugerencias = [], activa = -1, secuenciaSug = 0, temporizador = null, consultaEstado = null;

  // ------------------------------------------------------------ utilidades
  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('pnToast');
    t.textContent = texto;
    t.className = 'lt-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'lt-toast'; }, tipo === 'error' ? 6000 : 3500);
  }
  async function api(url, opciones = {}) {
    const o = { ...opciones, headers: { ...(opciones.headers || {}), Authorization: 'Bearer ' + token } };
    const res = await fetch(url, o);
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró. Vuelve a iniciar sesión.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }
  const clave = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
  const num = (v) => (v == null ? '' : (Math.round(v * 10) / 10).toLocaleString('es-CO', { maximumFractionDigits: 1 }));
  const pct = (v) => (v == null ? '' : (Math.round(v * 10) / 10).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' %');
  const val = (g) => g.cantidad;
  const unidad = () => 'unidades';
  function fechaCorta(iso) { if (!iso) return '—'; const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; }
  function fechaHora(iso) {
    if (!iso) return '';
    const d = new Date(iso); const h = d.getHours(), m = d.getMinutes();
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const nombreMes = (am) => { const [a, m] = String(am).split('-'); return m ? `${MESES[Number(m) - 1]} ${a}` : am; };
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // ------------------------------------------------------------ periodo
  const NOMBRE_PERIODO = { semAnterior: 'Semana anterior', mesAnterior: 'Mes anterior', mes: 'Mes actual', anio: 'Este año', personalizado: 'Fechas' };
  function aplicarPeriodo(p) {
    const hoy = new Date();
    F.periodo = p;
    if (p === 'semAnterior') {
      // Semana de lunes a domingo, la anterior a la actual.
      const lunes = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - ((hoy.getDay() + 6) % 7) - 7);
      F.desde = isoLocal(lunes);
      F.hasta = isoLocal(new Date(lunes.getFullYear(), lunes.getMonth(), lunes.getDate() + 6));
    }
    else if (p === 'mesAnterior') { F.desde = isoLocal(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)); F.hasta = isoLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 0)); }
    // "Mes actual" y "Este año" llegan hasta hoy: así no entran registros con
    // fechas mal digitadas a futuro, y la comparación es contra los mismos días antes.
    else if (p === 'mes') { F.desde = isoLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)); F.hasta = isoLocal(hoy); }
    else if (p === 'anio') { F.desde = isoLocal(new Date(hoy.getFullYear(), 0, 1)); F.hasta = isoLocal(hoy); }
    else if (p === 'anioSel' && F.anio) { F.desde = `${F.anio}-01-01`; F.hasta = `${F.anio}-12-31`; }
    $('pnDesde').value = F.desde; $('pnHasta').value = F.hasta;
    $('pnFechas').hidden = p !== 'personalizado';
    if (p !== 'anioSel') { F.anio = ''; $('pnAnio').value = ''; }
    document.querySelectorAll('.pn-periodos button').forEach(b => b.classList.toggle('activa', b.dataset.periodo === p));
    $('pnAnio').closest('.pn-anio').classList.toggle('activa', p === 'anioSel');
  }
  function textoPeriodo() {
    if (F.periodo === 'anioSel') return `Año ${F.anio}`;
    if (F.periodo === 'semAnterior') return `Semana anterior (${fechaCorta(F.desde)} – ${fechaCorta(F.hasta)})`;
    if (F.periodo !== 'personalizado') return NOMBRE_PERIODO[F.periodo];
    if (!F.desde && !F.hasta) return 'Todo el historial';
    return `${F.desde ? fechaCorta(F.desde) : 'el inicio'} – ${F.hasta ? fechaCorta(F.hasta) : 'hoy'}`;
  }

  function parametros(extra) {
    const p = { q: clave(F.q), origen: F.origen, motivo: F.motivo, proceso: F.proceso, linea: F.linea, lado: F.lado, desde: F.desde, hasta: F.hasta, metrica, ...(extra || {}) };
    return new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v != null)).toString();
  }

  // ------------------------------------------------------------ filtros activos
  function pintarChips() {
    const chips = [];
    chips.push(`<span class="pn-chip-periodo"><i class="fa-regular fa-calendar"></i> ${esc(textoPeriodo())}</span>`);
    const quitar = (campo, texto) => chips.push(`<button type="button" class="pn-chip-filtro" data-quitar="${campo}" aria-label="Quitar filtro ${esc(texto)}">${esc(texto)} <i class="fa-solid fa-xmark"></i></button>`);
    if (F.q) quitar('q', `Búsqueda: ${F.q}`);
    if (F.origen) quitar('origen', `Origen: ${nombresOrigen[F.origen] || F.origen}`);
    if (F.motivo) quitar('motivo', `Motivo: ${F.motivo}`);
    if (F.proceso) quitar('proceso', `Proceso${F.lado === 'reporta' ? ' que reporta' : ''}: ${F.proceso}`);
    if (F.linea) quitar('linea', `Línea${F.lado === 'reporta' ? ' que reporta' : ''}: ${F.linea}`);
    const hay = F.q || F.origen || F.motivo || F.proceso || F.linea;
    if (hay) chips.push('<button type="button" class="pn-btn-txt" data-quitar="todo">Quitar filtros</button>');
    $('pnChips').innerHTML = chips.join('');
    $('pnChips').querySelectorAll('[data-quitar]').forEach(b => b.addEventListener('click', () => {
      const c = b.dataset.quitar;
      if (c === 'todo') { F.q = F.origen = F.motivo = F.proceso = F.linea = ''; }
      else F[c] = '';
      sincronizarControles();
      cambio();
    }));
  }
  function sincronizarControles() {
    $('pnQ').value = F.q; $('pnOrigen').value = F.origen; $('pnMotivo').value = F.motivo;
    $('pnProceso').value = F.proceso; $('pnLinea').value = F.linea;
    document.querySelectorAll('[data-lado]').forEach(b => b.classList.toggle('activa', b.dataset.lado === F.lado));
    if (F.proceso || F.linea) mostrarMasFiltros(true);
  }
  function mostrarMasFiltros(si) {
    $('pnFiltrosExtra').hidden = !si;
    $('pnMasFiltros').setAttribute('aria-expanded', si ? 'true' : 'false');
    $('pnMasFiltros').classList.toggle('activa', si);
  }
  function llenarListas() {
    const lista = (el, valores) => { el.innerHTML = valores.map(v => `<option value="${esc(v.valor)}">`).join(''); };
    lista($('pnListaMotivos'), opciones.motivos);
    lista($('pnListaProcesos'), opciones.procesos[F.lado] || []);
    lista($('pnListaLineas'), opciones.lineas[F.lado] || []);
  }

  // Aplicar un filtro desde una gráfica, una barra o una fila.
  function filtrarPor(dim, valor, texto) {
    if (dim === 'mes') {
      const [a, m] = valor.split('-').map(Number);
      aplicarPeriodo('personalizado');
      F.desde = isoLocal(new Date(a, m - 1, 1)); F.hasta = isoLocal(new Date(a, m, 0));
      $('pnDesde').value = F.desde; $('pnHasta').value = F.hasta;
    } else if (dim === 'origen') F.origen = valor;
    else if (dim === 'motivo') F.motivo = texto || valor;
    else if (dim === 'referencia' || dim === 'lote') F.q = texto || valor;
    else if (dim === 'proceso') { F.proceso = texto || valor; mostrarMasFiltros(true); }
    else if (dim === 'linea') { F.linea = texto || valor; mostrarMasFiltros(true); }
    sincronizarControles();
    cambio();
    toast(`Filtro aplicado: ${DIM[dim] ? DIM[dim].titulo : dim} ${dim === 'mes' ? nombreMes(valor) : (texto || valor)}`, 'ok');
  }

  // Cualquier cambio de filtros: todas las pestañas quedan por recargar; se
  // recarga ya la que está abierta.
  function cambio() {
    for (const k of Object.keys(vigente)) vigente[k] = false;
    pintarChips();
    cargarPestana();
  }

  // ------------------------------------------------------------ estado de los archivos
  function pintarEstado(e) {
    if (!e) return;
    if (e.actualizando && !e.actualizado) $('pnEstadoTexto').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Leyendo los archivos de calidad…';
    else if (e.actualizado) $('pnEstadoTexto').innerHTML = `<i class="fa-solid fa-database"></i> Datos leídos: <b>${esc(fechaHora(e.actualizado))}</b> · ${e.registros.toLocaleString('es-CO')} registros${e.actualizando ? ' · <i class="fa-solid fa-spinner fa-spin"></i> actualizando…' : ''}`;
    const conError = (e.origenes || []).filter(o => o.error);
    $('pnAviso').hidden = !conError.length;
    $('pnAviso').innerHTML = conError.map(o => `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>${esc(o.nombre)}:</b> ${esc(o.error)}${o.registros ? ` Se muestran los datos leídos antes (${o.registros.toLocaleString('es-CO')} registros).` : ''}</div>`).join('');
    $('pnFuentes').innerHTML = `<table class="lt-tabla-or"><thead><tr><th>Origen</th><th>Guardado en la NAS</th><th class="num">Registros</th></tr></thead><tbody>${(e.origenes || []).map(o => `
      <tr><td><span class="pn-punto" style="background:${COLOR_ORIGEN[o.id] || AZUL}"></span>${esc(o.nombre)}<span class="archivo">${esc(o.archivo)}</span>${o.error ? `<span class="error">${esc(o.error)}</span>` : ''}${o.faltantes ? `<span class="error">Columnas que ya no están en el archivo: ${esc(o.faltantes.join(', '))}</span>` : ''}</td>
      <td>${o.modificado ? esc(fechaHora(o.modificado)) : '—'}</td><td class="num">${o.registros.toLocaleString('es-CO')}</td></tr>`).join('')}</tbody></table>`;
    if (e.origenes) {
      nombresOrigen = Object.fromEntries(e.origenes.map(o => [o.id, o.nombre]));
      const sel = $('pnOrigen');
      if (sel.options.length !== e.origenes.length + 1) {
        sel.innerHTML = '<option value="">Todos</option>' + e.origenes.map(o => `<option value="${esc(o.id)}">${esc(o.nombre)}</option>`).join('');
        sel.value = F.origen;
      }
    }
    if (e.motivos) { opciones = { anios: e.anios || [], motivos: e.motivos, procesos: e.procesos, lineas: e.lineas }; llenarListas(); }
    if (e.anios) {
      const sel = $('pnAnio');
      const html = '<option value="">Año</option>' + e.anios.map(a => `<option value="${a}">${a}</option>`).join('');
      if (sel.dataset.firma !== html) { sel.dataset.firma = html; sel.innerHTML = html; sel.value = F.anio; }
    }
    const b = $('pnActualizar');
    b.style.display = puedeActualizar ? '' : 'none';
    if (!b.dataset.ocupado) b.disabled = !!e.actualizando;
  }
  async function cargarEstado() {
    try {
      const e = await api('/api/pnc/estado');
      puedeActualizar = !!e.puedeActualizar;
      pintarEstado(e);
      clearTimeout(consultaEstado);
      if (e.actualizando || !e.actualizado) consultaEstado = setTimeout(cargarEstado, 2000);
      return e;
    } catch (err) { $('pnEstadoTexto').textContent = err.message; return null; }
  }
  async function actualizarDatos() {
    const b = $('pnActualizar');
    const antes = b.innerHTML;
    b.dataset.ocupado = '1'; b.disabled = true;
    b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Actualizando…';
    try {
      const r = await api('/api/pnc/actualizar', { method: 'POST' });
      pintarEstado(r.estado);
      const errores = (r.estado.origenes || []).filter(o => o.error).length;
      toast(errores ? `Datos actualizados; ${errores} archivo(s) no se pudieron leer` : 'Datos actualizados', errores ? 'error' : 'ok');
      cambio();
    } catch (e) { toast(e.message, 'error'); } finally { delete b.dataset.ocupado; b.disabled = false; b.innerHTML = antes; }
  }

  // ------------------------------------------------------------ sugerencias de búsqueda
  function cerrarSug() { $('pnSug').hidden = true; $('pnSug').innerHTML = ''; sugerencias = []; activa = -1; $('pnQ').setAttribute('aria-expanded', 'false'); }
  function pintarSug() {
    const caja = $('pnSug');
    if (!sugerencias.length) { cerrarSug(); return; }
    caja.innerHTML = sugerencias.map((s, i) => `<button type="button" role="option" data-i="${i}" class="${i === activa ? 'activa' : ''}"><b>${esc(s.valor)}</b><span>${esc(s.tipo)} · ${s.registros} registro${s.registros === 1 ? '' : 's'}</span></button>`).join('');
    caja.hidden = false;
    $('pnQ').setAttribute('aria-expanded', 'true');
    caja.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', (e) => { e.preventDefault(); elegir(sugerencias[Number(b.dataset.i)]); }));
  }
  function elegir(s) { $('pnQ').value = s.valor; F.q = s.valor; cerrarSug(); cambio(); }
  function pedirSugerencias() {
    clearTimeout(temporizador);
    const q = clave($('pnQ').value);
    const turno = ++secuenciaSug;
    if (q.length < 3) { cerrarSug(); return; }
    temporizador = setTimeout(async () => {
      try {
        const r = await api('/api/pnc/sugerencias?q=' + encodeURIComponent(q));
        if (turno !== secuenciaSug) return;
        sugerencias = r.sugerencias || []; activa = -1; pintarSug();
      } catch (e) { if (turno === secuenciaSug) cerrarSug(); }
    }, 200);
  }

  // ------------------------------------------------------------ pestañas
  function cambiarPestana(p) {
    pestana = p;
    document.querySelectorAll('.pn-tab').forEach(t => {
      const sel = t.dataset.tab === p;
      t.classList.toggle('activa', sel);
      t.setAttribute('aria-selected', sel ? 'true' : 'false');
    });
    for (const id of ['resumen', 'rankings', 'tablas', 'registros']) $('pn' + id[0].toUpperCase() + id.slice(1)).hidden = id !== p;
    // En Registros no hay vista que elegir (es la lista de registros).
    $('pnVista').style.visibility = p === 'registros' ? 'hidden' : '';
    marcarVista();
    cargarPestana();
  }
  function marcarVista() {
    document.querySelectorAll('[data-vista]').forEach(b => {
      const sel = vistas[pestana] === b.dataset.vista;
      b.classList.toggle('activa', sel);
      b.setAttribute('aria-pressed', sel ? 'true' : 'false');
    });
  }
  function cargarPestana() {
    if (vigente[pestana]) return;
    if (pestana === 'resumen') cargarResumen();
    else if (pestana === 'rankings') cargarRankings();
    else if (pestana === 'tablas') cargarTabla();
    else cargarRegistros(1);
  }
  const cargando = (id, texto) => { $(id).innerHTML = `<div class="pn-cargando" aria-busy="true"><div class="pn-esq"></div><div class="pn-esq"></div><div class="pn-esq corto"></div><span class="pn-sr">${esc(texto)}</span></div>`; };
  const vacio = (id) => { $(id).innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No hay productos no conformes con estos filtros. Prueba con otro periodo o quita algún filtro.</div>'; };
  const errorEn = (id, e) => { $(id).innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`; };
  function destruirGraficas() { graficas.forEach(g => g.destroy()); graficas = []; }

  // ------------------------------------------------------------ Resumen
  async function cargarResumen() {
    const turno = ++secuencia;
    destruirGraficas();
    cargando('pnResumen', 'Calculando el resumen…');
    try {
      const a = await api('/api/pnc/analisis?' + parametros());
      if (turno !== secuencia) return;
      vigente.resumen = true;
      if (!a.registros) { vacio('pnResumen'); return; }
      ultimoAnalisis = a;
      pintarResumen(a);
    } catch (e) { if (turno === secuencia) errorEn('pnResumen', e); }
  }

  function delta(actual, anterior) {
    if (anterior == null) return '';
    if (anterior === 0) return actual > 0 ? '<span class="pn-delta sube"><i class="fa-solid fa-arrow-trend-up"></i> nuevo</span>' : '';
    const d = (actual - anterior) / anterior * 100;
    // Más PNC es peor: sube = rojo, baja = verde.
    const cls = Math.abs(d) < 0.5 ? 'igual' : (d > 0 ? 'sube' : 'baja');
    const ico = cls === 'igual' ? 'fa-minus' : (d > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down');
    return `<span class="pn-delta ${cls}"><i class="fa-solid ${ico}"></i> ${d > 0 ? '+' : ''}${pct(d)}</span>`;
  }

  function pintarResumen(a) {
    destruirGraficas();
    const total = a.cantidad;
    const ant = a.anterior;
    const top = (d) => (a.rankings[d].top[0] || null);
    const tMot = top('motivo'), tOri = top('origen');
    const comp = ant ? `<small>vs. ${fechaCorta(ant.desde)} – ${fechaCorta(ant.hasta)}</small>` : '<small>Elige un periodo para comparar</small>';
    const kpis = `
      <div class="pn-kpis">
        <div class="pn-kpi"><span class="pn-kpi-et">Cantidad no conforme</span><b>${num(a.cantidad)}</b><div class="pn-kpi-pie">${ant ? delta(a.cantidad, ant.cantidad) : ''}${comp}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Registros</span><b>${a.registros.toLocaleString('es-CO')}</b><div class="pn-kpi-pie">${ant ? delta(a.registros, ant.registros) : ''}${ant ? `<small>antes: ${ant.registros.toLocaleString('es-CO')}</small>` : ''}</div></div>
        <button type="button" class="pn-kpi pn-kpi-link" ${tMot ? `data-dim="motivo" data-valor="${esc(tMot.clave)}" data-texto="${esc(tMot.nombre)}"` : 'disabled'}><span class="pn-kpi-et">Motivo principal</span><b class="pn-kpi-txt">${esc(tMot ? tMot.nombre : '—')}</b><div class="pn-kpi-pie"><small>${tMot ? `${pct(val(tMot) / (total || 1) * 100)} del total` : ''}</small></div></button>
        <button type="button" class="pn-kpi pn-kpi-link" ${tOri ? `data-dim="origen" data-valor="${esc(tOri.clave)}" data-texto="${esc(tOri.nombre)}"` : 'disabled'}><span class="pn-kpi-et">Origen principal</span><b class="pn-kpi-txt">${esc(tOri ? tOri.nombre : '—')}</b><div class="pn-kpi-pie"><small>${tOri ? `${pct(val(tOri) / (total || 1) * 100)} del total` : ''}</small></div></button>
      </div>`;
    if (vistas.resumen === 'barras') { pintarResumenBarras(a, kpis); return; }
    $('pnResumen').innerHTML = kpis + `
      <div class="pn-graficas">
        <section class="lt-card pn-panel-g pn-ancho">
          <header><h3><i class="fa-solid fa-calendar"></i> Tendencia por mes</h3><p>${esc(unidad())} por origen${a.porMes.length >= 12 ? ' · últimos 12 meses del filtro' : ''}. Toca una barra para ver ese mes.</p></header>
          <div class="pn-canvas pn-alto"><canvas id="gMes" aria-label="Tendencia por mes" role="img"></canvas></div>
          ${a.sinFecha ? `<p class="lt-ayuda">${a.sinFecha} registro(s) sin fecha no aparecen en esta gráfica.</p>` : ''}
        </section>
        <section class="lt-card pn-panel-g pn-ancho">
          <header><h3><i class="fa-solid fa-chart-line"></i> Pareto de motivos</h3><p>Los 10 motivos con más ${esc(unidad())} y el % acumulado. La línea punteada marca el 80 %: los motivos que quedan antes de cruzarla explican la mayoría del problema.</p></header>
          <div class="pn-canvas pn-alto"><canvas id="gPareto" aria-label="Pareto de motivos" role="img"></canvas></div>
        </section>
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-industry"></i> Por origen</h3><p>Toca una barra para filtrar.</p></header>
          <div class="pn-canvas"><canvas id="gOrigen" aria-label="Por origen" role="img"></canvas></div>
        </section>
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-gears"></i> Por proceso ${F.lado === 'reporta' ? 'que reporta' : 'donde se originó'}</h3><p>Top 10. Toca una barra para filtrar.</p></header>
          <div class="pn-canvas"><canvas id="gProceso" aria-label="Por proceso" role="img"></canvas></div>
        </section>
      </div>`;
    enlazarResumen();
    if (typeof Chart === 'undefined') return;
    configurarChart();
    const ejes = (extra) => ({ grid: { color: REJILLA }, ticks: { callback: (v) => num(v) }, ...extra });
    const corta = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

    // Tendencia por mes (barras apiladas por origen).
    const meses = a.porMes.map(m => m.mes);
    const presentes = ORDEN_ORIGENES.filter(id => a.porMes.some(m => m.porOrigen[id]));
    graficas.push(new Chart($('gMes'), {
      type: 'bar',
      data: { labels: meses.map(nombreMes), datasets: presentes.map(id => ({ label: nombresOrigen[id] || id, data: a.porMes.map(m => m.porOrigen[id] || 0), backgroundColor: COLOR_ORIGEN[id], borderRadius: 2, maxBarThickness: 56 })) },
      options: {
        maintainAspectRatio: false,
        scales: { x: { stacked: true, grid: { display: false } }, y: ejes({ stacked: true, beginAtZero: true }) },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${num(c.parsed.y)}`, footer: (it) => `Total: ${num(it.reduce((t, c) => t + c.parsed.y, 0))}` } } },
        onClick: (ev, el) => { if (el.length) filtrarPor('mes', meses[el[0].index]); },
      },
    }));

    // Pareto.
    const par = a.pareto;
    graficas.push(new Chart($('gPareto'), {
      data: {
        labels: par.map(g => g.nombre),
        datasets: [
          { type: 'bar', label: unidad(), data: par.map(val), backgroundColor: par.map(g => (g.otros ? '#c6ccd8' : AZUL)), borderRadius: 3, yAxisID: 'y', order: 2, maxBarThickness: 48 },
          { type: 'line', label: '% acumulado', data: par.map(g => g.acumulado), borderColor: ROJO, backgroundColor: ROJO, pointRadius: 3, tension: 0, yAxisID: 'y1', order: 1 },
        ],
      },
      options: {
        maintainAspectRatio: false,
        scales: {
          x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 50, minRotation: 30, callback(v) { return corta(this.getLabelForValue(v), 22); } } },
          y: ejes({ beginAtZero: true, position: 'left' }),
          y1: { position: 'right', min: 0, max: 100, grid: { display: false }, ticks: { callback: (v) => v + ' %' } },
        },
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } },
          tooltip: { callbacks: { label: (c) => (c.dataset.yAxisID === 'y1' ? `Acumulado: ${pct(c.parsed.y)}` : `${num(c.parsed.y)} ${unidad()}`) } },
        },
        onClick: (ev, el) => { if (el.length && !par[el[0].index].otros) filtrarPor('motivo', par[el[0].index].clave, par[el[0].index].nombre); },
      },
      plugins: [{ id: 'linea80', afterDraw(ch) { const y = ch.scales.y1.getPixelForValue(80); const { left, right } = ch.chartArea; const c = ch.ctx; c.save(); c.setLineDash([5, 4]); c.strokeStyle = ROJO; c.globalAlpha = 0.5; c.beginPath(); c.moveTo(left, y); c.lineTo(right, y); c.stroke(); c.restore(); } }],
    }));

    // Barras horizontales: origen y proceso.
    const horizontal = (canvas, lista, dim, colores) => {
      graficas.push(new Chart($(canvas), {
        type: 'bar',
        data: { labels: lista.map(g => g.nombre), datasets: [{ data: lista.map(val), backgroundColor: colores || AZUL, borderRadius: 3, maxBarThickness: 26 }] },
        options: {
          indexAxis: 'y', maintainAspectRatio: false,
          scales: { x: ejes({ beginAtZero: true }), y: { grid: { display: false }, ticks: { callback(v) { return corta(this.getLabelForValue(v), 20); } } } },
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${num(c.parsed.x)} ${unidad()} · ${pct(c.parsed.x / (total || 1) * 100)}` } } },
          onClick: (ev, el) => { if (el.length) { const g = lista[el[0].index]; filtrarPor(dim, g.clave, g.nombre); } },
        },
      }));
    };
    const ori = a.rankings.origen.top;
    horizontal('gOrigen', ori, 'origen', ori.map(g => COLOR_ORIGEN[g.clave] || AZUL));
    horizontal('gProceso', a.rankings.proceso.top, 'proceso');
  }

  // Resumen en vista "Barras": la misma información con texto y barras de progreso.
  function pintarResumenBarras(a, kpis) {
    const total = a.cantidad;
    const maxMes = Math.max(...a.porMes.map(m => m.cantidad), 1);
    const maxPar = Math.max(...a.pareto.map(g => g.cantidad), 1);
    $('pnResumen').innerHTML = kpis + `
      <div class="pn-graficas">
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-calendar"></i> Por mes</h3><p>Unidades por mes. Toca un mes para verlo.</p></header>
          ${a.porMes.length ? `<ol class="pn-an-barras">${a.porMes.map(m => `
            <li><button type="button" class="pn-an-fila" data-dim="mes" data-valor="${esc(m.mes)}">
              <span class="pn-an-pos"></span>
              <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(nombreMes(m.mes))}</span>
                <span class="pn-an-riel"><span class="pn-an-barra" style="width:${Math.max(2, Math.round(m.cantidad / maxMes * 100))}%"></span></span></span>
              <span class="pn-an-num"><b>${num(m.cantidad)}</b><small>${m.registros.toLocaleString('es-CO')} reg.</small></span>
            </button></li>`).join('')}</ol>` : '<p class="pn-an-vacio">Sin fechas.</p>'}
          ${a.sinFecha ? `<p class="lt-ayuda">${a.sinFecha} registro(s) sin fecha no aparecen aquí.</p>` : ''}
        </section>
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-chart-line"></i> Pareto de motivos</h3><p>Top 10 con su % y el % acumulado. Lo resaltado explica el 80 % del problema.</p></header>
          <ol class="pn-an-barras">${a.pareto.map((g, i) => `
            <li><button type="button" class="pn-an-fila pn-pareto${g.acumulado - g.cantidad / (total || 1) * 100 < 80 && !g.otros ? ' pn-en-80' : ''}" ${g.otros ? 'disabled' : `data-dim="motivo" data-valor="${esc(g.clave)}" data-texto="${esc(g.nombre)}"`}>
              <span class="pn-an-pos">${g.otros ? '' : i + 1}</span>
              <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(g.nombre)}</span>
                <span class="pn-an-riel"><span class="pn-an-barra" style="width:${Math.max(2, Math.round(g.cantidad / maxPar * 100))}%;${g.otros ? 'background:#c6ccd8' : ''}"></span></span></span>
              <span class="pn-an-num"><b>${num(g.cantidad)}</b><small>${pct(g.cantidad / (total || 1) * 100)} · acum. ${pct(g.acumulado)}</small></span>
            </button></li>`).join('')}</ol>
        </section>
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-industry"></i> Por origen</h3><p>Toca un origen para filtrar.</p></header>
          ${barras(a.rankings.origen.top, 'origen', total)}
        </section>
        <section class="lt-card pn-panel-g">
          <header><h3><i class="fa-solid fa-gears"></i> Por proceso ${F.lado === 'reporta' ? 'que reporta' : 'donde se originó'}</h3><p>Top 10. Toca un proceso para filtrar.</p></header>
          ${barras(a.rankings.proceso.top, 'proceso', total)}
        </section>
      </div>`;
    enlazarResumen();
  }
  function enlazarResumen() {
    $('pnResumen').querySelectorAll('[data-dim]').forEach(b => b.addEventListener('click', () => filtrarPor(b.dataset.dim, b.dataset.valor, b.dataset.texto)));
  }

  // Gráfica de barras horizontales (top N) que filtra al tocar una barra.
  function graficaHorizontal(canvas, lista, dim, total) {
    if (typeof Chart === 'undefined' || !canvas) return;
    configurarChart();
    graficas.push(new Chart(canvas, {
      type: 'bar',
      data: { labels: lista.map(g => (dim === 'mes' ? nombreMes(g.nombre) : g.nombre)), datasets: [{ data: lista.map(val), backgroundColor: dim === 'origen' ? lista.map(g => COLOR_ORIGEN[g.clave] || AZUL) : AZUL, borderRadius: 3, maxBarThickness: 24 }] },
      options: {
        indexAxis: 'y', maintainAspectRatio: false,
        scales: { x: { grid: { color: REJILLA }, beginAtZero: true, ticks: { callback: (v) => num(v) } }, y: { grid: { display: false }, ticks: { callback(v) { const t = this.getLabelForValue(v); return t.length > 20 ? t.slice(0, 19) + '…' : t; } } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${num(c.parsed.x)} unidades · ${pct(c.parsed.x / (total || 1) * 100)} · ${lista[c.dataIndex].registros.toLocaleString('es-CO')} reg.` } } },
        onClick: (ev, el) => { if (el.length) { const g = lista[el[0].index]; filtrarPor(dim, g.clave, g.nombre); } },
      },
    }));
  }
  function configurarChart() {
    Chart.defaults.font.family = "'Rubik', 'Segoe UI', sans-serif";
    Chart.defaults.color = MUTED;
  }

  // ------------------------------------------------------------ Rankings
  async function cargarRankings() {
    const turno = ++secuencia;
    cargando('pnRankings', 'Calculando los rankings…');
    try {
      const a = await api('/api/pnc/analisis?' + parametros());
      if (turno !== secuencia) return;
      vigente.rankings = true;
      if (!a.registros) { vacio('pnRankings'); return; }
      ultimoAnalisis = a;
      pintarRankings(a);
    } catch (e) { if (turno === secuencia) errorEn('pnRankings', e); }
  }
  function barras(lista, dim, total) {
    if (!lista.length) return `<p class="pn-an-vacio">${dim === 'lote' ? 'Sin lotes en estos registros (Superficie no tiene lote; Locales se excluye porque su "lote" es la línea).' : 'Sin datos.'}</p>`;
    const max = Math.max(...lista.map(val), 1);
    return `<ol class="pn-an-barras">${lista.map((g, i) => `
      <li><button type="button" class="pn-an-fila" data-dim="${dim}" data-valor="${esc(g.clave)}" data-texto="${esc(g.nombre)}" title="Filtrar por ${esc(g.nombre)}">
        <span class="pn-an-pos">${i + 1}</span>
        <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(g.nombre)}</span>
          <span class="pn-an-riel"><span class="pn-an-barra" style="width:${Math.max(2, Math.round(val(g) / max * 100))}%;${dim === 'origen' ? `background:${COLOR_ORIGEN[g.clave] || AZUL}` : ''}"></span></span></span>
        <span class="pn-an-num"><b>${num(val(g))}</b><small>${pct(val(g) / (total || 1) * 100)} · ${g.registros.toLocaleString('es-CO')} reg.</small></span>
      </button></li>`).join('')}</ol>`;
  }
  function pintarRankings(a) {
    destruirGraficas();
    const total = a.cantidad;
    const conGraficas = vistas.rankings === 'graficas';
    const lado = F.lado === 'reporta' ? ' que reporta' : '';
    const tarjeta = (d) => {
      const r = a.rankings[d];
      const titulo = DIM[d].titulo + (d === 'proceso' || d === 'linea' ? lado : '');
      return `<section class="lt-card pn-an-top">
        <header><h3><i class="fa-solid ${DIM[d].icono}"></i> ${esc(titulo)}</h3><span>${r.total.toLocaleString('es-CO')} distintos</span></header>
        ${conGraficas ? (r.top.length ? `<div class="pn-canvas pn-canvas-rank" style="height:${Math.max(140, r.top.length * 30 + 40)}px"><canvas data-grafica="${d}" role="img" aria-label="${esc(titulo)}"></canvas></div>` : barras(r.top, d, total)) : barras(r.top, d, total)}
        ${r.total > r.top.length ? `<button type="button" class="lt-btn lt-btn-sec pn-ver-todo" data-ver="${d}"><i class="fa-solid fa-table"></i> Ver los ${r.total.toLocaleString('es-CO')} en Tablas</button>` : ''}
      </section>`;
    };
    $('pnRankings').innerHTML = `
      <p class="pn-nota">Top 10 por cantidad de piezas · ${esc(textoPeriodo())}. Toca un elemento para filtrar todo el módulo por él.</p>
      <div class="pn-an-grid">${['motivo', 'referencia', 'origen', 'proceso', 'linea', 'lote'].map(tarjeta).join('')}</div>`;
    $('pnRankings').querySelectorAll('.pn-an-fila').forEach(b => b.addEventListener('click', () => filtrarPor(b.dataset.dim, b.dataset.valor, b.dataset.texto)));
    if (conGraficas) $('pnRankings').querySelectorAll('canvas[data-grafica]').forEach(c => graficaHorizontal(c, a.rankings[c.dataset.grafica].top, c.dataset.grafica, total));
    $('pnRankings').querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => {
      tablaFilas = b.dataset.ver; tablaCols = ''; tablaOrden = { col: null, asc: false };
      vigente.tablas = false;
      cambiarPestana('tablas');
    }));
  }

  // ------------------------------------------------------------ Tablas (dinámica)
  async function cargarTabla() {
    const turno = ++secuencia;
    pintarControlesTabla();
    const cuerpo = $('pnTablaCuerpo');
    cuerpo.innerHTML = '<div class="pn-cargando" aria-busy="true"><div class="pn-esq"></div><div class="pn-esq"></div><div class="pn-esq corto"></div></div>';
    try {
      const t = await api('/api/pnc/tabla?' + parametros({ filas: tablaFilas, columnas: tablaCols }));
      if (turno !== secuencia) return;
      vigente.tablas = true;
      ultimaTabla = t;
      if (!t.registros) { cuerpo.innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No hay productos no conformes con estos filtros.</div>'; return; }
      pintarTabla();
    } catch (e) { if (turno === secuencia) cuerpo.innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`; }
  }
  function pintarControlesTabla() {
    const opt = (v, t, sel) => `<option value="${v}"${v === sel ? ' selected' : ''}>${t}</option>`;
    const lado = F.lado === 'reporta' ? ' que reporta' : '';
    $('pnTablas').innerHTML = `
      <div class="lt-card pn-tabla-ctl">
        <label class="pn-f"><span>Filas</span><select id="pnTFilas">${['motivo', 'referencia', 'origen', 'proceso', 'linea', 'lote', 'mes'].map(d => opt(d, DIM[d].titulo + (d === 'proceso' || d === 'linea' ? lado : ''), tablaFilas)).join('')}</select></label>
        <label class="pn-f"><span>Columnas</span><select id="pnTCols">${opt('', 'Ninguna (solo totales)', tablaCols)}${tablaFilas !== 'origen' ? opt('origen', 'Origen', tablaCols) : ''}${tablaFilas !== 'mes' ? opt('mes', 'Mes', tablaCols) : ''}</select></label>
        <p class="pn-nota">${vistas.tablas === 'graficas' ? 'Toca una barra para filtrar todo el módulo por ella.' : 'Toca un encabezado para ordenar y una fila para filtrar todo el módulo por ella.'}</p>
      </div>
      <div id="pnTablaCuerpo"></div>`;
    $('pnTFilas').addEventListener('change', () => { tablaFilas = $('pnTFilas').value; if (tablaCols === tablaFilas) tablaCols = ''; tablaOrden = { col: null, asc: false }; cargarTabla(); });
    $('pnTCols').addEventListener('change', () => { tablaCols = $('pnTCols').value; tablaOrden = { col: null, asc: false }; cargarTabla(); });
  }
  // Tablas en vista "Gráficas": las primeras 20 filas como barras horizontales;
  // con columnas (origen o mes), apiladas.
  const MAX_FILAS_GRAFICA = 20;
  const AZULES_MES = ['#111b43', '#1a2864', '#233685', '#2c43a2', '#3a56b4', '#5f76cd', '#8799da', '#b0bce6', '#0071bc', '#1046b1', '#9aa3b2', '#c6ccd8'];
  function pintarTablaGrafica() {
    const t = ultimaTabla;
    const lista = t.filas.slice(0, MAX_FILAS_GRAFICA);
    const titulo = DIM[t.filasDe].titulo;
    const nomFila = (g) => (t.filasDe === 'mes' ? nombreMes(g.nombre) : g.nombre);
    $('pnTablaCuerpo').innerHTML = `
      <div class="pn-tabla-res"><b>${t.totalFilas.toLocaleString('es-CO')}</b> ${esc(titulo.toLowerCase())}(s) distintos · ${num(t.cantidad)} unidades en ${t.registros.toLocaleString('es-CO')} registros${t.totalFilas > lista.length ? ` · la gráfica muestra los primeros ${lista.length}` : ''}</div>
      <section class="lt-card pn-panel-g">
        <div class="pn-canvas" style="height:${Math.max(220, lista.length * 30 + (t.columnas.length ? 90 : 50))}px"><canvas id="gTabla" role="img" aria-label="Gráfica por ${esc(titulo)}"></canvas></div>
      </section>
      <p class="lt-ayuda">Para ver todas las filas con su % del total y % acumulado, cambia a "Barras".</p>`;
    if (typeof Chart === 'undefined') return;
    configurarChart();
    const total = lista.reduce((s, g) => s + g.cantidad, 0);
    const datasets = t.columnas.length
      ? t.columnas.map((c, i) => ({
        label: t.columnasDe === 'mes' ? nombreMes(c.nombre) : c.nombre,
        data: lista.map(g => (g.celdas || {})[c.clave] || 0),
        backgroundColor: t.columnasDe === 'origen' ? (COLOR_ORIGEN[c.clave] || AZUL) : AZULES_MES[i % AZULES_MES.length],
        maxBarThickness: 24,
      }))
      : [{ label: 'Unidades', data: lista.map(g => g.cantidad), backgroundColor: t.filasDe === 'origen' ? lista.map(g => COLOR_ORIGEN[g.clave] || AZUL) : AZUL, borderRadius: 3, maxBarThickness: 24 }];
    graficas.push(new Chart($('gTabla'), {
      type: 'bar',
      data: { labels: lista.map(nomFila), datasets },
      options: {
        indexAxis: 'y', maintainAspectRatio: false,
        scales: { x: { stacked: true, grid: { color: REJILLA }, beginAtZero: true, ticks: { callback: (v) => num(v) } }, y: { stacked: true, grid: { display: false }, ticks: { callback(v) { const s2 = this.getLabelForValue(v); return s2.length > 24 ? s2.slice(0, 23) + '…' : s2; } } } },
        plugins: {
          legend: { display: t.columnas.length > 0, position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } },
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${num(c.parsed.x)}`, footer: (it) => { const g = lista[it[0].dataIndex]; return `Total: ${num(g.cantidad)} · ${pct(g.porcentaje)} del total · ${g.registros.toLocaleString('es-CO')} reg.`; } } },
        },
        onClick: (ev, el) => { if (el.length) { const g = lista[el[0].index]; filtrarPor(t.filasDe, g.clave, g.nombre); } },
      },
    }));
  }

  function pintarTabla() {
    destruirGraficas();
    if (vistas.tablas === 'graficas') { pintarTablaGrafica(); return; }
    const t = ultimaTabla;
    const k = 'cantidad';
    const lista = t.filas.slice();
    if (tablaOrden.col) {
      const c = tablaOrden.col, s = tablaOrden.asc ? 1 : -1;
      const v = (g) => (c === 'nombre' ? String(g.nombre) : c.startsWith('c:') ? ((g.celdas || {})[c.slice(2)] || 0) : g[c]);
      lista.sort((a, b) => { const x = v(a), y = v(b); return (typeof x === 'string' ? x.localeCompare(y, 'es', { numeric: true }) : x - y) * s; });
    }
    const th = (col, txt, cls) => {
      const act = tablaOrden.col === col;
      return `<th class="${cls || ''}${act ? ' ordenada' : ''}" aria-sort="${act ? (tablaOrden.asc ? 'ascending' : 'descending') : 'none'}"><button type="button" data-orden="${esc(col)}">${esc(txt)} <i class="fa-solid ${act ? (tablaOrden.asc ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort'}"></i></button></th>`;
    };
    const nomCol = (c) => (t.columnasDe === 'mes' ? nombreMes(c.nombre) : c.nombre);
    const titulo = DIM[t.filasDe].titulo;
    const nomFila = (g) => (t.filasDe === 'mes' ? nombreMes(g.nombre) : g.nombre);
    // El % acumulado solo tiene sentido en el orden de mayor a menor.
    const mostrarAcum = !tablaOrden.col || (tablaOrden.col === k && !tablaOrden.asc);
    $('pnTablaCuerpo').innerHTML = `
      <div class="pn-tabla-res"><b>${t.totalFilas.toLocaleString('es-CO')}</b> ${esc(titulo.toLowerCase())}(s) distintos · ${num(t.cantidad)} unidades en ${t.registros.toLocaleString('es-CO')} registros${t.sinDato ? ` · ${t.sinDato.toLocaleString('es-CO')} registro(s) sin ${esc(titulo.toLowerCase())}` : ''}${t.recortado ? ` · se muestran los primeros ${t.filas.length}` : ''}</div>
      <div class="pn-tabla-caja">
        <table class="pn-tabla pn-tabla-din">
          <thead><tr>
            <th class="num pn-n">#</th>${th('nombre', titulo, 'pn-col-nombre')}
            ${t.columnas.map(c => th('c:' + c.clave, nomCol(c), 'num')).join('')}
            ${th('cantidad', 'Cantidad', 'num pn-col-total')}${th('registros', 'Registros', 'num')}${th('porcentaje', '% del total', 'num')}
            ${mostrarAcum ? '<th class="num">% acum.</th>' : ''}
          </tr></thead>
          <tbody>${lista.map((g, i) => `
            <tr class="pn-fila-link" data-valor="${esc(g.clave)}" data-texto="${esc(g.nombre)}" tabindex="0">
              <td class="num pn-n">${i + 1}</td>
              <td class="pn-col-nombre">${t.filasDe === 'origen' ? `<span class="pn-punto" style="background:${COLOR_ORIGEN[g.clave] || AZUL}"></span>` : ''}${esc(nomFila(g))}</td>
              ${t.columnas.map(c => { const v = (g.celdas || {})[c.clave]; return `<td class="num${v ? '' : ' pn-cero'}">${v ? num(v) : '–'}</td>`; }).join('')}
              <td class="num pn-col-total">${num(g.cantidad)}</td><td class="num">${g.registros.toLocaleString('es-CO')}</td>
              <td class="num"><span class="pn-pct"><span style="width:${Math.min(100, g.porcentaje)}%"></span></span>${pct(g.porcentaje)}</td>
              ${mostrarAcum ? `<td class="num${g.acumulado - g.porcentaje < 80 ? ' pn-80' : ''}">${pct(g.acumulado)}</td>` : ''}
            </tr>`).join('')}
          </tbody>
          <tfoot><tr>
            <th></th><th class="pn-col-nombre">Total${t.recortado ? ' (mostrados)' : ''}</th>
            ${t.columnas.map(c => `<td class="num">${num(t.totalesCol[c.clave] || 0)}</td>`).join('')}
            <td class="num pn-col-total">${num(lista.reduce((s, g) => s + g.cantidad, 0))}</td><td class="num">${lista.reduce((s, g) => s + g.registros, 0).toLocaleString('es-CO')}</td><td class="num">${t.recortado ? '' : '100 %'}</td>${mostrarAcum ? '<td></td>' : ''}
          </tr></tfoot>
        </table>
      </div>
      <p class="lt-ayuda">${t.columnas.length ? `Las celdas por ${esc(t.columnasDe === 'mes' ? 'mes' : 'origen')} muestran ${esc(unidad())}. ` : ''}% del total y % acumulado se calculan sobre ${esc(unidad())}.${mostrarAcum ? ' Lo resaltado en % acumulado son los que explican el 80 % (Pareto).' : ''}</p>`;
    $('pnTablaCuerpo').querySelectorAll('[data-orden]').forEach(b => b.addEventListener('click', () => {
      const c = b.dataset.orden;
      tablaOrden = tablaOrden.col === c ? { col: c, asc: !tablaOrden.asc } : { col: c, asc: c === 'nombre' };
      pintarTabla();
    }));
    $('pnTablaCuerpo').querySelectorAll('.pn-fila-link').forEach(tr => {
      const ir = () => filtrarPor(t.filasDe, tr.dataset.valor, tr.dataset.texto);
      tr.addEventListener('click', ir);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') ir(); });
    });
  }

  // ------------------------------------------------------------ Registros
  async function cargarRegistros(pagina) {
    const turno = ++secuencia;
    if (pagina === 1) cargando('pnRegistros', 'Buscando…');
    try {
      const r = await api('/api/pnc/buscar?' + parametros({ pagina }));
      if (turno !== secuencia) return;
      pintarEstado(r.estado);
      filas = pagina === 1 ? r.filas : filas.concat(r.filas);
      ultimo = r;
      vigente.registros = true;
      pintarRegistros();
    } catch (e) { if (turno === secuencia) errorEn('pnRegistros', e); }
  }
  function detalle(x) {
    const partes = [];
    const lp = [x.linea, x.proceso].filter(Boolean).join(' · ');
    if (lp) partes.push(`<span>${esc(lp)}</span>`);
    const rp = [x.lineaReporta, x.procesoReporta].filter(Boolean).join(' · ');
    if (rp) partes.push(`<span><em>Reporta:</em> ${esc(rp)}</span>`);
    if (x.operario) partes.push(`<span><em>Operario:</em> ${esc(x.operario)}</span>`);
    if (x.cromadora) partes.push(`<span><em>Cromadora:</em> ${esc(x.cromadora)}</span>`);
    if (x.estado) partes.push(`<span><em>Estado:</em> ${esc(x.estado)}</span>`);
    if (x.observaciones) partes.push(`<span class="pn-obs">${esc(x.observaciones)}</span>`);
    return partes.join('') || '<span class="pn-vacio">—</span>';
  }
  function pintarRegistros() {
    const r = ultimo;
    if (!r.total) { vacio('pnRegistros'); return; }
    const faltan = r.total - filas.length;
    $('pnRegistros').innerHTML = `
      <div class="pn-tabla-res"><b>${r.total.toLocaleString('es-CO')}</b> registros · ${num(r.cantidad)} unidades · del más reciente al más antiguo</div>
      <div class="pn-tabla-caja">
        <table class="pn-tabla">
          <thead><tr><th>Fecha</th><th>Origen</th><th>Referencia</th><th>Lote</th><th class="num">Cant.</th><th>Motivo</th><th>Detalle</th></tr></thead>
          <tbody>${filas.map(x => `
            <tr>
              <td class="pn-fecha">${esc(fechaCorta(x.fecha))}</td>
              <td><span class="pn-chip">${esc(x.origen)}</span></td>
              <td class="pn-ref">${esc(x.referencia || '—')}</td>
              <td class="pn-lote">${x.lote ? esc(x.lote) : (x.loteProduccion ? '' : '<span class="pn-vacio">—</span>')}${x.loteProduccion ? `<small>Prod.: ${esc(x.loteProduccion)}</small>` : ''}</td>
              <td class="num">${num(x.cantidad)}</td>
              <td class="pn-motivo">${esc(x.motivo || '—')}</td>
              <td class="pn-det">${detalle(x)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${faltan > 0 ? `<button type="button" class="lt-btn lt-btn-sec pn-mas" id="pnMas"><i class="fa-solid fa-angles-down"></i> Ver ${Math.min(faltan, r.porPagina).toLocaleString('es-CO')} más (faltan ${faltan.toLocaleString('es-CO')})</button>` : ''}
      <p class="lt-ayuda">En Locales la columna Lote trae la línea; en Internacional casi siempre viene vacía.</p>`;
    const mas = $('pnMas');
    if (mas) mas.addEventListener('click', () => { mas.disabled = true; cargarRegistros(r.pagina + 1); });
  }

  // ------------------------------------------------------------ eventos
  function enlazar() {
    const input = $('pnQ');
    input.addEventListener('input', () => { pedirSugerencias(); if (!input.value && F.q) { F.q = ''; cambio(); } });
    input.addEventListener('keydown', (e) => {
      if ($('pnSug').hidden || !sugerencias.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); activa = (activa + 1) % sugerencias.length; pintarSug(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); activa = (activa - 1 + sugerencias.length) % sugerencias.length; pintarSug(); }
      else if (e.key === 'Escape') cerrarSug();
      else if (e.key === 'Enter' && activa >= 0) { e.preventDefault(); elegir(sugerencias[activa]); }
    });
    input.addEventListener('blur', () => setTimeout(cerrarSug, 150));
    $('pnForm').addEventListener('submit', (e) => { e.preventDefault(); cerrarSug(); ++secuenciaSug; F.q = input.value.trim(); cambio(); });

    document.querySelectorAll('.pn-periodos button').forEach(b => b.addEventListener('click', () => {
      aplicarPeriodo(b.dataset.periodo);
      if (b.dataset.periodo === 'personalizado') { $('pnDesde').focus(); return; }
      cambio();
    }));
    $('pnAnio').addEventListener('change', () => {
      const a = $('pnAnio').value;
      if (!a) { aplicarPeriodo('mes'); cambio(); return; }
      F.anio = a;
      aplicarPeriodo('anioSel');
      cambio();
    });
    ['pnDesde', 'pnHasta'].forEach(id => $(id).addEventListener('change', () => { F.desde = $('pnDesde').value; F.hasta = $('pnHasta').value; F.periodo = 'personalizado'; cambio(); }));
    $('pnOrigen').addEventListener('change', () => { F.origen = $('pnOrigen').value; cambio(); });
    // Motivo, proceso y línea: campo con lista para buscar entre muchas opciones.
    const conLista = (id, campo, listaDe) => $(id).addEventListener('change', () => {
      const v = $(id).value.trim();
      if (v && !listaDe().some(o => clave(o.valor) === clave(v))) { toast(`"${v}" no está en la lista; elige una opción sugerida`, 'error'); $(id).value = F[campo]; return; }
      F[campo] = v;
      cambio();
    });
    conLista('pnMotivo', 'motivo', () => opciones.motivos);
    conLista('pnProceso', 'proceso', () => opciones.procesos[F.lado] || []);
    conLista('pnLinea', 'linea', () => opciones.lineas[F.lado] || []);
    $('pnMasFiltros').addEventListener('click', () => mostrarMasFiltros($('pnFiltrosExtra').hidden));
    document.querySelectorAll('[data-lado]').forEach(b => b.addEventListener('click', () => {
      if (F.lado === b.dataset.lado) return;
      F.lado = b.dataset.lado;
      F.proceso = ''; F.linea = '';   // los valores cambian de un lado al otro
      sincronizarControles();
      llenarListas();
      cambio();
    }));
    // Barras / Gráficas: repinta la pestaña actual con los datos ya cargados.
    document.querySelectorAll('[data-vista]').forEach(b => b.addEventListener('click', () => {
      if (pestana === 'registros' || vistas[pestana] === b.dataset.vista) return;
      vistas[pestana] = b.dataset.vista;
      marcarVista();
      if (!vigente[pestana]) { cargarPestana(); return; }
      if (pestana === 'resumen' && ultimoAnalisis) pintarResumen(ultimoAnalisis);
      else if (pestana === 'rankings' && ultimoAnalisis) pintarRankings(ultimoAnalisis);
      else if (pestana === 'tablas' && ultimaTabla) { const nota = $('pnTablas').querySelector('.pn-tabla-ctl .pn-nota'); if (nota) nota.textContent = vistas.tablas === 'graficas' ? 'Toca una barra para filtrar todo el módulo por ella.' : 'Toca un encabezado para ordenar y una fila para filtrar todo el módulo por ella.'; pintarTabla(); }
      else cargarPestana();
    }));
    document.querySelectorAll('.pn-tab').forEach(t => t.addEventListener('click', () => cambiarPestana(t.dataset.tab)));
    $('pnVerArchivos').addEventListener('click', () => {
      const ver = $('pnFuentes').hidden;
      $('pnFuentes').hidden = !ver;
      $('pnVerArchivos').setAttribute('aria-expanded', ver ? 'true' : 'false');
    });
    $('pnActualizar').addEventListener('click', actualizarDatos);
  }

  // ------------------------------------------------------------ inicio
  async function init() {
    token = localStorage.getItem('token');
    if (!token) { mostrarLogin(); return; }
    let me;
    try {
      const res = await fetch('/api/me', { headers: { Authorization: 'Bearer ' + token } });
      if (!res.ok) throw new Error('sesión');
      me = await res.json();
    } catch (e) { localStorage.removeItem('token'); token = null; mostrarLogin(); return; }
    usuarioActual = { id: me.id, nombre: me.nombre || me.usuario, rol: me.rol };
    await cargarPermisosDelUsuario();
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Productos no conformes.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    enlazar();
    aplicarPeriodo('mes');
    pintarChips();
    await cargarEstado();
    cambiarPestana('resumen');
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'pnc.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
