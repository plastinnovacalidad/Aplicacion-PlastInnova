// ========================================================================
// Inventario de almacenes (03/12/2026, pedido por Julio).
//
// Igual que "Consulta\Inventarios\inventario alm 3 y 15.xlsx" pero sin
// Power Query: el servidor lee Control2.xlsm (Almacén 3) y
// Estandar_Inventario_Almacen 15.xlsx (Almacén 15). Se busca por familia
// (como el segmentador del Excel) o por código, y se puede separar por
// componente (Categoria de Control2) y por color.
// Backend: routes/inventario.js y utils/inventarioDirecto.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['inventario.consultar', 'inventario.actualizar'];
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  let puedeActualizar = false;
  let sugerencias = [];
  let activa = -1;
  let secuenciaSug = 0;
  let secuenciaBusqueda = 0;
  let temporizador = null;
  let consultaEstado = null;
  let hayResultado = false;

  // ------------------------------------------------------------ utilidades
  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('ivToast');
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
    if (!res.ok) { const e = new Error((data && data.error) || 'Error del servidor (' + res.status + ')'); e.data = data; throw e; }
    return data;
  }

  const clave = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').toUpperCase();
  function fechaHora(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const h = d.getHours(), m = d.getMinutes();
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }
  // Unidades enteras; canastas con hasta 1 decimal. null -> vacío (el código no está en ese almacén).
  const und = (v) => (v == null ? '' : Math.round(v).toLocaleString('es-CO'));
  const can = (v) => (v == null ? '' : (Math.round(v * 10) / 10).toLocaleString('es-CO', { maximumFractionDigits: 1 }));

  // ------------------------------------------------------------ estado de los archivos
  function llenarSelect(sel, valores) {
    const actual = sel.value;
    const opciones = ['<option value="">Todos</option>', ...valores.map(v => `<option value="${esc(v)}">${esc(v)}</option>`)];
    if (sel.options.length === opciones.length) return;   // ya está lleno
    sel.innerHTML = opciones.join('');
    if (valores.includes(actual)) sel.value = actual;
  }

  function pintarEstado(e) {
    if (!e) return;
    if (e.actualizando && !e.actualizado) $('ivEstadoTexto').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Leyendo los inventarios…';
    else if (e.actualizado) $('ivEstadoTexto').innerHTML = `<i class="fa-solid fa-database"></i> Datos leídos: <b>${esc(fechaHora(e.actualizado))}</b> · ${e.codigos.toLocaleString('es-CO')} códigos${e.actualizando ? ' · <i class="fa-solid fa-spinner fa-spin"></i> actualizando…' : ''}`;
    const conError = (e.fuentes || []).filter(f => f.error);
    $('ivAviso').hidden = !conError.length;
    $('ivAviso').innerHTML = conError.map(f => `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>${esc(f.nombre)}:</b> ${esc(f.error)}${f.registros ? ` Se muestran los datos leídos antes (${f.registros.toLocaleString('es-CO')} códigos).` : ''}</div>`).join('');
    $('ivFuentes').innerHTML = `<table class="lt-tabla-or"><thead><tr><th>Almacén</th><th>Guardado en la NAS</th><th class="num">Códigos</th></tr></thead><tbody>${(e.fuentes || []).map(f => `
      <tr><td>${esc(f.nombre)}<span class="archivo">${esc(f.archivo)}</span>${f.error ? `<span class="error">${esc(f.error)}</span>` : ''}</td>
      <td>${f.modificado ? esc(fechaHora(f.modificado)) : '—'}</td><td class="num">${f.registros.toLocaleString('es-CO')}</td></tr>`).join('')}</tbody></table>`;
    if (e.categorias && e.categorias.length) llenarSelect($('ivCategoria'), e.categorias);
    if (e.colores && e.colores.length) llenarSelect($('ivColor'), e.colores);
    const b = $('ivActualizar');
    b.style.display = puedeActualizar ? '' : 'none';
    if (!b.dataset.ocupado) b.disabled = !!e.actualizando;
  }

  async function cargarEstado() {
    try {
      const e = await api('/api/inventario/estado');
      puedeActualizar = !!e.puedeActualizar;
      pintarEstado(e);
      clearTimeout(consultaEstado);
      if (e.actualizando || !e.actualizado) consultaEstado = setTimeout(cargarEstado, 2000);
    } catch (err) {
      $('ivEstadoTexto').textContent = err.message;
    }
  }

  async function actualizarDatos() {
    const b = $('ivActualizar');
    const antes = b.innerHTML;
    b.dataset.ocupado = '1';
    b.disabled = true;
    b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Actualizando…';
    try {
      const r = await api('/api/inventario/actualizar', { method: 'POST' });
      pintarEstado(r.estado);
      const errores = (r.estado.fuentes || []).filter(f => f.error).length;
      toast(errores ? `Datos actualizados; ${errores} archivo(s) no se pudieron leer` : 'Datos actualizados', errores ? 'error' : 'ok');
      if (hayResultado) buscar();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      delete b.dataset.ocupado;
      b.disabled = false;
      b.innerHTML = antes;
      cargarEstado();
    }
  }

  // ------------------------------------------------------------ sugerencias
  function cerrarSug() {
    $('ivSug').hidden = true;
    $('ivSug').innerHTML = '';
    sugerencias = [];
    activa = -1;
    $('ivQ').setAttribute('aria-expanded', 'false');
  }
  function pintarSug() {
    const caja = $('ivSug');
    if (!sugerencias.length) { cerrarSug(); return; }
    caja.innerHTML = sugerencias.map((s, i) => `<button type="button" role="option" data-i="${i}" class="${i === activa ? 'activa' : ''}"><b>${esc(s.valor)}</b><span>${s.tipo === 'familia' ? `Familia · ${s.codigos} código${s.codigos === 1 ? '' : 's'}` : `Código · familia ${esc(s.familia)}`}</span></button>`).join('');
    caja.hidden = false;
    $('ivQ').setAttribute('aria-expanded', 'true');
    caja.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      elegir(sugerencias[Number(b.getAttribute('data-i'))]);
    }));
  }
  function elegir(s) {
    $('ivQ').value = s.valor;
    cerrarSug();
    buscar();
  }
  function pedirSugerencias() {
    clearTimeout(temporizador);
    const q = clave($('ivQ').value);
    const turno = ++secuenciaSug;
    if (!q) { cerrarSug(); return; }
    temporizador = setTimeout(async () => {
      try {
        const r = await api('/api/inventario/sugerencias?q=' + encodeURIComponent(q));
        if (turno !== secuenciaSug) return;
        sugerencias = r.sugerencias || [];
        activa = -1;
        pintarSug();
      } catch (e) { if (turno === secuenciaSug) cerrarSug(); }
    }, 200);
  }

  // ------------------------------------------------------------ búsqueda
  async function buscar() {
    const q = clave($('ivQ').value);
    const categoria = $('ivCategoria').value;
    const color = $('ivColor').value;
    if (!q && !categoria && !color) { toast('Escribe una familia o un código, o elige un componente o un color', 'error'); $('ivQ').focus(); return; }
    cerrarSug();
    ++secuenciaSug;
    const turno = ++secuenciaBusqueda;
    const btn = $('ivBuscar');
    btn.disabled = true;
    $('ivResultado').innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-spinner fa-spin"></i> Buscando…</div>';
    try {
      const p = new URLSearchParams({ q, categoria, color });
      const r = await api('/api/inventario/buscar?' + p.toString());
      if (turno !== secuenciaBusqueda) return;
      pintarEstado(r.estado);
      pintarResultado(r, { q, categoria, color });
      hayResultado = true;
    } catch (e) {
      if (turno === secuenciaBusqueda) $('ivResultado').innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`;
    } finally { if (turno === secuenciaBusqueda) btn.disabled = false; }
  }

  function titulo(r, f) {
    const partes = [];
    if (f.q) partes.push(r.modo === 'familia' ? `Familia ${f.q}` : `Códigos con "${f.q}"`);
    if (f.categoria) partes.push(f.categoria);
    if (f.color) partes.push(`Color ${f.color}`);
    return partes.join(' · ') || 'Inventario';
  }

  function pintarResultado(r, f) {
    const cont = $('ivResultado');
    if (!r.filas.length) {
      cont.innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No hay códigos para <b>${esc(titulo(r, f))}</b>.</div>`;
      return;
    }
    const suma = (k) => r.filas.reduce((t, x) => t + (x[k] || 0), 0);
    const tot = { a15u: suma('a15u'), a15c: suma('a15c'), a3u: suma('a3u'), a3c: suma('a3c') };
    const familiaCol = r.modo !== 'familia';
    cont.innerHTML = `
      <div class="lt-res-cab"><h2>${esc(titulo(r, f))}</h2><span>${r.total.toLocaleString('es-CO')} código${r.total === 1 ? '' : 's'}</span></div>
      ${r.recortado ? `<div class="lt-aviso"><i class="fa-solid fa-circle-info"></i> Se muestran los primeros ${r.filas.length.toLocaleString('es-CO')} de ${r.total.toLocaleString('es-CO')} códigos. Usa una familia, un componente o un color para acotar.</div>` : ''}
      <div class="lt-resumen">
        <div class="lt-dato"><span>Almacén 15 · unidades</span><b>${und(tot.a15u)}</b></div>
        <div class="lt-dato"><span>Almacén 3 · unidades</span><b>${und(tot.a3u)}</b></div>
        <div class="lt-dato"><span>Total unidades</span><b>${und(tot.a15u + tot.a3u)}</b></div>
      </div>
      <div class="iv-tabla-caja">
        <table class="iv-tabla">
          <thead>
            <tr>
              <th rowspan="2" class="iv-cod">Código</th>
              ${familiaCol ? '<th rowspan="2">Familia</th>' : ''}
              <th rowspan="2">Componente</th>
              <th rowspan="2">Color</th>
              <th colspan="2" class="iv-grupo iv-a15">Almacén 15</th>
              <th colspan="2" class="iv-grupo iv-a3">Almacén 3</th>
            </tr>
            <tr>
              <th class="num iv-a15">Unidades</th><th class="num iv-a15">Canastas</th>
              <th class="num iv-a3">Unidades</th><th class="num iv-a3">Canastas</th>
            </tr>
          </thead>
          <tbody>${r.filas.map(x => `
            <tr>
              <td class="iv-cod">${esc(x.codigo)}${x.enControl2 ? '' : '<span class="iv-nota" title="Este código no está en Control2 (Almacén 3)">Solo en Almacén 15</span>'}</td>
              ${familiaCol ? `<td>${esc(x.familia)}</td>` : ''}
              <td>${esc(x.categoria)}</td>
              <td>${x.color ? `<span class="iv-color">${esc(x.color)}</span>` : ''}</td>
              <td class="num iv-a15">${und(x.a15u)}</td><td class="num iv-a15 iv-can">${can(x.a15c)}</td>
              <td class="num iv-a3">${und(x.a3u)}</td><td class="num iv-a3 iv-can">${can(x.a3c)}</td>
            </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr>
              <th colspan="${familiaCol ? 4 : 3}">Total${r.recortado ? ' (códigos mostrados)' : ''}</th>
              <td class="num iv-a15">${und(tot.a15u)}</td><td class="num iv-a15 iv-can">${can(tot.a15c)}</td>
              <td class="num iv-a3">${und(tot.a3u)}</td><td class="num iv-a3 iv-can">${can(tot.a3c)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p class="lt-ayuda">Celda vacía: el código no está en el inventario de ese almacén. El componente y la familia salen de Control2 (Almacén 3); para los códigos que solo están en Almacén 15 la familia se deduce del número del código.</p>`;
  }

  // ------------------------------------------------------------ eventos
  function enlazar() {
    const input = $('ivQ');
    input.addEventListener('input', pedirSugerencias);
    input.addEventListener('keydown', (e) => {
      if ($('ivSug').hidden || !sugerencias.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); activa = (activa + 1) % sugerencias.length; pintarSug(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); activa = (activa - 1 + sugerencias.length) % sugerencias.length; pintarSug(); }
      else if (e.key === 'Escape') cerrarSug();
      else if (e.key === 'Enter' && activa >= 0) { e.preventDefault(); elegir(sugerencias[activa]); }
    });
    input.addEventListener('blur', () => setTimeout(cerrarSug, 150));
    $('ivForm').addEventListener('submit', (e) => { e.preventDefault(); buscar(); });
    // Al cambiar un filtro se vuelve a buscar si ya hay algo que buscar.
    ['ivCategoria', 'ivColor'].forEach(id => $(id).addEventListener('change', () => {
      if (clave($('ivQ').value) || $('ivCategoria').value || $('ivColor').value) buscar();
    }));
    $('ivLimpiar').addEventListener('click', () => {
      $('ivQ').value = ''; $('ivCategoria').value = ''; $('ivColor').value = '';
      $('ivResultado').innerHTML = ''; hayResultado = false; cerrarSug(); $('ivQ').focus();
    });
    $('ivActualizar').addEventListener('click', actualizarDatos);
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
    } catch (e) {
      localStorage.removeItem('token');
      token = null;
      mostrarLogin();
      return;
    }
    usuarioActual = { id: me.id, nombre: me.nombre || me.usuario, rol: me.rol };
    await cargarPermisosDelUsuario();
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Inventario de almacenes.');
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
    cargarEstado();
    setTimeout(() => $('ivQ').focus(), 50);
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'inventario.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
