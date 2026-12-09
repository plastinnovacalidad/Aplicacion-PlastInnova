// ========================================================================
// Nuevo muestreo — formulario ÚNICO (MIGRACIÓN #59, 24/11/2026). Solo hay un
// tipo de muestreo: la Auditoría Final ISO 2859-1.
//   - Cantidad total = lo que lleva el lote hasta ese momento. Si el lote
//     sigue en proceso, se puede volver a auditar más tarde con la cantidad
//     nueva; el estado del lote es el de la última auditoría.
//   - Máquina, área, turno y operario son opcionales (el turno sale de la
//     hora; máquina y área se recuerdan en este equipo).
//   - Si es de proveedor, se escribe en la observación de la auditoría.
// El inspector es el usuario de la sesión.
// ========================================================================
const Iso2859Revision = {
  _turnoSegunHora() {
    const h = new Date().getHours();
    if (h >= 6 && h < 14) return 'Manana';
    if (h >= 14 && h < 22) return 'Tarde';
    return 'Noche';
  },

  async renderNuevoMuestreo() {
    const cont = document.getElementById('iso2859Content');
    const recordado = IsoRecordar.leer();
    this._loteExistente = null;

    let areas = [];
    try { areas = await isoFetch('/api/iso2859/areas').then(r => r.json()); } catch (e) { areas = []; }
    if (!Array.isArray(areas)) areas = [];
    const turno = this._turnoSegunHora();

    cont.innerHTML = `
      <div class="card iso-form" style="max-width:860px; margin:0 auto; width:100%;">
        <h2><i class="fa-solid fa-clipboard-check"></i> Nuevo muestreo</h2>
        <p style="color:#718096; margin:-0.5rem 0 1rem;">Auditoría final ISO 2859-1. Si el lote sigue en proceso, pon las piezas que lleva hasta ahora.</p>

        <form id="form-muestreo" autocomplete="off">
          <div class="iso-grid-2">
            <div class="form-group" style="position:relative;">
              <label>Lote *</label>
              <input type="text" id="rv-lote-input" required placeholder="Escribe el lote (si ya existe, se llena solo)">
              <div id="rv-autocomplete-list" class="autocomplete-list" style="display:none;"></div>
            </div>
            <div class="form-group" style="position:relative;">
              <label>Referencia *</label>
              <input type="text" id="rv-referencia" required placeholder="Escribe para buscar...">
              <div id="rv-ref-lista" class="autocomplete-list" style="display:none;"></div>
              <div class="iso-auto-desc" id="rv-ref-desc"></div>
            </div>
          </div>

          <div id="rv-resumen-lote" style="display:none; margin-bottom:1rem;"></div>

          <div class="iso-grid-2">
            <div class="form-group">
              <label>Cantidad total (lo que lleva el lote) *</label>
              <input type="number" id="rv-cantidad" required min="1" inputmode="numeric">
            </div>
            <div class="form-group">
              <label>Inspector</label>
              <input type="text" value="${escapeHtml(usuarioActual.nombre)}" readonly>
            </div>
          </div>

          <div id="rv-plan" class="iso-plan-linea" style="display:none;"></div>

          <div class="iso-grid-3">
            <div class="form-group">
              <label>Máquina</label>
              <input type="text" id="rv-maquina" placeholder="Opcional" value="${escapeHtml(recordado.maquina || '')}">
            </div>
            <div class="form-group">
              <label>Área</label>
              <select id="rv-area">
                <option value="">Sin área</option>
                ${areas.filter(a => a.estado !== 'Inactivo').map(a => `<option value="${escapeHtml(a.nombre)}" ${a.nombre === recordado.area ? 'selected' : ''}>${escapeHtml(a.nombre)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label>Turno</label>
              <select id="rv-turno">
                <option value="Manana" ${turno === 'Manana' ? 'selected' : ''}>Mañana</option>
                <option value="Tarde" ${turno === 'Tarde' ? 'selected' : ''}>Tarde</option>
                <option value="Noche" ${turno === 'Noche' ? 'selected' : ''}>Noche</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label>Operario</label>
            <input type="text" id="rv-operario" placeholder="Opcional">
          </div>

          <div class="iso-tipos uno">
            <button type="submit" class="iso-tipo-btn final"><i class="fa-solid fa-flag-checkered"></i> Iniciar muestreo<small>ISO 2859-1</small></button>
          </div>
        </form>
      </div>
    `;

    this._configurarAutocompletarLote();
    this._configurarAutocompletarReferencia();

    let debouncePlan;
    const recalcular = () => { clearTimeout(debouncePlan); debouncePlan = setTimeout(() => this.actualizarPlan(), 350); };
    document.getElementById('rv-cantidad').addEventListener('input', recalcular);
    document.getElementById('rv-referencia').addEventListener('change', recalcular);

    document.getElementById('form-muestreo').addEventListener('submit', (e) => {
      e.preventDefault();
      this.enviar();
    });

    // Desde el Dashboard ("Nueva auditoría") llega el lote ya elegido.
    const params = Iso2859App.navigateParams || {};
    if (params.idLote) await this.cargarLote(params.idLote);
  },

  // Muestra con qué plan se va a hacer la auditoría (lo calcula el servidor
  // con el plan y el tipo de inspección de la referencia).
  async actualizarPlan() {
    const caja = document.getElementById('rv-plan');
    if (!caja) return;
    const cant = parseInt(document.getElementById('rv-cantidad').value, 10);
    const referencia = document.getElementById('rv-referencia').value.trim();
    if (!cant || cant <= 0) { caja.style.display = 'none'; return; }
    try {
      const res = await isoFetchJSON('/api/iso2859/muestreos/calcular-iso', { method: 'POST', body: JSON.stringify({ cantidad_lote: cant, referencia }) });
      if (!res.ok) { caja.style.display = 'none'; return; }
      const p = await res.json();
      caja.innerHTML = Iso2859Revision.textoPlan(p);
      caja.style.display = 'block';
    } catch (e) { caja.style.display = 'none'; }
  },

  // Texto corto del plan (se usa aquí y en la Auditoría Final).
  textoPlan(p) {
    const nca = (v) => Number(v).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 3 });
    return `<strong>Auditoría final:</strong> plan ${escapeHtml(p.plan || 'General')} · <span class="iso-chip ${escapeHtml(p.tipo_inspeccion)}">${escapeHtml(p.tipo_inspeccion)}</span> · Nivel ${escapeHtml(p.nivel)} · Letra <strong>${escapeHtml(p.letra)}</strong> · Muestra <strong>${p.n}</strong>${p.cien_por_ciento ? ' (100 % del lote)' : ''}<br>
      Críticos: tolerancia cero (Ac 0 / Re 1) · Mayores NCA ${nca(p.nca.mayor)}: Ac ${p.ac.mayor} / Re ${p.re.mayor} · Menores NCA ${nca(p.nca.menor)}: Ac ${p.ac.menor} / Re ${p.re.menor}`;
  },

  _configurarAutocompletarLote() {
    const input = document.getElementById('rv-lote-input');
    const list = document.getElementById('rv-autocomplete-list');
    let debounce;
    input.addEventListener('input', () => {
      clearTimeout(debounce);
      if (this._loteExistente && input.value.trim() !== this._loteExistente) {
        this._loteExistente = null;
        document.getElementById('rv-resumen-lote').style.display = 'none';
      }
      debounce = setTimeout(async () => {
        const val = input.value.trim();
        if (val.length < 2) { list.style.display = 'none'; return; }
        const res = await isoFetch(`/api/iso2859/lotes/buscar?q=${encodeURIComponent(val)}`);
        const lotes = res.ok ? await res.json() : [];
        if (!lotes || lotes.length === 0) { list.style.display = 'none'; return; }
        list.innerHTML = lotes.map((l, i) => `
          <div class="autocomplete-item" data-i="${i}">
            <strong>${escapeHtml(l.id_lote)}</strong><br>
            <small>${escapeHtml(l.referencia)} | Cant: ${l.cantidad_total} | Máq: ${escapeHtml(l.maquina || '-')} | ${escapeHtml((l.estado_final || 'Pendiente').replace(/_/g, ' '))}</small>
          </div>
        `).join('');
        list.querySelectorAll('.autocomplete-item').forEach(el => {
          el.addEventListener('mousedown', (ev) => { ev.preventDefault(); this.cargarLote(lotes[Number(el.dataset.i)].id_lote); });
        });
        list.style.display = 'block';
      }, 300);
    });
    input.addEventListener('blur', () => setTimeout(() => { list.style.display = 'none'; }, 150));
  },

  _configurarAutocompletarReferencia() {
    const input = document.getElementById('rv-referencia');
    const lista = document.getElementById('rv-ref-lista');
    let debounce;
    // 02/12/2026 (Julio: tardaba en mostrar las referencias): solo se pinta
    // la respuesta de lo último que se escribió (antes podían llegar
    // desordenadas) y lo ya buscado en esta pantalla no se vuelve a pedir.
    let secuencia = 0;
    const cache = new Map();
    input.addEventListener('input', () => {
      clearTimeout(debounce);
      document.getElementById('rv-ref-desc').textContent = '';
      const val = input.value.trim();
      const turno = ++secuencia;
      if (val.length < 2) { lista.style.display = 'none'; return; }
      const pintar = (refs) => {
        if (turno !== secuencia) return;
        if (!refs || refs.length === 0) { lista.style.display = 'none'; return; }
        lista.innerHTML = refs.map((r, i) => `
          <div class="autocomplete-item" data-i="${i}">
            <strong>${escapeHtml(r.nombre)}</strong> <span class="iso-chip ${escapeHtml(r.tipo_inspeccion || 'Normal')}">${escapeHtml(r.tipo_inspeccion || 'Normal')}</span><br>
            <small>${escapeHtml(r.descripcion || r.tipo_producto || '')}</small>
          </div>
        `).join('');
        lista.querySelectorAll('.autocomplete-item').forEach(el => {
          el.addEventListener('mousedown', (ev) => { ev.preventDefault(); this.seleccionarReferencia(refs[Number(el.dataset.i)]); });
        });
        lista.style.display = 'block';
      };
      const clave = val.replace(/[A-Z]+/g, (m) => m.toLowerCase());
      if (cache.has(clave)) { pintar(cache.get(clave)); return; }
      debounce = setTimeout(async () => {
        try {
          const res = await isoFetch(`/api/iso2859/catalogos/referencias?q=${encodeURIComponent(val)}`);
          const refs = res.ok ? await res.json() : [];
          if (Array.isArray(refs) && refs.length) {
            if (cache.size > 200) cache.clear();
            cache.set(clave, refs);
          }
          pintar(refs);
        } catch (e) { /* sin conexión: se deja la lista como está */ }
      }, 250);
    });
    input.addEventListener('blur', () => setTimeout(() => { lista.style.display = 'none'; }, 150));
  },

  seleccionarReferencia(r) {
    document.getElementById('rv-referencia').value = r.nombre;
    document.getElementById('rv-ref-desc').textContent = r.descripcion || '';
    document.getElementById('rv-ref-lista').style.display = 'none';
    this.actualizarPlan();
  },

  // Lote existente: llena los datos; la cantidad se puede actualizar (lo
  // que lleve ahora el lote).
  async cargarLote(idLote) {
    const res = await isoFetch(`/api/iso2859/lotes/${encodeURIComponent(idLote)}`);
    if (!res.ok) return;
    const lote = await res.json();
    this._loteExistente = lote.id_lote;
    this._moduloLote = lote.modulo;
    document.getElementById('rv-lote-input').value = lote.id_lote;
    document.getElementById('rv-referencia').value = lote.referencia;
    document.getElementById('rv-cantidad').value = lote.cantidad_total;
    document.getElementById('rv-autocomplete-list').style.display = 'none';
    if (lote.maquina) document.getElementById('rv-maquina').value = lote.maquina;
    this.mostrarResumenLote(lote);
    this.actualizarPlan();
  },

  mostrarResumenLote(lote) {
    const auditorias = (lote.muestreos || []).filter(m => m.tipo === 'Final');
    const estado = lote.estado_final || 'Pendiente';
    let html = `<div class="alert ${estado === 'Pendiente' ? 'alert-info' : 'alert-warning'}"><strong>Este lote ya existe</strong> (estado ${escapeHtml(estado.replace(/_/g, ' '))}). Auditorías: ${auditorias.length}.`;
    if (auditorias.length > 0) {
      const ultima = auditorias[auditorias.length - 1];
      html += `<br>Última: ${escapeHtml(String(ultima.fecha_hora || '').slice(0, 16))} con ${ultima.cantidad_lote ?? lote.cantidad_total} piezas, por ${escapeHtml(ultima.analista)} (${escapeHtml(ultima.decision)}).`;
    }
    html += '<br>Actualiza la cantidad con lo que lleva ahora; el estado del lote será el de esta nueva auditoría.</div>';
    const div = document.getElementById('rv-resumen-lote');
    div.innerHTML = html;
    div.style.display = 'block';
  },

  async enviar() {
    const form = document.getElementById('form-muestreo');
    if (form.dataset.enviando === '1') return;
    const loteId = document.getElementById('rv-lote-input').value.trim();
    const referencia = document.getElementById('rv-referencia').value.trim();
    const cantidad = parseInt(document.getElementById('rv-cantidad').value, 10);
    if (!loteId || !referencia || !cantidad || cantidad <= 0) { alert('Completa lote, referencia y cantidad.'); return; }

    const maquina = document.getElementById('rv-maquina').value.trim();
    const area = document.getElementById('rv-area').value;
    const turno = document.getElementById('rv-turno').value;
    const operario = document.getElementById('rv-operario').value.trim();

    form.dataset.enviando = '1';
    const boton = form.querySelector('.iso-tipo-btn');
    boton.disabled = true;
    const reactivar = () => { form.dataset.enviando = '0'; boton.disabled = false; };

    try {
      // Un lote existente conserva su módulo (los viejos de proveedor eran
      // 'Recepcion'); los nuevos quedan como 'Produccion'.
      const modulo = (this._loteExistente === loteId && this._moduloLote) ? this._moduloLote : 'Produccion';
      const resLote = await isoFetchJSON('/api/iso2859/lotes', {
        method: 'POST',
        body: JSON.stringify({ id_lote: loteId, referencia, modulo, cantidad_total: cantidad, maquina: maquina || null }),
      });
      const dataLote = await resLote.json().catch(() => ({}));
      if (!resLote.ok) { alert('Error guardando el lote: ' + (dataLote.error || 'Desconocido')); reactivar(); return; }

      IsoRecordar.guardar({ maquina, area });
      Iso2859App.navigate('muestreo', {
        idLote: loteId,
        tipo: 'Final',
        turno,
        area: area || null,
        operario: operario || null,
      });
    } catch (e) {
      alert('No se pudo continuar (revisa tu conexión). Intenta de nuevo.');
      reactivar();
    }
  },

  // Desde el Dashboard: abre el formulario con ese lote ya cargado.
  verLoteExistente(idLote) {
    Iso2859App.navigate('nuevo-muestreo', { idLote });
  },
};
