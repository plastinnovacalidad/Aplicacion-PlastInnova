// ========================================================================
// Máquinas – Metrología (07/12/2026, pedido por Julio).
//
// Las 21 máquinas con cuántas inspecciones de metrología tienen en el día
// (según la fecha de la inspección) y si fueron conformes:
//   - verde: todas conformes; rojo: alguna no conforme; ámbar: inspecciones
//     sin medidas; gris: sin inspecciones ese día.
//   - Orden: columna izquierda de la 1 a la 11 de arriba hacia abajo;
//     columna derecha de la 12 a la 21 de abajo hacia arriba.
//   - Tocar una máquina abre sus inspecciones del día con sus medidas.
//   - Filtro "Personas" (07/12/2026): al marcar una o varias personas el
//     tablero se ve igual (las 21 máquinas), pero los números, colores,
//     resumen y la ventana de cada máquina solo cuentan lo que hicieron esas
//     personas. Empieza siempre sin filtro.
//   - Pestaña "Seguimiento por persona" (07/12/2026): calendario de la
//     semana o el mes con cuántas inspecciones hizo una persona cada día
//     (todas, con o sin máquina). Días hábiles: lunes a sábado; los hábiles
//     sin inspecciones se marcan en ámbar. Tocar un día abre sus
//     inspecciones.
// Solo consulta. Con el día de hoy elegido se actualiza sola cada minuto.
// Backend: GET /api/moldes/maquinas/dia y /api/moldes/maquinas/:n/dia
// (permiso metrologia.tablero_maquinas o metrologia.gestion).
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['metrologia.tablero_maquinas', 'metrologia.gestion'];
  const API = '/api/moldes/maquinas/';
  const TOTAL = 21, FILAS = 11;
  const REFRESCO_MS = 60 * 1000;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  let fechaHoy = '';
  let datos = null;
  let secuencia = 0;
  let temporizador = null;
  let toastTimer = null;
  let maquinaAbierta = null;
  let ultimoFoco = null;
  const personasSel = new Set();
  let temporizadorFiltro = null;
  let vista = 'maquinas';
  const sg = { periodo: 'mes', ref: '', persona: '', datos: null, secuencia: 0, cargado: false };

  function hoyLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function fechaLarga(iso) {
    if (!iso) return '';
    const [a, m, d] = iso.split('-').map(Number);
    return new Date(a, m - 1, d).toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  function hora(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' });
  }
  function num(v) {
    if (v == null || v === '') return '—';
    const n = Number(v);
    return isNaN(n) ? esc(v) : n.toLocaleString('es-CO', { maximumFractionDigits: 3 });
  }
  function toast(texto, tipo) {
    const t = $('mmToast');
    t.textContent = texto;
    t.className = 'lt-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'lt-toast'; }, tipo === 'error' ? 6000 : 3500);
  }
  const filtroActivo = () => personasSel.size > 0;
  function listaNombres(nombres) {
    if (nombres.length <= 1) return nombres.join('');
    return nombres.slice(0, -1).join(', ') + ' y ' + nombres[nombres.length - 1];
  }

  async function api(ruta) {
    const res = await fetch(API + ruta, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró. Vuelve a iniciar sesión.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }
  function fechaElegida() { return $('mmFecha').value || hoyLocal(); }
  // Parámetros de consulta: día y, si hay filtro, las personas elegidas.
  function consulta() {
    return 'fecha=' + encodeURIComponent(fechaElegida()) + [...personasSel].map(n => '&personas=' + encodeURIComponent(n)).join('');
  }

  // Fila y columna de cada máquina en la cuadrícula de 2 x 11.
  function ubicacion(n) {
    if (n <= FILAS) return { fila: n, col: 1 };
    return { fila: FILAS - (n - FILAS) + 1, col: 2 }; // 12 → fila 11 … 21 → fila 2
  }

  function textoEstado(m) {
    if (m.estado === 'no_conforme') return `<span class="mm-est"><i class="fa-solid fa-circle-xmark"></i> ${m.noConformes} no conforme${m.noConformes === 1 ? '' : 's'}</span>`;
    if (m.estado === 'conforme') return '<span class="mm-est"><i class="fa-solid fa-circle-check"></i> Conforme</span>';
    if (m.estado === 'sin_medidas') return '<span class="mm-est"><i class="fa-solid fa-triangle-exclamation"></i> Sin medidas</span>';
    return '<span class="mm-est">Sin inspecciones</span>';
  }

  function pintarPlanta() {
    const cont = $('mmPlanta');
    const maquinas = (datos && datos.maquinas) || [];
    const html = maquinas.map(m => {
      const u = ubicacion(m.numero);
      const ultima = m.ultimaReferencia
        ? `<span class="mm-ref">${esc(m.ultimaReferencia)}<span class="mm-hora-ult"> · ${esc(hora(m.ultimaHora))}</span></span>`
        : '';
      const etiqueta = `${m.nombre}: ${m.total} inspecci${m.total === 1 ? 'ón' : 'ones'}`;
      return `<button type="button" class="mm-maq ${esc(m.estado)}" data-maquina="${m.numero}" style="grid-row:${u.fila};grid-column:${u.col};" aria-label="${esc(etiqueta)}">
        <span class="mm-maq-nombre">${esc(m.nombre)}</span>
        <span class="mm-maq-info">${ultima}${textoEstado(m)}</span>
        <span class="mm-maq-cant">${m.total}</span>
      </button>`;
    }).join('');
    const leyenda = `<div class="mm-leyenda" style="grid-row:1;grid-column:2;" aria-hidden="true">
      <span><i style="background:#009245"></i> Todas conformes</span>
      <span><i style="background:#DF0000"></i> Alguna no conforme</span>
      <span><i style="background:#C2620A"></i> Sin medidas</span>
      <span><i style="background:#B8BFCB"></i> Sin inspecciones</span>
    </div>`;
    cont.innerHTML = html + leyenda;
  }

  function pintarResumen() {
    const maquinas = (datos && datos.maquinas) || [];
    const total = maquinas.reduce((s, m) => s + m.total, 0);
    const nc = maquinas.reduce((s, m) => s + m.noConformes, 0);
    const conInsp = maquinas.filter(m => m.total > 0).length;
    const esHoy = datos && datos.fecha === datos.hoy;
    const filtro = (datos && datos.filtroPersonas) || [];
    $('mmResumen').innerHTML = `${esHoy ? '<b>Hoy</b>' : '<b>' + esc(fechaLarga(datos.fecha)) + '</b>'} · `
      + (filtro.length ? `${esc(listaNombres(filtro))} · ` : '')
      + `<b>${total}</b> inspecci${total === 1 ? 'ón' : 'ones'} en <b>${conInsp}</b> máquina${conInsp === 1 ? '' : 's'}`
      + (nc ? ` · <b class="mm-rojo">${nc} no conforme${nc === 1 ? '' : 's'}</b>` : '')
      + ` · actualizado ${esc(new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }))}`;
  }

  async function cargar(silencioso) {
    const mia = ++secuencia;
    if (!silencioso) $('mmResumen').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cargando…';
    try {
      const d = await api('dia?' + consulta());
      if (mia !== secuencia) return;
      datos = d;
      fechaHoy = d.hoy;
      // Si alguna persona elegida no tiene inspecciones este día, se quita
      // del filtro y se vuelve a pedir el tablero sin ella.
      if (pintarPersonas()) { cargar(true); return; }
      pintarPlanta();
      pintarResumen();
      if (maquinaAbierta) abrirMaquina(maquinaAbierta, true);
    } catch (e) {
      if (mia !== secuencia) return;
      if (!silencioso) $('mmResumen').textContent = 'No se pudo cargar el tablero.';
      toast(e.message, 'error');
    }
    programarRefresco();
  }

  // Solo se actualiza sola con el día de hoy elegido y la pestaña visible.
  function programarRefresco() {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => {
      if (document.hidden || vista !== 'maquinas' || fechaElegida() !== hoyLocal()) { programarRefresco(); return; }
      cargar(true);
    }, REFRESCO_MS);
  }

  function filaMedida(m) {
    const fuera = m.estado !== 'CONFORME';
    const rango = (m.minima != null && m.maxima != null) ? `${num(m.minima)} – ${num(m.maxima)}` : (m.tolerancia != null ? '±' + num(m.tolerancia) : '—');
    return `<tr class="${fuera ? 'fuera' : ''}">
      <td>${esc(m.cota || '—')}</td>
      <td>${num(m.estandar)}</td>
      <td>${rango}</td>
      <td><strong>${num(m.medida)}</strong></td>
      <td class="${fuera ? 'mm-fuera' : 'mm-ok'}">${fuera ? 'Fuera de tolerancia' : 'Conforme'}</td>
    </tr>`;
  }

  function tarjetaInspeccion(i, conMaquina) {
    const clase = i.estado === 'NO CONFORME' ? 'nc' : i.estado === 'SIN MEDIDAS' ? 'sm' : '';
    const badge = i.estado === 'NO CONFORME'
      ? `<span class="mm-badge nc"><i class="fa-solid fa-circle-xmark"></i> No conforme</span>`
      : i.estado === 'SIN MEDIDAS'
        ? `<span class="mm-badge sm"><i class="fa-solid fa-triangle-exclamation"></i> Sin medidas</span>`
        : `<span class="mm-badge ok"><i class="fa-solid fa-circle-check"></i> Conforme</span>`;
    const cotas = i.totalCotas
      ? (i.fuera ? `<span class="mm-fuera">${i.fuera} de ${i.totalCotas} cota${i.totalCotas === 1 ? '' : 's'} fuera</span>` : `${i.totalCotas} cota${i.totalCotas === 1 ? ' conforme' : 's conformes'}`)
      : 'Sin cotas medidas';
    const medidas = (i.medidas || []).length
      ? `<details${i.fuera ? ' open' : ''}><summary><i class="fa-solid fa-ruler"></i> Ver medidas (${i.medidas.length})</summary>
          <div class="mm-tabla-wrap"><table class="mm-tabla">
            <thead><tr><th>Cota</th><th>Estándar</th><th>Rango</th><th>Medida</th><th>Estado</th></tr></thead>
            <tbody>${i.medidas.map(filaMedida).join('')}</tbody>
          </table></div></details>`
      : '';
    return `<article class="mm-insp ${clase}">
      <div class="mm-insp-cab">
        <div><span class="mm-hora">${esc(hora(i.creadoEn))}</span><strong>${esc(i.referencia || 'Referencia')}</strong>${conMaquina === true ? `<span class="mm-insp-maq"><i class="fa-solid fa-gears"></i> ${i.maquina ? 'Máquina ' + esc(i.maquina) : 'Sin máquina'}</span>` : ''}</div>
        ${badge}
      </div>
      <div class="mm-insp-datos">
        <span><b>Inspección</b> #${esc(i.id)}</span>
        <span><b>Lote</b> ${esc(i.lote || '—')}</span>
        <span><b>Responsable</b> ${esc(i.responsable || '—')}</span>
        <span>${cotas}</span>
      </div>
      ${i.observacion ? `<div class="mm-obs"><b>Observación:</b> ${esc(i.observacion)}</div>` : ''}
      ${medidas}
    </article>`;
  }

  async function abrirMaquina(numero, refrescando) {
    maquinaAbierta = numero;
    const modal = $('mmModal');
    if (!refrescando) {
      ultimoFoco = document.activeElement;
      $('mmModalTitulo').textContent = `Máquina ${numero}`;
      $('mmModalSub').textContent = 'Cargando…';
      $('mmModalCuerpo').innerHTML = '<div class="mm-vacio"><i class="fa-solid fa-spinner fa-spin"></i> Cargando inspecciones…</div>';
      modal.hidden = false;
      document.body.style.overflow = 'hidden';
      $('mmCerrar').focus();
    }
    try {
      const d = await api(numero + '/dia?' + consulta());
      if (maquinaAbierta !== numero) return;
      const lista = d.inspecciones || [];
      const nc = lista.filter(i => i.estado === 'NO CONFORME').length;
      $('mmModalTitulo').textContent = d.maquina.nombre;
      $('mmModalSub').textContent = `${d.fecha === fechaHoy ? 'Hoy' : fechaLarga(d.fecha)} · ${lista.length} inspecci${lista.length === 1 ? 'ón' : 'ones'}`
        + (lista.length ? (nc ? ` · ${nc} no conforme${nc === 1 ? '' : 's'}` : ' · todas conformes') : '')
        + (filtroActivo() ? ` · solo de ${listaNombres([...personasSel])}` : '');
      $('mmModalCuerpo').innerHTML = lista.length
        ? lista.slice().reverse().map(tarjetaInspeccion).join('')
        : `<div class="mm-vacio">${filtroActivo() ? 'Las personas elegidas no tienen inspecciones en esta máquina ese día.' : 'No hay inspecciones de esta máquina ese día.'}</div>`;
    } catch (e) {
      if (!refrescando) $('mmModalCuerpo').innerHTML = `<div class="mm-vacio">${esc(e.message)}</div>`;
    }
  }

  function cerrarMaquina() {
    maquinaAbierta = null;
    $('mmModal').hidden = true;
    document.body.style.overflow = '';
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }

  // ---------------------------------------------- filtro por persona
  // Personas del día elegido. Se conservan las marcadas que sigan teniendo
  // inspecciones ese día; las demás se quitan del filtro.
  function pintarPersonas() {
    const personas = (datos && datos.personas) || [];
    const presentes = new Set(personas.map(p => p.nombre));
    const antes = personasSel.size;
    [...personasSel].forEach(n => { if (!presentes.has(n)) personasSel.delete(n); });
    $('mmPersonasLista').innerHTML = personas.length
      ? personas.map(p => `<label class="mm-persona"><input type="checkbox" value="${esc(p.nombre)}"${personasSel.has(p.nombre) ? ' checked' : ''}><span>${esc(p.nombre)}</span><small>${p.total}</small></label>`).join('')
      : '<div class="mm-personas-vacio">Nadie ha registrado inspecciones este día.</div>';
    pintarEstadoFiltro();
    return personasSel.size !== antes;
  }

  function pintarEstadoFiltro() {
    const activo = filtroActivo();
    const n = personasSel.size;
    $('mmPersonasTxt').textContent = activo ? `Personas (${n})` : 'Personas';
    $('mmPersonasBtn').classList.toggle('activo', activo);
    $('mmFiltro').hidden = !activo;
    $('mmChips').innerHTML = [...personasSel].map(nm => `<button type="button" class="mm-chip" data-quitar="${esc(nm)}" aria-label="Quitar ${esc(nm)} del filtro">${esc(nm)} <i class="fa-solid fa-xmark"></i></button>`).join('');
  }

  function cambioFiltro() {
    pintarEstadoFiltro();
    clearTimeout(temporizadorFiltro);
    $('mmResumen').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cargando…';
    temporizadorFiltro = setTimeout(() => cargar(), 250);
  }

  // ---------------------------------------------- seguimiento por persona
  const DIAS_CAB = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
  function aFecha(iso) { const [a, m, d] = iso.split('-').map(Number); return new Date(a, m - 1, d); }
  function aIso(f) { return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`; }
  function sumarDias(iso, n) { const f = aFecha(iso); f.setDate(f.getDate() + n); return aIso(f); }
  function lunesDe(iso) { const f = aFecha(iso); const dia = (f.getDay() + 6) % 7; f.setDate(f.getDate() - dia); return aIso(f); }

  // Rango del periodo que contiene la fecha de referencia.
  function rangoPeriodo() {
    if (sg.periodo === 'semana') { const desde = lunesDe(sg.ref); return { desde, hasta: sumarDias(desde, 6) }; }
    const f = aFecha(sg.ref);
    return { desde: aIso(new Date(f.getFullYear(), f.getMonth(), 1)), hasta: aIso(new Date(f.getFullYear(), f.getMonth() + 1, 0)) };
  }
  function textoPeriodo(r) {
    if (sg.periodo === 'mes') return aFecha(r.desde).toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
    const o = { day: 'numeric', month: 'short' };
    return `${aFecha(r.desde).toLocaleDateString('es-CO', o)} – ${aFecha(r.hasta).toLocaleDateString('es-CO', o)}`;
  }
  function moverPeriodo(paso) {
    if (sg.periodo === 'semana') sg.ref = sumarDias(lunesDe(sg.ref), 7 * paso);
    else { const f = aFecha(sg.ref); sg.ref = aIso(new Date(f.getFullYear(), f.getMonth() + paso, 1)); }
    cargarSeguimiento();
  }

  async function cargarSeguimiento() {
    const mia = ++sg.secuencia;
    const r = rangoPeriodo();
    const tp = textoPeriodo(r);
    $('sgPeriodo').textContent = tp.charAt(0).toUpperCase() + tp.slice(1);
    $('sgResumen').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cargando…';
    try {
      const d = await api(`seguimiento?desde=${r.desde}&hasta=${r.hasta}` + (sg.persona ? '&persona=' + encodeURIComponent(sg.persona) : ''));
      if (mia !== sg.secuencia) return;
      sg.datos = d;
      pintarSelectorPersona(d.personas);
      pintarSeguimiento();
    } catch (e) {
      if (mia !== sg.secuencia) return;
      $('sgResumen').textContent = 'No se pudo cargar el seguimiento.';
      toast(e.message, 'error');
    }
  }

  // Personas que inspeccionaron en el periodo. La elegida se conserva
  // aunque en este periodo no tenga inspecciones (se ve el calendario en 0).
  function pintarSelectorPersona(personas) {
    const sel = $('sgPersona');
    const lista = personas.slice();
    if (sg.persona && !lista.some(p => p.nombre === sg.persona)) lista.push({ nombre: sg.persona, total: 0 });
    sel.innerHTML = '<option value="">Elige una persona</option>'
      + lista.map(p => `<option value="${esc(p.nombre)}">${esc(p.nombre)} (${p.total})</option>`).join('');
    sel.value = sg.persona;
  }

  function pintarSeguimiento() {
    const d = sg.datos;
    const cal = $('sgCalendario');
    const cab = DIAS_CAB.map(t => `<div class="sg-cab">${t}</div>`).join('');
    if (!sg.persona) {
      $('sgResumen').textContent = d.personas.length
        ? `${d.personas.length} persona${d.personas.length === 1 ? '' : 's'} inspeccionaron en este periodo. Elige una para ver su calendario.`
        : 'Nadie registró inspecciones en este periodo.';
      cal.innerHTML = cab + '<div class="sg-vacio">Elige una persona.</div>';
      return;
    }
    const porDia = d.porDia || {};
    const valores = Object.values(porDia);
    const max = Math.max(1, ...valores);
    const total = valores.reduce((a, b) => a + b, 0);
    let habiles = 0, habilesCon = 0, domingosCon = 0;
    let celdas = '';
    const primero = aFecha(d.desde);
    for (let i = 0; i < (primero.getDay() + 6) % 7; i++) celdas += '<div class="sg-dia vacio" aria-hidden="true"></div>';
    for (let iso = d.desde; iso <= d.hasta; iso = sumarDias(iso, 1)) {
      const f = aFecha(iso);
      const domingo = f.getDay() === 0;
      const futuro = iso > d.hoy;
      const n = porDia[iso] || 0;
      if (!domingo && !futuro) { habiles++; if (n) habilesCon++; }
      if (domingo && n) domingosCon++;
      let clase = 'sg-dia';
      if (futuro) clase += ' futuro';
      else if (n) clase += ' n' + Math.min(4, Math.ceil((n / max) * 4));
      else if (domingo) clase += ' domingo';
      else clase += ' cero';
      if (iso === d.hoy) clase += ' hoy';
      const etiqueta = `${f.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })}: ${n} inspecci${n === 1 ? 'ón' : 'ones'}`;
      const cant = futuro || (domingo && !n) ? '' : n;
      celdas += n
        ? `<button type="button" class="${clase}" data-fecha="${iso}" aria-label="${esc(etiqueta)}"><span class="sg-num">${f.getDate()}</span><span class="sg-cant">${cant}</span></button>`
        : `<div class="${clase}" aria-label="${esc(etiqueta)}"><span class="sg-num">${f.getDate()}</span><span class="sg-cant">${cant}</span></div>`;
    }
    cal.innerHTML = cab + celdas;
    const diasCon = habilesCon + domingosCon;
    const prom = diasCon ? (total / diasCon).toLocaleString('es-CO', { maximumFractionDigits: 1 }) : '0';
    $('sgResumen').innerHTML = `<b>${esc(sg.persona)}</b> · ${esc(textoPeriodo(rangoPeriodo()))} · <b>${total}</b> inspecci${total === 1 ? 'ón' : 'ones'}`
      + ` · promedio <b>${prom}</b> por día inspeccionado`
      + ` · inspeccionó <b>${habilesCon}</b> de <b>${habiles}</b> día${habiles === 1 ? '' : 's'} hábil${habiles === 1 ? '' : 'es'}`
      + (domingosCon ? ` (y ${domingosCon} domingo${domingosCon === 1 ? '' : 's'})` : '');
  }

  async function abrirDiaPersona(fecha) {
    maquinaAbierta = null;
    ultimoFoco = document.activeElement;
    const persona = sg.persona;
    $('mmModalTitulo').textContent = persona;
    $('mmModalSub').textContent = 'Cargando…';
    $('mmModalCuerpo').innerHTML = '<div class="mm-vacio"><i class="fa-solid fa-spinner fa-spin"></i> Cargando inspecciones…</div>';
    $('mmModal').hidden = false;
    document.body.style.overflow = 'hidden';
    $('mmCerrar').focus();
    try {
      const d = await api(`seguimiento/inspecciones?fecha=${fecha}&persona=${encodeURIComponent(persona)}`);
      const lista = d.inspecciones || [];
      const nc = lista.filter(i => i.estado === 'NO CONFORME').length;
      $('mmModalSub').textContent = `${d.fecha === d.hoy ? 'Hoy' : fechaLarga(d.fecha)} · ${lista.length} inspecci${lista.length === 1 ? 'ón' : 'ones'}`
        + (lista.length ? (nc ? ` · ${nc} no conforme${nc === 1 ? '' : 's'}` : ' · todas conformes') : '');
      $('mmModalCuerpo').innerHTML = lista.length
        ? lista.slice().reverse().map(i => tarjetaInspeccion(i, true)).join('')
        : '<div class="mm-vacio">No hay inspecciones ese día.</div>';
    } catch (e) {
      $('mmModalCuerpo').innerHTML = `<div class="mm-vacio">${esc(e.message)}</div>`;
    }
  }

  function cambiarVista(v) {
    vista = v;
    const esMaq = v === 'maquinas';
    $('mmVistaMaquinas').hidden = !esMaq;
    $('mmVistaSeguimiento').hidden = esMaq;
    [['mmTabMaquinas', esMaq], ['mmTabSeguimiento', !esMaq]].forEach(([id, act]) => {
      $(id).classList.toggle('activa', act);
      $(id).setAttribute('aria-selected', act ? 'true' : 'false');
    });
    if (esMaq) { if (fechaElegida() === hoyLocal()) cargar(true); }
    else if (!sg.cargado) { sg.cargado = true; sg.ref = hoyLocal(); cargarSeguimiento(); }
  }

  function abrirPanelPersonas(abrir) {
    $('mmPersonasPanel').hidden = !abrir;
    $('mmPersonasBtn').setAttribute('aria-expanded', abrir ? 'true' : 'false');
  }

  function enlazar() {
    $('mmTabMaquinas').addEventListener('click', () => cambiarVista('maquinas'));
    $('mmTabSeguimiento').addEventListener('click', () => cambiarVista('seguimiento'));
    $('sgPersona').addEventListener('change', () => { sg.persona = $('sgPersona').value; cargarSeguimiento(); });
    document.querySelectorAll('.sg-seg [data-periodo]').forEach(b => b.addEventListener('click', () => {
      sg.periodo = b.dataset.periodo;
      document.querySelectorAll('.sg-seg [data-periodo]').forEach(x => x.classList.toggle('activo', x === b));
      cargarSeguimiento();
    }));
    $('sgAnterior').addEventListener('click', () => moverPeriodo(-1));
    $('sgSiguiente').addEventListener('click', () => moverPeriodo(1));
    $('sgHoy').addEventListener('click', () => { sg.ref = hoyLocal(); cargarSeguimiento(); });
    $('sgCalendario').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fecha]');
      if (b) abrirDiaPersona(b.dataset.fecha);
    });
    $('mmPersonasBtn').addEventListener('click', (e) => { e.stopPropagation(); abrirPanelPersonas($('mmPersonasPanel').hidden); });
    $('mmPersonasPanel').addEventListener('click', (e) => e.stopPropagation());
    $('mmPersonasLista').addEventListener('change', (e) => {
      const c = e.target.closest('input[type="checkbox"]');
      if (!c) return;
      if (c.checked) personasSel.add(c.value); else personasSel.delete(c.value);
      cambioFiltro();
    });
    $('mmPersonasListo').addEventListener('click', () => abrirPanelPersonas(false));
    const quitarTodo = () => {
      personasSel.clear();
      $('mmPersonasLista').querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = false; });
      abrirPanelPersonas(false);
      cambioFiltro();
    };
    $('mmPersonasLimpiar').addEventListener('click', quitarTodo);
    $('mmQuitarFiltro').addEventListener('click', quitarTodo);
    $('mmChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-quitar]');
      if (!b) return;
      personasSel.delete(b.dataset.quitar);
      $('mmPersonasLista').querySelectorAll('input[type="checkbox"]').forEach(c => { if (c.value === b.dataset.quitar) c.checked = false; });
      cambioFiltro();
    });
    document.addEventListener('click', () => { if (!$('mmPersonasPanel').hidden) abrirPanelPersonas(false); });
    $('mmPlanta').addEventListener('click', (e) => {
      const b = e.target.closest('[data-maquina]');
      if (b) abrirMaquina(Number(b.dataset.maquina));
    });
    $('mmFecha').addEventListener('change', () => cargar());
    $('mmHoy').addEventListener('click', () => { $('mmFecha').value = hoyLocal(); cargar(); });
    $('mmActualizar').addEventListener('click', () => cargar());
    $('mmCerrar').addEventListener('click', cerrarMaquina);
    $('mmModal').addEventListener('click', (e) => { if (e.target === $('mmModal')) cerrarMaquina(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('mmModal').hidden) cerrarMaquina();
      else if (!$('mmPersonasPanel').hidden) { abrirPanelPersonas(false); $('mmPersonasBtn').focus(); }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && vista === 'maquinas' && fechaElegida() === hoyLocal()) cargar(true);
    });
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
      alert('No tienes permiso para acceder al tablero de máquinas de metrología.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    $('mmFecha').value = hoyLocal();
    enlazar();
    cargar();
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'maquinas_metrologia.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
