// ========================================================================
// Dashboard (MIGRACIÓN #59): un solo tipo de muestreo, la Auditoría Final.
// Indicadores de hoy y de los últimos 7 días, tendencia de 14 días,
// defectos por área y las últimas auditorías (con "Nueva auditoría" para
// volver a auditar un lote que sigue en proceso).
// ========================================================================
const Iso2859Dashboard = {
  async render() {
    const cont = document.getElementById('iso2859Content');
    cont.innerHTML = '<p style="color:#718096;">Cargando...</p>';
    try {
      const [d, defectos] = await Promise.all([
        isoFetch('/api/iso2859/lotes/dashboard/general').then(r => r.json()),
        isoFetch('/api/iso2859/lotes/dashboard/defectos-area').then(r => r.json()).catch(() => []),
      ]);
      const puedeAuditar = tienePermiso('iso2859.muestrear') || tienePermiso('iso2859.crear_lote') || tienePermiso('iso2859.gestion');
      const recientes = Array.isArray(d.recientes) ? d.recientes : [];
      const pctRechazo = d.semana.auditorias ? Math.round(d.semana.rechazadas * 100 / d.semana.auditorias) : 0;

      cont.innerHTML = `
        <div class="dashboard-grid">
          <div class="card metric"><h3>Auditorías hoy</h3><div class="big-number">${d.hoy.auditorias}</div></div>
          <div class="card metric alert"><h3>Rechazadas hoy</h3><div class="big-number">${d.hoy.rechazadas}</div></div>
          <div class="card metric info"><h3>Auditorías 7 días</h3><div class="big-number">${d.semana.auditorias}</div></div>
          <div class="card metric warning"><h3>Rechazo 7 días</h3><div class="big-number">${pctRechazo} %</div></div>
        </div>
        <div class="card">
          <h3><i class="fa-solid fa-chart-line"></i> Auditorías por día (14 días)</h3>
          ${d.tendencia && d.tendencia.length ? '<canvas id="chart-tendencias-iso" height="80"></canvas>' : '<p style="color:#718096;">Todavía no hay auditorías.</p>'}
        </div>
        <div class="card">
          <h3><i class="fa-solid fa-chart-column"></i> Defectos por área (30 días)</h3>
          <div id="defectos-chart-container-iso" style="${defectos && defectos.length > 0 ? 'height:220px;' : ''}">
            ${defectos && defectos.length > 0 ? '<canvas id="chart-defectos-iso"></canvas>' : '<p style="color:#718096;">Sin datos de defectos.</p>'}
          </div>
        </div>
        <div class="card">
          <h3><i class="fa-solid fa-list"></i> Últimas auditorías</h3>
          <div class="iso-tabla-wrap"><table>
            <thead><tr><th>Fecha</th><th>Lote</th><th>Referencia</th><th>Cantidad</th><th>Muestra</th><th>No conformes</th><th>Inspector</th><th>Decisión</th>${puedeAuditar ? '<th></th>' : ''}</tr></thead>
            <tbody>
              ${recientes.length ? recientes.map((m, i) => `
                <tr>
                  <td>${escapeHtml(String(m.fecha_hora || '').replace('T', ' ').slice(0, 16))}</td>
                  <td><strong>${escapeHtml(m.id_lote)}</strong></td>
                  <td>${escapeHtml(m.referencia)}</td>
                  <td>${m.cantidad_lote ?? ''}</td>
                  <td>${m.cantidad_muestreada ?? ''}</td>
                  <td>${m.no_conformes ?? 0}</td>
                  <td>${escapeHtml(m.analista || '')}</td>
                  <td><span class="badge badge-${(m.decision || '').toLowerCase().replace(/_/g, '')}">${escapeHtml((m.decision || '').replace(/_/g, ' '))}</span></td>
                  ${puedeAuditar ? `<td class="iso-acciones"><button type="button" data-i="${i}" title="Auditar de nuevo este lote con la cantidad que lleve ahora"><i class="fa-solid fa-rotate-right"></i> Nueva auditoría</button></td>` : ''}
                </tr>`).join('') : `<tr><td colspan="9" style="text-align:center; color:#718096;">Sin auditorías registradas.</td></tr>`}
            </tbody>
          </table></div>
        </div>
      `;

      cont.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => {
        Iso2859Revision.verLoteExistente(recientes[Number(b.dataset.i)].id_lote);
      }));

      if (d.tendencia && d.tendencia.length && window.Chart) {
        new Chart(document.getElementById('chart-tendencias-iso'), {
          type: 'line',
          data: {
            labels: d.tendencia.map(t => t.fecha ? t.fecha.slice(5) : ''),
            datasets: [
              { label: 'Total', data: d.tendencia.map(t => t.total), borderColor: '#1B4FC4', fill: false },
              { label: 'Rechazadas', data: d.tendencia.map(t => t.rechazadas), borderColor: '#c53030', fill: false },
              { label: 'Aceptadas', data: d.tendencia.map(t => t.aceptadas), borderColor: '#38a169', fill: false },
            ],
          },
          options: { responsive: true, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
        });
      }

      if (defectos && defectos.length > 0 && window.Chart) {
        const agrupado = {};
        defectos.forEach(x => { agrupado[x.area] = (agrupado[x.area] || 0) + x.cantidad; });
        new Chart(document.getElementById('chart-defectos-iso'), {
          type: 'bar',
          data: { labels: Object.keys(agrupado), datasets: [{ label: 'Defectos', data: Object.values(agrupado), backgroundColor: '#c53030' }] },
          options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
        });
      }
    } catch (err) {
      console.error('Error dashboard ISO:', err);
      cont.innerHTML = `<div class="card"><p style="color:#c53030;">Error cargando el dashboard.</p></div>`;
    }
  },
};
