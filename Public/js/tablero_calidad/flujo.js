// ========================================================================
// Tablero de calidad — pestaña "Flujo de rechazos" (14/12/2026, pedido por
// Julio, MIGRACIÓN #96). Qué área detectó cada rechazo y a qué área origen le
// corresponde, como un diagrama Sankey (SVG propio, sin librerías).
//   - Filtros: semana (lunes a domingo; por defecto la anterior completa) o
//     rango de fechas; áreas que detectan y áreas origen (varias a la vez).
//   - Indicadores frente al periodo anterior.
//   - Sankey: izquierda las áreas que detectan (orden fijo), derecha las
//     áreas origen de mayor a menor (las chicas van a "Otros"). Los flujos
//     detectados en casa van más intensos y con borde. Al pasar el cursor,
//     el detalle; al hacer clic, se filtra la tabla.
//   - En celular (hasta 640 px) el Sankey cambia a barras "detecta → origen".
//   - Tabla "Problemas más grandes": ordenable, 10 filas, exportar a Excel.
//   - Botón "Prefijos" (permiso tablero_calidad.prefijos): editar la tabla
//     de prefijos -> área origen y el umbral de "Otros".
// Backend: GET /api/tablero-calidad/flujo (utils/flujoRechazos.js).
// Usa token y escapeHtml() de comun.js / app.js. La pestaña la abre
// js/tablero_calidad/app.js con window.FlujoRechazos.mostrar(panel).
// ========================================================================
(function () {
  'use strict';

  const API = '/api/tablero-calidad/flujo';
  const ESPECIAL = '=DETECTA';
  const MOVIL = 640;
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  const num = (v) => (v == null ? '—' : Math.round(v).toLocaleString('es-CO'));
  const pct = (v, dec = 2) => (v == null ? '—' : v.toLocaleString('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec }) + ' %');
  const fCorta = (iso) => { const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; };
  const fDiaMes = (iso) => { const [, m, d] = iso.split('-'); return `${d}/${m}`; };
  const isoDe = (ms) => new Date(ms).toISOString().slice(0, 10);
  const DIA = 86400000;

  const est = {
    modo: 'semana', desde: null, hasta: null,
    detecta: new Set(), origen: new Set(),
    datos: null, sel: null, orden: { col: 'und', asc: false }, todas: false,
  };
  let panel = null, secuencia = 0, tooltip = null, redimTimer = null, ultimoAncho = 0;

  async function api(url, opciones = {}) {
    const res = await fetch(url, { ...opciones, headers: { ...(opciones.headers || {}), Authorization: 'Bearer ' + token }, cache: 'no-store' });
    let data = null;
    const tipo = res.headers.get('Content-Type') || '';
    if (tipo.includes('json')) { try { data = await res.json(); } catch (e) { data = null; } }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return opciones.blob ? res : data;
  }

  // ------------------------------------------------------------ semanas
  function hoyIso() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function lunesDe(iso) { const t = Date.parse(iso + 'T00:00:00Z'); return t - ((new Date(t).getUTCDay() + 6) % 7) * DIA; }
  function numSemana(msLunes) {
    const d = new Date(msLunes + 3 * DIA); // jueves de esa semana
    const primero = Date.UTC(d.getUTCFullYear(), 0, 4);
    return 1 + Math.round((d - primero) / DIA / 7 - 3 / 7 + ((new Date(primero).getUTCDay() + 6) % 7) / 7);
  }
  function semanas() {
    const lunesActual = lunesDe(hoyIso());
    const lista = [];
    for (let i = 1; i <= 26; i++) {
      const l = lunesActual - i * 7 * DIA;
      const desde = isoDe(l), hasta = isoDe(l + 6 * DIA);
      lista.push({ desde, hasta, texto: `Semana ${numSemana(l)} · ${fDiaMes(desde)} – ${fCorta(hasta)}${i === 1 ? ' (anterior)' : ''}` });
    }
    const l0 = lunesActual;
    lista.unshift({ desde: isoDe(l0), hasta: isoDe(l0 + 6 * DIA), texto: `Semana ${numSemana(l0)} · ${fDiaMes(isoDe(l0))} – ${fCorta(isoDe(l0 + 6 * DIA))} (en curso)` });
    return lista;
  }

  // ------------------------------------------------------------ armado
  function armar() {
    const sem = semanas();
    if (!est.desde) { est.desde = sem[1].desde; est.hasta = sem[1].hasta; }
    panel.innerHTML = `<div class="fl-raiz" id="flRaiz">
      <div class="lt-card fl-filtros">
        <div class="fl-fila">
          <label class="pn-f fl-semana"><span>Semana (lunes a domingo)</span>
            <select id="flSemana">${sem.map(s => `<option value="${s.desde}|${s.hasta}">${esc(s.texto)}</option>`).join('')}<option value="fechas">Rango de fechas…</option></select></label>
          <span class="fl-fechas" id="flFechas" hidden>
            <label class="pn-f"><span>Desde</span><input type="date" id="flDesde"></label>
            <label class="pn-f"><span>Hasta</span><input type="date" id="flHasta"></label>
          </span>
          <span class="fl-botones">
            <button type="button" class="lt-btn lt-btn-sec pn-btn-sm" id="flBtnPrefijos" hidden><i class="fa-solid fa-sliders"></i> Prefijos</button>
          </span>
        </div>
        <div class="fl-grupo"><span class="fl-grupo-t">Áreas que detectan</span><div class="fl-chips" id="flDetecta"></div></div>
        <details class="fl-grupo" id="flOrigenBox"><summary><span class="fl-grupo-t">Áreas origen</span> <span id="flOrigenRes">todas</span></summary><div class="fl-chips" id="flOrigen"></div></details>
      </div>
      <section id="flKpis"></section>
      <div class="lt-card fl-sankey-card">
        <header class="fl-cab"><h3><i class="fa-solid fa-diagram-project"></i> ¿Quién detecta y de dónde viene?</h3>
          <span class="fl-leyenda"><i class="fl-ley casa"></i> Detectado en casa <i class="fl-ley dev"></i> Devuelto por otras áreas</span></header>
        <div id="flSel" class="fl-sel" hidden></div>
        <div id="flGrafico" class="fl-grafico"></div>
      </div>
      <div class="lt-card fl-tabla-card">
        <header class="fl-cab"><h3><i class="fa-solid fa-list-ol"></i> Problemas más grandes</h3>
          <button type="button" class="lt-btn lt-btn-sec pn-btn-sm" id="flExcel"><i class="fa-solid fa-file-excel"></i> Exportar a Excel</button></header>
        <div id="flTabla"></div>
      </div>
      <p class="pn-nota" id="flNota"></p></div>`;
    const sel = document.getElementById('flSemana');
    const actual = `${est.desde}|${est.hasta}`;
    if (est.modo === 'fechas' || ![...sel.options].some(o => o.value === actual)) {
      sel.value = 'fechas'; document.getElementById('flFechas').hidden = false;
    } else sel.value = actual;
    document.getElementById('flDesde').value = est.desde; document.getElementById('flHasta').value = est.hasta;
    sel.addEventListener('change', () => {
      if (sel.value === 'fechas') { est.modo = 'fechas'; document.getElementById('flFechas').hidden = false; return; }
      est.modo = 'semana'; document.getElementById('flFechas').hidden = true;
      [est.desde, est.hasta] = sel.value.split('|'); est.sel = null; cargar();
    });
    ['flDesde', 'flHasta'].forEach(id => document.getElementById(id).addEventListener('change', () => {
      const d = document.getElementById('flDesde').value, h = document.getElementById('flHasta').value;
      if (!d || !h) return;
      if (d > h) { avisar('La fecha "Desde" es posterior a "Hasta".'); return; }
      est.desde = d; est.hasta = h; est.sel = null; cargar();
    }));
    document.getElementById('flExcel').addEventListener('click', exportar);
    document.getElementById('flBtnPrefijos').addEventListener('click', abrirPrefijos);
    // El panel lo comparten todas las pestañas: los clics se escuchan en la
    // raíz de esta pestaña (se crea de nuevo cada vez que se abre).
    document.getElementById('flRaiz').addEventListener('click', clicPanel);
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.className = 'fl-tip'; tooltip.hidden = true; tooltip.setAttribute('role', 'tooltip');
      document.body.appendChild(tooltip);
    }
  }

  function avisar(texto) {
    const t = document.getElementById('tcToast');
    if (!t) return;
    t.textContent = texto; t.className = 'lt-toast visible error';
    setTimeout(() => { t.className = 'lt-toast'; }, 5000);
  }

  function parametros() {
    const p = new URLSearchParams({ desde: est.desde, hasta: est.hasta });
    if (est.detecta.size) p.set('detecta', [...est.detecta].join(','));
    if (est.origen.size) p.set('origen', [...est.origen].join(','));
    return p.toString();
  }

  async function cargar() {
    const mia = ++secuencia;
    document.getElementById('flGrafico').innerHTML = '<div class="pn-cargando"><div class="pn-esq"></div><div class="pn-esq"></div></div>';
    try {
      const d = await api(`${API}?${parametros()}`);
      // Si mientras tanto se cambió de pestaña, no se pinta nada.
      if (mia !== secuencia || !document.getElementById('flRaiz')) return;
      est.datos = d;
      pintar();
    } catch (e) {
      if (mia !== secuencia || !document.getElementById('flRaiz')) return;
      document.getElementById('flGrafico').innerHTML = `<p class="pn-an-vacio">${esc(e.message)}</p>`;
    }
  }

  // ------------------------------------------------------------ pintar
  function pintar() {
    const d = est.datos;
    document.getElementById('flBtnPrefijos').hidden = !d.puedeEditarPrefijos;
    pintarChips();
    pintarKpis();
    pintarSel();
    pintarGrafico();
    pintarTabla();
    const ex = d.excluidas;
    document.getElementById('flNota').innerHTML = `<i class="fa-solid fa-circle-info"></i> Periodo ${fCorta(d.desde)} – ${fCorta(d.hasta)}, comparado con ${fCorta(d.anterior.desde)} – ${fCorta(d.anterior.hasta)}. `
      + `Se excluyeron ${num(ex.fechaInvalida)} fila(s) sin fecha o con fecha fuera de rango (de todos los archivos) y ${num(ex.sinCantidad)} sin cantidad en el periodo. `
      + `Las áreas origen con menos de ${num(d.umbralOtros)} und se agrupan en "Otros". Todavía no hay datos de Tapatuerca ni de Fábrica 4.`;
  }

  function pintarChips() {
    const d = est.datos;
    const chip = (grupo, valor, texto, activo) => `<button type="button" class="fl-chip ${activo ? 'activo' : ''}" data-grupo="${grupo}" data-valor="${esc(valor)}" aria-pressed="${activo}">${esc(texto)}</button>`;
    document.getElementById('flDetecta').innerHTML = chip('detecta', '', 'Todas', !est.detecta.size)
      + d.areasDetecta.map(a => chip('detecta', a.id, a.nombre, est.detecta.has(a.id))).join('');
    document.getElementById('flOrigen').innerHTML = chip('origen', '', 'Todas', !est.origen.size)
      + d.areasOrigen.map(a => chip('origen', a, a, est.origen.has(a))).join('');
    document.getElementById('flOrigenRes').textContent = est.origen.size ? `${est.origen.size} elegida(s)` : 'todas';
  }

  function delta(actual, antes) {
    if (antes == null) return '';
    if (!antes) return actual ? '<span class="pn-delta sube">nuevo</span>' : '';
    const v = (actual - antes) / antes * 100;
    const clase = Math.abs(v) < 0.5 ? 'igual' : (v > 0 ? 'sube' : 'baja');
    const icono = clase === 'igual' ? 'fa-equals' : (v > 0 ? 'fa-arrow-up' : 'fa-arrow-down');
    return `<span class="pn-delta ${clase}"><i class="fa-solid ${icono}"></i> ${v > 0 ? '+' : ''}${Math.round(v)} %</span>`;
  }

  function pintarKpis() {
    const t = est.datos.totales, a = est.datos.totalesAnt;
    document.getElementById('flKpis').innerHTML = `
      <div class="pn-kpis tc-kpis-3">
        <div class="pn-kpi"><span class="pn-kpi-et">Rechazadas en planta</span><b>${num(t.total)}</b>
          <div class="pn-kpi-pie">${delta(t.total, a.total)}<small>sem. anterior: ${num(a.total)}</small></div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Devueltas por otras áreas</span><b>${num(t.devueltas)} <small class="fl-kpi-pct">${pct(t.pctDevueltas, 0)}</small></b>
          <div class="pn-kpi-pie">${delta(t.devueltas, a.devueltas)}<small>sem. anterior: ${num(a.devueltas)} (${pct(a.pctDevueltas, 0)})</small></div></div>
        <div class="pn-kpi"><span class="pn-kpi-et">Detectadas en casa</span><b>${num(t.casa)}</b>
          <div class="pn-kpi-pie">${delta(t.casa, a.casa)}<small>sem. anterior: ${num(a.casa)}</small></div></div>
      </div>`;
  }

  // Nodos de origen con "Otros" para las chicas.
  function nodosOrigen() {
    const d = est.datos;
    const grandes = [], chicas = [];
    for (const o of d.origenes) (o.total >= d.umbralOtros ? grandes : chicas).push(o);
    const nodos = grandes.map(o => ({ ...o, miembros: [o.nombre] }));
    if (chicas.length) {
      const total = chicas.reduce((t, o) => t + o.total, 0);
      nodos.push({ nombre: 'Otros', total, casa: chicas.reduce((t, o) => t + o.casa, 0), devueltas: chicas.reduce((t, o) => t + o.devueltas, 0),
        ant: chicas.reduce((t, o) => t + o.ant, 0), color: d.colores.resto, miembros: chicas.map(o => o.nombre), desglose: chicas, producido: null, pctProducido: null });
    }
    return nodos;
  }
  const grupoDe = (nodos) => { const m = {}; nodos.forEach(n => n.miembros.forEach(x => { m[x] = n.nombre; })); return m; };

  // Flujos detecta -> nodo origen, separados en casa / devuelto.
  function flujos(nodosO) {
    const grupo = grupoDe(nodosO);
    const m = new Map();
    for (const x of est.datos.detalle) {
      if (!x.und && !x.ant) continue;
      const o = grupo[x.origen] || x.origen;
      const k = `${x.detecta}|${o}|${x.casa ? 1 : 0}`;
      const f = m.get(k) || { detecta: x.detecta, origen: o, casa: !!x.casa, und: 0, ant: 0 };
      f.und += x.und; f.ant += x.ant;
      m.set(k, f);
    }
    return [...m.values()];
  }

  function filasDe(detecta, origenNodo, nodosO) {
    const grupo = grupoDe(nodosO);
    return est.datos.detalle.filter(x => (!detecta || x.detecta === detecta) && (!origenNodo || (grupo[x.origen] || x.origen) === origenNodo));
  }
  function topProblemas(filas, n) {
    const m = new Map();
    for (const x of filas) {
      if (!x.und) continue;
      const k = x.codigo || x.nombre || x.origen;
      const p = m.get(k) || { codigo: x.codigo, nombre: x.nombre, und: 0 };
      p.und += x.und; m.set(k, p);
    }
    return [...m.values()].sort((a, b) => b.und - a.und).slice(0, n);
  }

  // ------------------------------------------------------------ Sankey
  function pintarGrafico() {
    const cont = document.getElementById('flGrafico');
    const d = est.datos;
    if (!d.totales.total) { cont.innerHTML = '<p class="pn-an-vacio">No hay rechazos con estos filtros.</p>'; return; }
    ultimoAncho = cont.clientWidth;
    if (ultimoAncho <= MOVIL) { pintarBarras(cont); return; }
    const nodosO = nodosOrigen();
    const nodosD = d.nodosDetecta.filter(n => n.total > 0);
    const links = flujos(nodosO).filter(f => f.und > 0);
    const W = Math.max(640, ultimoAncho);
    // Cada nodo ocupa al menos el alto de su etiqueta (2 líneas), así las
    // etiquetas quedan frente a su nodo y no se montan.
    const pad = 16, gap = 10, nodoW = 14, slotMin = 34, H0 = 420;
    const xL = Math.min(170, W * 0.2), xR = W - nodoW - Math.min(230, W * 0.27);
    const total = d.totales.total;
    const k = Math.min((H0 - 2 * pad - gap * (nodosD.length - 1)) / total, (H0 - 2 * pad - gap * (nodosO.length - 1)) / total);
    const altoLado = (lista) => lista.reduce((t, nd) => t + Math.max(slotMin, nd.total * k), 0) + gap * (lista.length - 1) + 2 * pad;
    const H = Math.max(H0, altoLado(nodosD), altoLado(nodosO));
    const ubicar = (lista, x) => {
      let y = (H - altoLado(lista)) / 2 + pad;
      return lista.map((nd, i) => {
        const h = Math.max(2, nd.total * k), slot = Math.max(slotMin, h);
        const r = { ...nd, x, y: y + (slot - h) / 2, h, i, salida: 0, entrada: 0 };
        y += slot + gap; return r;
      });
    };
    const L = ubicar(nodosD, xL), R = ubicar(nodosO, xR);
    const iL = Object.fromEntries(L.map(nd => [nd.nombre, nd])), iR = Object.fromEntries(R.map(nd => [nd.nombre, nd]));
    // Orden de los flujos dentro de cada nodo para que no se crucen de más.
    links.sort((a, b) => (iL[a.detecta].i - iL[b.detecta].i) || (iR[a.origen].i - iR[b.origen].i) || (b.casa - a.casa));
    const conPos = links.map(f => ({ ...f, h: f.und * k }));
    for (const f of conPos) { const s = iL[f.detecta]; f.ys = s.y + s.salida; s.salida += f.h; }
    [...conPos].sort((a, b) => (iR[a.origen].i - iR[b.origen].i) || (iL[a.detecta].i - iL[b.detecta].i) || (b.casa - a.casa))
      .forEach(f => { const t = iR[f.origen]; f.yt = t.y + t.entrada; t.entrada += f.h; });
    const x0 = xL + nodoW, x1 = xR, xm = (x0 + x1) / 2;
    const camino = (f) => `M${x0},${f.ys} C${xm},${f.ys} ${xm},${f.yt} ${x1},${f.yt} L${x1},${f.yt + f.h} C${xm},${f.yt + f.h} ${xm},${f.ys + f.h} ${x0},${f.ys + f.h} Z`;
    const colorO = (nombre) => (iR[nombre] ? iR[nombre].color : d.colores.resto);
    const selF = est.sel;
    const atenuado = (f) => selF && ((selF.detecta && selF.detecta !== f.detecta) || (selF.origen && selF.origen !== f.origen));

    // Etiquetas sin montarse: se reparten de arriba hacia abajo y, si se
    // salen, de abajo hacia arriba.
    const repartir = (nodos) => {
      const alto = 30;
      const ys = nodos.map(nd => nd.y + nd.h / 2 - 7);
      for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + alto);
      if (ys.length && ys[ys.length - 1] > H - alto + 6) {
        ys[ys.length - 1] = H - alto + 6;
        for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - alto);
      }
      return ys;
    };
    const yL = repartir(L), yR = repartir(R);
    const svg = [`<svg class="fl-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Diagrama de flujo de rechazos: áreas que detectan a la izquierda y áreas origen a la derecha">`];
    svg.push('<g class="fl-links">');
    conPos.forEach((f, i) => {
      svg.push(`<path d="${camino(f)}" class="fl-link ${f.casa ? 'casa' : 'dev'} ${atenuado(f) ? 'atenuado' : ''}" fill="${colorO(f.origen)}" ${f.casa ? `stroke="${colorO(f.origen)}"` : ''} data-flujo="${i}" tabindex="0" aria-label="${esc(`${f.detecta} → ${f.origen}: ${num(f.und)} und`)}"></path>`);
    });
    svg.push('</g>');
    L.forEach((nd, i) => {
      svg.push(`<rect class="fl-nodo" x="${nd.x}" y="${nd.y}" width="${nodoW}" height="${nd.h}" rx="2" fill="#1A2864" data-nodo-d="${esc(nd.nombre)}" tabindex="0"></rect>`);
      svg.push(`<text class="fl-et" x="${nd.x - 8}" y="${yL[i]}" text-anchor="end" dominant-baseline="middle" data-nodo-d="${esc(nd.nombre)}"><tspan class="fl-et-n">${esc(nd.nombre)}</tspan><tspan class="fl-et-v" x="${nd.x - 8}" dy="14">${num(nd.total)} und</tspan></text>`);
    });
    R.forEach((nd, i) => {
      const xt = nd.x + nodoW + 8;
      svg.push(`<rect class="fl-nodo" x="${nd.x}" y="${nd.y}" width="${nodoW}" height="${nd.h}" rx="2" fill="${nd.color}" data-nodo-o="${esc(nd.nombre)}" tabindex="0"></rect>`);
      svg.push(`<text class="fl-et" x="${xt}" y="${yR[i]}" dominant-baseline="middle" data-nodo-o="${esc(nd.nombre)}"><tspan class="fl-et-n">${esc(nd.nombre)}</tspan><tspan class="fl-et-v" x="${xt}" dy="14">${num(nd.total)} und${nd.pctProducido != null ? ` · ${pct(nd.pctProducido)} de lo producido` : ''}</tspan></text>`);
    });
    svg.push('</svg>');
    cont.innerHTML = `<div class="fl-svg-caja">${svg.join('')}</div>`;
    cont._links = conPos; cont._nodosO = nodosO; cont._L = L; cont._R = R;
    enlazarTip(cont);
  }

  // Celular: barras "detecta → origen".
  function pintarBarras(cont) {
    const nodosO = nodosOrigen();
    const links = flujos(nodosO).filter(f => f.und > 0).sort((a, b) => b.und - a.und);
    const max = Math.max(...links.map(f => f.und), 1);
    const colorDe = Object.fromEntries(nodosO.map(nd => [nd.nombre, nd.color]));
    cont.innerHTML = `<ol class="fl-barras">${links.map((f, i) => `
      <li><button type="button" class="fl-barra ${est.sel && ((est.sel.detecta && est.sel.detecta !== f.detecta) || (est.sel.origen && est.sel.origen !== f.origen)) ? 'atenuado' : ''}" data-flujo="${i}">
        <span class="fl-barra-t">${esc(f.detecta)} <i class="fa-solid fa-arrow-right"></i> <b>${esc(f.origen)}</b>${f.casa ? ' <small>en casa</small>' : ''}</span>
        <span class="fl-barra-riel"><span style="width:${Math.max(2, f.und / max * 100)}%;background:${colorDe[f.origen] || est.datos.colores.resto};opacity:${f.casa ? 1 : 0.6}"></span></span>
        <span class="fl-barra-v">${num(f.und)} und ${deltaTexto(f.und, f.ant)}</span>
      </button></li>`).join('')}</ol>`;
    cont._links = links; cont._nodosO = nodosO;
  }

  function deltaTexto(und, ant) {
    if (!ant) return und ? '<span class="fl-var sube">nuevo</span>' : '';
    const v = (und - ant) / ant * 100;
    if (Math.abs(v) < 0.5) return '<span class="fl-var">=</span>';
    return `<span class="fl-var ${v > 0 ? 'sube' : 'baja'}">${v > 0 ? '▲' : '▼'} ${Math.abs(Math.round(v))} %</span>`;
  }

  // ------------------------------------------------------------ detalle al pasar el cursor
  function htmlFlujo(f, nodosO) {
    const top = topProblemas(filasDe(f.detecta, f.origen, nodosO).filter(x => x.casa === f.casa), 3);
    return `<b>${esc(f.detecta)} → ${esc(f.origen)}: ${num(f.und)} und</b>${f.casa ? ' <small>(detectado en casa)</small>' : ''}
      <div class="fl-tip-var">Semana anterior: ${num(f.ant)} ${deltaTexto(f.und, f.ant)}</div>
      ${top.length ? `<ol>${top.map(p => `<li>${esc([p.codigo, p.nombre].filter(Boolean).join(' - ') || 'Sin motivo')} <b>${num(p.und)}</b></li>`).join('')}</ol>` : ''}`;
  }
  function htmlNodoD(nd) {
    const d = nd.desglose && Object.keys(nd.desglose).length ? `<ul>${Object.entries(nd.desglose).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<li>${esc(n)} <b>${num(v)}</b></li>`).join('')}</ul>` : '';
    return `<b>${esc(nd.nombre)} detectó ${num(nd.total)} und</b>${d}`;
  }
  function htmlNodoO(nd) {
    const otros = nd.desglose ? `<ul>${nd.desglose.map(o => `<li>${esc(o.nombre)} <b>${num(o.total)}</b></li>`).join('')}</ul>` : '';
    return `<b>${esc(nd.nombre)}: ${num(nd.total)} und</b>
      <div>En casa ${num(nd.casa)} · devueltas por otras áreas ${num(nd.devueltas)}</div>
      ${nd.pctProducido != null ? `<div>${pct(nd.pctProducido)} de lo producido (${num(nd.producido)})</div>` : ''}
      <div class="fl-tip-var">Semana anterior: ${num(nd.ant)} ${deltaTexto(nd.total, nd.ant)}</div>${otros}`;
  }
  function mostrarTip(html, ev) {
    tooltip.innerHTML = html; tooltip.hidden = false;
    const x = ev.clientX + 14, y = ev.clientY + 14;
    const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
    tooltip.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
    tooltip.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
  }
  function ocultarTip() { if (tooltip) tooltip.hidden = true; }
  function enlazarTip(cont) {
    const svg = cont.querySelector('svg');
    if (!svg) return;
    const contenido = (el) => {
      if (el.dataset.flujo != null) return htmlFlujo(cont._links[Number(el.dataset.flujo)], cont._nodosO);
      if (el.dataset.nodoD != null) return htmlNodoD(cont._L.find(n => n.nombre === el.dataset.nodoD));
      if (el.dataset.nodoO != null) return htmlNodoO(cont._R.find(n => n.nombre === el.dataset.nodoO));
      return null;
    };
    svg.addEventListener('mousemove', (ev) => {
      const el = ev.target.closest('[data-flujo],[data-nodo-d],[data-nodo-o]');
      const html = el && contenido(el);
      if (html) mostrarTip(html, ev); else ocultarTip();
    });
    svg.addEventListener('mouseleave', ocultarTip);
    svg.addEventListener('focusin', (ev) => {
      const el = ev.target.closest('[data-flujo],[data-nodo-d],[data-nodo-o]');
      const html = el && contenido(el);
      if (!html) return;
      const r = el.getBoundingClientRect();
      mostrarTip(html, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    });
    svg.addEventListener('focusout', ocultarTip);
  }

  // ------------------------------------------------------------ clics
  function clicPanel(ev) {
    const chip = ev.target.closest('.fl-chip');
    if (chip) {
      const conj = chip.dataset.grupo === 'detecta' ? est.detecta : est.origen;
      if (!chip.dataset.valor) conj.clear();
      else if (conj.has(chip.dataset.valor)) conj.delete(chip.dataset.valor); else conj.add(chip.dataset.valor);
      est.sel = null; cargar();
      return;
    }
    const cont = document.getElementById('flGrafico');
    const el = ev.target.closest('[data-flujo],[data-nodo-d],[data-nodo-o]');
    if (el && cont.contains(el)) {
      let nueva = null;
      if (el.dataset.flujo != null) { const f = cont._links[Number(el.dataset.flujo)]; nueva = { detecta: f.detecta, origen: f.origen }; }
      else if (el.dataset.nodoD != null) nueva = { detecta: el.dataset.nodoD };
      else if (el.dataset.nodoO != null) nueva = { origen: el.dataset.nodoO };
      const igual = est.sel && nueva && est.sel.detecta === nueva.detecta && est.sel.origen === nueva.origen;
      est.sel = igual ? null : nueva;
      ocultarTip();
      pintarSel(); pintarGrafico(); pintarTabla();
      return;
    }
    if (ev.target.closest('#flQuitarSel')) { est.sel = null; pintarSel(); pintarGrafico(); pintarTabla(); return; }
    const orden = ev.target.closest('[data-orden]');
    if (orden) {
      const c = orden.dataset.orden;
      est.orden = { col: c, asc: est.orden.col === c ? !est.orden.asc : ['codigo', 'origen'].includes(c) };
      pintarTabla();
      return;
    }
    if (ev.target.closest('#flVerTodas')) { est.todas = !est.todas; pintarTabla(); }
  }

  function pintarSel() {
    const el = document.getElementById('flSel');
    const s = est.sel;
    if (!s) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<i class="fa-solid fa-filter"></i> Tabla filtrada: <b>${esc(s.detecta || 'todas las áreas')}</b> → <b>${esc(s.origen || 'todos los orígenes')}</b>
      <button type="button" class="fl-quitar" id="flQuitarSel"><i class="fa-solid fa-xmark"></i> Quitar</button>`;
  }

  // ------------------------------------------------------------ tabla
  function pintarTabla() {
    const d = est.datos;
    const nodosO = nodosOrigen();
    const filas = est.sel ? filasDe(est.sel.detecta, est.sel.origen, nodosO) : d.detalle;
    const colorDe = (o) => (o.startsWith('Sin asignar') || o === 'Sin motivo' ? d.colores.sinAsignar : (d.colores[o] || d.colores.resto));
    const m = new Map();
    for (const x of filas) {
      const k = `${x.codigo || x.nombre}|${x.origen}`;
      const p = m.get(k) || { codigo: x.codigo, nombre: x.nombre, origen: x.origen, und: 0, ant: 0, det: {} };
      p.und += x.und; p.ant += x.ant; if (!p.nombre && x.nombre) p.nombre = x.nombre;
      if (x.und) p.det[x.detecta] = (p.det[x.detecta] || 0) + x.und;
      m.set(k, p);
    }
    const varDe = (p) => (p.ant ? (p.und - p.ant) / p.ant * 100 : (p.und ? Infinity : 0));
    const lista = [...m.values()].filter(p => p.und > 0);
    const { col, asc } = est.orden;
    lista.sort((a, b) => {
      let r;
      if (col === 'codigo') r = String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es', { numeric: true });
      else if (col === 'origen') r = a.origen.localeCompare(b.origen, 'es');
      else if (col === 'var') r = varDe(a) - varDe(b);
      else r = a.und - b.und;
      return asc ? r : -r;
    });
    const ver = est.todas ? lista : lista.slice(0, 10);
    const th = (c, t, cls = '') => `<th class="${cls} ${col === c ? 'ordenada' : ''}"><button type="button" data-orden="${c}">${t} <i class="fa-solid ${col === c ? (asc ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort'}"></i></button></th>`;
    document.getElementById('flTabla').innerHTML = lista.length ? `
      <div class="pn-tabla-caja"><table class="pn-tabla fl-tabla">
        <thead><tr>${th('codigo', 'Problema')}${th('origen', 'Área origen')}<th>Quién lo detectó</th>${th('und', 'Unidades', 'num')}${th('var', 'Vs. sem. anterior', 'num')}</tr></thead>
        <tbody>${ver.map(p => `<tr>
          <td class="fl-prob"><b>${esc(p.codigo || '—')}</b> ${esc(p.nombre || (p.codigo ? '' : 'Sin motivo'))}</td>
          <td><span class="fl-punto" style="background:${colorDe(p.origen)}"></span>${esc(p.origen)}</td>
          <td class="fl-det">${Object.entries(p.det).sort((a, b) => b[1] - a[1]).map(([n, v]) => `${esc(n)} ${num(v)}`).join(' · ')}</td>
          <td class="num"><b>${num(p.und)}</b></td>
          <td class="num">${deltaTexto(p.und, p.ant)}</td></tr>`).join('')}</tbody></table></div>
      ${lista.length > 10 ? `<button type="button" class="tc-filtrar" id="flVerTodas"><i class="fa-solid ${est.todas ? 'fa-chevron-up' : 'fa-chevron-down'}"></i> ${est.todas ? 'Ver solo 10' : `Ver los ${num(lista.length)}`}</button>` : ''}`
      : '<p class="pn-an-vacio">No hay problemas con estos filtros.</p>';
  }

  async function exportar() {
    const b = document.getElementById('flExcel');
    b.disabled = true;
    try {
      const res = await api(`${API}/excel?${parametros()}`, { blob: true });
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url; a.download = `flujo_rechazos_${est.datos ? est.datos.desde : ''}_${est.datos ? est.datos.hasta : ''}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (e) { avisar(e.message); } finally { b.disabled = false; }
  }

  // ------------------------------------------------------------ editor de prefijos
  let modal = null, ultimoFoco = null;
  function crearModal() {
    modal = document.createElement('div');
    modal.className = 'tc-modal'; modal.hidden = true; modal.id = 'flPrefijos';
    modal.innerHTML = `<div class="tc-modal-caja fl-pref-caja" role="dialog" aria-modal="true" aria-labelledby="flPrefTit">
      <div class="tc-modal-cab"><div><h2 id="flPrefTit">Prefijos y áreas origen</h2>
        <p>Las letras al inicio del código del motivo dicen el área origen. "Del área que lo detecta" es para mala manipulación (M).</p></div>
        <button type="button" class="lt-btn lt-btn-sec" data-cerrar><i class="fa-solid fa-xmark"></i> Cerrar</button></div>
      <form class="tc-modal-cuerpo" id="flPrefForm" novalidate>
        <div class="tc-scroll"><table class="tc-mini fl-pref-tabla"><thead><tr><th>Prefijo</th><th>Área origen</th><th>Del área que lo detecta</th><th>Color</th><th></th></tr></thead><tbody id="flPrefFilas"></tbody></table></div>
        <button type="button" class="tc-filtrar" id="flPrefNueva"><i class="fa-solid fa-plus"></i> Agregar prefijo</button>
        <label class="tc-meta"><span>Agrupar en "Otros" las áreas origen con menos de</span><span class="tc-meta-campo"><input type="number" id="flUmbral" min="0" max="100000" step="1" inputmode="numeric"><b>und</b></span></label>
        <p class="tc-sub" id="flPrefInfo"></p>
        <p class="tc-metas-error" id="flPrefError" role="alert" hidden></p>
        <div class="tc-metas-botones"><button type="button" class="lt-btn lt-btn-sec" data-cerrar>Cancelar</button>
          <button type="submit" class="lt-btn lt-btn-pri" id="flPrefGuardar"><i class="fa-solid fa-floppy-disk"></i> Guardar</button></div>
      </form></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal || e.target.closest('[data-cerrar]')) cerrarPrefijos(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) cerrarPrefijos(); });
    modal.querySelector('#flPrefNueva').addEventListener('click', () => { agregarFila({ prefijo: '', area: '', color: '#9aa6b4' }); const ins = modal.querySelectorAll('[data-c="prefijo"]'); ins[ins.length - 1].focus(); });
    modal.querySelector('#flPrefFilas').addEventListener('click', (e) => { const b = e.target.closest('[data-quitar]'); if (b) b.closest('tr').remove(); });
    modal.querySelector('#flPrefFilas').addEventListener('change', (e) => {
      if (e.target.matches('[data-c="detecta"]')) { const a = e.target.closest('tr').querySelector('[data-c="area"]'); a.disabled = e.target.checked; }
    });
    modal.querySelector('#flPrefForm').addEventListener('submit', guardarPrefijos);
  }
  function agregarFila(p) {
    const esp = p.area === ESPECIAL;
    modal.querySelector('#flPrefFilas').insertAdjacentHTML('beforeend', `<tr>
      <td><input type="text" data-c="prefijo" value="${esc(p.prefijo)}" maxlength="6" class="fl-pref-in fl-pref-cod" aria-label="Prefijo"></td>
      <td><input type="text" data-c="area" value="${esp ? '' : esc(p.area)}" maxlength="60" class="fl-pref-in" list="flAreasLista" aria-label="Área origen" ${esp ? 'disabled' : ''}></td>
      <td class="fl-pref-centro"><input type="checkbox" data-c="detecta" ${esp ? 'checked' : ''} aria-label="Es del área que lo detecta"></td>
      <td><input type="color" data-c="color" value="${esc(p.color || '#9aa6b4')}" aria-label="Color"></td>
      <td><button type="button" class="fl-quitar" data-quitar aria-label="Quitar el prefijo ${esc(p.prefijo)}"><i class="fa-solid fa-trash"></i></button></td></tr>`);
  }
  async function abrirPrefijos() {
    if (!modal) crearModal();
    ultimoFoco = document.activeElement;
    modal.querySelector('#flPrefError').hidden = true;
    modal.querySelector('#flPrefFilas').innerHTML = '<tr><td colspan="5">Cargando…</td></tr>';
    modal.hidden = false; document.body.style.overflow = 'hidden';
    try {
      const r = await api(`${API}/prefijos`);
      modal.querySelector('#flPrefFilas').innerHTML = '';
      r.prefijos.forEach(agregarFila);
      const areas = [...new Set(r.prefijos.map(p => p.area).filter(a => a && a !== ESPECIAL))].sort((a, b) => a.localeCompare(b, 'es'));
      let dl = document.getElementById('flAreasLista');
      if (!dl) { dl = document.createElement('datalist'); dl.id = 'flAreasLista'; document.body.appendChild(dl); }
      dl.innerHTML = areas.map(a => `<option value="${esc(a)}">`).join('');
      modal.querySelector('#flUmbral').value = r.umbral;
      modal.querySelector('#flPrefInfo').textContent = r.actualizado ? `Último cambio: ${new Date(r.actualizado.en).toLocaleString('es-CO')}${r.actualizado.por ? ' por ' + r.actualizado.por : ''}.` : '';
      const primero = modal.querySelector('[data-c="prefijo"]'); if (primero) primero.focus();
    } catch (e) {
      modal.querySelector('#flPrefFilas').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`;
    }
  }
  function cerrarPrefijos() {
    modal.hidden = true; document.body.style.overflow = '';
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }
  async function guardarPrefijos(e) {
    e.preventDefault();
    const prefijos = [...modal.querySelectorAll('#flPrefFilas tr')].map(tr => {
      const v = (c) => tr.querySelector(`[data-c="${c}"]`);
      return { prefijo: v('prefijo').value.trim().toUpperCase(), area: v('detecta').checked ? ESPECIAL : v('area').value.trim(), color: v('color').value };
    }).filter(p => p.prefijo || p.area !== '');
    const err = modal.querySelector('#flPrefError');
    const b = modal.querySelector('#flPrefGuardar');
    b.disabled = true; err.hidden = true;
    try {
      const r = await api(`${API}/prefijos`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefijos, umbral: Number(modal.querySelector('#flUmbral').value) }) });
      cerrarPrefijos();
      const t = document.getElementById('tcToast');
      if (t) { t.textContent = r.cambios ? 'Prefijos guardados' : 'No hubo cambios'; t.className = 'lt-toast visible ok'; setTimeout(() => { t.className = 'lt-toast'; }, 3500); }
      if (r.cambios) cargar();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
    } finally { b.disabled = false; }
  }

  // ------------------------------------------------------------ entrada
  window.addEventListener('resize', () => {
    if (!est.datos || !panel || !document.getElementById('flGrafico')) return;
    clearTimeout(redimTimer);
    redimTimer = setTimeout(() => { const w = document.getElementById('flGrafico').clientWidth; if (Math.abs(w - ultimoAncho) > 30) pintarGrafico(); }, 200);
  });

  window.FlujoRechazos = {
    // Se llama cada vez que se abre la pestaña. Si ya hay datos, se pintan sin volver a pedirlos.
    mostrar(el) {
      panel = el;
      armar();
      if (est.datos && est.datos.desde === est.desde && est.datos.hasta === est.hasta) pintar(); else cargar();
    },
    ocultar() { ocultarTip(); },
  };
})();
