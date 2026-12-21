// ========================================================================
// Salidas no conformes (MIGRACIÓN #61, 24/11/2026, pedido por Julio).
//
// Nueva SNC: registro en planta por secciones (datos del reporte, producto,
// cantidades, no conformidad, tratamiento y evidencia). Al guardar se crea
// el registro y luego se suben las fotos una por una (originales).
//
// Detalle de una SNC, en 4 pasos:
//   1 Registro           - datos, fotos y el tratamiento (editar: quien la
//                           creó o gestión)
//   2 Causas (6M)        - espina de pescado y una caja por rama con sus
//                           ideas (sin límite) y estados (probable /
//                           descartada / causa raíz)
//   3 Soluciones/acciones - posibles soluciones por idea; las elegidas pasan
//                           al plan de acción (tipo, responsable, área,
//                           fecha, estado, qué se hizo)
//   4 Verificación/firmas - eficacia, firmas con el dedo y cierre
// El servidor vuelve a revisar permisos y reglas (routes/snc.js).
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const K_MAESTRO = 'snc.maestro';
  const K_AREA = 'snc.area';
  const PASOS = [
    { id: 'registro', texto: 'Registro', icono: 'fa-clipboard-list' },
    { id: 'causas', texto: 'Causas (6M)', icono: 'fa-fish' },
    { id: 'acciones', texto: 'Soluciones y acciones', icono: 'fa-list-check' },
    { id: 'cierre', texto: 'Verificación y firmas', icono: 'fa-signature' },
  ];
  // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor. La causa y la acción
  // las da el proveedor: en vez de Causas y Soluciones/acciones va el paso
  // "Reclamo al proveedor" (envío, respuesta y verificación).
  const PASOS_PROVEEDOR = [
    { id: 'registro', texto: 'Registro', icono: 'fa-clipboard-list' },
    { id: 'reclamo', texto: 'Reclamo al proveedor', icono: 'fa-envelope-open-text' },
    { id: 'cierre', texto: 'Firmas y cierre', icono: 'fa-signature' },
  ];
  const esProv = (d) => !!d && d.origen === 'Proveedor';
  const pasosDe = (d) => (esProv(d) ? PASOS_PROVEEDOR : PASOS);
  const CLASE_RECLAMO = { 'Por enviar': 'e-Abierta', 'Esperando respuesta': 'e-Acciones', 'Por verificar': 'e-Verificación', Eficaz: 'e-Cerrada' };
  function chipReclamo(r) {
    if (!r) return '';
    let extra = '';
    if (r.estado === 'Esperando respuesta' && r.dias != null) extra = r.dias < 0 ? ` · vencido hace ${-r.dias} d` : r.dias === 0 ? ' · vence hoy' : ` · vence en ${r.dias} d`;
    return `<span class="sn-chip ${r.vencido ? 'seg-vencida' : CLASE_RECLAMO[r.estado] || 'e-Abierta'}"><i class="fa-solid fa-envelope-open-text"></i> ${esc(r.estado)}${extra}</span>`;
  }
  const TEXTO_ESTADO_IDEA = { Idea: 'Idea', Probable: 'Probable', Descartada: 'Descartada', Raiz: 'Causa raíz' };
  // 07/12/2026 (pedido por Julio): la acción terminada se ve como "Realizada"
  // (el valor guardado sigue siendo 'Cerrada'). "Cerrada" queda solo para la SNC.
  const TEXTO_ESTADO_ACCION = { Pendiente: 'Pendiente', En_curso: 'En curso', Cerrada: 'Realizada' };

  let cat = { areas: [], ramas: [], tratamientos: [], tiposAccion: [], estadosAccion: [], severidades: [], estados: [], puedeRegistrar: false, esGestion: false, veTodas: false };
  let vista = 'lista';
  let detalle = null;
  let paso = 'registro';
  let form = null;            // formulario de nueva / edición
  // seguimiento = '1': solo las que tienen la verificación próxima o vencida
  // o acciones vencidas (MIGRACIÓN #69). El portal abre snc.html?seguimiento=1.
  let filtros = { q: '', area_id: '', estado: '', origen: '', proveedor: '', desde: '', hasta: '', seguimiento: new URLSearchParams(location.search).get('seguimiento') === '1' ? '1' : '' };
  let guardando = false;
  const cacheImg = new Map();

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  const numero = (n) => Number(n || 0).toLocaleString('es-CO');
  const fechaCorta = (iso) => { if (!iso) return ''; const [a, m, d] = String(iso).slice(0, 10).split('-'); return d ? `${d}/${m}/${a}` : ''; };
  const fechaHora = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); };
  const pct = (nc, p) => (p ? nc * 100 / p : 0).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nombreRama = (c) => (cat.ramas.find(r => r.codigo === c) || {}).nombre || c;
  // El catálogo trae a veces el código repetido al inicio ("I27 - CON REBABA").
  const descDefecto = (codigo, desc) => {
    let d = String(desc || '');
    if (codigo && d.toUpperCase().startsWith(String(codigo).toUpperCase())) d = d.slice(String(codigo).length).replace(/^\s*[-:·]\s*/, '');
    return d;
  };
  const textoDefecto = (codigo, desc) => [codigo, descDefecto(codigo, desc)].filter(Boolean).join(' · ');
  // Color de la SNC (antes severidad). Acepta los nombres viejos.
  const NOMBRE_COLOR = { 'Crítica': 'Rojo', Mayor: 'Amarillo', Menor: 'Verde' };
  const chipColor = (sev) => { const c = NOMBRE_COLOR[sev] || sev; return c ? `<span class="sn-chip c-${esc(c)}"><span class="sn-punto"></span>${esc(c)}</span>` : ''; };
  // Avisos de seguimiento (verificación próxima/vencida y acciones vencidas).
  function chipsSeguimiento(sg) {
    if (!sg) return '';
    const out = [];
    if (sg.verificacion === 'vencida') out.push(`<span class="sn-chip seg-vencida"><i class="fa-solid fa-calendar-xmark"></i> Verificación vencida${sg.dias != null ? ` (${-sg.dias} d)` : ''}</span>`);
    if (sg.verificacion === 'proxima') out.push(`<span class="sn-chip seg-proxima"><i class="fa-solid fa-calendar-day"></i> Por verificar${sg.dias === 0 ? ' hoy' : ` en ${sg.dias} d`}</span>`);
    if (sg.acciones_vencidas) out.push(`<span class="sn-chip seg-vencida"><i class="fa-solid fa-clock"></i> ${sg.acciones_vencidas} acción(es) vencida(s)</span>`);
    if (sg.reclamo_vencido) out.push(`<span class="sn-chip seg-vencida"><i class="fa-solid fa-envelope-circle-check"></i> Proveedor sin responder${sg.reclamo_dias != null ? ` (${-sg.reclamo_dias} d)` : ''}</span>`);
    return out.join('');
  }

  // ------------------------------------------------------------ utilidades
  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('snToast');
    t.textContent = texto;
    t.className = 'sn-toast' + (tipo ? ' ' + tipo : '');
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; }, tipo === 'error' ? 6000 : 3000);
  }

  async function api(url, opciones = {}) {
    const o = Object.assign({}, opciones);
    o.headers = Object.assign({ 'Authorization': 'Bearer ' + token }, o.headers || {});
    if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers['Content-Type'] = 'application/json'; delete o.json; }
    const res = await fetch(url, o);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 401) { localStorage.removeItem('token'); location.reload(); }
    return { res, data };
  }

  // Llama a la API y muestra el error si falla. Devuelve data o null.
  async function enviar(url, metodo, json) {
    const { res, data } = await api(url, { method: metodo, json });
    if (!res.ok) { toast((data && data.error) || 'No se pudo guardar', 'error'); return null; }
    return data || {};
  }

  async function imagenUrl(url) {
    if (cacheImg.has(url)) return cacheImg.get(url);
    const res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
    if (!res.ok) throw new Error('sin imagen');
    const u = URL.createObjectURL(await res.blob());
    cacheImg.set(url, u);
    return u;
  }

  function cargarImagenes(raiz) {
    raiz.querySelectorAll('img[data-src]').forEach(async (img) => {
      try { img.src = await imagenUrl(img.getAttribute('data-src')); } catch (e) { img.alt = 'Sin imagen'; }
    });
  }

  // ------------------------------------------------------------ maestro de referencias
  // 30/11/2026 (tabla única de referencias): ya no se descargan las ~20.000
  // referencias a la tablet; se buscan en el servidor mientras se escribe
  // (/api/maestro/items, solo las activas del ERP). Se borra la copia vieja
  // que se guardaba en el navegador para liberar espacio.
  try { localStorage.removeItem(K_MAESTRO); } catch (e) { /* nada */ }
  const claveRef = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const refCache = new Map(); // clave -> { descripcion } o null (no está)
  // 30/11/2026: se ofrecen las del ERP y las pendientes de crear en el ERP.
  const descRef = (f) => f.descripcion || (f.origen === 'PENDIENTE_ERP' ? 'Pendiente de crear en el ERP' : '');

  async function buscarReferencias(q, limite) {
    const params = new URLSearchParams({ q, origen: 'USABLES', estado: 'activas', limite: limite || 12 });
    const { res, data } = await api('/api/maestro/items?' + params);
    if (!res.ok || !data || !Array.isArray(data.filas)) throw new Error('sin respuesta');
    for (const f of data.filas) refCache.set(claveRef(f.referencia), { descripcion: descRef(f) });
    return data.filas;
  }

  // ¿Está la referencia en el ERP? (null mientras no se sabe)
  async function consultarReferencia(ref) {
    const k = claveRef(ref);
    if (!k) return null;
    if (refCache.has(k)) return refCache.get(k);
    try {
      const filas = await buscarReferencias(k, 50);
      const f = filas.find(x => claveRef(x.referencia) === k);
      if (!f) refCache.set(k, null);
      return f ? refCache.get(k) : null;
    } catch (e) { return undefined; } // sin conexión: no se sabe
  }

  // ------------------------------------------------------------ navegación
  // Pestañas de seguimiento (02/12/2026): Causas raíz, Soluciones y
  // acciones y Verificaciones. Al abrir una SNC desde ellas, la pestaña de
  // donde se vino queda marcada.
  const VISTAS_PANEL = ['causas', 'acciones', 'verificaciones'];
  let origenDetalle = 'lista';
  function marcarPestana() {
    const activa = vista === 'detalle' ? origenDetalle : vista;
    document.querySelectorAll('.sn-tabs .tab-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-vista') === activa));
  }

  function irA(v) {
    if (form && form.sucio && !confirm('Tienes cambios sin guardar. ¿Salir de todas formas?')) return;
    form = null;
    vista = v;
    marcarPestana();
    if (v === 'nueva') renderFormulario(null);
    else if (VISTAS_PANEL.includes(v)) renderPanel(v);
    else renderLista();
    window.scrollTo(0, 0);
  }

  // ============================================================ FORMULARIO (nueva / editar)
  function formularioDesde(d) {
    return {
      id: d ? d.id : null,
      consecutivo: d ? d.consecutivo : null,
      area_id: d ? String(d.area_id || '') : (localStorage.getItem(K_AREA) || ''),
      referencia: d ? d.referencia : '',
      lote: d ? (d.lote || '') : '',
      cantidad_producida: d ? d.cantidad_producida : '',
      cantidad_no_conforme: d ? d.cantidad_no_conforme : '',
      defecto_codigo: d ? (d.defecto_codigo || '') : '',
      defecto_descripcion: d ? (d.defecto_descripcion || '') : '',
      descripcion: d ? (d.descripcion || '') : '',
      contencion: d ? (d.contencion || '') : '',
      chk_funcional: d ? d.chk_funcional : '', chk_visual: d ? d.chk_visual : '', chk_retraso: d ? d.chk_retraso : '', chk_tolerancia: d ? d.chk_tolerancia : '',
      severidad: d ? ({ 'Crítica': 'Rojo', Mayor: 'Amarillo', Menor: 'Verde' }[d.severidad] || d.severidad) : '',
      severidadManual: !!d,
      tratamiento: d ? (d.tratamiento || '') : '',
      // Reclamo a proveedor (MIGRACIÓN #91).
      origen: d ? (d.origen || 'Interno') : 'Interno',
      proveedor: d ? (d.proveedor || '') : '',
      oc_factura: d ? (d.oc_factura || '') : '',
      lote_proveedor: d ? (d.lote_proveedor || '') : '',
      fecha_recibo: d ? (d.fecha_recibo || '') : '',
      origenFijo: !!(d && (d.iso_lote_id || d.reclamo_enviado)),
      fotosNuevas: [],
      fotosExistentes: d ? d.fotos : [],
      sucio: false,
      fecha: d ? fechaCorta(d.fecha) : fechaCorta(new Date().toISOString().slice(0, 10)),
      hora: d ? d.hora : new Date().toTimeString().slice(0, 5),
      reporta: d ? d.reporta_nombre : (usuarioActual && usuarioActual.nombre),
    };
  }

  // Color sugerido (30/11/2026, antes severidad): falla funcional o fuera de
  // tolerancia = Rojo; retraso = Amarillo; si no, Verde. Igual que en data/snc.js.
  function severidadSugerida(f) {
    if (!PREGUNTAS_CODIGOS.every(c => f[c] === 'Si' || f[c] === 'No')) return '';
    if (f.chk_funcional === 'Si' || f.chk_tolerancia === 'Si') return 'Rojo';
    if (f.chk_retraso === 'Si') return 'Amarillo';
    return 'Verde';
  }

  const PREGUNTAS_CODIGOS = ['chk_funcional', 'chk_visual', 'chk_retraso', 'chk_tolerancia'];
  const PREGUNTAS = [
    ['chk_funcional', '¿Las piezas presentan faltas que impiden su correcta funcionalidad?'],
    ['chk_visual', '¿Tiene algún problema visual?'],
    ['chk_retraso', '¿Genera retrasos de tiempo?'],
    ['chk_tolerancia', '¿Las medidas de la pieza están fuera de la tolerancia?'],
  ];

  // base: datos para llenar una SNC nueva (p. ej. desde una novedad de planta).
  function renderFormulario(d, base) {
    form = formularioDesde(d);
    if (!d && base) Object.assign(form, base);
    const editando = !!d;
    $('snVista').innerHTML = `
      <div class="sn-card sn-meta">
        <div class="sn-meta-item"><span>Consecutivo</span><b class="${form.consecutivo ? '' : 'pendiente'}">${esc(form.consecutivo || 'Se asigna al guardar')}</b></div>
        <div class="sn-meta-item"><span>Reporta</span><b>${esc(form.reporta || '')}</b></div>
        <div class="sn-meta-item"><span>Fecha y hora</span><b>${esc(form.fecha)} ${esc(form.hora || '')}</b></div>
        ${editando ? '<div class="sn-meta-aviso"><i class="fa-solid fa-pen-to-square"></i> Editando el registro. Al guardar vuelves al detalle.</div>' : ''}
        <div class="sn-meta-aviso sn-meta-minimo"><i class="fa-solid fa-circle-info"></i> Para registrar solo hacen falta el <b>área</b> y la <b>referencia</b>. Lo demás lo puedes completar después con "Editar registro".</div>
        ${!editando && form.desdeNovedad ? `<div class="sn-meta-aviso"><i class="fa-solid fa-binoculars"></i> Desde la novedad de planta #${form.desdeNovedad}. Completa las preguntas y el tratamiento; al registrar se copian sus fotos.</div>` : ''}
        ${!editando && form.desdeIso ? `<div class="sn-meta-aviso sn-meta-minimo"><i class="fa-solid fa-vial"></i> Reclamo desde el lote <b>${esc(form.desdeIso)}</b> de Muestreos ISO 2859-1 (rechazado).${form.notaIso ? ' ' + esc(form.notaIso) : ''} Revisa la cantidad no conforme, completa las preguntas y agrega fotos.</div>` : ''}
      </div>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-route"></i><h3>Origen</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-segs sn-segs-origen" id="fOrigen">
            <button type="button" class="sn-seg o-Interno ${form.origen !== 'Proveedor' ? 'activo' : ''}" data-o="Interno" ${form.origenFijo || form.desdeIso ? 'disabled' : ''}><i class="fa-solid fa-industry"></i> Interno (planta)</button>
            <button type="button" class="sn-seg o-Proveedor ${form.origen === 'Proveedor' ? 'activo' : ''}" data-o="Proveedor" ${form.origenFijo || form.desdeIso ? 'disabled' : ''}><i class="fa-solid fa-truck"></i> Proveedor (reclamo)</button>
          </div>
          <p class="sn-item-sub" style="margin-top:6px;" id="fOrigenAyuda"></p>
          <div class="sn-grid sn-g4" id="fProvCampos" style="margin-top:10px;">
            <label class="sn-campo"><span>Proveedor <em>*</em></span><input id="fProv" autocomplete="off" maxlength="200" placeholder="Escribe para buscar" value="${esc(form.proveedor)}"><div class="sn-sug-lista" id="fProvSug" style="display:none;"></div></label>
            <label class="sn-campo">OC o factura<input id="fOc" class="sn-dato" maxlength="100" value="${esc(form.oc_factura)}" placeholder="Opcional"></label>
            <label class="sn-campo">Lote del proveedor<input id="fLoteProv" class="sn-dato" maxlength="100" value="${esc(form.lote_proveedor)}" placeholder="Opcional"></label>
            <label class="sn-campo">Fecha de recibo<input id="fRecibo" type="date" value="${esc(form.fecha_recibo)}"></label>
          </div>
        </div></section>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-box"></i><h3>1. Producto</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-grid sn-g3">
            <label class="sn-campo"><span>Área <em>*</em></span><select id="fArea"><option value="">Selecciona…</option>${cat.areas.map(a => `<option value="${a.id}" ${String(a.id) === form.area_id ? 'selected' : ''}>${esc(a.nombre)}</option>`).join('')}</select></label>
            <label class="sn-campo"><span>Referencia <em>*</em></span><input id="fRef" class="sn-dato" autocomplete="off" placeholder="Escribe para buscar en el maestro" value="${esc(form.referencia)}"><small id="fRefDesc"></small><div class="sn-sug-lista" id="fRefSug" style="display:none;"></div></label>
            <label class="sn-campo">Lote<input id="fLote" class="sn-dato" autocomplete="off" value="${esc(form.lote)}" placeholder="Opcional"></label>
          </div>
        </div></section>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-calculator"></i><h3>2. Cantidades</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-grid sn-g3">
            <label class="sn-campo"><span id="fProdEtiqueta">Cantidad producida</span><input id="fProd" type="number" inputmode="numeric" min="1" class="sn-dato" value="${esc(form.cantidad_producida)}"></label>
            <label class="sn-campo"><span>Cantidad no conforme</span><input id="fNc" type="number" inputmode="numeric" min="1" class="sn-dato" value="${esc(form.cantidad_no_conforme)}"></label>
            <div class="sn-campo">% no conforme<div class="sn-calculado" id="fPct">—</div></div>
          </div>
        </div></section>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-triangle-exclamation"></i><h3>3. No conformidad</h3></div>
        <div class="sn-sec-cuerpo">
          <label class="sn-campo"><span>Defecto</span><input id="fDef" autocomplete="off" placeholder="Busca en el catálogo o escríbelo" value="${esc(form.defecto_codigo ? textoDefecto(form.defecto_codigo, form.defecto_descripcion) : form.defecto_descripcion)}"><small id="fDefInfo">${form.defecto_codigo ? 'Del catálogo de defectos' : ''}</small><div class="sn-sug-lista" id="fDefSug" style="display:none;"></div></label>
          <label class="sn-campo" style="margin-top:10px;"><span>Descripción del problema u observación</span><textarea id="fDescProblema" maxlength="1000" rows="3" placeholder="Opcional: describe el problema o agrega una observación">${esc(form.descripcion)}</textarea><small>Opcional. Sale en el PDF y en el reclamo al proveedor.</small></label>
        </div></section>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-screwdriver-wrench"></i><h3>4. Tratamiento</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-segs" id="fTrat">${cat.tratamientos.map(t => `<button type="button" class="sn-seg t-${t} ${form.tratamiento === t ? 'activo' : ''}" data-t="${t}">${t}</button>`).join('')}</div>
          <p class="sn-item-sub" style="margin-top:6px;">Un solo tratamiento para toda la salida no conforme.</p>
        </div></section>

      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-camera"></i><h3>5. Evidencia fotográfica</h3></div>
        <div class="sn-sec-cuerpo"><div class="sn-fotos" id="fFotos"></div></div></section>

      <!-- 01/12/2026 (pedido por Julio): las preguntas van debajo de las fotos;
           el color de la SNC ya no se elige: sale de estas respuestas y se ve
           en el informe. Se quitó "Contención inmediata". -->
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-circle-question"></i><h3>6. Preguntas</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-grid sn-g2">
            ${PREGUNTAS.map(([c, p]) => `<div class="sn-campo">${p} <div class="sn-sino" data-chk="${c}"><button type="button" class="si ${form[c] === 'Si' ? 'activo' : ''}" data-v="Si">Sí</button><button type="button" class="no ${form[c] === 'No' ? 'activo' : ''}" data-v="No">No</button></div></div>`).join('')}
          </div>
        </div></section>

      <div class="sn-acciones-pie">
        ${editando ? '<button type="button" class="sn-btn sn-btn-sec" id="fCancelar"><i class="fa-solid fa-xmark"></i> Cancelar</button>' : ''}
        <span class="sn-espacio"></span>
        <button type="button" class="sn-btn sn-btn-pri" id="fGuardar"><i class="fa-solid fa-floppy-disk"></i> ${editando ? 'Guardar cambios' : 'Registrar SNC'}</button>
      </div>`;

    const marcarSucio = () => { form.sucio = true; };
    $('snVista').querySelectorAll('input, select, textarea').forEach(el => el.addEventListener('input', marcarSucio));
    $('fArea').addEventListener('change', () => { form.area_id = $('fArea').value; });
    $('fLote').addEventListener('input', () => { form.lote = $('fLote').value; });
    $('fDescProblema').addEventListener('input', () => { form.descripcion = $('fDescProblema').value; });
    $('fProd').addEventListener('input', () => { form.cantidad_producida = $('fProd').value; pintarPct(); });
    $('fNc').addEventListener('input', () => { form.cantidad_no_conforme = $('fNc').value; pintarPct(); });
    $('fTrat').addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      form.tratamiento = b.getAttribute('data-t');
      $('fTrat').querySelectorAll('[data-t]').forEach(x => x.classList.toggle('activo', x === b));
      form.sucio = true;
    });
    $('snVista').querySelectorAll('.sn-sino').forEach(g => g.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      form[g.getAttribute('data-chk')] = b.getAttribute('data-v');
      g.querySelectorAll('button').forEach(x => x.classList.toggle('activo', x === b));
      form.sucio = true;
    }));
    enlazarReferencia();
    enlazarDefecto();
    enlazarOrigen();
    $('fGuardar').addEventListener('click', guardarFormulario);
    if (editando) $('fCancelar').addEventListener('click', () => { form.sucio = false; abrirDetalle(form.id, 'registro'); });
    pintarPct();
    pintarRefDesc();
    pintarFotosForm();
  }

  // Origen Interno / Proveedor (MIGRACIÓN #91) y autocompletar del proveedor.
  function pintarOrigen() {
    const prov = form.origen === 'Proveedor';
    $('fProvCampos').style.display = prov ? '' : 'none';
    $('fProdEtiqueta').textContent = prov ? 'Cantidad recibida' : 'Cantidad producida';
    $('fOrigenAyuda').textContent = prov
      ? 'Reclamo a proveedor: después de registrar envías el reclamo (PDF), registras la respuesta del proveedor y verificas si su acción fue eficaz.'
      : 'Problema de la planta: análisis de causa (6M), plan de acción y verificación.';
    $('fOrigen').querySelectorAll('[data-o]').forEach(b => b.classList.toggle('activo', b.getAttribute('data-o') === form.origen));
  }
  function enlazarOrigen() {
    $('fOrigen').addEventListener('click', (e) => {
      const b = e.target.closest('[data-o]');
      if (!b || b.disabled) return;
      form.origen = b.getAttribute('data-o');
      form.sucio = true;
      pintarOrigen();
    });
    $('fOc').addEventListener('input', () => { form.oc_factura = $('fOc').value; });
    $('fLoteProv').addEventListener('input', () => { form.lote_proveedor = $('fLoteProv').value; });
    $('fRecibo').addEventListener('input', () => { form.fecha_recibo = $('fRecibo').value; });
    const input = $('fProv'), lista = $('fProvSug');
    let t = null, opciones = [];
    const cerrar = () => { lista.style.display = 'none'; };
    input.addEventListener('input', () => {
      form.proveedor = input.value;
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 1) { cerrar(); return; }
      t = setTimeout(async () => {
        const { res, data } = await api('/api/snc/proveedores?q=' + encodeURIComponent(q));
        opciones = res.ok && Array.isArray(data) ? data : [];
        if (input.value.trim() !== q || !opciones.length) { cerrar(); return; }
        lista.innerHTML = opciones.map((p, i) => `<button type="button" class="sn-sug" data-i="${i}"><b>${esc(p)}</b></button>`).join('');
        lista.style.display = 'block';
      }, 250);
    });
    lista.addEventListener('mousedown', (e) => {
      const b = e.target.closest('.sn-sug');
      if (!b) return;
      e.preventDefault();
      form.proveedor = opciones[Number(b.getAttribute('data-i'))];
      input.value = form.proveedor;
      form.sucio = true;
      cerrar();
    });
    input.addEventListener('blur', () => setTimeout(cerrar, 150));
    pintarOrigen();
  }

  function pintarPct() {
    const p = Number(form.cantidad_producida), n = Number(form.cantidad_no_conforme);
    const el = $('fPct');
    if (!p || !n) { el.textContent = '—'; el.classList.remove('alto'); return; }
    el.textContent = pct(n, p) + ' %';
    el.classList.toggle('alto', n > p || n * 100 / p >= 5);
  }

  let refConsultaN = 0;
  async function pintarRefDesc(conSugerencias) {
    if (!form) return; // el formulario ya se cerró (p. ej. al guardar)
    const ref = claveRef(form.referencia);
    const el = $('fRefDesc');
    if (!el) return;
    if (!ref) { el.textContent = ''; return; }
    const n = ++refConsultaN;
    const info = await consultarReferencia(ref);
    if (n !== refConsultaN || !$('fRefDesc')) return; // ya escribieron otra cosa
    if (info === undefined) el.textContent = 'Sin conexión: no se pudo revisar la referencia';
    else if (info) el.textContent = info.descripcion || 'Referencia del ERP';
    else el.textContent = conSugerencias ? 'Elige una referencia de la lista' : 'No está en la lista de referencias (se guardará sin enlazar)';
  }

  function enlazarReferencia() {
    const input = $('fRef'), lista = $('fRefSug');
    let activa = -1, opciones = [];
    const cerrar = () => { lista.style.display = 'none'; activa = -1; };
    const elegir = (ref) => { form.referencia = ref; input.value = ref; pintarRefDesc(); cerrar(); form.sucio = true; };
    let espera = null;
    input.addEventListener('input', () => {
      form.referencia = input.value.trim().toUpperCase();
      form.sucio = true;
      clearTimeout(espera);
      const q = form.referencia;
      if (q.length < 2) { cerrar(); pintarRefDesc(); return; }
      // Se espera a que deje de escribir un momento antes de buscar.
      espera = setTimeout(async () => {
        let filas = [];
        try { filas = await buscarReferencias(q, 12); } catch (e) { cerrar(); pintarRefDesc(); return; }
        if (claveRef(input.value) !== claveRef(q)) return; // ya cambió el texto
        opciones = filas.map(f => [f.f120_id, claveRef(f.referencia), descRef(f)]);
        pintarRefDesc(opciones.length > 0);
        if (!opciones.length) { cerrar(); return; }
        lista.innerHTML = opciones.map((it, i) => `<button type="button" class="sn-sug" data-i="${i}"><b>${esc(it[1])}</b><small>${esc(it[2] || '')}${it[0] ? ' · ID ' + esc(it[0]) : ''}</small></button>`).join('');
        lista.style.display = 'block';
      }, 250);
    });
    lista.addEventListener('mousedown', (e) => { const b = e.target.closest('.sn-sug'); if (b) { e.preventDefault(); elegir(opciones[Number(b.getAttribute('data-i'))][1]); } });
    input.addEventListener('keydown', (e) => {
      if (lista.style.display === 'none') return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        activa = Math.max(0, Math.min(opciones.length - 1, activa + (e.key === 'ArrowDown' ? 1 : -1)));
        lista.querySelectorAll('.sn-sug').forEach((b, i) => b.classList.toggle('activa', i === activa));
      } else if (e.key === 'Enter' && activa >= 0) { e.preventDefault(); elegir(opciones[activa][1]); } else if (e.key === 'Escape') cerrar();
    });
    input.addEventListener('blur', () => setTimeout(() => { cerrar(); pintarRefDesc(false); }, 150));
  }

  function enlazarDefecto() {
    const input = $('fDef'), lista = $('fDefSug');
    let opciones = [], t = null;
    const cerrar = () => { lista.style.display = 'none'; };
    input.addEventListener('input', () => {
      form.defecto_codigo = '';
      form.defecto_descripcion = input.value.trim();
      $('fDefInfo').textContent = input.value.trim() ? 'Texto libre (no está en el catálogo)' : '';
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 1) { cerrar(); return; }
      t = setTimeout(async () => {
        const { res, data } = await api('/api/snc/defectos?q=' + encodeURIComponent(q));
        opciones = res.ok && Array.isArray(data) ? data : [];
        if (!opciones.length) { cerrar(); return; }
        lista.innerHTML = opciones.map((d, i) => `<button type="button" class="sn-sug" data-i="${i}"><b>${esc(d.codigo)}</b><small>${esc(descDefecto(d.codigo, d.descripcion))}${d.severidad ? ' · ' + esc(d.severidad) : ''}</small></button>`).join('');
        lista.style.display = 'block';
      }, 250);
    });
    lista.addEventListener('mousedown', (e) => {
      const b = e.target.closest('.sn-sug');
      if (!b) return;
      e.preventDefault();
      const d = opciones[Number(b.getAttribute('data-i'))];
      form.defecto_codigo = d.codigo;
      form.defecto_descripcion = d.descripcion;
      input.value = textoDefecto(d.codigo, d.descripcion);
      $('fDefInfo').textContent = 'Del catálogo de defectos';
      form.sucio = true;
      cerrar();
    });
    input.addEventListener('blur', () => setTimeout(cerrar, 150));
  }

  function pintarFotosForm() {
    const cont = $('fFotos');
    const existentes = form.fotosExistentes.map(f => `<div class="sn-foto" data-ver="/api/snc/${form.id}/fotos/${f.id}"><img data-src="/api/snc/${form.id}/fotos/${f.id}?mini=1" alt="Foto"><button type="button" class="sn-quitar" data-quitar-existente="${f.id}" aria-label="Quitar foto"><i class="fa-solid fa-xmark"></i></button></div>`).join('');
    const nuevas = form.fotosNuevas.map((f, i) => `<div class="sn-foto"><img src="${f.url}" alt="Foto nueva"><button type="button" class="sn-quitar" data-quitar-nueva="${i}" aria-label="Quitar foto"><i class="fa-solid fa-xmark"></i></button></div>`).join('');
    cont.innerHTML = existentes + nuevas + `<button type="button" class="sn-foto-nueva" id="fFotoAgregar"><i class="fa-solid fa-camera"></i> Agregar foto</button>`;
    cargarImagenes(cont);
    $('fFotoAgregar').addEventListener('click', () => { const inp = $('snArchivoFoto'); inp.value = ''; inp.onchange = () => { for (const f of inp.files) form.fotosNuevas.push({ file: f, url: URL.createObjectURL(f) }); form.sucio = true; pintarFotosForm(); }; inp.click(); });
    cont.querySelectorAll('[data-quitar-nueva]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); form.fotosNuevas.splice(Number(b.getAttribute('data-quitar-nueva')), 1); pintarFotosForm(); }));
    cont.querySelectorAll('[data-quitar-existente]').forEach(b => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('¿Quitar esta foto?')) return;
      const ok = await enviar(`/api/snc/${form.id}/fotos/${b.getAttribute('data-quitar-existente')}`, 'DELETE');
      if (ok) { form.fotosExistentes = form.fotosExistentes.filter(f => String(f.id) !== b.getAttribute('data-quitar-existente')); pintarFotosForm(); }
    }));
    cont.querySelectorAll('[data-ver]').forEach(el => el.addEventListener('click', () => abrirVisor(el.getAttribute('data-ver'), 'Foto')));
  }

  async function guardarFormulario() {
    if (guardando) return;
    // 05/12/2026: solo área y referencia son obligatorias.
    if (!form.area_id) { toast('Elige el área', 'error'); $('fArea').focus(); return; }
    if (!String(form.referencia || '').trim()) { toast('Escribe la referencia', 'error'); $('fRef').focus(); return; }
    if (form.origen === 'Proveedor' && !String(form.proveedor || '').trim()) { toast('Escribe el nombre del proveedor', 'error'); $('fProv').focus(); return; }
    // Antes de registrar una nueva: ¿ya hay una SNC con la misma referencia y defecto?
    const parRevisar = [form.referencia, form.defecto_codigo, form.defecto_descripcion].join('|');
    if (!form.id && form.repetidasRevisadas !== parRevisar && (form.defecto_codigo || form.defecto_descripcion)) {
      const r = await api('/api/snc/repetidas', { method: 'POST', json: { referencia: form.referencia, defecto_codigo: form.defecto_codigo, defecto_descripcion: form.defecto_descripcion } });
      if (r.res.ok && r.data.repetidas && r.data.repetidas.length) { mostrarRepetidas(r.data.repetidas); return; }
    }
    const cuerpo = {
      area_id: form.area_id, referencia: form.referencia, lote: form.lote,
      // Vacías se mandan vacías (registro incompleto), no como 0.
      cantidad_producida: String(form.cantidad_producida ?? '').trim() === '' ? null : Number(form.cantidad_producida),
      cantidad_no_conforme: String(form.cantidad_no_conforme ?? '').trim() === '' ? null : Number(form.cantidad_no_conforme),
      defecto_codigo: form.defecto_codigo, defecto_descripcion: form.defecto_descripcion, descripcion: form.descripcion,
      chk_funcional: form.chk_funcional, chk_visual: form.chk_visual, chk_retraso: form.chk_retraso, chk_tolerancia: form.chk_tolerancia,
      tratamiento: form.tratamiento,
      origen: form.origen, proveedor: form.proveedor, oc_factura: form.oc_factura, lote_proveedor: form.lote_proveedor, fecha_recibo: form.fecha_recibo,
      iso_lote_id: form.id ? undefined : (form.desdeIso || undefined),
    };
    guardando = true;
    const btn = $('fGuardar');
    btn.disabled = true;
    try {
      const editando = !!form.id;
      const { res, data } = await api(editando ? `/api/snc/${form.id}` : '/api/snc', { method: editando ? 'PUT' : 'POST', json: cuerpo });
      if (!res.ok) {
        toast((data && data.error) || 'No se pudo guardar', 'error');
        // El lote de Muestreos ya tenía reclamo: se abre ese.
        if (res.status === 409 && data && data.id) { form.sucio = false; form = null; vista = 'detalle'; await abrirDetalle(data.id, 'registro'); }
        return;
      }
      const id = editando ? form.id : data.id;
      const eraProveedor = form.origen === 'Proveedor';
      if (!editando && form.desdeIso) { try { history.replaceState(null, '', location.pathname); } catch (e) { /* nada */ } }
      if (form.area_id) localStorage.setItem(K_AREA, form.area_id);
      // Creada desde una novedad de planta (MIGRACIÓN #71): copiar sus fotos y enlazarla.
      if (!editando && form.desdeNovedad) {
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Copiando fotos de la novedad';
        const rn = await api(`/api/snc/${id}/desde-novedad/${form.desdeNovedad}`, { method: 'POST' });
        if (!rn.res.ok) toast((rn.data && rn.data.error) || 'No se pudo enlazar la novedad', 'error');
        try { history.replaceState(null, '', location.pathname); } catch (e) { /* nada */ }
      }
      let fallidas = 0;
      for (let i = 0; i < form.fotosNuevas.length; i++) {
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Subiendo foto ${i + 1} de ${form.fotosNuevas.length}`;
        const fd = new FormData();
        fd.append('foto', form.fotosNuevas[i].file);
        try {
          const r = await fetch(`/api/snc/${id}/fotos`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token }, body: fd });
          if (!r.ok) fallidas++;
        } catch (e) { fallidas++; }
      }
      form.sucio = false;
      // 02/12/2026: al registrar (con las fotos ya subidas) el bot manda el
      // PDF al WhatsApp de quien guardó; no hace esperar.
      let textoWa = '';
      if (!editando) {
        const rw = await api(`/api/snc/${id}/whatsapp?fondo=1`, { method: 'POST' });
        textoWa = textoWhatsapp(rw.data && rw.data.whatsapp);
      }
      toast(editando ? 'Cambios guardados' : `SNC ${data.consecutivo} registrada${textoWa}`, fallidas ? 'error' : 'ok');
      if (fallidas) toast(`${fallidas} foto(s) no se pudieron subir. Agrégalas de nuevo editando el registro.`, 'error');
      form = null;
      vista = 'detalle';
      marcarPestana();
      await abrirDetalle(id, editando ? 'registro' : (eraProveedor ? 'reclamo' : 'causas'));
    } finally {
      guardando = false;
      if (btn.isConnected) { btn.disabled = false; }
    }
  }

  // Posibles repetidas (05/12/2026, pedido por Julio): misma referencia y mismo
  // defecto, abiertas o cerradas en los últimos 90 días. "Es la misma" lleva a
  // esa SNC (si la registró otra persona, se le comparte); "No es lo mismo"
  // registra la nueva.
  function mostrarRepetidas(lista) {
    const fondo = document.createElement('div');
    fondo.className = 'sn-modal-fondo';
    fondo.setAttribute('role', 'dialog');
    fondo.setAttribute('aria-modal', 'true');
    fondo.innerHTML = `
      <div class="sn-modal sn-repetidas">
        <h2><i class="fa-solid fa-clone"></i> ${lista.length === 1 ? 'Ya hay una SNC' : `Ya hay ${lista.length} SNC`} con esta referencia y este defecto</h2>
        <p class="sn-item-sub">Revisa si es el mismo problema. Si lo es, trabaja en esa en vez de crear otra.</p>
        <div class="sn-rep-lista">${lista.map(x => `
          <div class="sn-card sn-rep">
            <div class="sn-rep-cab"><b>${esc(x.consecutivo)}</b><span class="sn-chip e-${esc(x.estado)}">${esc(x.estado)}</span>${x.esMia ? '<span class="sn-chip e-Abierta">La registraste tú</span>' : ''}</div>
            <div class="sn-item-sub">${fechaCorta(x.fecha)} · Reportó ${esc(x.reporta_nombre || '—')} · ${esc(x.area_nombre || '')}${x.lote ? ' · Lote ' + esc(x.lote) : ''}</div>
            <div class="sn-item-sub">${esc(x.referencia)} · ${esc(textoDefecto(x.defecto_codigo, x.defecto_descripcion))}${x.cantidad_no_conforme ? ` · ${numero(x.cantidad_no_conforme)} de ${numero(x.cantidad_producida)} no conformes` : ''} · ${x.acciones} acción(es)</div>
            ${x.causa_raiz ? `<div class="sn-item-sub"><i class="fa-solid fa-star" style="color:var(--sn-naranja)"></i> Causa raíz: ${esc(x.causa_raiz)}</div>` : ''}
            <div class="sn-rep-pie"><button type="button" class="sn-btn sn-btn-pri sn-btn-mini" data-misma="${x.id}"><i class="fa-solid fa-arrow-right"></i> Es la misma, abrir esta</button>${!x.yaLaVeo ? '<span class="sn-item-sub">La registró otra persona: al abrirla quedará compartida contigo.</span>' : ''}</div>
          </div>`).join('')}</div>
        <p class="sn-item-sub">Si abres una de estas, lo que llenaste aquí no se registra (las fotos puedes agregarlas en esa SNC).</p>
        <div class="sn-modal-pie"><button type="button" class="sn-btn sn-btn-sec" data-cancelar><i class="fa-solid fa-xmark"></i> Volver al formulario</button><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-sec" data-otra><i class="fa-solid fa-plus"></i> No es lo mismo, registrar la mía</button></div>
      </div>`;
    document.body.appendChild(fondo);
    const cerrar = () => fondo.remove();
    fondo.querySelector('[data-cancelar]').addEventListener('click', cerrar);
    fondo.querySelector('[data-otra]').addEventListener('click', () => { cerrar(); form.repetidasRevisadas = [form.referencia, form.defecto_codigo, form.defecto_descripcion].join('|'); guardarFormulario(); });
    fondo.querySelectorAll('[data-misma]').forEach(b => b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api(`/api/snc/${b.getAttribute('data-misma')}/unirme`, { method: 'POST', json: { referencia: form.referencia, defecto_codigo: form.defecto_codigo, defecto_descripcion: form.defecto_descripcion } });
      if (!r.res.ok) { b.disabled = false; toast((r.data && r.data.error) || 'No se pudo abrir', 'error'); return; }
      cerrar();
      if (r.data.compartida) toast('Te compartieron esta SNC: ya la puedes ver y trabajar en ella', 'ok');
      form.sucio = false;
      form = null;
      vista = 'detalle';
      await abrirDetalle(r.data.id, 'registro');
    }));
  }

  // ============================================================ LISTA
  async function renderLista() {
    $('snVista').innerHTML = `
      <div class="sn-card sn-filtros">
        <label class="sn-campo">Buscar<input id="lQ" placeholder="Consecutivo, referencia, lote o descripción" value="${esc(filtros.q)}"></label>
        <label class="sn-campo">Área<select id="lArea"><option value="">Todas</option>${cat.areas.map(a => `<option value="${a.id}" ${String(a.id) === filtros.area_id ? 'selected' : ''}>${esc(a.nombre)}</option>`).join('')}</select></label>
        <label class="sn-campo">Estado<select id="lEstado"><option value="">Todos</option>${cat.estados.map(e => `<option ${e === filtros.estado ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
        <label class="sn-campo">Origen<select id="lOrigen"><option value="">Todos</option><option value="Interno" ${filtros.origen === 'Interno' ? 'selected' : ''}>Interno</option><option value="Proveedor" ${filtros.origen === 'Proveedor' ? 'selected' : ''}>Proveedor (reclamos)</option></select></label>
        <label class="sn-campo">Proveedor<input id="lProv" placeholder="Nombre del proveedor" value="${esc(filtros.proveedor)}"></label>
        <label class="sn-campo">Desde<input id="lDesde" type="date" value="${esc(filtros.desde)}"></label>
        <label class="sn-campo">Hasta<input id="lHasta" type="date" value="${esc(filtros.hasta)}"></label>
        <label class="sn-campo">Seguimiento<select id="lSeg"><option value="">Todas</option><option value="1" ${filtros.seguimiento ? 'selected' : ''}>Por verificar, vencidas, acciones o reclamos vencidos</option></select></label>
      </div>
      <div class="sn-lista" id="lLista"><p class="sn-vacio">Cargando…</p></div>`;
    let t = null;
    const recargar = () => { clearTimeout(t); t = setTimeout(cargarLista, 300); };
    [['lQ', 'q'], ['lArea', 'area_id'], ['lEstado', 'estado'], ['lOrigen', 'origen'], ['lProv', 'proveedor'], ['lDesde', 'desde'], ['lHasta', 'hasta'], ['lSeg', 'seguimiento']].forEach(([id, k]) => {
      $(id).addEventListener(id === 'lQ' || id === 'lProv' ? 'input' : 'change', () => { filtros[k] = $(id).value; recargar(); });
    });
    await cargarLista();
  }

  async function cargarLista() {
    const qs = new URLSearchParams();
    Object.entries(filtros).forEach(([k, v]) => { if (v) qs.set(k, v); });
    const { res, data } = await api('/api/snc?' + qs.toString());
    const cont = $('lLista');
    if (!cont) return;
    if (!res.ok) { cont.innerHTML = '<p class="sn-vacio">No se pudo cargar la lista.</p>'; return; }
    if (!data.length) { cont.innerHTML = `<p class="sn-vacio">${filtros.seguimiento ? 'No hay verificaciones próximas o vencidas, acciones vencidas ni reclamos vencidos.' : 'No hay salidas no conformes con esos filtros.'}</p>`; return; }
    cont.innerHTML = data.map(s => `
      <button type="button" class="sn-card sn-item ${s.seguimiento && s.seguimiento.alerta ? 'con-alerta' : ''}" data-id="${s.id}">
        <div><div class="sn-item-cons">${esc(s.consecutivo)}</div><div class="sn-item-sub">${fechaCorta(s.fecha)} ${esc(s.hora || '')}</div></div>
        <div>
          <div class="sn-item-titulo">${esc(s.referencia)} · ${esc(textoDefecto(s.defecto_codigo, s.defecto_descripcion))}${s.maestro_id ? '' : ' <span class="sn-chip sinenlace" title="La referencia no está en las referencias del ERP">Sin enlazar</span>'}</div>
          ${esProv(s) ? `<div class="sn-item-sub sn-item-prov"><i class="fa-solid fa-truck"></i> ${esc(s.proveedor || '')}${s.oc_factura ? ' · OC/factura ' + esc(s.oc_factura) : ''}${s.lote_proveedor ? ' · Lote prov. ' + esc(s.lote_proveedor) : ''}</div>` : ''}
          <div class="sn-item-sub">${esc(s.area_nombre || '')}${s.tratamiento ? ' · ' + esc(s.tratamiento) : ''}${s.cantidad_producida ? ` · ${numero(s.cantidad_no_conforme)} de ${numero(s.cantidad_producida)} (${pct(s.cantidad_no_conforme, s.cantidad_producida)} %)` : ''}${esProv(s) ? '' : ` · ${s.ideas} idea(s) · ${s.acciones_cerradas}/${s.acciones} acciones`}</div>
          ${s.faltantes_registro && s.faltantes_registro.length ? `<div class="sn-avisos-seg"><span class="sn-chip seg-proxima"><i class="fa-solid fa-pen-to-square"></i> Registro incompleto: falta ${esc(s.faltantes_registro.join(', '))}</span></div>` : ''}
          ${s.causa_raiz ? `<div class="sn-item-sub"><i class="fa-solid fa-star" style="color:var(--sn-naranja)"></i> ${esc(s.causa_raiz)}</div>` : ''}
          ${s.seguimiento && s.seguimiento.alerta ? `<div class="sn-avisos-seg">${chipsSeguimiento(s.seguimiento)}</div>` : ''}
        </div>
        <div class="sn-item-chips">${esProv(s) ? '<span class="sn-chip prov"><i class="fa-solid fa-truck"></i> Proveedor</span>' : ''}${chipColor(s.severidad)}<span class="sn-chip e-${esc(s.estado)}">${esc(s.estado)}</span>${esProv(s) ? chipReclamo(s.reclamo) : ''}</div>
      </button>`).join('');
    cont.querySelectorAll('.sn-item').forEach(b => b.addEventListener('click', () => { vista = 'detalle'; abrirDetalle(Number(b.getAttribute('data-id')), 'registro'); }));
  }

  // ============================================================ PESTAÑAS DE SEGUIMIENTO
  // Causas raíz, Soluciones y acciones (más las soluciones que aún no pasaron
  // al plan de acción) y Verificaciones de eficacia. El servidor solo manda
  // lo de las SNC que la persona puede ver (las suyas, o todas con gestión).
  const filtrosPanel = { q: '', estadoSnc: 'abiertas', estadoAccion: 'pendientes' };
  let panel = null;

  async function renderPanel(v) {
    const titulos = {
      causas: '<i class="fa-solid fa-star"></i> Causas raíz',
      acciones: '<i class="fa-solid fa-list-check"></i> Soluciones y acciones',
      verificaciones: '<i class="fa-solid fa-calendar-check"></i> Fechas para verificar',
    };
    const filtroAccion = v === 'acciones' ? `<label class="sn-campo">Estado de la acción<select id="pAccion">
          <option value="pendientes" ${filtrosPanel.estadoAccion === 'pendientes' ? 'selected' : ''}>Sin cerrar</option>
          <option value="vencidas" ${filtrosPanel.estadoAccion === 'vencidas' ? 'selected' : ''}>Vencidas</option>
          <option value="Cerrada" ${filtrosPanel.estadoAccion === 'Cerrada' ? 'selected' : ''}>Realizadas</option>
          <option value="" ${filtrosPanel.estadoAccion === '' ? 'selected' : ''}>Todas</option></select></label>` : '';
    const filtroSnc = v !== 'verificaciones' ? `<label class="sn-campo">SNC<select id="pSnc">
          <option value="abiertas" ${filtrosPanel.estadoSnc === 'abiertas' ? 'selected' : ''}>Sin cerrar</option>
          <option value="cerradas" ${filtrosPanel.estadoSnc === 'cerradas' ? 'selected' : ''}>Cerradas</option>
          <option value="" ${filtrosPanel.estadoSnc === '' ? 'selected' : ''}>Todas</option></select></label>` : '';
    $('snVista').innerHTML = `
      <div class="sn-card sn-filtros sn-filtros-panel">
        <label class="sn-campo">Buscar<input id="pQ" placeholder="${v === 'acciones' ? 'Consecutivo, referencia, texto o responsable' : v === 'causas' ? 'Consecutivo, referencia, causa o rama' : 'Consecutivo, referencia o área'}" value="${esc(filtrosPanel.q)}"></label>
        ${filtroSnc}${filtroAccion}
      </div>
      <h2 class="sn-panel-titulo">${titulos[v]}${cat.veTodas ? '' : ' <span class="sn-item-sub">· de las SNC que registraste</span>'}</h2>
      <div class="sn-lista" id="pLista"><p class="sn-vacio">Cargando…</p></div>`;
    let t = null;
    $('pQ').addEventListener('input', () => { filtrosPanel.q = $('pQ').value; clearTimeout(t); t = setTimeout(() => pintarPanel(v), 200); });
    if ($('pSnc')) $('pSnc').addEventListener('change', () => { filtrosPanel.estadoSnc = $('pSnc').value; pintarPanel(v); });
    if ($('pAccion')) $('pAccion').addEventListener('change', () => { filtrosPanel.estadoAccion = $('pAccion').value; pintarPanel(v); });
    const { res, data } = await api('/api/snc/seguimiento/panel');
    if (vista !== v || !$('pLista')) return;
    if (!res.ok || !data) { $('pLista').innerHTML = '<p class="sn-vacio">No se pudo cargar la información.</p>'; return; }
    panel = data;
    pintarPanel(v);
  }

  function coincide(item, campos) {
    const q = filtrosPanel.q.trim().toLowerCase();
    if (!q) return true;
    return campos.some(c => String(item[c] == null ? '' : item[c]).toLowerCase().includes(q));
  }
  function pasaEstadoSnc(item) {
    if (filtrosPanel.estadoSnc === 'abiertas') return !item.cerrado;
    if (filtrosPanel.estadoSnc === 'cerradas') return item.cerrado;
    return true;
  }
  function cabSnc(x) {
    return `<div><div class="sn-item-cons">${esc(x.consecutivo)}</div><div class="sn-item-sub">${esc(x.referencia || '')}</div></div>`;
  }

  function pintarPanel(v) {
    const cont = $('pLista');
    if (!cont || !panel) return;
    let html = '';
    if (v === 'causas') {
      const lista = panel.causas.filter(c => pasaEstadoSnc(c) && coincide(c, ['consecutivo', 'referencia', 'texto', 'rama_nombre', 'area_nombre']));
      html = lista.length ? lista.map(c => `
        <button type="button" class="sn-card sn-item" data-id="${c.snc_id}" data-paso="causas">
          ${cabSnc(c)}
          <div>
            <div class="sn-item-titulo"><i class="fa-solid fa-star" style="color:var(--sn-naranja)"></i> ${esc(c.texto)}</div>
            <div class="sn-item-sub">${esc(c.rama_nombre)}${c.area_nombre ? ' · ' + esc(c.area_nombre) : ''}${c.autor_nombre ? ' · Propuso ' + esc(c.autor_nombre) : ''}</div>
          </div>
          <div class="sn-item-chips"><span class="sn-chip e-${esc(c.estado_snc)}">${esc(c.estado_snc)}</span></div>
        </button>`).join('') : '<p class="sn-vacio">No hay causas raíz marcadas con esos filtros.</p>';
    } else if (v === 'acciones') {
      const ea = filtrosPanel.estadoAccion;
      const acciones = panel.acciones.filter(a => pasaEstadoSnc(a)
        && (ea === '' || (ea === 'pendientes' && a.estado !== 'Cerrada') || (ea === 'vencidas' && a.vencida) || a.estado === ea)
        && coincide(a, ['consecutivo', 'referencia', 'texto', 'responsable', 'area_nombre', 'tipo']));
      const soluciones = panel.soluciones_sin_accion.filter(so => pasaEstadoSnc(so)
        && coincide(so, ['consecutivo', 'referencia', 'texto', 'idea_texto', 'idea_rama_nombre']));
      html = `<h3 class="sn-subtitulo">Acciones (${acciones.length})</h3>`
        + (acciones.length ? acciones.map(a => `
        <button type="button" class="sn-card sn-item ${a.vencida ? 'con-alerta' : ''}" data-id="${a.snc_id}" data-paso="acciones">
          ${cabSnc(a)}
          <div>
            <div class="sn-item-titulo">${esc(a.texto)}</div>
            <div class="sn-item-sub">${a.tipo ? esc(a.tipo) + ' · ' : ''}Responsable: ${esc(a.responsable || '—')}${a.area_nombre ? ' (' + esc(a.area_nombre) + ')' : ''} · Compromiso: ${a.fecha_compromiso ? fechaCorta(a.fecha_compromiso) : '—'}</div>
            ${a.estado === 'Cerrada' && a.que_se_hizo ? `<div class="sn-item-sub">Qué se hizo: ${esc(a.que_se_hizo)}</div>` : ''}
          </div>
          <div class="sn-item-chips">
            <span class="sn-chip ${a.estado === 'Cerrada' ? 'e-Cerrada' : a.estado === 'En_curso' ? 'e-Acciones' : 'e-Abierta'}">${esc(TEXTO_ESTADO_ACCION[a.estado] || a.estado)}</span>
            ${a.vencida ? '<span class="sn-chip seg-vencida"><i class="fa-solid fa-clock"></i> Vencida</span>' : ''}
          </div>
        </button>`).join('') : '<p class="sn-vacio">No hay acciones con esos filtros.</p>')
        + `<h3 class="sn-subtitulo">Soluciones sin acción (${soluciones.length})</h3>`
        + (soluciones.length ? soluciones.map(so => `
        <button type="button" class="sn-card sn-item" data-id="${so.snc_id}" data-paso="acciones">
          ${cabSnc(so)}
          <div>
            <div class="sn-item-titulo">${esc(so.texto)}</div>
            <div class="sn-item-sub">Para: ${esc(so.idea_texto || '')} (${esc(so.idea_rama_nombre || '')})${so.autor_nombre ? ' · Propuso ' + esc(so.autor_nombre) : ''}</div>
          </div>
          <div class="sn-item-chips"><span class="sn-chip e-Abierta">Sin pasar al plan</span></div>
        </button>`).join('') : '<p class="sn-vacio">No hay soluciones pendientes de pasar al plan de acción.</p>');
    } else {
      const lista = panel.verificaciones.filter(x => coincide(x, ['consecutivo', 'referencia', 'area_nombre', 'accion_texto']));
      html = lista.length ? lista.map(x => {
        const chip = x.dias < 0 ? `<span class="sn-chip seg-vencida"><i class="fa-solid fa-calendar-xmark"></i> Vencida hace ${-x.dias} d</span>`
          : x.dias === 0 ? '<span class="sn-chip seg-proxima"><i class="fa-solid fa-calendar-day"></i> Hoy</span>'
            : `<span class="sn-chip ${x.seguimiento && x.seguimiento.verificacion === 'proxima' ? 'seg-proxima' : 'e-Abierta'}"><i class="fa-solid fa-calendar-day"></i> En ${x.dias} d</span>`;
        return `
        <button type="button" class="sn-card sn-item ${x.dias < 0 ? 'con-alerta' : ''}" data-id="${x.snc_id}" data-paso="cierre">
          ${cabSnc(x)}
          <div>
            <div class="sn-item-titulo">Verificar eficacia: ${fechaCorta(x.fecha)}</div>
            ${x.accion_texto ? `<div class="sn-item-sub"><i class="fa-solid fa-list-check"></i> Acción: ${esc(x.accion_texto)}</div>` : ''}
            <div class="sn-item-sub">${esc(x.area_nombre || '')}</div>
          </div>
          <div class="sn-item-chips">${chip}<span class="sn-chip e-${esc(x.estado_snc)}">${esc(x.estado_snc)}</span></div>
        </button>`;
      }).join('') : '<p class="sn-vacio">No hay verificaciones programadas.</p>';
    }
    cont.innerHTML = html;
    cont.querySelectorAll('.sn-item').forEach(b => b.addEventListener('click', () => abrirDetalle(Number(b.getAttribute('data-id')), b.getAttribute('data-paso'))));
  }

  // ============================================================ DETALLE
  async function abrirDetalle(id, pasoInicial) {
    if (vista !== 'detalle') origenDetalle = (vista === 'lista' || VISTAS_PANEL.includes(vista)) ? vista : 'lista';
    const { res, data } = await api('/api/snc/' + id);
    if (!res.ok) { toast((data && data.error) || 'No se pudo abrir', 'error'); return; }
    detalle = data;
    if (pasoInicial) paso = pasoInicial;
    // Un reclamo a proveedor no tiene los pasos 6M ni acciones (y al revés).
    if (!pasosDe(detalle).some(p => p.id === paso)) paso = esProv(detalle) && (paso === 'causas' || paso === 'acciones') ? 'reclamo' : 'registro';
    vista = 'detalle';
    marcarPestana();
    renderDetalle();
  }

  async function recargarDetalle() {
    const y = window.scrollY;
    const { res, data } = await api('/api/snc/' + detalle.id);
    if (res.ok) { detalle = data; renderDetalle(); window.scrollTo(0, y); }
  }

  function renderDetalle() {
    const d = detalle;
    const cuentas = { registro: d.fotos.length ? `${d.fotos.length} foto(s)` : '', causas: d.ideas.length, acciones: d.acciones.length, cierre: d.firmas.length ? `${d.firmas.length} firma(s)` : '', reclamo: d.reclamo ? d.reclamo.estado : '' };
    $('snVista').innerHTML = `
      <div class="sn-card sn-det-cab">
        <h2>${esc(d.consecutivo)}</h2>
        ${chipColor(d.severidad)}
        <span class="sn-chip e-${esc(d.estado)}">${esc(d.estado)}</span>
        ${esProv(d) ? '<span class="sn-chip prov"><i class="fa-solid fa-truck"></i> Reclamo a proveedor</span>' + chipReclamo(d.reclamo) : ''}
        ${chipsSeguimiento(d.seguimiento)}
        <span class="sn-espacio"></span>
        <button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="dPdf"><i class="fa-solid fa-file-pdf"></i> ${esProv(d) ? 'PDF interno' : 'Ver PDF'}</button>
        ${esProv(d) ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="dPdfProv"><i class="fa-solid fa-file-export"></i> PDF para el proveedor</button>' : ''}
        <button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="dWhatsapp"><i class="fa-brands fa-whatsapp"></i> Enviar a mi WhatsApp</button>
        ${cat.puedeRegistrar ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="dCarpeta"><i class="fa-solid fa-folder-open"></i> Guardar en carpeta</button>' : ''}
        ${d.esGestion && d.cerrado ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="dReabrir"><i class="fa-solid fa-lock-open"></i> Reabrir</button>' : ''}
        ${d.esGestion ? '<button type="button" class="sn-btn sn-btn-peligro sn-btn-mini" id="dEliminar"><i class="fa-solid fa-trash"></i> Eliminar</button>' : ''}
        <div class="sn-item-sub">${esProv(d) ? `<b>${esc(d.proveedor || '')}</b> · ` : ''}${esc(d.referencia)} · ${esc(textoDefecto(d.defecto_codigo, d.defecto_descripcion))} · ${esc(d.area_nombre || '')} · Reportó ${esc(d.reporta_nombre || '')} el ${fechaCorta(d.fecha)} ${esc(d.hora)}${d.pdf_guardado_en ? ` · PDF en carpeta: ${fechaHora(d.pdf_guardado_en)}` : ''}</div>
      </div>
      ${d.faltantes_registro && d.faltantes_registro.length ? `<div class="sn-incompleto-aviso"><i class="fa-solid fa-pen-to-square"></i> <span><b>Registro incompleto.</b> Falta: ${esc(d.faltantes_registro.join(', '))}. Complétalo en el paso 1 con "Editar registro" antes de cerrar la SNC.</span></div>` : ''}
      ${d.compartidaConmigo ? `<div class="sn-compartida-aviso"><i class="fa-solid fa-user-group"></i> La registró ${esc(d.reporta_nombre || 'otra persona')} y te la compartieron porque registrabas el mismo problema.</div>` : ''}
      ${d.cerrado ? `<div class="sn-cerrada-aviso"><i class="fa-solid fa-circle-check"></i> Cerrada el ${fechaHora(d.cerrado_en)} por ${esc(d.cerrado_por_nombre || '')}. Para cambiarla hay que reabrirla (gestión).</div>` : ''}
      <div class="sn-pasos">${pasosDe(d).map((p, i) => `<button type="button" class="sn-paso ${p.id === paso ? 'activo' : ''}" data-paso="${p.id}"><i class="fa-solid ${p.icono}"></i> ${i + 1}. ${p.texto} ${cuentas[p.id] !== '' && cuentas[p.id] != null ? `<span class="sn-cuenta">${cuentas[p.id]}</span>` : ''}</button>`).join('')}</div>
      <div id="dPaso"></div>`;
    document.querySelectorAll('.sn-paso').forEach(b => b.addEventListener('click', () => { paso = b.getAttribute('data-paso'); renderDetalle(); }));
    $('dPdf').addEventListener('click', () => verPdf());
    if ($('dPdfProv')) $('dPdfProv').addEventListener('click', () => verPdf(null, 'proveedor'));
    $('dWhatsapp').addEventListener('click', enviarMiWhatsapp);
    if ($('dCarpeta')) $('dCarpeta').addEventListener('click', guardarEnCarpeta);
    if ($('dReabrir')) $('dReabrir').addEventListener('click', async () => { if (await enviar(`/api/snc/${d.id}/reabrir`, 'POST')) { toast('SNC reabierta', 'ok'); recargarDetalle(); } });
    if ($('dEliminar')) $('dEliminar').addEventListener('click', async () => {
      if (!confirm(`¿Eliminar ${d.consecutivo}? Deja de aparecer en la lista y su PDF pasa a _Eliminados.`)) return;
      if (await enviar(`/api/snc/${d.id}`, 'DELETE')) { toast('SNC eliminada', 'ok'); irA('lista'); }
    });
    ({ registro: pasoRegistro, causas: pasoCausas, acciones: pasoAcciones, reclamo: pasoReclamo, cierre: pasoCierre })[paso]();
  }

  // tipo 'proveedor': PDF "Reclamo al proveedor" (MIGRACIÓN #91).
  async function verPdf(ventanaAbierta, tipo) {
    const ventana = ventanaAbierta && ventanaAbierta.document ? ventanaAbierta : window.open('', '_blank');
    try {
      const res = await fetch(`/api/snc/${detalle.id}/${tipo === 'proveedor' ? 'pdf-proveedor' : 'pdf'}`, { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      if (ventana) ventana.location.href = url;
      else if (tipo === 'proveedor') { const a = document.createElement('a'); a.href = url; a.download = `Reclamo ${detalle.consecutivo}.pdf`; a.click(); }
      else { const a = document.createElement('a'); a.href = url; a.download = `${detalle.consecutivo} - ${String(detalle.referencia || '').replace(/[\\/:*?"<>|]+/g, '-')}.pdf`; a.click(); }
    } catch (e) {
      if (ventana) ventana.close();
      toast('No se pudo generar el PDF', 'error');
    }
  }

  // Texto corto del envío por WhatsApp para los avisos (02/12/2026).
  function textoWhatsapp(w) {
    if (!w) return '';
    return w.programado ? ' · se envía a tu WhatsApp' : ` · no se envió a WhatsApp: ${w.motivo || ''}`;
  }

  // Botón "Enviar a mi WhatsApp": el bot manda el PDF al teléfono del usuario.
  async function enviarMiWhatsapp() {
    const b = $('dWhatsapp');
    const antes = b.innerHTML;
    b.disabled = true;
    b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Enviando…';
    const r = await enviar(`/api/snc/${detalle.id}/whatsapp`, 'POST');
    if (b.isConnected) { b.disabled = false; b.innerHTML = antes; }
    if (r) toast('PDF enviado a tu WhatsApp', 'ok');
  }

  async function guardarEnCarpeta() {
    const b = $('dCarpeta');
    b.disabled = true;
    const r = await enviar(`/api/snc/${detalle.id}/archivar`, 'POST');
    b.disabled = false;
    if (r) { toast(`Guardado en la carpeta de formatos: ${r.ruta}`, 'ok'); recargarDetalle(); }
  }

  // ------------------------------------------------------------ paso 1: registro
  function pasoRegistro() {
    const d = detalle;
    const caja = (e, v, ancho) => `<div class="sn-dato-caja ${ancho ? 'ancho' : ''}"><span>${e}</span><b>${v == null || v === '' ? '—' : v}</b></div>`;
    $('dPaso').innerHTML = `
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-clipboard-list"></i><h3>Registro</h3>
        ${d.puedeEditarRegistro ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="rEditar"><i class="fa-solid fa-pen-to-square"></i> Editar registro</button>' : ''}</div>
        <div class="sn-sec-cuerpo">
          <h4 class="sn-subtitulo">Producto</h4>
          <div class="sn-datos">${caja('Área', esc(d.area_nombre))}${caja('Referencia', esc(d.referencia) + (d.maestro_id ? '' : ' <span class="sn-chip sinenlace" title="La referencia no está en las referencias del ERP">Sin enlazar</span>'))}${caja('Descripción', esc(d.descripcion_referencia))}${caja('Lote', esc(d.lote))}</div>
          ${esProv(d) ? `<h4 class="sn-subtitulo">Proveedor</h4>
          <div class="sn-datos">${caja('Proveedor', esc(d.proveedor))}${caja('OC o factura', esc(d.oc_factura))}${caja('Lote del proveedor', esc(d.lote_proveedor))}${caja('Fecha de recibo', fechaCorta(d.fecha_recibo))}${d.iso_lote_id ? caja('Lote de Muestreos', esc(d.iso_lote_id)) : ''}</div>` : ''}
          <h4 class="sn-subtitulo">Cantidades</h4>
          <div class="sn-datos">${caja(esProv(d) ? 'Recibida' : 'Producida', d.cantidad_producida ? numero(d.cantidad_producida) : '')}${caja('No conforme', d.cantidad_no_conforme ? numero(d.cantidad_no_conforme) : '')}${caja('% no conforme', d.cantidad_producida ? pct(d.cantidad_no_conforme, d.cantidad_producida) + ' %' : '')}</div>
          <h4 class="sn-subtitulo">No conformidad</h4>
          <div class="sn-datos">${caja('Defecto', esc(textoDefecto(d.defecto_codigo, d.defecto_descripcion)), true)}${String(d.descripcion || '').trim() ? caja('Descripción del problema u observación', esc(d.descripcion).replace(/\r?\n/g, '<br>'), true) : ''}</div>
        </div></section>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-screwdriver-wrench"></i><h3>Tratamiento</h3></div>
        <div class="sn-sec-cuerpo">${d.tratamiento ? `<span class="sn-seg t-${esc(d.tratamiento)} activo" style="display:inline-flex;cursor:default;">${esc(d.tratamiento)}</span> <span class="sn-item-sub">para las ${numero(d.cantidad_no_conforme)} piezas no conformes</span>` : '<p class="sn-item-sub">Sin tratamiento registrado.</p>'}</div></section>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-camera"></i><h3>Evidencia fotográfica</h3></div>
        <div class="sn-sec-cuerpo"><div class="sn-fotos">${d.fotos.map(f => `<div class="sn-foto" data-ver="/api/snc/${d.id}/fotos/${f.id}"><img data-src="/api/snc/${d.id}/fotos/${f.id}?mini=1" alt="Foto"></div>`).join('') || '<p class="sn-item-sub">Sin fotos.</p>'}</div></div></section>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-circle-question"></i><h3>Preguntas</h3></div>
        <div class="sn-sec-cuerpo"><div class="sn-datos">${PREGUNTAS.map(([c, p]) => caja(p, d[c] === 'Si' ? '<span style="color:var(--sn-rojo)">Sí</span>' : d[c] === 'No' ? 'No' : '')).join('')}</div></div></section>`;
    cargarImagenes($('dPaso'));
    $('dPaso').querySelectorAll('[data-ver]').forEach(el => el.addEventListener('click', () => abrirVisor(el.getAttribute('data-ver'), d.consecutivo)));
    if ($('rEditar')) $('rEditar').addEventListener('click', () => { vista = 'nueva'; renderFormulario(detalle); window.scrollTo(0, 0); });
  }

  // ------------------------------------------------------------ paso 2: causas (6M)
  function espinaSvg(d) {
    const W = 1000, H = 440, yEje = 220, xCab = 820;
    const prioridad = { Raiz: 0, Probable: 1, Idea: 2 };
    let s = `<svg class="sn-espina" viewBox="0 0 ${W} ${H}" role="img" aria-label="Espina de pescado de ${esc(d.consecutivo)}" font-family="Segoe UI, Tahoma, sans-serif">`;
    s += `<line x1="30" y1="${yEje}" x2="${xCab}" y2="${yEje}" stroke="#1F2F6E" stroke-width="6"/>`;
    s += `<rect x="${xCab}" y="${yEje - 60}" width="170" height="120" rx="10" fill="#FDECEC" stroke="#C53030" stroke-width="2.5"/>`;
    const problema = d.problema || descDefecto(d.defecto_codigo, d.defecto_descripcion) || 'Salida no conforme';
    const lineas = partir(problema, 15, 5);
    lineas.forEach((l, i) => { s += `<text x="${xCab + 85}" y="${yEje - 34 + i * 18 + (5 - lineas.length) * 9}" text-anchor="middle" font-size="15" font-weight="700" fill="#8F1F1F">${esc(l)}</text>`; });
    cat.ramas.forEach((r, i) => {
      const arriba = i < 3, col = i % 3;
      const xFin = 30 + (xCab - 30) * (0.3 + col * 0.33);
      const xIni = xFin - 90;
      const yIni = arriba ? 40 : H - 40;
      const todas = d.ideas.filter(x => x.rama === r.codigo);
      const visibles = todas.filter(x => x.estado !== 'Descartada').sort((a, b) => (prioridad[a.estado] ?? 3) - (prioridad[b.estado] ?? 3));
      const activa = false;
      s += `<g class="rama-btn" data-rama="${r.codigo}"><line x1="${xIni}" y1="${yIni}" x2="${xFin}" y2="${yEje}" stroke="transparent" stroke-width="34" pointer-events="stroke"/><line x1="${xIni}" y1="${yIni}" x2="${xFin}" y2="${yEje}" stroke="${activa ? '#DF0000' : '#2C43A2'}" stroke-width="${activa ? 5 : 3.5}"/>`;
      s += `<rect x="${xIni - 95}" y="${arriba ? yIni - 32 : yIni + 4}" width="190" height="28" rx="14" fill="${activa ? '#2C43A2' : '#EEF1FA'}"/>`;
      s += `<text x="${xIni}" y="${arriba ? yIni - 13 : yIni + 23}" text-anchor="middle" font-size="15" font-weight="700" fill="${activa ? '#FFFFFF' : '#2C43A2'}">${esc(r.nombre)} (${todas.length})</text></g>`;
      const xEn = (yy) => xIni + (xFin - xIni) * (yy - yIni) / (yEje - yIni);
      const mostrar = visibles.slice(0, 5);
      // Se corta cada idea según el espacio que queda a la izquierda de la
      // rama (las de la primera columna tienen menos espacio).
      const renglon = (t, k, color, peso) => {
        const yy = arriba ? yIni + 18 + k * 22 : yIni - 12 - k * 22;
        const xFinTexto = xEn(yy - 5) - 8;
        const caben = Math.max(8, Math.min(34, Math.floor((xFinTexto - 6) / 7.4)));
        s += `<text x="${xFinTexto}" y="${yy}" text-anchor="end" font-size="14" font-weight="${peso}" fill="${color}">${esc(corto(t, caben))}</text>`;
      };
      mostrar.forEach((idea, k) => {
        const raiz = idea.estado === 'Raiz';
        renglon((raiz ? '★ ' : '') + idea.texto, k, raiz ? '#B85C00' : idea.estado === 'Probable' ? '#1E6B3A' : '#363D4A', raiz ? 700 : 400);
      });
      if (visibles.length > mostrar.length) renglon(`+${visibles.length - mostrar.length} más`, mostrar.length, '#6E7787', 400);
    });
    return s + '</svg>';
  }

  function corto(t, n) { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function partir(t, n, max) {
    const palabras = String(t).split(/\s+/);
    const out = [];
    let a = '';
    for (const p of palabras) { if ((a + ' ' + p).trim().length > n && a) { out.push(a); a = p; } else a = (a + ' ' + p).trim(); }
    if (a) out.push(a);
    if (out.length > max) { out.length = max; out[max - 1] = corto(out[max - 1] + '…', n); }
    return out;
  }

  function pasoCausas() {
    const d = detalle;
    const puede = d.puedeAportar;
    const ordenEstado = { Raiz: 0, Probable: 1, Idea: 2, Descartada: 3 };
    const cajaRama = (r) => {
      const ideas = d.ideas.filter(i => i.rama === r.codigo).sort((a, b) => (ordenEstado[a.estado] - ordenEstado[b.estado]) || (a.id - b.id));
      const tieneRaiz = ideas.some(i => i.estado === 'Raiz');
      return `
        <div class="sn-rama-caja ${tieneRaiz ? 'con-raiz' : ''}" data-rama="${r.codigo}">
          <div class="sn-rama-caja-cab">${esc(r.nombre)} <span class="sn-cuenta">${ideas.length}</span></div>
          <div class="sn-rama-ideas">${ideas.map(i => `
            <div class="sn-idea ${i.estado}" data-id="${i.id}">
              <span class="sn-idea-texto">${i.estado === 'Raiz' ? '<i class="fa-solid fa-star"></i> ' : ''}${esc(i.texto)}${i.soluciones.length ? ` <small class="sn-item-sub">· ${i.soluciones.length} solución(es)</small>` : ''}</span>
              ${i.descartada_verif_en ? `<span class="sn-chip sn-chip-noeficaz" title="Se verificó como causa raíz y no fue eficaz"><i class="fa-solid fa-circle-xmark"></i> Descartada: no fue eficaz (${fechaCorta(i.descartada_verif_en)})</span>` : puede ? `<div class="sn-estados-idea">${['Probable', 'Descartada', 'Raiz'].map(e => `<button type="button" class="${e} ${i.estado === e ? 'activo' : ''}" data-estado="${e}" title="${TEXTO_ESTADO_IDEA[e]}">${TEXTO_ESTADO_IDEA[e]}</button>`).join('')}
                <button type="button" class="sn-btn-icono" data-editar aria-label="Editar idea"><i class="fa-solid fa-pen"></i></button>
                <button type="button" class="sn-btn-icono" data-borrar aria-label="Borrar idea"><i class="fa-solid fa-trash"></i></button></div>` : `<span class="sn-chip">${TEXTO_ESTADO_IDEA[i.estado]}</span>`}
            </div>`).join('') || '<p class="sn-item-sub">Sin ideas todavía.</p>'}</div>
          ${puede ? `<div class="sn-nueva-idea"><input data-nueva-idea maxlength="500" placeholder="Nueva idea y Enter"><button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-agregar-idea aria-label="Agregar idea en ${esc(r.nombre)}"><i class="fa-solid fa-plus"></i></button></div>` : ''}
        </div>`;
    };
    $('dPaso').innerHTML = `
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-fish"></i><h3>Espina de pescado</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-problema">
            <label class="sn-campo">Problema (cabeza del pescado)<input id="cProblema" maxlength="300" value="${esc(d.problema || descDefecto(d.defecto_codigo, d.defecto_descripcion) || '')}" ${puede ? '' : 'readonly'}></label>
            ${puede ? '<button type="button" class="sn-btn sn-btn-sec" id="cGuardarProblema"><i class="fa-solid fa-floppy-disk"></i> Guardar</button>' : ''}
          </div>
          <div class="sn-espina-wrap">${espinaSvg(d)}</div>
          <p class="sn-item-sub" style="margin-top:6px;">Toca una rama del diagrama para ir a su caja. En cada caja: Enter agrega la idea.</p>
        </div></section>
      <div class="sn-ramas-grid">${cat.ramas.map(cajaRama).join('')}</div>`;

    $('dPaso').querySelectorAll('.rama-btn').forEach(b => b.addEventListener('click', () => {
      const c = $('dPaso').querySelector(`.sn-rama-caja[data-rama="${b.getAttribute('data-rama')}"]`);
      if (!c) return;
      c.scrollIntoView({ behavior: 'smooth', block: 'center' });
      c.classList.add('resaltada');
      setTimeout(() => c.classList.remove('resaltada'), 1200);
      const inp = c.querySelector('[data-nueva-idea]');
      if (inp) inp.focus({ preventScroll: true });
    }));
    if (!puede) return;

    $('dPaso').querySelectorAll('.sn-rama-caja').forEach(c => {
      const rama = c.getAttribute('data-rama');
      const input = c.querySelector('[data-nueva-idea]');
      const agregar = async () => {
        const texto = input.value.trim();
        if (!texto) return;
        input.disabled = true;
        const r = await enviar(`/api/snc/${d.id}/ideas`, 'POST', { rama, texto });
        input.disabled = false;
        if (r) {
          await recargarDetalle();
          const n = $('dPaso').querySelector(`.sn-rama-caja[data-rama="${rama}"] [data-nueva-idea]`);
          if (n) n.focus({ preventScroll: true });
        }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } });
      c.querySelector('[data-agregar-idea]').addEventListener('click', agregar);
    });
    $('dPaso').querySelectorAll('.sn-idea').forEach(fila => {
      const id = fila.getAttribute('data-id');
      const idea = d.ideas.find(x => String(x.id) === id);
      // 07/12/2026: la causa descartada por una verificación no eficaz no
      // tiene botones (queda como historia).
      if (!fila.querySelector('[data-editar]')) return;
      fila.querySelectorAll('[data-estado]').forEach(b => b.addEventListener('click', async () => {
        const nuevo = idea.estado === b.getAttribute('data-estado') ? 'Idea' : b.getAttribute('data-estado');
        if (await enviar(`/api/snc/${d.id}/ideas/${id}`, 'PUT', { estado: nuevo })) recargarDetalle();
      }));
      fila.querySelector('[data-editar]').addEventListener('click', async () => {
        const t = prompt('Editar idea', idea.texto);
        if (t == null || !t.trim() || t.trim() === idea.texto) return;
        if (await enviar(`/api/snc/${d.id}/ideas/${id}`, 'PUT', { texto: t.trim() })) recargarDetalle();
      });
      fila.querySelector('[data-borrar]').addEventListener('click', async () => {
        if (!confirm(`¿Borrar la idea "${idea.texto}"${idea.soluciones.length ? ' y sus posibles soluciones' : ''}? Las acciones que ya salieron de ella se conservan.`)) return;
        if (await enviar(`/api/snc/${d.id}/ideas/${id}`, 'DELETE')) recargarDetalle();
      });
    });
    $('cGuardarProblema').addEventListener('click', async () => {
      if (await enviar(`/api/snc/${d.id}/analisis`, 'PUT', { problema: $('cProblema').value.trim() })) { toast('Problema guardado', 'ok'); recargarDetalle(); }
    });
  }

  // ------------------------------------------------------------ paso 3: soluciones y acciones
  function camposAccionHtml(a, prefijo) {
    return `
      <label class="sn-campo">Tipo<select data-${prefijo}="tipo">${cat.tiposAccion.filter(t => t !== 'Contención' || a.tipo === t).map(t => `<option ${a.tipo === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="sn-campo">Responsable<input data-${prefijo}="responsable" maxlength="200" value="${esc(a.responsable || '')}"></label>
      <label class="sn-campo">Área<input data-${prefijo}="area_nombre" maxlength="200" list="snListaAreas" value="${esc(a.area_nombre || '')}"></label>
      <label class="sn-campo">Fecha compromiso<input data-${prefijo}="fecha_compromiso" type="date" value="${esc(a.fecha_compromiso || '')}"></label>`;
  }

  function leerCampos(raiz, prefijo) {
    const o = {};
    raiz.querySelectorAll(`[data-${prefijo}]`).forEach(el => { o[el.getAttribute(`data-${prefijo}`)] = el.value; });
    return o;
  }

  function pasoAcciones() {
    const d = detalle;
    const puede = d.puedeAportar;
    const orden = { Raiz: 0, Probable: 1, Idea: 2, Descartada: 3 };
    const ideas = d.ideas.filter(i => i.estado !== 'Descartada' || i.soluciones.length).sort((a, b) => (orden[a.estado] - orden[b.estado]) || (a.id - b.id));
    // 30/11/2026 (pedido por Julio): solo las soluciones de la causa raíz
    // pasan al plan de acción; ya no hay "acción directa".
    const hayRaiz = d.ideas.some(i => i.estado === 'Raiz');
    $('dPaso').innerHTML = `
      <datalist id="snListaAreas">${cat.areas.map(a => `<option value="${esc(a.nombre)}">`).join('')}</datalist>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-lightbulb"></i><h3>Posibles soluciones por causa</h3></div>
        <div class="sn-sec-cuerpo">
          ${ideas.length ? '' : '<p class="sn-item-sub">Primero agrega ideas en el paso 2 (Causas).</p>'}
          ${ideas.length && !hayRaiz ? '<p class="sn-aviso-raiz"><i class="fa-solid fa-circle-info"></i> Marca la causa raíz en el paso 2 (Causas). Solo las soluciones de la causa raíz pasan al plan de acción.</p>' : ''}
          ${ideas.map(i => `
            <div class="sn-sol-grupo" data-idea="${i.id}">
              <div class="sn-sol-cab">${i.estado === 'Raiz' ? '<i class="fa-solid fa-star" style="color:var(--sn-naranja)"></i>' : ''}<span>${esc(i.texto)}</span> <small class="sn-item-sub">${esc(nombreRama(i.rama))} · ${TEXTO_ESTADO_IDEA[i.estado]}</small></div>
              ${i.soluciones.map(s => `<div class="sn-sol" data-sol="${s.id}"><span>${esc(s.texto)}</span>
                ${s.accion_id ? '<span class="sn-chip e-Cerrada" style="flex:0 0 auto;min-width:0;">En plan de acción</span>' : (puede ? `${i.estado === 'Raiz' ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-pasar>Pasar a acción <i class="fa-solid fa-arrow-right"></i></button>' : ''}<button type="button" class="sn-btn-icono" data-borrar-sol aria-label="Borrar solución"><i class="fa-solid fa-trash"></i></button>` : '')}
                <div class="sn-grid sn-g4" data-form-pasar style="display:none;width:100%;">${camposAccionHtml({ tipo: 'Correctiva' }, 'p')}
                  <div class="sn-acciones-pie" style="grid-column:1/-1;"><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-pri sn-btn-mini" data-confirmar-pasar><i class="fa-solid fa-check"></i> Agregar al plan</button></div></div>
              </div>`).join('')}
              ${puede ? `<div class="sn-sol-nueva"><input maxlength="500" placeholder="Escribe una posible solución y presiona Enter" data-nueva-sol><button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-agregar-sol><i class="fa-solid fa-plus"></i> Agregar</button></div>` : ''}
            </div>`).join('')}
        </div></section>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-list-check"></i><h3>Plan de acción</h3><span class="sn-item-sub">${d.acciones.filter(a => a.estado === 'Cerrada').length} de ${d.acciones.length} realizadas</span></div>
        <div class="sn-sec-cuerpo">
          ${d.acciones.map(a => `
            <div class="sn-accion ${a.estado}" data-accion="${a.id}">
              <div class="sn-accion-cab"><b>${esc(a.texto)}</b><span class="sn-chip ${a.estado === 'Cerrada' ? 'e-Cerrada' : a.estado === 'En_curso' ? 'e-Acciones' : 'e-Abierta'}">${TEXTO_ESTADO_ACCION[a.estado]}</span>${a.verif_resultado === 'Si' ? '<span class="sn-chip e-Cerrada"><i class="fa-solid fa-circle-check"></i> Eficaz</span>' : a.verif_resultado === 'No' ? '<span class="sn-chip sn-chip-noeficaz"><i class="fa-solid fa-circle-xmark"></i> No eficaz</span>' : a.por_verificar ? `<span class="sn-chip seg-proxima"><i class="fa-solid fa-calendar-day"></i> Por verificar ${fechaCorta(a.verif_programada)}</span>` : ''}
                ${puede ? '<button type="button" class="sn-btn-icono" data-borrar-acc aria-label="Borrar acción"><i class="fa-solid fa-trash"></i></button>' : ''}</div>
              <div class="sn-grid sn-g4">${camposAccionHtml(a, 'a')}</div>
              <div class="sn-grid" style="grid-template-columns:200px minmax(0,1fr);margin-top:8px;">
                <label class="sn-campo">Estado<select data-a="estado">${cat.estadosAccion.map(e => `<option value="${e}" ${a.estado === e ? 'selected' : ''}>${TEXTO_ESTADO_ACCION[e]}</option>`).join('')}</select></label>
                <label class="sn-campo">¿Qué se hizo para evitar?<textarea data-a="que_se_hizo" maxlength="2000" placeholder="Obligatorio para cerrar la acción">${esc(a.que_se_hizo || '')}</textarea></label>
              </div>
              ${puede ? '<div class="sn-acciones-pie" style="margin-top:8px;"><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-pri sn-btn-mini" data-guardar-acc><i class="fa-solid fa-floppy-disk"></i> Guardar acción</button></div>' : ''}
            </div>`).join('') || '<p class="sn-item-sub">Sin acciones. Escribe posibles soluciones para la causa raíz y pásalas al plan con "Pasar a acción". La contención inmediata se anota en el registro (paso 1).</p>'}
        </div></section>`;

    if (!puede) { $('dPaso').querySelectorAll('input, select, textarea').forEach(el => { el.disabled = true; }); return; }

    $('dPaso').querySelectorAll('.sn-sol-grupo').forEach(g => {
      const ideaId = g.getAttribute('data-idea');
      const input = g.querySelector('[data-nueva-sol]');
      const agregar = async () => {
        const texto = input.value.trim();
        if (!texto) return;
        if (await enviar(`/api/snc/${d.id}/ideas/${ideaId}/soluciones`, 'POST', { texto })) {
          await recargarDetalle();
          const n = document.querySelector(`.sn-sol-grupo[data-idea="${ideaId}"] [data-nueva-sol]`);
          if (n) n.focus();
        }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } });
      g.querySelector('[data-agregar-sol]').addEventListener('click', agregar);
      g.querySelectorAll('.sn-sol').forEach(fila => {
        const solId = fila.getAttribute('data-sol');
        const pasar = fila.querySelector('[data-pasar]');
        if (pasar) pasar.addEventListener('click', () => { const f = fila.querySelector('[data-form-pasar]'); f.style.display = f.style.display === 'none' ? 'grid' : 'none'; });
        const conf = fila.querySelector('[data-confirmar-pasar]');
        if (conf) conf.addEventListener('click', async () => {
          if (await enviar(`/api/snc/${d.id}/soluciones/${solId}/accion`, 'POST', leerCampos(fila, 'p'))) { toast('Agregada al plan de acción', 'ok'); recargarDetalle(); }
        });
        const borrar = fila.querySelector('[data-borrar-sol]');
        if (borrar) borrar.addEventListener('click', async () => { if (confirm('¿Borrar esta posible solución?') && await enviar(`/api/snc/${d.id}/soluciones/${solId}`, 'DELETE')) recargarDetalle(); });
      });
    });

    $('dPaso').querySelectorAll('.sn-accion[data-accion]').forEach(c => {
      const id = c.getAttribute('data-accion');
      c.querySelector('[data-guardar-acc]').addEventListener('click', async () => {
        const r = await enviar(`/api/snc/${d.id}/acciones/${id}`, 'PUT', leerCampos(c, 'a'));
        if (r) { toast(r.programada ? `Acción guardada · verificar su eficacia el ${fechaCorta(r.programada)}` : 'Acción guardada', 'ok'); recargarDetalle(); }
      });
      c.querySelector('[data-borrar-acc]').addEventListener('click', async () => {
        if (confirm('¿Borrar esta acción del plan?') && await enviar(`/api/snc/${d.id}/acciones/${id}`, 'DELETE')) recargarDetalle();
      });
    });
  }

  // ------------------------------------------------------------ paso 2 (proveedor): reclamo
  // 09/12/2026 (MIGRACIÓN #91): 1) enviar el reclamo (PDF para el proveedor)
  // y marcarlo como enviado con su fecha límite; 2) registrar la respuesta
  // del proveedor (causa, acción, fecha y documento); 3) verificar si su
  // acción fue eficaz. Si no lo fue, se le pide otra respuesta.
  function hoyTexto() { const x = new Date(); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }
  function sumarDiasTexto(f, n) { const [a, m, dd] = f.split('-').map(Number); const x = new Date(a, m - 1, dd + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }

  function pasoReclamo() {
    const d = detalle;
    const r = d.reclamo || { estado: 'Por enviar' };
    const editable = d.puedeAportar && !d.cerrado;
    const dias = cat.diasRespuestaProveedor || 15;
    const hoy = hoyTexto();
    const faltan = d.faltantes_registro || [];
    const respuestas = d.respuestas || []; // la más reciente primero
    const ultima = respuestas[0] || null;

    // ---- 1. Envío
    let envio;
    if (!d.reclamo_enviado) {
      envio = `
        <p class="sn-item-sub">Descarga el <b>PDF para el proveedor</b>, envíaselo (correo o WhatsApp) y marca aquí que lo enviaste. Desde ese día corre el plazo para que responda.</p>
        ${faltan.length ? `<p class="sn-aviso-raiz sn-aviso-falta"><i class="fa-solid fa-pen-to-square"></i> Antes de enviarlo completa el registro: falta ${esc(faltan.join(', '))}.</p>` : ''}
        <div class="sn-grid sn-g3 sn-reclamo-envio">
          <label class="sn-campo">Fecha de envío<input id="rcFecha" type="date" value="${hoy}" ${editable ? '' : 'disabled'}></label>
          <label class="sn-campo">Responder a más tardar<input id="rcLimite" type="date" value="${sumarDiasTexto(hoy, dias)}" ${editable ? '' : 'disabled'}><small>Por defecto ${dias} días</small></label>
          <div class="sn-campo sn-campo-botones"><span>&nbsp;</span><div class="sn-botones-fila">
            <button type="button" class="sn-btn sn-btn-sec" id="rcPdf"><i class="fa-solid fa-file-export"></i> PDF para el proveedor</button>
            ${editable ? `<button type="button" class="sn-btn sn-btn-pri" id="rcEnviar" ${faltan.length ? 'disabled title="Completa el registro"' : ''}><i class="fa-solid fa-paper-plane"></i> Marcar como enviado</button>` : ''}
          </div></div>
        </div>`;
    } else {
      const venc = r.estado === 'Esperando respuesta' && r.dias != null
        ? (r.dias < 0 ? `<span class="sn-chip seg-vencida"><i class="fa-solid fa-calendar-xmark"></i> Vencido hace ${-r.dias} día(s)</span>` : r.dias <= 3 ? `<span class="sn-chip seg-proxima"><i class="fa-solid fa-calendar-day"></i> ${r.dias === 0 ? 'Vence hoy' : `Faltan ${r.dias} día(s)`}</span>` : `<span class="sn-chip e-Abierta">Faltan ${r.dias} día(s)</span>`)
        : '';
      envio = `
        <div class="sn-datos">
          <div class="sn-dato-caja"><span>Enviado</span><b>${fechaCorta(d.reclamo_enviado)}${d.reclamo_enviado_por ? ' · ' + esc(d.reclamo_enviado_por) : ''}</b></div>
          <div class="sn-dato-caja"><span>Fecha límite de respuesta</span><b>${fechaCorta(r.limite || d.reclamo_limite)}</b></div>
          <div class="sn-dato-caja"><span>Estado del reclamo</span><b>${esc(r.estado)}</b></div>
        </div>
        <div class="sn-reclamo-linea">${venc}
          ${editable && r.estado === 'Esperando respuesta' ? `<label class="sn-campo sn-campo-linea">Cambiar fecha límite<input id="rcNuevoLimite" type="date" value="${esc(r.limite || '')}"></label><button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="rcGuardarLimite"><i class="fa-solid fa-floppy-disk"></i> Guardar fecha</button>` : ''}
          <span class="sn-espacio"></span>
          <button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="rcPdf"><i class="fa-solid fa-file-export"></i> PDF para el proveedor</button>
          ${editable && !respuestas.length ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="rcDeshacer"><i class="fa-solid fa-rotate-left"></i> Deshacer envío</button>' : ''}
        </div>`;
    }

    // ---- 2. Respuestas (historial) y verificación de la última
    const respuestaHtml = (x, n) => {
      const esUltima = ultima && x.id === ultima.id;
      const verif = x.verif_eficaz
        ? `<p class="sn-verif-res ${x.verif_eficaz === 'Si' ? 'ok' : 'no'}">${x.verif_eficaz === 'Si' ? '<i class="fa-solid fa-circle-check"></i> Eficaz' : '<i class="fa-solid fa-circle-xmark"></i> No eficaz'} · verificada el ${fechaCorta(x.verif_fecha)} · ${esc(x.verif_usuario_nombre || '')}</p><div class="sn-item-sub">${esc(x.verif_resultado || '')}</div>`
        : (esUltima && editable ? `
          <div class="sn-verif-nueva" data-verif="${x.id}">
            <div class="sn-grid" style="grid-template-columns:200px minmax(0,1fr);">
              <label class="sn-campo">Fecha de verificación<input data-vfecha type="date" value="${hoy}"></label>
              <div class="sn-campo">¿La acción del proveedor fue eficaz? (no se repitió en las siguientes entregas)<div class="sn-sino" data-veficaz><button type="button" class="no" data-v="Si">Sí</button><button type="button" class="si" data-v="No">No</button></div></div>
            </div>
            <label class="sn-campo" style="margin-top:10px;">Qué se revisó y qué se encontró<textarea data-vresultado maxlength="2000" placeholder="Obligatorio. Ej: se revisaron las 2 entregas siguientes y no se repitió el defecto"></textarea></label>
            <div class="sn-acciones-pie" style="margin-top:10px;"><span class="sn-item-sub">Si sale <b>No</b>, se le pide al proveedor una nueva respuesta (nuevo plazo de ${dias} días).</span><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-pri" data-vguardar><i class="fa-solid fa-floppy-disk"></i> Guardar verificación</button></div>
          </div>` : '<p class="sn-item-sub">Verificación pendiente.</p>');
      return `
        <li class="${x.verif_eficaz === 'Si' ? 'ok' : x.verif_eficaz === 'No' ? 'no' : 'pendiente'}" data-respuesta="${x.id}">
          <div class="sn-verif-cab"><b>Respuesta ${respuestas.length - n}</b><span class="sn-item-sub">Recibida el ${fechaCorta(x.fecha_respuesta)} · registró ${esc(x.registrado_por_nombre || '—')}</span>
            ${editable && !x.verif_eficaz ? '<button type="button" class="sn-btn-icono" data-quitar-resp aria-label="Quitar respuesta" title="Quitar respuesta"><i class="fa-solid fa-xmark"></i></button>' : ''}</div>
          <div class="sn-verif-causa"><i class="fa-solid fa-star"></i> Causa: <b>${esc(x.causa)}</b></div>
          <div class="sn-verif-causa"><i class="fa-solid fa-list-check"></i> Acción: <b>${esc(x.accion)}</b>${x.fecha_accion ? ` <span class="sn-item-sub">· implementada el ${fechaCorta(x.fecha_accion)}</span>` : ''}</div>
          ${x.tiene_archivo ? `<div><button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-doc="${x.id}"><i class="fa-solid fa-paperclip"></i> ${esc(x.nombre_original || 'Documento del proveedor')}</button></div>` : ''}
          ${verif}
        </li>`;
    };

    const puedeResponder = editable && d.reclamo_enviado && r.estado === 'Esperando respuesta';
    const formResp = puedeResponder ? `
      <div class="sn-card sn-resp-nueva">
        <h4 class="sn-subtitulo">${respuestas.length ? 'Nueva respuesta del proveedor' : 'Registrar la respuesta del proveedor'}</h4>
        <div class="sn-grid sn-g2">
          <label class="sn-campo">Fecha en que respondió<input id="rsFecha" type="date" value="${hoy}"></label>
          <label class="sn-campo">Fecha en que implementa la acción<input id="rsFechaAccion" type="date"><small>Opcional</small></label>
        </div>
        <label class="sn-campo" style="margin-top:10px;"><span>Causa que encontró el proveedor <em>*</em></span><textarea id="rsCausa" maxlength="2000" placeholder="Copia o resume lo que respondió"></textarea></label>
        <label class="sn-campo" style="margin-top:10px;"><span>Acción correctiva del proveedor <em>*</em></span><textarea id="rsAccion" maxlength="2000"></textarea></label>
        <div class="sn-acciones-pie" style="margin-top:10px;">
          <button type="button" class="sn-btn sn-btn-sec" id="rsAdjuntar"><i class="fa-solid fa-paperclip"></i> Adjuntar documento (PDF o foto)</button>
          <span class="sn-item-sub" id="rsArchivoNombre"></span>
          <span class="sn-espacio"></span>
          <button type="button" class="sn-btn sn-btn-pri" id="rsGuardar"><i class="fa-solid fa-floppy-disk"></i> Guardar respuesta</button>
        </div>
        <input type="file" id="rsArchivo" accept="application/pdf,image/*" style="display:none;">
      </div>` : '';

    const ayuda = {
      'Por enviar': '',
      'Esperando respuesta': respuestas.length ? 'La última acción del proveedor no fue eficaz: se espera una nueva respuesta.' : 'Esperando la respuesta del proveedor.',
      'Por verificar': 'Verifica con las siguientes entregas si la acción del proveedor funcionó.',
      Eficaz: 'La acción del proveedor fue eficaz. Falta la firma de Calidad para cerrar (paso 3).',
    }[r.estado] || '';

    $('dPaso').innerHTML = `
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-paper-plane"></i><h3>1. Envío del reclamo</h3></div>
        <div class="sn-sec-cuerpo">${envio}</div></section>
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-reply"></i><h3>2. Respuesta del proveedor y verificación</h3></div>
        <div class="sn-sec-cuerpo">
          ${ayuda && d.reclamo_enviado ? `<p class="sn-aviso-raiz"><i class="fa-solid fa-circle-info"></i> ${ayuda}</p>` : ''}
          ${!d.reclamo_enviado ? '<p class="sn-item-sub">La respuesta se registra después de enviar el reclamo.</p>' : ''}
          ${formResp}
          ${respuestas.length ? `<ol class="sn-verif-hist sn-resp-hist">${respuestas.map(respuestaHtml).join('')}</ol>` : (d.reclamo_enviado ? '<p class="sn-item-sub">Sin respuestas todavía.</p>' : '')}
        </div></section>`;

    cargarImagenes($('dPaso'));
    $('rcPdf').addEventListener('click', () => verPdf(null, 'proveedor'));
    $('dPaso').querySelectorAll('[data-doc]').forEach(b => b.addEventListener('click', () => abrirDocumento(b.getAttribute('data-doc'))));
    if (!editable) return;

    if ($('rcEnviar')) $('rcEnviar').addEventListener('click', async () => {
      const fecha = $('rcFecha').value, limite = $('rcLimite').value;
      if (!fecha || !limite) { toast('Pon la fecha de envío y la fecha límite', 'error'); return; }
      if (limite < fecha) { toast('La fecha límite no puede ser antes del envío', 'error'); return; }
      if (!confirm(`¿Marcar el reclamo como enviado a ${d.proveedor} el ${fechaCorta(fecha)}? Debe responder a más tardar el ${fechaCorta(limite)}.`)) return;
      if (await enviar(`/api/snc/${d.id}/reclamo/enviar`, 'POST', { fecha, limite })) { toast('Reclamo marcado como enviado', 'ok'); recargarDetalle(); }
    });
    if ($('rcGuardarLimite')) $('rcGuardarLimite').addEventListener('click', async () => {
      const limite = $('rcNuevoLimite').value;
      if (!limite) { toast('Elige la fecha límite', 'error'); return; }
      if (await enviar(`/api/snc/${d.id}/reclamo/limite`, 'PUT', { limite })) { toast('Fecha límite cambiada', 'ok'); recargarDetalle(); }
    });
    if ($('rcDeshacer')) $('rcDeshacer').addEventListener('click', async () => {
      if (!confirm('¿Deshacer el envío del reclamo? Vuelve a quedar "Por enviar".')) return;
      if (await enviar(`/api/snc/${d.id}/reclamo/enviar`, 'DELETE')) { toast('Envío deshecho', 'ok'); recargarDetalle(); }
    });

    let archivo = null;
    if ($('rsAdjuntar')) {
      $('rsAdjuntar').addEventListener('click', () => { $('rsArchivo').value = ''; $('rsArchivo').click(); });
      $('rsArchivo').addEventListener('change', () => {
        archivo = $('rsArchivo').files[0] || null;
        $('rsArchivoNombre').innerHTML = archivo ? `<i class="fa-solid fa-file"></i> ${esc(archivo.name)} <button type="button" class="sn-btn-icono" id="rsQuitarArchivo" aria-label="Quitar documento"><i class="fa-solid fa-xmark"></i></button>` : '';
        if ($('rsQuitarArchivo')) $('rsQuitarArchivo').addEventListener('click', () => { archivo = null; $('rsArchivoNombre').innerHTML = ''; });
      });
      $('rsGuardar').addEventListener('click', async () => {
        const causa = $('rsCausa').value.trim(), accion = $('rsAccion').value.trim();
        if (!causa) { toast('Escribe la causa que encontró el proveedor', 'error'); $('rsCausa').focus(); return; }
        if (!accion) { toast('Escribe la acción del proveedor', 'error'); $('rsAccion').focus(); return; }
        const fd = new FormData();
        fd.append('fecha_respuesta', $('rsFecha').value);
        fd.append('fecha_accion', $('rsFechaAccion').value);
        fd.append('causa', causa);
        fd.append('accion', accion);
        if (archivo) fd.append('archivo', archivo);
        const b = $('rsGuardar');
        b.disabled = true;
        try {
          const res = await fetch(`/api/snc/${d.id}/reclamo/respuestas`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token }, body: fd });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) { toast(data.error || 'No se pudo guardar la respuesta', 'error'); return; }
          toast('Respuesta del proveedor guardada', 'ok');
          recargarDetalle();
        } finally { if (b.isConnected) b.disabled = false; }
      });
    }

    $('dPaso').querySelectorAll('[data-quitar-resp]').forEach(b => b.addEventListener('click', async () => {
      const id = b.closest('[data-respuesta]').getAttribute('data-respuesta');
      if (confirm('¿Quitar esta respuesta del proveedor?') && await enviar(`/api/snc/${d.id}/reclamo/respuestas/${id}`, 'DELETE')) { toast('Respuesta quitada', 'ok'); recargarDetalle(); }
    }));

    const cajaV = $('dPaso').querySelector('[data-verif]');
    if (cajaV) {
      const q = (sel) => cajaV.querySelector(sel);
      let eficaz = '';
      q('[data-veficaz]').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; eficaz = b.getAttribute('data-v'); q('[data-veficaz]').querySelectorAll('button').forEach(x => x.classList.toggle('activo', x === b)); });
      q('[data-vguardar]').addEventListener('click', async () => {
        if (!eficaz) { toast('Indica si la acción del proveedor fue eficaz (Sí o No)', 'error'); return; }
        const resultado = q('[data-vresultado]').value.trim();
        if (!resultado) { toast('Escribe qué se revisó y qué se encontró', 'error'); return; }
        if (eficaz === 'No' && !confirm('La acción del proveedor queda como NO eficaz y se le pide una nueva respuesta. ¿Guardar?')) return;
        const rv = await enviar(`/api/snc/${d.id}/reclamo/respuestas/${cajaV.getAttribute('data-verif')}/verificacion`, 'PUT', { fecha: q('[data-vfecha]').value, resultado, eficaz });
        if (rv) { toast(rv.eficaz === 'Si' ? 'Verificación guardada: eficaz' : `No eficaz: el proveedor debe responder otra vez antes del ${fechaCorta(rv.limite)}`, rv.eficaz === 'Si' ? 'ok' : 'error'); recargarDetalle(); }
      });
    }
  }

  async function abrirDocumento(rid) {
    const ventana = window.open('', '_blank');
    try {
      const res = await fetch(`/api/snc/${detalle.id}/reclamo/respuestas/${rid}/archivo`, { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      if (ventana) ventana.location.href = url;
    } catch (e) {
      if (ventana) ventana.close();
      toast('No se pudo abrir el documento', 'error');
    }
  }

  // ------------------------------------------------------------ paso 4: verificación y firmas
  function pasoCierre() {
    const d = detalle;
    const puede = d.puedeAportar;
    const requisitos = esProv(d) ? [
      ['Registro completo', !(d.faltantes_registro && d.faltantes_registro.length)],
      ['Reclamo enviado', !!d.reclamo_enviado],
      ['Respuesta del proveedor', (d.respuestas || []).length > 0],
      ['Respuesta eficaz', !!(d.reclamo && d.reclamo.estado === 'Eficaz')],
      ['Firma de Calidad', d.firmas.some(f => f.rol === 'Calidad')],
    ] : [
      ['Registro completo', !(d.faltantes_registro && d.faltantes_registro.length)],
      ['Causa raíz marcada', d.ideas.some(i => i.estado === 'Raiz')],
      ['Al menos una acción', d.acciones.length > 0],
      ['Ninguna acción pendiente', d.acciones.length > 0 && d.acciones.every(a => a.estado === 'Cerrada')],
      ['Al menos una acción eficaz', !!d.hay_eficaz_para_cerrar],
      ['Firma de Calidad', d.firmas.some(f => f.rol === 'Calidad')],
    ];
    // 07/12/2026 (pedido por Julio, MIGRACIÓN #84): la eficacia se verifica
    // POR ACCIÓN. Cada acción realizada tiene su fecha para verificar (su
    // compromiso + 30 días, o puesta a mano) y su propia verificación Sí/No.
    // Si sale "No", la causa raíz sigue igual: se agrega otra acción.
    const hoy = (() => { const x = new Date(); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; })();
    const editable = puede && !d.cerrado;
    const diasVerif = cat.diasVerificacion || 30;
    const chipEstadoAccion = (a) => `<span class="sn-chip ${a.estado === 'Cerrada' ? 'e-Cerrada' : a.estado === 'En_curso' ? 'e-Acciones' : 'e-Abierta'}">${esc(TEXTO_ESTADO_ACCION[a.estado] || a.estado)}</span>`;
    const avisoDias = (a) => a.verif_dias == null ? ''
      : a.verif_dias < 0 ? `<span class="sn-chip seg-vencida"><i class="fa-solid fa-calendar-xmark"></i> Vencida hace ${-a.verif_dias} día(s)</span>`
      : a.verif_dias <= 7 ? `<span class="sn-chip seg-proxima"><i class="fa-solid fa-calendar-day"></i> ${a.verif_dias === 0 ? 'Es hoy' : `Faltan ${a.verif_dias} día(s)`}</span>` : '';
    const verifAccionHtml = (a) => {
      let cuerpo;
      let clase = '';
      if (a.estado !== 'Cerrada') {
        cuerpo = `<p class="sn-item-sub">Se verifica cuando esté realizada${a.fecha_compromiso ? ` · compromiso ${fechaCorta(a.fecha_compromiso)}` : ''}.</p>`;
      } else if (a.verif_resultado) {
        clase = a.verif_resultado === 'Si' ? 'ok' : 'no';
        cuerpo = `<p class="sn-verif-res ${clase}">${a.verif_resultado === 'Si' ? '<i class="fa-solid fa-circle-check"></i> Eficaz' : '<i class="fa-solid fa-circle-xmark"></i> No eficaz'} · verificada el ${fechaCorta(a.verif_fecha)}${a.verif_general ? ' <span class="sn-item-sub">(verificación general anterior)</span>' : ''}</p>`;
      } else {
        clase = 'pendiente';
        const manual = !!a.verif_programada_manual;
        cuerpo = `
          <div class="sn-programada">
            ${editable ? `<label class="sn-campo">Fecha para verificar<input data-prog type="date" value="${esc(a.verif_programada || '')}"></label>
              <button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-guardar-prog><i class="fa-solid fa-floppy-disk"></i> Cambiar fecha</button>
              ${manual ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" data-recalcular><i class="fa-solid fa-rotate"></i> Volver a calcular</button>' : ''}`
              : `<b class="sn-prog-titulo">Fecha para verificar: ${fechaCorta(a.verif_programada)}</b>`}
            ${avisoDias(a)}
            <span class="sn-item-sub">${manual ? 'Fecha puesta a mano.' : `Calculada: ${a.fecha_compromiso ? 'fecha de compromiso' : 'día en que se realizó'} + ${diasVerif} días.`}</span>
          </div>
          ${editable ? `<div class="sn-verif-nueva">
            <div class="sn-grid" style="grid-template-columns:200px minmax(0,1fr);">
              <label class="sn-campo">Fecha de verificación<input data-vfecha type="date" value="${hoy}"></label>
              <div class="sn-campo">¿La acción fue eficaz? (no se repitió el problema)<div class="sn-sino" data-veficaz><button type="button" class="no" data-v="Si">Sí</button><button type="button" class="si" data-v="No">No</button></div></div>
            </div>
            <label class="sn-campo" style="margin-top:10px;">Qué se revisó y qué se encontró<textarea data-vresultado maxlength="2000" placeholder="Obligatorio. Ej: se revisaron 3 lotes y no se repitió el defecto"></textarea></label>
            <div class="sn-acciones-pie" style="margin-top:10px;"><span class="sn-item-sub">Si sale <b>No</b>, la causa raíz sigue igual y hay que agregar otra acción en el paso 3.</span><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-pri" data-vguardar><i class="fa-solid fa-floppy-disk"></i> Guardar verificación</button></div>
          </div>` : ''}`;
      }
      return `<div class="sn-verif-accion ${clase}" data-accion="${a.id}">
        <div class="sn-verif-accion-cab"><b>${esc(a.texto)}</b><span class="sn-item-sub">${esc(a.tipo || '')}${a.responsable ? ' · ' + esc(a.responsable) : ''}</span>${chipEstadoAccion(a)}</div>
        ${cuerpo}
      </div>`;
    };
    const ningunaEficaz = d.acciones.length > 0 && d.acciones.every(a => a.estado === 'Cerrada' && a.verif_resultado === 'No');
    const avisoGeneral = !d.acciones.length
      ? 'Pasa las soluciones de la causa raíz al plan de acción (paso 3). Cada acción se verifica cuando esté realizada.'
      : ningunaEficaz ? 'Ninguna acción fue eficaz: agrega otra acción a la causa raíz en el paso 3. La causa raíz sigue siendo la misma.' : '';
    const seccionVerif = esProv(d)
      ? '<p class="sn-aviso-raiz"><i class="fa-solid fa-circle-info"></i> En un reclamo, la verificación de eficacia se hace sobre la respuesta del proveedor (paso 2, Reclamo al proveedor).</p>'
      : `
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-magnifying-glass-chart"></i><h3>Verificación de eficacia por acción</h3></div>
        <div class="sn-sec-cuerpo">
          ${avisoGeneral ? `<p class="sn-aviso-raiz"><i class="fa-solid fa-circle-info"></i> ${avisoGeneral}</p>` : ''}
          <div class="sn-verif-acciones">${d.acciones.map(verifAccionHtml).join('')}</div>
          <h4 class="sn-subtitulo">Historial de verificaciones</h4>
          ${d.verificaciones.length ? `<ol class="sn-verif-hist">${d.verificaciones.map(v => `
            <li class="${v.eficaz === 'Si' ? 'ok' : 'no'}">
              <div class="sn-verif-cab"><b>${v.eficaz === 'Si' ? '<i class="fa-solid fa-circle-check"></i> Eficaz' : '<i class="fa-solid fa-circle-xmark"></i> No eficaz'}</b>
                <span class="sn-item-sub">Verificada el ${fechaCorta(v.fecha)} · registró ${esc(v.usuario_nombre || '—')} · ${fechaHora(v.creado_en)}</span></div>
              <div class="sn-verif-causa"><i class="fa-solid fa-list-check"></i> ${v.accion_texto ? `Acción: <b>${esc(v.accion_texto)}</b>` : '<b>Verificación general</b> <span class="sn-item-sub">(de todo el plan, antes de verificar por acción)</span>'}</div>
              ${v.causa_texto ? `<div class="sn-verif-causa"><i class="fa-solid fa-star"></i> Causa: <b>${esc(v.causa_texto)}</b></div>` : ''}
              <div>${esc(v.resultado || '—')}</div>
            </li>`).join('')}</ol>` : '<p class="sn-item-sub">Sin verificaciones todavía.</p>'}
        </div></section>`;
    $('dPaso').innerHTML = seccionVerif + `
      <section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-signature"></i><h3>Firmas</h3>${puede ? '<button type="button" class="sn-btn sn-btn-sec sn-btn-mini" id="fAgregarFirma"><i class="fa-solid fa-plus"></i> Agregar firma</button>' : ''}</div>
        <div class="sn-sec-cuerpo"><div class="sn-firmas">${d.firmas.map(f => `<div class="sn-firma" data-firma="${f.id}"><img data-src="/api/snc/${d.id}/firmas/${f.id}" alt="Firma de ${esc(f.nombre)}"><b>${esc(f.nombre)}</b><small>${esc(f.rol)}${f.cargo ? ' · ' + esc(f.cargo) : ''}<br>${fechaHora(f.firmado_en)}</small>${puede ? '<button type="button" class="sn-btn-icono" data-quitar-firma aria-label="Quitar firma"><i class="fa-solid fa-xmark"></i></button>' : ''}</div>`).join('') || '<p class="sn-item-sub">Sin firmas todavía. Calidad y los implicados firman con el dedo.</p>'}</div></div></section>
      ${!d.cerrado ? `<section class="sn-card sn-sec"><div class="sn-sec-cab"><i class="fa-solid fa-lock"></i><h3>Cerrar la SNC</h3></div>
        <div class="sn-sec-cuerpo">
          <div class="sn-datos">${requisitos.map(([t, ok]) => `<div class="sn-dato-caja"><span>${t}</span><b style="color:${ok ? 'var(--sn-verde)' : 'var(--sn-rojo)'}"><i class="fa-solid ${ok ? 'fa-circle-check' : 'fa-circle-xmark'}"></i> ${ok ? 'Listo' : 'Falta'}</b></div>`).join('')}</div>
          ${puede ? `<div class="sn-acciones-pie" style="margin-top:10px;"><span class="sn-espacio"></span><button type="button" class="sn-btn sn-btn-ok" id="vCerrar" ${requisitos.every(r => r[1]) ? '' : 'disabled title="Completa lo que falta"'}><i class="fa-solid fa-lock"></i> Cerrar SNC y guardar PDF</button></div>` : ''}
        </div></section>` : ''}`;
    cargarImagenes($('dPaso'));
    if (!puede) { $('dPaso').querySelectorAll('input, textarea, .sn-sino button').forEach(el => { el.disabled = true; }); return; }
    $('dPaso').querySelectorAll('.sn-verif-accion').forEach(caja => {
      const aid = caja.getAttribute('data-accion');
      const accion = d.acciones.find(x => String(x.id) === aid);
      const q = (sel) => caja.querySelector(sel);
      if (q('[data-recalcular]')) q('[data-recalcular]').addEventListener('click', async () => {
        if (await enviar(`/api/snc/${d.id}/acciones/${aid}/verificacion-programada`, 'PUT', { fecha: '' })) { toast('La fecha vuelve a calcularse', 'ok'); recargarDetalle(); }
      });
      if (q('[data-guardar-prog]')) q('[data-guardar-prog]').addEventListener('click', async () => {
        if (await enviar(`/api/snc/${d.id}/acciones/${aid}/verificacion-programada`, 'PUT', { fecha: q('[data-prog]').value })) { toast('Fecha para verificar cambiada', 'ok'); recargarDetalle(); }
      });
      let eficaz = '';
      if (q('[data-veficaz]')) q('[data-veficaz]').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; eficaz = b.getAttribute('data-v'); q('[data-veficaz]').querySelectorAll('button').forEach(x => x.classList.toggle('activo', x === b)); });
      if (q('[data-vguardar]')) q('[data-vguardar]').addEventListener('click', async () => {
        if (!eficaz) { toast('Indica si la acción fue eficaz (Sí o No)', 'error'); return; }
        if (eficaz === 'No' && !confirm(`La acción «${accion ? accion.texto : ''}» queda como NO eficaz. La causa raíz sigue igual: tendrás que agregar otra acción en el paso 3. ¿Guardar?`)) return;
        const r = await enviar(`/api/snc/${d.id}/verificacion`, 'PUT', { accion_id: Number(aid), fecha: q('[data-vfecha]').value, resultado: q('[data-vresultado]').value.trim(), eficaz });
        if (r) { toast(r.eficaz === 'No' ? (r.necesitaOtraAccion ? 'Acción no eficaz. Agrega otra acción a la causa raíz en el paso 3.' : 'Verificación guardada: acción no eficaz.') : 'Verificación guardada: acción eficaz', r.eficaz === 'No' ? 'error' : 'ok'); recargarDetalle(); }
      });
    });
    $('fAgregarFirma').addEventListener('click', abrirFirma);
    $('dPaso').querySelectorAll('[data-quitar-firma]').forEach(b => b.addEventListener('click', async () => {
      const id = b.closest('.sn-firma').getAttribute('data-firma');
      if (confirm('¿Quitar esta firma?') && await enviar(`/api/snc/${d.id}/firmas/${id}`, 'DELETE')) recargarDetalle();
    }));
    if ($('vCerrar')) $('vCerrar').addEventListener('click', async () => {
      if (!confirm(`¿Cerrar ${d.consecutivo}? Se guarda el PDF en la carpeta de formatos y después solo gestión la puede reabrir.`)) return;
      // La ventana se abre aquí mismo (con el toque) para que el navegador
      // no la bloquee; el PDF se carga en ella cuando el servidor termina.
      const ventana = window.open('', '_blank');
      const r = await enviar(`/api/snc/${d.id}/cerrar`, 'POST');
      if (!r) { if (ventana) ventana.close(); return; }
      toast((r.carpeta && r.carpeta.ok ? `SNC cerrada. PDF guardado en la carpeta: ${r.carpeta.ruta}` : `SNC cerrada, pero el PDF no se guardó en la carpeta: ${(r.carpeta && r.carpeta.error) || ''} Usa "Guardar en carpeta" para reintentar.`) + textoWhatsapp(r.whatsapp), r.carpeta && r.carpeta.ok ? 'ok' : 'error');
      await recargarDetalle();
      await verPdf(ventana);
    });
  }

  // ------------------------------------------------------------ firma con el dedo
  let lienzoListo = false, trazo = false, hayTrazo = false;
  function abrirFirma() {
    $('snFirmaModal').style.display = 'flex';
    $('snFirmaNombre').value = '';
    $('snFirmaCargo').value = '';
    $('snFirmaRol').value = detalle.firmas.some(f => f.rol === 'Calidad') ? 'Implicado' : 'Calidad';
    if ($('snFirmaRol').value === 'Calidad' && usuarioActual) $('snFirmaNombre').value = usuarioActual.nombre || '';
    const c = $('snFirmaCanvas');
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    hayTrazo = false;
    if (lienzoListo) return;
    lienzoListo = true;
    const pos = (e) => { const r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height }; };
    c.addEventListener('pointerdown', (e) => { trazo = true; c.setPointerCapture(e.pointerId); const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); });
    c.addEventListener('pointermove', (e) => {
      if (!trazo) return;
      const p = pos(e);
      ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111B43';
      ctx.lineTo(p.x, p.y); ctx.stroke();
      hayTrazo = true;
    });
    const fin = () => { trazo = false; };
    c.addEventListener('pointerup', fin);
    c.addEventListener('pointercancel', fin);
    $('snFirmaBorrar').addEventListener('click', () => { ctx.clearRect(0, 0, c.width, c.height); hayTrazo = false; });
    $('snFirmaCancelar').addEventListener('click', () => { $('snFirmaModal').style.display = 'none'; });
    $('snFirmaGuardar').addEventListener('click', async () => {
      const nombre = $('snFirmaNombre').value.trim();
      if (!nombre) { toast('Escribe el nombre de quien firma', 'error'); return; }
      if (!hayTrazo) { toast('Falta la firma', 'error'); return; }
      const blob = await new Promise(ok => c.toBlob(ok, 'image/png'));
      const fd = new FormData();
      fd.append('firma', blob, 'firma.png');
      fd.append('rol', $('snFirmaRol').value);
      fd.append('nombre', nombre);
      fd.append('cargo', $('snFirmaCargo').value.trim());
      const b = $('snFirmaGuardar');
      b.disabled = true;
      try {
        const res = await fetch(`/api/snc/${detalle.id}/firmas`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token }, body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { toast(data.error || 'No se pudo guardar la firma', 'error'); return; }
        $('snFirmaModal').style.display = 'none';
        toast('Firma guardada', 'ok');
        recargarDetalle();
      } finally { b.disabled = false; }
    });
  }

  // ------------------------------------------------------------ visor
  async function abrirVisor(url, titulo) {
    $('snVisorTitulo').textContent = titulo || '';
    $('snVisorImg').src = '';
    $('snVisor').style.display = 'flex';
    try { $('snVisorImg').src = await imagenUrl(url); } catch (e) { toast('No se pudo abrir la foto', 'error'); }
  }

  // ------------------------------------------------------------ inicio
  async function iniciar() {
    const { res, data } = await api('/api/snc/catalogos');
    if (res.ok && data) cat = Object.assign(cat, data);
    $('snTabNueva').style.display = cat.puedeRegistrar ? '' : 'none';
    document.querySelectorAll('.sn-tabs .tab-btn').forEach(b => b.addEventListener('click', () => irA(b.getAttribute('data-vista'))));
    $('snVisorCerrar').addEventListener('click', () => { $('snVisor').style.display = 'none'; });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('snVisor').style.display !== 'none') $('snVisor').style.display = 'none';
      else if ($('snFirmaModal').style.display !== 'none') $('snFirmaModal').style.display = 'none';
    });
    window.addEventListener('beforeunload', (e) => {
      if (window.SalidaSegura && window.SalidaSegura.omitirAvisoNavegador()) return;
      if (form && form.sucio) { e.preventDefault(); e.returnValue = ''; }
    });
    const idUrl = Number(new URLSearchParams(location.search).get('id'));
    if (idUrl) { await abrirDetalle(idUrl, 'registro'); return; }
    // "Pasar a SNC" desde Novedades de planta (snc.html?novedad=ID).
    const novUrl = Number(new URLSearchParams(location.search).get('novedad'));
    if (novUrl && cat.puedeRegistrar) {
      const { res: rn, data: n } = await api('/api/novedades/' + novUrl);
      if (rn.ok && n && !n.snc_id) {
        vista = 'nueva';
        marcarPestana();
        renderFormulario(null, {
          desdeNovedad: n.id,
          area_id: String(n.area_id || ''),
          referencia: n.referencia || '',
          lote: n.lote || '',
          cantidad_producida: n.cantidad_producida || '',
          cantidad_no_conforme: n.cantidad_no_conforme || '',
          defecto_codigo: n.defecto_codigo || '',
          // 18/12/2026 (Julio): la descripción de la novedad va a "Descripción
          // del problema" (antes caía en Defecto, cortada a 300 caracteres),
          // con "Qué se hizo de inmediato" al final si lo tiene. Tope 1.000.
          defecto_descripcion: n.defecto_descripcion || '',
          descripcion: [n.descripcion, n.accion_inmediata ? `Qué se hizo de inmediato: ${n.accion_inmediata}` : '']
            .map((t) => String(t || '').trim()).filter(Boolean).join('\n\n').slice(0, 1000),
          sucio: true,
        });
        return;
      }
      if (rn.ok && n && n.snc_id) { await abrirDetalle(n.snc_id, 'registro'); return; }
      toast((n && n.error) || 'No se pudo abrir la novedad', 'error');
    }
    // "Reclamo" desde un lote de proveedor rechazado en Muestreos ISO 2859-1
    // (snc.html?iso_lote=ID, MIGRACIÓN #91).
    const isoUrl = new URLSearchParams(location.search).get('iso_lote');
    if (isoUrl && cat.puedeRegistrar) {
      const { res: rl, data: l } = await api('/api/snc/desde-iso/' + encodeURIComponent(isoUrl));
      if (rl.ok && l && l.snc_id) {
        if (l.snc_visible) { await abrirDetalle(l.snc_id, 'reclamo'); return; }
        toast(`Ese lote ya tiene un reclamo (${l.snc_consecutivo || 'otra SNC'}) registrado por otra persona.`, 'error');
      } else if (rl.ok && l) {
        const def = (l.defectos || [])[0];
        const um = l.ultimo_muestreo;
        vista = 'nueva';
        marcarPestana();
        renderFormulario(null, {
          desdeIso: l.id_lote,
          notaIso: um ? `En el muestreo: ${numero(um.no_conformes)} no conformes de ${numero(um.cantidad_muestreada)} revisadas.` : '',
          origen: 'Proveedor',
          referencia: l.referencia || '',
          lote: l.id_lote || '',
          proveedor: l.proveedor || '',
          oc_factura: l.oc_factura || '',
          fecha_recibo: l.fecha_creacion ? String(l.fecha_creacion).slice(0, 10) : '',
          cantidad_producida: l.cantidad_total || '',
          defecto_codigo: def ? def.codigo : '',
          defecto_descripcion: def ? (def.descripcion || def.codigo) : '',
          tratamiento: 'Rechazar',
          sucio: true,
        });
        return;
      } else toast((l && l.error) || 'No se pudo abrir el lote de Muestreos', 'error');
    }
    irA('lista');
  }

  const PERMISOS_MODULO = ['snc.registrar', 'snc.ver', 'snc.gestion'];
  async function init() {
    token = localStorage.getItem('token');
    if (!token) { $('loginOverlay').style.display = 'flex'; return; }
    try {
      const res = await fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + token } });
      const data = await res.json();
      if (!res.ok || !data) throw new Error('sin sesión');
      usuarioActual = { id: data.id, nombre: data.nombre || data.usuario, rol: data.rol };
    } catch (e) {
      localStorage.removeItem('token');
      token = null;
      $('loginOverlay').style.display = 'flex';
      return;
    }
    await cargarPermisosDelUsuario();
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Salidas no conformes.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    iniciar();
  }

  window.doLogout = async function () {
    if (form && form.sucio && !confirm('Tienes una SNC sin guardar. ¿Cerrar sesión de todas formas?')) return;
    if (form) form.sucio = false;
    try { await fetch('/api/logout', { method: 'POST', headers: { 'Authorization': 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.reload();
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
