// ========================================================================
// Inspección de almacén (MIGRACIÓN #72, 01/12/2026, pedido por Julio).
//
// Se recorre el almacén (1 a 8) y se registran SOLO los hallazgos, cada uno
// en su slot (el código se escribe; los ya usados se sugieren y marcan la
// reincidencia), con criticidad por color y al menos una foto. Al terminar
// firma con el dedo el responsable del almacén y el servidor genera el PDF
// y lo guarda en la carpeta de formatos.
//
// SIN SEÑAL (como Caja roja): la inspección en curso vive en el celular
// (localStorage) y todo lo que hay que mandar al servidor va a una cola en
// IndexedDB (con las fotos y la firma). La cola se envía en orden apenas hay
// red (cada 20 s, al volver la conexión y al abrir la página). Cada
// inspección y cada hallazgo llevan un uid propio: un reenvío no duplica.
// La página se guarda en el celular con sw-inspecciones.js (solo https).
// Backend: routes/inspecciones.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const K_ACTUAL = 'inspecciones.actual';
  const K_USUARIO = 'inspecciones.usuario';
  const K_CATALOGOS = 'inspecciones.catalogos';
  const K_ACOMP = 'inspecciones.acompanantes';
  const K_SLOTS = 'inspecciones.slots.'; // + almacén
  const LADO_MAX = 1600;
  const CALIDAD_JPEG = 0.82;
  const CLASE = { Rojo: 'rojo', Amarillo: 'amarillo', Verde: 'verde' };
  const ICONO_CAT = {
    'Organización': 'fa-boxes-stacked', 'Limpieza': 'fa-broom', 'Identificación / etiquetado': 'fa-tag',
    'Estado del producto / empaque': 'fa-box-open', 'Mezcla de referencias': 'fa-shuffle', 'FIFO / rotación': 'fa-arrows-rotate',
    'Seguridad': 'fa-helmet-safety', 'Producto no conforme': 'fa-triangle-exclamation',
  };

  let cat = null;
  let enLinea = navigator.onLine;
  let enviando = false;
  let pendientes = 0;
  let conError = 0;
  let detalle = null;
  let filtroAlmacen = '';
  const urls = new Map();

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));
  const numero = (n) => Number(n || 0).toLocaleString('es-CO');
  const puntoHtml = (c) => `<span class="in-punto ${CLASE[c] || ''}" aria-label="${esc(c || '')}"></span>`;

  // ------------------------------------------------------------ utilidades
  function leer(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'u' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }
  function toast(t, tipo) {
    const el = $('inToast');
    el.textContent = t;
    el.className = 'in-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = 'in-toast'; }, tipo === 'error' ? 6000 : 3200);
  }
  function fechaHora(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const h = d.getHours(), m = d.getMinutes();
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }
  const normalizarSlot = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 40);

  async function api(url, o = {}) {
    const op = { ...o, headers: { ...(o.headers || {}), Authorization: 'Bearer ' + token } };
    if (op.json !== undefined) { op.body = JSON.stringify(op.json); op.headers['Content-Type'] = 'application/json'; delete op.json; }
    const res = await fetch(url, op);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { res, data };
  }

  // ------------------------------------------------------------ cola (IndexedDB)
  let bd = null;
  function abrirBd() {
    if (bd) return Promise.resolve(bd);
    return new Promise((ok, mal) => {
      const r = indexedDB.open('plast-inspecciones', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('cola', { keyPath: 'id', autoIncrement: true }); };
      r.onsuccess = () => { bd = r.result; ok(bd); };
      r.onerror = () => mal(r.error);
    });
  }
  async function colaOp(modo, fn) {
    const db = await abrirBd();
    return new Promise((ok, mal) => {
      const tx = db.transaction('cola', modo);
      const st = tx.objectStore('cola');
      let resultado;
      Promise.resolve(fn(st, (v) => { resultado = v; })).catch(mal);
      tx.oncomplete = () => ok(resultado);
      tx.onerror = () => mal(tx.error);
    });
  }
  const encolar = (item) => colaOp('readwrite', (st) => { st.add({ ...item, creado: Date.now() }); });
  const colaTodo = () => colaOp('readonly', (st, set) => { const r = st.getAll(); r.onsuccess = () => set(r.result || []); });
  const colaQuitar = (id) => colaOp('readwrite', (st) => { st.delete(id); });
  const colaActualizar = (item) => colaOp('readwrite', (st) => { st.put(item); });

  async function contarCola() {
    try {
      const todo = await colaTodo();
      pendientes = todo.length;
      conError = todo.filter(x => x.error).length;
    } catch (e) { pendientes = 0; conError = 0; }
    pintarConexion();
  }

  function pintarConexion() {
    const el = $('inConexion');
    if (!el) return;
    el.classList.toggle('sin-red', !enLinea);
    el.classList.toggle('con-pendientes', enLinea && pendientes > 0);
    $('inConexionTexto').textContent = !enLinea
      ? (pendientes ? `Sin señal · ${pendientes} por enviar` : 'Sin señal')
      : (pendientes ? `${enviando ? 'Enviando' : 'Por enviar'}: ${pendientes}${conError ? ` (${conError} con error)` : ''}` : 'En línea');
  }

  // Envía la cola en orden. Un error de red detiene el envío (se reintenta
  // luego); un rechazo del servidor (datos inválidos) se marca y se sigue.
  async function sincronizar() {
    if (enviando || !token) return;
    enviando = true;
    pintarConexion();
    try {
      const cola = (await colaTodo()).sort((a, b) => a.id - b.id);
      for (const item of cola) {
        if (item.error) continue;
        let res, data;
        try {
          if (item.tipo === 'inspeccion') {
            ({ res, data } = await api('/api/inspecciones', { method: 'POST', json: item.datos }));
          } else if (item.tipo === 'hallazgo') {
            const fd = new FormData();
            fd.append('datos', JSON.stringify(item.datos));
            (item.fotos || []).forEach((b, i) => fd.append('fotos', b, `hallazgo_${i + 1}.jpg`));
            ({ res, data } = await api(`/api/inspecciones/u/${item.insUid}/hallazgos`, { method: 'POST', body: fd }));
          } else if (item.tipo === 'quitar') {
            ({ res, data } = await api(`/api/inspecciones/u/${item.insUid}/hallazgos/${item.uid}`, { method: 'DELETE' }));
          } else if (item.tipo === 'cerrar') {
            const fd = new FormData();
            fd.append('firma_nombre', item.datos.firma_nombre);
            fd.append('observacion', item.datos.observacion || '');
            fd.append('terminada_en', item.datos.terminada_en);
            fd.append('firma', item.firma, 'firma.png');
            ({ res, data } = await api(`/api/inspecciones/u/${item.insUid}/cerrar`, { method: 'POST', body: fd }));
          }
        } catch (e) {
          enLinea = false;
          break; // sin red: se intenta después
        }
        enLinea = true;
        if (res.status === 401) { toast('La sesión se cerró: inicia sesión de nuevo para enviar lo pendiente', 'error'); break; }
        if (res.status === 404 && item.tipo !== 'inspeccion') break; // la inspección aún no llega: esperar
        if (!res.ok) {
          item.error = (data && data.error) || `Error ${res.status}`;
          await colaActualizar(item);
          continue;
        }
        await colaQuitar(item.id);
        alEnviar(item, data);
      }
    } catch (e) {
      console.warn('Inspecciones: no se pudo enviar la cola', e);
    } finally {
      enviando = false;
      await contarCola();
    }
  }

  // Refleja en la inspección local lo que ya llegó al servidor.
  function alEnviar(item, data) {
    const a = leer(K_ACTUAL, null);
    if (item.tipo === 'inspeccion' && a && a.uid === item.datos.uid) {
      a.consecutivo = data.consecutivo; a.servidorId = data.id;
      guardar(K_ACTUAL, a);
    }
    if (item.tipo === 'hallazgo' && a && a.uid === item.insUid) {
      const h = a.hallazgos.find(x => x.uid === item.datos.uid);
      if (h) { h.enviado = true; guardar(K_ACTUAL, a); }
    }
    if (item.tipo === 'cerrar') {
      const c = data && data.carpeta;
      const w = data && data.whatsapp;
      let aviso = c && !c.ok ? `Inspección cerrada, pero el PDF no se guardó en la carpeta: ${c.error}` : 'Inspección cerrada. El informe quedó guardado en la carpeta.';
      if (w && w.programado) aviso += ' Se envía a tu WhatsApp.';
      else if (w && w.motivo) aviso += ` WhatsApp: ${w.motivo}`;
      toast(aviso, (c && !c.ok) || (w && !w.programado) ? 'error' : 'ok');
    }
    const v = $('inVista');
    if (v && v.dataset.vista === 'curso') pintarCurso();
    if (v && v.dataset.vista === 'lista') cargarLista();
  }

  // ------------------------------------------------------------ fotos
  async function comprimir(archivo) {
    let fuente;
    try { fuente = await createImageBitmap(archivo, { imageOrientation: 'from-image' }); } catch (e) {
      fuente = await new Promise((ok, mal) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => mal(new Error('No se pudo leer la imagen')); im.src = URL.createObjectURL(archivo); });
    }
    const k = Math.min(1, LADO_MAX / Math.max(fuente.width, fuente.height));
    const c = document.createElement('canvas');
    c.width = Math.round(fuente.width * k); c.height = Math.round(fuente.height * k);
    c.getContext('2d').drawImage(fuente, 0, 0, c.width, c.height);
    return new Promise((ok) => c.toBlob((b) => ok(b || archivo), 'image/jpeg', CALIDAD_JPEG));
  }
  // Miniatura pequeña (texto) para ver la lista de hallazgos sin señal.
  function miniatura(blob) {
    return new Promise((ok) => {
      const im = new Image();
      im.onload = () => {
        const k = 160 / Math.max(im.width, im.height);
        const c = document.createElement('canvas');
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        ok(c.toDataURL('image/jpeg', 0.7));
        URL.revokeObjectURL(im.src);
      };
      im.onerror = () => ok('');
      im.src = URL.createObjectURL(blob);
    });
  }
  async function urlFoto(url) {
    if (urls.has(url)) return urls.get(url);
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('sin foto');
    const u = URL.createObjectURL(await r.blob());
    urls.set(url, u);
    return u;
  }
  function cargarImagenes(raiz) {
    raiz.querySelectorAll('img[data-src]').forEach(async (img) => {
      try { img.src = await urlFoto(img.dataset.src); } catch (e) { img.alt = 'Sin foto'; }
    });
  }
  function verFoto(src) {
    $('inVisorImg').src = src;
    $('inVisor').style.display = 'flex';
  }

  // Marcar sobre la foto con el dedo (igual que en Novedades de planta).
  function marcarFoto(url) {
    return new Promise((resolver) => {
      const capa = document.createElement('div');
      capa.className = 'in-marcar';
      capa.innerHTML = `
        <div class="in-marcar-barra">
          <div class="in-marcar-colores">
            <button type="button" class="activo" data-c="#22E07A" style="--c:#22E07A" aria-label="Verde"></button>
            <button type="button" data-c="#FF3B30" style="--c:#FF3B30" aria-label="Rojo"></button>
            <button type="button" data-c="#FFD60A" style="--c:#FFD60A" aria-label="Amarillo"></button>
          </div>
          <button type="button" class="in-btn in-btn-sec" data-deshacer><i class="fa-solid fa-rotate-left"></i> Deshacer</button>
        </div>
        <div class="in-marcar-lienzo"><canvas></canvas></div>
        <div class="in-marcar-pie">
          <button type="button" class="in-btn in-btn-sec" data-cancelar>Cancelar</button>
          <button type="button" class="in-btn in-btn-pri" data-listo><i class="fa-solid fa-check"></i> Listo</button>
        </div>`;
      document.body.appendChild(capa);
      const canvas = capa.querySelector('canvas');
      const ctx = canvas.getContext('2d');
      const img = new Image();
      let color = '#22E07A';
      const trazos = [];
      let actual = null;
      const grosor = () => Math.max(6, Math.round(Math.max(canvas.width, canvas.height) / 110));
      const redibujar = () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (const t of trazos) {
          ctx.strokeStyle = t.color; ctx.lineWidth = t.grosor;
          ctx.beginPath();
          t.puntos.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
          if (t.puntos.length === 1) ctx.lineTo(t.puntos[0].x + 0.1, t.puntos[0].y);
          ctx.stroke();
        }
      };
      img.onload = () => { canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; redibujar(); };
      img.src = url;
      const punto = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; };
      canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); actual = { color, grosor: grosor(), puntos: [punto(e)] }; trazos.push(actual); redibujar(); });
      canvas.addEventListener('pointermove', (e) => { if (!actual) return; actual.puntos.push(punto(e)); redibujar(); });
      canvas.addEventListener('pointerup', () => { actual = null; });
      canvas.addEventListener('pointercancel', () => { actual = null; });
      capa.querySelector('.in-marcar-colores').addEventListener('click', (e) => {
        const b = e.target.closest('[data-c]');
        if (!b) return;
        color = b.dataset.c;
        capa.querySelectorAll('.in-marcar-colores button').forEach(x => x.classList.toggle('activo', x === b));
      });
      capa.querySelector('[data-deshacer]').addEventListener('click', () => { trazos.pop(); redibujar(); });
      const cerrar = (r) => { capa.remove(); resolver(r); };
      capa.querySelector('[data-cancelar]').addEventListener('click', () => cerrar(null));
      capa.querySelector('[data-listo]').addEventListener('click', () => {
        if (!trazos.length) return cerrar(null);
        canvas.toBlob((b) => cerrar(b), 'image/jpeg', CALIDAD_JPEG);
      });
    });
  }

  // ------------------------------------------------------------ slots
  async function actualizarSlots(almacen) {
    try {
      const { res, data } = await api('/api/inspecciones/slots?almacen=' + encodeURIComponent(almacen));
      if (res.ok && Array.isArray(data)) guardar(K_SLOTS + almacen, data);
    } catch (e) { /* sin red: se usa lo guardado */ }
  }
  // Slots conocidos: los del servidor (con cuántas veces tuvieron hallazgo
  // en inspecciones anteriores) más los usados en esta inspección.
  function slotsConocidos(a) {
    const mapa = new Map();
    for (const s of leer(K_SLOTS + a.almacen, [])) mapa.set(s.slot, { slot: s.slot, antes: s.veces });
    for (const h of a.hallazgos) if (!mapa.has(h.slot)) mapa.set(h.slot, { slot: h.slot, antes: 0 });
    return [...mapa.values()].sort((x, y) => x.slot.localeCompare(y.slot));
  }
  // Veces que el slot tuvo hallazgo en inspecciones ANTERIORES (los de esta
  // misma inspección no cuentan como reincidencia).
  function vecesAntes(a, slot) {
    const s = leer(K_SLOTS + a.almacen, []).find(x => x.slot === slot);
    if (!s) return 0;
    const enEsta = a.hallazgos.filter(h => h.slot === slot && h.enviado).length;
    return Math.max(0, Number(s.veces) - enEsta);
  }

  // ============================================================ LISTA
  async function irLista() {
    const v = $('inVista');
    v.dataset.vista = 'lista';
    const a = leer(K_ACTUAL, null);
    v.innerHTML = `
      ${a ? `<button type="button" class="in-card in-continuar" id="lContinuar">
        <i class="fa-solid fa-person-walking"></i>
        <div><b>Inspección en curso · ${esc(a.almacen)}</b><small>${a.hallazgos.length} hallazgo(s) · desde ${esc(fechaHora(a.iniciada_en))}</small></div>
        <span class="in-btn in-btn-pri">Continuar <i class="fa-solid fa-arrow-right"></i></span></button>` : ''}
      <div class="in-barra">
        <h2 class="in-titulo">Inspecciones</h2>
        ${cat && cat.puedeRegistrar && !a ? '<button type="button" class="in-btn in-btn-cta" id="lNueva"><i class="fa-solid fa-plus"></i> Nueva inspección</button>' : ''}
      </div>
      <div class="in-filtros">
        <select id="lAlmacen" aria-label="Almacén"><option value="">Todos los almacenes</option>${(cat ? cat.almacenes : []).map(x => `<option ${x === filtroAlmacen ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      </div>
      <div class="in-lista" id="lLista"><p class="in-vacio">Cargando…</p></div>`;
    if ($('lContinuar')) $('lContinuar').addEventListener('click', irCurso);
    if ($('lNueva')) $('lNueva').addEventListener('click', irNueva);
    $('lAlmacen').addEventListener('change', () => { filtroAlmacen = $('lAlmacen').value; cargarLista(); });
    cargarLista();
  }

  async function cargarLista() {
    const cont = $('lLista');
    if (!cont) return;
    let data = null;
    try {
      const r = await api('/api/inspecciones' + (filtroAlmacen ? '?almacen=' + encodeURIComponent(filtroAlmacen) : ''));
      if (r.res.ok) data = r.data;
    } catch (e) { data = null; }
    if (!$('lLista')) return;
    if (!data) { cont.innerHTML = '<p class="in-vacio"><i class="fa-solid fa-wifi"></i> Sin señal: la lista se ve cuando vuelva la conexión. Puedes seguir con la inspección en curso.</p>'; return; }
    if (!data.length) { cont.innerHTML = '<p class="in-vacio">No hay inspecciones todavía.</p>'; return; }
    cont.innerHTML = data.map(i => `
      <button type="button" class="in-card in-item" data-id="${i.id}">
        <div class="in-item-izq"><b>${esc(i.consecutivo)}</b><small>${esc(fechaHora(i.iniciada_en))}</small></div>
        <div class="in-item-centro">
          <div class="in-item-titulo">${esc(i.almacen)} <span class="in-chip ${i.estado === 'Cerrada' ? 'cerrada' : 'curso'}">${esc(i.estado)}</span></div>
          <div class="in-item-sub">${esc(i.auditor_nombre || '')} · ${esc(i.tipo || '')}${i.firma_nombre ? ' · firmó ' + esc(i.firma_nombre) : ''}</div>
        </div>
        <div class="in-item-der">
          <span class="in-conteo">${puntoHtml('Rojo')}${i.rojos}</span><span class="in-conteo">${puntoHtml('Amarillo')}${i.amarillos}</span><span class="in-conteo">${puntoHtml('Verde')}${i.verdes}</span>
          ${i.estado === 'Cerrada' ? `<small>Índice ${numero(i.indice)}</small>` : `<small>${i.total} hallazgo(s)</small>`}
        </div>
      </button>`).join('');
    cont.querySelectorAll('.in-item').forEach(b => b.addEventListener('click', () => irDetalle(Number(b.dataset.id))));
  }

  // ============================================================ NUEVA
  function irNueva() {
    const v = $('inVista');
    v.dataset.vista = 'nueva';
    const sel = { almacen: '', tipo: 'Programada' };
    v.innerHTML = `
      <div class="in-volver"><button type="button" class="in-btn in-btn-sec" id="nVolver"><i class="fa-solid fa-arrow-left"></i> Volver</button><h2>Nueva inspección</h2></div>
      <div class="in-card in-form">
        <div class="in-campo"><span>Almacén <em>*</em></span>
          <div class="in-almacenes" id="nAlmacenes">${cat.almacenes.map(x => `<button type="button" class="in-opcion" data-almacen="${esc(x)}">${esc(x.replace('Almacén ', ''))}</button>`).join('')}</div></div>
        <div class="in-campo"><span>Tipo</span>
          <div class="in-segs" id="nTipos">${cat.tipos.map(t => `<button type="button" class="in-opcion ${t === sel.tipo ? 'activo' : ''}" data-tipo="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>
        <label class="in-campo"><span>¿Quién acompaña por parte del almacén? <em>*</em></span>
          <input type="text" id="nAcomp" maxlength="120" list="nAcompLista" autocomplete="off" placeholder="Nombre del responsable o encargado">
          <datalist id="nAcompLista">${leer(K_ACOMP, []).map(x => `<option value="${esc(x)}"></option>`).join('')}</datalist></label>
        <label class="in-campo"><span>Observación</span>
          <textarea id="nObs" rows="2" maxlength="500" placeholder="Opcional"></textarea></label>
        <div class="in-error" id="nError"></div>
        <button type="button" class="in-btn in-btn-cta in-btn-grande" id="nEmpezar"><i class="fa-solid fa-play"></i> Empezar inspección</button>
      </div>`;
    $('nVolver').addEventListener('click', irLista);
    $('nAlmacenes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-almacen]');
      if (!b) return;
      sel.almacen = b.dataset.almacen;
      $('nAlmacenes').querySelectorAll('.in-opcion').forEach(x => x.classList.toggle('activo', x === b));
    });
    $('nTipos').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tipo]');
      if (!b) return;
      sel.tipo = b.dataset.tipo;
      $('nTipos').querySelectorAll('.in-opcion').forEach(x => x.classList.toggle('activo', x === b));
    });
    $('nEmpezar').addEventListener('click', async () => {
      const acomp = $('nAcomp').value.trim().replace(/\s+/g, ' ');
      if (!sel.almacen) { $('nError').textContent = 'Elige el almacén'; return; }
      if (!acomp) { $('nError').textContent = 'Escribe quién acompaña por parte del almacén'; return; }
      const a = {
        uid: uid(), almacen: sel.almacen, tipo: sel.tipo, acompanante: acomp,
        observacion: $('nObs').value.trim(), iniciada_en: new Date().toISOString(),
        consecutivo: null, servidorId: null, hallazgos: [],
      };
      guardar(K_ACTUAL, a);
      guardar(K_ACOMP, [acomp, ...leer(K_ACOMP, []).filter(x => x.toLowerCase() !== acomp.toLowerCase())].slice(0, 15));
      await encolar({ tipo: 'inspeccion', datos: { uid: a.uid, almacen: a.almacen, tipo: a.tipo, acompanante: a.acompanante, observacion: a.observacion, iniciada_en: a.iniciada_en } });
      actualizarSlots(a.almacen);
      contarCola().then(sincronizar);
      irCurso();
    });
  }

  // ============================================================ EN CURSO
  function irCurso() {
    const v = $('inVista');
    v.dataset.vista = 'curso';
    const a = leer(K_ACTUAL, null);
    if (!a) return irLista();
    v.innerHTML = `
      <div class="in-volver"><button type="button" class="in-btn in-btn-sec" id="cVolver"><i class="fa-solid fa-arrow-left"></i> Lista</button><h2 id="cTitulo"></h2></div>
      <div class="in-card in-curso-cab" id="cCab"></div>
      <button type="button" class="in-btn in-btn-cta in-btn-grande" id="cAgregar"><i class="fa-solid fa-camera"></i> Agregar hallazgo</button>
      <div class="in-lista" id="cHallazgos"></div>
      <button type="button" class="in-btn in-btn-ok in-btn-grande" id="cTerminar"><i class="fa-solid fa-flag-checkered"></i> Terminar inspección</button>`;
    $('cVolver').addEventListener('click', irLista);
    $('cAgregar').addEventListener('click', () => irHallazgo());
    $('cTerminar').addEventListener('click', irTerminar);
    actualizarSlots(a.almacen).then(() => { if ($('inVista').dataset.vista === 'curso') pintarCurso(); });
    pintarCurso();
  }

  function pintarCurso() {
    const a = leer(K_ACTUAL, null);
    if (!a || !$('cCab')) return;
    const cuenta = { Rojo: 0, Amarillo: 0, Verde: 0 };
    a.hallazgos.forEach(h => { cuenta[h.criticidad] += 1; });
    const indice = a.hallazgos.reduce((t, h) => t + (cat.puntos[h.criticidad] || 0), 0);
    $('cTitulo').textContent = a.almacen;
    $('cCab').innerHTML = `
      <div><small>Consecutivo</small><b>${esc(a.consecutivo || 'Se asigna al enviar')}</b></div>
      <div><small>Inició</small><b>${esc(fechaHora(a.iniciada_en))}</b></div>
      <div><small>Acompaña</small><b>${esc(a.acompanante)}</b></div>
      <div><small>Hallazgos</small><b class="in-conteos"><span class="in-conteo">${puntoHtml('Rojo')}${cuenta.Rojo}</span><span class="in-conteo">${puntoHtml('Amarillo')}${cuenta.Amarillo}</span><span class="in-conteo">${puntoHtml('Verde')}${cuenta.Verde}</span></b></div>
      <div><small>Índice</small><b>${numero(indice)}</b></div>
      ${pendientes ? `<div class="in-cab-envio"><small>Envío</small><b><i class="fa-regular fa-clock"></i> ${pendientes} por enviar${enLinea ? '' : ' (sin señal)'}</b></div>` : ''}`;
    const cont = $('cHallazgos');
    if (!a.hallazgos.length) { cont.innerHTML = '<p class="in-vacio">Todavía no hay hallazgos. Toca "Agregar hallazgo" cuando encuentres algo en un slot.</p>'; return; }
    colaTodo().then(cola => {
      const errores = new Map(cola.filter(x => x.tipo === 'hallazgo' && x.error).map(x => [x.datos.uid, x.error]));
      cont.innerHTML = [...a.hallazgos].reverse().map(h => {
        const antes = vecesAntes(a, h.slot);
        const err = errores.get(h.uid);
        return `
        <div class="in-card in-hallazgo ${CLASE[h.criticidad]}" data-uid="${esc(h.uid)}">
          <div class="in-mini">${h.mini ? `<img src="${h.mini}" alt="">` : '<i class="fa-solid fa-image"></i>'}${h.nFotos > 1 ? `<span>${h.nFotos}</span>` : ''}</div>
          <div class="in-hallazgo-cuerpo">
            <div class="in-hallazgo-top">${puntoHtml(h.criticidad)}<b class="in-slot">${esc(h.slot)}</b>
              ${antes ? '<span class="in-repite"><i class="fa-solid fa-repeat"></i> Se repite</span>' : ''}
              <span class="in-envio ${h.enviado ? 'ok' : ''}">${h.enviado ? '<i class="fa-solid fa-check"></i> Enviado' : '<i class="fa-regular fa-clock"></i> Por enviar'}</span></div>
            <div class="in-hallazgo-cat"><i class="fa-solid ${ICONO_CAT[h.categoria] || 'fa-circle'}"></i> ${esc(h.categoria)}</div>
            <div class="in-hallazgo-desc">${esc(h.descripcion)}</div>
            ${err ? `<div class="in-error">No se pudo enviar: ${esc(err)}</div>` : ''}
          </div>
          <button type="button" class="in-btn-icono" data-quitar="${esc(h.uid)}" aria-label="Quitar hallazgo"><i class="fa-solid fa-trash"></i></button>
        </div>`;
      }).join('');
      cont.querySelectorAll('[data-quitar]').forEach(b => b.addEventListener('click', () => quitarHallazgo(b.dataset.quitar)));
    });
  }

  async function quitarHallazgo(huid) {
    if (!confirm('¿Quitar este hallazgo de la inspección?')) return;
    const a = leer(K_ACTUAL, null);
    const h = a.hallazgos.find(x => x.uid === huid);
    if (!h) return;
    // Si todavía no se envió, basta con sacarlo de la cola.
    const cola = await colaTodo();
    const enCola = cola.find(x => x.tipo === 'hallazgo' && x.datos.uid === huid);
    if (enCola) await colaQuitar(enCola.id);
    else await encolar({ tipo: 'quitar', insUid: a.uid, uid: huid });
    a.hallazgos = a.hallazgos.filter(x => x.uid !== huid);
    guardar(K_ACTUAL, a);
    await contarCola();
    sincronizar();
    pintarCurso();
  }

  // ============================================================ HALLAZGO
  function irHallazgo() {
    const a = leer(K_ACTUAL, null);
    const v = $('inVista');
    v.dataset.vista = 'hallazgo';
    const h = { categoria: '', criticidad: '', fotos: [] }; // fotos: [{ blob, url }]
    v.innerHTML = `
      <div class="in-volver"><button type="button" class="in-btn in-btn-sec" id="hVolver"><i class="fa-solid fa-arrow-left"></i> Volver</button><h2>Nuevo hallazgo · ${esc(a.almacen)}</h2></div>
      <div class="in-card in-form">
        <div class="in-campo"><span>Fotos <em>*</em> <small>(al menos una, hasta ${cat.maxFotos})</small></span>
          <div class="in-fotos" id="hFotos"></div>
          <div class="in-fotos-botones">
            <button type="button" class="in-btn in-btn-pri" id="hCamara"><i class="fa-solid fa-camera"></i> Tomar foto</button>
            <button type="button" class="in-btn in-btn-sec" id="hGaleria"><i class="fa-solid fa-images"></i> Galería</button>
          </div></div>
        <div class="in-campo in-con-sug"><label for="hSlot">Slot <em>*</em></label>
          <input type="text" id="hSlot" class="in-dato" maxlength="40" autocomplete="off" autocapitalize="characters" placeholder="Código del slot, ej. A-01-03">
          <small id="hSlotInfo" class="in-ayuda"></small>
          <div class="in-sug" id="hSlotSug" hidden></div></div>
        <div class="in-campo"><span>Categoría <em>*</em></span>
          <div class="in-categorias" id="hCats">${cat.categorias.map(c => `<button type="button" class="in-opcion" data-cat="${esc(c)}"><i class="fa-solid ${ICONO_CAT[c] || 'fa-circle'}"></i> ${esc(c)}</button>`).join('')}</div></div>
        <div class="in-campo"><span>Criticidad <em>*</em></span>
          <div class="in-colores" id="hColores">${cat.criticidades.map(c => `<button type="button" class="in-color ${CLASE[c]}" data-color="${c}" aria-label="${c}"><span class="in-punto ${CLASE[c]}"></span></button>`).join('')}</div></div>
        <label class="in-campo"><span>Descripción <em>*</em></span>
          <textarea id="hDesc" rows="3" maxlength="500"></textarea></label>
        <details class="in-mas"><summary>Referencia, lote y cantidad (opcional)</summary>
          <div class="in-mas-cuerpo">
            <div class="in-campo in-con-sug"><label for="hRef">Referencia</label>
              <input type="text" id="hRef" class="in-dato" maxlength="100" autocomplete="off" placeholder="Escribe para buscar">
              <small id="hRefDesc" class="in-ayuda"></small>
              <div class="in-sug" id="hRefSug" hidden></div></div>
            <div class="in-fila-2">
              <label class="in-campo"><span>Lote</span><input type="text" id="hLote" class="in-dato" maxlength="100" autocomplete="off"></label>
              <label class="in-campo"><span>Cantidad</span><input type="number" id="hCant" class="in-dato" inputmode="numeric" min="0"></label>
            </div>
          </div></details>
        <div class="in-error" id="hError"></div>
        <button type="button" class="in-btn in-btn-cta in-btn-grande" id="hGuardar"><i class="fa-solid fa-floppy-disk"></i> Guardar hallazgo</button>
      </div>`;
    window.scrollTo(0, 0);
    $('hVolver').addEventListener('click', () => {
      if ((h.fotos.length || $('hDesc').value.trim()) && !confirm('¿Salir sin guardar este hallazgo?')) return;
      h.fotos.forEach(f => URL.revokeObjectURL(f.url));
      irCurso();
    });

    const pintarFotos = () => {
      $('hFotos').innerHTML = h.fotos.map((f, i) => `<div class="in-foto"><img src="${f.url}" alt="">
        <button type="button" class="in-foto-quitar" data-quitar="${i}" aria-label="Quitar foto"><i class="fa-solid fa-xmark"></i></button>
        <button type="button" class="in-foto-marcar" data-marcar="${i}"><i class="fa-solid fa-pen"></i> Marcar</button></div>`).join('');
      const lleno = h.fotos.length >= cat.maxFotos;
      $('hCamara').disabled = lleno; $('hGaleria').disabled = lleno;
      if (h.fotos.length) $('hError').textContent = '';
    };
    const agregar = async (input) => {
      const archivos = Array.from(input.files || []);
      input.value = '';
      for (const f of archivos) {
        if (h.fotos.length >= cat.maxFotos) break;
        try { const blob = await comprimir(f); h.fotos.push({ blob, url: URL.createObjectURL(blob) }); } catch (e) { toast('No se pudo leer una foto', 'error'); }
      }
      pintarFotos();
    };
    $('hCamara').addEventListener('click', () => { const i = $('inArchivoCamara'); i.onchange = () => agregar(i); i.click(); });
    $('hGaleria').addEventListener('click', () => { const i = $('inArchivoGaleria'); i.onchange = () => agregar(i); i.click(); });
    $('hFotos').addEventListener('click', async (e) => {
      const q = e.target.closest('[data-quitar]');
      if (q) { const i = Number(q.dataset.quitar); URL.revokeObjectURL(h.fotos[i].url); h.fotos.splice(i, 1); return pintarFotos(); }
      const m = e.target.closest('[data-marcar]');
      if (m) {
        const i = Number(m.dataset.marcar);
        const blob = await marcarFoto(h.fotos[i].url);
        if (blob) { URL.revokeObjectURL(h.fotos[i].url); h.fotos[i] = { blob, url: URL.createObjectURL(blob) }; pintarFotos(); }
      }
    });

    // Slot: sugerencias con los ya usados y aviso de reincidencia.
    const conocidos = slotsConocidos(a);
    const infoSlot = () => {
      const s = normalizarSlot($('hSlot').value);
      const antes = s ? vecesAntes(a, s) : 0;
      const enEsta = a.hallazgos.filter(x => x.slot === s).length;
      $('hSlotInfo').innerHTML = !s ? '' : antes
        ? `<span class="in-repite"><i class="fa-solid fa-repeat"></i> Se repite: este slot ya tuvo ${antes} hallazgo(s) en inspecciones anteriores</span>`
        : (enEsta ? `Ya tiene ${enEsta} hallazgo(s) en esta inspección` : 'Slot nuevo: queda guardado para la próxima');
    };
    autocompletar($('hSlot'), $('hSlotSug'), (q) => {
      const k = normalizarSlot(q);
      return conocidos.filter(x => x.slot.includes(k)).slice(0, 10).map(x => ({ titulo: x.slot, sub: x.antes ? `${x.antes} hallazgo(s) antes` : 'En esta inspección', valor: x.slot }));
    }, (o) => { $('hSlot').value = o.valor; infoSlot(); }, 1);
    $('hSlot').addEventListener('input', infoSlot);
    $('hSlot').addEventListener('blur', () => { $('hSlot').value = normalizarSlot($('hSlot').value); infoSlot(); });

    $('hCats').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      h.categoria = b.dataset.cat;
      $('hCats').querySelectorAll('.in-opcion').forEach(x => x.classList.toggle('activo', x === b));
    });
    $('hColores').addEventListener('click', (e) => {
      const b = e.target.closest('[data-color]');
      if (!b) return;
      h.criticidad = b.dataset.color;
      $('hColores').querySelectorAll('.in-color').forEach(x => x.classList.toggle('activo', x === b));
    });
    autocompletar($('hRef'), $('hRefSug'), async (q) => {
      const p = new URLSearchParams({ q, origen: 'USABLES', estado: 'activas', limite: 12 });
      const { res, data } = await api('/api/maestro/items?' + p.toString());
      if (!res.ok || !data) return [];
      return (data.filas || []).map(f => ({ titulo: f.referencia, sub: f.descripcion || '', valor: f.referencia }));
    }, (o) => { $('hRef').value = o.valor; $('hRefDesc').textContent = o.sub || ''; }, 2);

    $('hGuardar').addEventListener('click', async () => {
      const slot = normalizarSlot($('hSlot').value);
      const descripcion = $('hDesc').value.trim();
      const cant = $('hCant').value.trim();
      const err = !h.fotos.length ? 'Agrega al menos una foto (es obligatoria)'
        : !slot ? 'Escribe el código del slot'
          : !h.categoria ? 'Elige la categoría'
            : !h.criticidad ? 'Elige la criticidad'
              : !descripcion ? 'Describe el hallazgo'
                : (cant && !/^\d+$/.test(cant)) ? 'La cantidad debe ser un número entero' : '';
      $('hError').textContent = err;
      if (err) return;
      $('hGuardar').disabled = true;
      const datos = {
        uid: uid(), slot, categoria: h.categoria, criticidad: h.criticidad, descripcion,
        referencia: $('hRef').value.trim(), lote: $('hLote').value.trim(), cantidad: cant === '' ? null : Number(cant),
        creado_en: new Date().toISOString(),
      };
      const mini = await miniatura(h.fotos[0].blob);
      await encolar({ tipo: 'hallazgo', insUid: a.uid, datos, fotos: h.fotos.map(f => f.blob) });
      const act = leer(K_ACTUAL, a);
      act.hallazgos.push({ ...datos, mini, nFotos: h.fotos.length, enviado: false });
      if (!guardar(K_ACTUAL, act)) {
        // Sin espacio para la miniatura: se guarda sin ella.
        act.hallazgos[act.hallazgos.length - 1].mini = '';
        guardar(K_ACTUAL, act);
      }
      h.fotos.forEach(f => URL.revokeObjectURL(f.url));
      toast(`Hallazgo guardado en el slot ${slot}`, 'ok');
      await contarCola();
      sincronizar();
      irCurso();
    });
  }

  // Lista de sugerencias bajo un campo. buscar(q) -> [{ titulo, sub, valor }].
  function autocompletar(input, lista, buscar, elegir, minimo) {
    let t = null, n = 0, opciones = [];
    const cerrar = () => { lista.hidden = true; lista.innerHTML = ''; };
    const mostrar = async () => {
      const q = input.value.trim();
      if (q.length < minimo) { cerrar(); return; }
      const mio = ++n;
      try { opciones = await buscar(q); } catch (e) { opciones = []; }
      if (mio !== n) return;
      if (!opciones.length) { cerrar(); return; }
      lista.innerHTML = opciones.map((o, i) => `<button type="button" class="in-sug-op" data-i="${i}"><b>${esc(o.titulo)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('');
      lista.hidden = false;
    };
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(mostrar, 200); });
    lista.addEventListener('mousedown', (e) => e.preventDefault());
    lista.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; elegir(opciones[Number(b.dataset.i)]); cerrar(); });
    input.addEventListener('blur', () => setTimeout(cerrar, 150));
  }

  // ============================================================ TERMINAR
  function irTerminar() {
    const a = leer(K_ACTUAL, null);
    const v = $('inVista');
    v.dataset.vista = 'terminar';
    const cuenta = { Rojo: 0, Amarillo: 0, Verde: 0 };
    a.hallazgos.forEach(x => { cuenta[x.criticidad] += 1; });
    const indice = a.hallazgos.reduce((t, x) => t + (cat.puntos[x.criticidad] || 0), 0);
    const repiten = [...new Set(a.hallazgos.filter(x => vecesAntes(a, x.slot)).map(x => x.slot))];
    v.innerHTML = `
      <div class="in-volver"><button type="button" class="in-btn in-btn-sec" id="tVolver"><i class="fa-solid fa-arrow-left"></i> Volver</button><h2>Terminar · ${esc(a.almacen)}</h2></div>
      <div class="in-card in-form">
        <div class="in-resumen">
          <div><small>Hallazgos</small><b>${a.hallazgos.length}</b><span class="in-conteos"><span class="in-conteo">${puntoHtml('Rojo')}${cuenta.Rojo}</span><span class="in-conteo">${puntoHtml('Amarillo')}${cuenta.Amarillo}</span><span class="in-conteo">${puntoHtml('Verde')}${cuenta.Verde}</span></span></div>
          <div><small>Índice</small><b>${numero(indice)}</b><span class="in-ayuda">Rojo ${cat.puntos.Rojo} · Amarillo ${cat.puntos.Amarillo} · Verde ${cat.puntos.Verde}</span></div>
          <div><small>Slots que se repiten</small><b>${repiten.length}</b><span class="in-ayuda">${esc(repiten.join(', ') || 'Ninguno')}</span></div>
        </div>
        <label class="in-campo"><span>Observación general</span>
          <textarea id="tObs" rows="2" maxlength="500" placeholder="Opcional">${esc(a.observacion || '')}</textarea></label>
        <label class="in-campo"><span>Responsable del almacén que firma <em>*</em></span>
          <input type="text" id="tNombre" maxlength="120" value="${esc(a.acompanante)}"></label>
        <div class="in-campo"><span>Firma <em>*</em> <small>(con el dedo)</small></span>
          <div class="in-firma"><canvas id="tFirma"></canvas><button type="button" class="in-btn in-btn-sec in-btn-mini" id="tBorrar"><i class="fa-solid fa-eraser"></i> Borrar</button></div></div>
        <div class="in-error" id="tError"></div>
        <button type="button" class="in-btn in-btn-ok in-btn-grande" id="tCerrar"><i class="fa-solid fa-lock"></i> Cerrar inspección y generar informe</button>
      </div>`;
    window.scrollTo(0, 0);
    $('tVolver').addEventListener('click', irCurso);
    const firma = padFirma($('tFirma'));
    $('tBorrar').addEventListener('click', firma.borrar);
    $('tCerrar').addEventListener('click', async () => {
      const nombre = $('tNombre').value.trim().replace(/\s+/g, ' ');
      const err = !nombre ? 'Escribe el nombre del responsable del almacén' : !firma.tieneTrazo() ? 'Falta la firma del responsable del almacén' : '';
      $('tError').textContent = err;
      if (err) return;
      if (!a.hallazgos.length && !confirm('La inspección no tiene hallazgos. ¿Cerrarla así (almacén sin novedades)?')) return;
      $('tCerrar').disabled = true;
      const blob = await firma.blob();
      await encolar({ tipo: 'cerrar', insUid: a.uid, datos: { firma_nombre: nombre, observacion: $('tObs').value.trim(), terminada_en: new Date().toISOString() }, firma: blob });
      localStorage.removeItem(K_ACTUAL);
      toast(enLinea ? 'Cerrando la inspección y generando el informe…' : 'Inspección cerrada en el celular. Se envía cuando vuelva la señal.', 'ok');
      await contarCola();
      sincronizar();
      irLista();
    });
  }

  function padFirma(canvas) {
    const ctx = canvas.getContext('2d');
    let trazo = false, hay = false;
    const ajustar = () => {
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.round(r.width * 2); canvas.height = Math.round(r.height * 2);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111B43';
      hay = false;
    };
    ajustar();
    const p = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); trazo = true; const [x, y] = p(e); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y); ctx.stroke(); hay = true; });
    canvas.addEventListener('pointermove', (e) => { if (!trazo) return; const [x, y] = p(e); ctx.lineTo(x, y); ctx.stroke(); });
    canvas.addEventListener('pointerup', () => { trazo = false; });
    canvas.addEventListener('pointercancel', () => { trazo = false; });
    return {
      borrar: ajustar,
      tieneTrazo: () => hay,
      blob: () => new Promise((ok) => canvas.toBlob(ok, 'image/png')),
    };
  }

  // ============================================================ DETALLE
  async function irDetalle(id) {
    const v = $('inVista');
    v.dataset.vista = 'detalle';
    v.innerHTML = '<p class="in-vacio">Cargando…</p>';
    const { res, data } = await api('/api/inspecciones/' + id).catch(() => ({ res: { ok: false }, data: null }));
    if (!res.ok || !data) { toast((data && data.error) || 'No se pudo abrir (¿sin señal?)', 'error'); return irLista(); }
    detalle = data;
    const d = data;
    const r = d.resumen;
    let comp = 'Primera inspección de este almacén';
    if (d.anterior) {
      const dif = r.indice - Number(d.anterior.indice || 0);
      comp = `Anterior ${d.anterior.consecutivo}: ${numero(d.anterior.indice)} · ${dif < 0 ? 'mejoró' : dif > 0 ? 'empeoró' : 'igual'}`;
    }
    const cats = Object.entries(r.porCategoria).sort((x, y) => y[1] - x[1]);
    const local = leer(K_ACTUAL, null);
    v.innerHTML = `
      <div class="in-volver"><button type="button" class="in-btn in-btn-sec" id="dVolver"><i class="fa-solid fa-arrow-left"></i> Lista</button><h2>${esc(d.consecutivo)} · ${esc(d.almacen)}</h2></div>
      <div class="in-card in-form">
        <div class="in-det-cab">
          <span class="in-chip ${d.estado === 'Cerrada' ? 'cerrada' : 'curso'}">${esc(d.estado)}</span>
          <span class="in-item-sub">${esc(d.tipo || '')} · Auditor ${esc(d.auditor_nombre || '')} · acompañó ${esc(d.acompanante || '')} · ${esc(fechaHora(d.iniciada_en))}${d.terminada_en ? ' a ' + esc(fechaHora(d.terminada_en)) : ''}</span>
        </div>
        <div class="in-resumen">
          <div><small>Hallazgos</small><b>${r.total}</b><span class="in-conteos"><span class="in-conteo">${puntoHtml('Rojo')}${r.porColor.Rojo}</span><span class="in-conteo">${puntoHtml('Amarillo')}${r.porColor.Amarillo}</span><span class="in-conteo">${puntoHtml('Verde')}${r.porColor.Verde}</span></span></div>
          <div><small>Índice</small><b>${numero(r.indice)}</b><span class="in-ayuda">${esc(comp)}</span></div>
          <div><small>Slots con hallazgo</small><b>${r.slots}</b><span class="in-ayuda">${d.hallazgos.filter(h => h.repite).length} se repiten</span></div>
        </div>
        ${cats.length ? `<div class="in-cats-res">${cats.map(([c, n]) => `<span><i class="fa-solid ${ICONO_CAT[c] || 'fa-circle'}"></i> ${esc(c)} <b>${n}</b></span>`).join('')}</div>` : ''}
        ${d.observacion ? `<p class="in-obs"><b>Observación:</b> ${esc(d.observacion)}</p>` : ''}
        ${d.firma_nombre ? `<div class="in-firma-ver"><img data-src="/api/inspecciones/${d.id}/firma" alt="Firma"><small>Firmó ${esc(d.firma_nombre)} (responsable del almacén)</small></div>` : ''}
        <div class="in-acciones">
          ${d.estado === 'Cerrada' ? '<button type="button" class="in-btn in-btn-wa" id="dWhatsapp"><i class="fa-brands fa-whatsapp"></i> Enviar a mi WhatsApp</button><button type="button" class="in-btn in-btn-sec" id="dPdf"><i class="fa-solid fa-file-pdf"></i> Ver PDF</button>' : ''}
          ${d.estado === 'Cerrada' && cat.puedeRegistrar ? '<button type="button" class="in-btn in-btn-sec" id="dCarpeta"><i class="fa-solid fa-folder-open"></i> Guardar en carpeta</button>' : ''}
          ${d.estado === 'En curso' && d.puedeTrabajar && !local ? '<button type="button" class="in-btn in-btn-pri" id="dContinuar"><i class="fa-solid fa-person-walking"></i> Continuar en este celular</button>' : ''}
          ${d.esGestion && d.estado === 'Cerrada' ? '<button type="button" class="in-btn in-btn-sec" id="dReabrir"><i class="fa-solid fa-lock-open"></i> Reabrir</button>' : ''}
          ${d.esGestion ? '<button type="button" class="in-btn in-btn-peligro" id="dEliminar"><i class="fa-solid fa-trash"></i> Eliminar</button>' : ''}
        </div>
      </div>
      <div class="in-lista">${d.hallazgos.map(h => `
        <div class="in-card in-hallazgo ${CLASE[h.criticidad]}">
          <div class="in-hallazgo-cuerpo">
            <div class="in-hallazgo-top">${puntoHtml(h.criticidad)}<b class="in-slot">${esc(h.slot)}</b>
              ${h.repite ? `<span class="in-repite"><i class="fa-solid fa-repeat"></i> Se repite (${h.repite.veces} antes, última ${esc(h.repite.ultima.consecutivo)})</span>` : ''}</div>
            <div class="in-hallazgo-cat"><i class="fa-solid ${ICONO_CAT[h.categoria] || 'fa-circle'}"></i> ${esc(h.categoria)}</div>
            <div class="in-hallazgo-desc">${esc(h.descripcion)}</div>
            ${h.referencia || h.lote || h.cantidad != null ? `<div class="in-item-sub">${[h.referencia ? 'Ref. ' + esc(h.referencia) : '', h.lote ? 'Lote ' + esc(h.lote) : '', h.cantidad != null ? 'Cantidad ' + numero(h.cantidad) : ''].filter(Boolean).join(' · ')}</div>` : ''}
            <div class="in-fotos">${h.fotos.map(f => `<button type="button" class="in-foto" data-ver="/api/inspecciones/${d.id}/hallazgos/${h.id}/fotos/${f.id}"><img data-src="/api/inspecciones/${d.id}/hallazgos/${h.id}/fotos/${f.id}?mini=1" alt=""></button>`).join('')}</div>
          </div>
        </div>`).join('') || '<p class="in-vacio">Sin hallazgos: el almacén se encontró sin novedades.</p>'}</div>`;
    cargarImagenes(v);
    $('dVolver').addEventListener('click', irLista);
    v.querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', async () => { try { verFoto(await urlFoto(b.dataset.ver)); } catch (e) { toast('No se pudo abrir la foto', 'error'); } }));
    if ($('dPdf')) $('dPdf').addEventListener('click', verPdf);
    if ($('dWhatsapp')) $('dWhatsapp').addEventListener('click', enviarPorBot);
    if ($('dCarpeta')) $('dCarpeta').addEventListener('click', async () => {
      const { res: r2, data: d2 } = await api(`/api/inspecciones/${d.id}/archivar`, { method: 'POST' });
      toast(r2.ok ? `Guardado en la carpeta: ${d2.ruta}` : (d2 && d2.error) || 'No se pudo guardar', r2.ok ? 'ok' : 'error');
    });
    if ($('dContinuar')) $('dContinuar').addEventListener('click', () => {
      guardar(K_ACTUAL, {
        uid: d.uid, almacen: d.almacen, tipo: d.tipo, acompanante: d.acompanante, observacion: d.observacion || '',
        iniciada_en: d.iniciada_en, consecutivo: d.consecutivo, servidorId: d.id,
        hallazgos: d.hallazgos.map(h => ({ uid: h.uid, slot: h.slot, categoria: h.categoria, criticidad: h.criticidad, descripcion: h.descripcion, mini: '', nFotos: h.fotos.length, enviado: true })),
      });
      irCurso();
    });
    if ($('dReabrir')) $('dReabrir').addEventListener('click', async () => {
      if (!confirm(`¿Reabrir ${d.consecutivo}? El auditor podrá agregar o quitar hallazgos y cerrarla de nuevo.`)) return;
      const { res: r2 } = await api(`/api/inspecciones/${d.id}/reabrir`, { method: 'POST' });
      if (r2.ok) { toast('Inspección reabierta', 'ok'); irDetalle(d.id); }
    });
    if ($('dEliminar')) $('dEliminar').addEventListener('click', async () => {
      if (!confirm(`¿Eliminar ${d.consecutivo}? Deja de aparecer en la lista.`)) return;
      const { res: r2 } = await api(`/api/inspecciones/${d.id}`, { method: 'DELETE' });
      if (r2.ok) { toast('Inspección eliminada', 'ok'); irLista(); }
    });
  }

  async function pdfBlob() {
    const r = await fetch(`/api/inspecciones/${detalle.id}/pdf`, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('No se pudo generar el PDF');
    return r.blob();
  }
  async function verPdf() {
    const ventana = window.open('', '_blank');
    try {
      const url = URL.createObjectURL(await pdfBlob());
      if (ventana) ventana.location.href = url;
      else { const a = document.createElement('a'); a.href = url; a.download = `${detalle.consecutivo} - ${detalle.almacen}.pdf`; a.click(); }
    } catch (e) { if (ventana) ventana.close(); toast(e.message, 'error'); }
  }

  // 02/12/2026 (pedido por Julio): sin "Compartir". El bot de la app manda
  // el informe PDF, sin texto, al WhatsApp de quien cierra la inspección y,
  // con este botón, al de quien lo pida.
  async function enviarPorBot() {
    const b = $('dWhatsapp');
    const html = b ? b.innerHTML : '';
    if (b) { b.disabled = true; b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Enviando…'; }
    try {
      const { res, data } = await api(`/api/inspecciones/${detalle.id}/whatsapp`, { method: 'POST' });
      toast(res.ok ? 'Informe enviado a tu WhatsApp' : (data && data.error) || 'No se pudo enviar por WhatsApp', res.ok ? 'ok' : 'error');
    } catch (e) {
      toast('Sin conexión con el servidor', 'error');
    } finally {
      if (b) { b.disabled = false; b.innerHTML = html; }
    }
  }

  // ------------------------------------------------------------ sesión
  const PERMISOS_MODULO = ['inspecciones.registrar', 'inspecciones.ver', 'inspecciones.gestion'];

  async function comprobarSesion() {
    let res, data;
    try {
      res = await fetch('/api/me', { headers: { Authorization: 'Bearer ' + token } });
      data = await res.json();
    } catch (e) {
      // Sin red al abrir: si este celular ya entró con este token, se sigue
      // con lo guardado para poder trabajar en la inspección.
      const g = leer(K_USUARIO, null);
      if (g && g.token === token) { usuarioActual = g.usuario; permisosUsuario = g.permisos || []; enLinea = false; return true; }
      return false;
    }
    if (!(res.ok && data)) { localStorage.removeItem('token'); token = null; return false; }
    usuarioActual = { id: data.id, nombre: data.nombre || data.usuario, rol: data.rol };
    await cargarPermisosDelUsuario();
    guardar(K_USUARIO, { token, usuario: usuarioActual, permisos: permisosUsuario });
    return true;
  }

  async function cargarCatalogos() {
    try {
      const { res, data } = await api('/api/inspecciones/catalogos');
      if (res.ok && data) { cat = data; guardar(K_CATALOGOS, data); return; }
    } catch (e) { /* sin red */ }
    cat = leer(K_CATALOGOS, null);
  }

  async function init() {
    token = localStorage.getItem('token');
    if (!token) { mostrarLogin(); return; }
    if (!(await comprobarSesion())) { mostrarLogin(); return; }
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Inspección de almacén.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    await cargarCatalogos();
    if (!cat) { $('inVista').innerHTML = '<p class="in-vacio">Sin señal y sin datos guardados en este celular. Abre el módulo una vez con conexión.</p>'; return; }

    $('inVisor').addEventListener('click', () => { $('inVisor').style.display = 'none'; });
    window.addEventListener('online', () => { enLinea = true; pintarConexion(); sincronizar(); });
    window.addEventListener('offline', () => { enLinea = false; pintarConexion(); });
    setInterval(() => { if (navigator.onLine) sincronizar(); }, 20000);
    await contarCola();
    sincronizar();
    if (leer(K_ACTUAL, null)) irCurso(); else irLista();
  }

  window.doLogout = async function () {
    if (pendientes && !confirm(`Hay ${pendientes} dato(s) de inspección sin enviar. Quedan guardados en este celular y se envían cuando alguien vuelva a entrar al módulo. ¿Cerrar sesión?`)) return;
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.reload();
  };

  // Copia de la página en el celular para abrir sin señal (solo https).
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw-inspecciones.js', { scope: './inspecciones' })
        .catch((e) => console.warn('Inspecciones: no se pudo guardar la página para uso sin señal:', e.message));
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
