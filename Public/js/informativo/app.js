// ========================================================================
// Reporte informativo (MIGRACIÓN #76, 03/12/2026, pedido por Julio).
//
// Comunicados de Calidad: título, texto y hasta 4 fotos (MIGRACIÓN #77).
// Al guardar, la tablet arma una imagen (encabezado con logo y consecutivo,
// título, fotos en cuadrícula de 2 columnas y texto) y la sube al servidor, que la guarda en la carpeta
// 20.Reporte Informativo y se la manda por WhatsApp a quien guardó (bot de
// la app). El historial permite verla, descargarla, reenviarla a "mi
// WhatsApp", y a quien la creó, editarla o eliminarla.
// Backend: routes/informativo.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const PERMISOS_MODULO = ['informativo.crear', 'informativo.ver'];
  const LADO_MAX = 1600, CALIDAD_JPEG = 0.85;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  let cat = null;
  let lista = [];
  let actual = null;      // reporte abierto en el detalle
  let editando = null;    // reporte que se edita (null = nuevo)
  // Fotos del formulario, en orden: { blob, url, nueva, id } (id = la foto
  // ya guardada en el servidor; las nuevas no tienen id).
  let fotos = [];
  let cargaFotos = 0;     // para no mezclar fotos de otro reporte
  let guardando = false;
  const urlsImagen = new Map();

  // ------------------------------------------------------------ utilidades
  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('riToast');
    t.textContent = texto;
    t.className = 'ri-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'ri-toast'; }, tipo === 'error' ? 6000 : 3500);
  }

  async function api(url, opciones = {}) {
    const o = { ...opciones, headers: { ...(opciones.headers || {}), Authorization: 'Bearer ' + token } };
    if (o.body && !(o.body instanceof FormData) && typeof o.body !== 'string') {
      o.body = JSON.stringify(o.body);
      o.headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, o);
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró. Vuelve a iniciar sesión.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) { const e = new Error((data && data.error) || 'Error del servidor (' + res.status + ')'); e.status = res.status; throw e; }
    return data;
  }

  async function blobDe(url) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    if (res.status === 401) { mostrarLogin(); throw new Error('La sesión se cerró.'); }
    if (!res.ok) throw new Error('No se pudo cargar');
    return res.blob();
  }

  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function fechaCorta(iso) { const [a, m, d] = String(iso || '').split('-'); return d ? `${d}/${m}/${a}` : ''; }
  function fechaLarga(iso) { const [a, m, d] = String(iso || '').split('-').map(Number); return d ? `${d} de ${MESES[m - 1]} de ${a}` : ''; }
  function horaCorta(hhmmss) {
    if (!hhmmss) return '';
    const [h, m] = String(hhmmss).split(':').map(Number);
    const h12 = ((h + 11) % 12) + 1;
    return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }

  // ------------------------------------------------------------ vistas y navegación
  function mostrarVista(v) {
    $('riVistaLista').style.display = v === 'lista' ? '' : 'none';
    $('riVistaForm').style.display = v === 'form' ? '' : 'none';
    $('riVistaDetalle').style.display = v === 'detalle' ? '' : 'none';
    window.scrollTo(0, 0);
  }
  function irA(hash) {
    if (location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  }
  window.addEventListener('popstate', () => { abrirSegunHash(); });

  async function abrirSegunHash() {
    const h = location.hash;
    let m;
    if ((m = h.match(/^#r-(\d+)$/))) return abrirDetalle(Number(m[1]));
    if ((m = h.match(/^#editar-(\d+)$/))) {
      try { const r = await api('/api/informativo/' + m[1]); if (r.puedeEditar) return abrirFormulario(r); return abrirDetalle(r.id); }
      catch (e) { toast(e.message, 'error'); }
    }
    if (h === '#nuevo' && cat && cat.puedeCrear) return abrirFormulario(null);
    mostrarVista('lista');
    cargarLista();
  }

  // ------------------------------------------------------------ historial
  async function cargarLista() {
    const p = new URLSearchParams();
    const q = $('riFiltroTexto').value.trim();
    if (q) p.set('q', q);
    if ($('riFiltroDesde').value) p.set('desde', $('riFiltroDesde').value);
    if ($('riFiltroHasta').value) p.set('hasta', $('riFiltroHasta').value);
    try {
      const data = await api('/api/informativo?' + p.toString());
      lista = data.reportes || [];
      $('riTotal').textContent = lista.length === 1 ? '1 reporte' : `${lista.length >= 300 ? 'Últimos 300' : lista.length} reportes`;
      pintarLista();
    } catch (e) {
      $('riLista').innerHTML = `<div class="ri-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`;
    }
  }

  function pintarLista() {
    const cont = $('riLista');
    if (!lista.length) {
      cont.innerHTML = '<div class="ri-vacio"><i class="fa-solid fa-bullhorn"></i> No hay reportes con estos filtros.</div>';
      return;
    }
    cont.innerHTML = lista.map(r => `
      <button type="button" class="ri-item" data-id="${r.id}">
        <span class="ri-item-cab"><span class="ri-item-cons">${esc(r.consecutivo)}</span><span class="ri-item-fecha">${fechaCorta(r.fecha)} ${horaCorta(r.hora)}</span></span>
        <span class="ri-item-titulo">${esc(r.titulo)}</span>
        <span class="ri-item-texto">${esc(r.texto)}</span>
        <span class="ri-item-pie">
          <span><i class="fa-solid fa-user"></i> ${esc(r.creado_por_nombre || '')}</span>
          ${r.n_fotos ? `<span class="ri-chip foto"><i class="fa-solid fa-image"></i> ${r.n_fotos === 1 ? '1 foto' : r.n_fotos + ' fotos'}</span>` : ''}
          ${r.carpeta_pendiente ? '<span class="ri-chip pendiente"><i class="fa-solid fa-folder-open"></i> Falta en la carpeta</span>' : ''}
        </span>
      </button>`).join('');
    cont.querySelectorAll('.ri-item').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.getAttribute('data-id'));
      irA('#r-' + id);
      abrirDetalle(id);
    }));
  }

  // ------------------------------------------------------------ detalle
  async function abrirDetalle(id) {
    mostrarVista('detalle');
    $('riDetalle').innerHTML = '<div class="ri-vacio">Cargando…</div>';
    try { actual = await api('/api/informativo/' + id); }
    catch (e) { $('riDetalle').innerHTML = `<div class="ri-vacio">${esc(e.message)}</div>`; return; }
    pintarDetalle();
  }

  async function urlImagen(r, forzar) {
    const clave = `${r.id}|${r.actualizado_en}`;
    if (!forzar && urlsImagen.has(clave)) return urlsImagen.get(clave);
    const url = URL.createObjectURL(await blobDe(`/api/informativo/${r.id}/imagen`));
    urlsImagen.set(clave, url);
    return url;
  }

  function pintarDetalle() {
    const r = actual;
    $('riDetTitulo').textContent = r.consecutivo;
    const avisoCarpeta = r.tiene_imagen && r.carpeta_pendiente
      ? `<div class="ri-aviso alerta"><i class="fa-solid fa-triangle-exclamation"></i> La imagen no está en la carpeta 20.Reporte Informativo${r.img_nombre ? ' (o está la versión anterior)' : ''}.</div>`
      : (r.tiene_imagen && r.img_nombre ? `<div class="ri-aviso ok"><i class="fa-solid fa-folder-open"></i> En la carpeta: ${esc(r.img_nombre)}</div>` : '');
    $('riDetalle').innerHTML = `
      <div class="ri-det">
        <div class="ri-det-img" id="riDetImg">${r.tiene_imagen ? '<div class="ri-vacio">Cargando imagen…</div>' : '<div class="ri-vacio"><i class="fa-solid fa-image"></i> Este reporte todavía no tiene imagen.</div>'}</div>
        <div class="ri-det-lado">
          <div class="ri-det-datos">
            <div><b>${esc(r.titulo)}</b></div>
            <div>${fechaLarga(r.fecha)}, ${horaCorta(r.hora)}</div>
            <div>Publicó: ${esc(r.creado_por_nombre || '')}</div>
          </div>
          ${avisoCarpeta}
          ${r.tiene_imagen ? '<button type="button" class="ri-btn ri-btn-wa" data-accion="whatsapp"><i class="fa-brands fa-whatsapp"></i> Enviar a mi WhatsApp</button>' : ''}
          ${r.tiene_imagen ? '<button type="button" class="ri-btn ri-btn-sec" data-accion="descargar"><i class="fa-solid fa-download"></i> Descargar imagen</button>' : ''}
          ${r.puedeEditar && r.tiene_imagen && r.carpeta_pendiente ? '<button type="button" class="ri-btn ri-btn-sec" data-accion="carpeta"><i class="fa-solid fa-folder-open"></i> Guardar en la carpeta</button>' : ''}
          ${r.puedeEditar && !r.tiene_imagen ? '<button type="button" class="ri-btn ri-btn-pri" data-accion="generar"><i class="fa-solid fa-image"></i> Generar imagen</button>' : ''}
          ${r.puedeEditar ? '<button type="button" class="ri-btn ri-btn-sec" data-accion="editar"><i class="fa-solid fa-pen-to-square"></i> Editar</button>' : ''}
          ${r.puedeEditar ? '<button type="button" class="ri-btn ri-btn-peligro" data-accion="eliminar"><i class="fa-solid fa-trash"></i> Eliminar</button>' : ''}
        </div>
      </div>`;
    $('riDetalle').querySelectorAll('[data-accion]').forEach(b => b.addEventListener('click', () => accion(b.getAttribute('data-accion'), b)));
    if (r.tiene_imagen) {
      urlImagen(r).then((url) => {
        if (actual !== r) return;
        $('riDetImg').innerHTML = `<img src="${url}" alt="Imagen del reporte ${esc(r.consecutivo)}">`;
        $('riDetImg').querySelector('img').addEventListener('click', () => { $('riVisorImg').src = url; $('riVisor').style.display = 'flex'; });
      }).catch(() => { if (actual === r) $('riDetImg').innerHTML = '<div class="ri-vacio">No se pudo cargar la imagen.</div>'; });
    }
  }

  async function accion(a, boton) {
    const r = actual;
    if (!r) return;
    const antes = boton.innerHTML;
    const ocupado = (txt) => { boton.disabled = true; boton.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${txt}`; };
    const libre = () => { if (boton.isConnected) { boton.disabled = false; boton.innerHTML = antes; } };
    try {
      if (a === 'whatsapp') {
        ocupado('Enviando…');
        await api(`/api/informativo/${r.id}/whatsapp`, { method: 'POST' });
        toast('Imagen enviada a tu WhatsApp', 'ok');
      } else if (a === 'descargar') {
        const url = await urlImagen(r);
        const el = document.createElement('a');
        el.href = url;
        el.download = `${r.consecutivo}.png`;
        document.body.appendChild(el); el.click(); el.remove();
      } else if (a === 'carpeta') {
        ocupado('Guardando…');
        const d = await api(`/api/informativo/${r.id}/carpeta`, { method: 'POST' });
        toast(`Guardada en la carpeta: ${d.ruta}`, 'ok');
        return abrirDetalle(r.id);
      } else if (a === 'generar') {
        ocupado('Generando…');
        const res = await generarYSubir(r, false);
        toast(textoResultado(r, res), res.carpeta && res.carpeta.ok ? 'ok' : 'error');
        return abrirDetalle(r.id);
      } else if (a === 'editar') {
        irA('#editar-' + r.id);
        return abrirFormulario(r);
      } else if (a === 'eliminar') {
        if (!confirm(`¿Eliminar ${r.consecutivo}? Ya no aparecerá en el historial y su imagen pasa a _Eliminados en la carpeta.`)) return;
        ocupado('Eliminando…');
        await api(`/api/informativo/${r.id}`, { method: 'DELETE' });
        toast(`${r.consecutivo} eliminado`, 'ok');
        irA('');
        mostrarVista('lista');
        return cargarLista();
      }
    } catch (e) {
      toast(e.message, 'error');
    } finally { libre(); }
  }

  // ------------------------------------------------------------ formulario
  function abrirFormulario(r) {
    editando = r;
    fotos.forEach(f => URL.revokeObjectURL(f.url));
    fotos = [];
    const turno = ++cargaFotos;
    $('riFormTitulo').textContent = r ? `Editar ${r.consecutivo}` : 'Nuevo reporte';
    $('riTitulo').value = r ? r.titulo : '';
    $('riTexto').value = r ? r.texto : '';
    contar();
    mostrarVista('form');
    pintarFotos();
    if (r && r.fotos && r.fotos.length) {
      // Las fotos guardadas se cargan en su orden; las que se agreguen
      // mientras tanto quedan después.
      Promise.all(r.fotos.map(f => blobDe(`/api/informativo/${r.id}/fotos/${encodeURIComponent(f.id)}`)
        .then(blob => ({ blob, url: URL.createObjectURL(blob), nueva: false, id: f.id }))
        .catch(() => null)))
        .then((lista) => {
          if (turno !== cargaFotos) return;
          const guardadas = lista.filter(Boolean);
          if (guardadas.length < r.fotos.length) toast('Alguna foto guardada no se pudo cargar', 'error');
          fotos = [...guardadas, ...fotos.filter(f => f.nueva)];
          pintarFotos();
        });
    }
    setTimeout(() => $('riTitulo').focus(), 50);
  }

  function contar() {
    $('riContTitulo').textContent = `${$('riTitulo').value.length}/${cat ? cat.maxTitulo : 120}`;
    $('riContTexto').textContent = `${$('riTexto').value.length}/${cat ? cat.maxTexto : 600}`;
  }

  function maxFotos() { return (cat && cat.maxFotos) || 4; }
  function pintarFotos() {
    const cont = $('riFotoForm');
    cont.innerHTML = fotos.map((f, i) => `<div class="ri-foto-prev"><img src="${f.url}" alt="Foto ${i + 1} del reporte"><span class="ri-foto-num">${i + 1}</span><button type="button" class="ri-foto-quitar" data-i="${i}" aria-label="Quitar la foto ${i + 1}"><i class="fa-solid fa-xmark"></i></button></div>`).join('');
    cont.querySelectorAll('.ri-foto-quitar').forEach(b => b.addEventListener('click', () => {
      const [quitada] = fotos.splice(Number(b.getAttribute('data-i')), 1);
      if (quitada) URL.revokeObjectURL(quitada.url);
      pintarFotos();
    }));
    const lleno = fotos.length >= maxFotos();
    $('riContFotos').textContent = `${fotos.length} de ${maxFotos()}`;
    ['riCamara', 'riGaleria'].forEach(id => {
      const input = $(id);
      input.disabled = lleno;
      input.closest('label').classList.toggle('deshabilitado', lleno);
    });
  }

  // Foto a JPG de máximo 1600 px (enderezada según la cámara).
  async function comprimir(archivo) {
    let fuente;
    try { fuente = await createImageBitmap(archivo, { imageOrientation: 'from-image' }); } catch (e) {
      fuente = await new Promise((ok, mal) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => mal(new Error('No se pudo leer la imagen'));
        img.src = URL.createObjectURL(archivo);
      });
    }
    const k = Math.min(1, LADO_MAX / Math.max(fuente.width, fuente.height));
    const c = document.createElement('canvas');
    c.width = Math.round(fuente.width * k);
    c.height = Math.round(fuente.height * k);
    c.getContext('2d').drawImage(fuente, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', CALIDAD_JPEG));
    return blob || archivo;
  }

  async function elegirFotos(input) {
    const archivos = Array.from(input.files || []);
    input.value = '';
    for (const archivo of archivos) {
      if (fotos.length >= maxFotos()) { toast(`Máximo ${maxFotos()} fotos por reporte`, 'error'); break; }
      try {
        const blob = await comprimir(archivo);
        fotos.push({ blob, url: URL.createObjectURL(blob), nueva: true });
      } catch (e) { toast(e.message, 'error'); }
    }
    pintarFotos();
  }

  async function guardar() {
    if (guardando) return;
    const titulo = $('riTitulo').value.trim();
    const texto = $('riTexto').value.trim();
    if (!titulo) { toast('Escribe el título', 'error'); $('riTitulo').focus(); return; }
    if (!texto) { toast('Escribe el texto del reporte', 'error'); $('riTexto').focus(); return; }
    guardando = true;
    const btn = $('riGuardar');
    const antes = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando…';
    let r = null;
    try {
      const fd = new FormData();
      fd.append('titulo', titulo);
      fd.append('texto', texto);
      // Las guardadas que se dejan (en orden) y luego las nuevas.
      if (editando) fd.append('conservar', JSON.stringify(fotos.filter(f => !f.nueva).map(f => f.id)));
      fotos.filter(f => f.nueva).forEach((f, i) => fd.append('fotos', f.blob, `foto_${i + 1}.jpg`));
      r = await api(editando ? `/api/informativo/${editando.id}` : '/api/informativo', { method: editando ? 'PUT' : 'POST', body: fd });
    } catch (e) {
      toast(e.message, 'error');
      guardando = false;
      btn.disabled = false; btn.innerHTML = antes;
      return;
    }
    // El reporte ya quedó guardado: ahora la imagen (carpeta + WhatsApp).
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generando imagen…';
    try {
      // Mismo orden que guarda el servidor: guardadas que quedan + nuevas.
      const enOrden = [...fotos.filter(f => !f.nueva), ...fotos.filter(f => f.nueva)].map(f => f.blob);
      const res = await generarYSubir(r, true, enOrden);
      toast(textoResultado(r, res), res.carpeta && res.carpeta.ok && res.whatsapp && res.whatsapp.programado ? 'ok' : 'error');
    } catch (e) {
      toast(`${r.consecutivo} quedó guardado, pero no se pudo generar la imagen: ${e.message}. Usa "Generar imagen".`, 'error');
    } finally {
      guardando = false;
      btn.disabled = false; btn.innerHTML = antes;
    }
    editando = null;
    irA('#r-' + r.id);
    abrirDetalle(r.id);
  }

  function textoResultado(r, res) {
    const partes = [`${r.consecutivo} guardado`];
    if (res.carpeta) partes.push(res.carpeta.ok ? 'en la carpeta' : `no se guardó en la carpeta (${res.carpeta.error})`);
    if (res.whatsapp) partes.push(res.whatsapp.programado ? 'se envía a tu WhatsApp' : `no se envió a WhatsApp: ${res.whatsapp.motivo || ''}`);
    return partes.join(' · ');
  }

  // ------------------------------------------------------------ imagen
  // 1080 px de ancho, alto según el contenido (máximo 2400). Encabezado azul
  // con el logo, "REPORTE INFORMATIVO · CALIDAD", consecutivo y fecha;
  // título; fotos completas (sin recortar) en cuadrícula de 2 columnas; texto;
  // pie con quién publicó.
  const IMG_ANCHO = 1080, IMG_ALTO_MAX = 2400, IMG_M = 56;
  const IMG_FUENTE = 'Rubik, "Segoe UI", Roboto, Arial, sans-serif';
  let imgLogo = null;
  function cargarLogo() {
    if (!imgLogo) {
      imgLogo = new Promise((ok) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = () => ok(null);
        im.src = '/marca/logo-horizontal-ng.png';
      });
    }
    return imgLogo;
  }
  function fuente(ctx, tam, peso) { ctx.font = `${peso || 400} ${tam}px ${IMG_FUENTE}`; }
  function partir(ctx, texto, ancho) {
    const lineas = [];
    String(texto == null ? '' : texto).replace(/\r\n?/g, '\n').split('\n').forEach((par) => {
      if (par.trim() === '') { lineas.push(''); return; }
      let actualL = '';
      par.split(/(\s+)/).forEach((t) => {
        if (t === '') return;
        if (ctx.measureText(actualL + t).width <= ancho) { actualL += t; return; }
        if (actualL.trim() !== '') { lineas.push(actualL.replace(/\s+$/, '')); actualL = ''; }
        if (/^\s+$/.test(t)) return;
        // Palabra más larga que el ancho: se corta.
        let palabra = t;
        while (ctx.measureText(palabra).width > ancho) {
          let i = palabra.length - 1;
          while (i > 1 && ctx.measureText(palabra.slice(0, i)).width > ancho) i--;
          lineas.push(palabra.slice(0, i));
          palabra = palabra.slice(i);
        }
        actualL = palabra;
      });
      lineas.push(actualL.replace(/\s+$/, ''));
    });
    while (lineas.length && lineas[lineas.length - 1] === '') lineas.pop();
    return lineas;
  }

  function diseno(ctx, r, fotosImg, escala) {
    const W = IMG_ANCHO, M = IMG_M, util = W - 2 * M;
    const s = (n) => Math.round(n * escala);
    const bloques = [];
    // Encabezado
    const hCab = 150;
    bloques.push({ h: hCab + 10, dibujar: (c, y, logo) => {
      c.fillStyle = '#2C43A2'; c.fillRect(0, y, W, hCab);
      c.fillStyle = '#DF0000'; c.fillRect(0, y + hCab, W, 10);
      if (logo && logo.naturalWidth) { const lh = 58; c.drawImage(logo, M, y + (hCab - lh) / 2, lh * logo.naturalWidth / logo.naturalHeight, lh); }
      c.textAlign = 'right';
      fuente(c, 28, 700); c.fillStyle = '#FFFFFF'; c.fillText('REPORTE INFORMATIVO · CALIDAD', W - M, y + 62);
      fuente(c, 26, 400); c.fillStyle = 'rgba(255,255,255,.9)'; c.fillText(`${r.consecutivo} · ${fechaLarga(r.fecha)}`, W - M, y + 102);
      c.textAlign = 'left';
    } });
    // Título
    fuente(ctx, s(56), 700);
    const lt = partir(ctx, r.titulo, util);
    const lhT = s(68);
    bloques.push({ h: 48 + lt.length * lhT + 8, dibujar: (c, y) => {
      fuente(c, s(56), 700); c.fillStyle = '#111B43';
      lt.forEach((l, i) => c.fillText(l, M, y + 48 + s(54) + i * lhT));
    } });
    // Fotos (completas, sin recortar), cuadrícula de 2 columnas:
    // 1 foto a todo el ancho; 2 lado a lado; 3: dos arriba y una abajo a
    // todo el ancho; 4: dos filas de dos.
    const tam = (im) => ({ w: im.width || im.naturalWidth, h: im.height || im.naturalHeight });
    const celda = (c, im, x, y, w, h) => {
      const t = tam(im);
      const k = Math.min(w / t.w, h / t.h);
      const dw = Math.round(t.w * k), dh = Math.round(t.h * k);
      c.fillStyle = '#F7F8FA'; c.fillRect(x, y, w, h);
      c.drawImage(im, x + Math.round((w - dw) / 2), y + Math.round((h - dh) / 2), dw, dh);
      c.strokeStyle = '#DFE3EA'; c.lineWidth = 2; c.strokeRect(x + 1, y + 1, w - 2, h - 2);
    };
    const filas = [];
    const ims = fotosImg.slice(0, 4);
    if (ims.length === 1) filas.push([ims[0]]);
    else if (ims.length === 3) { filas.push([ims[0], ims[1]]); filas.push([ims[2]]); }
    else for (let i = 0; i < ims.length; i += 2) filas.push(ims.slice(i, i + 2));
    const GAP = 16;
    filas.forEach((fila) => {
      let altoFila;
      if (fila.length === 1) {
        // A todo el ancho: alto natural, con tope (1000 si es la única, 700 si no).
        const t = tam(fila[0]);
        altoFila = Math.min(Math.round(util * t.h / t.w), Math.round((ims.length === 1 ? 1000 : 700) * escala));
      } else {
        // Dos fotos: el alto de la más alta a media columna, entre 60 % y 133 % del ancho de la columna.
        const cw = (util - GAP) / 2;
        altoFila = Math.max(...fila.map(im => { const t = tam(im); return cw * t.h / t.w; }));
        altoFila = Math.round(Math.min(Math.max(altoFila, cw * 0.6), cw * 1.33 * escala));
      }
      bloques.push({ h: altoFila + GAP, dibujar: (c, y) => {
        const yy = y + GAP;
        if (fila.length === 1) celda(c, fila[0], M, yy, util, altoFila);
        else {
          const cw = Math.floor((util - GAP) / 2);
          celda(c, fila[0], M, yy, cw, altoFila);
          celda(c, fila[1], M + cw + GAP, yy, util - cw - GAP, altoFila);
        }
      } });
    });
    if (filas.length) bloques.push({ h: 8, dibujar: () => {} });
    // Texto
    fuente(ctx, s(36), 400);
    const lx = partir(ctx, r.texto, util);
    const lhX = s(52);
    bloques.push({ h: 28 + lx.length * lhX + 36, dibujar: (c, y) => {
      fuente(c, s(36), 400); c.fillStyle = '#1B2430';
      lx.forEach((l, i) => c.fillText(l, M, y + 28 + s(38) + i * lhX));
    } });
    // Pie
    bloques.push({ h: 96, dibujar: (c, y) => {
      c.fillStyle = '#F7F8FA'; c.fillRect(0, y, W, 96);
      c.fillStyle = '#DFE3EA'; c.fillRect(0, y, W, 2);
      fuente(c, 26, 400); c.fillStyle = '#363D4A';
      c.fillText(`Publicó: ${r.creado_por_nombre || ''} · ${fechaCorta(r.fecha)} ${horaCorta(r.hora)}`, M, y + 58);
      c.textAlign = 'right'; fuente(c, 26, 600); c.fillStyle = '#2C43A2';
      c.fillText('Calidad · Plast Innova', W - M, y + 58); c.textAlign = 'left';
    } });
    return { bloques, alto: bloques.reduce((t, b) => t + b.h, 0) };
  }

  async function construirImagen(r, fotoBlobs) {
    if (document.fonts && document.fonts.load) {
      try { await Promise.all(['400 36px Rubik', '600 26px Rubik', '700 56px Rubik'].map(f => document.fonts.load(f))); } catch (e) { /* sigue con la letra del sistema */ }
    }
    const logo = await cargarLogo();
    const fotosImg = [];
    for (const b of (fotoBlobs || [])) {
      let im = null;
      try { im = await createImageBitmap(b); } catch (e) {
        im = await new Promise((ok) => { const x = new Image(); x.onload = () => ok(x); x.onerror = () => ok(null); x.src = URL.createObjectURL(b); });
      }
      if (im) fotosImg.push(im);
    }
    const medir = document.createElement('canvas').getContext('2d');
    let d = null;
    for (const escala of [1, 0.92, 0.85, 0.78, 0.7]) {
      d = diseno(medir, r, fotosImg, escala);
      if (d.alto <= IMG_ALTO_MAX) break;
    }
    const canvas = document.createElement('canvas');
    canvas.width = IMG_ANCHO;
    canvas.height = Math.min(Math.ceil(d.alto), IMG_ALTO_MAX);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textBaseline = 'alphabetic';
    let y = 0;
    d.bloques.forEach((b) => { b.dibujar(ctx, y, logo); y += b.h; });
    return new Promise((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo crear la imagen'))), 'image/png'));
  }

  // Arma la imagen y la sube (carpeta + WhatsApp si enviar). Si no se pasan
  // las fotos, se descargan las del reporte.
  async function generarYSubir(r, enviar, fotoBlobs) {
    let blobs = fotoBlobs;
    if (!blobs) {
      const det = r.fotos ? r : await api('/api/informativo/' + r.id);
      blobs = [];
      for (const f of (det.fotos || [])) { try { blobs.push(await blobDe(`/api/informativo/${r.id}/fotos/${encodeURIComponent(f.id)}`)); } catch (e) { /* sin esa foto */ } }
    }
    const png = await construirImagen(r, blobs);
    const fd = new FormData();
    fd.append('imagen', png, `${r.consecutivo}.png`);
    return api(`/api/informativo/${r.id}/imagen${enviar ? '?enviar=1' : ''}`, { method: 'POST', body: fd });
  }

  // ------------------------------------------------------------ eventos
  function enlazar() {
    let t = null;
    $('riFiltroTexto').addEventListener('input', () => { clearTimeout(t); t = setTimeout(cargarLista, 300); });
    $('riFiltroDesde').addEventListener('change', cargarLista);
    $('riFiltroHasta').addEventListener('change', cargarLista);
    $('riBtnNuevo').addEventListener('click', () => { irA('#nuevo'); abrirFormulario(null); });
    const volver = () => { irA(''); mostrarVista('lista'); cargarLista(); };
    $('riFormVolver').addEventListener('click', () => {
      const sucio = $('riTitulo').value.trim() || $('riTexto').value.trim() || fotos.some(f => f.nueva);
      if (!editando && sucio && !confirm('¿Salir sin guardar el reporte?')) return;
      if (editando) { const id = editando.id; editando = null; irA('#r-' + id); abrirDetalle(id); return; }
      volver();
    });
    $('riDetVolver').addEventListener('click', volver);
    $('riTitulo').addEventListener('input', contar);
    $('riTexto').addEventListener('input', contar);
    $('riCamara').addEventListener('change', () => elegirFotos($('riCamara')));
    $('riGaleria').addEventListener('change', () => elegirFotos($('riGaleria')));
    $('riGuardar').addEventListener('click', guardar);
    $('riVisorCerrar').addEventListener('click', () => { $('riVisor').style.display = 'none'; });
    $('riVisor').addEventListener('click', (e) => { if (e.target === $('riVisor')) $('riVisor').style.display = 'none'; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('riVisor').style.display = 'none'; });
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
      alert('No tienes permiso para acceder al módulo Reporte informativo.');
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
    try { cat = await api('/api/informativo/catalogos'); } catch (e) { toast(e.message, 'error'); return; }
    $('riBtnNuevo').style.display = cat.puedeCrear ? '' : 'none';
    abrirSegunHash();
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'informativo.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
