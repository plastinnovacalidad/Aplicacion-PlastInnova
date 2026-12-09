// ========================================================================
// Tablero de calidad (09/12/2026, pedido por Julio).
//
// Cruza Productos no conformes con Producción (solo lectura):
//   - Resumen (09/12/2026, pestaña de inicio estilo Power BI, maqueta
//     aprobada por Julio): % no conforme con flecha, medidor frente al
//     promedio de 12 meses, % por área, reparto por área, cinco tarjetas
//     con sus mini gráficas de 6 meses.
//   - Indicadores: producido, no conforme y % no conforme vs. periodo anterior.
//   - Por área y línea, Por color, Motivos y tendencia.
//   - Metas (09/12/2026, MIGRACIÓN #90): meta fija de % no conforme general y
//     por área; el medidor y el % por área se comparan con ella (sin meta, con
//     el promedio de 12 meses). Las cambia quien tenga tablero_calidad.metas.
//   - Ranking (09/12/2026): referencias, colores, motivos y lotes, por % no
//     conforme (con producción mínima) o por cantidad.
//   - Garantías (09/12/2026): garantías APROBADAS (solicitudes y unidades,
//     sin %): franja en el Resumen y pestaña con mes, tipo, referencias,
//     problemas y colores. No se filtran por área (no la traen).
//   - Lotes (F1, F2, F3, Inyección y Cableado): producido, PNC y % del lote;
//     tocar un lote abre sus registros de producción y de PNC.
// Filtros para todo: periodo, área, color y referencia/lote. Tocar un área o
// un color en las pestañas aplica ese filtro.
// Backend: routes/tableroCalidad.js y utils/tableroCalidad.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISO = 'tablero_calidad.ver';
  const PERMISO_METAS = 'tablero_calidad.metas';
  const API = '/api/tablero-calidad/';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  // Color de muestra de cada color base (solo para el punto de la lista).
  const MUESTRA = {
    'Amarillo': '#F2C200', 'Rojo': '#D61F1F', 'Blanco': '#FFFFFF', 'Azul': '#1F5FD6', 'Verde': '#1E9E4A',
    'Azul hielo': '#A9D6F5', 'Pasta color': '#B9AFA2', 'Rosado': '#F29BB9', 'Morado': '#7B3FB5',
    'Cristal': '#E8EEF3', 'Fucsia': '#D6247A', 'Humo': '#6E6E6E',
  };

  const F = { periodo: 'mes', desde: '', hasta: '', area: '', color: '', q: '' };
  let pestana = 'resumen';
  let inicio = null, secInicio = 0;
  let ranking = null, secRanking = 0, criterioRanking = 'pct';
  let garantiasD = null, secGarantias = 0;
  const verMasRanking = {};
  let graficas = [];
  let estado = null;
  let resumen = null;
  let lotes = null;
  let ordenLotes = { col: 'pnc', asc: false };
  let secuencia = 0, secLotes = 0;
  let toastTimer = null, temporizadorQ = null;
  let ultimoFoco = null;

  // ------------------------------------------------------------ utilidades
  const num = (v) => (v == null ? '—' : Math.round(v).toLocaleString('es-CO'));
  const pct = (v, dec = 2) => (v == null ? '—' : v.toLocaleString('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec }) + ' %');
  function iso(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function fechaCorta(s) { if (!s) return '—'; const [a, m, d] = s.split('-'); return `${d}/${m}/${a}`; }
  function nombrePeriodo(p) {
    if (/^\d{4}-\d{2}$/.test(p)) { const [a, m] = p.split('-').map(Number); const t = new Date(a, m - 1, 1).toLocaleDateString('es-CO', { month: 'short', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); }
    if (/^\d{4}-S\d{2}$/.test(p)) return 'Semana ' + Number(p.slice(6)) + ' de ' + p.slice(0, 4);
    return p;
  }
  function toast(texto, tipo) {
    const t = $('tcToast');
    t.textContent = texto;
    t.className = 'lt-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'lt-toast'; }, tipo === 'error' ? 6000 : 3500);
  }
  async function api(ruta, opciones = {}) {
    const res = await fetch(API + ruta, { ...opciones, headers: { ...(opciones.headers || {}), Authorization: 'Bearer ' + token }, cache: 'no-store' });
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró. Vuelve a iniciar sesión.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }
  function parametros() {
    const p = new URLSearchParams();
    ['desde', 'hasta', 'area', 'color', 'q'].forEach(k => { if (F[k]) p.set(k, F[k]); });
    return p.toString();
  }
  function puntos(color) {
    if (!color || color === 'Sin color') return '<span class="tc-color-punto" style="background:#fff;border-style:dashed"></span>';
    return color.split('/').map(c => `<span class="tc-color-punto" style="background:${MUESTRA[c] || '#c6ccd8'}"></span>`).join('');
  }
  function delta(actual, antes, enPuntos) {
    if (actual == null || antes == null) return '';
    const d = enPuntos ? actual - antes : (antes ? (actual - antes) / antes * 100 : null);
    if (d == null) return '';
    const clase = Math.abs(d) < 0.005 ? 'igual' : d > 0 ? 'sube' : 'baja';
    const flecha = clase === 'igual' ? 'fa-equals' : d > 0 ? 'fa-arrow-up' : 'fa-arrow-down';
    const txt = enPuntos ? `${d > 0 ? '+' : ''}${d.toLocaleString('es-CO', { maximumFractionDigits: 2 })} pts` : `${d > 0 ? '+' : ''}${Math.round(d)} %`;
    return `<span class="pn-delta ${clase}"><i class="fa-solid ${flecha}"></i> ${txt}</span>`;
  }

  // ------------------------------------------------------------ periodo
  function aplicarPeriodo(p) {
    F.periodo = p;
    const hoy = new Date();
    if (p === 'mes') { F.desde = iso(new Date(hoy.getFullYear(), hoy.getMonth(), 1)); F.hasta = iso(hoy); }
    else if (p === 'mesAnterior') { F.desde = iso(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)); F.hasta = iso(new Date(hoy.getFullYear(), hoy.getMonth(), 0)); }
    else if (p === 'semanas4') { const d = new Date(hoy); d.setDate(d.getDate() - 27); F.desde = iso(d); F.hasta = iso(hoy); }
    else if (p === 'anio') { F.desde = `${hoy.getFullYear()}-01-01`; F.hasta = iso(hoy); }
    else if (p === 'fechas') { F.desde = $('tcDesde').value || F.desde; F.hasta = $('tcHasta').value || F.hasta; }
    $('tcDesde').value = F.desde; $('tcHasta').value = F.hasta;
    $('tcFechas').hidden = p !== 'fechas';
    document.querySelectorAll('.pn-periodos [data-periodo]').forEach(b => b.classList.toggle('activa', b.dataset.periodo === p));
  }

  function pintarChips() {
    const chips = [`<span class="pn-chip-periodo"><i class="fa-regular fa-calendar"></i> ${fechaCorta(F.desde)} – ${fechaCorta(F.hasta)}</span>`];
    const area = estado && F.area ? (estado.areas.find(a => a.id === F.area) || {}).nombre : '';
    if (F.area) chips.push(`<button type="button" class="pn-chip-filtro" data-quitar="area">Área: ${esc(area)} <i class="fa-solid fa-xmark"></i></button>`);
    if (F.color) chips.push(`<button type="button" class="pn-chip-filtro" data-quitar="color">Color: ${esc(F.color)} <i class="fa-solid fa-xmark"></i></button>`);
    if (F.q) chips.push(`<button type="button" class="pn-chip-filtro" data-quitar="q">“${esc(F.q)}” <i class="fa-solid fa-xmark"></i></button>`);
    $('tcChips').innerHTML = chips.join('');
  }

  function cambio() {
    $('tcArea').value = F.area; $('tcColor').value = F.color; $('tcQ').value = F.q;
    pintarChips();
    resumen = null; lotes = null; inicio = null; ranking = null; garantiasD = null;
    cargar();
  }

  // ------------------------------------------------------------ carga
  async function cargarEstado() {
    try {
      estado = await api('estado');
      $('tcArea').innerHTML = '<option value="">Todas las áreas</option>' + estado.areas.map(a => `<option value="${esc(a.id)}">${esc(a.nombre)}</option>`).join('');
      $('tcColor').innerHTML = '<option value="">Todos los colores</option>' + estado.colores.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      $('tcArea').value = F.area; $('tcColor').value = F.color;
      pintarEstado();
    } catch (e) {
      $('tcEstado').textContent = 'No se pudieron leer los archivos.';
      toast(e.message, 'error');
      throw e;
    }
  }
  function pintarEstado() {
    const f = (s) => (s ? new Date(s).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', hour: 'numeric', minute: '2-digit' }) : '—');
    $('tcEstado').innerHTML = `Datos leídos: producción <b>${f(estado.actualizadoProduccion)}</b> · no conformes <b>${f(estado.actualizadoPnc)}</b>`;
    const av = $('tcAviso');
    if (estado.errores && estado.errores.length) { av.hidden = false; av.innerHTML = '<b>Archivos con problema:</b> ' + estado.errores.map(esc).join(' · '); }
    else av.hidden = true;
  }

  async function cargar() {
    const mia = ++secuencia;
    $('tcKpis').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div></div>';
    if (!['lotes', 'resumen', 'ranking', 'garantias'].includes(pestana)) $('tcPanel').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const r = await api('resumen?' + parametros());
      if (mia !== secuencia) return;
      resumen = r;
      pintarKpis();
      pintarPestana();
    } catch (e) {
      if (mia !== secuencia) return;
      $('tcKpis').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
      $('tcPanel').innerHTML = '';
    }
  }

  function pintarKpis() {
    const r = resumen;
    const a = r.anterior && !r.anterior.sinDatos ? r.anterior : null;
    const sinAnterior = r.anterior && r.anterior.sinDatos ? `<small>Sin datos para comparar (${fechaCorta(r.anterior.desde)} – ${fechaCorta(r.anterior.hasta)})</small>` : '';
    const avisos = [];
    if (r.avisos.fechasInvalidasPnc || r.avisos.fechasInvalidasProd) {
      avisos.push(`No se cuentan ${num(r.avisos.fechasInvalidasPnc)} registro(s) de no conformes y ${num(r.avisos.fechasInvalidasProd)} de producción con fecha vacía o futura.`);
    }
    $('tcKpis').innerHTML = `
      <div class="pn-kpis tc-kpis-3">
        <div class="pn-kpi"><span class="pn-kpi-et">Producido</span><b>${num(r.producido)}</b>
          <div class="pn-kpi-pie">${a ? `<small>antes: ${num(a.producido)}</small>` : sinAnterior}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">No conforme</span><b>${num(r.pnc)}</b>
          <div class="pn-kpi-pie">${a ? delta(r.pnc, a.pnc) + `<small>antes: ${num(a.pnc)}</small>` : ''}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">% no conforme</span><b>${pct(r.pct)}</b>
          <div class="pn-kpi-pie">${a ? delta(r.pct, a.pct, true) + `<small>antes: ${pct(a.pct)} (${fechaCorta(a.desde)} – ${fechaCorta(a.hasta)})</small>` : ''}</div></div>
      </div>
      ${avisos.length ? `<p class="pn-nota"><i class="fa-solid fa-circle-info"></i> ${avisos.join(' ')}</p>` : ''}`;
  }

  // ------------------------------------------------------------ pestañas
  function cambiarPestana(p, sinPintar) {
    pestana = p;
    // Los indicadores de producción no aplican al Resumen ni a Garantías.
    $('tcKpis').hidden = p === 'resumen' || p === 'garantias';
    document.querySelectorAll('.pn-tab').forEach(t => { const act = t.dataset.tab === p; t.classList.toggle('activa', act); t.setAttribute('aria-selected', act ? 'true' : 'false'); });
    if (!sinPintar) pintarPestana();
  }
  function pintarPestana() {
    destruirGraficas();
    if (pestana === 'resumen') { cargarInicio(); return; }
    if (pestana === 'lotes') { cargarLotes(); return; }
    if (pestana === 'ranking') { cargarRanking(); return; }
    if (pestana === 'garantias') { cargarGarantias(); return; }
    if (!resumen) return;
    if (pestana === 'area') pintarAreas();
    else if (pestana === 'color') pintarColores();
    else pintarMotivos();
  }

  function filaPct(nombre, g, maxPct, extraHtml) {
    const ancho = g.pct == null ? 0 : Math.max(2, Math.min(100, g.pct / (maxPct || 1) * 100));
    return `<span class="tc-area-nombre">${nombre}</span>
      <span class="tc-riel"><span style="width:${ancho}%"></span></span>
      <span class="tc-area-num"><b class="${g.pct != null && g.pct >= 2 ? 'tc-pct-alto' : ''}">${pct(g.pct)}</b><small>${num(g.pnc)} NC de ${num(g.producido)}</small>${extraHtml || ''}</span>`;
  }

  function pintarAreas() {
    const lista = resumen.porArea;
    if (!lista.length) { $('tcPanel').innerHTML = '<p class="pn-an-vacio">Sin datos en este periodo.</p>'; return; }
    const max = Math.max(...lista.map(a => a.pct || 0), 0.1);
    $('tcPanel').innerHTML = `<p class="pn-nota">Ordenado por % no conforme. Toca un área para ver sus líneas.</p>
      <div class="tc-areas">${lista.map(a => `
        <details class="lt-card tc-area">
          <summary>${filaPct(`<i class="fa-solid fa-chevron-right"></i> ${esc(a.nombre)}`, a, max, a.sinPnc ? '<small>sin archivo de PNC</small>' : '')}</summary>
          <div class="tc-area-cuerpo">
            ${F.area === a.id ? '' : `<button type="button" class="tc-filtrar" data-area="${esc(a.id)}"><i class="fa-solid fa-filter"></i> Ver todo el tablero solo de ${esc(a.nombre)}</button>`}
            <div class="tc-scroll"><table class="tc-mini"><thead><tr><th>Línea</th><th class="num">Producido</th><th class="num">No conforme</th><th class="num">%</th></tr></thead>
            <tbody>${a.lineas.map(l => `<tr><td>${esc(l.nombre)}</td><td class="num">${num(l.producido)}</td><td class="num">${num(l.pnc)}</td><td class="num">${pct(l.pct)}</td></tr>`).join('')}</tbody></table></div>
          </div>
        </details>`).join('')}</div>`;
    $('tcPanel').querySelectorAll('[data-area]').forEach(b => b.addEventListener('click', () => { F.area = b.dataset.area; cambio(); }));
  }

  function pintarColores() {
    const lista = resumen.porColor;
    if (!lista.length) { $('tcPanel').innerHTML = '<p class="pn-an-vacio">Sin datos en este periodo.</p>'; return; }
    const conPct = lista.filter(c => c.producido > 0);
    const max = Math.max(...conPct.map(c => c.pct || 0), 0.1);
    $('tcPanel').innerHTML = `<p class="pn-nota">El color sale del código de la referencia (AM, RO, AMAM…). "Sin color" son piezas o referencias que no traen color (por ejemplo, muchas de Inyección). Toca un color para filtrar.</p>
      <div class="lt-card pn-an-top"><ol class="pn-an-barras">${lista.map((c, i) => {
        const ancho = c.pct == null ? 0 : Math.max(2, Math.min(100, c.pct / max * 100));
        return `<li><button type="button" class="pn-an-fila" data-color="${esc(c.color)}" title="Filtrar por ${esc(c.color)}">
          <span class="pn-an-pos">${i + 1}</span>
          <span class="pn-an-cuerpo"><span class="pn-an-nombre">${puntos(c.color)}${esc(c.color)}</span>
            <span class="pn-an-riel"><span class="pn-an-barra tc-barra-pnc" style="width:${ancho}%"></span></span></span>
          <span class="pn-an-num"><b>${pct(c.pct)}</b><small>${num(c.pnc)} NC de ${num(c.producido)}</small></span>
        </button></li>`;
      }).join('')}</ol></div>`;
    $('tcPanel').querySelectorAll('[data-color]').forEach(b => b.addEventListener('click', () => { F.color = b.dataset.color; cambio(); }));
  }

  function pintarMotivos() {
    const m = resumen.motivos, t = resumen.tendencia;
    const maxM = Math.max(...m.map(x => x.cantidad), 1);
    const total = resumen.pnc || 1;
    const maxT = Math.max(...t.map(x => x.pct || 0), 0.1);
    $('tcPanel').innerHTML = `<div class="pn-graficas">
      <div class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-list-ol"></i> Motivos principales</h3><p>Cantidad no conforme por motivo en el periodo.</p></header>
        ${m.length ? `<ol class="pn-an-barras">${m.map((x, i) => `<li><div class="pn-an-fila">
          <span class="pn-an-pos">${x.otros ? '' : i + 1}</span>
          <span class="pn-an-cuerpo"><span class="pn-an-nombre" title="${esc(x.motivo)}">${esc(x.motivo)}</span>
            <span class="pn-an-riel"><span class="pn-an-barra tc-barra-pnc" style="width:${Math.max(2, Math.round(x.cantidad / maxM * 100))}%;${x.otros ? 'background:#c6ccd8' : ''}"></span></span></span>
          <span class="pn-an-num"><b>${num(x.cantidad)}</b><small>${pct(x.cantidad / total * 100, 1)} · ${x.registros.toLocaleString('es-CO')} reg.</small></span>
        </div></li>`).join('')}</ol>` : '<p class="pn-an-vacio">Sin no conformes en este periodo.</p>'}
      </div>
      <div class="lt-card pn-panel-g"><header><h3><i class="fa-solid fa-chart-line"></i> % no conforme por ${resumen.tendenciaPor}</h3><p>${resumen.tendenciaPor === 'semana' ? 'Periodo corto: se agrupa por semana.' : 'Se agrupa por mes (últimos 26).'}</p></header>
        ${t.length ? `<ol class="pn-an-barras">${t.map(x => `<li><div class="pn-an-fila">
          <span class="pn-an-pos"></span>
          <span class="pn-an-cuerpo"><span class="pn-an-nombre">${esc(nombrePeriodo(x.periodo))}</span>
            <span class="pn-an-riel"><span class="pn-an-barra tc-barra-pnc" style="width:${x.pct == null ? 0 : Math.max(2, Math.round(x.pct / maxT * 100))}%"></span></span></span>
          <span class="pn-an-num"><b>${pct(x.pct)}</b><small>${num(x.pnc)} NC de ${num(x.producido)}</small></span>
        </div></li>`).join('')}</ol>` : '<p class="pn-an-vacio">Sin datos.</p>'}
      </div></div>`;
  }

  // ------------------------------------------------------------ resumen (inicio)
  const AZUL = '#2C43A2', ROJO = '#DF0000', VERDE_G = '#1E9E6A', AMBAR = '#E0A100';
  const PALETA = ['#2C43A2', '#DF0000', '#F2C200', '#00936A', '#8799DA', '#C2620A', '#9AA3B2', '#1A2864', '#0071BC'];
  function destruirGraficas() { graficas.forEach(g => g.destroy()); graficas = []; }
  const corto = (n) => String(n || '').replace(' (PNC de Locales)', '');
  function nombreMes(mes, parcial) {
    const [a, m] = mes.split('-').map(Number);
    const t = new Date(a, m - 1, 1).toLocaleDateString('es-CO', { month: 'short' }).replace('.', '');
    return t.charAt(0).toUpperCase() + t.slice(1) + (parcial ? '*' : '');
  }
  // Flecha: "menosEsBueno" true (no conforme, %), null = neutra (producido).
  function flecha(d, menosEsBueno) {
    if (d == null) return '';
    if (Math.abs(d) < 0.005) return '<i class="fa-solid fa-equals rs-flecha neutra" aria-hidden="true"></i>';
    const clase = menosEsBueno === null ? 'neutra' : ((menosEsBueno ? d < 0 : d > 0) ? 'bien' : 'mal');
    return `<i class="fa-solid ${d > 0 ? 'fa-arrow-up' : 'fa-arrow-down'} rs-flecha ${clase}" aria-hidden="true"></i>`;
  }
  function chipDelta(actual, antes, neutra) {
    if (actual == null || !antes) return '';
    const d = (actual - antes) / antes * 100;
    const clase = neutra || Math.abs(d) < 0.5 ? 'igual' : (d > 0 ? 'sube' : 'baja');
    return `<span class="pn-delta ${clase}">${d > 0 ? '+' : ''}${Math.round(d)} %</span>`;
  }

  async function cargarInicio() {
    if (inicio) { pintarInicio(); return; }
    const mia = ++secInicio;
    $('tcPanel').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const r = await api('inicio?' + parametros());
      if (mia !== secInicio || pestana !== 'resumen') return;
      inicio = r;
      pintarInicio();
    } catch (e) {
      if (mia !== secInicio) return;
      $('tcPanel').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }

  function pintarInicio() {
    destruirGraficas();
    const r = inicio, a = r.anterior;
    const dPct = a && r.pct != null && a.pct != null ? r.pct - a.pct : null;
    const comparado = a ? `frente a ${fechaCorta(a.desde)} – ${fechaCorta(a.hasta)} (${pct(a.pct)})`
      : (r.sinAnterior ? `Sin datos para comparar (${fechaCorta(r.sinAnterior.desde)} – ${fechaCorta(r.sinAnterior.hasta)})` : '');
    // Objetivo del medidor: la meta fija si hay (MIGRACIÓN #90); si no, el
    // promedio de los últimos 12 meses.
    const hayMeta = r.meta != null;
    const ref = hayMeta ? r.meta : r.referencia;
    const nombreObj = hayMeta ? 'meta' : 'referencia';
    const max = ref != null ? Math.max(2, Math.ceil(Math.max(ref * 2, (r.pct || 0) * 1.1) * 2) / 2) : Math.max(2, Math.ceil((r.pct || 0) * 1.5));
    const estadoRef = ref == null || r.pct == null ? '' : (r.pct <= ref ? 'por debajo o igual' : (r.pct <= ref * 1.2 ? 'un poco por encima' : 'por encima'));
    const colorRef = ref == null || r.pct == null ? AZUL : (r.pct <= ref ? VERDE_G : (r.pct <= ref * 1.2 ? AMBAR : ROJO));
    const subObj = hayMeta ? (r.metaDe === 'general' ? 'Meta general fijada' : `Meta de ${esc(corto(r.metaDe))}`) + (r.referencia != null ? ` · promedio 12 meses ${pct(r.referencia)}` : '')
      : 'Promedio de los últimos 12 meses (sin meta fijada)';
    // Umbral de cada área en la gráfica: su meta; si no tiene, el promedio.
    const umbralArea = (x) => (x.meta != null ? x.meta : r.referencia);
    const serie = r.serie;
    const met = [
      { t: 'Producido', v: num(r.producido), fl: a ? flecha(r.producido - a.producido, null) : '', chip: a ? chipDelta(r.producido, a.producido, true) : '', pie: a ? `antes: ${num(a.producido)}` : '',
        mini: 'Producido por mes', datos: serie.map(x => x.producido), fmt: v => (v >= 1e6 ? (v / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' M' : v >= 1000 ? Math.round(v / 1000).toLocaleString('es-CO') + ' mil' : num(v)), col: AZUL, tab: 'area' },
      { t: 'No conforme', v: num(r.pnc), fl: a ? flecha(r.pnc - a.pnc, true) : '', chip: a ? chipDelta(r.pnc, a.pnc) : '', pie: a ? `antes: ${num(a.pnc)}` : '',
        mini: 'No conforme por mes', datos: serie.map(x => x.pnc), fmt: v => (v >= 1000 ? (v / 1000).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' mil' : num(v)), col: ROJO, tab: 'motivos' },
      { t: 'Lotes con no conformes', v: num(r.lotes), fl: a ? flecha(r.lotes - a.lotes, true) : '', chip: a ? chipDelta(r.lotes, a.lotes) : '', pie: a ? `antes: ${num(a.lotes)}` : 'F1, F2, F3, Inyección y Cableado',
        mini: 'Lotes con NC por mes', datos: serie.map(x => x.lotes), fmt: v => num(v), col: '#C2620A', tab: 'lotes' },
      { t: 'Color con mayor %', v: r.color ? `${esc(r.color.color)} · ${pct(r.color.pct)}` : '—', txt: true,
        pie: a && a.color ? `antes: ${esc(a.color.color)} ${pct(a.color.pct)}` : (r.color ? `${num(r.color.pnc)} NC de ${num(r.color.producido)}` : ''),
        mini: '% no conforme por mes', datos: serie.map(x => x.pct), fmt: v => (v == null ? '' : v.toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' %'), col: '#8799DA', tab: 'color' },
      { t: 'Motivo principal', v: r.motivo ? esc(r.motivo.motivo) : '—', txt: true,
        pie: r.motivo ? `${num(r.motivo.cantidad)} unidades${a && a.motivo ? ` · antes el 1.º era ${esc(a.motivo.motivo)}` : ''}` : '', top: true, tab: 'motivos' },
    ];
    const ar0 = r.porArea.filter(x => x.producido > 0);
    const g = r.garantias;
    const franjaG = g ? `
      <button type="button" class="rs-card rs-gar" data-ir="garantias" title="Ver las garantías">
        <div class="rs-gar-kpi"><h3><i class="fa-solid fa-shield-halved"></i> Garantías aprobadas</h3>
          <div class="rs-val">${num(g.solicitudes)}${g.anterior ? flecha(g.solicitudes - g.anterior.solicitudes, true) : ''}</div>
          <div class="pn-kpi-pie">${g.anterior ? chipDelta(g.solicitudes, g.anterior.solicitudes) : ''}<small>${num(g.unidades)} unidades${g.anterior ? ` · antes: ${num(g.anterior.solicitudes)}` : ''}</small></div>
          ${g.porArea ? '<small class="rs-gar-nota">Las garantías no se filtran por área.</small>' : ''}</div>
        <div class="rs-gar-graf"><p class="rs-sub">Solicitudes por mes</p><div class="rs-canvas"><canvas id="rsGar" aria-label="Garantías aprobadas por mes"></canvas></div></div>
        <div class="rs-gar-top"><p class="rs-sub">Problemas más frecuentes</p>
          <ol class="rs-top">${g.problemas.length ? g.problemas.map(x => `<li>${esc(x.problema)}<b>${num(x.solicitudes)}</b><span class="rs-riel"><span style="width:${Math.max(2, x.solicitudes / (g.problemas[0].solicitudes || 1) * 100)}%"></span></span></li>`).join('') : '<li>Sin garantías aprobadas en el periodo.</li>'}</ol></div>
      </button>` : '';
    const avisos = (r.avisos.fechasInvalidasPnc || r.avisos.fechasInvalidasProd)
      ? ` No se cuentan ${num(r.avisos.fechasInvalidasPnc)} registro(s) de no conformes y ${num(r.avisos.fechasInvalidasProd)} de producción con fecha vacía o futura.` : '';
    $('tcPanel').innerHTML = `
      <div class="rs-grid">
        <div class="rs-card rs-grande"><h3>% no conforme</h3><p class="rs-sub">Del periodo</p>
          <div class="rs-num">${pct(r.pct)}${flecha(dPct, true)}</div>
          <div class="rs-pie">${dPct != null ? `<b class="${dPct <= 0 ? 'bien' : 'mal'}">${dPct > 0 ? '+' : '−'}${Math.abs(dPct).toLocaleString('es-CO', { maximumFractionDigits: 2 })} puntos</b> ` : ''}${comparado}<br>${num(r.pnc)} no conformes de ${num(r.producido)} producidas</div></div>
        <div class="rs-card"><h3>Frente a la ${nombreObj}</h3><p class="rs-sub">${subObj}</p>
          ${ref == null ? '<p class="pn-an-vacio">Todavía no hay meses suficientes para la referencia.</p>' : `
          <div class="rs-gauge"><canvas id="rsGauge" aria-label="Medidor del % no conforme"></canvas></div>
          <div class="rs-gauge-txt"><b>${pct(r.pct)}</b><small>${nombreObj} ${pct(ref)} · ${estadoRef}</small></div>
          <div class="rs-gauge-esc"><span>0 %</span><span>${max.toLocaleString('es-CO', { maximumFractionDigits: 1 })} %</span></div>`}</div>
        <div class="rs-card"><h3>% no conforme por área</h3><p class="rs-sub">Toca un área para filtrar${ar0.some(x => x.meta != null) ? ' · la raya es la meta' : ''}</p><div class="rs-canvas"><canvas id="rsAreas"></canvas></div></div>
        <div class="rs-card"><h3>¿De dónde viene el no conforme?</h3><p class="rs-sub">Reparto de las unidades no conformes por área</p><div class="rs-canvas"><canvas id="rsDona"></canvas></div></div>
      </div>
      <div class="rs-cinco">${met.map((m, i) => `
        <div class="rs-met">
          <button type="button" class="rs-card rs-kpi" data-ir="${m.tab}" title="Ver el detalle">
            <h3>${m.t}</h3><div class="rs-val ${m.txt ? 'txt' : ''}">${m.v}${m.fl || ''}</div>
            <div class="pn-kpi-pie">${m.chip || ''}<small>${m.pie}</small></div>
          </button>
          <div class="rs-card rs-mini"><p class="rs-sub" style="margin:0 0 4px">${m.top ? 'Top 5 motivos del periodo' : m.mini}</p>
            ${m.top ? `<ol class="rs-top">${r.motivos.length ? r.motivos.map(x => `<li>${esc(x.motivo)}<b>${num(x.cantidad)}</b><span class="rs-riel"><span style="width:${Math.max(2, x.cantidad / (r.motivos[0].cantidad || 1) * 100)}%"></span></span></li>`).join('') : '<li>Sin no conformes en el periodo.</li>'}</ol>`
              : `<div class="rs-canvas"><canvas id="rsMini${i}" aria-label="${esc(m.mini)}"></canvas></div>`}
          </div>
        </div>`).join('')}</div>
      ${franjaG}
      <p class="rs-nota"><i class="fa-solid fa-circle-info"></i> Mini gráficas: últimos 6 meses hasta el final del periodo (* = mes incompleto). ${hayMeta ? 'El medidor se compara con la meta fijada' : `La referencia del medidor es el promedio del % mensual de ${r.mesesReferencia} mes(es) completos (sin meses con muy poca producción)`}; en el % por área, cada área va en rojo si pasa su meta (o el promedio, si no tiene meta).${avisos}</p>`;

    if (typeof Chart === 'undefined') return;
    Chart.defaults.font.family = "'Rubik', 'Segoe UI', sans-serif";
    Chart.defaults.color = '#6E7787';
    if (ref != null) {
      const v = Math.min(r.pct || 0, max);
      graficas.push(new Chart($('rsGauge'), { type: 'doughnut', data: { datasets: [{ data: [v, max - v], backgroundColor: [colorRef, '#EEF0F4'], borderWidth: 0 }] },
        options: { rotation: -90, circumference: 180, cutout: '72%', maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { enabled: false } } } }));
    }
    const ar = ar0;
    // Raya vertical con la meta de cada área (solo las que tienen meta).
    const rayaMeta = { id: 'rayaMeta', afterDatasetsDraw(ch) {
      const c = ch.ctx, xs = ch.scales.x; c.save(); c.strokeStyle = '#1A2864'; c.lineWidth = 2;
      ch.getDatasetMeta(0).data.forEach((b, k) => { const m = ar[k].meta; if (m == null) return; const x = xs.getPixelForValue(m); const h = (b.height || 14) / 2 + 3; c.beginPath(); c.moveTo(x, b.y - h); c.lineTo(x, b.y + h); c.stroke(); });
      c.restore(); } };
    const filtrarArea = (id) => { if (id) { F.area = id; cambio(); } };
    graficas.push(new Chart($('rsAreas'), {
      type: 'bar',
      data: { labels: ar.map(x => corto(x.nombre)), datasets: [{ data: ar.map(x => x.pct || 0), backgroundColor: ar.map(x => (umbralArea(x) != null && x.pct > umbralArea(x) ? ROJO : AZUL)), borderRadius: 4 }] },
      options: { indexAxis: 'y', maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => { const x = ar[c.dataIndex]; return `${pct(x.pct)} · ${num(x.pnc)} NC de ${num(x.producido)}${x.meta != null ? ` · meta ${pct(x.meta)}` : ''}`; } } } },
        scales: { x: { suggestedMax: Math.max(0, ...ar.map(x => x.meta || 0)) * 1.1, ticks: { callback: v => v + ' %' }, grid: { color: '#EEF0F4' } }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } },
        onClick: (e, el) => { if (el.length) filtrarArea(ar[el[0].index].id); } },
      plugins: [rayaMeta],
    }));
    const dn = r.porArea.filter(x => x.pnc > 0);
    const tot = dn.reduce((t, x) => t + x.pnc, 0) || 1;
    graficas.push(new Chart($('rsDona'), {
      type: 'doughnut',
      data: { labels: dn.map(x => `${corto(x.nombre)} ${Math.round(x.pnc / tot * 100)} %`), datasets: [{ data: dn.map(x => x.pnc), backgroundColor: PALETA, borderWidth: 2, borderColor: '#fff' }] },
      options: { cutout: '55%', maintainAspectRatio: false, animation: false, plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 11 } } }, tooltip: { callbacks: { label: c => `${num(dn[c.dataIndex].pnc)} unidades` } } },
        onClick: (e, el) => { if (el.length) filtrarArea(dn[el[0].index].id); } },
    }));
    // Etiqueta con el valor encima de cada barra de las mini gráficas.
    const etiquetas = (fmt) => ({ id: 'etiquetas', afterDatasetsDraw(ch) {
      const c = ch.ctx; c.save(); c.font = "600 10px 'Rubik', 'Segoe UI', sans-serif"; c.fillStyle = '#363D4A'; c.textAlign = 'center';
      ch.getDatasetMeta(0).data.forEach((b, k) => { const v = ch.data.datasets[0].data[k]; if (v != null) c.fillText(fmt(v), b.x, b.y - 3); }); c.restore(); } });
    met.forEach((m, i) => {
      if (m.top) return;
      const g = new Chart($('rsMini' + i), {
        type: 'bar',
        data: { labels: serie.map(x => nombreMes(x.mes, x.parcial)), datasets: [{ data: m.datos, backgroundColor: serie.map(x => (x.parcial ? m.col + '88' : m.col)), borderRadius: 3 }] },
        options: { maintainAspectRatio: false, animation: false, layout: { padding: { left: 10, right: 10 } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => m.fmt(c.raw) } } },
          scales: { y: { display: false, beginAtZero: true, suggestedMax: Math.max(...m.datos.map(v => v || 0)) * 1.2 || 1 }, x: { grid: { display: false }, ticks: { font: { size: 10 } } } } },
        plugins: [etiquetas(m.fmt)],
      });
      graficas.push(g);
    });
    if (g) {
      graficas.push(new Chart($('rsGar'), {
        type: 'bar',
        data: { labels: g.serie.map(x => nombreMes(x.mes, x.parcial)), datasets: [{ data: g.serie.map(x => x.solicitudes), backgroundColor: g.serie.map(x => (x.parcial ? '#1A286488' : '#1A2864')), borderRadius: 3 }] },
        options: { maintainAspectRatio: false, animation: false, layout: { padding: { left: 10, right: 10 } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `${num(c.raw)} solicitudes · ${num(g.serie[c.dataIndex].unidades)} unidades` } } },
          scales: { y: { display: false, beginAtZero: true, suggestedMax: Math.max(...g.serie.map(x => x.solicitudes)) * 1.2 || 1 }, x: { grid: { display: false }, ticks: { font: { size: 10 } } } } },
        plugins: [etiquetas(v => num(v))],
      }));
    }
    $('tcPanel').querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => cambiarPestana(b.dataset.ir)));
  }

  // ------------------------------------------------------------ ranking
  async function cargarRanking() {
    if (ranking && ranking.criterio === criterioRanking) { pintarRanking(); return; }
    const mia = ++secRanking;
    $('tcPanel').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const r = await api('ranking?' + parametros() + '&criterio=' + criterioRanking);
      if (mia !== secRanking || pestana !== 'ranking') return;
      ranking = r;
      pintarRanking();
    } catch (e) {
      if (mia !== secRanking) return;
      $('tcPanel').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }

  function pintarRanking() {
    const r = ranking, porPct = r.criterio === 'pct';
    const MOSTRAR = 10;
    const bloque = (id, icono, titulo, lista, fila, nota) => {
      const todas = verMasRanking[id];
      const filas = todas ? lista.filas : lista.filas.slice(0, MOSTRAR);
      const valor = (x) => (id === 'motivos' ? x.pnc : (porPct ? x.pct : x.pnc)) || 0;
      const max = Math.max(...lista.filas.map(valor), 0.0001);
      const resto = lista.filas.length - MOSTRAR;
      return `<div class="lt-card pn-panel-g rk-card"><header><h3><i class="fa-solid ${icono}"></i> ${titulo}</h3><p>${nota}</p></header>
        ${filas.length ? `<ol class="pn-an-barras">${filas.map((x, i) => fila(x, i, Math.max(2, valor(x) / max * 100))).join('')}</ol>` : '<p class="pn-an-vacio">Sin datos con estos filtros.</p>'}
        ${resto > 0 ? `<button type="button" class="tc-filtrar rk-mas" data-mas="${id}"><i class="fa-solid ${todas ? 'fa-chevron-up' : 'fa-chevron-down'}"></i> ${todas ? 'Ver menos' : `Ver ${resto} más`}</button>` : ''}
        ${lista.total > lista.filas.length && todas ? `<p class="tc-sub">Se muestran los primeros ${lista.filas.length} de ${lista.total.toLocaleString('es-CO')}.</p>` : ''}
      </div>`;
    };
    const numeros = (x) => (porPct
      ? `<b>${pct(x.pct)}</b><small>${num(x.pnc)} NC de ${num(x.producido)}</small>`
      : `<b>${num(x.pnc)}</b><small>${x.producido ? pct(x.pct) + ' de ' + num(x.producido) : 'sin producción en el periodo'}</small>`);
    const filaBoton = (attr, i, ancho, nombre, x, titulo) => `<li><button type="button" class="pn-an-fila" ${attr} title="${esc(titulo)}">
        <span class="pn-an-pos">${i + 1}</span>
        <span class="pn-an-cuerpo"><span class="pn-an-nombre">${nombre}</span>
          <span class="pn-an-riel"><span class="pn-an-barra tc-barra-pnc" style="width:${ancho}%"></span></span></span>
        <span class="pn-an-num">${numeros(x)}</span></button></li>`;
    const notaMin = (m) => (porPct ? `Por % no conforme; solo con ${num(m)} unidades producidas o más en el periodo.` : 'Por unidades no conformes.');
    $('tcPanel').innerHTML = `
      <div class="rk-barra">
        <div class="pn-seg" role="group" aria-label="Ordenar el ranking por">
          <button type="button" data-criterio="pct" class="${porPct ? 'activa' : ''}" aria-pressed="${porPct}"><i class="fa-solid fa-percent"></i> % no conforme</button>
          <button type="button" data-criterio="cantidad" class="${porPct ? '' : 'activa'}" aria-pressed="${!porPct}"><i class="fa-solid fa-hashtag"></i> Cantidad</button>
        </div>
        <p class="pn-nota">Toca una referencia, un color o un lote para filtrar o ver el detalle.</p>
      </div>
      <div class="pn-graficas rk-grid">
        ${bloque('referencias', 'fa-barcode', 'Referencias', r.referencias,
          (x, i, w) => filaBoton(`data-ref="${esc(x.referencia)}"`, i, w, `${puntos(x.color)}${esc(x.referencia)}`, x, 'Filtrar por ' + x.referencia), notaMin(r.minimoRef))}
        ${bloque('colores', 'fa-palette', 'Colores', r.colores,
          (x, i, w) => filaBoton(`data-color="${esc(x.color)}"`, i, w, `${puntos(x.color)}${esc(x.color)}`, x, 'Filtrar por ' + x.color), notaMin(r.minimo))}
        ${bloque('motivos', 'fa-list-ol', 'Motivos', r.motivos,
          (x, i, w) => `<li><div class="pn-an-fila">
            <span class="pn-an-pos">${i + 1}</span>
            <span class="pn-an-cuerpo"><span class="pn-an-nombre" title="${esc(x.motivo)}">${esc(x.motivo)}</span>
              <span class="pn-an-riel"><span class="pn-an-barra tc-barra-pnc" style="width:${w}%"></span></span></span>
            <span class="pn-an-num"><b>${num(x.pnc)}</b><small>${pct(x.parte, 1)} del no conforme · ${x.registros.toLocaleString('es-CO')} reg.</small></span>
          </div></li>`, 'Siempre por unidades no conformes (los motivos no tienen producción propia).')}
        ${bloque('lotes', 'fa-boxes-stacked', 'Lotes', r.lotes,
          (x, i, w) => filaBoton(`data-lote="${esc(x.lote)}"`, i, w, `${esc(x.lote)} <span class="rk-det">${esc(x.area)} · ${esc(x.referencia || '—')}</span>`, x, 'Ver el lote ' + x.lote),
          (porPct ? `Por % no conforme; solo lotes con ${num(r.minimoLote)} unidades o más.` : 'Por unidades no conformes.') + ' Lote completo; F1, F2, F3, Inyección y Cableado.')}
      </div>`;
    const p = $('tcPanel');
    p.querySelectorAll('[data-criterio]').forEach(b => b.addEventListener('click', () => { if (criterioRanking !== b.dataset.criterio) { criterioRanking = b.dataset.criterio; cargarRanking(); } }));
    p.querySelectorAll('[data-mas]').forEach(b => b.addEventListener('click', () => { verMasRanking[b.dataset.mas] = !verMasRanking[b.dataset.mas]; pintarRanking(); }));
    p.querySelectorAll('[data-ref]').forEach(b => b.addEventListener('click', () => { F.q = b.dataset.ref; cambio(); }));
    p.querySelectorAll('[data-color]').forEach(b => b.addEventListener('click', () => { F.color = b.dataset.color; cambio(); }));
    p.querySelectorAll('[data-lote]').forEach(b => b.addEventListener('click', () => abrirLote(b.dataset.lote)));
  }

  // ------------------------------------------------------------ garantías
  async function cargarGarantias() {
    if (garantiasD) { pintarGarantias(); return; }
    const mia = ++secGarantias;
    $('tcPanel').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const r = await api('garantias?' + parametros());
      if (mia !== secGarantias || pestana !== 'garantias') return;
      garantiasD = r;
      pintarGarantias();
    } catch (e) {
      if (mia !== secGarantias) return;
      $('tcPanel').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }

  function pintarGarantias() {
    destruirGraficas();
    const g = garantiasD, a = g.anterior;
    const MOSTRAR = 10;
    const lista = (id, icono, titulo, L, nombre, attr) => {
      const todas = verMasRanking[id];
      const filas = todas ? L.filas : L.filas.slice(0, MOSTRAR);
      const max = Math.max(...L.filas.map(x => x.unidades), 1);
      const resto = L.filas.length - MOSTRAR;
      return `<div class="lt-card pn-an-top rk-card"><header><h3><i class="fa-solid ${icono}"></i> ${titulo}</h3><span>${L.total.toLocaleString('es-CO')}</span></header>
        ${filas.length ? `<ol class="pn-an-barras">${filas.map((x, i) => {
          const cuerpo = `<span class="pn-an-pos">${i + 1}</span>
            <span class="pn-an-cuerpo"><span class="pn-an-nombre" title="${esc(nombre(x, true))}">${nombre(x)}</span>
              <span class="pn-an-riel"><span class="pn-an-barra ga-barra" style="width:${Math.max(2, x.unidades / max * 100)}%"></span></span></span>
            <span class="pn-an-num"><b>${num(x.unidades)}</b><small>${num(x.solicitudes)} solicitud${x.solicitudes === 1 ? '' : 'es'}</small></span>`;
          return attr ? `<li><button type="button" class="pn-an-fila" ${attr(x)}>${cuerpo}</button></li>` : `<li><div class="pn-an-fila">${cuerpo}</div></li>`;
        }).join('')}</ol>` : '<p class="pn-an-vacio">Sin garantías aprobadas con estos filtros.</p>'}
        ${resto > 0 ? `<button type="button" class="tc-filtrar rk-mas" data-mas="${id}"><i class="fa-solid ${todas ? 'fa-chevron-up' : 'fa-chevron-down'}"></i> ${todas ? 'Ver menos' : `Ver ${resto} más`}</button>` : ''}
        ${L.total > L.filas.length && todas ? `<p class="tc-sub">Se muestran los primeros ${L.filas.length} de ${L.total.toLocaleString('es-CO')}.</p>` : ''}
      </div>`;
    };
    const avisos = [];
    if (g.porArea) avisos.push('Las garantías no se filtran por área: se muestran las de todas las áreas.');
    if (g.invalidas) avisos.push(`No se cuentan ${num(g.invalidas)} garantía(s) aprobada(s) con fecha de reporte vacía, ilegible o futura.`);
    $('tcPanel').innerHTML = `
      <div class="pn-kpis tc-kpis-3">
        <div class="pn-kpi"><span class="pn-kpi-et">Garantías aprobadas</span><b>${num(g.solicitudes)}</b>
          <div class="pn-kpi-pie">${a ? delta(g.solicitudes, a.solicitudes) + `<small>antes: ${num(a.solicitudes)} (${fechaCorta(a.desde)} – ${fechaCorta(a.hasta)})</small>` : ''}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Unidades</span><b>${num(g.unidades)}</b>
          <div class="pn-kpi-pie">${a ? delta(g.unidades, a.unidades) + `<small>antes: ${num(a.unidades)}</small>` : ''}</div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Por tipo</span>
          <ul class="ga-tipos">${g.porTipo.map(t => `<li><span>${esc(t.tipo)}</span><b>${num(t.solicitudes)}</b><small>${num(t.unidades)} u.</small></li>`).join('')}</ul></div>
      </div>
      ${avisos.length ? `<p class="pn-nota"><i class="fa-solid fa-circle-info"></i> ${avisos.join(' ')}</p>` : ''}
      <div class="lt-card pn-panel-g ga-mes"><header><h3><i class="fa-solid fa-chart-column"></i> Garantías aprobadas por mes</h3><p class="tc-sub">Últimos 12 meses hasta el final del periodo, por fecha de reporte (* = mes incompleto). Solo cantidades: una garantía llega meses después de producir.</p></header>
        <div class="ga-canvas"><canvas id="gaMes" aria-label="Garantías aprobadas por mes"></canvas></div></div>
      <div class="pn-an-grid ga-listas">
        ${lista('g-ref', 'fa-barcode', 'Referencias', g.referencias, (x, plano) => (plano ? x.referencia : `${puntos(x.color)}${esc(x.referencia)}`), x => `data-ref="${esc(x.referencia)}" title="Filtrar por ${esc(x.referencia)}"`)}
        ${lista('g-pro', 'fa-triangle-exclamation', 'Problemas', g.problemas, (x, plano) => (plano ? x.problema : esc(x.problema)), null)}
        ${lista('g-col', 'fa-palette', 'Colores', g.colores, (x, plano) => (plano ? x.color : `${puntos(x.color)}${esc(x.color)}`), x => `data-color="${esc(x.color)}" title="Filtrar por ${esc(x.color)}"`)}
      </div>`;
    if (typeof Chart !== 'undefined') {
      graficas.push(new Chart($('gaMes'), {
        type: 'bar',
        data: { labels: g.serie.map(x => nombreMes(x.mes, x.parcial) + ' ' + x.mes.slice(2, 4)), datasets: [
          { label: 'Solicitudes', data: g.serie.map(x => x.solicitudes), backgroundColor: g.serie.map(x => (x.parcial ? '#1A286488' : '#1A2864')), borderRadius: 3, yAxisID: 'y' },
          { label: 'Unidades', data: g.serie.map(x => x.unidades), type: 'line', borderColor: '#DF0000', backgroundColor: '#DF0000', pointRadius: 3, tension: 0.25, yAxisID: 'y2' },
        ] },
        options: { maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
          scales: { y: { beginAtZero: true, position: 'left', title: { display: true, text: 'Solicitudes', font: { size: 11 } }, grid: { color: '#EEF0F4' } },
            y2: { beginAtZero: true, position: 'right', title: { display: true, text: 'Unidades', font: { size: 11 } }, grid: { display: false } },
            x: { grid: { display: false }, ticks: { font: { size: 10 } } } } },
      }));
    }
    const p = $('tcPanel');
    p.querySelectorAll('[data-mas]').forEach(b => b.addEventListener('click', () => { verMasRanking[b.dataset.mas] = !verMasRanking[b.dataset.mas]; pintarGarantias(); }));
    p.querySelectorAll('[data-ref]').forEach(b => b.addEventListener('click', () => { F.q = b.dataset.ref; cambio(); }));
    p.querySelectorAll('[data-color]').forEach(b => b.addEventListener('click', () => { F.color = b.dataset.color; cambio(); }));
  }

  // ------------------------------------------------------------ metas
  let metasAreas = [];
  async function abrirMetas() {
    ultimoFoco = document.activeElement;
    $('tcMetasError').hidden = true;
    $('tcMetasLista').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div></div>';
    $('tcMetas').hidden = false;
    document.body.style.overflow = 'hidden';
    $('tcMetasGuardar').disabled = true;
    try {
      const r = await api('metas');
      metasAreas = [{ id: 'general', nombre: 'General (toda la planta)' }, ...r.areas];
      const val = (k) => (r.metas[k] != null ? String(r.metas[k]).replace('.', ',') : '');
      $('tcMetasLista').innerHTML = metasAreas.map(a => `
        <label class="tc-meta ${a.id === 'general' ? 'tc-meta-general' : ''}"><span>${esc(a.nombre)}</span>
          <span class="tc-meta-campo"><input type="text" inputmode="decimal" maxlength="6" data-meta="${esc(a.id)}" value="${esc(val(a.id))}" placeholder="Sin meta" aria-label="Meta de ${esc(a.nombre)} en %"><b>%</b></span></label>`).join('')
        + (r.actualizado ? `<p class="tc-sub">Último cambio: ${esc(new Date(r.actualizado.en).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }))}${r.actualizado.por ? ' por ' + esc(r.actualizado.por) : ''}.</p>` : '');
      $('tcMetasGuardar').disabled = false;
      const primero = $('tcMetasLista').querySelector('input');
      if (primero) primero.focus();
    } catch (e) {
      $('tcMetasLista').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }
  function cerrarMetas() {
    $('tcMetas').hidden = true;
    document.body.style.overflow = '';
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }
  async function guardarMetas(e) {
    e.preventDefault();
    const metas = {};
    let error = '';
    $('tcMetasLista').querySelectorAll('[data-meta]').forEach(inp => {
      const t = inp.value.trim().replace(',', '.');
      inp.removeAttribute('aria-invalid');
      if (!t) { metas[inp.dataset.meta] = null; return; }
      const n = Number(t);
      if (!Number.isFinite(n) || n <= 0 || n > 100) { inp.setAttribute('aria-invalid', 'true'); if (!error) { error = 'Cada meta debe ser un % mayor que 0 y hasta 100 (por ejemplo 0,5).'; inp.focus(); } return; }
      metas[inp.dataset.meta] = n;
    });
    if (error) { $('tcMetasError').textContent = error; $('tcMetasError').hidden = false; return; }
    $('tcMetasGuardar').disabled = true;
    try {
      const r = await api('metas', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ metas }) });
      cerrarMetas();
      toast(r.cambios ? 'Metas guardadas' : 'No hubo cambios en las metas', 'ok');
      if (r.cambios) { inicio = null; if (pestana === 'resumen') cargarInicio(); }
    } catch (err) {
      $('tcMetasError').textContent = err.message; $('tcMetasError').hidden = false;
    } finally {
      $('tcMetasGuardar').disabled = false;
    }
  }

  // ------------------------------------------------------------ lotes
  async function cargarLotes() {
    if (lotes) { pintarLotes(); return; }
    const mia = ++secLotes;
    $('tcPanel').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const r = await api('lotes?' + parametros());
      if (mia !== secLotes) return;
      lotes = r;
      pintarLotes();
    } catch (e) {
      if (mia !== secLotes) return;
      $('tcPanel').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }
  function pintarLotes() {
    const cols = [
      ['lote', 'Lote', false], ['fecha', 'Fecha', false], ['area', 'Área', false], ['linea', 'Línea', false],
      ['referencia', 'Referencia', false], ['color', 'Color', false], ['producido', 'Producido', true], ['pnc', 'No conforme', true], ['pct', '%', true],
    ];
    const filas = lotes.filas.slice().sort((a, b) => {
      const k = ordenLotes.col;
      const va = a[k], vb = b[k];
      const r = (typeof va === 'number' || typeof vb === 'number') ? (va ?? -1) - (vb ?? -1) : String(va || '').localeCompare(String(vb || ''), 'es');
      return ordenLotes.asc ? r : -r;
    });
    const resumenTxt = `<b>${lotes.total.toLocaleString('es-CO')}</b> lote(s) con producción o no conformes en el periodo · <b>${lotes.conPnc.toLocaleString('es-CO')}</b> con no conformes${lotes.recortado ? ` · se muestran los ${lotes.filas.length.toLocaleString('es-CO')} con más no conformes` : ''}`;
    $('tcPanel').innerHTML = `
      <p class="pn-nota">Fábrica 1, Fábrica 2, Fábrica 3, Inyección y Cableado (en Locales, Internacional y Superficie el PNC no trae lote). Producido y no conforme son del lote completo. Toca un lote para ver sus registros.</p>
      <p class="pn-tabla-res">${resumenTxt}</p>
      ${filas.length ? `<div class="pn-tabla-caja"><table class="pn-tabla tc-tabla">
        <thead><tr>${cols.map(([k, t, n]) => `<th class="${n ? 'num' : ''} ${ordenLotes.col === k ? 'ordenada' : ''}"><button type="button" data-orden="${k}">${t} <i class="fa-solid ${ordenLotes.col === k ? (ordenLotes.asc ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort'}"></i></button></th>`).join('')}<th>Motivos principales</th></tr></thead>
        <tbody>${filas.map(l => `<tr data-lote="${esc(l.lote)}" tabindex="0">
          <td class="tc-lote">${esc(l.lote)}</td><td>${fechaCorta(l.fecha)}</td><td>${esc(l.area)}</td><td>${esc(l.linea || '—')}</td>
          <td class="tc-ref">${esc(l.referencia || '—')}${l.variasReferencias ? '<span class="tc-aviso-ref">varias referencias</span>' : ''}</td>
          <td>${puntos(l.color)}${esc(l.color)}</td>
          <td class="num">${num(l.producido)}</td><td class="num">${num(l.pnc)}</td>
          <td class="num ${l.pct != null && l.pct >= 2 ? 'tc-pct-alto' : ''}">${pct(l.pct)}</td>
          <td class="tc-mot">${l.motivos.map(m => `${esc(m.motivo)} (${num(m.cantidad)})`).join('<br>') || '—'}</td>
        </tr>`).join('')}</tbody></table></div>` : '<p class="pn-an-vacio">No hay lotes con estos filtros.</p>'}`;
    $('tcPanel').querySelectorAll('[data-orden]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.orden;
      ordenLotes = { col: k, asc: ordenLotes.col === k ? !ordenLotes.asc : ['lote', 'area', 'linea', 'referencia', 'color'].includes(k) };
      pintarLotes();
    }));
    $('tcPanel').querySelectorAll('tr[data-lote]').forEach(tr => {
      tr.addEventListener('click', () => abrirLote(tr.dataset.lote));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') abrirLote(tr.dataset.lote); });
    });
  }

  async function abrirLote(lote) {
    ultimoFoco = document.activeElement;
    $('tcModalTitulo').textContent = 'Lote ' + lote;
    $('tcModalSub').textContent = 'Cargando…';
    $('tcModalCuerpo').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div></div>';
    $('tcModal').hidden = false;
    document.body.style.overflow = 'hidden';
    $('tcCerrar').focus();
    try {
      const d = await api('lote?lote=' + encodeURIComponent(lote));
      $('tcModalSub').innerHTML = `${esc(d.area)} · ${esc(d.linea || 'sin línea')} · ${esc(d.referencia || '')} · ${puntos(d.color)}${esc(d.color)} · producido <b>${num(d.producido)}</b> · no conforme <b>${num(d.pnc)}</b> (${pct(d.pct)})`;
      $('tcModalCuerpo').innerHTML = `
        <div><h3>No conformes (${d.noConforme.length})</h3>${d.noConforme.length ? `<div class="tc-scroll"><table class="tc-mini">
          <thead><tr><th>Fecha</th><th>Motivo</th><th class="num">Cantidad</th><th>Referencia en PNC</th><th>Línea / proceso</th><th>Observaciones</th></tr></thead>
          <tbody>${d.noConforme.map(x => `<tr><td>${fechaCorta(x.fecha)}</td><td>${esc(x.motivo || '—')}</td><td class="num">${num(x.cantidad)}</td><td>${esc(x.referencia || '—')}</td><td>${esc([x.linea, x.proceso].filter(Boolean).join(' · ') || '—')}</td><td>${esc(x.observaciones || '')}</td></tr>`).join('')}</tbody>
        </table></div>` : '<p class="pn-an-vacio">Este lote no tiene no conformes.</p>'}</div>
        <div><h3>Producción (${d.produccion.length})</h3><p class="tc-sub">En gris, las operaciones que no son la final (no suman al producido).</p><div class="tc-scroll"><table class="tc-mini">
          <thead><tr><th>Fecha</th><th>Operación</th><th class="num">Cantidad</th><th>Referencia</th><th>Línea</th><th>OP</th></tr></thead>
          <tbody>${d.produccion.map(x => `<tr class="${x.final ? '' : 'tc-no-final'}"><td>${fechaCorta(x.fecha)}</td><td>${esc(x.operacion || '—')}</td><td class="num">${num(x.cantidad)}</td><td>${esc(x.referencia || '—')}</td><td>${esc(x.linea || '—')}</td><td>${esc(x.op || '')}</td></tr>`).join('')}</tbody>
        </table></div></div>`;
    } catch (e) {
      $('tcModalSub').textContent = '';
      $('tcModalCuerpo').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }
  function cerrarLote() {
    $('tcModal').hidden = true;
    document.body.style.overflow = '';
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }

  async function actualizarDatos() {
    const b = $('tcActualizar');
    b.disabled = true;
    $('tcEstado').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Volviendo a leer los archivos…';
    try {
      const r = await api('actualizar', { method: 'POST' });
      estado = r.estado;
      pintarEstado();
      toast('Datos actualizados', 'ok');
      cambio();
    } catch (e) {
      toast(e.message, 'error');
      if (estado) pintarEstado();
    } finally {
      b.disabled = false;
    }
  }

  function enlazar() {
    document.querySelectorAll('.pn-periodos [data-periodo]').forEach(b => b.addEventListener('click', () => { aplicarPeriodo(b.dataset.periodo); if (b.dataset.periodo !== 'fechas') cambio(); }));
    ['tcDesde', 'tcHasta'].forEach(id => $(id).addEventListener('change', () => {
      if (!$('tcDesde').value || !$('tcHasta').value) return;
      if ($('tcDesde').value > $('tcHasta').value) { toast('La fecha "Desde" es posterior a "Hasta".', 'error'); return; }
      F.desde = $('tcDesde').value; F.hasta = $('tcHasta').value; cambio();
    }));
    $('tcArea').addEventListener('change', () => { F.area = $('tcArea').value; cambio(); });
    $('tcColor').addEventListener('change', () => { F.color = $('tcColor').value; cambio(); });
    $('tcQ').addEventListener('input', () => { clearTimeout(temporizadorQ); temporizadorQ = setTimeout(() => { F.q = $('tcQ').value.trim(); cambio(); }, 450); });
    $('tcChips').addEventListener('click', (e) => { const b = e.target.closest('[data-quitar]'); if (b) { F[b.dataset.quitar] = ''; cambio(); } });
    document.querySelectorAll('.pn-tab').forEach(t => t.addEventListener('click', () => cambiarPestana(t.dataset.tab)));
    $('tcActualizar').addEventListener('click', actualizarDatos);
    $('tcCerrar').addEventListener('click', cerrarLote);
    $('tcModal').addEventListener('click', (e) => { if (e.target === $('tcModal')) cerrarLote(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('tcModal').hidden) cerrarLote();
      else if (!$('tcMetas').hidden) cerrarMetas();
    });
    $('tcBtnMetas').addEventListener('click', abrirMetas);
    $('tcMetasCerrar').addEventListener('click', cerrarMetas);
    $('tcMetasCancelar').addEventListener('click', cerrarMetas);
    $('tcMetas').addEventListener('click', (e) => { if (e.target === $('tcMetas')) cerrarMetas(); });
    $('tcMetasForm').addEventListener('submit', guardarMetas);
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
    if (!tienePermiso(PERMISO)) {
      alert('No tienes permiso para acceder al Tablero de calidad.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('tcBtnMetas').hidden = !tienePermiso(PERMISO_METAS);
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    enlazar();
    aplicarPeriodo('mes');
    pintarChips();
    cambiarPestana('resumen', true);
    try { await cargarEstado(); } catch (e) { return; }
    pintarChips();
    cargar();
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'tablero_calidad.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
