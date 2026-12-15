// ========================================================================
// Muestreos de cableado (15/12/2026, pedido por Julio).
// Listado y estadísticas SOLO de los muestreos registrados desde Valores y
// Cableado. Pestañas: Listado y Estadísticas; filtros por referencia,
// persona y rango de fechas. Backend: routes/valoresCableado.js ->
// data/valoresCableadoMuestreos.js.
// ========================================================================
(function () {
  'use strict';

  const API = '/api/valores-cableado/muestreos/registro';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  const F = { referencia: '', persona: '', desde: '', hasta: '' };
  const estado = {
    iniciado: false,
    vista: 'listado',
    data: [],
    total: 0,
    limit: 300,
    cargando: false,
    seq: 0,
    filtros: { referencias: [], personas: [] },
  };

  // ------------------------------------------------------------ utilidades
  function parseFecha(s) {
    if (!s) return null;
    const d = new Date(String(s).trim().replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function fmtFechaHora(s) {
    const d = parseFecha(s);
    if (!d) return '—';
    const fecha = d.toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const hora = d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${fecha} ${hora}`;
  }

  function fmtNum(n) {
    if (n == null || !Number.isFinite(Number(n))) return '—';
    return Math.round(Number(n)).toLocaleString('es-CO');
  }

  function fmtDuracion(seg) {
    if (seg == null || !Number.isFinite(Number(seg)) || Number(seg) < 0) return '—';
    const s = Number(seg);
    if (s < 60) {
      const dec = s < 10 ? 1 : 0;
      return `${s.toLocaleString('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec })} s`;
    }
    if (s < 3600) {
      let m = Math.floor(s / 60);
      let r = Math.round(s - m * 60);
      if (r === 60) { m += 1; r = 0; }
      return r ? `${m} min ${r} s` : `${m} min`;
    }
    let h = Math.floor(s / 3600);
    let m = Math.round((s - h * 3600) / 60);
    if (m === 60) { h += 1; m = 0; }
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  function fmtPorCircuito(seg) {
    if (seg == null || !Number.isFinite(Number(seg)) || Number(seg) < 0) return '—';
    const s = Number(seg);
    const dec = s < 10 ? 2 : 1;
    return `${s.toLocaleString('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec })} s`;
  }

  function fmtPct(n) {
    if (n == null || !Number.isFinite(Number(n))) return '—';
    return `${Number(n).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
  }

  function aviso(msg) {
    const el = $('vmAviso');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = msg;
    }
  }

  // ------------------------------------------------------------ API
  function parametros(offset) {
    const p = new URLSearchParams();
    Object.keys(F).forEach((k) => { if (F[k]) p.set(k, F[k]); });
    p.set('limit', String(estado.limit));
    p.set('offset', String(offset || 0));
    return p.toString();
  }

  async function pedirPanel(offset) {
    const res = await fetch(`${API}?${parametros(offset)}`, {
      headers: { 'Authorization': 'Bearer ' + token },
      cache: 'no-store',
    });
    if (res.status === 401) {
      mostrarLogin();
      throw new Error('La sesión se cerró. Vuelve a iniciar sesión.');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || `Error del servidor (${res.status})`);
    return data;
  }

  async function cargar(reiniciar) {
    if (!reiniciar && estado.cargando) return;
    const seq = ++estado.seq;
    estado.cargando = true;
    aviso('');
    if (reiniciar) estado.data = [];
    const btnMas = $('vmCargarMas');
    if (btnMas) btnMas.disabled = true;
    try {
      const data = await pedirPanel(reiniciar ? 0 : estado.data.length);
      if (seq !== estado.seq) return;
      estado.filtros = data.filtros || { referencias: [], personas: [] };
      pintarOpciones();
      estado.data = reiniciar ? (data.data || []) : estado.data.concat(data.data || []);
      estado.total = Number(data.total) || 0;
      estado.limit = Number(data.limit) || estado.limit;
      pintarListado();
      pintarEstadisticas(data);
    } catch (e) {
      if (seq !== estado.seq) return;
      aviso(e.message || 'No se pudieron cargar los muestreos.');
      if (reiniciar) {
        estado.total = 0;
        pintarListado();
        pintarEstadisticas({ resumen: {}, por_persona: [], por_referencia: [] });
      }
    } finally {
      if (seq === estado.seq) {
        estado.cargando = false;
        actualizarBotonMas();
      }
    }
  }

  function cargarMas() {
    if (estado.cargando || estado.data.length >= estado.total) return;
    cargar(false);
  }

  // ------------------------------------------------------------ filtros
  function llenarSelect(sel, opciones, etiquetaTodos) {
    if (!sel) return;
    const actual = sel.value;
    sel.innerHTML = `<option value="">${esc(etiquetaTodos)}</option>` +
      (opciones || []).map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
    if (actual && (opciones || []).includes(actual)) sel.value = actual;
  }

  function pintarOpciones() {
    llenarSelect($('vmRef'), estado.filtros.referencias, 'Todas las referencias');
    llenarSelect($('vmPersona'), estado.filtros.personas, 'Todas las personas');
  }

  function limpiarFiltros() {
    F.referencia = '';
    F.persona = '';
    F.desde = '';
    F.hasta = '';
    if ($('vmRef')) $('vmRef').value = '';
    if ($('vmPersona')) $('vmPersona').value = '';
    if ($('vmDesde')) $('vmDesde').value = '';
    if ($('vmHasta')) $('vmHasta').value = '';
    cargar(true);
  }

  // ------------------------------------------------------------ listado
  function filaHtml(f) {
    const dec = String(f.decision || '').trim();
    const claseDec = dec === 'Aceptado' ? 'aceptado' : dec === 'Rechazado' ? 'rechazado' : 'neutro';
    const nc = Number(f.no_conformes) || 0;
    const refSup = (f.referencia_superficie && String(f.referencia_superficie).trim().toUpperCase() !== String(f.referencia || '').trim().toUpperCase())
      ? `<small>Superficie: ${esc(f.referencia_superficie)}</small>`
      : '';
    const extraLote = f.op ? `<small>OP ${esc(f.op)}</small>` : '';
    const loteCant = f.cantidad_lote != null ? `<small>Lote de ${fmtNum(f.cantidad_lote)}</small>` : '';
    const origen = f.origen || 'Manual';
    let tiempoBadge = '';
    if (f.tiempo_origen === 'real') tiempoBadge = '<span class="vm-badge t-real">Tiempo real</span>';
    else if (f.tiempo_origen === 'intervalo') tiempoBadge = '<span class="vm-badge t-est">Entre muestreos</span>';

    return `<tr>
      <td class="vm-fecha">${esc(fmtFechaHora(f.fecha_hora))}<small>#${esc(f.id_muestreo)}</small></td>
      <td class="vm-ref">${esc(f.referencia)}${refSup}</td>
      <td class="vm-lote">${esc(f.id_lote)}${extraLote}</td>
      <td class="vm-persona">${esc(f.analista)}${f.operario ? `<small>Operario: ${esc(f.operario)}</small>` : ''}</td>
      <td class="num"><span class="vm-num-fuerte">${fmtNum(f.cantidad_muestreada)}</span>${loteCant}<small>circuitos revisados</small></td>
      <td><span class="vm-badge ${claseDec}">${esc(dec || 'Sin resultado')}</span>${nc ? `<small>${fmtNum(nc)} no conforme${nc === 1 ? '' : 's'}</small>` : ''}</td>
      <td class="num">${esc(fmtDuracion(f.intervalo_segundos))}${f.intervalo_segundos != null ? '<small>vs. muestreo anterior</small>' : ''}</td>
      <td class="num">${f.duracion_segundos != null ? esc(fmtDuracion(f.duracion_segundos)) : '<span class="pn-vacio">—</span>'}</td>
      <td class="num">${f.segundos_por_circuito != null
        ? `<span class="vm-num-fuerte">${esc(fmtPorCircuito(f.segundos_por_circuito))}</span>${tiempoBadge ? `<small>${tiempoBadge}</small>` : ''}`
        : '<span class="pn-vacio">—</span>'}</td>
      <td><span class="vm-badge neutro">${esc(origen)}</span></td>
    </tr>`;
  }

  function pintarListado() {
    const cuerpo = $('vmTablaCuerpo');
    if (!cuerpo) return;
    if (!estado.data.length) {
      cuerpo.innerHTML = '<tr><td colspan="10" class="vm-vacio">No hay muestreos con estos filtros. Los muestreos se registran desde la ficha de Valores y Cableado con el botón «Hacer muestreo».</td></tr>';
    } else {
      cuerpo.innerHTML = estado.data.map(filaHtml).join('');
    }
    const res = $('vmResumenLista');
    if (res) {
      const mostrados = estado.data.length;
      res.innerHTML = estado.total
        ? `Mostrando <b>${fmtNum(mostrados)}</b> de <b>${fmtNum(estado.total)}</b> muestreo${estado.total === 1 ? '' : 's'}`
        : 'Sin muestreos para mostrar';
    }
    actualizarBotonMas();
  }

  function actualizarBotonMas() {
    const pag = $('vmPaginacion');
    const btn = $('vmCargarMas');
    if (!pag || !btn) return;
    const hayMas = estado.data.length < estado.total;
    pag.hidden = !hayMas && !estado.cargando;
    btn.disabled = estado.cargando;
    btn.innerHTML = estado.cargando
      ? '<i class="fa-solid fa-spinner fa-spin"></i> Cargando…'
      : '<i class="fa-solid fa-chevron-down"></i> Cargar más';
    if (!hayMas) pag.hidden = true;
  }

  // ------------------------------------------------------------ estadísticas
  function kpiHtml(etiqueta, valor, pie) {
    return `<div class="pn-kpi">
      <span class="pn-kpi-et">${esc(etiqueta)}</span>
      <b>${esc(valor)}</b>
      ${pie ? `<div class="pn-kpi-pie"><small>${pie}</small></div>` : ''}
    </div>`;
  }

  function pintarEstadisticas(data) {
    const r = data.resumen || {};
    const kpis = [
      kpiHtml('Total de muestreos', fmtNum(r.total),
        `${fmtNum(r.aceptados || 0)} aceptados · ${fmtNum(r.rechazados || 0)} rechazados`),
      kpiHtml('Eficiencia (aceptados)', fmtPct(r.eficiencia_pct),
        'Aceptados sobre el total de muestreos'),
      kpiHtml('Tiempo promedio por muestreo', fmtDuracion(r.promedio_tiempo_segundos),
        `Real: ${esc(fmtDuracion(r.promedio_duracion_real_segundos))} · Entre muestreos: ${esc(fmtDuracion(r.promedio_intervalo_segundos))}`),
      kpiHtml('Tiempo por circuito', fmtPorCircuito(r.promedio_segundos_por_circuito),
        'Tiempo del muestreo / circuitos revisados'),
      kpiHtml('Circuitos revisados', fmtNum(r.circuitos_revisados),
        `${fmtNum(r.con_tiempo || 0)} muestreo(s) con tiempo disponible`),
      kpiHtml('Duración real medida', `${fmtNum(r.con_duracion_real || 0)} / ${fmtNum(r.total || 0)}`,
        'Muestreos nuevos con cronómetro'),
    ];
    const contKpis = $('vmKpis');
    if (contKpis) contKpis.innerHTML = kpis.join('');

    const personas = data.por_persona || [];
    const contPer = $('vmTablaPersonas');
    if (contPer) {
      contPer.innerHTML = personas.length ? personas.map(p => `<tr>
        <td class="vm-ref">${esc(p.nombre)}</td>
        <td class="num">${fmtNum(p.total)}</td>
        <td class="num">${esc(fmtPct(p.eficiencia_pct))}<small>${fmtNum(p.aceptados)} acept. · ${fmtNum(p.rechazados)} rech.</small></td>
        <td class="num">${fmtNum(p.circuitos_revisados)}</td>
        <td class="num">${esc(fmtDuracion(p.promedio_tiempo_segundos))}<small>${fmtNum(p.con_tiempo)} con tiempo</small></td>
        <td class="num">${esc(fmtPorCircuito(p.promedio_segundos_por_circuito))}<small>${fmtNum(p.con_duracion_real)} con duración real</small></td>
      </tr>`).join('') : '<tr><td colspan="6" class="vm-vacio">Sin datos con estos filtros.</td></tr>';
    }

    const refs = data.por_referencia || [];
    const contRef = $('vmTablaReferencias');
    if (contRef) {
      contRef.innerHTML = refs.length ? refs.map(p => `<tr>
        <td class="vm-ref">${esc(p.nombre)}</td>
        <td class="num">${fmtNum(p.total)}</td>
        <td class="num">${esc(fmtPct(p.eficiencia_pct))}<small>${fmtNum(p.aceptados)} aceptados</small></td>
        <td class="num">${fmtNum(p.rechazados)}</td>
        <td class="num">${fmtNum(p.circuitos_revisados)}</td>
        <td class="num">${esc(fmtPorCircuito(p.promedio_segundos_por_circuito))}<small>${esc(fmtDuracion(p.promedio_tiempo_segundos))} promedio</small></td>
      </tr>`).join('') : '<tr><td colspan="6" class="vm-vacio">Sin datos con estos filtros.</td></tr>';
    }
  }

  // ------------------------------------------------------------ pestañas
  function cambiarVista(vista) {
    estado.vista = vista === 'estadisticas' ? 'estadisticas' : 'listado';
    document.querySelectorAll('.pn-tab[data-vista]').forEach((btn) => {
      const activa = btn.dataset.vista === estado.vista;
      btn.classList.toggle('activa', activa);
      btn.setAttribute('aria-selected', activa ? 'true' : 'false');
    });
    if ($('vmVistaListado')) $('vmVistaListado').hidden = estado.vista !== 'listado';
    if ($('vmVistaEstadisticas')) $('vmVistaEstadisticas').hidden = estado.vista !== 'estadisticas';
  }

  // ------------------------------------------------------------ inicio
  function iniciar() {
    if (estado.iniciado) return;
    estado.iniciado = true;

    document.querySelectorAll('.pn-tab[data-vista]').forEach((btn) => {
      btn.addEventListener('click', () => cambiarVista(btn.dataset.vista));
    });
    const selRef = $('vmRef');
    if (selRef) selRef.addEventListener('change', () => { F.referencia = selRef.value; cargar(true); });
    const selPer = $('vmPersona');
    if (selPer) selPer.addEventListener('change', () => { F.persona = selPer.value; cargar(true); });
    const inpDesde = $('vmDesde');
    if (inpDesde) inpDesde.addEventListener('change', () => { F.desde = inpDesde.value; cargar(true); });
    const inpHasta = $('vmHasta');
    if (inpHasta) inpHasta.addEventListener('change', () => { F.hasta = inpHasta.value; cargar(true); });
    const btnLimpiar = $('vmLimpiar');
    if (btnLimpiar) btnLimpiar.addEventListener('click', limpiarFiltros);
    const btnActualizar = $('vmActualizar');
    if (btnActualizar) btnActualizar.addEventListener('click', () => cargar(true));
    const btnMas = $('vmCargarMas');
    if (btnMas) btnMas.addEventListener('click', cargarMas);

    cambiarVista('listado');
    cargar(true);
  }

  window.MuestreosCableadoApp = { iniciar };
})();
