// ======================== Gestión -> Referencias (MIGRACIÓN #65) ========================
// Tabla única de referencias: resumen, carga del CSV del ERP (revisar y
// luego aplicar), búsqueda, lista de pendientes de crear en el ERP e
// historial de cargas. Usa token, tienePermiso() y escapeHtml() de gestion.html / comun.js.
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
        </div>
        <div class="mt-conteo" id="mtConteo"></div>
        <div class="ref-tabla-wrap mt-tabla-wrap">
          <table class="admin-table">
            <thead><tr><th>Referencia</th><th>ID ERP</th><th>Descripción</th><th>Tipo</th><th>Unidad</th><th>Origen</th><th>Se usa en</th></tr></thead>
            <tbody id="mtTabla"><tr><td colspan="7" class="mt-vacio">Cargando...</td></tr></tbody>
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
  async function buscar(mas) {
    const desde = mas ? busqueda.desde + PAGINA : 0;
    const params = new URLSearchParams({ q: $('mtQ').value.trim(), origen: $('mtOrigen').value, estado: $('mtEstado').value, limite: PAGINA, desde });
    const { res, data } = await api('/api/maestro/items?' + params);
    if (!res.ok || !data) { $('mtTabla').innerHTML = '<tr><td colspan="7" class="mt-vacio">No se pudo cargar la lista.</td></tr>'; return; }
    busqueda = { desde, total: data.total };
    const filas = data.filas.map(f => {
      const o = ORIGEN[f.origen] || { texto: f.origen, clase: '' };
      return `<tr class="${f.activa ? '' : 'mt-inactiva'}">
        <td class="mt-ref">${esc(f.referencia)}${f.activa ? '' : ' <span class="mt-chip inact">Inactiva</span>'}</td>
        <td>${esc(f.f120_id || '')}</td><td class="mt-desc">${esc(f.descripcion || '')}</td><td>${esc(f.tipo || '')}</td><td>${esc(f.unidad || '')}</td>
        <td><span class="mt-chip ${o.clase}">${esc(o.texto)}</span></td><td>${esc(f.modulos || '')}</td></tr>`;
    }).join('');
    if (mas) $('mtTabla').insertAdjacentHTML('beforeend', filas);
    else $('mtTabla').innerHTML = filas || '<tr><td colspan="7" class="mt-vacio">No hay referencias con ese filtro.</td></tr>';
    const mostradas = Math.min(desde + data.filas.length, data.total);
    $('mtConteo').textContent = data.total ? `${num(mostradas)} de ${num(data.total)} referencia(s)` : '';
    $('mtMas').style.display = mostradas < data.total ? '' : 'none';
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
