// ======================== Gestión -> Referencias (MIGRACIÓN #65) ========================
// Tabla única de referencias: resumen, carga del CSV del ERP (revisar y
// luego aplicar), búsqueda, lista de pendientes de crear en el ERP e
// historial de cargas. Usa token, tienePermiso() y escapeHtml() de gestion.html / comun.js.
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
  let archivoTexto = null, archivoNombre = null;
  let busqueda = { desde: 0, total: 0 };
  let temporizador = null;
  // Muestreo (MIGRACIÓN #92).
  const seleccion = new Set();
  let filasVistas = [];
  let planes = [];
  const puedeMuestreo = () => tienePermiso('catalogos.gestionar');
  const TIPOS = ['Normal', 'Reforzada', 'Reducida'];
  const ESTADO_MUESTREO = { Activo: 'Activa', Inactivo: 'Inactiva' };
  const columnas = () => 7 + (puedeMuestreo() ? 4 : 0);

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  const num = (n) => Number(n || 0).toLocaleString('es-CO');
  const fecha = (iso) => { try { return new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }); } catch (e) { return iso || ''; } };
  const puedeCargar = () => tienePermiso('maestro.cargar');
  const puedeAdministrar = () => tienePermiso('maestro.cargar') || tienePermiso('catalogos.gestionar');

  async function api(url, opciones = {}) {
    const res = await fetch(url, Object.assign({}, opciones, { headers: Object.assign({ Authorization: 'Bearer ' + token }, opciones.headers || {}) }));
    let data = null;
    try { data = await res.json(); } catch (e) { /* respuesta sin JSON */ }
    return { res, data };
  }

  function armar() {
    $('maestroContainer').innerHTML = `
      <p class="mt-intro">Una sola lista de referencias para toda la aplicación. Las del ERP llegan con el CSV que se exporta del ERP;
      las que la app usa y todavía no existen en el ERP quedan como <b>pendientes</b> y pasan solas a ERP cuando llegan en un CSV nuevo.</p>
      <div class="mt-kpis" id="mtKpis"></div>

      <div class="mt-card" id="mtCardCarga" ${puedeCargar() ? '' : 'style="display:none"'}>
        <h4><i class="fa-solid fa-file-arrow-up"></i> Cargar el CSV del ERP</h4>
        <p class="mt-ayuda">Sube el archivo tal como sale del ERP (columnas f120_id, f120_referencia, f120_descripcion, f120_id_tipo_inv_serv, f120_id_unidad_inventario).
        Primero ves qué cambiaría y después decides si lo aplicas. Las referencias que ya no vienen se marcan inactivas, no se borran.</p>
        <div class="mt-fila">
          <label class="mt-archivo"><input type="file" id="mtArchivo" accept=".csv,text/csv"><span id="mtArchivoNombre"><i class="fa-solid fa-paperclip"></i> Elegir archivo CSV</span></label>
          <button type="button" class="btn-create" id="mtRevisar" disabled><i class="fa-solid fa-magnifying-glass"></i> Revisar archivo</button>
        </div>
        <div id="mtResultado"></div>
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
            <thead><tr>${puedeMuestreo() ? '<th><input type="checkbox" id="mtMarcarTodas" title="Marcar las referencias que se ven" aria-label="Marcar las referencias que se ven"></th>' : ''}<th>Referencia</th><th>ID ERP</th><th>Descripción</th><th>Tipo</th><th>Unidad</th><th>Origen</th><th>Se usa en</th>${puedeMuestreo() ? '<th>Plan de muestreo</th><th>Inspección</th><th>En Muestreo</th>' : ''}</tr></thead>
            <tbody id="mtTabla"><tr><td colspan="${columnas()}" class="mt-vacio">Cargando...</td></tr></tbody>
          </table>
        </div>
        <div class="mt-mas"><button type="button" class="mt-btn mt-btn-sec" id="mtMas" style="display:none"><i class="fa-solid fa-angles-down"></i> Mostrar más</button></div>
      </div>

      <div class="mt-card" ${puedeAdministrar() ? '' : 'style="display:none"'}>
        <h4><i class="fa-solid fa-clock-rotate-left"></i> Cargas del CSV</h4>
        <div class="ref-tabla-wrap"><table class="admin-table">
          <thead><tr><th>Fecha</th><th>Quién</th><th>Archivo</th><th class="num">Total</th><th class="num">Nuevas</th><th class="num">Cambiadas</th><th class="num">Renombradas</th><th class="num">Pendientes que llegaron</th><th class="num">Inactivadas</th></tr></thead>
          <tbody id="mtCargas"><tr><td colspan="9" class="mt-vacio">Cargando...</td></tr></tbody>
        </table></div>
      </div>`;

    $('mtArchivo').addEventListener('change', elegirArchivo);
    $('mtRevisar').addEventListener('click', revisar);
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
    $('mtResultado').addEventListener('click', (e) => {
      if (e.target.closest('#mtAplicar')) aplicar();
      if (e.target.closest('#mtCancelar')) limpiarCarga();
    });
    armado = true;
  }

  // ---------------------------------------------------------------- resumen
  async function cargarKpis() {
    const { res, data } = await api('/api/maestro/resumen');
    if (!res.ok || !data) { $('mtKpis').innerHTML = '<div class="mt-error">No se pudo cargar el resumen.</div>'; return; }
    const u = data.ultimaCarga;
    $('mtKpis').innerHTML = `
      <div class="mt-kpi"><span>Del ERP (activas)</span><strong>${num(data.erp)}</strong></div>
      <div class="mt-kpi pend"><span>Pendientes de crear en el ERP</span><strong>${num(data.pendientes)}</strong></div>
      <div class="mt-kpi"><span>Bases</span><strong>${num(data.bases)}</strong></div>
      <div class="mt-kpi"><span>Inactivas</span><strong>${num(data.erpInactivas)}</strong></div>
      <div class="mt-kpi ancho"><span>Última carga del CSV</span><strong class="mt-kpi-txt">${u ? `${esc(fecha(u.fecha))} · ${esc(u.usuario_nombre || '—')}` : 'Todavía no se ha cargado'}</strong>
        ${u && u.archivo ? `<small>${esc(u.archivo)}</small>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- carga CSV
  async function leerArchivo(archivo) {
    const buf = await archivo.arrayBuffer();
    // El ERP puede exportar en UTF-8 o en ANSI (Windows-1252): se prueba UTF-8
    // y, si no es válido, se lee como Windows-1252 para no dañar las tildes.
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
  }

  async function elegirArchivo(e) {
    const f = e.target.files[0];
    limpiarCarga(true);
    if (!f) return;
    archivoNombre = f.name;
    archivoTexto = await leerArchivo(f);
    $('mtArchivoNombre').innerHTML = `<i class="fa-solid fa-file-csv"></i> ${esc(f.name)} <small>(${num(Math.round(f.size / 1024))} KB)</small>`;
    $('mtRevisar').disabled = false;
  }

  function limpiarCarga(soloResultado) {
    $('mtResultado').innerHTML = '';
    if (soloResultado) return;
    archivoTexto = null; archivoNombre = null;
    $('mtArchivo').value = '';
    $('mtArchivoNombre').innerHTML = '<i class="fa-solid fa-paperclip"></i> Elegir archivo CSV';
    $('mtRevisar').disabled = true;
  }

  function enviarCsv(url) {
    return api(url, { method: 'POST', headers: { 'Content-Type': 'text/csv', 'X-Archivo': encodeURIComponent(archivoNombre || '') }, body: archivoTexto });
  }

  async function revisar() {
    if (!archivoTexto) return;
    $('mtRevisar').disabled = true;
    $('mtResultado').innerHTML = '<div class="mt-info"><i class="fa-solid fa-spinner fa-spin"></i> Revisando el archivo...</div>';
    try {
      const { res, data } = await enviarCsv('/api/maestro/previsualizar');
      if (!res.ok) { $('mtResultado').innerHTML = `<div class="mt-error"><i class="fa-solid fa-circle-xmark"></i> ${esc((data && data.error) || 'No se pudo revisar el archivo.')}</div>`; return; }
      pintarPlan(data, false);
    } catch (e) {
      $('mtResultado').innerHTML = '<div class="mt-error">Sin conexión con el servidor.</div>';
    } finally {
      $('mtRevisar').disabled = false;
    }
  }

  function tablaEjemplos(titulo, filas, columnas, total) {
    if (!total) return '';
    return `<details class="mt-detalle"><summary>${esc(titulo)} (${num(total)})${total > filas.length ? ` · se muestran ${filas.length}` : ''}</summary>
      <div class="ref-tabla-wrap"><table class="admin-table"><thead><tr>${columnas.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr></thead>
      <tbody>${filas.map(f => `<tr>${columnas.map(c => `<td>${esc(f[c[1]])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  }

  function pintarPlan(p, aplicado) {
    const bloqueado = !!p.error || (p.conflictos && p.conflictos.length);
    const hayCambios = p.nuevas + p.cambiadas + p.renombradas + p.reactivadas + p.pendientesQueLlegan + p.inactivar > 0;
    const ej = p.ejemplos || {};
    $('mtResultado').innerHTML = `
      ${aplicado ? '<div class="mt-ok"><i class="fa-solid fa-circle-check"></i> Carga aplicada. Así quedó:</div>' : ''}
      ${p.error ? `<div class="mt-error"><i class="fa-solid fa-circle-xmark"></i> ${esc(p.error)}</div>` : ''}
      ${p.conflictos && p.conflictos.length ? `<div class="mt-error"><i class="fa-solid fa-triangle-exclamation"></i> ${p.conflictos.length} conflicto(s) con el ID del ERP; no se puede aplicar:<ul>${p.conflictos.slice(0, 10).map(c => `<li>${esc(c)}</li>`).join('')}</ul></div>` : ''}
      <div class="mt-plan">
        <div><span>En el archivo</span><strong>${num(p.total)}</strong></div>
        <div class="verde"><span>Nuevas</span><strong>${num(p.nuevas)}</strong></div>
        <div><span>Cambia la descripción, tipo o unidad</span><strong>${num(p.cambiadas)}</strong></div>
        <div><span>El ERP les cambió el nombre</span><strong>${num(p.renombradas)}</strong></div>
        <div class="azul"><span>Pendientes que ya llegaron del ERP</span><strong>${num(p.pendientesQueLlegan)}</strong></div>
        <div><span>Vuelven a estar activas</span><strong>${num(p.reactivadas)}</strong></div>
        <div class="naranja"><span>Ya no vienen (quedan inactivas)</span><strong>${num(p.inactivar)}</strong></div>
        <div><span>Sin cambios</span><strong>${num(p.sinCambio)}</strong></div>
      </div>
      ${tablaEjemplos('Nuevas', ej.nuevas || [], [['Referencia', 'referencia'], ['Descripción', 'descripcion']], p.nuevas)}
      ${tablaEjemplos('Cambia la descripción, tipo o unidad', ej.cambiadas || [], [['Referencia', 'referencia'], ['Antes', 'antes'], ['Ahora', 'ahora']], p.cambiadas)}
      ${tablaEjemplos('El ERP les cambió el nombre', ej.renombradas || [], [['Antes', 'antes'], ['Ahora', 'ahora']], p.renombradas)}
      ${tablaEjemplos('Pendientes que ya llegaron del ERP', ej.pendientesQueLlegan || [], [['Referencia', 'referencia'], ['Descripción del ERP', 'descripcion']], p.pendientesQueLlegan)}
      ${tablaEjemplos('Ya no vienen (quedan inactivas)', ej.inactivar || [], [['Referencia', 'referencia'], ['Descripción', 'descripcion']], p.inactivar)}
      ${aplicado ? '' : `<div class="mt-acciones">
        <button type="button" class="btn-cancel mt-btn" id="mtCancelar">Cancelar</button>
        <button type="button" class="btn-confirm mt-btn" id="mtAplicar" ${bloqueado || !hayCambios ? 'disabled' : ''}><i class="fa-solid fa-check"></i> ${hayCambios ? 'Aplicar carga' : 'No hay cambios'}</button>
      </div>`}`;
  }

  async function aplicar() {
    const btn = $('mtAplicar');
    if (!btn || !archivoTexto) return;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Aplicando...';
    try {
      const { res, data } = await enviarCsv('/api/maestro/aplicar');
      if (!res.ok) {
        btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-check"></i> Aplicar carga';
        $('mtResultado').insertAdjacentHTML('afterbegin', `<div class="mt-error"><i class="fa-solid fa-circle-xmark"></i> ${esc((data && data.error) || 'No se pudo aplicar la carga.')}</div>`);
        return;
      }
      pintarPlan(data, true);
      archivoTexto = null;
      $('mtArchivo').value = '';
      $('mtArchivoNombre').innerHTML = '<i class="fa-solid fa-paperclip"></i> Elegir archivo CSV';
      $('mtRevisar').disabled = true;
      cargarKpis(); buscar(false); cargarCargas();
    } catch (e) {
      btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-check"></i> Aplicar carga';
      $('mtResultado').insertAdjacentHTML('afterbegin', '<div class="mt-error">Sin conexión con el servidor. No se aplicó nada.</div>');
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
        <td>${f.muestreo_estado ? `<span class="mt-chip ${f.muestreo_estado === 'Activo' ? 'erp' : 'inact'}">${esc(ESTADO_MUESTREO[f.muestreo_estado] || f.muestreo_estado)}</span>` : '<span style="color:#a0aec0">No participa</span>'}</td>` : ''}</tr>`;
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

  async function cargarCargas() {
    if (!puedeAdministrar()) return;
    const { res, data } = await api('/api/maestro/cargas');
    if (!res.ok || !data) { $('mtCargas').innerHTML = '<tr><td colspan="9" class="mt-vacio">No se pudo cargar el historial.</td></tr>'; return; }
    $('mtCargas').innerHTML = data.cargas.length ? data.cargas.map(c => `<tr>
      <td>${esc(fecha(c.fecha))}</td><td>${esc(c.usuario_nombre || '')}</td><td>${esc(c.archivo || '')}</td>
      <td class="num">${num(c.total)}</td><td class="num">${num(c.nuevas)}</td><td class="num">${num(c.cambiadas)}</td><td class="num">${num(c.renombradas)}</td>
      <td class="num">${num(c.pendientes_llegaron)}</td><td class="num">${num(c.inactivadas)}</td></tr>`).join('')
      : '<tr><td colspan="9" class="mt-vacio">Todavía no se ha cargado ningún CSV del ERP.</td></tr>';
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
    cargarKpis(); buscar(false); cargarCargas();
  };
})();
