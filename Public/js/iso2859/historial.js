// ========================================================================
// Historial (MIGRACIÓN #58: un solo módulo; #59: solo Auditoría Final). Dos vistas:
//   - Muestreos: un renglón por muestreo con las columnas de la planilla de
//     Calidad (Id, Responsable, Fecha, Hora, Lote, Referencia, Cantidad
//     total, Plan, Tipo de inspección, Nivel, Letra, Muestra, NCA, Cantidad
//     muestra, Ac, Re, No conformes, Aceptación, % no conformidad,
//     Criticidad, Tratamiento, Observación). Exporta a CSV. La cantidad
//     total es la que tenía el lote al hacer esa auditoría. El proveedor,
//     si aplica, va en la observación.
//   - Lotes: la tabla de siempre con sus acciones (ver, PDF, cerrar,
//     reclasificar, reparar).
// ========================================================================
const Iso2859Historial = {
  lotes: [],
  muestreos: [],
  vista: 'muestreos',

  _nca(v) { return v == null ? '' : Number(v).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 3 }); },
  _fecha(fh) { return fh ? String(fh).replace('T', ' ').split(' ')[0] : ''; },
  _hora(fh) { const p = fh ? String(fh).replace('T', ' ').split(' ') : []; return p[1] ? p[1].slice(0, 5) : ''; },
  _tratamiento(m) {
    if (m.estado_final === 'Reclasificado') return 'Reclasificado';
    if (m.estado_final === 'Reparacion') return 'En reparación';
    return '';
  },
  _porcentaje(m) {
    const n = Number(m.cantidad_muestreada) || 0;
    return n ? (Number(m.no_conformes || 0) * 100 / n) : 0;
  },

  async render() {
    const cont = document.getElementById('iso2859Content');
    cont.innerHTML = `
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:1rem; flex-wrap:wrap; margin-bottom:1rem;">
          <h2 style="margin:0;"><i class="fa-solid fa-table-list"></i> Historial</h2>
          <div class="iso-segmento" id="hi-vista" style="margin:0; min-width:320px;">
            <button type="button" data-vista="muestreos" class="${this.vista === 'muestreos' ? 'activo' : ''}"><i class="fa-solid fa-vial"></i> Muestreos</button>
            <button type="button" data-vista="lotes" class="${this.vista === 'lotes' ? 'activo' : ''}"><i class="fa-solid fa-boxes-stacked"></i> Lotes</button>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:0.8rem; margin-bottom:1.2rem;">
          <div class="form-group" style="margin-bottom:0">
            <label>Buscar</label>
            <input type="text" id="hi-q" placeholder="Lote, referencia, máquina u observación..." oninput="Iso2859Historial.filtrar()">
          </div>
          <div class="form-group" style="margin-bottom:0" id="hi-filtro-estado">
            <label>Estado del lote</label>
            <select id="hi-estado" onchange="Iso2859Historial.filtrar()">
              <option value="Todos">Todos</option>
              <option value="Pendiente">Pendiente</option>
              <option value="Aceptado">Aceptado</option>
              <option value="Aceptado_con_obs">Aceptado con obs.</option>
              <option value="Rechazado">Rechazado</option>
              <option value="Reclasificado">Reclasificado</option>
              <option value="Reparacion">En reparación</option>
              <option value="Cerrado_sin_auditoria">Cerrado sin auditoría</option>
            </select>
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label>Desde</label>
            <input type="date" id="hi-desde" onchange="Iso2859Historial.filtrar()">
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label>Hasta</label>
            <input type="date" id="hi-hasta" onchange="Iso2859Historial.filtrar()">
          </div>
          <div style="display:flex; align-items:flex-end; padding-bottom:2px;">
            <button onclick="Iso2859Historial.exportarCSV()" class="btn-primary" style="width:100%; min-height:44px;"><i class="fa-solid fa-file-csv"></i> Exportar CSV</button>
          </div>
        </div>
        <div id="hi-tabla-container"><p>Cargando...</p></div>
      </div>
      <div id="hi-detalle-lote-container"></div>
    `;
    document.querySelectorAll('#hi-vista button').forEach(b => b.addEventListener('click', () => {
      this.vista = b.dataset.vista;
      document.querySelectorAll('#hi-vista button').forEach(x => x.classList.toggle('activo', x === b));
      this.cargar();
    }));
    await this.cargar();
  },

  async cargar() {
    const container = document.getElementById('hi-tabla-container');
    if (!container) return;
    container.innerHTML = '<p>Cargando...</p>';
    try {
      if (this.vista === 'muestreos') {
        const res = await isoFetch('/api/iso2859/muestreos/historial?tipo=Final&limit=2000');
        this.muestreos = res.ok ? await res.json() : [];
      } else {
        const res = await isoFetch('/api/iso2859/lotes?limit=500');
        this.lotes = res.ok ? await res.json() : [];
      }
      this.filtrar();
    } catch (e) {
      container.innerHTML = '<p style="color:#c53030;">No se pudo cargar el historial.</p>';
    }
  },

  renderTablaMuestreos(filas) {
    const container = document.getElementById('hi-tabla-container');
    const puedeReportes = tienePermiso('iso2859.reportes') || tienePermiso('iso2859.gestion');
    const puedeMuestrear = tienePermiso('iso2859.muestrear') || tienePermiso('iso2859.gestion');
    if (filas.length === 0) {
      container.innerHTML = '<p style="color:#718096;">No se encontraron muestreos con esos filtros.</p>';
      return;
    }
    container.innerHTML = `
      <div class="iso-tabla-wrap">
        <table>
          <thead>
            <tr>
              <th>Id</th><th>Responsable</th><th>Fecha</th><th>Hora</th><th>Lote</th><th>Referencia</th><th>Máquina</th><th>Área</th>
              <th>Cantidad total</th><th>Plan de muestreo</th><th>Tipo inspección</th><th>Nivel</th><th>Letra</th><th>Muestra</th>
              <th>NCA may./men.</th><th>Cantidad muestra</th><th>Ac may./men.</th><th>Re may./men.</th><th>No conformes</th>
              <th>Aceptación del lote</th><th>% no conformidad</th><th>Criticidad</th><th>Tratamiento</th><th>Observación</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${filas.map((m, i) => {
              const conPlan = !!m.letra;
              const pct = this._porcentaje(m);
              const crit = m.criticidad || '';
              return `
              <tr class="iso-clic" data-i="${i}">
                <td>${m.id_muestreo}</td>
                <td>${escapeHtml(m.analista || '')}</td>
                <td>${this._fecha(m.fecha_hora)}</td>
                <td>${this._hora(m.fecha_hora)}</td>
                <td><strong>${escapeHtml(m.id_lote)}</strong></td>
                <td>${escapeHtml(m.referencia || '')}</td>
                <td>${escapeHtml(m.maquina || '-')}</td>
                <td>${escapeHtml(m.area || '-')}</td>
                <td>${m.cantidad_total ?? ''}</td>
                <td>${conPlan ? escapeHtml(m.plan_muestreo || 'Simple') : '-'}</td>
                <td>${conPlan ? `<span class="iso-chip ${escapeHtml(m.tipo_inspeccion || '')}">${escapeHtml(m.tipo_inspeccion || '')}</span>` : '-'}</td>
                <td>${conPlan ? escapeHtml(m.nivel_inspeccion || '') : '-'}</td>
                <td>${conPlan ? escapeHtml(m.letra) : '-'}</td>
                <td>${conPlan ? (m.muestra_tabla ?? '') : '-'}</td>
                <td>${conPlan ? this._nca(m.nca_mayores) + ' / ' + this._nca(m.nca_menores) : '-'}</td>
                <td>${m.cantidad_muestreada ?? ''}</td>
                <td>${conPlan ? m.ac_mayor + ' / ' + m.ac_menor : '-'}</td>
                <td>${conPlan ? m.re_mayor + ' / ' + m.re_menor : '-'}</td>
                <td>${m.no_conformes ?? 0}</td>
                <td><span class="badge badge-${(m.decision || '').toLowerCase().replace(/_/g, '')}">${escapeHtml((m.decision || '').replace(/_/g, ' '))}</span></td>
                <td>${pct.toLocaleString('es-CO', { maximumFractionDigits: 2 })} %</td>
                <td>${crit ? `<span class="badge badge-${crit === 'Crítico' ? 'critico' : crit.toLowerCase()}">${escapeHtml(crit)}</span>` : '-'}</td>
                <td>${escapeHtml(this._tratamiento(m) || '-')}</td>
                <td class="iso-obs">${escapeHtml(m.observaciones || '')}</td>
                <td class="iso-acciones"><button type="button" data-imagen="${m.id_muestreo}" title="Imagen para compartir" aria-label="Imagen para compartir"><i class="fa-solid fa-image"></i></button>${puedeMuestrear ? `<button type="button" data-carpeta="${m.id_muestreo}" title="Guardar de nuevo en la carpeta de formatos" aria-label="Guardar en la carpeta de formatos"><i class="fa-solid fa-folder-open"></i></button>` : ''}${puedeReportes ? `<button type="button" data-pdf="${m.id_muestreo}" title="Ver reporte" aria-label="Ver reporte PDF"><i class="fa-solid fa-file-pdf"></i></button>` : ''}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <p style="margin-top:0.5rem; color:#718096; font-size:0.85rem;">Mostrando ${filas.length} muestreo(s). Toca un renglón para ver el lote.</p>
    `;
    container.querySelectorAll('tbody tr').forEach(tr => {
      tr.addEventListener('click', (ev) => {
        const m = filas[Number(tr.dataset.i)];
        const btnImg = ev.target.closest('[data-imagen]');
        if (btnImg) { IsoImagen.abrirVisor(Number(btnImg.dataset.imagen)); return; }
        const btnCarpeta = ev.target.closest('[data-carpeta]');
        if (btnCarpeta) {
          btnCarpeta.disabled = true;
          IsoImagen.reintentarCarpeta(Number(btnCarpeta.dataset.carpeta)).then(r => { btnCarpeta.disabled = false; alert(IsoImagen.textoCarpeta(r)); });
          return;
        }
        const btnPdf = ev.target.closest('[data-pdf]');
        if (btnPdf) { Iso2859Reportes.verPreview(Number(btnPdf.dataset.pdf)); return; }
        this.verMuestreos(m.id_lote);
      });
    });
  },

  renderTabla(lotes) {
    const container = document.getElementById('hi-tabla-container');
    const puedeReportes = tienePermiso('iso2859.reportes') || tienePermiso('iso2859.gestion');
    const puedeCerrar = tienePermiso('iso2859.muestrear') || tienePermiso('iso2859.gestion');
    // 09/12/2026 (MIGRACIÓN #91): reclamo a proveedor en Salidas no conformes
    // desde un lote de recepción rechazado.
    const puedeReclamar = tienePermiso('snc.registrar');
    const puedeVerSnc = ['snc.registrar', 'snc.ver', 'snc.gestion'].some(p => tienePermiso(p));

    if (lotes.length === 0) {
      container.innerHTML = '<p style="color:#718096;">No se encontraron lotes con esos filtros.</p>';
      return;
    }

    container.innerHTML = `
      <div class="iso-tabla-wrap">
      <table>
        <thead>
          <tr>
            <th>Fecha</th><th>Lote</th><th>Referencia</th><th>Máquina</th>
            <th>Cantidad</th><th>Tipo inspección</th><th>Estado</th><th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          ${lotes.map((l, i) => `
            <tr data-i="${i}">
              <td>${l.fecha_creacion ? l.fecha_creacion.split(' ')[0] : '-'}</td>
              <td><strong>${escapeHtml(l.id_lote)}</strong></td>
              <td>${escapeHtml(l.referencia)}</td>
              <td>${escapeHtml(l.maquina || '-')}</td>
              <td>${l.cantidad_total}</td>
              <td>${escapeHtml(l.plan_actual || 'Normal')}</td>
              <td><span class="badge badge-${(l.estado_final || 'pendiente').toLowerCase().replace(/_/g, '')}">${l.estado_final === 'Reparacion' ? 'En reparación' : escapeHtml((l.estado_final || 'Pendiente').replace(/_/g, ' '))}</span></td>
              <td class="iso-acciones">
                <button type="button" data-accion="ver"><i class="fa-solid fa-eye"></i> Ver</button>
                ${puedeReportes ? `<button type="button" data-accion="pdf"><i class="fa-solid fa-file-pdf"></i> PDF</button>` : ''}
                ${puedeCerrar && (!l.estado_final || l.estado_final === 'Pendiente') ? `<button type="button" data-accion="cerrar" title="Cerrar sin llegar a hacer la Auditoría Final"><i class="fa-solid fa-lock"></i> Cerrar</button>` : ''}
                ${puedeCerrar && l.estado_final === 'Rechazado' ? `<button type="button" data-accion="reclasificar" title="Darle otro destino en vez de desecharlo"><i class="fa-solid fa-arrows-rotate"></i> Reclasificar</button>` : ''}
                ${puedeCerrar && l.estado_final === 'Rechazado' ? `<button type="button" data-accion="reparar" title="Mandarlo a reparación en vez de desecharlo"><i class="fa-solid fa-screwdriver-wrench"></i> Reparar</button>` : ''}
                ${l.modulo === 'Recepcion' && l.snc_id && puedeVerSnc ? `<button type="button" data-accion="reclamo" title="Ver el reclamo al proveedor de este lote (Salidas no conformes)"><i class="fa-solid fa-envelope-open-text"></i> Ver reclamo</button>` : ''}
                ${l.modulo === 'Recepcion' && !l.snc_id && l.estado_final === 'Rechazado' && puedeReclamar ? `<button type="button" data-accion="reclamo" title="Crear el reclamo al proveedor en Salidas no conformes"><i class="fa-solid fa-envelope-open-text"></i> Reclamo</button>` : ''}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      </div>
      <p style="margin-top: 0.5rem; color: #718096; font-size: 0.85rem;">Mostrando ${lotes.length} lote(s)</p>
    `;
    container.querySelectorAll('button[data-accion]').forEach(btn => {
      btn.addEventListener('click', () => {
        const l = lotes[Number(btn.closest('tr').dataset.i)];
        const accion = btn.dataset.accion;
        if (accion === 'ver') this.verMuestreos(l.id_lote);
        else if (accion === 'pdf') this.descargarPdf('/api/iso2859/reportes/lote/' + encodeURIComponent(l.id_lote));
        else if (accion === 'cerrar') this.cerrarLote(l.id_lote);
        else if (accion === 'reclasificar') this.cambiarTratamiento(l.id_lote, 'Reclasificado');
        else if (accion === 'reparar') this.cambiarTratamiento(l.id_lote, 'Reparacion');
        else if (accion === 'reclamo') window.open(l.snc_id ? `snc.html?id=${l.snc_id}` : `snc.html?iso_lote=${encodeURIComponent(l.id_lote)}`, '_blank');
      });
    });
  },

  // Cierre manual: para cuando la producción de un lote ya terminó en la
  // práctica (se despachó, se cambió de referencia en la máquina, etc.) pero
  // nunca llegó a tener una Auditoría Final — sin esto, ese lote se quedaría
  // en "Pendiente" para siempre. Queda marcado como "Cerrado sin auditoría",
  // un estado aparte de Aceptado/Rechazado: dice que se dejó de trabajar en
  // él, no que haya pasado o no una inspección real. Los lotes que nadie
  // cierra a mano igual se cierran solos por inactividad (ver
  // cerrarLotesInactivos en data/iso2859.js, programado en app_circuitos.js).
  async cerrarLote(idLote) {
    const motivo = prompt(`¿Por qué se cierra el lote ${idLote} sin Auditoría Final? (opcional)`);
    if (motivo === null) return; // canceló el prompt
    const res = await isoFetchJSON(`/api/iso2859/lotes/${encodeURIComponent(idLote)}/cerrar`, {
      method: 'POST', body: JSON.stringify({ motivo: motivo || null }),
    });
    if (res.ok) {
      alert('Lote cerrado.');
      this.cargar();
    } else {
      const data = await res.json().catch(() => ({}));
      alert('No se pudo cerrar el lote: ' + (data.error || 'error desconocido'));
    }
  },

  // Disposición manual para un lote Rechazado: en vez de desecharlo, se le
  // da otro destino — reclasificarlo (otra referencia, otro uso) o mandarlo
  // a reparación. El motivo es obligatorio (a diferencia del cierre sin
  // auditoría) porque esto cambia el destino real de un lote que ya tiene
  // un veredicto formal de la Auditoría Final — ese veredicto no se borra
  // ni se recalcula, solo queda registrado qué se decidió hacer con el
  // lote después.
  async cambiarTratamiento(idLote, tratamiento) {
    const pregunta = tratamiento === 'Reparacion'
      ? `¿Qué reparación se le hace al lote ${idLote}? (obligatorio)`
      : `¿A qué referencia o uso se reclasifica el lote ${idLote}? (obligatorio)`;
    const motivo = prompt(pregunta);
    if (motivo === null) return; // canceló el prompt
    if (!motivo.trim()) { alert('El motivo es obligatorio.'); return; }
    const res = await isoFetchJSON(`/api/iso2859/lotes/${encodeURIComponent(idLote)}/tratamiento`, {
      method: 'POST', body: JSON.stringify({ tratamiento, motivo: motivo.trim() }),
    });
    if (res.ok) {
      const dataTrat = await res.json().catch(() => ({}));
      const aviso = dataTrat.carpeta && !dataTrat.carpeta.ok ? `\n\n${IsoImagen.textoCarpeta(dataTrat.carpeta)}\nUsa el botón de la carpeta en la vista Muestreos para reintentar.` : '';
      alert((tratamiento === 'Reparacion' ? 'Lote marcado como En reparación.' : 'Lote reclasificado.') + aviso);
      this.cargar();
    } else {
      const data = await res.json().catch(() => ({}));
      alert('No se pudo cambiar el tratamiento: ' + (data.error || 'error desconocido'));
    }
  },

  // Los reportes PDF/JSON exigen el header Authorization, así que no se
  // pueden simplemente abrir con window.open('/api/...') como en la app
  // original (ahí no había ninguna sesión que mandar). Se descargan por
  // fetch + blob, con el token, y se abren en una pestaña nueva.
  async descargarPdf(url) {
    try {
      const res = await isoFetch(url);
      if (!res.ok) { alert('No se pudo generar el reporte.'); return; }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      window.open(blobUrl, '_blank');
    } catch (e) {
      alert('No se pudo generar el reporte.');
    }
  },

  async verMuestreos(idLote) {
    const res = await isoFetch(`/api/iso2859/lotes/${encodeURIComponent(idLote)}`);
    const lote = await res.json();
    const container = document.getElementById('hi-detalle-lote-container');
    const puedeReportes = tienePermiso('iso2859.reportes') || tienePermiso('iso2859.gestion');

    let muestreosHtml = '';
    if (lote.muestreos && lote.muestreos.length > 0) {
      muestreosHtml = lote.muestreos.map(m => {
        const partesPiezas = [
          m.piezas_reclasificadas > 0 ? `🔄 ${m.piezas_reclasificadas} pieza(s) reclasificada(s)` : '',
          m.piezas_reparadas > 0 ? `🔧 ${m.piezas_reparadas} pieza(s) reparada(s)` : '',
          m.piezas_rechazadas > 0 ? `🗑️ ${m.piezas_rechazadas} pieza(s) rechazada(s)` : '',
        ].filter(Boolean);
        const piezasHtml = partesPiezas.length > 0 ? `<br>${partesPiezas.join(' | ')}` : '';
        return `
        <div class="timeline-item ${['Alerta', 'Rechazado', 'Parar', 'Rechazar'].includes(m.decision) ? 'alerta' : (['Aceptado', 'Seguir', 'Aprobado', 'Liberar'].includes(m.decision) ? 'ok' : '')}">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
            <div>
              <strong>${m.tipo.replace(/_/g, ' ')}</strong> — ${m.fecha_hora}<br>
              Inspector: ${escapeHtml(m.analista)} | ${m.cantidad_lote != null ? `Cantidad lote: ${m.cantidad_lote} | ` : ''}Muestra: ${m.cantidad_muestreada} | <span class="badge badge-${(m.decision || '').toLowerCase().replace(/_/g, '')}">${m.decision}</span><br>
              ${m.area ? `Área: ${escapeHtml(m.area)} | ` : ''}${m.turno ? `Turno: ${escapeHtml(m.turno === 'Manana' ? 'Mañana' : m.turno)} | ` : ''}${m.operario ? `Operario: ${escapeHtml(m.operario)}` : ''}
              ${m.observaciones ? `<br><em>Obs: ${escapeHtml(m.observaciones)}</em>` : ''}
              ${piezasHtml}
            </div>
            ${puedeReportes ? `<button onclick="Iso2859Reportes.verPreview(${m.id_muestreo})" class="btn-primary" style="font-size:0.8rem; padding:0.3rem 0.8rem; white-space:nowrap;">📄 Ver Reporte</button>` : ''}
          </div>
        </div>
      `;
      }).join('');
    } else {
      muestreosHtml = '<p style="color:#718096;">Sin muestreos registrados.</p>';
    }

    // Si la Primera Pieza más reciente de este lote quedó Rechazada (y no
    // hay ninguna posterior que la haya Liberado), se muestra un aviso
    // arriba del todo — es solo un recordatorio visual, el sistema no
    // bloquea nada, pero así no se pierde de vista que hay que repetirla.
    let avisoPrimeraPiezaHtml = '';
    const primerasPiezas = (lote.muestreos || []).filter(m => m.tipo === 'Primera_Pieza');
    if (primerasPiezas.length > 0) {
      const ultima = primerasPiezas[primerasPiezas.length - 1];
      if (ultima.decision === 'Rechazar' || ultima.decision === 'Rechazado') {
        avisoPrimeraPiezaHtml = `
          <div style="background:#fff5f5; border:1px solid #feb2b2; border-radius:8px; padding:0.8rem 1rem; margin:0.8rem 0; color:#c53030;">
            <strong>⚠️ Repetir Primera Pieza</strong> — la última Primera Pieza de este lote salió Rechazada. Hay que hacer otra hasta que salga Liberada antes de continuar.
          </div>
        `;
      }
    }

    let cierreHtml = '';
    if (lote.estado_final === 'Cerrado_sin_auditoria') {
      const esAutomatico = lote.cierre_tipo === 'automatico';
      cierreHtml = `
        <div style="background:#f7f9fc; border:1px solid #dce3ed; border-radius:8px; padding:0.8rem 1rem; margin:0.8rem 0;">
          <p style="margin:0 0 0.3rem 0;"><strong>🔒 Cerrado sin Auditoría Final</strong> — ${esAutomatico ? 'automáticamente por inactividad' : 'manualmente'}</p>
          <p style="margin:0; color:#4a5568; font-size:0.9rem;">
            ${!esAutomatico && lote.cerrado_por ? `Cerrado por: ${escapeHtml(lote.cerrado_por)}<br>` : ''}
            ${lote.fecha_cierre ? `Fecha de cierre: ${escapeHtml(lote.fecha_cierre)}<br>` : ''}
            ${lote.cierre_motivo ? `Motivo: ${escapeHtml(lote.cierre_motivo)}` : (esAutomatico ? '' : 'Sin motivo especificado.')}
          </p>
        </div>
      `;
    }

    // Antes esto se pintaba debajo de la tabla (había que bajar para verlo)
    // — Julio pidió que "Ver" abra una ventana flotante en su lugar, con la
    // misma información. Cierra con la X, haciendo clic fuera del recuadro,
    // o con Escape (ver cerrarDetalle()/_onEscapeDetalle más abajo).
    container.innerHTML = `
      <div class="hi-modal-overlay" onclick="if (event.target === this) Iso2859Historial.cerrarDetalle();">
        <div class="hi-modal-panel card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h3>📋 Lote ${escapeHtml(lote.id_lote)}</h3>
            <button onclick="Iso2859Historial.cerrarDetalle()" style="background:none; border:none; font-size:1.4rem; cursor:pointer; color:#a0aec0;">&times;</button>
          </div>
          <p><strong>Ref:</strong> ${escapeHtml(lote.referencia)} | <strong>Cant:</strong> ${lote.cantidad_total} | <strong>Estado:</strong> ${lote.estado_final === 'Reparacion' ? 'En reparación' : (lote.estado_final || 'Pendiente').replace(/_/g, ' ')}</p>
          ${avisoPrimeraPiezaHtml}
          ${cierreHtml}
          <hr style="border:none; border-top:1px solid #e2e8f0; margin:1rem 0;">
          <h4>Muestreos (${lote.muestreos ? lote.muestreos.length : 0})</h4>
          ${muestreosHtml}
        </div>
      </div>
    `;
    document.addEventListener('keydown', this._onEscapeDetalle);
  },

  cerrarDetalle() {
    document.getElementById('hi-detalle-lote-container').innerHTML = '';
    document.removeEventListener('keydown', this._onEscapeDetalle);
  },

  _onEscapeDetalle(e) {
    if (e.key === 'Escape') Iso2859Historial.cerrarDetalle();
  },

  _filtros() {
    return {
      q: document.getElementById('hi-q').value.toLowerCase().trim(),
      estado: document.getElementById('hi-estado').value,
      desde: document.getElementById('hi-desde').value,
      hasta: document.getElementById('hi-hasta').value,
    };
  },

  _filtrados() {
    const f = this._filtros();
    if (this.vista === 'muestreos') {
      return this.muestreos.filter(m => {
        const texto = [m.id_lote, m.referencia, m.maquina, m.observaciones].map(v => String(v || '').toLowerCase());
        const fecha = this._fecha(m.fecha_hora);
        return (!f.q || texto.some(t => t.includes(f.q)))
          && (f.estado === 'Todos' || (m.estado_final || 'Pendiente') === f.estado)
          && (!f.desde || fecha >= f.desde)
          && (!f.hasta || fecha <= f.hasta);
      });
    }
    return this.lotes.filter(l => {
      const matchQ = !f.q || l.id_lote.toLowerCase().includes(f.q) || String(l.referencia || '').toLowerCase().includes(f.q) || String(l.maquina || '').toLowerCase().includes(f.q);
      const matchEstado = f.estado === 'Todos' || (l.estado_final || 'Pendiente') === f.estado;
      const fecha = l.fecha_creacion ? l.fecha_creacion.split(' ')[0] : '';
      return matchQ && matchEstado && (!f.desde || fecha >= f.desde) && (!f.hasta || fecha <= f.hasta);
    });
  },

  filtrar() {
    if (!document.getElementById('hi-tabla-container')) return;
    if (this.vista === 'muestreos') this.renderTablaMuestreos(this._filtrados());
    else this.renderTabla(this._filtrados());
  },

  exportarCSV() {
    const filtrados = this._filtrados();
    if (filtrados.length === 0) { alert('No hay datos para exportar'); return; }
    let headers, rows;
    if (this.vista === 'muestreos') {
      headers = ['Id', 'Responsable', 'Fecha', 'Hora', 'Lote', 'Referencia', 'Maquina', 'Area', 'Turno', 'Cantidad total', 'Plan de muestreo',
        'Tipo inspeccion', 'Nivel de inspeccion', 'Letra', 'Muestra', 'NCA mayores', 'NCA menores', 'Cantidad muestra',
        'Ac criticos', 'Re criticos', 'Ac mayores', 'Re mayores', 'Ac menores', 'Re menores', 'Cantidad no conforme',
        'Aceptacion del lote', '% no conformidad', 'Criticidad', 'Tratamiento', 'Observacion'];
      rows = filtrados.map(m => {
        const p = !!m.letra;
        return [m.id_muestreo, m.analista, this._fecha(m.fecha_hora), this._hora(m.fecha_hora),
          m.id_lote, m.referencia, m.maquina || '', m.area || '', m.turno === 'Manana' ? 'Mañana' : (m.turno || ''), m.cantidad_total,
          p ? (m.plan_muestreo || 'Simple') : '', p ? m.tipo_inspeccion : '', p ? m.nivel_inspeccion : '', p ? m.letra : '', p ? m.muestra_tabla : '',
          p ? this._nca(m.nca_mayores) : '', p ? this._nca(m.nca_menores) : '', m.cantidad_muestreada,
          p ? m.ac_critico : '', p ? m.re_critico : '', p ? m.ac_mayor : '', p ? m.re_mayor : '', p ? m.ac_menor : '', p ? m.re_menor : '',
          m.no_conformes || 0, (m.decision || '').replace(/_/g, ' '), this._porcentaje(m).toFixed(2).replace('.', ','),
          m.criticidad || '', this._tratamiento(m), m.observaciones || ''];
      });
    } else {
      headers = ['Fecha', 'Lote', 'Referencia', 'Maquina', 'Cantidad', 'Tipo inspeccion', 'Estado'];
      rows = filtrados.map(l => [
        l.fecha_creacion ? l.fecha_creacion.split(' ')[0] : '',
        l.id_lote, l.referencia, l.maquina || '',
        l.cantidad_total, l.plan_actual || 'Normal', (l.estado_final || 'Pendiente').replace(/_/g, ' '),
      ]);
    }
    // Separador ";" y BOM: Excel en español (Colombia) lo abre en columnas.
    const celda = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const csv = '﻿' + [headers.map(celda).join(';'), ...rows.map(r => r.map(celda).join(';'))].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `historial_iso2859_${this.vista}_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  },
};
