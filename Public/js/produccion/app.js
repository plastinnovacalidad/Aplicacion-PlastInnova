// ========================================================================
// Producción (05/12/2026, pedido por Julio).
//
// Lo producido en planta, leído directamente de los 9 libros de rendimiento
// (Fábricas 1-4, Nacional, Internacional, Superficie, Cableado e Inyección),
// sin Excel ni base de datos. Misma organización que Productos no conformes
// (js/pnc/app.js) para que se usen igual:
//   - Filtros para todas las pestañas: búsqueda, periodo, origen, operación
//     y (en "Más filtros") línea. Por defecto solo cuenta la OPERACIÓN FINAL
//     de cada origen (sumar todas las etapas repetiría el mismo lote).
//   - Resumen, Rankings, Tablas y % No conforme, cada una como "Barras" o
//     "Gráficas"; Registros es la lista de entregas.
//   - % No conforme: PNC ÷ producido (cruce con Productos no conformes; pide
//     también permiso de ese módulo).
// Tocar una barra, una gráfica o una fila aplica ese filtro en todo el módulo.
// Backend: routes/produccion.js y utils/produccionDirecto.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['produccion.consultar', 'produccion.actualizar'];
  const API = '/api/produccion/';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  // Mismos colores que en Productos no conformes para los orígenes que
  // comparten (Nacional = Locales), del CHART_COLORS del design system.
  const ORDEN_ORIGENES = ['f1', 'f2', 'f3', 'f4', 'nac', 'int', 'iny', 'cab', 'sup'];
  const COLOR_ORIGEN = { f1: '#2c43a2', f2: '#ff0000', f3: '#0071bc', f4: '#b0bce6', nac: '#009245', int: '#f7931e', iny: '#8799da', cab: '#9aa3b2', sup: '#1a2864' };
  const AZUL = '#2c43a2', ROJO = '#df0000', REJILLA = '#dfe3ea', MUTED = '#6e7787';
  const DIM = {
    origen: { titulo: 'Origen', icono: 'fa-industry' },
    referencia: { titulo: 'Referencia', icono: 'fa-barcode' },
    linea: { titulo: 'Línea / máquina', icono: 'fa-diagram-project' },
    operacion: { titulo: 'Operación', icono: 'fa-gears' },
    lote: { titulo: 'Lote', icono: 'fa-boxes-stacked' },
    mes: { titulo: 'Mes', icono: 'fa-calendar' },
  };

  // ------------------------------------------------------------ estado
  const F = { q: '', origen: '', linea: '', operacion: '', periodo: 'mes', anio: '', desde: '', hasta: '' };
  const vistas = { resumen: 'graficas', rankings: 'barras', tablas: 'barras', noconforme: 'barras' };
  let pestana = 'resumen';
  let tablaFilas = 'referencia', tablaCols = '';
  let tablaOrden = { col: null, asc: false };
  let ncOrden = { col: 'pnc', asc: false };
  let nombresOrigen = {};
  let opciones = { anios: [], lineas: [], operaciones: [], finales: [] };
  let puedeActualizar = false, puedeVerPnc = false;
  const vigente = { resumen: false, rankings: false, tablas: false, noconforme: false, registros: false };
  let secuencia = 0;
  let graficas = [];
  let ultimoAnalisis = null, ultimaTabla = null, ultimoNc = null;
  let filas = [], ultimo = null;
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
  async function api(ruta, opciones = {}) {
    const o = { ...opciones, headers: { ...(opciones.headers || {}), Authorization: 'Bearer ' + token } };
    const res = await fetch(API + ruta, o);
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró. Vuelve a iniciar sesión.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }
  const clave = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
  const num = (v) => (v == null ? '' : Math.round(v).toLocaleString('es-CO'));
  const pct = (v, dec = 1) => (v == null ? '—' : (Math.round(v * 10 ** dec) / 10 ** dec).toLocaleString('es-CO', { maximumFractionDigits: dec }) + ' %');
  function fechaCorta(iso) { if (!iso) return '—'; const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; }
  function fechaHora(iso) {
    if (!iso) return '';
    const d = new Date(iso); const h = d.getHours(), m = d.getMinutes();
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const nombreMes = (am) => { const [a, m] = String(am).split('-'); return m ? `${MESES[Number(m) - 1]} ${a}` : am; };
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const corta = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

  // ------------------------------------------------------------ periodo
  const NOMBRE_PERIODO = { semAnterior: 'Semana anterior', mesAnterior: 'Mes anterior', mes: 'Mes actual', anio: 'Este año', personalizado: 'Fechas' };
  function aplicarPeriodo(p) {
    const hoy = new Date();
    F.periodo = p;
    if (p === 'semAnterior') {
      const lunes = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - ((hoy.getDay() + 6) % 7) - 7);
      F.desde = isoLocal(lunes);
      F.hasta = isoLocal(new Date(lunes.getFullYear(), lunes.getMonth(), lunes.getDate() + 6));
    }
    else if (p === 'mesAnterior') { F.desde = isoLocal(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)); F.hasta = isoLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 0)); }
    // "Mes actual" y "Este año" llegan hasta hoy (no entran fechas mal digitadas a futuro).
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
  const textoOperacion = () => (F.operacion === '*' ? 'Todas las operaciones' : F.operacion ? `Operación: ${F.operacion}` : 'Operación final');

  function parametros(extra) {
    const p = { q: clave(F.q), origen: F.origen, linea: F.linea, operacion: F.operacion, desde: F.desde, hasta: F.hasta, ...(extra || {}) };
    return new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v != null)).toString();
  }

  // ------------------------------------------------------------ filtros activos
  function pintarChips() {
    const chips = [];
    chips.push(`<span class="pn-chip-periodo"><i class="fa-regular fa-calendar"></i> ${esc(textoPeriodo())}</span>`);
    if (!F.operacion) chips.push('<span class="pn-chip-periodo pd-chip-final"><i class="fa-solid fa-flag-checkered"></i> Operación final</span>');
    const quitar = (campo, texto) => chips.push(`<button type="button" class="pn-chip-filtro" data-quitar="${campo}" aria-label="Quitar filtro ${esc(texto)}">${esc(texto)} <i class="fa-solid fa-xmark"></i></button>`);
    if (F.q) quitar('q', `Búsqueda: ${F.q}`);
    if (F.origen) quitar('origen', `Origen: ${nombresOrigen[F.origen] || F.origen}`);
    if (F.operacion) quitar('operacion', textoOperacion());
    if (F.linea) quitar('linea', `Línea: ${F.linea}`);
    if (F.q || F.origen || F.operacion || F.linea) chips.push('<button type="button" class="pn-btn-txt" data-quitar="todo">Quitar filtros</button>');
    $('pnChips').innerHTML = chips.join('');
    $('pnChips').querySelectorAll('[data-quitar]').forEach(b => b.addEventListener('click', () => {
      const c = b.dataset.quitar;
      if (c === 'todo') { F.q = F.origen = F.operacion = F.linea = ''; } else F[c] = '';
      sincronizarControles();
      cambio();
    }));
  }
  function sincronizarControles() {
    $('pnQ').value = F.q; $('pnOrigen').value = F.origen; $('pnLinea').value = F.linea;
    const sel = $('pnOperacion');
    if (F.operacion && F.operacion !== '*' && ![...sel.options].some(o => o.value === F.operacion)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(F.operacion)}">${esc(F.operacion)}</option>`);
    sel.value = F.operacion;
    if (F.linea) mostrarMasFiltros(true);
  }
  function mostrarMasFiltros(si) {
    $('pnFiltrosExtra').hidden = !si;
    $('pnMasFiltros').setAttribute('aria-expanded', si ? 'true' : 'false');
    $('pnMasFiltros').classList.toggle('activa', si);
  }
  function llenarListas() {
    $('pnListaLineas').innerHTML = opciones.lineas.map(v => `<option value="${esc(v.valor)}">`).join('');
    const sel = $('pnOperacion');
    const html = '<option value="">Operación final de cada origen</option><option value="*">Todas las operaciones (suma cada etapa)</option>'
      + `<optgroup label="Una operación">${opciones.operaciones.map(o => `<option value="${esc(o.valor)}">${esc(o.valor)}</option>`).join('')}</optgroup>`;
    if (sel.dataset.firma !== html) { sel.dataset.firma = html; sel.innerHTML = html; sel.value = F.operacion; }
    $('pnFinales').innerHTML = '<b>Operación final que se cuenta por defecto:</b> ' + opciones.finales.map(o => `${esc(o.nombre)}: ${esc(o.final ? o.final.join(' y ') : 'todo (una sola etapa)')}`).join(' · ');
  }

  function filtrarPor(dim, valor, texto) {
    if (dim === 'mes') {
      const [a, m] = valor.split('-').map(Number);
      aplicarPeriodo('personalizado');
      F.desde = isoLocal(new Date(a, m - 1, 1)); F.hasta = isoLocal(new Date(a, m, 0));
      $('pnDesde').value = F.desde; $('pnHasta').value = F.hasta;
    } else if (dim === 'origen') F.origen = valor;
    else if (dim === 'referencia' || dim === 'lote') F.q = texto || valor;
    else if (dim === 'linea') { F.linea = texto || valor; mostrarMasFiltros(true); }
    else if (dim === 'operacion') F.operacion = texto || valor;
    sincronizarControles();
    cambio();
    toast(`Filtro aplicado: ${DIM[dim] ? DIM[dim].titulo : dim} ${dim === 'mes' ? nombreMes(valor) : (texto || valor)}`, 'ok');
  }
  function cambio() {
    for (const k of Object.keys(vigente)) vigente[k] = false;
    pintarChips();
    cargarPestana();
  }

  // ------------------------------------------------------------ estado de los archivos
  function pintarEstado(e) {
    if (!e) return;
    if (e.actualizando && !e.actualizado) $('pnEstadoTexto').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Leyendo los archivos de producción…';
    else if (e.actualizado) $('pnEstadoTexto').innerHTML = `<i class="fa-solid fa-database"></i> Datos leídos: <b>${esc(fechaHora(e.actualizado))}</b> · ${e.registros.toLocaleString('es-CO')} registros${e.actualizando ? ' · <i class="fa-solid fa-spinner fa-spin"></i> actualizando…' : ''}`;
    const conError = (e.origenes || []).filter(o => o.error);
    $('pnAviso').hidden = !conError.length;
    $('pnAviso').innerHTML = conError.map(o => `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>${esc(o.nombre)}:</b> ${esc(o.error)}${o.registros ? ` Se muestran los datos leídos antes (${o.registros.toLocaleString('es-CO')} registros).` : ''}</div>`).join('');
    $('pnFuentes').innerHTML = `<table class="lt-tabla-or"><thead><tr><th>Origen</th><th>Guardado en la NAS</th><th class="num">Registros</th></tr></thead><tbody>${(e.origenes || []).map(o => `
      <tr><td><span class="pn-punto" style="background:${COLOR_ORIGEN[o.id] || AZUL}"></span>${esc(o.nombre)}<span class="archivo">${esc(o.archivo)}</span>${o.error ? `<span class="error">${esc(o.error)}</span>` : ''}${o.faltantes ? `<span class="error">Columnas que ya no están en el archivo: ${esc(o.faltantes.join(', '))}</span>` : ''}${o.sinCantidad ? `<span class="archivo">${o.sinCantidad} registro(s) con la cantidad escrita como texto (ej. "20 mil", "500Kg"): quedan sin cantidad.</span>` : ''}</td>
      <td>${o.modificado ? esc(fechaHora(o.modificado)) : '—'}</td><td class="num">${o.registros.toLocaleString('es-CO')}</td></tr>`).join('')}</tbody></table>`;
    if (e.origenes) {
      nombresOrigen = Object.fromEntries(e.origenes.map(o => [o.id, o.nombre]));
      const sel = $('pnOrigen');
      if (sel.options.length !== e.origenes.length + 1) {
        sel.innerHTML = '<option value="">Todos</option>' + e.origenes.map(o => `<option value="${esc(o.id)}">${esc(o.nombre)}</option>`).join('');
        sel.value = F.origen;
      }
    }
    if (e.lineas) { opciones = { anios: e.anios || [], lineas: e.lineas, operaciones: e.operaciones || [], finales: e.finales || [] }; llenarListas(); }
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
      const e = await api('estado');
      puedeActualizar = !!e.puedeActualizar;
      puedeVerPnc = !!e.puedeVerPnc;
      $('pnTabNc').hidden = !puedeVerPnc;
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
      const r = await api('actualizar', { method: 'POST' });
      pintarEstado(r.estado);
      const errores = (r.estado.origenes || []).filter(o => o.error).length;
      toast(errores ? `Datos actualizados; ${errores} archivo(s) no se pudieron leer` : 'Datos actualizados', errores ? 'error' : 'ok');
      cambio();
    } catch (e) { toast(e.message, 'error'); } finally { delete b.dataset.ocupado; b.disabled = false; b.innerHTML = antes; }
  }

  // ------------------------------------------------------------ sugerencias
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
        const r = await api('sugerencias?q=' + encodeURIComponent(q));
        if (turno !== secuenciaSug) return;
        sugerencias = r.sugerencias || []; activa = -1; pintarSug();
      } catch (e) { if (turno === secuenciaSug) cerrarSug(); }
    }, 200);
  }

  // ------------------------------------------------------------ pestañas
  const PANELES = { resumen: 'pnResumen', rankings: 'pnRankings', tablas: 'pnTablas', noconforme: 'pnNoconforme', registros: 'pnRegistros' };
  function cambiarPestana(p) {
    pestana = p;
    document.querySelectorAll('.pn-tab').forEach(t => {
      const sel = t.dataset.tab === p;
      t.classList.toggle('activa', sel);
      t.setAttribute('aria-selected', sel ? 'true' : 'false');
    });
    for (const [k, id] of Object.entries(PANELES)) $(id).hidden = k !== p;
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
    if (pestana === 'resumen') cargarAnalisis('resumen');
    else if (pestana === 'rankings') cargarAnalisis('rankings');
    else if (pestana === 'tablas') cargarTabla();
    else if (pestana === 'noconforme') cargarNc();
    else cargarRegistros(1);
  }
  const cargando = (id) => { $(id).innerHTML = '<div class="pn-cargando" aria-busy="true"><div class="pn-esq"></div><div class="pn-esq"></div><div class="pn-esq corto"></div><span class="pn-sr">Cargando…</span></div>'; };
  const vacio = (id) => { $(id).innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No hay producción con estos filtros. Prueba con otro periodo o quita algún filtro.</div>'; };
  const errorEn = (id, e) => { $(id).innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`; };
  function destruirGraficas() { graficas.forEach(g => g.destroy()); graficas = []; }
  function configurarChart() {
    Chart.defaults.font.family = "'Rubik', 'Segoe UI', sans-serif";
    Chart.defaults.color = MUTED;
  }

  // ------------------------------------------------------------ barras de texto (reutilizadas)
  // lista: [{clave, nombre, cantidad, registros, pctBuenas?}] ; extra(g) = texto pequeño opcional.
  function barras(lista, dim, total, extra) {
    if (!lista.length) return `<p class="pn-an-vacio">${dim === 'lote' ? 'Sin lotes en estos registros (Nacional e Internacional no tienen lote).' : 'Sin datos.'}</p>`;
    const max = Math.max(...lista.map(g => g.cantidad), 1);
    return `<ol class="pn-an-barras">${lista.map((g, i) => `
      <li><button type="button" class="pn-an-fila" data-dim="${dim}" data-valor="${esc(g.clave)}" data-texto="${esc(g.nombre)}" title="Filtrar por ${esc(g.nombre)}"${g.otros ? ' disabled' : ''}>
        <span class="pn-an-pos">${g.otros ? '' : i + 1}</span>
        <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(dim === 'mes' ? nombreMes(g.nombre) : g.nombre)}</span>
          <span class="pn-an-riel"><span class="pn-an-barra" style="width:${Math.max(2, Math.round(g.cantidad / max * 100))}%;${dim === 'origen' ? `background:${COLOR_ORIGEN[g.clave] || AZUL}` : ''}${g.otros ? 'background:#c6ccd8' : ''}"></span></span></span>
        <span class="pn-an-num"><b>${num(g.cantidad)}</b><small>${extra ? extra(g) : `${pct(g.cantidad / (total || 1) * 100)} · ${g.registros.toLocaleString('es-CO')} reg.`}</small></span>
      </button></li>`).join('')}</ol>`;
  }
  function enlazarFiltros(cont) {
    cont.querySelectorAll('[data-dim]').forEach(b => b.addEventListener('click', () => { if (!b.disabled) filtrarPor(b.dataset.dim, b.dataset.valor, b.dataset.texto); }));
  }
  function graficaHorizontal(canvas, lista, dim, total, opc = {}) {
    if (typeof Chart === 'undefined' || !canvas) return;
    configurarChart();
    const valor = opc.valor || (g => g.cantidad);
    graficas.push(new Chart(canvas, {
      type: 'bar',
      data: { labels: lista.map(g => (dim === 'mes' ? nombreMes(g.nombre) : g.nombre)), datasets: [{ data: lista.map(valor), backgroundColor: dim === 'origen' ? lista.map(g => COLOR_ORIGEN[g.clave || g.id] || AZUL) : (opc.color || AZUL), borderRadius: 3, maxBarThickness: 24 }] },
      options: {
        indexAxis: 'y', maintainAspectRatio: false,
        scales: { x: { grid: { color: REJILLA }, beginAtZero: true, ticks: { callback: opc.eje || ((v) => num(v)) } }, y: { grid: { display: false }, ticks: { callback(v) { return corta(this.getLabelForValue(v), 22); } } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: opc.tooltip || ((c) => `${num(c.parsed.x)} unidades · ${pct(c.parsed.x / (total || 1) * 100)} · ${lista[c.dataIndex].registros.toLocaleString('es-CO')} reg.`) } } },
        onClick: (ev, el) => { if (el.length) { const g = lista[el[0].index]; if (!g.otros) filtrarPor(dim, g.clave || g.id, g.nombre); } },
      },
    }));
  }

  // ------------------------------------------------------------ Resumen y Rankings
  async function cargarAnalisis(p) {
    const turno = ++secuencia;
    const id = PANELES[p];
    destruirGraficas();
    cargando(id);
    try {
      const a = await api('analisis?' + parametros());
      if (turno !== secuencia) return;
      vigente[p] = true;
      ultimoAnalisis = a;
      if (!a.registros) { vacio(id); return; }
      if (p === 'resumen') pintarResumen(a); else pintarRankings(a);
    } catch (e) { if (turno === secuencia) errorEn(id, e); }
  }
  function delta(actual, anterior, puntos) {
    if (anterior == null) return '';
    if (puntos) {   // diferencia en puntos porcentuales (para % de buenas: subir es bueno)
      const d = actual - anterior;
      const cls = Math.abs(d) < 0.05 ? 'igual' : (d > 0 ? 'baja' : 'sube');
      return `<span class="pn-delta ${cls}"><i class="fa-solid ${cls === 'igual' ? 'fa-minus' : (d > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down')}"></i> ${d > 0 ? '+' : ''}${(Math.round(d * 10) / 10).toLocaleString('es-CO')} pts</span>`;
    }
    if (anterior === 0) return '';
    const d = (actual - anterior) / anterior * 100;
    // En producción, más es mejor: sube = verde, baja = rojo.
    const cls = Math.abs(d) < 0.5 ? 'igual' : (d > 0 ? 'baja' : 'sube');
    return `<span class="pn-delta ${cls}"><i class="fa-solid ${cls === 'igual' ? 'fa-minus' : (d > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down')}"></i> ${d > 0 ? '+' : ''}${pct(d)}</span>`;
  }
  function kpis(a) {
    const ant = a.anterior;
    const tRef = a.rankings.referencia.top[0];
    const b = a.buenas || {};
    return `
      <div class="pn-kpis">
        <div class="pn-kpi"><span class="pn-kpi-et">Producido</span><b>${num(a.cantidad)}</b><div class="pn-kpi-pie">${ant ? delta(a.cantidad, ant.cantidad) : ''}${ant ? `<small>vs. ${fechaCorta(ant.desde)} – ${fechaCorta(ant.hasta)}</small>` : '<small>Elige un periodo para comparar</small>'}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Registros de entrega</span><b>${a.registros.toLocaleString('es-CO')}</b><div class="pn-kpi-pie">${ant ? delta(a.registros, ant.registros) : ''}${ant ? `<small>antes: ${ant.registros.toLocaleString('es-CO')}</small>` : ''}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">% de buenas</span><b>${b.pct == null ? '—' : pct(b.pct)}</b><div class="pn-kpi-pie">${ant && ant.buenas && ant.buenas.pct != null && b.pct != null ? delta(b.pct, ant.buenas.pct, true) : ''}<small>${b.real ? `${num(b.buenas)} buenas de ${num(b.real)}` : 'Sin dato de buenas'}</small></div></div>
        <button type="button" class="pn-kpi pn-kpi-link" ${tRef ? `data-dim="referencia" data-valor="${esc(tRef.clave)}" data-texto="${esc(tRef.nombre)}"` : 'disabled'}><span class="pn-kpi-et">Referencia más producida</span><b class="pn-kpi-txt">${esc(tRef ? tRef.nombre : '—')}</b><div class="pn-kpi-pie"><small>${tRef ? `${num(tRef.cantidad)} · ${pct(tRef.cantidad / (a.cantidad || 1) * 100)} del total` : ''}</small></div></button>
      </div>
      ${notas(a)}`;
  }
  function notas(a) {
    return `
      ${a.sinCantidad ? `<p class="lt-ayuda pd-aviso-cant">${a.sinCantidad.toLocaleString('es-CO')} registro(s) sin cantidad numérica no suman (ej. "20 mil", "500Kg").</p>` : ''}
      <p class="pn-nota">${esc(textoOperacion())} · ${esc(textoPeriodo())}. Las unidades de cada proceso no son iguales (una pieza inyectada no es una lámpara): compara mejor dentro de un mismo origen.</p>`;
  }
  function pintarResumen(a) {
    destruirGraficas();
    const total = a.cantidad;
    const lin = a.rankings.linea.top;
    if (vistas.resumen === 'barras') {
      $('pnResumen').innerHTML = kpis(a) + `
        <div class="pn-graficas">
          <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-calendar"></i> Por mes</h3><p>Toca un mes para verlo.</p></header>
            ${barras(a.porMes.map(m => ({ clave: m.mes, nombre: m.mes, cantidad: m.cantidad, registros: m.registros })), 'mes', total, g => `${g.registros.toLocaleString('es-CO')} reg.`)}</section>
          <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-chart-line"></i> Pareto de referencias</h3><p>Top 10 con su % y el % acumulado.</p></header>
            ${barras(a.pareto.filter(g => !g.otros), 'referencia', total, g => `${pct(g.cantidad / (total || 1) * 100)} · acum. ${pct(g.acumulado)}`)}</section>
          <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-industry"></i> Por origen</h3><p>Con el % de buenas donde el archivo lo trae.</p></header>
            ${barras(a.rankings.origen.top, 'origen', total, g => `${pct(g.cantidad / (total || 1) * 100)}${g.pctBuenas != null ? ` · ${pct(g.pctBuenas)} buenas` : ''}`)}</section>
          <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-diagram-project"></i> Por línea / máquina</h3><p>Top 10.</p></header>
            ${barras(lin, 'linea', total)}</section>
        </div>`;
      enlazarFiltros($('pnResumen'));
      return;
    }
    $('pnResumen').innerHTML = kpis(a) + `
      <div class="pn-graficas">
        <section class="lt-card pn-panel-g pn-ancho"><header><h3><i class="fa-solid fa-calendar"></i> Tendencia por mes</h3><p>Unidades por origen. Toca una barra para ver ese mes.</p></header>
          <div class="pn-canvas pn-alto"><canvas id="gMes" role="img" aria-label="Tendencia por mes"></canvas></div></section>
        <section class="lt-card pn-panel-g pn-ancho"><header><h3><i class="fa-solid fa-chart-line"></i> Pareto de referencias</h3><p>Las 10 referencias más producidas y el % acumulado sobre todo lo producido${(() => { const u = a.pareto.filter(g => !g.otros).slice(-1)[0]; return u ? ` (entre las 10 suman ${pct(u.acumulado)})` : ''; })()}.</p></header>
          <div class="pn-canvas pn-alto"><canvas id="gPareto" role="img" aria-label="Pareto de referencias"></canvas></div></section>
        <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-industry"></i> Por origen</h3><p>Toca una barra para filtrar.</p></header>
          <div class="pn-canvas"><canvas id="gOrigen" role="img" aria-label="Por origen"></canvas></div></section>
        <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-diagram-project"></i> Por línea / máquina</h3><p>Top 10. Toca una barra para filtrar.</p></header>
          <div class="pn-canvas"><canvas id="gLinea" role="img" aria-label="Por línea"></canvas></div></section>
      </div>`;
    enlazarFiltros($('pnResumen'));
    if (typeof Chart === 'undefined') return;
    configurarChart();
    const meses = a.porMes.map(m => m.mes);
    const presentes = ORDEN_ORIGENES.filter(id => a.porMes.some(m => m.porOrigen[id]));
    graficas.push(new Chart($('gMes'), {
      type: 'bar',
      data: { labels: meses.map(nombreMes), datasets: presentes.map(id => ({ label: nombresOrigen[id] || id, data: a.porMes.map(m => m.porOrigen[id] || 0), backgroundColor: COLOR_ORIGEN[id], borderRadius: 2, maxBarThickness: 56 })) },
      options: {
        maintainAspectRatio: false,
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, grid: { color: REJILLA }, ticks: { callback: (v) => num(v) } } },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${num(c.parsed.y)}`, footer: (it) => `Total: ${num(it.reduce((t, c) => t + c.parsed.y, 0))}` } } },
        onClick: (ev, el) => { if (el.length) filtrarPor('mes', meses[el[0].index]); },
      },
    }));
    // Sin la barra "Otras": la producción se reparte en cientos de referencias
    // y esa barra no dejaba ver el top 10 (el % acumulado sí la tiene en cuenta).
    const par = a.pareto.filter(g => !g.otros);
    graficas.push(new Chart($('gPareto'), {
      data: {
        labels: par.map(g => g.nombre),
        datasets: [
          { type: 'bar', label: 'unidades', data: par.map(g => g.cantidad), backgroundColor: par.map(g => (g.otros ? '#c6ccd8' : AZUL)), borderRadius: 3, yAxisID: 'y', order: 2, maxBarThickness: 48 },
          { type: 'line', label: '% acumulado', data: par.map(g => g.acumulado), borderColor: ROJO, backgroundColor: ROJO, pointRadius: 3, tension: 0, yAxisID: 'y1', order: 1 },
        ],
      },
      options: {
        maintainAspectRatio: false,
        scales: {
          x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 50, minRotation: 30, callback(v) { return corta(this.getLabelForValue(v), 22); } } },
          y: { beginAtZero: true, grid: { color: REJILLA }, ticks: { callback: (v) => num(v) } },
          y1: { position: 'right', min: 0, max: 100, grid: { display: false }, ticks: { callback: (v) => v + ' %' } },
        },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } }, tooltip: { callbacks: { label: (c) => (c.dataset.yAxisID === 'y1' ? `Acumulado: ${pct(c.parsed.y)}` : `${num(c.parsed.y)} unidades`) } } },
        onClick: (ev, el) => { if (el.length && !par[el[0].index].otros) filtrarPor('referencia', par[el[0].index].clave, par[el[0].index].nombre); },
      },
    }));
    graficaHorizontal($('gOrigen'), a.rankings.origen.top, 'origen', total);
    graficaHorizontal($('gLinea'), lin, 'linea', total);
  }
  function pintarRankings(a) {
    destruirGraficas();
    const total = a.cantidad;
    const conGraficas = vistas.rankings === 'graficas';
    const tarjeta = (d) => {
      const r = a.rankings[d];
      const lista = d === 'mes' ? r.top.slice().sort((x, y) => x.clave.localeCompare(y.clave)) : r.top;
      return `<section class="lt-card pn-an-top">
        <header><h3><i class="fa-solid ${DIM[d].icono}"></i> ${esc(DIM[d].titulo)}</h3><span>${r.total.toLocaleString('es-CO')} distintos</span></header>
        ${conGraficas && lista.length ? `<div class="pn-canvas" style="height:${Math.max(140, lista.length * 30 + 40)}px"><canvas data-grafica="${d}" role="img" aria-label="${esc(DIM[d].titulo)}"></canvas></div>` : barras(lista, d, total, d === 'origen' ? (g => `${pct(g.cantidad / (total || 1) * 100)}${g.pctBuenas != null ? ` · ${pct(g.pctBuenas)} buenas` : ''}`) : null)}
        ${r.total > r.top.length && d !== 'mes' ? `<button type="button" class="lt-btn lt-btn-sec pn-ver-todo" data-ver="${d}"><i class="fa-solid fa-table"></i> Ver los ${r.total.toLocaleString('es-CO')} en Tablas</button>` : ''}
      </section>`;
    };
    $('pnRankings').innerHTML = `${notas(a)}
      <div class="pn-an-grid">${['referencia', 'origen', 'linea', 'operacion', 'lote', 'mes'].map(tarjeta).join('')}</div>`;
    enlazarFiltros($('pnRankings'));
    if (conGraficas) $('pnRankings').querySelectorAll('canvas[data-grafica]').forEach(c => {
      const d = c.dataset.grafica;
      const lista = d === 'mes' ? a.rankings.mes.top.slice().sort((x, y) => x.clave.localeCompare(y.clave)) : a.rankings[d].top;
      graficaHorizontal(c, lista, d, total);
    });
    $('pnRankings').querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => {
      tablaFilas = b.dataset.ver; tablaCols = ''; tablaOrden = { col: null, asc: false };
      vigente.tablas = false;
      cambiarPestana('tablas');
    }));
  }

  // ------------------------------------------------------------ Tablas
  const NOTA_TABLA = () => (vistas.tablas === 'graficas' ? 'Toca una barra para filtrar todo el módulo por ella.' : 'Toca un encabezado para ordenar y una fila para filtrar todo el módulo por ella.');
  async function cargarTabla() {
    const turno = ++secuencia;
    destruirGraficas();
    pintarControlesTabla();
    const cuerpo = $('pnTablaCuerpo');
    cuerpo.innerHTML = '<div class="pn-cargando" aria-busy="true"><div class="pn-esq"></div><div class="pn-esq"></div><div class="pn-esq corto"></div></div>';
    try {
      const t = await api('tabla?' + parametros({ filas: tablaFilas, columnas: tablaCols }));
      if (turno !== secuencia) return;
      vigente.tablas = true;
      ultimaTabla = t;
      if (!t.registros) { cuerpo.innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No hay producción con estos filtros.</div>'; return; }
      pintarTabla();
    } catch (e) { if (turno === secuencia) cuerpo.innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`; }
  }
  function pintarControlesTabla() {
    const opt = (v, t, sel) => `<option value="${v}"${v === sel ? ' selected' : ''}>${t}</option>`;
    $('pnTablas').innerHTML = `
      <div class="lt-card pn-tabla-ctl">
        <label class="pn-f"><span>Filas</span><select id="pnTFilas">${['referencia', 'origen', 'linea', 'operacion', 'lote', 'mes'].map(d => opt(d, DIM[d].titulo, tablaFilas)).join('')}</select></label>
        <label class="pn-f"><span>Columnas</span><select id="pnTCols">${opt('', 'Ninguna (solo totales)', tablaCols)}${tablaFilas !== 'origen' ? opt('origen', 'Origen', tablaCols) : ''}${tablaFilas !== 'mes' ? opt('mes', 'Mes', tablaCols) : ''}</select></label>
        <p class="pn-nota" id="pnTNota">${NOTA_TABLA()}</p>
      </div>
      <div id="pnTablaCuerpo"></div>`;
    $('pnTFilas').addEventListener('change', () => { tablaFilas = $('pnTFilas').value; if (tablaCols === tablaFilas) tablaCols = ''; tablaOrden = { col: null, asc: false }; cargarTabla(); });
    $('pnTCols').addEventListener('change', () => { tablaCols = $('pnTCols').value; tablaOrden = { col: null, asc: false }; cargarTabla(); });
  }
  const AZULES_MES = ['#111b43', '#1a2864', '#233685', '#2c43a2', '#3a56b4', '#5f76cd', '#8799da', '#b0bce6', '#0071bc', '#1046b1', '#9aa3b2', '#c6ccd8'];
  function pintarTabla() {
    destruirGraficas();
    const t = ultimaTabla;
    if ($('pnTNota')) $('pnTNota').textContent = NOTA_TABLA();
    const titulo = DIM[t.filasDe].titulo;
    const nomFila = (g) => (t.filasDe === 'mes' ? nombreMes(g.nombre) : g.nombre);
    const nomCol = (c) => (t.columnasDe === 'mes' ? nombreMes(c.nombre) : c.nombre);
    const resumen = `<div class="pn-tabla-res"><b>${t.totalFilas.toLocaleString('es-CO')}</b> ${esc(titulo.toLowerCase())}(s) distintos · ${num(t.cantidad)} unidades en ${t.registros.toLocaleString('es-CO')} registros${t.sinDato ? ` · ${t.sinDato.toLocaleString('es-CO')} registro(s) sin ${esc(titulo.toLowerCase())}` : ''}`;
    if (vistas.tablas === 'graficas') {
      const lista = t.filas.slice(0, 20);
      $('pnTablaCuerpo').innerHTML = `${resumen}${t.totalFilas > lista.length ? ` · la gráfica muestra los primeros ${lista.length}` : ''}</div>
        <section class="lt-card pn-panel-g"><div class="pn-canvas" style="height:${Math.max(220, lista.length * 30 + (t.columnas.length ? 90 : 50))}px"><canvas id="gTabla" role="img" aria-label="Gráfica por ${esc(titulo)}"></canvas></div></section>
        <p class="lt-ayuda">Para ver todas las filas con su % del total, % acumulado y % de buenas, cambia a "Barras".</p>`;
      if (typeof Chart === 'undefined') return;
      configurarChart();
      const datasets = t.columnas.length
        ? t.columnas.map((c, i) => ({ label: nomCol(c), data: lista.map(g => (g.celdas || {})[c.clave] || 0), backgroundColor: t.columnasDe === 'origen' ? (COLOR_ORIGEN[c.clave] || AZUL) : AZULES_MES[i % AZULES_MES.length], maxBarThickness: 24 }))
        : [{ label: 'Unidades', data: lista.map(g => g.cantidad), backgroundColor: t.filasDe === 'origen' ? lista.map(g => COLOR_ORIGEN[g.clave] || AZUL) : AZUL, borderRadius: 3, maxBarThickness: 24 }];
      graficas.push(new Chart($('gTabla'), {
        type: 'bar',
        data: { labels: lista.map(nomFila), datasets },
        options: {
          indexAxis: 'y', maintainAspectRatio: false,
          scales: { x: { stacked: true, grid: { color: REJILLA }, beginAtZero: true, ticks: { callback: (v) => num(v) } }, y: { stacked: true, grid: { display: false }, ticks: { callback(v) { return corta(this.getLabelForValue(v), 24); } } } },
          plugins: { legend: { display: t.columnas.length > 0, position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${num(c.parsed.x)}`, footer: (it) => { const g = lista[it[0].dataIndex]; return `Total: ${num(g.cantidad)} · ${pct(g.porcentaje)} del total · ${g.registros.toLocaleString('es-CO')} reg.`; } } } },
          onClick: (ev, el) => { if (el.length) { const g = lista[el[0].index]; filtrarPor(t.filasDe, g.clave, g.nombre); } },
        },
      }));
      return;
    }
    const lista = t.filas.slice();
    if (tablaOrden.col) {
      const c = tablaOrden.col, s = tablaOrden.asc ? 1 : -1;
      const v = (g) => (c === 'nombre' ? String(g.nombre) : c.startsWith('c:') ? ((g.celdas || {})[c.slice(2)] || 0) : (g[c] == null ? -1 : g[c]));
      lista.sort((a, b) => { const x = v(a), y = v(b); return (typeof x === 'string' ? x.localeCompare(y, 'es', { numeric: true }) : x - y) * s; });
    }
    const th = (col, txt, cls) => {
      const act = tablaOrden.col === col;
      return `<th class="${cls || ''}${act ? ' ordenada' : ''}" aria-sort="${act ? (tablaOrden.asc ? 'ascending' : 'descending') : 'none'}"><button type="button" data-orden="${esc(col)}">${esc(txt)} <i class="fa-solid ${act ? (tablaOrden.asc ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort'}"></i></button></th>`;
    };
    const mostrarAcum = !tablaOrden.col || (tablaOrden.col === 'cantidad' && !tablaOrden.asc);
    $('pnTablaCuerpo').innerHTML = `${resumen}${t.recortado ? ` · se muestran los primeros ${t.filas.length}` : ''}</div>
      <div class="pn-tabla-caja"><table class="pn-tabla pn-tabla-din">
        <thead><tr>
          <th class="num pn-n">#</th>${th('nombre', titulo, 'pn-col-nombre')}
          ${t.columnas.map(c => th('c:' + c.clave, nomCol(c), 'num')).join('')}
          ${th('cantidad', 'Producido', 'num pn-col-total')}${th('registros', 'Registros', 'num')}${th('porcentaje', '% del total', 'num')}
          ${mostrarAcum ? '<th class="num">% acum.</th>' : ''}${th('pctBuenas', '% buenas', 'num')}
        </tr></thead>
        <tbody>${lista.map((g, i) => `
          <tr class="pn-fila-link" data-valor="${esc(g.clave)}" data-texto="${esc(g.nombre)}" tabindex="0">
            <td class="num pn-n">${i + 1}</td>
            <td class="pn-col-nombre">${t.filasDe === 'origen' ? `<span class="pn-punto" style="background:${COLOR_ORIGEN[g.clave] || AZUL}"></span>` : ''}${esc(nomFila(g))}</td>
            ${t.columnas.map(c => { const v = (g.celdas || {})[c.clave]; return `<td class="num${v ? '' : ' pn-cero'}">${v ? num(v) : '–'}</td>`; }).join('')}
            <td class="num pn-col-total">${num(g.cantidad)}</td><td class="num">${g.registros.toLocaleString('es-CO')}</td>
            <td class="num"><span class="pn-pct"><span style="width:${Math.min(100, g.porcentaje)}%"></span></span>${pct(g.porcentaje)}</td>
            ${mostrarAcum ? `<td class="num">${pct(g.acumulado)}</td>` : ''}
            <td class="num${g.pctBuenas != null && g.pctBuenas < 98 ? ' pd-bajo' : ''}">${g.pctBuenas == null ? '<span class="pn-cero">–</span>' : pct(g.pctBuenas)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <th></th><th class="pn-col-nombre">Total${t.recortado ? ' (mostrados)' : ''}</th>
          ${t.columnas.map(c => `<td class="num">${num(t.totalesCol[c.clave] || 0)}</td>`).join('')}
          <td class="num pn-col-total">${num(lista.reduce((s, g) => s + g.cantidad, 0))}</td><td class="num">${lista.reduce((s, g) => s + g.registros, 0).toLocaleString('es-CO')}</td><td class="num">${t.recortado ? '' : '100 %'}</td>${mostrarAcum ? '<td></td>' : ''}<td></td>
        </tr></tfoot>
      </table></div>
      <p class="lt-ayuda">% del total = producido de la fila ÷ producido de todas las filas. % buenas = buenas ÷ producido, solo donde el archivo trae buenas (no Nacional, Internacional, Superficie ni Inyección); en rojo si es menor al 98 %.</p>`;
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

  // ------------------------------------------------------------ % No conforme
  async function cargarNc() {
    const turno = ++secuencia;
    destruirGraficas();
    cargando('pnNoconforme');
    try {
      const n = await api('no-conforme?' + parametros());
      if (turno !== secuencia) return;
      vigente.noconforme = true;
      ultimoNc = n;
      pintarNc();
    } catch (e) { if (turno === secuencia) errorEn('pnNoconforme', e); }
  }
  function pintarNc() {
    destruirGraficas();
    const n = ultimoNc;
    if (!n.producido && !n.pnc) { vacio('pnNoconforme'); return; }
    const conGraficas = vistas.noconforme === 'graficas';
    const conPct = (lista) => lista.map(o => ({ ...o, clave: o.id || o.mes, nombre: o.nombre || o.mes, cantidad: o.pct || 0, registros: 0 }));
    const textoNc = (o) => `${num(o.pnc)} PNC de ${num(o.producido)} producidas`;
    const barrasPct = (lista, dim) => {
      const max = Math.max(...lista.map(o => o.pct || 0), 0.0001);
      return `<ol class="pn-an-barras">${lista.map((o, i) => `
        <li><button type="button" class="pn-an-fila" data-dim="${dim}" data-valor="${esc(o.id || o.mes)}" data-texto="${esc(o.nombre || o.mes)}">
          <span class="pn-an-pos">${dim === 'mes' ? '' : i + 1}</span>
          <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(dim === 'mes' ? nombreMes(o.mes) : o.nombre)}</span>
            <span class="pn-an-riel"><span class="pn-an-barra pd-barra-nc" style="width:${o.pct == null ? 0 : Math.max(2, Math.round(o.pct / max * 100))}%;${dim === 'origen' ? `background:${COLOR_ORIGEN[o.id] || ROJO}` : ''}"></span></span></span>
          <span class="pn-an-num"><b>${o.pct == null ? (o.pnc ? 'sin producción' : '—') : pct(o.pct, 2)}</b><small>${textoNc(o)}</small></span>
        </button></li>`).join('')}</ol>`;
    };
    const refs = n.porReferencia.slice();
    { const c = ncOrden.col, s = ncOrden.asc ? 1 : -1; refs.sort((a, b) => { const x = c === 'nombre' || c === 'origen' ? String(a[c]) : (a[c] == null ? -1 : a[c]); const y = c === 'nombre' || c === 'origen' ? String(b[c]) : (b[c] == null ? -1 : b[c]); return (typeof x === 'string' ? x.localeCompare(y, 'es', { numeric: true }) : x - y) * s; }); }
    const th = (col, txt, cls) => { const act = ncOrden.col === col; return `<th class="${cls || ''}${act ? ' ordenada' : ''}"><button type="button" data-ncorden="${col}">${esc(txt)} <i class="fa-solid ${act ? (ncOrden.asc ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort'}"></i></button></th>`; };
    $('pnNoconforme').innerHTML = `
      <div class="pn-kpis pd-kpis-3">
        <div class="pn-kpi"><span class="pn-kpi-et">% no conforme</span><b class="pd-pct-grande">${pct(n.pct, 2)}</b><div class="pn-kpi-pie"><small>PNC ÷ producido · ${esc(textoPeriodo())}</small></div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">PNC (unidades)</span><b>${num(n.pnc)}</b><div class="pn-kpi-pie"><small>de los archivos de Productos no conformes</small></div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Producido</span><b>${num(n.producido)}</b><div class="pn-kpi-pie"><small>${esc(textoOperacion())}</small></div></div>
      </div>
      <p class="pn-nota">Nacional se compara con los PNC de Locales.${n.sinArchivoPnc.length ? ` ${esc(n.sinArchivoPnc.join(', '))} no tiene archivo de PNC y no entra aquí.` : ''} Los filtros de línea y operación solo cambian lo producido.</p>
      <div class="pn-graficas">
        <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-industry"></i> % no conforme por origen</h3><p>Ordenado de mayor a menor %. Toca un origen para filtrar.</p></header>
          ${conGraficas ? `<div class="pn-canvas" style="height:${Math.max(160, n.porOrigen.length * 32 + 40)}px"><canvas id="gNcOrigen" role="img" aria-label="% no conforme por origen"></canvas></div>` : barrasPct(n.porOrigen, 'origen')}</section>
        <section class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-calendar"></i> % no conforme por mes</h3><p>Toca un mes para verlo.</p></header>
          ${conGraficas ? '<div class="pn-canvas"><canvas id="gNcMes" role="img" aria-label="% no conforme por mes"></canvas></div>' : barrasPct(n.porMes, 'mes')}</section>
      </div>
      <section class="lt-card pn-panel-g pd-nc-ref">
        <header><h3><i class="fa-solid fa-barcode"></i> % no conforme por referencia</h3>
          <p>Solo en ${esc(n.origenesReferencia.join(', '))}, donde los códigos de producción y de PNC coinciden. En Fábrica 2, Fábrica 3, Locales e Internacional los PNC se registran con otros códigos, así que allá solo se puede ver por origen y por mes.</p></header>
        ${refs.length ? `<div class="pn-tabla-caja"><table class="pn-tabla pn-tabla-din">
          <thead><tr>${th('nombre', 'Referencia', 'pn-col-nombre')}${th('origen', 'Origen')}${th('producido', 'Producido', 'num')}${th('pnc', 'PNC', 'num')}${th('pct', '% no conforme', 'num')}</tr></thead>
          <tbody>${refs.map(r => `<tr class="pn-fila-link" data-valor="${esc(r.nombre)}" tabindex="0">
            <td class="pn-col-nombre pd-sin-fijo">${esc(r.nombre)}</td><td><span class="pn-punto" style="background:${COLOR_ORIGEN[r.idOrigen] || AZUL}"></span>${esc(r.origen)}</td>
            <td class="num">${r.producido ? num(r.producido) : '<span class="pn-cero">sin producción</span>'}</td><td class="num">${num(r.pnc)}</td>
            <td class="num${r.pct != null && r.pct >= 5 ? ' pd-bajo' : ''}">${r.pct == null ? '—' : `<span class="pn-pct"><span style="width:${Math.min(100, r.pct)}%;background:${ROJO}"></span></span>${pct(r.pct, 2)}`}</td></tr>`).join('')}</tbody>
        </table></div>
        <p class="lt-ayuda">Hasta 300 referencias con PNC. "Sin producción": hubo PNC de esa referencia pero no entregas en el periodo (o en la operación elegida). En rojo, 5 % o más.</p>` : '<p class="pn-an-vacio">No hay PNC por referencia con estos filtros.</p>'}
      </section>`;
    enlazarFiltros($('pnNoconforme'));
    $('pnNoconforme').querySelectorAll('[data-ncorden]').forEach(b => b.addEventListener('click', () => {
      const c = b.dataset.ncorden;
      ncOrden = ncOrden.col === c ? { col: c, asc: !ncOrden.asc } : { col: c, asc: c === 'nombre' || c === 'origen' };
      pintarNc();
    }));
    $('pnNoconforme').querySelectorAll('.pn-fila-link').forEach(tr => {
      const ir = () => filtrarPor('referencia', tr.dataset.valor, tr.dataset.valor);
      tr.addEventListener('click', ir);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') ir(); });
    });
    if (conGraficas && typeof Chart !== 'undefined') {
      const tip = (lista) => (c) => { const o = lista[c.dataIndex]; return `${pct(o.pct, 2)} · ${textoNc(o)}`; };
      graficaHorizontal($('gNcOrigen'), conPct(n.porOrigen).map((o, i) => ({ ...o, id: n.porOrigen[i].id })), 'origen', 0, { valor: g => g.cantidad, eje: (v) => v + ' %', tooltip: tip(n.porOrigen) });
      configurarChart();
      graficas.push(new Chart($('gNcMes'), {
        type: 'line',
        data: { labels: n.porMes.map(m => nombreMes(m.mes)), datasets: [{ label: '% no conforme', data: n.porMes.map(m => m.pct), borderColor: ROJO, backgroundColor: ROJO, pointRadius: 4, tension: 0 }] },
        options: {
          maintainAspectRatio: false,
          scales: { x: { grid: { display: false } }, y: { beginAtZero: true, grid: { color: REJILLA }, ticks: { callback: (v) => v + ' %' } } },
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip(n.porMes) } } },
          onClick: (ev, el) => { if (el.length) filtrarPor('mes', n.porMes[el[0].index].mes); },
        },
      }));
    }
  }

  // ------------------------------------------------------------ Registros
  async function cargarRegistros(pagina) {
    const turno = ++secuencia;
    if (pagina === 1) cargando('pnRegistros');
    try {
      const r = await api('buscar?' + parametros({ pagina }));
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
    if (x.linea) partes.push(`<span>${esc(x.linea)}</span>`);
    if (x.op) partes.push(`<span><em>${x.origen === 'Internacional' ? 'Pedido' : 'OP'}:</em> ${esc(x.op)}</span>`);
    if (x.operario) partes.push(`<span><em>Operario:</em> ${esc(x.operario)}</span>`);
    return partes.join('') || '<span class="pn-vacio">—</span>';
  }
  function pintarRegistros() {
    const r = ultimo;
    if (!r.total) { vacio('pnRegistros'); return; }
    const faltan = r.total - filas.length;
    $('pnRegistros').innerHTML = `
      <div class="pn-tabla-res"><b>${r.total.toLocaleString('es-CO')}</b> registros · ${num(r.cantidad)} unidades${r.buenas && r.buenas.pct != null ? ` · ${pct(r.buenas.pct)} buenas` : ''} · ${esc(textoOperacion())} · del más reciente al más antiguo</div>
      <div class="pn-tabla-caja"><table class="pn-tabla">
        <thead><tr><th>Fecha</th><th>Origen</th><th>Referencia</th><th>Lote</th><th class="num">Producido</th><th class="num">Buenas</th><th>Operación</th><th>Detalle</th></tr></thead>
        <tbody>${filas.map(x => `
          <tr>
            <td class="pn-fecha">${esc(fechaCorta(x.fecha))}</td>
            <td><span class="pn-chip">${esc(x.origen)}</span></td>
            <td class="pn-ref">${esc(x.referencia || '—')}</td>
            <td class="pn-lote">${x.lote ? esc(x.lote) : '<span class="pn-vacio">—</span>'}</td>
            <td class="num">${x.cantidad == null ? '<span class="pn-vacio">sin cantidad</span>' : num(x.cantidad)}</td>
            <td class="num">${x.buenas == null ? '<span class="pn-vacio">–</span>' : num(x.buenas)}</td>
            <td>${esc(x.operacion || '—')}</td>
            <td class="pn-det">${detalle(x)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      ${faltan > 0 ? `<button type="button" class="lt-btn lt-btn-sec pn-mas" id="pnMas"><i class="fa-solid fa-angles-down"></i> Ver ${Math.min(faltan, r.porPagina).toLocaleString('es-CO')} más (faltan ${faltan.toLocaleString('es-CO')})</button>` : ''}`;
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
    $('pnOperacion').addEventListener('change', () => { F.operacion = $('pnOperacion').value; cambio(); });
    $('pnLinea').addEventListener('change', () => {
      const v = $('pnLinea').value.trim();
      if (v && !opciones.lineas.some(o => clave(o.valor) === clave(v))) { toast(`"${v}" no está en la lista; elige una opción sugerida`, 'error'); $('pnLinea').value = F.linea; return; }
      F.linea = v;
      cambio();
    });
    $('pnMasFiltros').addEventListener('click', () => mostrarMasFiltros($('pnFiltrosExtra').hidden));
    document.querySelectorAll('[data-vista]').forEach(b => b.addEventListener('click', () => {
      if (pestana === 'registros' || vistas[pestana] === b.dataset.vista) return;
      vistas[pestana] = b.dataset.vista;
      marcarVista();
      if (!vigente[pestana]) { cargarPestana(); return; }
      if (pestana === 'resumen' && ultimoAnalisis) pintarResumen(ultimoAnalisis);
      else if (pestana === 'rankings' && ultimoAnalisis) pintarRankings(ultimoAnalisis);
      else if (pestana === 'tablas' && ultimaTabla) pintarTabla();
      else if (pestana === 'noconforme' && ultimoNc) pintarNc();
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
      alert('No tienes permiso para acceder al módulo Producción.');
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
    location.href = 'produccion.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
