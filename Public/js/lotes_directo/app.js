// ========================================================================
// Consulta de lotes (03/12/2026, pedido por Julio).
//
// No usa Lotes General.xlsx ni Excel: el
// servidor lee directamente los 8 libros de producción de la NAS (Fábricas
// 1 a 4, Inyección, Superficie SMD, Cableado y Cromado) con las mismas
// reglas de Power Query, más Fábrica 2 y la columna Origen. "Actualizar
// datos" vuelve a leer solo los libros que cambiaron.
// Backend: routes/lotesDirecto.js y utils/lotesDirecto.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['lotes.consultar', 'lotes.actualizar'];
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  let puedeActualizar = false;
  let sugerencias = [];
  let activa = -1;
  let secuenciaSug = 0;
  let temporizador = null;
  let consultaEstado = null;

  // ------------------------------------------------------------ utilidades
  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('ltToast');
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
  // Valor de una celda para mostrar: fechas dd/mm/aaaa, números con miles.
  function mostrarValor(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v.toLocaleString('es-CO');
    const s = String(v);
    const f = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (f) return `${f[3]}/${f[2]}/${f[1]}`;
    return s;
  }

  // ------------------------------------------------------------ estado de los libros
  // 19/12/2026 (Fase 4): lo leído también se guarda en la tabla de lotes de la base.
  function baseTexto(b) {
    if (!b || !b.guardadoEn) return b && b.guardando ? ' · guardando en la base…' : '';
    return ` · en la base: ${Number(b.lotes || 0).toLocaleString('es-CO')} (${esc(fechaHora(b.guardadoEn))})`;
  }
  function pintarEstado(e) {
    if (!e) return;
    if (e.actualizando && !e.actualizado) $('ltEstadoTexto').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Leyendo los libros de producción…';
    else if (e.actualizado) $('ltEstadoTexto').innerHTML = `<i class="fa-solid fa-database"></i> Datos leídos: <b>${esc(fechaHora(e.actualizado))}</b> · ${e.lotes.toLocaleString('es-CO')} lotes${baseTexto(e.base)}${e.actualizando ? ' · <i class="fa-solid fa-spinner fa-spin"></i> actualizando…' : ''}`;
    const conError = (e.origenes || []).filter(o => o.error);
    const errorBase = e.base && e.base.error;
    $('ltAviso').hidden = !conError.length && !errorBase;
    $('ltAviso').innerHTML = conError.map(o => `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>${esc(o.nombre)}:</b> ${esc(o.error)}${o.registros ? ` Se muestran los datos leídos antes (${o.registros.toLocaleString('es-CO')} registros).` : ''}</div>`).join('')
      + (errorBase ? `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>Tabla de lotes:</b> ${esc(errorBase)} La consulta sigue funcionando; vuelve a tocar "Actualizar datos".</div>` : '');
    $('ltOrigenesLista').innerHTML = `<table class="lt-tabla-or"><thead><tr><th>Origen</th><th>Guardado en la NAS</th><th class="num">Registros</th></tr></thead><tbody>${(e.origenes || []).map(o => `
      <tr><td>${esc(o.nombre)}<span class="archivo">${esc(o.archivo)}</span>${o.error ? `<span class="error">${esc(o.error)}</span>` : ''}</td>
      <td>${o.modificado ? esc(fechaHora(o.modificado)) : '—'}</td><td class="num">${o.registros.toLocaleString('es-CO')}</td></tr>`).join('')}</tbody></table>`;
    const b = $('ltActualizar');
    b.style.display = puedeActualizar ? '' : 'none';
    if (!b.dataset.ocupado) b.disabled = !!e.actualizando;
  }

  async function cargarEstado() {
    try {
      const e = await api('/api/consulta-lotes-directo/estado');
      puedeActualizar = !!e.puedeActualizar;
      pintarEstado(e);
      // Mientras el servidor lee el archivo la primera vez, se vuelve a preguntar.
      clearTimeout(consultaEstado);
      if (e.actualizando || !e.actualizado) consultaEstado = setTimeout(cargarEstado, 2000);
    } catch (err) {
      $('ltEstadoTexto').textContent = err.message;
    }
  }

  async function actualizarArchivo() {
    const b = $('ltActualizar');
    const antes = b.innerHTML;
    b.dataset.ocupado = '1';
    b.disabled = true;
    b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Actualizando…';
    try {
      const r = await api('/api/consulta-lotes-directo/actualizar', { method: 'POST' });
      pintarEstado(r.estado);
      const errores = (r.estado.origenes || []).filter(o => o.error).length;
      toast(errores ? `Datos actualizados; ${errores} libro(s) no se pudieron leer` : 'Datos actualizados', errores ? 'error' : 'ok');
      const lote = clave($('ltLote').value);
      if (lote && $('ltResultado').innerHTML) buscar(lote);
    } catch (e) {
      if (e.data && e.data.estado) pintarEstado(e.data.estado);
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
    $('ltSug').hidden = true;
    $('ltSug').innerHTML = '';
    sugerencias = [];
    activa = -1;
    $('ltLote').setAttribute('aria-expanded', 'false');
  }
  function pintarSug() {
    const caja = $('ltSug');
    if (!sugerencias.length) { cerrarSug(); return; }
    caja.innerHTML = sugerencias.map((s, i) => `<button type="button" role="option" data-i="${i}" class="${i === activa ? 'activa' : ''}"><b>${esc(s.lote)}</b><span>${esc(s.referencia || '')} · ${esc((s.origenes || []).join(', '))}${s.registros > 1 ? ` · ${s.registros} registros` : ''}</span></button>`).join('');
    caja.hidden = false;
    $('ltLote').setAttribute('aria-expanded', 'true');
    caja.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      elegir(sugerencias[Number(b.getAttribute('data-i'))]);
    }));
  }
  function elegir(s) {
    $('ltLote').value = s.lote;
    cerrarSug();
    buscar(s.lote);
  }
  function pedirSugerencias() {
    clearTimeout(temporizador);
    const q = clave($('ltLote').value);
    const turno = ++secuenciaSug;
    if (q.length < 3) { cerrarSug(); return; }
    temporizador = setTimeout(async () => {
      try {
        const r = await api('/api/consulta-lotes-directo/sugerencias?q=' + encodeURIComponent(q));
        if (turno !== secuenciaSug) return;
        sugerencias = r.sugerencias || [];
        activa = -1;
        pintarSug();
      } catch (e) { if (turno === secuenciaSug) cerrarSug(); }
    }, 200);
  }

  // ------------------------------------------------------------ búsqueda
  async function buscar(lote) {
    lote = clave(lote);
    if (!lote) { toast('Escribe el lote', 'error'); $('ltLote').focus(); return; }
    cerrarSug();
    ++secuenciaSug;
    const btn = $('ltBuscar');
    btn.disabled = true;
    $('ltResultado').innerHTML = '<div class="lt-vacio"><i class="fa-solid fa-spinner fa-spin"></i> Buscando…</div>';
    try {
      const r = await api('/api/consulta-lotes-directo/buscar?lote=' + encodeURIComponent(lote));
      pintarEstado(r.estado);
      pintarResultado(r);
    } catch (e) {
      $('ltResultado').innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`;
    } finally { btn.disabled = false; }
  }

  function pintarResultado(r) {
    const cont = $('ltResultado');
    if (!r.filas.length) {
      cont.innerHTML = `<div class="lt-vacio"><i class="fa-solid fa-circle-question"></i> No se encontró el lote <b>${esc(r.lote)}</b> en los libros de producción.</div>`;
      return;
    }
    const iCant = r.columnas.findIndex(c => clave(c) === 'CANTIDAD');
    const iRef = r.columnas.findIndex(c => clave(c) === 'REFERENCIA');
    const iLote = r.columnas.findIndex(c => clave(c) === 'LOTE');
    const iOrigen = r.columnas.findIndex(c => clave(c) === 'ORIGEN');
    let resumen = '';
    if (r.filas.length > 1) {
      const refs = iRef >= 0 ? [...new Set(r.filas.map(f => f[iRef]).filter(Boolean))] : [];
      const total = iCant >= 0 ? r.filas.reduce((t, f) => t + (typeof f[iCant] === 'number' ? f[iCant] : 0), 0) : null;
      resumen = `<div class="lt-resumen">
        <div class="lt-dato"><span>Registros</span><b>${r.filas.length.toLocaleString('es-CO')}</b></div>
        ${total != null ? `<div class="lt-dato"><span>Cantidad total</span><b>${total.toLocaleString('es-CO')}</b></div>` : ''}
        ${refs.length ? `<div class="lt-dato"><span>${refs.length === 1 ? 'Referencia' : 'Referencias'}</span><b>${esc(refs.join(', '))}</b></div>` : ''}
        ${iOrigen >= 0 ? `<div class="lt-dato"><span>Origen</span><b>${esc([...new Set(r.filas.map(f => f[iOrigen]))].join(', '))}</b></div>` : ''}
      </div>`;
    }
    cont.innerHTML = `
      <div class="lt-res-cab"><h2>${esc(r.lote)}</h2><span>${r.filas.length === 1 ? '1 registro' : r.filas.length.toLocaleString('es-CO') + ' registros'}</span></div>
      ${resumen}
      <div class="lt-registros">${r.filas.map((f, n) => `
        <section class="lt-registro" aria-label="Registro ${n + 1}">
          <div class="lt-registro-cab"><span class="lt-registro-num">${r.filas.length > 1 ? `Registro ${n + 1}` : ''}</span>${iOrigen >= 0 ? `<span class="lt-chip-origen"><i class="fa-solid fa-industry"></i> ${esc(f[iOrigen])}</span>` : ''}</div>
          <dl class="lt-campos">${r.columnas.map((c, i) => {
            if (i === iLote || i === iOrigen) return '';
            const v = mostrarValor(f[i]);
            return `<div><dt>${esc(c)}</dt><dd class="${v == null ? 'vacio' : ''}">${v == null ? '—' : esc(v)}</dd></div>`;
          }).join('')}</dl>
        </section>`).join('')}
      </div>`;
  }

  // ------------------------------------------------------------ eventos
  function enlazar() {
    const input = $('ltLote');
    input.addEventListener('input', pedirSugerencias);
    input.addEventListener('keydown', (e) => {
      if ($('ltSug').hidden || !sugerencias.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); activa = (activa + 1) % sugerencias.length; pintarSug(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); activa = (activa - 1 + sugerencias.length) % sugerencias.length; pintarSug(); }
      else if (e.key === 'Escape') cerrarSug();
      else if (e.key === 'Enter' && activa >= 0) { e.preventDefault(); elegir(sugerencias[activa]); }
    });
    input.addEventListener('blur', () => setTimeout(cerrarSug, 150));
    $('ltForm').addEventListener('submit', (e) => { e.preventDefault(); buscar(input.value); });
    $('ltActualizar').addEventListener('click', actualizarArchivo);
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
      alert('No tienes permiso para acceder al módulo Consulta de lotes.');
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
    setTimeout(() => $('ltLote').focus(), 50);
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'lotes_directo.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
