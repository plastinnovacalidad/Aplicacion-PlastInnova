// ========================================================================
// Sugerencias de la tabla única de referencias (30/11/2026, pedido por Julio).
//
// Se usa en Crear Referencia (Circuitos SMD) y en Crear Referencia de molde
// (Metrología): mientras se escribe el código se ofrecen las referencias de
// maestro_items (/api/maestro/items, activas: del ERP, pendientes y bases).
// Debajo de la casilla se muestra la descripción de la referencia, o el aviso
// "No está en la lista de referencias (se creará sin enlazar)". El código se
// puede crear igual (decisión de Julio); el servidor lo enlaza si existe.
//
// Uso: enlazarSugerenciasMaestro('crearCodigo');  limpiarAvisoMaestro('crearCodigo');
// ========================================================================
(function () {
  'use strict';

  const LIMITE = 10;
  const claveRef = (t) => String(t || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const esc = (t) => String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function ponerEstilos() {
    if (document.getElementById('smEstilos')) return;
    const st = document.createElement('style');
    st.id = 'smEstilos';
    st.textContent = `
      .sm-caja { min-width: 0; }
      .sm-interior { position: relative; }
      .sm-interior > input { width: 100%; box-sizing: border-box; }
      .sm-lista { position: absolute; top: 100%; left: 0; min-width: 100%; max-width: 420px; max-height: 260px; overflow-y: auto;
        background: #fff; border: 1px solid #cbd5e0; border-radius: 0 0 8px 8px; box-shadow: 0 6px 20px rgba(0,0,0,.18); z-index: 9999; display: none; }
      .sm-op { display: block; width: 100%; text-align: left; padding: 10px 12px; min-height: 44px; border: 0; border-bottom: 1px solid #edf2f7;
        background: #fff; cursor: pointer; font: inherit; }
      .sm-op:last-child { border-bottom: 0; }
      .sm-op:hover, .sm-op.activa { background: #ebf8ff; }
      .sm-op b { display: block; font-size: 14px; color: #1a202c; }
      .sm-op small { display: block; font-size: 12px; color: #4a5568; }
      .sm-aviso { font-size: 12px; color: #4a5568; min-height: 16px; margin-top: 4px; }
      .sm-aviso.fuera { color: #A35A00; }
    `;
    document.head.appendChild(st);
  }

  function token() { try { return localStorage.getItem('token') || ''; } catch (e) { return ''; } }

  async function buscar(q, limite) {
    const params = new URLSearchParams({ q, estado: 'activas', limite: limite || LIMITE });
    const res = await fetch('/api/maestro/items?' + params, { headers: { 'Authorization': 'Bearer ' + token() }, cache: 'no-store' });
    if (!res.ok) throw new Error('sin respuesta');
    const data = await res.json();
    return Array.isArray(data.filas) ? data.filas : [];
  }

  function textoDe(f) {
    if (f.descripcion) return f.descripcion;
    if (f.origen === 'PENDIENTE_ERP') return 'Pendiente de crear en el ERP';
    if (f.origen === 'BASE') return 'Base (sin color)';
    return 'Referencia del ERP';
  }

  window.enlazarSugerenciasMaestro = function (idInput) {
    const input = document.getElementById(idInput);
    if (!input || input.dataset.smListo) return;
    input.dataset.smListo = '1';
    ponerEstilos();
    input.setAttribute('autocomplete', 'off');

    // caja (ocupa el lugar de la casilla) > [interior (casilla + lista), aviso]
    const caja = document.createElement('div');
    caja.className = 'sm-caja';
    input.parentNode.insertBefore(caja, input);
    const interior = document.createElement('div');
    interior.className = 'sm-interior';
    caja.appendChild(interior);
    interior.appendChild(input);
    const lista = document.createElement('div');
    lista.className = 'sm-lista';
    interior.appendChild(lista);
    const aviso = document.createElement('div');
    aviso.className = 'sm-aviso';
    aviso.id = idInput + 'Aviso';
    caja.appendChild(aviso);

    let opciones = [], activa = -1, espera = null, consulta = 0;
    const cerrar = () => { lista.style.display = 'none'; activa = -1; };
    const pintarAviso = (texto, fuera) => { aviso.textContent = texto || ''; aviso.classList.toggle('fuera', !!fuera); };

    async function revisarExacta() {
      const k = claveRef(input.value);
      if (!k) { pintarAviso(''); return; }
      const n = ++consulta;
      try {
        const filas = await buscar(k, 50);
        if (n !== consulta) return;
        const f = filas.find(x => claveRef(x.referencia) === k);
        if (f) pintarAviso(textoDe(f), false);
        else pintarAviso('No está en la lista de referencias (se creará sin enlazar)', true);
      } catch (e) {
        if (n === consulta) pintarAviso('Sin conexión: no se pudo revisar la referencia', true);
      }
    }

    function elegir(i) {
      const f = opciones[i];
      if (!f) return;
      input.value = f.referencia;
      cerrar();
      pintarAviso(textoDe(f), false);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    input.addEventListener('input', () => {
      clearTimeout(espera);
      pintarAviso('');
      const q = input.value.trim();
      if (q.length < 2) { cerrar(); return; }
      espera = setTimeout(async () => {
        const n = ++consulta;
        let filas = [];
        try { filas = await buscar(q, LIMITE); } catch (e) { cerrar(); return; }
        if (n !== consulta || input.value.trim() !== q) return;
        opciones = filas;
        const exacta = filas.find(x => claveRef(x.referencia) === claveRef(q));
        if (exacta) pintarAviso(textoDe(exacta), false);
        if (!filas.length || (exacta && filas.length === 1)) {
          cerrar();
          if (!filas.length) pintarAviso('No está en la lista de referencias (se creará sin enlazar)', true);
          return;
        }
        lista.innerHTML = filas.map((f, i) =>
          `<button type="button" class="sm-op" data-i="${i}"><b>${esc(f.referencia)}</b><small>${esc(textoDe(f))}</small></button>`).join('');
        lista.style.display = 'block';
      }, 250);
    });
    // mousedown/pointerdown antes de que la casilla pierda el foco
    lista.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('.sm-op');
      if (!b) return;
      e.preventDefault();
      elegir(Number(b.getAttribute('data-i')));
    });
    input.addEventListener('keydown', (e) => {
      if (lista.style.display === 'none') return;
      const botones = lista.querySelectorAll('.sm-op');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        activa = Math.max(0, Math.min(opciones.length - 1, activa + (e.key === 'ArrowDown' ? 1 : -1)));
        botones.forEach((b, i) => b.classList.toggle('activa', i === activa));
        if (botones[activa]) botones[activa].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && activa >= 0) { e.preventDefault(); elegir(activa); }
      else if (e.key === 'Escape') cerrar();
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (lista.style.display !== 'none') cerrar();
      clearTimeout(espera);
      revisarExacta();
    }, 150));
  };

  window.limpiarAvisoMaestro = function (idInput) {
    const aviso = document.getElementById(idInput + 'Aviso');
    if (aviso) { aviso.textContent = ''; aviso.classList.remove('fuera'); }
  };
})();
