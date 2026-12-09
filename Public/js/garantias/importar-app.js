// ========================================================================
// Cargar Garantías: botón "Importar desde app de Garantías" (09/12/2026,
// pedido por Julio). Mismo proceso que scripts/importar_garantias_app.js:
//   1) se elige el respaldo-garantias-....json de la app de Garantías;
//   2) simulación (no cambia nada): qué se cargaría, qué ya estaba, qué
//      sigue sin revisar en la otra app y qué cambió de decisión;
//   3) "Cargar": copia de la base y carga (con 'Actualizar también estos
//      estados' solo si se marca).
// Solo con 'garantias.importar' (el servidor también lo exige).
// Backend: POST /api/garantias/importar-app/simular y /aplicar.
// Usa de la página: token, tienePermiso(), escapeHtml() y cargarGarantias().
// ========================================================================
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  let archivo = null;
  let simulacion = null;
  let ocupado = false;

  function fechaRespaldo(iso) {
    const d = new Date(iso);
    return isNaN(d) ? esc(iso || '—') : esc(d.toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
  }

  function mensaje(html, tipo) {
    const m = $('impMsg');
    m.className = 'imp-msg' + (tipo ? ' ' + tipo : '');
    m.innerHTML = html;
    m.hidden = !html;
  }

  async function enviar(ruta, extra) {
    const fd = new FormData();
    fd.append('archivo', archivo);
    Object.entries(extra || {}).forEach(([k, v]) => fd.append(k, v));
    const res = await fetch('/api/garantias/importar-app/' + ruta, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }

  function botonCargar() {
    const b = $('impCargar');
    const t = simulacion ? simulacion.totales : null;
    const conEstados = $('impActualizarEstados') && $('impActualizarEstados').checked;
    const nuevos = t ? t.nuevos : 0, cambios = t && conEstados ? t.cambios : 0;
    b.disabled = ocupado || !(nuevos || cambios);
    const partes = [];
    if (nuevos) partes.push(`${nuevos} ítem${nuevos === 1 ? '' : 's'}`);
    if (cambios) partes.push(`${cambios} estado${cambios === 1 ? '' : 's'}`);
    b.innerHTML = `<i class="fa-solid fa-file-import"></i> ${partes.length ? 'Cargar ' + partes.join(' y ') : 'Nada para cargar'}`;
  }

  function pintarSimulacion(s) {
    const t = s.totales;
    const filas = s.filas.filter(f => f.nuevos || f.sinRevisar);
    const sinCambios = s.filas.length - filas.length;
    let html = `<div class="imp-resumen">
      <div><b>${esc(s.archivo)}</b> · respaldo generado el ${fechaRespaldo(s.respaldo.fecha)} · ${s.respaldo.remisiones} remisiones</div>
      <div class="imp-cifras">
        <span class="imp-cifra nuevo"><b>${t.nuevos}</b> nuevos para cargar</span>
        <span class="imp-cifra"><b>${t.yaCargados}</b> ya cargados antes</span>
        <span class="imp-cifra pend"><b>${t.sinRevisar}</b> sin revisar en la otra app</span>
      </div>
    </div>`;
    if (!t.nuevos && !t.cambios) {
      html += `<div class="imp-aviso">Este respaldo no trae nada nuevo. Si ya hay remisiones nuevas en la app de Garantías, genera allá un respaldo nuevo y vuelve a elegirlo.${t.sinRevisar ? ' Los ítems sin revisar se cargan cuando Calidad los marque como aceptados o rechazados en la otra app.' : ''}</div>`;
    }
    if (filas.length) {
      html += `<div class="imp-tabla-wrap"><table class="imp-tabla">
        <thead><tr><th>Remisión app</th><th>Cliente</th><th>Estado app</th><th>Nuevos</th><th>Ya cargados</th><th>Sin revisar</th><th>Garantía</th></tr></thead>
        <tbody>${filas.map(f => `<tr>
          <td>${esc(f.codigo)}</td><td>${esc(f.cliente)}</td><td>${esc(f.estadoApp)}</td>
          <td class="num ${f.nuevos ? 'nuevo' : ''}">${f.nuevos}</td><td class="num">${f.yaCargados}</td><td class="num ${f.sinRevisar ? 'pend' : ''}">${f.sinRevisar}</td>
          <td>${esc(f.garantia)}${f.garantiaAprox ? ' <small>(aprox.)</small>' : ''}</td></tr>`).join('')}</tbody>
      </table></div>`;
    }
    if (sinCambios) html += `<p class="imp-nota">${sinCambios} remisi${sinCambios === 1 ? 'ón' : 'ones'} ya estaban completas y no se muestran.</p>`;
    if (s.sinEnlazar.length) html += `<p class="imp-nota"><b>Referencias que no están en la tabla única</b> (se cargan sin enlazar): ${s.sinEnlazar.map(r => `${esc(r.referencia)} (${r.cantidad})`).join(', ')}</p>`;
    if (s.motivosSinCausal.length) html += `<p class="imp-nota"><b>Motivos sin causal asignada</b> (quedan con Problema vacío): ${s.motivosSinCausal.map(m => `${esc(m.motivo)} (${m.cantidad})`).join(', ')}</p>`;
    if (s.cambios.length) {
      html += `<div class="imp-cambios">
        <p><b>${s.cambios.length} ítem${s.cambios.length === 1 ? '' : 's'} ya cargado${s.cambios.length === 1 ? '' : 's'} cambiaron de decisión en la otra app:</b></p>
        <ul>${s.cambios.map(c => `<li>Registro #${esc(c.id)} · ${esc(c.referencia)} (remisión app ${esc(c.remision)}): aquí <b>${esc(c.de)}</b>, en la otra app <b>${esc(c.a)}</b></li>`).join('')}</ul>
        <label class="imp-check"><input type="checkbox" id="impActualizarEstados"> Actualizar también estos estados</label>
      </div>`;
    }
    $('impResultado').innerHTML = html;
    const chk = $('impActualizarEstados');
    if (chk) chk.addEventListener('change', botonCargar);
    botonCargar();
  }

  async function simular() {
    if (!archivo) return;
    ocupado = true; simulacion = null; botonCargar();
    mensaje('');
    $('impResultado').innerHTML = '<p class="imp-nota"><i class="fa-solid fa-spinner fa-spin"></i> Revisando el respaldo…</p>';
    try {
      simulacion = await enviar('simular');
      pintarSimulacion(simulacion);
    } catch (e) {
      $('impResultado').innerHTML = '';
      mensaje(esc(e.message), 'error');
    } finally {
      ocupado = false; botonCargar();
    }
  }

  async function cargar() {
    if (!simulacion || ocupado) return;
    const conEstados = !!($('impActualizarEstados') && $('impActualizarEstados').checked);
    const t = simulacion.totales;
    const texto = `Se va a hacer una copia de la base y luego se cargarán ${t.nuevos} ítem(s)`
      + (conEstados && t.cambios ? ` y se actualizarán ${t.cambios} estado(s)` : '') + '. ¿Continuar?';
    if (!confirm(texto)) return;
    ocupado = true; botonCargar();
    mensaje('<i class="fa-solid fa-spinner fa-spin"></i> Cargando…');
    try {
      const r = await enviar('aplicar', { actualizarEstados: conEstados ? '1' : '0' });
      if (r.nadaNuevo) {
        mensaje('No había nada nuevo para cargar (alguien ya lo había cargado).', 'aviso');
      } else {
        const lista = (r.cargadas || []).map(c => `<li><b>${esc(c.noGarantia)}</b>: ${c.items} ítem${c.items === 1 ? '' : 's'} de la remisión ${esc(c.codigo)} (${esc(c.cliente)})</li>`).join('');
        mensaje(`<b>Listo.</b> ${(r.cargadas || []).reduce((s, c) => s + c.items, 0)} ítem(s) cargados`
          + (r.estadosActualizados ? ` y ${r.estadosActualizados} estado(s) actualizados` : '') + '.'
          + (lista ? `<ul>${lista}</ul>` : '') + (r.copia ? `<small>Copia de la base: ${esc(r.copia)}</small>` : ''), 'ok');
      }
      simulacion = null;
      $('impResultado').innerHTML = '';
      if (typeof cargarGarantias === 'function' && ['garantias.ver', 'garantias.editar', 'garantias.eliminar'].some(p => tienePermiso(p))) cargarGarantias();
    } catch (e) {
      mensaje(esc(e.message) + ' No se cargó nada.', 'error');
    } finally {
      ocupado = false; botonCargar();
    }
  }

  function abrir() {
    archivo = null; simulacion = null;
    $('impArchivo').value = '';
    $('impArchivoNombre').textContent = 'Ningún archivo elegido';
    $('impResultado').innerHTML = '';
    mensaje('');
    botonCargar();
    $('modalImportarApp').classList.add('active');
  }
  function cerrar() {
    if (ocupado) return;
    $('modalImportarApp').classList.remove('active');
  }

  document.addEventListener('DOMContentLoaded', () => {
    const btn = $('btnImportarApp');
    if (!btn) return;
    btn.addEventListener('click', abrir);
    $('impCerrar').addEventListener('click', cerrar);
    $('impCancelar').addEventListener('click', cerrar);
    $('impCargar').addEventListener('click', cargar);
    $('impArchivo').addEventListener('change', () => {
      archivo = $('impArchivo').files[0] || null;
      $('impArchivoNombre').textContent = archivo ? archivo.name : 'Ningún archivo elegido';
      simular();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('modalImportarApp').classList.contains('active')) cerrar(); });
  });

  // La página llama esto al cargar los permisos.
  window.mostrarBotonImportarApp = function () {
    const btn = $('btnImportarApp');
    if (btn) btn.style.display = tienePermiso('garantias.importar') ? '' : 'none';
  };
})();
