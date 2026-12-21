// ======================== Gestión -> Referencias (MIGRACIÓN #65) ========================
// Tabla única de referencias: resumen, búsqueda y lista de pendientes de
// crear en el ERP. Usa token, tienePermiso() y escapeHtml() de gestion.html / comun.js.
// MIGRACIÓN #109 (18/12/2026, pedido por Julio): se quitó la carga del CSV
// del ERP y su historial. Las referencias se agregan y editan a mano con el
// formulario de arriba (permiso 'maestro.editar').
// MIGRACIÓN #92 (09/12/2026, una sola tabla de referencias): aquí también se
// ven y se cambian el plan de muestreo, el tipo de inspección y el estado en
// Muestreo de cada referencia (antes Catálogos -> Referencias ISO). Eso pide
// 'catalogos.gestionar', igual que antes.
(function () {
  'use strict';

  const ORIGEN = {
    ERP: { texto: 'ERP', clase: 'erp' },
    PENDIENTE_ERP: { texto: 'Pendiente de crear en el ERP', clase: 'pend' },
    BASE: { texto: 'Base', clase: 'base' },
  };
  const PAGINA = 100;
  let armado = false;
  let editando = null; // fila que se está editando (null = agregar)
  let busqueda = { desde: 0, total: 0 };
  let temporizador = null;
  // Muestreo (MIGRACIÓN #92).
  const seleccion = new Set();
  let filasVistas = [];
  let planes = [];
  const puedeMuestreo = () => tienePermiso('catalogos.gestionar');
  const TIPOS = ['Normal', 'Reforzada', 'Reducida'];
  const ESTADO_MUESTREO = { Activo: 'Activa', Inactivo: 'Inactiva' };
  const puedeEditar = () => tienePermiso('maestro.editar');
  const columnas = () => 7 + (puedeMuestreo() ? 4 : 0) + (puedeEditar() ? 1 : 0);

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  const num = (n) => Number(n || 0).toLocaleString('es-CO');
  const puedeAdministrar = () => puedeEditar() || tienePermiso('catalogos.gestionar');

  async function api(url, opciones = {}) {
    const res = await fetch(url, Object.assign({}, opciones, { headers: Object.assign({ Authorization: 'Bearer ' + token }, opciones.headers || {}) }));
    let data = null;
    try { data = await res.json(); } catch (e) { /* respuesta sin JSON */ }
    return { res, data };
  }

  function armar() {
    $('maestroContainer').innerHTML = `
      <p class="mt-intro">Una sola lista de referencias para toda la aplicación. Las referencias nuevas se agregan aquí a mano;
      las que la app usa y todavía no existen en el ERP quedan como <b>pendientes</b> hasta que se editen con su ID del ERP.</p>
      <div class="mt-kpis" id="mtKpis"></div>

      <div class="mt-card" id="mtCardForm" ${puedeEditar() ? '' : 'style="display:none"'}>
        <h4 id="mtFormTitulo"><i class="fa-solid fa-plus"></i> Agregar referencia</h4>
        <p class="mt-ayuda" id="mtFormAyuda">Escribe la referencia tal como está en el ERP. Una referencia no se borra: si ya no se usa, edítala y déjala inactiva.</p>
        <form id="mtForm" class="mt-form" autocomplete="off" novalidate>
          <label><span>Referencia <span class="mt-oblig" aria-hidden="true">*</span></span><input type="text" id="mtFRef" maxlength="100" required></label>
          <label>ID del ERP<input type="text" id="mtFId" maxlength="30" inputmode="numeric"></label>
          <label class="ancho">Descripción<input type="text" id="mtFDesc" maxlength="300"></label>
          <label>Tipo<input type="text" id="mtFTipo" maxlength="60"></label>
          <label>Unidad<input type="text" id="mtFUnidad" maxlength="30"></label>
          <label>Tipo de circuito<input type="text" id="mtFTipoCircuito" maxlength="30" placeholder="Ej: 1075"></label>
          <label>Línea base<input type="text" id="mtFLineaBase" maxlength="30" placeholder="Ej: 1075C"></label>
          <label>Origen<select id="mtFOrigen">
            <option value="ERP">ERP</option>
            <option value="PENDIENTE_ERP">Pendiente de crear en el ERP</option>
            <option value="BASE">Base</option>
          </select></label>
          <label class="mt-check" id="mtFActivaCaja" style="display:none"><input type="checkbox" id="mtFActiva"> Activa</label>
          <div class="mt-acciones ancho-total">
            <button type="button" class="btn-delete mt-btn mt-btn-borrar" id="mtFBorrar" style="display:none"><i class="fa-solid fa-trash"></i> Borrar referencia</button>
            <button type="button" class="btn-cancel mt-btn" id="mtFCancelar" style="display:none">Cancelar</button>
            <button type="submit" class="btn-confirm mt-btn" id="mtFGuardar"><i class="fa-solid fa-check"></i> Agregar referencia</button>
          </div>
        </form>
        <div id="mtFMensaje"></div>
      </div>

      <div class="mt-card">
        <div class="mt-cabecera">
          <h4><i class="fa-solid fa-list"></i> Buscar referencias</h4>
          <button type="button" class="mt-btn mt-btn-sec" id="mtPendientes" ${puedeAdministrar() ? '' : 'style="display:none"'}><i class="fa-solid fa-file-csv"></i> Descargar pendientes de crear en el ERP</button>
        </div>
        <div class="ref-filtros mt-filtros">
          <input type="text" id="mtQ" placeholder="Referencia, descripción o ID del ERP" autocomplete="off">
          <select id="mtOrigen">
            <option value="">Todos los orígenes</option>
            <option value="ERP">ERP</option>
            <option value="PENDIENTE_ERP">Pendientes de crear en el ERP</option>
            <option value="BASE">Bases</option>
          </select>
          <select id="mtEstado">
            <option value="activas">Activas</option>
            <option value="inactivas">Inactivas</option>
            <option value="">Activas e inactivas</option>
          </select>
          ${puedeMuestreo() ? `
          <select id="mtPlan" aria-label="Plan de muestreo"><option value="">Todos los planes de muestreo</option></select>
          <select id="mtTipo" aria-label="Tipo de inspección"><option value="">Todos los tipos de inspección</option>${TIPOS.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
          <select id="mtMuestreo" aria-label="Estado en Muestreo">
            <option value="">En Muestreo: todas</option>
            <option value="Activo">En Muestreo: activas</option>
            <option value="Inactivo">En Muestreo: inactivas</option>
            <option value="ninguno">No participan en Muestreo</option>
          </select>` : ''}
        </div>
        ${puedeMuestreo() ? `
        <div class="ref-acciones" id="mtAcciones">
          <span id="mtSelInfo"></span>
          <select id="mtCambioPlan"><option value="">Plan: sin cambio</option></select>
          <select id="mtCambioTipo"><option value="">Inspección: sin cambio</option>${TIPOS.map(t => `<option value="${t}">Inspección: ${t}</option>`).join('')}</select>
          <select id="mtCambioMuestreo"><option value="">Muestreo: sin cambio</option><option value="Activo">Muestreo: activa</option><option value="Inactivo">Muestreo: inactiva</option></select>
          <button type="button" class="btn-small btn-edit" id="mtAplicarSel"><i class="fa-solid fa-check"></i> Aplicar a seleccionadas</button>
          <button type="button" class="btn-small btn-edit" style="background:#555;" id="mtAplicarFiltro"><i class="fa-solid fa-filter"></i> Aplicar a todo el filtro</button>
        </div>` : ''}
        <div class="mt-conteo" id="mtConteo"></div>
        <div class="ref-tabla-wrap mt-tabla-wrap">
          <table class="admin-table">
            <thead><tr>${puedeMuestreo() ? '<th><input type="checkbox" id="mtMarcarTodas" title="Marcar las referencias que se ven" aria-label="Marcar las referencias que se ven"></th>' : ''}<th>Referencia</th><th>ID ERP</th><th>Descripción</th><th>Tipo</th><th>Unidad</th><th>Origen</th><th>Se usa en</th>${puedeMuestreo() ? '<th>Plan de muestreo</th><th>Inspección</th><th>En Muestreo</th>' : ''}${puedeEditar() ? '<th></th>' : ''}</tr></thead>
            <tbody id="mtTabla"><tr><td colspan="${columnas()}" class="mt-vacio">Cargando...</td></tr></tbody>
          </table>
        </div>
        <div class="mt-mas"><button type="button" class="mt-btn mt-btn-sec" id="mtMas" style="display:none"><i class="fa-solid fa-angles-down"></i> Mostrar más</button></div>
      </div>`;

    $('mtForm').addEventListener('submit', guardarFormulario);
    $('mtFCancelar').addEventListener('click', () => limpiarFormulario());
    $('mtFBorrar').addEventListener('click', borrarReferencia);
    $('mtTabla').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-editar]');
      if (b) editarFila(Number(b.dataset.editar));
    });
    $('mtPendientes').addEventListener('click', descargarPendientes);
    $('mtQ').addEventListener('input', () => { clearTimeout(temporizador); temporizador = setTimeout(() => buscar(false), 300); });
    $('mtOrigen').addEventListener('change', () => buscar(false));
    $('mtEstado').addEventListener('change', () => buscar(false));
    $('mtMas').addEventListener('click', () => buscar(true));
    if (puedeMuestreo()) {
      ['mtPlan', 'mtTipo', 'mtMuestreo'].forEach(id => $(id).addEventListener('change', () => buscar(false)));
      $('mtAplicarSel').addEventListener('click', () => aplicarMuestreo(false));
      $('mtAplicarFiltro').addEventListener('click', () => aplicarMuestreo(true));
      $('mtMarcarTodas').addEventListener('change', (e) => {
        filasVistas.forEach(f => { if (e.target.checked) seleccion.add(f.id); else seleccion.delete(f.id); });
        document.querySelectorAll('#mtTabla input[data-id]').forEach(c => { c.checked = e.target.checked; });
        pintarSeleccion();
      });
      $('mtTabla').addEventListener('change', (e) => {
        const c = e.target.closest('input[data-id]');
        if (!c) return;
        const id = Number(c.dataset.id);
        if (c.checked) seleccion.add(id); else seleccion.delete(id);
        pintarSeleccion();
      });
      cargarPlanes();
    }
    armado = true;
  }

  // ---------------------------------------------------------------- resumen
  async function cargarKpis() {
    const { res, data } = await api('/api/maestro/resumen');
    if (!res.ok || !data) { $('mtKpis').innerHTML = '<div class="mt-error">No se pudo cargar el resumen.</div>'; return; }
    $('mtKpis').innerHTML = `
      <div class="mt-kpi"><span>Del ERP (activas)</span><strong>${num(data.erp)}</strong></div>
      <div class="mt-kpi pend"><span>Pendientes de crear en el ERP</span><strong>${num(data.pendientes)}</strong></div>
      <div class="mt-kpi"><span>Bases</span><strong>${num(data.bases)}</strong></div>
      <div class="mt-kpi"><span>Inactivas</span><strong>${num(data.erpInactivas)}</strong></div>`;
  }

  // ---------------------------------------------------------------- agregar / editar (MIGRACIÓN #109)
  function mensajeForm(html) { $('mtFMensaje').innerHTML = html || ''; }

  function limpiarFormulario(dejarMensaje) {
    editando = null;
    $('mtForm').reset();
    $('mtFRef').disabled = false;
    $('mtFActivaCaja').style.display = 'none';
    $('mtFCancelar').style.display = 'none';
    $('mtFBorrar').style.display = 'none';
    $('mtFormTitulo').innerHTML = '<i class="fa-solid fa-plus"></i> Agregar referencia';
    $('mtFormAyuda').textContent = 'Escribe la referencia tal como está en el ERP. Una referencia no se borra: si ya no se usa, edítala y déjala inactiva.';
    $('mtFGuardar').innerHTML = '<i class="fa-solid fa-check"></i> Agregar referencia';
    if (!dejarMensaje) mensajeForm('');
  }

  function editarFila(id) {
    const f = filasVistas.find(x => Number(x.id) === id);
    if (!f) return;
    editando = f;
    $('mtFRef').value = f.referencia || '';
    $('mtFRef').disabled = true;
    $('mtFId').value = f.f120_id || '';
    $('mtFDesc').value = f.descripcion || '';
    $('mtFTipo').value = f.tipo || '';
    $('mtFUnidad').value = f.unidad || '';
    $('mtFTipoCircuito').value = f.tipo_circuito || '';
    $('mtFLineaBase').value = f.linea_base || '';
    $('mtFOrigen').value = f.origen || 'ERP';
    $('mtFActiva').checked = !!Number(f.activa);
    $('mtFActivaCaja').style.display = '';
    $('mtFCancelar').style.display = '';
    $('mtFBorrar').style.display = '';
    $('mtFormTitulo').innerHTML = `<i class="fa-solid fa-pen"></i> Editar ${esc(f.referencia)}`;
    $('mtFormAyuda').textContent = 'El nombre de la referencia no se cambia porque los registros de toda la app lo tienen escrito.';
    $('mtFGuardar').innerHTML = '<i class="fa-solid fa-check"></i> Guardar cambios';
    mensajeForm('');
    $('mtCardForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('mtFDesc').focus({ preventScroll: true });
  }

  async function guardarFormulario(e) {
    e.preventDefault();
    const datos = {
      f120_id: $('mtFId').value.trim(),
      descripcion: $('mtFDesc').value.trim(),
      tipo: $('mtFTipo').value.trim(),
      unidad: $('mtFUnidad').value.trim(),
      tipo_circuito: $('mtFTipoCircuito').value.trim(),
      linea_base: $('mtFLineaBase').value.trim(),
      origen: $('mtFOrigen').value,
    };
    let url = '/api/maestro/items', metodo = 'POST';
    if (editando) {
      url += '/' + Number(editando.id); metodo = 'PUT';
      datos.activa = $('mtFActiva').checked;
    } else {
      datos.referencia = $('mtFRef').value.trim();
      if (!datos.referencia) { mensajeForm('<div class="mt-error">Escribe la referencia.</div>'); $('mtFRef').focus(); return; }
    }
    const btn = $('mtFGuardar');
    const textoBtn = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
    try {
      const { res, data } = await api(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos) });
      if (!res.ok) { mensajeForm(`<div class="mt-error"><i class="fa-solid fa-circle-xmark"></i> ${esc((data && data.error) || 'No se pudo guardar.')}</div>`); return; }
      const ref = data && data.item ? data.item.referencia : '';
      const msg = editando
        ? (data.cambios ? `Referencia ${esc(ref)} actualizada.` : `No había cambios en ${esc(ref)}.`)
        : `Referencia ${esc(ref)} agregada.`;
      limpiarFormulario(true);
      mensajeForm(`<div class="mt-ok"><i class="fa-solid fa-circle-check"></i> ${msg}</div>`);
      cargarKpis(); buscar(false);
    } catch (err) {
      mensajeForm('<div class="mt-error">Sin conexión con el servidor. No se guardó nada.</div>');
    } finally {
      btn.disabled = false;
      if (btn.innerHTML.includes('fa-spinner')) btn.innerHTML = textoBtn;
    }
  }

  // Borrar (18/12/2026): primero se pregunta dónde se usa y se avisa.
  async function borrarReferencia() {
    if (!editando) return;
    const btn = $('mtFBorrar');
    btn.disabled = true;
    try {
      const { res, data } = await api('/api/maestro/items/' + Number(editando.id) + '/usos');
      if (!res.ok || !data) { mensajeForm(`<div class="mt-error">${esc((data && data.error) || 'No se pudo revisar dónde se usa la referencia.')}</div>`); return; }
      const lineas = data.usos.map(u => `  - ${num(u.n)} ${u.nombre}`);
      if (data.lotes) lineas.push(`  - ${num(data.lotes)} lote(s) de Muestreo (solo tienen el nombre escrito; no cambian)`);
      const texto = lineas.length
        ? `La referencia ${data.referencia} se usa en:\n${lineas.join('\n')}\n\nEsos registros NO se borran: conservan el nombre escrito pero pierden el enlace con la tabla de referencias.\n\n¿Borrar la referencia ${data.referencia}?`
        : `La referencia ${data.referencia} no se usa en ningún registro.\n\n¿Borrarla?`;
      if (!confirm(texto)) return;
      const r = await api('/api/maestro/items/' + Number(editando.id), { method: 'DELETE' });
      if (!r.res.ok) { mensajeForm(`<div class="mt-error"><i class="fa-solid fa-circle-xmark"></i> ${esc((r.data && r.data.error) || 'No se pudo borrar.')}</div>`); return; }
      limpiarFormulario(true);
      mensajeForm(`<div class="mt-ok"><i class="fa-solid fa-circle-check"></i> Referencia ${esc(r.data.referencia)} borrada.</div>`);
      cargarKpis(); buscar(false);
    } catch (e) {
      mensajeForm('<div class="mt-error">Sin conexión con el servidor. No se borró nada.</div>');
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- búsqueda
  function filtroActual() {
    const f = { q: $('mtQ').value.trim(), origen: $('mtOrigen').value, estado: $('mtEstado').value };
    if (puedeMuestreo()) { f.plan = $('mtPlan').value; f.tipo = $('mtTipo').value; f.muestreo = $('mtMuestreo').value; }
    return f;
  }

  async function buscar(mas) {
    const desde = mas ? busqueda.desde + PAGINA : 0;
    const f = filtroActual();
    const params = new URLSearchParams({ limite: PAGINA, desde });
    Object.keys(f).forEach(k => { if (f[k]) params.set(k, f[k]); });
    const { res, data } = await api('/api/maestro/items?' + params);
    if (!res.ok || !data) { $('mtTabla').innerHTML = `<tr><td colspan="${columnas()}" class="mt-vacio">No se pudo cargar la lista.</td></tr>`; return; }
    busqueda = { desde, total: data.total };
    if (!mas) { filasVistas = []; seleccion.clear(); if ($('mtMarcarTodas')) $('mtMarcarTodas').checked = false; }
    filasVistas = filasVistas.concat(data.filas);
    const m = puedeMuestreo();
    const filas = data.filas.map(f => {
      const o = ORIGEN[f.origen] || { texto: f.origen, clase: '' };
      const tipoI = f.tipo_inspeccion || 'Normal';
      return `<tr class="${f.activa ? '' : 'mt-inactiva'}">
        ${m ? `<td><input type="checkbox" data-id="${Number(f.id)}" ${seleccion.has(Number(f.id)) ? 'checked' : ''} aria-label="Marcar ${esc(f.referencia)}"></td>` : ''}
        <td class="mt-ref">${esc(f.referencia)}${f.activa ? '' : ' <span class="mt-chip inact">Inactiva</span>'}</td>
        <td>${esc(f.f120_id || '')}</td><td class="mt-desc">${esc(f.descripcion || '')}</td><td>${esc(f.tipo || '')}</td><td>${esc(f.unidad || '')}</td>
        <td><span class="mt-chip ${o.clase}">${esc(o.texto)}</span></td><td>${esc(f.modulos || '')}</td>
        ${m ? `<td>${f.muestreo_estado ? esc(f.plan_muestreo || 'General') : '<span style="color:#a0aec0">—</span>'}</td>
        <td>${f.muestreo_estado ? `<span class="chip-tipo ${esc(tipoI)}">${esc(tipoI)}</span>` : '<span style="color:#a0aec0">—</span>'}</td>
        <td>${f.muestreo_estado ? `<span class="mt-chip ${f.muestreo_estado === 'Activo' ? 'erp' : 'inact'}">${esc(ESTADO_MUESTREO[f.muestreo_estado] || f.muestreo_estado)}</span>` : '<span style="color:#a0aec0">No participa</span>'}</td>` : ''}
        ${puedeEditar() ? `<td><button type="button" class="mt-btn mt-btn-sec mt-btn-editar" data-editar="${Number(f.id)}" aria-label="Editar ${esc(f.referencia)}"><i class="fa-solid fa-pen"></i> Editar</button></td>` : ''}</tr>`;
    }).join('');
    if (mas) $('mtTabla').insertAdjacentHTML('beforeend', filas);
    else $('mtTabla').innerHTML = filas || `<tr><td colspan="${columnas()}" class="mt-vacio">No hay referencias con ese filtro.</td></tr>`;
    pintarSeleccion();
    const mostradas = Math.min(desde + data.filas.length, data.total);
    $('mtConteo').textContent = data.total ? `${num(mostradas)} de ${num(data.total)} referencia(s)` : '';
    $('mtMas').style.display = mostradas < data.total ? '' : 'none';
  }

  // ---------------------------------------------------------------- Muestreo (MIGRACIÓN #92)
  async function cargarPlanes() {
    const { res, data } = await api('/api/iso2859/catalogos/planes/admin/todos');
    planes = res.ok && Array.isArray(data) ? data : [];
    const nca = (v) => Number(v).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 3 });
    $('mtPlan').insertAdjacentHTML('beforeend', planes.map(p => `<option value="${esc(p.producto)}">${esc(p.producto)}</option>`).join(''));
    $('mtCambioPlan').insertAdjacentHTML('beforeend', planes.map(p => `<option value="${esc(p.producto)}">Plan: ${esc(p.producto)} (${esc(p.nivel_inspeccion)} · ${nca(p.nca_mayores)}/${nca(p.nca_menores)})</option>`).join(''));
  }

  function pintarSeleccion() {
    const el = $('mtSelInfo');
    if (el) el.innerHTML = `<strong>${num(seleccion.size)}</strong> seleccionada(s). Cambiar a:`;
  }

  async function aplicarMuestreo(todoElFiltro) {
    const cambios = {};
    const plan = $('mtCambioPlan').value, tipo = $('mtCambioTipo').value, estado = $('mtCambioMuestreo').value;
    if (plan) cambios.plan_muestreo = plan;
    if (tipo) cambios.tipo_inspeccion = tipo;
    if (estado) cambios.muestreo_estado = estado;
    if (!Object.keys(cambios).length) { alert('Elige qué quieres cambiar: plan de muestreo, tipo de inspección o estado en Muestreo.'); return; }
    const cuerpo = { cambios };
    let cuantas;
    if (todoElFiltro) { cuerpo.filtro = filtroActual(); cuantas = busqueda.total; }
    else {
      if (!seleccion.size) { alert('Marca al menos una referencia, o usa "Aplicar a todo el filtro".'); return; }
      cuerpo.ids = Array.from(seleccion); cuantas = cuerpo.ids.length;
    }
    const resumenTxt = [plan && 'plan ' + plan, tipo && 'inspección ' + tipo, estado && 'Muestreo ' + (ESTADO_MUESTREO[estado] || estado).toLowerCase()].filter(Boolean).join(', ');
    if (!confirm(`Vas a cambiar ${num(cuantas)} referencia(s): ${resumenTxt}. ¿Continuar?`)) return;
    const { res, data } = await api('/api/maestro/muestreo', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    if (!res.ok) { alert('Error: ' + ((data && data.error) || 'No se pudo guardar')); return; }
    ['mtCambioPlan', 'mtCambioTipo', 'mtCambioMuestreo'].forEach(id => { $(id).value = ''; });
    alert(`Listo: ${num(data.cantidad)} referencia(s) actualizadas.`);
    buscar(false);
  }

  async function descargarPendientes() {
    const res = await fetch('/api/maestro/pendientes.csv', { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) { $('mtConteo').textContent = 'No se pudo descargar la lista de pendientes.'; return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = 'referencias_pendientes_crear_ERP.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  window.cargarSeccionMaestro = function () {
    if (!armado) armar();
    cargarKpis(); buscar(false);
  };
})();
