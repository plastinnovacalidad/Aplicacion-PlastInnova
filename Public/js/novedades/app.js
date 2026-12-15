// ========================================================================
// Novedades de planta (MIGRACIÓN #68, 30/11/2026, pedido por Julio).
//
// Hallazgos de la ronda diaria de Calidad: se reportan rápido con foto y se
// comparten por WhatsApp al chat o grupo que uno elija (desde el celular,
// con el menú "Compartir" del teléfono; no pasa por el bot).
// 01/12/2026 (pedido por Julio): queda como REGISTRO. Se quitaron "Marcar
// corregida", "Verificar", "Reabrir" y los estados; el seguimiento formal
// se hace pasándola a Salidas no conformes ("Pasar a SNC").
//
// WhatsApp (02/12/2026, pedido por Julio): sin botones de compartir. Al
// guardar, el bot de la app manda la imagen de la novedad (con el pie
// "REFERENCIA - PROBLEMA") y las fotos adjuntas al WhatsApp de quien guardó;
// "Enviar a mi WhatsApp" las reenvía cuando se quiera.
// Backend: routes/novedades.js.
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  const K_AREA = 'novedades.area';
  const K_RESPONSABLES = 'novedades.responsables';
  const LADO_MAX = 1600;      // px del lado mayor al comprimir la foto
  const CALIDAD_JPEG = 0.82;

    // 30/11/2026 (pedido por Julio): solo dos tipos, Máquina o Proceso, y la
  // prioridad por color (Rojo / Amarillo / Verde).
  const ICONO_TIPO = { 'Máquina': 'fa-gears', 'Proceso': 'fa-diagram-project' };
  const numero = (v) => Number(v || 0).toLocaleString('es-CO');
  const pct = (nc, p) => (p ? (nc * 100 / p) : 0).toLocaleString('es-CO', { maximumFractionDigits: 1 });
  // El catálogo trae a veces el código repetido al inicio ("I27 - CON REBABA").
  const descDefecto = (codigo, desc) => {
    let d = String(desc || '');
    if (codigo && d.toUpperCase().startsWith(String(codigo).toUpperCase())) d = d.slice(String(codigo).length).replace(/^\s*[-:·]\s*/, '');
    return d;
  };
  const textoDefecto = (n) => descDefecto(n.defecto_codigo, n.defecto_descripcion);
  const textoRepite = (veces) => `Se repite: ${veces + 1}.ª vez en ${cat ? cat.diasRepeticion : 30} días`;
  const CLASE_PRIO = { Rojo: 'rojo', Amarillo: 'amarillo', Verde: 'verde' };
  const punto = (p) => `<span class="nv-punto ${CLASE_PRIO[p] || ''}" aria-hidden="true"></span>`;

  // ---------------------------------------------------------------- estado
  let cat = null;                 // catálogos del servidor
  let lista = [];
  let actual = null;              // novedad abierta en el detalle
  let edicion = null;             // novedad que se está editando (null = nueva)
  let fotosNuevas = [];           // [{ blob, url }] por subir con el formulario
  let fotosQuitar = new Set();    // ids de fotos existentes a quitar al guardar
  let seleccion = { tipo: null, prioridad: null };
  let defecto = { codigo: '', descripcion: '' }; // defecto elegido del catálogo
  let guardando = false;
  let temporizadorBusqueda = null;
  const urlsFotos = new Map();    // 'nid/fid/mini' -> objectURL (fotos con token)

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(t == null ? '' : String(t));

  // ------------------------------------------------------------ utilidades
  function leer(clave, porDefecto) {
    try { const v = localStorage.getItem(clave); return v ? JSON.parse(v) : porDefecto; } catch (e) { return porDefecto; }
  }
  function guardar(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); } catch (e) { /* sin almacenamiento */ }
  }

  function toast(texto, tipo) {
    const t = $('nvToast');
    t.textContent = texto;
    t.className = 'nv-toast visible' + (tipo ? ' ' + tipo : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'nv-toast'; }, 3200);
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
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor (' + res.status + ')');
    return data;
  }

  // Fechas: 'YYYY-MM-DD' + 'HH:MM:SS' -> "30/11 8:42 a. m."
  function horaCorta(hhmmss) {
    if (!hhmmss) return '';
    const [h, m] = hhmmss.split(':').map(Number);
    const h12 = h % 12 || 12;
    return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
  }
  function fechaCorta(fecha) {
    if (!fecha) return '';
    const [, mm, dd] = fecha.split('-');
    return `${dd}/${mm}`;
  }
  function fechaHoraIso(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ` +
      horaCorta(`${d.getHours()}:${d.getMinutes()}:00`);
  }
  function hoyLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // ------------------------------------------------------------ fotos
  // Las fotos piden el token, así que se traen con fetch y se muestran
  // con un objectURL (se guarda para no volver a pedirlas).
  async function urlFoto(nid, fid, mini) {
    const clave = `${nid}/${fid}/${mini ? 1 : 0}`;
    if (urlsFotos.has(clave)) return urlsFotos.get(clave);
    const res = await fetch(`/api/novedades/${nid}/fotos/${fid}${mini ? '?mini=1' : ''}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error('No se pudo cargar la foto');
    const url = URL.createObjectURL(await res.blob());
    urlsFotos.set(clave, url);
    return url;
  }
  function cargarImagenes(contenedor) {
    contenedor.querySelectorAll('img[data-nid]').forEach((img) => {
      urlFoto(img.dataset.nid, img.dataset.fid, img.dataset.mini === '1')
        .then((u) => { img.src = u; })
        .catch(() => { img.closest('.nv-foto, .nv-mini')?.classList.add('sin-foto'); });
    });
  }

  // Reduce la foto del celular (4–12 MB) a ~300 KB antes de subirla.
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
    const w = fuente.width, h = fuente.height;
    const k = Math.min(1, LADO_MAX / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    c.getContext('2d').drawImage(fuente, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', CALIDAD_JPEG));
    return blob || archivo;
  }

  async function agregarArchivos(input, destino, pintar, existentes) {
    const archivos = Array.from(input.files || []);
    input.value = '';
    const max = cat ? cat.maxFotos : 4;
    for (const a of archivos) {
      if (destino.length + existentes() >= max) { toast(`Máximo ${max} fotos`, 'error'); break; }
      if (!/^image\//.test(a.type || 'image/')) continue;
      try {
        const blob = await comprimir(a);
        destino.push({ blob, url: URL.createObjectURL(blob) });
      } catch (e) { toast('No se pudo leer una de las fotos', 'error'); }
    }
    pintar();
  }

  // ------------------------------------------------------------ catálogos
  async function cargarCatalogos() {
    cat = await api('/api/novedades/catalogos');
    $('nvMaxFotos').textContent = cat.maxFotos;
    const opcArea = cat.areas.map(a => `<option value="${a.id}">${esc(a.nombre)}</option>`).join('');
    $('nvArea').innerHTML = '<option value="">Elige el área…</option>' + opcArea;
    $('nvFiltroArea').innerHTML = '<option value="">Todas las áreas</option>' + opcArea;
    $('nvFiltroTipo').innerHTML = '<option value="">Todos los tipos</option>' +
      cat.tipos.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    $('anTipo').innerHTML = '<option value="">Todos los tipos</option>' +
      cat.tipos.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    $('anArea').innerHTML = '<option value="">Todas las fábricas / áreas</option>' + opcArea;
    $('nvTipos').innerHTML = cat.tipos.map(t =>
      `<button type="button" class="nv-opcion" role="radio" aria-checked="false" data-tipo="${esc(t)}"><i class="fa-solid ${ICONO_TIPO[t] || 'fa-circle'}"></i> ${esc(t)}</button>`).join('');
    $('nvBtnNueva').style.display = cat.puedeReportar ? '' : 'none';
  }

  // ------------------------------------------------------------ vistas
  function mostrarVista(v) {
    $('nvVistaLista').style.display = v === 'lista' ? '' : 'none';
    $('nvVistaAnalisis').style.display = v === 'analisis' ? '' : 'none';
    // Pestañas (02/12/2026): solo en la lista y el análisis.
    $('nvPestanas').style.display = v === 'lista' || v === 'analisis' ? '' : 'none';
    document.querySelectorAll('#nvPestanas [data-pestana]').forEach(b => {
      const activa = b.getAttribute('data-pestana') === v;
      b.classList.toggle('activo', activa);
      b.setAttribute('aria-selected', activa ? 'true' : 'false');
    });
    $('nvVistaForm').style.display = v === 'form' ? '' : 'none';
    $('nvVistaDetalle').style.display = v === 'detalle' ? '' : 'none';
    window.scrollTo(0, 0);
  }

  // Botón "atrás" del celular: vuelve a la lista en vez de salir del módulo.
  function irA(vista, id) {
    const hash = vista === 'lista' ? '' : vista === 'analisis' ? '#analisis' : vista === 'form' ? (id ? `#editar-${id}` : '#nueva') : `#n-${id}`;
    if (location.hash !== hash) history.pushState({ vista, id }, '', hash || location.pathname);
  }
  window.addEventListener('popstate', () => { abrirSegunHash(); });

  async function abrirSegunHash() {
    const h = location.hash;
    let m;
    if ((m = h.match(/^#n-(\d+)$/))) return abrirDetalle(Number(m[1]), false);
    if ((m = h.match(/^#editar-(\d+)$/))) return abrirDetalle(Number(m[1]), false);
    if (h === '#nueva' && cat && cat.puedeReportar) return abrirFormulario(null, false);
    if (h === '#analisis') return mostrarAnalisis();
    mostrarVista('lista');
    cargarLista();
  }

  // ------------------------------------------------------------ lista
  async function cargarLista() {
    const p = new URLSearchParams();
    if ($('nvFiltroArea').value) p.set('area_id', $('nvFiltroArea').value);
    if ($('nvFiltroTipo').value) p.set('tipo', $('nvFiltroTipo').value);
    const q = $('nvFiltroTexto').value.trim();
    if (q) p.set('q', q);
    // Filtro que viene de tocar un problema o una referencia en Análisis.
    const fa = filtroAnalisis;
    if (fa) {
      ['desde', 'hasta', 'referencia', 'defecto_codigo', 'defecto_texto'].forEach(k => { if (fa[k]) p.set(k, fa[k]); });
    }
    pintarFiltroAnalisis();
    try {
      const data = await api('/api/novedades?' + p.toString());
      lista = data.novedades || [];
      $('nvTotal').textContent = lista.length === 1 ? '1 novedad' : `${lista.length >= 500 ? 'Últimas 500' : lista.length} novedades`;
      // 10/12/2026 (MIGRACIÓN #93): sin 'Ver todas', el servidor solo manda las que reportó.
      if (cat && cat.soloLasSuyas) $('nvTotal').textContent += ' reportadas por ti';
      pintarLista();
    } catch (e) {
      $('nvLista').innerHTML = `<div class="nv-vacio"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(e.message)}</div>`;
    }
  }

  // ------------------------------------------------------------ análisis (02/12/2026)
  // Pedido por Julio: qué fábricas/áreas presentan más novedades y, dentro,
  // los problemas y referencias que más se repiten. Datos de
  // GET /api/novedades/estadisticas (solo lectura).
  let filtroAnalisis = null; // { desde, hasta, referencia | defecto_codigo | defecto_texto, etiqueta }
  let secuenciaAnalisis = 0;
  const fechaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const fechaTexto = (iso) => { const [a, m, d] = String(iso).split('-'); return `${d}/${m}/${a}`; };
  const numeroCo = (n) => Number(n || 0).toLocaleString('es-CO');

  function rangoPeriodo() {
    const hoy = new Date();
    const v = $('anPeriodo').value;
    if (v === 'rango') return { desde: $('anDesde').value || null, hasta: $('anHasta').value || null };
    let desde;
    if (v === 'semana') { desde = new Date(hoy); desde.setDate(hoy.getDate() - ((hoy.getDay() + 6) % 7)); }
    else if (v === '30') { desde = new Date(hoy); desde.setDate(hoy.getDate() - 29); }
    else if (v === 'anio') desde = new Date(hoy.getFullYear(), 0, 1);
    else desde = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return { desde: fechaISO(desde), hasta: fechaISO(hoy) };
  }

  function mostrarAnalisis() {
    mostrarVista('analisis');
    cargarAnalisis();
  }

  async function cargarAnalisis() {
    const turno = ++secuenciaAnalisis;
    const r = rangoPeriodo();
    const p = new URLSearchParams();
    if (r.desde) p.set('desde', r.desde);
    if (r.hasta) p.set('hasta', r.hasta);
    if ($('anTipo').value) p.set('tipo', $('anTipo').value);
    if ($('anArea').value) p.set('area_id', $('anArea').value);
    $('anTextoPeriodo').textContent = r.desde || r.hasta
      ? `Del ${r.desde ? fechaTexto(r.desde) : 'inicio'} al ${r.hasta ? fechaTexto(r.hasta) : 'hoy'}`
      : 'Todas las fechas';
    ['anAreas', 'anProblemas', 'anRefs'].forEach(id => { $(id).innerHTML = '<p class="nv-an-vacio">Cargando…</p>'; });
    let d;
    try { d = await api('/api/novedades/estadisticas?' + p.toString()); }
    catch (e) {
      if (turno !== secuenciaAnalisis) return;
      $('anResumen').innerHTML = '';
      ['anAreas', 'anProblemas', 'anRefs'].forEach(id => { $(id).innerHTML = `<p class="nv-an-vacio">${esc(e.message)}</p>`; });
      return;
    }
    if (turno !== secuenciaAnalisis) return;
    pintarAnalisis(d, r);
  }

  // Barras horizontales: largo = número de novedades (escala del máximo de la
  // lista), valor escrito al final; las piezas no conformes como dato aparte.
  function barras(items, opciones) {
    if (!items.length) return `<p class="nv-an-vacio">${opciones.vacio}</p>`;
    const max = Math.max(...items.map(x => x.n)) || 1;
    return `<ol class="nv-an-barras">${items.map((x, i) => {
      const ancho = Math.max(2, Math.round((x.n / max) * 100));
      const titulo = `${x.nombre}: ${x.n} novedad${x.n === 1 ? '' : 'es'}${x.piezas ? ` · ${numeroCo(x.piezas)} pz no conformes` : ''}`;
      return `<li>
        <button type="button" class="nv-an-fila ${opciones.activo && opciones.activo(x) ? 'activa' : ''}" data-i="${i}" title="${esc(titulo)}" aria-label="${esc(titulo)}">
          <span class="nv-an-pos">${i + 1}</span>
          <span class="nv-an-cuerpo">
            <span class="nv-an-nombre">${esc(x.nombre)}</span>
            <span class="nv-an-pista"><span class="nv-an-riel"><span class="nv-an-barra" style="width:${ancho}%"></span></span><b>${x.n}</b></span>
          </span>
          <span class="nv-an-piezas">${x.piezas ? `${numeroCo(x.piezas)} pz` : ''}</span>
        </button></li>`;
    }).join('')}</ol>`;
  }

  function pintarAnalisis(d, r) {
    const rs = d.resumen;
    const tarjeta = (icono, valor, texto) => `<div class="nv-card nv-an-dato"><i class="fa-solid ${icono}"></i><b>${valor}</b><span>${texto}</span></div>`;
    $('anResumen').innerHTML =
      tarjeta('fa-clipboard-list', numeroCo(rs.total), (rs.total === 1 ? 'novedad' : 'novedades') + (cat && cat.soloLasSuyas ? ' reportadas por ti' : ''))
      + tarjeta('fa-cubes', numeroCo(rs.piezas), 'piezas no conformes')
      + tarjeta('fa-circle-exclamation', numeroCo(rs.Abierta), rs.Abierta === 1 ? 'abierta' : 'abiertas')
      + tarjeta('fa-circle-check', numeroCo(rs.Verificada), rs.Verificada === 1 ? 'verificada' : 'verificadas');
    const areaSel = $('anArea').value;
    const nombreArea = areaSel ? ($('anArea').selectedOptions[0] || {}).textContent : '';
    $('anAreas').innerHTML = barras(d.areas, { vacio: 'No hay novedades en este período.', activo: (x) => areaSel && String(x.area_id) === areaSel })
      + (areaSel ? '<button type="button" class="nv-btn nv-btn-sec nv-an-todas" id="anVerTodas"><i class="fa-solid fa-xmark"></i> Ver todas las áreas</button>' : '')
      + (d.total_areas > d.areas.length ? `<p class="nv-an-ayuda">Y ${d.total_areas - d.areas.length} área(s) más.</p>` : '');
    const donde = nombreArea ? ` en ${esc(nombreArea)}` : '';
    $('anAyudaProblemas').innerHTML = `Top 10${donde}. Toca uno para ver sus novedades.${d.sin_defecto ? ` <span class="nv-an-aviso">${d.sin_defecto} sin problema indicado.</span>` : ''}`;
    $('anAyudaRefs').innerHTML = `Top 10${donde}. Toca una para ver sus novedades.${d.sin_referencia ? ` <span class="nv-an-aviso">${d.sin_referencia} sin referencia.</span>` : ''}`;
    $('anProblemas').innerHTML = barras(d.problemas, { vacio: 'Ninguna novedad tiene el problema (defecto) indicado.' });
    $('anRefs').innerHTML = barras(d.referencias, { vacio: 'Ninguna novedad tiene referencia.' });

    $('anAreas').querySelectorAll('.nv-an-fila').forEach(b => b.addEventListener('click', () => {
      const x = d.areas[Number(b.getAttribute('data-i'))];
      if (x.area_id == null) return;
      $('anArea').value = String(x.area_id) === areaSel ? '' : String(x.area_id);
      cargarAnalisis();
    }));
    if ($('anVerTodas')) $('anVerTodas').addEventListener('click', () => { $('anArea').value = ''; cargarAnalisis(); });
    const abrirLista = (extra, etiqueta) => {
      filtroAnalisis = Object.assign({ desde: r.desde, hasta: r.hasta, etiqueta }, extra);
      $('nvFiltroArea').value = areaSel || '';
      $('nvFiltroTipo').value = $('anTipo').value || '';
      $('nvFiltroTexto').value = '';
      irA('lista');
      mostrarVista('lista');
      cargarLista();
    };
    $('anProblemas').querySelectorAll('.nv-an-fila').forEach(b => b.addEventListener('click', () => {
      const x = d.problemas[Number(b.getAttribute('data-i'))];
      abrirLista(x.defecto_codigo ? { defecto_codigo: x.defecto_codigo } : { defecto_texto: x.defecto_texto }, `Problema: ${x.nombre}`);
    }));
    $('anRefs').querySelectorAll('.nv-an-fila').forEach(b => b.addEventListener('click', () => {
      const x = d.referencias[Number(b.getAttribute('data-i'))];
      abrirLista({ referencia: x.referencia }, `Referencia: ${x.nombre}`);
    }));
  }

  // Aviso arriba de la lista cuando viene filtrada desde Análisis.
  function pintarFiltroAnalisis() {
    const caja = $('nvFiltroAnalisis');
    const fa = filtroAnalisis;
    caja.hidden = !fa;
    if (!fa) { caja.innerHTML = ''; return; }
    const periodo = fa.desde || fa.hasta ? ` · ${fa.desde ? fechaTexto(fa.desde) : '…'} al ${fa.hasta ? fechaTexto(fa.hasta) : 'hoy'}` : '';
    caja.innerHTML = `<i class="fa-solid fa-filter"></i> <span>${esc(fa.etiqueta)}${periodo}</span>
      <button type="button" class="nv-btn nv-btn-sec" id="nvQuitarFiltroAn"><i class="fa-solid fa-xmark"></i> Quitar filtro</button>`;
    $('nvQuitarFiltroAn').addEventListener('click', () => { filtroAnalisis = null; cargarLista(); });
  }

  function pintarLista() {
    const cont = $('nvLista');
    if (!lista.length) {
      const msg = 'No hay novedades con estos filtros.';
      cont.innerHTML = `<div class="nv-vacio"><i class="fa-solid fa-clipboard-check"></i> ${msg}</div>`;
      return;
    }
    // Registro: la más reciente primero (pedido por Julio, 01/12/2026: sin
    // seguimiento de corregida/verificada).
    const filas = lista;
    cont.innerHTML = filas.map(n => {
      const foto = n.fotos.antes;
      const nFotos = n.fotos.antes ? n.fotos.antes.total : 0;
      return `
        <button type="button" class="nv-item" data-id="${n.id}">
          <div class="nv-mini">${foto ? `<img alt="" data-nid="${n.id}" data-fid="${foto.id}" data-mini="1">` : '<i class="fa-solid fa-image"></i>'}
            ${nFotos > 1 ? `<span class="nv-mini-n">${nFotos}</span>` : ''}</div>
          <div class="nv-item-cuerpo">
            <div class="nv-item-top">
              ${punto(n.prioridad)}<span class="nv-num">#${n.id}</span>
            </div>
            <div class="nv-item-desc">${n.defecto_descripcion ? `<b>${esc(textoDefecto(n))}.</b> ` : ''}${esc(n.descripcion)}</div>
            ${n.referencia || n.cantidad_no_conforme || n.repeticion || n.snc_id ? `<div class="nv-item-ref">
              ${n.referencia ? `<span class="nv-ref-chip">Ref. ${esc(n.referencia)}${n.lote ? ' · Lote ' + esc(n.lote) : ''}</span>` : (n.lote ? `<span class="nv-ref-chip">Lote ${esc(n.lote)}</span>` : '')}
              ${n.cantidad_no_conforme ? `<span class="nv-cant">${numero(n.cantidad_no_conforme)} de ${numero(n.cantidad_producida)} (${pct(n.cantidad_no_conforme, n.cantidad_producida)} %)</span>` : ''}
              ${n.repeticion ? `<span class="nv-repite"><i class="fa-solid fa-repeat"></i> Se repite</span>` : ''}
              ${n.snc_id ? '<span class="nv-snc-chip">SNC</span>' : ''}
            </div>` : ''}
            <div class="nv-item-meta">
              <span><i class="fa-solid fa-location-dot"></i> ${esc(n.area_nombre)}${n.lugar ? ' · ' + esc(n.lugar) : ''}</span>
              <span><i class="fa-solid ${ICONO_TIPO[n.tipo] || 'fa-circle'}"></i> ${esc(n.tipo)}</span>
              ${n.responsable ? `<span><i class="fa-solid fa-user-gear"></i> ${esc(n.responsable)}</span>` : ''}
            </div>
            <div class="nv-item-pie">
              <span>${fechaCorta(n.fecha)} ${horaCorta(n.hora)} · ${esc(n.reportado_por_nombre || '')}</span>
            </div>
          </div>
        </button>`;
    }).join('');
    cargarImagenes(cont);
  }

  // ------------------------------------------------------------ formulario
  function abrirFormulario(n, empujar = true) {
    edicion = n || null;
    fotosNuevas.forEach(f => URL.revokeObjectURL(f.url));
    fotosNuevas = [];
    fotosQuitar = new Set();
    $('nvFormError').textContent = '';
    $('nvFormTitulo').textContent = n ? `Editar novedad #${n.id}` : 'Nueva novedad';
    $('nvGuardar').innerHTML = n ? '<i class="fa-solid fa-floppy-disk"></i> Guardar cambios' : '<i class="fa-solid fa-floppy-disk"></i> Guardar';
    $('nvArea').value = n ? String(n.area_id) : (leer(K_AREA, '') || '');
    if ($('nvArea').selectedIndex < 0) $('nvArea').value = '';
    $('nvLugar').value = n ? (n.lugar || '') : '';
    $('nvDescripcion').value = n ? n.descripcion : '';
    $('nvResponsable').value = n ? (n.responsable || '') : '';
    $('nvRef').value = n ? (n.referencia || '') : '';
    $('nvRefDesc').textContent = n && n.referencia ? (n.descripcion_referencia || '') : '';
    $('nvTieneLote').checked = !!(n && n.lote);
    $('nvLote').value = n ? (n.lote || '') : '';
    defecto = { codigo: n ? (n.defecto_codigo || '') : '', descripcion: n ? (n.defecto_descripcion || '') : '' };
    $('nvDefecto').value = n && n.defecto_descripcion ? [n.defecto_codigo, textoDefecto(n)].filter(Boolean).join(' · ') : '';
    $('nvDefectoInfo').textContent = defecto.codigo ? 'Del catálogo de defectos' : '';
    $('nvTieneCant').checked = !!(n && n.cantidad_no_conforme);
    $('nvProd').value = n && n.cantidad_producida ? n.cantidad_producida : '';
    $('nvNc').value = n && n.cantidad_no_conforme ? n.cantidad_no_conforme : '';
    $('nvAccion').value = n ? (n.accion_inmediata || '') : '';
    mostrarCasillas();
    $('nvResponsables').innerHTML = leer(K_RESPONSABLES, []).map(r => `<option value="${esc(r)}"></option>`).join('');
    elegirTipo(n ? n.tipo : null);
    elegirPrioridad(n ? n.prioridad : null);
    contarCaracteres();
    pintarFotosForm();
    mostrarVista('form');
    if (empujar) irA('form', n ? n.id : null);
  }

  function elegirTipo(t) {
    seleccion.tipo = t;
    $('nvTipos').querySelectorAll('.nv-opcion').forEach(b => {
      const on = b.dataset.tipo === t;
      b.classList.toggle('activo', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  function elegirPrioridad(p) {
    seleccion.prioridad = p;
    $('nvPrioridades').querySelectorAll('.nv-prio').forEach(b => {
      const on = b.dataset.prioridad === p;
      b.classList.toggle('activo', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  function contarCaracteres() {
    const max = cat ? cat.maxDescripcion : 1000;
    $('nvContador').textContent = `${$('nvDescripcion').value.length}/${max}`;
  }

  function fotosExistentesForm() {
    if (!edicion) return [];
    return (edicion.fotos || []).filter(f => f.momento === 'antes' && !fotosQuitar.has(f.id));
  }
  function pintarFotosForm() {
    const ex = fotosExistentesForm();
    $('nvFotosForm').innerHTML =
      ex.map(f => `<div class="nv-foto"><img alt="" data-nid="${edicion.id}" data-fid="${f.id}" data-mini="1">
        <button type="button" class="nv-foto-quitar" data-quitar-ex="${f.id}" aria-label="Quitar foto"><i class="fa-solid fa-xmark"></i></button></div>`).join('') +
      fotosNuevas.map((f, i) => `<div class="nv-foto"><img alt="" src="${f.url}">
        <button type="button" class="nv-foto-quitar" data-quitar="${i}" aria-label="Quitar foto"><i class="fa-solid fa-xmark"></i></button>
        <button type="button" class="nv-foto-marcar" data-marcar="${i}" aria-label="Marcar en la foto"><i class="fa-solid fa-pen"></i> Marcar</button></div>`).join('');
    cargarImagenes($('nvFotosForm'));
    const lleno = ex.length + fotosNuevas.length >= (cat ? cat.maxFotos : 4);
    document.querySelectorAll('#nvVistaForm .nv-btn-foto').forEach(b => b.classList.toggle('deshabilitado', lleno));
  }

  function datosFormulario() {
    return {
      area_id: $('nvArea').value,
      lugar: $('nvLugar').value.trim(),
      tipo: seleccion.tipo,
      descripcion: $('nvDescripcion').value.trim(),
      prioridad: seleccion.prioridad,
      responsable: $('nvResponsable').value.trim(),
      referencia: $('nvRef').value.trim(),
      tiene_lote: $('nvTieneLote').checked,
      lote: $('nvTieneLote').checked ? $('nvLote').value.trim() : '',
      defecto_codigo: defecto.codigo,
      defecto_descripcion: defecto.codigo ? defecto.descripcion : $('nvDefecto').value.trim(),
      tiene_cantidades: $('nvTieneCant').checked,
      cantidad_producida: $('nvTieneCant').checked ? Number($('nvProd').value) : null,
      cantidad_no_conforme: $('nvTieneCant').checked ? Number($('nvNc').value) : null,
      accion_inmediata: $('nvAccion').value.trim(),
    };
  }
  function validarFormulario(d) {
    if (!d.area_id) return 'Elige el área';
    if (!d.tipo) return 'Elige el tipo de novedad';
    if (!d.descripcion) return 'Escribe la descripción del problema';
    if (d.tiene_lote && !d.lote) return 'Escribe el lote (o desmarca "Tiene lote")';
    if (d.tiene_cantidades) {
      if (!Number.isInteger(d.cantidad_producida) || d.cantidad_producida < 1) return 'Escribe la cantidad producida';
      if (!Number.isInteger(d.cantidad_no_conforme) || d.cantidad_no_conforme < 1) return 'Escribe la cantidad no conforme';
      if (d.cantidad_no_conforme > d.cantidad_producida) return 'La cantidad no conforme no puede ser mayor que la producida';
    }
    if (!d.prioridad) return 'Elige la prioridad';
    return null;
  }

  async function subirFotos(nid, momento, fotos) {
    let fallidas = 0;
    for (let i = 0; i < fotos.length; i++) {
      const fd = new FormData();
      fd.append('foto', fotos[i].blob, `novedad_${nid}_${momento}_${i + 1}.jpg`);
      try { await api(`/api/novedades/${nid}/fotos?momento=${momento}`, { method: 'POST', body: fd }); } catch (e) { fallidas++; }
    }
    return fallidas;
  }

  async function guardarFormulario() {
    if (guardando) return;
    const d = datosFormulario();
    const error = validarFormulario(d);
    $('nvFormError').textContent = error || '';
    if (error) return;
    guardando = true;
    const botones = [$('nvGuardar')];
    botones.forEach(b => { b.disabled = true; });
    const textoOriginal = $('nvGuardar').innerHTML;
    $('nvGuardar').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando…';
    try {
      let id;
      if (edicion) {
        id = edicion.id;
        await api(`/api/novedades/${id}`, { method: 'PUT', body: d });
        for (const fid of fotosQuitar) {
          try { await api(`/api/novedades/${id}/fotos/${fid}`, { method: 'DELETE' }); } catch (e) { /* sigue */ }
        }
      } else {
        id = (await api('/api/novedades', { method: 'POST', body: d })).id;
      }
      const fotosRecientes = fotosNuevas.slice();
      const fallidas = await subirFotos(id, 'antes', fotosNuevas);
      guardar(K_AREA, d.area_id);
      if (d.responsable) {
        const rs = [d.responsable, ...leer(K_RESPONSABLES, []).filter(r => r.toLowerCase() !== d.responsable.toLowerCase())].slice(0, 15);
        guardar(K_RESPONSABLES, rs);
      }
      fotosNuevas = [];
      const fueEdicion = !!edicion;
      history.replaceState({ vista: 'detalle', id }, '', `#n-${id}`);
      await abrirDetalle(id, false);
      // Imagen de la novedad en la carpeta 8.No conformidades y, al guardar,
      // el bot se la manda a quien guardó (02/12/2026).
      let aviso = fueEdicion ? `Novedad #${id} actualizada` : `Novedad #${id} guardada`;
      let tipoAviso = 'ok';
      if (fallidas) { aviso += `, pero ${fallidas} foto(s) no se subieron`; tipoAviso = 'error'; }
      if (actual) {
        try {
          const r = await subirImagenNovedad(actual, true);
          if (r && r.whatsapp && r.whatsapp.programado) aviso += ' · se envía a tu WhatsApp';
          else if (r && r.whatsapp && r.whatsapp.motivo) { aviso += ` · WhatsApp: ${r.whatsapp.motivo}`; tipoAviso = 'error'; }
        } catch (e) {
          aviso += ` · la imagen no se pudo subir a la carpeta: ${e.message}`; tipoAviso = 'error';
        }
      }
      toast(aviso, tipoAviso);
      fotosRecientes.forEach(f => URL.revokeObjectURL(f.url));
    } catch (e) {
      $('nvFormError').textContent = e.message;
    } finally {
      guardando = false;
      botones.forEach(b => { b.disabled = false; });
      $('nvGuardar').innerHTML = textoOriginal;
    }
  }

  // ------------------------------------------------------------ detalle
  async function abrirDetalle(id, empujar = true) {
    try {
      actual = await api(`/api/novedades/${id}`);
    } catch (e) {
      toast(e.message, 'error');
      mostrarVista('lista');
      cargarLista();
      return;
    }
    if (location.hash === `#editar-${id}` && actual.puedeEditar) { abrirFormulario(actual, false); return; }
    pintarDetalle();
    mostrarVista('detalle');
    if (empujar) irA('detalle', id);
  }

  function pintarDetalle() {
    const n = actual;
    $('nvDetTitulo').textContent = `Novedad #${n.id}`;
    const antes = n.fotos.filter(f => f.momento === 'antes');
    const galeria = (fotos, titulo) => fotos.length ? `
      <div class="nv-galeria-bloque"><h4>${titulo}</h4><div class="nv-galeria">
        ${fotos.map(f => `<button type="button" class="nv-foto grande" data-ver="${f.id}"><img alt="" data-nid="${n.id}" data-fid="${f.id}" data-mini="1"></button>`).join('')}
      </div></div>` : '';
    const iconoEvento = { Reportada: 'fa-flag', Editada: 'fa-pen', Corregida: 'fa-screwdriver-wrench', Verificada: 'fa-circle-check', Reabierta: 'fa-rotate-left', 'Pasó a SNC': 'fa-triangle-exclamation' };

    const botones = [];
    // 02/12/2026: sin "Compartir"; el bot de la app manda la imagen a tu WhatsApp
    // al guardar, y con este botón cuando quieras.
    botones.push('<button type="button" class="nv-btn nv-btn-wa" data-accion="bot"><i class="fa-brands fa-whatsapp"></i> Enviar a mi WhatsApp</button>');
    if (n.puedeEditar) botones.push('<button type="button" class="nv-btn nv-btn-sec" data-accion="editar"><i class="fa-solid fa-pen"></i> Editar</button>');
    // Pasar a SNC (MIGRACIÓN #71): abre Salidas no conformes con los datos llenos.
    if (cat.puedePasarSnc && !n.snc_id) botones.push('<button type="button" class="nv-btn nv-btn-sec" data-accion="snc"><i class="fa-solid fa-triangle-exclamation"></i> Pasar a SNC</button>');
    if (n.puedeEliminar) botones.push('<button type="button" class="nv-btn nv-btn-peligro" data-accion="eliminar"><i class="fa-solid fa-trash"></i> Eliminar</button>');

    $('nvDetalle').innerHTML = `
      <div class="nv-card nv-det">
        <div class="nv-item-top">
          ${punto(n.prioridad)}
          <span class="nv-tiempo"><i class="fa-regular fa-calendar"></i> ${fechaCorta(n.fecha)} ${horaCorta(n.hora)}</span>
        </div>
        ${n.repeticion ? `<div class="nv-aviso-repite"><i class="fa-solid fa-repeat"></i> ${textoRepite(n.repeticion)} (misma referencia y defecto)</div>` : ''}
        ${n.snc_id ? `<a class="nv-aviso-snc" href="snc.html?id=${n.snc_id}"><i class="fa-solid fa-triangle-exclamation"></i> Pasó a salida no conforme ${esc(n.snc_consecutivo || '')} <i class="fa-solid fa-arrow-right"></i></a>` : ''}
        <p class="nv-det-desc">${n.defecto_descripcion ? `<b>${esc(textoDefecto(n))}.</b> ` : ''}${esc(n.descripcion)}</p>
        <dl class="nv-datos">
          <div><dt>Área</dt><dd>${esc(n.area_nombre)}${n.lugar ? ' · ' + esc(n.lugar) : ''}</dd></div>
          <div><dt>Tipo</dt><dd><i class="fa-solid ${ICONO_TIPO[n.tipo] || 'fa-circle'}"></i> ${esc(n.tipo)}</dd></div>
          ${n.referencia ? `<div><dt>Referencia</dt><dd>${esc(n.referencia)}${n.descripcion_referencia ? `<small class="nv-dd-sub">${esc(n.descripcion_referencia)}</small>` : ''}</dd></div>` : ''}
          ${n.lote ? `<div><dt>Lote</dt><dd>${esc(n.lote)}</dd></div>` : ''}
          ${n.defecto_descripcion ? `<div><dt>Defecto</dt><dd>${esc([n.defecto_codigo, textoDefecto(n)].filter(Boolean).join(' · '))}</dd></div>` : ''}
          ${n.cantidad_no_conforme ? `<div><dt>Cantidad</dt><dd>${numero(n.cantidad_no_conforme)} no conformes de ${numero(n.cantidad_producida)} (${pct(n.cantidad_no_conforme, n.cantidad_producida)} %)</dd></div>` : ''}
          ${n.accion_inmediata ? `<div class="ancho"><dt>Qué se hizo de inmediato</dt><dd>${esc(n.accion_inmediata)}</dd></div>` : ''}
          <div><dt>Responsable</dt><dd>${esc(n.responsable || '—')}</dd></div>
          <div><dt>Reportó</dt><dd>${esc(n.reportado_por_nombre || '—')} · ${fechaCorta(n.fecha)} ${horaCorta(n.hora)}</dd></div>
        </dl>
        ${galeria(antes, 'Fotos')}
        <div class="nv-acciones">${botones.join('')}</div>
      </div>
      <div class="nv-card">
        <h3 class="nv-subtitulo"><i class="fa-solid fa-clock-rotate-left"></i> Historial</h3>
        <ol class="nv-historial">
          ${n.eventos.map(e => `<li><i class="fa-solid ${iconoEvento[e.accion] || 'fa-circle'}"></i>
            <div><strong>${esc(e.accion)}</strong> · ${esc(e.usuario_nombre || '—')} · ${fechaHoraIso(e.fecha)}
            ${e.detalle ? `<div class="nv-historial-det">${esc(e.detalle)}</div>` : ''}</div></li>`).join('')}
        </ol>
      </div>`;
    cargarImagenes($('nvDetalle'));
    n.__img = construirImagenNovedad(n).catch(() => null);
  }

  // ------------------------------------------------------------ imagen
  // Imagen "solo texto" de la novedad (02/12/2026, pedido por Julio): para el
  // grupo de WhatsApp y para la carpeta 8.No conformidades. Ancho fijo 1080,
  // el alto se ajusta al texto (sin espacios vacíos) y nunca pasa de 1350
  // para que el chat la muestre completa: si no cabe, la letra del cuerpo
  // baja hasta un mínimo y luego la descripción y "qué se hizo" se cortan
  // con "…" (el texto completo va en el mensaje). Sin foto: va aparte.
  const IMG_ANCHO = 1080, IMG_ALTO_MAX = 1350, IMG_M = 32;
  const IMG_FUENTE = '"Segoe UI", Roboto, Arial, sans-serif';
  const IMG_PRIO = {
    Rojo:     { etiqueta: 'ALTA',  fondo: '#DF0000', oscuro: '#A30000', texto: '#DF0000' },
    Amarillo: { etiqueta: 'MEDIA', fondo: '#E0A100', oscuro: '#A87700', texto: '#A87700' },
    Verde:    { etiqueta: 'BAJA',  fondo: '#00742F', oscuro: '#005522', texto: '#00742F' },
  };
  let imgLogo = null;
  function cargarLogoImagen() {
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
  function imgFont(ctx, tam, peso) { ctx.font = `${peso || 400} ${tam}px ${IMG_FUENTE}`; }
  // Parte el texto al ancho (respeta saltos de línea; corta palabras muy largas).
  function imgPartir(ctx, texto, ancho) {
    const lineas = [];
    String(texto == null ? '' : texto).replace(/\r\n?/g, '\n').split('\n').forEach((par) => {
      if (par === '') { lineas.push(''); return; }
      let actual = '';
      par.split(/(\s+)/).forEach((t) => {
        if (t === '') return;
        if (ctx.measureText(actual + t).width <= ancho) { actual += t; return; }
        if (actual.trim() !== '') { lineas.push(actual.replace(/\s+$/, '')); actual = ''; }
        if (/^\s+$/.test(t)) return;
        let p = t;
        while (ctx.measureText(p).width > ancho) {
          let k = p.length - 1;
          while (k > 1 && ctx.measureText(p.slice(0, k)).width > ancho) k--;
          lineas.push(p.slice(0, k)); p = p.slice(k);
        }
        actual = p;
      });
      lineas.push(actual.replace(/\s+$/, ''));
    });
    return lineas;
  }
  // Deja como máximo `max` líneas, con "…" al final si se cortó.
  function imgRecortar(ctx, lineas, max, ancho) {
    if (lineas.length <= max) return lineas;
    const r = lineas.slice(0, Math.max(1, max));
    let u = r[r.length - 1].replace(/\s+$/, '') + '…';
    while (u.length > 1 && ctx.measureText(u).width > ancho) u = u.slice(0, -2) + '…';
    r[r.length - 1] = u;
    return r;
  }
  function imgRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  const fechaLarga = (f) => { const [a, m, d] = String(f || '').split('-'); return a && m && d ? `${d}/${m}/${a}` : ''; };

  // Arma el diseño para una escala de letra del cuerpo y un tope de líneas.
  function disenoImagen(ctx, n, escala, maxDesc, maxAccion) {
    const c = IMG_PRIO[n.prioridad] || IMG_PRIO.Rojo;
    const W = IMG_ANCHO, M = IMG_M, anchoUtil = W - 2 * M;
    const bloques = [];   // { h, dibujar(ctx, y) }

    // Franja de prioridad
    imgFont(ctx, 30, 800);
    const pillW = Math.ceil(ctx.measureText(c.etiqueta).width) + 40 + 26, pillH = 56;
    imgFont(ctx, 44, 800);
    const numTxt = `#${n.id}`, numW = Math.ceil(ctx.measureText(numTxt).width);
    const anchoLugar = anchoUtil - pillW - 22 - numW - 22;
    imgFont(ctx, 46, 800);
    const lugarL = imgPartir(ctx, `${n.area_nombre || ''}${n.lugar ? ' · ' + n.lugar : ''}`, anchoLugar);
    imgFont(ctx, 26, 400);
    const subL = imgPartir(ctx, [n.tipo, fechaLarga(n.fecha), horaCorta(n.hora)].filter(Boolean).join(' · '), anchoLugar);
    const altoLugar = lugarL.length * 50 + 4 + subL.length * 32;
    const hTop = Math.max(pillH, altoLugar) + 44;
    bloques.push({ h: hTop, dibujar: (ctx, y) => {
      ctx.fillStyle = c.fondo; ctx.fillRect(0, y, W, hTop);
      const py = y + (hTop - pillH) / 2;
      ctx.fillStyle = '#FFFFFF'; imgRect(ctx, M, py, pillW, pillH, 14); ctx.fill();
      ctx.fillStyle = c.fondo; ctx.beginPath(); ctx.arc(M + 28, py + pillH / 2, 8, 0, Math.PI * 2); ctx.fill();
      imgFont(ctx, 30, 800); ctx.fillStyle = c.texto; ctx.fillText(c.etiqueta, M + 46, py + 38);
      let ly = y + (hTop - altoLugar) / 2;
      const lx = M + pillW + 22;
      imgFont(ctx, 46, 800); ctx.fillStyle = '#FFFFFF';
      lugarL.forEach((l) => { ctx.fillText(l, lx, ly + 42); ly += 50; });
      ly += 4;
      imgFont(ctx, 26, 400); ctx.fillStyle = 'rgba(255,255,255,.92)';
      subL.forEach((l) => { ctx.fillText(l, lx, ly + 25); ly += 32; });
      imgFont(ctx, 44, 800); ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'right';
      ctx.fillText(numTxt, W - M, y + hTop / 2 + 16); ctx.textAlign = 'left';
    } });

    // Se repite
    if (n.repeticion) {
      const txt = `Se repite: ${n.repeticion + 1}.ª vez en ${cat ? cat.diasRepeticion : 30} días`;
      bloques.push({ h: 54, dibujar: (ctx, y) => {
        ctx.fillStyle = c.oscuro; ctx.fillRect(0, y, W, 54);
        imgFont(ctx, 27, 700); ctx.fillStyle = '#FFFFFF'; ctx.fillText(txt, M, y + 37);
      } });
    }

    // Cuerpo
    const cuerpo = [];
    const fs = (t) => Math.round(t * escala * 10) / 10;
    if (n.defecto_descripcion) {
      const cod = n.defecto_codigo ? String(n.defecto_codigo) : '';
      imgFont(ctx, 28, 700); const codW = cod ? Math.ceil(ctx.measureText(cod).width) + 12 : 0;
      imgFont(ctx, fs(44), 800);
      const dl = imgPartir(ctx, textoDefecto(n), anchoUtil - codW);
      const lh = fs(44) * 1.14;
      cuerpo.push({ h: dl.length * lh + 10, dibujar: (ctx, y) => {
        if (cod) { imgFont(ctx, 28, 700); ctx.fillStyle = '#5B6675'; ctx.fillText(cod, M, y + lh * 0.82); }
        imgFont(ctx, fs(44), 800); ctx.fillStyle = '#111B43';
        dl.forEach((l, i) => ctx.fillText(l, M + codW, y + lh * 0.82 + i * lh));
      } });
    }
    imgFont(ctx, fs(32), 400);
    const lhD = fs(32) * 1.38;
    let descL = imgPartir(ctx, n.descripcion || '', anchoUtil);
    if (maxDesc != null) descL = imgRecortar(ctx, descL, maxDesc, anchoUtil);
    cuerpo.push({ h: descL.length * lhD + 14, lineas: descL.length, dibujar: (ctx, y) => {
      imgFont(ctx, fs(32), 400); ctx.fillStyle = '#1B2430';
      descL.forEach((l, i) => ctx.fillText(l, M, y + lhD * 0.78 + i * lhD));
    } });

    // Etiquetas: referencia, lote, cantidades
    const chips = [];
    if (n.referencia) chips.push({ t: n.referencia, f: '#EEF1FA', c: '#2C43A2' });
    if (n.lote) chips.push({ t: `Lote ${n.lote}`, f: '#EEF1FA', c: '#2C43A2' });
    if (n.cantidad_no_conforme) chips.push({ t: `${numero(n.cantidad_no_conforme)} de ${numero(n.cantidad_producida)} · ${pct(n.cantidad_no_conforme, n.cantidad_producida)} %`, f: '#FFECEC', c: '#9B1C1C' });
    if (chips.length) {
      imgFont(ctx, 27, 800);
      const filas = [[]]; let x = 0;
      chips.forEach((ch) => {
        ch.w = Math.min(Math.ceil(ctx.measureText(ch.t).width) + 32, anchoUtil);
        if (x > 0 && x + ch.w > anchoUtil) { filas.push([]); x = 0; }
        filas[filas.length - 1].push(ch); x += ch.w + 10;
      });
      const hc = 48;
      cuerpo.push({ h: filas.length * (hc + 10) + 4, dibujar: (ctx, y) => {
        imgFont(ctx, 27, 800);
        filas.forEach((fila, i) => {
          let cx = M;
          fila.forEach((ch) => {
            ctx.fillStyle = ch.f; imgRect(ctx, cx, y + i * (hc + 10), ch.w, hc, 12); ctx.fill();
            ctx.fillStyle = ch.c;
            let t = ch.t; while (t.length > 1 && ctx.measureText(t).width > ch.w - 32) t = t.slice(0, -2) + '…';
            ctx.fillText(t, cx + 16, y + i * (hc + 10) + 34);
            cx += ch.w + 10;
          });
        });
      } });
    }

    // Líneas con etiqueta en negrita y borde arriba
    function linea(etiqueta, texto, maxL) {
      imgFont(ctx, fs(29), 700); const ew = Math.ceil(ctx.measureText(etiqueta + ' ').width);
      imgFont(ctx, fs(29), 400);
      const lh = fs(29) * 1.36;
      // La primera línea empieza después de la etiqueta.
      const primero = imgPartir(ctx, texto, anchoUtil - ew);
      let lineas = [primero[0] || ''];
      const resto = primero.slice(1).join(' ');
      if (resto) lineas = lineas.concat(imgPartir(ctx, resto, anchoUtil));
      if (maxL != null) lineas = imgRecortar(ctx, lineas, maxL, anchoUtil);
      return { h: lineas.length * lh + 26, lineas: lineas.length, dibujar: (ctx, y) => {
        ctx.fillStyle = '#DFE3EA'; ctx.fillRect(M, y, anchoUtil, 2);
        const by = y + 12 + lh * 0.78;
        imgFont(ctx, fs(29), 700); ctx.fillStyle = '#111B43'; ctx.fillText(etiqueta, M, by);
        imgFont(ctx, fs(29), 400); ctx.fillStyle = '#1B2430';
        lineas.forEach((l, i) => ctx.fillText(l, i === 0 ? M + ew : M, by + i * lh));
      } };
    }
    let lAccion = null;
    if (n.accion_inmediata) { lAccion = linea('Qué se hizo:', n.accion_inmediata, maxAccion); cuerpo.push(lAccion); }
    const personas = [n.responsable ? `Responsable: ${n.responsable}` : null, `Reportó: ${n.reportado_por_nombre || '—'}`].filter(Boolean).join(' · ');
    cuerpo.push(linea(n.responsable ? 'Responsable:' : 'Reportó:', personas.replace(/^(Responsable|Reportó): /, ''), 2));

    const hCuerpo = 22 + cuerpo.reduce((s, b) => s + b.h, 0) + 6;
    bloques.push({ h: hCuerpo, dibujar: (ctx, y) => {
      let cy = y + 22;
      cuerpo.forEach((b) => { b.dibujar(ctx, cy); cy += b.h; });
    } });

    // Pie
    bloques.push({ h: 66, dibujar: (ctx, y, logo) => {
      ctx.fillStyle = '#111B43'; ctx.fillRect(0, y + 8, W, 58);
      if (logo && logo.naturalWidth) ctx.drawImage(logo, M, y + 8 + 12, 34 * logo.naturalWidth / logo.naturalHeight, 34);
      imgFont(ctx, 23, 400); ctx.fillStyle = '#DFE6F0'; ctx.textAlign = 'right';
      ctx.fillText('Novedades de planta', W - M, y + 8 + 37); ctx.textAlign = 'left';
    } });

    return { bloques, alto: bloques.reduce((s, b) => s + b.h, 0), descLineas: descL.length, accionLineas: lAccion ? lAccion.lineas : 0 };
  }

  async function construirImagenNovedad(n) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const logo = await cargarLogoImagen();
    const medir = document.createElement('canvas').getContext('2d');
    let d = null;
    // 1) letra normal; 2) se achica hasta 80 %; 3) se recortan descripción y acción.
    for (const escala of [1, 0.95, 0.9, 0.85, 0.8]) {
      d = disenoImagen(medir, n, escala, null, null);
      if (d.alto <= IMG_ALTO_MAX) break;
    }
    if (d.alto > IMG_ALTO_MAX) {
      let maxDesc = d.descLineas, maxAccion = d.accionLineas;
      while (d.alto > IMG_ALTO_MAX && (maxDesc > 2 || maxAccion > 1)) {
        if (maxDesc >= maxAccion && maxDesc > 2) maxDesc--; else if (maxAccion > 1) maxAccion--; else maxDesc--;
        d = disenoImagen(medir, n, 0.8, maxDesc, maxAccion || null);
      }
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

  // Sube la imagen a la carpeta 8.No conformidades (el servidor la nombra
  // con la referencia). Si falla, la novedad ya quedó guardada: solo se avisa.
  // enviar: al guardar, el servidor además se la manda por WhatsApp a quien guardó.
  async function subirImagenNovedad(n, enviar) {
    const blob = (n.__img && await n.__img) || await construirImagenNovedad(n);
    n.__img = Promise.resolve(blob);
    const fd = new FormData();
    fd.append('imagen', blob, `novedad_${n.id}.png`);
    return api(`/api/novedades/${n.id}/imagen${enviar ? '?enviar=1' : ''}`, { method: 'POST', body: fd });
  }

  // El bot de la app manda la imagen del texto (con el pie "REFERENCIA -
  // PROBLEMA") y las fotos adjuntas al teléfono del usuario. Si la novedad
  // aún no tiene imagen en la carpeta, primero se arma y se sube.
  async function enviarPorBot(n) {
    const b = document.querySelector('[data-accion="bot"]');
    const html = b ? b.innerHTML : '';
    if (b) { b.disabled = true; b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Enviando…'; }
    try {
      const enviar = () => fetch(`/api/novedades/${n.id}/whatsapp`, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      let res = await enviar();
      let data = null; try { data = await res.json(); } catch (e) { data = null; }
      if (res.status === 409 && data && data.sinImagen) {
        await subirImagenNovedad(n);
        res = await enviar();
        data = null; try { data = await res.json(); } catch (e) { data = null; }
      }
      if (res.status === 401) { mostrarLogin(); return; }
      if (!res.ok) throw new Error((data && data.error) || 'No se pudo enviar por WhatsApp');
      toast('Enviada a tu WhatsApp', 'ok');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      if (b) { b.disabled = false; b.innerHTML = html; }
    }
  }

  // ------------------------------------------------------------ acciones
  async function accion(a) {
    const n = actual;
    if (!n) return;
    try {
      if (a === 'bot') return enviarPorBot(n);
      if (a === 'snc') { location.href = `snc.html?novedad=${n.id}`; return; }
      if (a === 'editar') { irA('form', n.id); return abrirFormulario(n, false); }
      if (a === 'eliminar') {
        if (!confirm(`¿Eliminar la novedad #${n.id}? Ya no aparecerá en la lista.`)) return;
        await api(`/api/novedades/${n.id}`, { method: 'DELETE' });
        toast(`Novedad #${n.id} eliminada`, 'ok');
        volverALista();
      }
    } catch (e) { toast(e.message, 'error'); }
  }

  function volverALista() {
    if (location.hash) history.pushState({ vista: 'lista' }, '', location.pathname);
    mostrarVista('lista');
    cargarLista();
  }

  // ------------------------------------------------------------ visor
  async function verFoto(fid) {
    $('nvVisorImg').removeAttribute('src');
    $('nvVisor').style.display = 'flex';
    try { $('nvVisorImg').src = await urlFoto(actual.id, fid, false); } catch (e) { $('nvVisor').style.display = 'none'; toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------ referencia, lote, defecto y cantidades
  // MIGRACIÓN #71 (01/12/2026, pedido por Julio a partir de los mensajes de
  // Andrea): referencia y defecto se autocompletan; lote y cantidades solo
  // aparecen si se marca su casilla.
  function mostrarCasillas() {
    $('nvBloqueLote').hidden = !$('nvTieneLote').checked;
    $('nvBloqueCant').hidden = !$('nvTieneCant').checked;
    pintarPct();
  }
  function pintarPct() {
    const p = Number($('nvProd').value), nc = Number($('nvNc').value);
    const el = $('nvPct');
    if (!p || !nc) { el.textContent = '—'; el.classList.remove('alto'); return; }
    el.textContent = pct(nc, p) + ' %';
    el.classList.toggle('alto', nc > p || nc * 100 / p >= 5);
  }

  // Lista de sugerencias bajo un campo. buscar(q) -> [{ titulo, sub, valor }].
  function autocompletar(input, lista, buscar, elegir) {
    let t = null, n = 0, opciones = [];
    const cerrar = () => { lista.hidden = true; lista.innerHTML = ''; };
    input.addEventListener('input', () => {
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 2) { cerrar(); return; }
      t = setTimeout(async () => {
        const mio = ++n;
        try { opciones = await buscar(q); } catch (e) { opciones = []; }
        if (mio !== n) return;
        if (!opciones.length) { cerrar(); return; }
        lista.innerHTML = opciones.map((o, i) => `<button type="button" class="nv-sug-op" data-i="${i}"><b>${esc(o.titulo)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('');
        lista.hidden = false;
      }, 250);
    });
    // mousedown para elegir antes de que el campo pierda el foco.
    lista.addEventListener('mousedown', (e) => e.preventDefault());
    lista.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      elegir(opciones[Number(b.dataset.i)]);
      cerrar();
    });
    input.addEventListener('blur', () => setTimeout(cerrar, 150));
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrar(); });
  }

  async function buscarReferencias(q) {
    const p = new URLSearchParams({ q, origen: 'USABLES', estado: 'activas', limite: 12 });
    const data = await api('/api/maestro/items?' + p.toString());
    return (data.filas || []).map(f => ({
      titulo: f.referencia,
      sub: f.descripcion || (f.origen === 'PENDIENTE_ERP' ? 'Pendiente de crear en el ERP' : ''),
      valor: f,
    }));
  }
  async function buscarDefectos(q) {
    const filas = await api('/api/novedades/defectos?q=' + encodeURIComponent(q));
    return (filas || []).map(d => ({ titulo: d.codigo, sub: descDefecto(d.codigo, d.descripcion), valor: d }));
  }

  // ------------------------------------------------------------ marcar la foto
  // Dibujar con el dedo sobre la foto (círculos o flechas) antes de guardarla,
  // como hacen hoy en otra app antes de mandarla al grupo.
  function marcarFoto(item) {
    return new Promise((resolver) => {
      const capa = document.createElement('div');
      capa.className = 'nv-marcar';
      capa.innerHTML = `
        <div class="nv-marcar-barra">
          <div class="nv-marcar-colores" role="radiogroup" aria-label="Color del trazo">
            <button type="button" class="activo" data-c="#22E07A" style="--c:#22E07A" aria-label="Verde"></button>
            <button type="button" data-c="#FF3B30" style="--c:#FF3B30" aria-label="Rojo"></button>
            <button type="button" data-c="#FFD60A" style="--c:#FFD60A" aria-label="Amarillo"></button>
          </div>
          <button type="button" class="nv-btn nv-btn-sec" data-deshacer><i class="fa-solid fa-rotate-left"></i> Deshacer</button>
        </div>
        <div class="nv-marcar-lienzo"><canvas></canvas></div>
        <div class="nv-marcar-pie">
          <button type="button" class="nv-btn nv-btn-sec" data-cancelar>Cancelar</button>
          <button type="button" class="nv-btn nv-btn-pri" data-listo><i class="fa-solid fa-check"></i> Listo</button>
        </div>`;
      document.body.appendChild(capa);
      const canvas = capa.querySelector('canvas');
      const ctx = canvas.getContext('2d');
      const img = new Image();
      let color = '#22E07A';
      const trazos = [];
      let actual = null;
      const grosor = () => Math.max(6, Math.round(Math.max(canvas.width, canvas.height) / 110));
      function redibujar() {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (const t of trazos) {
          ctx.strokeStyle = t.color; ctx.lineWidth = t.grosor;
          ctx.beginPath();
          t.puntos.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
          if (t.puntos.length === 1) ctx.lineTo(t.puntos[0].x + 0.1, t.puntos[0].y);
          ctx.stroke();
        }
      }
      img.onload = () => { canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; redibujar(); };
      img.src = item.url;
      const punto = (e) => {
        const r = canvas.getBoundingClientRect();
        return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
      };
      canvas.addEventListener('pointerdown', (e) => {
        canvas.setPointerCapture(e.pointerId);
        actual = { color, grosor: grosor(), puntos: [punto(e)] };
        trazos.push(actual);
        redibujar();
      });
      canvas.addEventListener('pointermove', (e) => { if (!actual) return; actual.puntos.push(punto(e)); redibujar(); });
      const soltar = () => { actual = null; };
      canvas.addEventListener('pointerup', soltar);
      canvas.addEventListener('pointercancel', soltar);
      capa.querySelector('.nv-marcar-colores').addEventListener('click', (e) => {
        const b = e.target.closest('[data-c]');
        if (!b) return;
        color = b.dataset.c;
        capa.querySelectorAll('.nv-marcar-colores button').forEach(x => x.classList.toggle('activo', x === b));
      });
      capa.querySelector('[data-deshacer]').addEventListener('click', () => { trazos.pop(); redibujar(); });
      const cerrar = (resultado) => { capa.remove(); resolver(resultado); };
      capa.querySelector('[data-cancelar]').addEventListener('click', () => cerrar(null));
      capa.querySelector('[data-listo]').addEventListener('click', () => {
        if (!trazos.length) return cerrar(null);
        canvas.toBlob((blob) => cerrar(blob), 'image/jpeg', CALIDAD_JPEG);
      });
    });
  }
  async function marcarEn(lista, i, pintar) {
    const item = lista[i];
    if (!item) return;
    const blob = await marcarFoto(item);
    if (!blob) return;
    URL.revokeObjectURL(item.url);
    lista[i] = { blob, url: URL.createObjectURL(blob) };
    pintar();
  }

  // ------------------------------------------------------------ eventos
  function enlazar() {
    $('nvFiltroArea').addEventListener('change', cargarLista);
    // Pestañas y filtros de Análisis (02/12/2026).
    document.querySelectorAll('#nvPestanas [data-pestana]').forEach(b => b.addEventListener('click', () => {
      const v = b.getAttribute('data-pestana');
      irA(v);
      if (v === 'analisis') mostrarAnalisis();
      else { mostrarVista('lista'); cargarLista(); }
    }));
    $('anPeriodo').addEventListener('change', () => {
      const rango = $('anPeriodo').value === 'rango';
      $('anRango').hidden = !rango;
      if (rango && !$('anDesde').value) { $('anDesde').value = fechaISO(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); $('anHasta').value = fechaISO(new Date()); }
      cargarAnalisis();
    });
    ['anTipo', 'anArea', 'anDesde', 'anHasta'].forEach(id => $(id).addEventListener('change', cargarAnalisis));
    $('nvFiltroTipo').addEventListener('change', cargarLista);
    $('nvFiltroTexto').addEventListener('input', () => {
      clearTimeout(temporizadorBusqueda);
      temporizadorBusqueda = setTimeout(cargarLista, 350);
    });
    $('nvLista').addEventListener('click', (e) => {
      const it = e.target.closest('.nv-item');
      if (it) abrirDetalle(Number(it.dataset.id));
    });
    $('nvBtnNueva').addEventListener('click', () => abrirFormulario(null));
    $('nvFormVolver').addEventListener('click', () => { if (history.state && history.state.vista) history.back(); else volverALista(); });
    $('nvDetVolver').addEventListener('click', volverALista);

    $('nvTipos').addEventListener('click', (e) => {
      const b = e.target.closest('.nv-opcion');
      if (b) elegirTipo(b.dataset.tipo);
    });
    $('nvDescripcion').addEventListener('input', contarCaracteres);
    $('nvTieneLote').addEventListener('change', () => { mostrarCasillas(); if ($('nvTieneLote').checked) $('nvLote').focus(); });
    $('nvTieneCant').addEventListener('change', () => { mostrarCasillas(); if ($('nvTieneCant').checked) $('nvProd').focus(); });
    $('nvProd').addEventListener('input', pintarPct);
    $('nvNc').addEventListener('input', pintarPct);
    autocompletar($('nvRef'), $('nvRefSug'), buscarReferencias, (o) => {
      $('nvRef').value = o.valor.referencia;
      $('nvRefDesc').textContent = o.sub || '';
    });
    $('nvRef').addEventListener('input', () => { $('nvRefDesc').textContent = ''; });
    autocompletar($('nvDefecto'), $('nvDefectoSug'), buscarDefectos, (o) => {
      defecto = { codigo: o.valor.codigo, descripcion: o.sub };
      $('nvDefecto').value = [o.valor.codigo, o.sub].filter(Boolean).join(' · ');
      $('nvDefectoInfo').textContent = 'Del catálogo de defectos';
    });
    // Si escriben a mano, deja de ser el del catálogo (queda como texto libre).
    $('nvDefecto').addEventListener('input', () => { defecto = { codigo: '', descripcion: '' }; $('nvDefectoInfo').textContent = ''; });
    $('nvPrioridades').addEventListener('click', (e) => {
      const b = e.target.closest('.nv-prio');
      if (b) elegirPrioridad(b.dataset.prioridad);
    });
    const existentesForm = () => fotosExistentesForm().length;
    $('nvCamara').addEventListener('change', (e) => agregarArchivos(e.target, fotosNuevas, pintarFotosForm, existentesForm));
    $('nvGaleria').addEventListener('change', (e) => agregarArchivos(e.target, fotosNuevas, pintarFotosForm, existentesForm));
    $('nvFotosForm').addEventListener('click', (e) => {
      const m = e.target.closest('[data-marcar]');
      if (m) return marcarEn(fotosNuevas, Number(m.dataset.marcar), pintarFotosForm);
      const q = e.target.closest('[data-quitar]');
      if (q) {
        const i = Number(q.dataset.quitar);
        URL.revokeObjectURL(fotosNuevas[i].url);
        fotosNuevas.splice(i, 1);
        return pintarFotosForm();
      }
      const qe = e.target.closest('[data-quitar-ex]');
      if (qe) { fotosQuitar.add(Number(qe.dataset.quitarEx)); pintarFotosForm(); }
    });
    $('nvGuardar').addEventListener('click', () => guardarFormulario());

    $('nvDetalle').addEventListener('click', (e) => {
      const b = e.target.closest('[data-accion]');
      if (b) return accion(b.dataset.accion);
      const f = e.target.closest('[data-ver]');
      if (f) verFoto(Number(f.dataset.ver));
    });

    $('nvVisor').addEventListener('click', () => { $('nvVisor').style.display = 'none'; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('nvVisor').style.display = 'none'; });
  }

  // ------------------------------------------------------------ sesión
  const PERMISOS_MODULO = ['novedades.reportar', 'novedades.gestion'];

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
    usuarioActual = { id: me.id, nombre: me.usuario, rol: me.rol };
    await cargarPermisosDelUsuario();
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Novedades de planta.');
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
    try { await cargarCatalogos(); } catch (e) { toast(e.message, 'error'); return; }
    abrirSegunHash();
  }

  window.doLogout = async function () {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    location.href = 'novedades.html';
  };

  // doLogin viene de js/comun.js (al iniciar sesión siempre se vuelve al portal).
  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
