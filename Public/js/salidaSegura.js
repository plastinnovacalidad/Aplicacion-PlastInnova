// ========================================================================
// SALIDA SEGURA (15/12/2026, pedido por Julio)
// Evita perder lo que la persona ya escribió o cambió en una pantalla si
// sale sin guardar (botón "Volver", un enlace, atrás del navegador, cerrar
// la pestaña o refrescar).
//
// Cómo funciona:
//  - No usa una "foto" inicial de todos los campos (las pantallas llenan
//    datos por programa al abrir y eso daría falsos avisos). En vez de eso,
//    registra el valor del campo justo antes de que la persona lo toque y
//    solo marca "hay cambios" si lo que escribió o cambió es distinto de
//    ese valor. Si lo devuelve a como estaba, deja de contar como cambio.
//  - Los buscadores / filtros (buscar, filtrar, type=search...) no cuentan,
//    porque no son información que se guarde.
//  - Al salir por un enlace o el botón "Volver al Portal" muestra el aviso
//    propio: "¿Seguro que quieres salir sin guardar?".
//  - Para el botón "atrás" del celular y del navegador se usa el historial:
//    cada visor o ventana que se abre (plano, foto, detalle, modal) deja una
//    entrada propia. Al devolverse, se cierra primero lo que está abierto y
//    solo cuando no queda nada abierto se sale del módulo. En el portal el
//    "atrás" ya no cierra la aplicación.
//  - 16/12/2026 (pedido por Julio): el "atrás" ya NO sale de ninguna
//    pantalla. Si hay algo abierto lo cierra; si no, se queda y muestra
//    "Usa los botones de la aplicación para moverte". Para cambiar de
//    pantalla o salir hay que usar los botones de la app. Como Chrome no
//    respeta las entradas del historial que se crean antes de que la persona
//    toque la pantalla, con el primer toque se deja otra guardia.
//    Cerrar pestaña o refrescar sigue usando el aviso del navegador.
//  - Cuando una petición de guardado (POST/PUT/PATCH/DELETE) responde bien,
//    se limpia el aviso automáticamente para no molestar al salir después
//    de guardar. También se expone window.SalidaSegura.limpiar() por si una
//    pantalla quiere limpiarlo a mano tras guardar.
// ========================================================================
(function () {
  if (window.SalidaSegura) return;

  const iniciales = new WeakMap();
  const tocados = new Set();
  const sucios = new Set();
  let secuenciaCambios = 0;

  const TIPOS_IGNORADOS = new Set(['button', 'submit', 'reset', 'image', 'file', 'hidden', 'search']);

  function esCampoEditable(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
    if (tag === 'INPUT' && TIPOS_IGNORADOS.has(String(el.type || 'text').toLowerCase())) return false;
    if (el.disabled || el.readOnly) return false;
    return true;
  }

  function esFiltroOBusqueda(el) {
    if (String(el.type || '').toLowerCase() === 'search') return true;
    const texto = [
      el.id || '',
      el.name || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      typeof el.className === 'string' ? el.className : '',
    ].join(' ').toLowerCase();
    if (/(buscar|b[uú]squeda|search|filtr|filtro)/.test(texto)) return true;
    // Campos que están dentro de una barra/panel de filtros o búsqueda de una
    // tabla o tablero: son para consultar, no información que se guarde.
    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      const t = [p.id || '', typeof p.className === 'string' ? p.className : ''].join(' ').toLowerCase();
      if (/(filtro|filter|buscador|search|toolbar)/.test(t)) return true;
      p = p.parentElement;
    }
    return false;
  }

  function esCampoQueCuenta(el) {
    return esCampoEditable(el) && !esFiltroOBusqueda(el);
  }

  function valorDe(el) {
    const tag = el.tagName.toUpperCase();
    const tipo = String(el.type || '').toLowerCase();
    if (tag === 'INPUT' && (tipo === 'checkbox' || tipo === 'radio')) return el.checked ? '1' : '0';
    if (tag === 'SELECT' && el.multiple) {
      return Array.from(el.options).filter(o => o.selected).map(o => o.value).join('\u0001');
    }
    return el.value === null || el.value === undefined ? '' : String(el.value);
  }

  function recordarInicial(el) {
    if (!esCampoQueCuenta(el)) return;
    if (!iniciales.has(el)) {
      iniciales.set(el, valorDe(el));
      tocados.add(el);
    }
  }

  function revisarCampo(el) {
    if (!esCampoQueCuenta(el)) return;
    secuenciaCambios++;
    if (!iniciales.has(el)) {
      // La persona cambió el campo sin que alcanzáramos a registrar el valor
      // anterior (raro): se cuenta como cambio para no perder nada.
      sucios.add(el);
      tocados.add(el);
      return;
    }
    if (valorDe(el) !== iniciales.get(el)) sucios.add(el);
    else sucios.delete(el);
  }

  function limpiarDesconectados() {
    for (const el of Array.from(sucios)) {
      if (!el.isConnected) sucios.delete(el);
    }
    for (const el of Array.from(tocados)) {
      if (!el.isConnected) tocados.delete(el);
    }
  }

  function estaSucio() {
    limpiarDesconectados();
    return sucios.size > 0;
  }

  function limpiar() {
    for (const el of Array.from(tocados)) {
      if (el.isConnected) iniciales.set(el, valorDe(el));
      else tocados.delete(el);
    }
    for (const el of Array.from(sucios)) {
      if (el.isConnected) iniciales.set(el, valorDe(el));
      else sucios.delete(el);
    }
    sucios.clear();
  }

  // Cuando la persona ya confirmó en el aviso propio que quiere salir, la
  // navegación que sigue no debe volver a preguntar con el aviso del navegador.
  let salidaConfirmada = false;

  function confirmarSalida() {
    if (!estaSucio()) return true;
    const acepto = window.confirm('¿Seguro que quieres salir sin guardar?\n\nSi sales ahora, se perderá lo que llevas escrito o cambiado en esta pantalla.');
    if (acepto) {
      salidaConfirmada = true;
      setTimeout(() => { salidaConfirmada = false; }, 3000);
    }
    return acepto;
  }

  // ===== Historial: base de la pantalla, capas abiertas y botón atrás =====
  //
  // Al abrir la pantalla se marca su entrada (`__salidaBase`) y se deja una
  // entrada de guardia encima (`__salidaCapa: 0`). Sobre esa guardia se apilan
  // los visores y ventanas que se abren. Así el "atrás" cierra primero lo que
  // está abierto y solo después sale del módulo (al portal).
  let ignorarPop = false;
  let habiaPaginaAntes = false;
  let saliendo = false;

  const scriptActual = document.currentScript;
  const modoNoSalir = !!(scriptActual && scriptActual.dataset && scriptActual.dataset.noSalir === '1');

  function marcarBase() {
    try {
      habiaPaginaAntes = window.history.length > 1;
      window.history.replaceState({ __salidaBase: true }, '', window.location.href);
      window.history.pushState({ __salidaCapa: 0 }, '', window.location.href);
    } catch (err) { /* sin historial queda el aviso del navegador */ }
  }

  function reponerGuardia() {
    try { window.history.pushState({ __salidaCapa: 0 }, '', window.location.href); } catch (err) {}
  }

  // 16/12/2026: aviso corto cuando el "atrás" no tiene nada que cerrar.
  let ultimoAviso = 0;
  function avisarUsarBotones() {
    const ahora = Date.now();
    if (ahora - ultimoAviso < 1500) return;
    ultimoAviso = ahora;
    try {
      let t = document.getElementById('salidaSeguraAviso');
      if (!t) {
        t = document.createElement('div');
        t.id = 'salidaSeguraAviso';
        t.setAttribute('role', 'status');
        t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100000;'
          + 'background:rgba(17,27,67,0.94);color:#fff;padding:12px 18px;border-radius:999px;'
          + 'font:600 14px/1.3 Rubik,"Segoe UI",Arial,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,0.25);'
          + 'max-width:calc(100vw - 32px);text-align:center;pointer-events:none;transition:opacity .25s;opacity:0;';
        t.textContent = 'Usa los botones de la aplicación para moverte';
        document.body.appendChild(t);
      }
      t.style.opacity = '1';
      clearTimeout(t.__ocultar);
      t.__ocultar = setTimeout(() => { t.style.opacity = '0'; }, 2500);
    } catch (err) { /* sin aviso, igual se queda en la pantalla */ }
  }

  // Con el primer toque o tecla de la persona se deja una guardia más (esa sí
  // cuenta para Chrome). Así el "atrás" nunca alcanza la entrada anterior.
  let guardiaConToque = false;
  function guardiaTrasPrimerToque(e) {
    if (guardiaConToque || (e && e.isTrusted === false)) return;
    guardiaConToque = true;
    let estado = null;
    try { estado = window.history.state; } catch (err) { estado = null; }
    if (estado && estado.__salidaCapa === 0) reponerGuardia();
  }

  function salirDelModulo() {
    saliendo = true;
    setTimeout(() => { saliendo = false; }, 1500);
    salidaConfirmada = true;
    setTimeout(() => { salidaConfirmada = false; }, 3000);
    try {
      if (habiaPaginaAntes) { window.history.back(); return; }
    } catch (err) { /* se intenta con el portal */ }
    try { window.location.replace('index.html'); }
    catch (err) { window.location.href = 'index.html'; }
  }

  // ===== Capas abiertas (visores, ventanas, modales) =====
  //
  // Se vigilan solo ventanas conocidas de la aplicación. Cuando una pasa a
  // estar visible se apunta en el historial; cuando se cierra (por su botón
  // o por el "atrás") se quita la entrada para no dejar pasos de más.
  const SELECTORES_CAPAS = [
    '#vc-img-modal',
    '#tcModal', '#tcMetas',
    '#snVisor', '#snFirmaModal',
    '#lightbox',
    '#nvVisor',
    '#modalFotos',
    '#crModalEditar',
    '#mmModal',
    '#modalZoom', '#modalNotaReporte', '#modalDetalleInspeccion',
    '#inVisor',
    '#riVisor',
    '#lbDetalle', '#lbVisor',
    '#modalGarantia', '#modalEditarGarantia', '#modalImportarApp',
    '#modalOverlay', '#editorRolOverlay',
    '#sigModalOverlay',
    '.hi-modal-overlay',
    '.vc-muestreo-panel.abierto',
  ].join(',');

  const capasAbiertas = [];
  let ultimaCapaId = 0;
  let revisionProgramada = false;

  function esVisible(el) {
    if (!el || !el.isConnected || el.hidden) return false;
    let estilo = null;
    try { estilo = window.getComputedStyle(el); } catch (err) { return false; }
    if (!estilo || estilo.display === 'none' || estilo.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  }

  function capasVisibles() {
    let lista = [];
    try { lista = Array.from(document.querySelectorAll(SELECTORES_CAPAS)); }
    catch (err) { return []; }
    return lista.filter(el => esVisible(el) && !el.closest('#loginOverlay, .login-overlay'));
  }

  function limpiarCamposDe(raiz) {
    if (!raiz || !raiz.querySelectorAll) return;
    raiz.querySelectorAll('input, textarea, select').forEach(el => {
      iniciales.delete(el);
      tocados.delete(el);
      sucios.delete(el);
    });
  }

  function hayCambiosEn(raiz) {
    if (!raiz || !raiz.querySelectorAll) return false;
    let hay = false;
    raiz.querySelectorAll('input, textarea, select').forEach(el => {
      if (!esCampoQueCuenta(el) || !iniciales.has(el)) return;
      if (valorDe(el) !== iniciales.get(el)) hay = true;
    });
    return hay;
  }

  function prepararCapa(capa) {
    capa.el.__cerradaPorAtras = false;
    // Los campos de una ventana que apenas se abre arrancan "limpios": el
    // aviso solo debe contar lo que la persona escriba dentro de ella.
    limpiarCamposDe(capa.el);
  }

  function accionCerrarCapa(el) {
    const pistas = [
      '[aria-label="Cerrar"]',
      '[title="Cerrar"]',
      '[title*="Cerrar"]',
      '.vc-img-modal-close',
      '.sn-visor-cerrar',
      '.nv-visor-cerrar',
      '.in-visor-cerrar',
      '.ri-visor-cerrar',
      '.lightbox-close',
      '.modal-close',
      '.cr-btn-cerrar',
      '.er-volver',
      '[id$="Cerrar"]',
      '[id$="cerrar"]',
      '[id$="Cancelar"]',
    ];
    for (const sel of pistas) {
      let b = null;
      try { b = el.querySelector(sel); } catch (err) { b = null; }
      if (b && esVisible(b) && !b.disabled) {
        return () => { b.click(); };
      }
    }
    for (const b of el.querySelectorAll('button')) {
      if (!esVisible(b) || b.disabled) continue;
      const texto = (b.textContent || '').trim();
      if (/^(cerrar|cancelar|volver|salir)\b/i.test(texto)) {
        return () => { b.click(); };
      }
    }
    // Ventanas que se cierran tocando el fondo (onclick en el contenedor).
    if (el.getAttribute && el.getAttribute('onclick')) {
      return () => { el.click(); };
    }
    // Último recurso: ocultar la ventana sin dejar marcas que impidan
    // volver a abrirla (varias pantallas la muestran con style.display).
    return () => {
      el.style.display = 'none';
      el.classList.remove('abierto', 'active', 'show', 'visible');
    };
  }

  function empujarCapa(capa) {
    try { window.history.pushState({ __salidaCapa: capa.id }, '', window.location.href); } catch (err) {}
  }

  function quitarCapa(capa) {
    limpiarCamposDe(capa.el);
    if (capa.el.__cerradaPorAtras) { capa.el.__cerradaPorAtras = false; return; }
    let estado = null;
    try { estado = window.history.state; } catch (err) { estado = null; }
    // Solo se quita la entrada si es la que está arriba; si quedó en medio
    // (por ejemplo, se cerró una ventana mientras había otra encima), se deja.
    if (estado && estado.__salidaCapa === capa.id) {
      ignorarPop = true;
      try { window.history.back(); }
      catch (err) { ignorarPop = false; }
    }
  }

  function programarRevision() {
    if (revisionProgramada) return;
    revisionProgramada = true;
    setTimeout(() => { revisionProgramada = false; revisarCapas(); }, 40);
  }

  function revisarCapas() {
    const visibles = capasVisibles();
    const cerradas = capasAbiertas.filter(c => !visibles.includes(c.el));
    const nuevas = visibles.filter(el => !capasAbiertas.some(c => c.el === el));

    // Cambio de una ventana por otra (detalle -> resultado): se reutiliza la
    // misma entrada del historial para no dejar pasos de más.
    if (cerradas.length === 1 && nuevas.length === 1 && capasAbiertas[capasAbiertas.length - 1] === cerradas[0]) {
      const capa = { el: nuevas[0], id: cerradas[0].id };
      limpiarCamposDe(cerradas[0].el);
      capasAbiertas[capasAbiertas.length - 1] = capa;
      prepararCapa(capa);
      return;
    }

    for (let i = capasAbiertas.length - 1; i >= 0; i--) {
      if (cerradas.includes(capasAbiertas[i])) {
        const capa = capasAbiertas[i];
        capasAbiertas.splice(i, 1);
        quitarCapa(capa);
      }
    }

    for (const el of nuevas) {
      if (capasAbiertas.some(c => c.el === el)) continue;
      const capa = { el, id: ++ultimaCapaId };
      capasAbiertas.push(capa);
      prepararCapa(capa);
      empujarCapa(capa);
    }
  }

  function cerrarCapasHasta(destino) {
    let reponer = null;
    while (capasAbiertas.length) {
      const capa = capasAbiertas[capasAbiertas.length - 1];
      if (capa.id <= destino) break;
      if (hayCambiosEn(capa.el)) {
        const acepto = window.confirm('¿Seguro que quieres cerrar sin guardar?\n\nSe perderá lo que escribiste en esta ventana.');
        if (!acepto) { reponer = capa; break; }
      }
      const cerrar = accionCerrarCapa(capa.el);
      capa.el.__cerradaPorAtras = true;
      try { cerrar(); } catch (err) { /* si falla, se repone más abajo */ }
      if (esVisible(capa.el)) {
        // La pantalla pidió confirmación y la persona canceló: se queda.
        capa.el.__cerradaPorAtras = false;
        reponer = capa;
        break;
      }
      capasAbiertas.pop();
      limpiarCamposDe(capa.el);
    }
    if (reponer) {
      try { window.history.pushState({ __salidaCapa: reponer.id }, '', window.location.href); } catch (err) {}
    }
  }

  function observarCapas() {
    if (typeof MutationObserver === 'function' && document.body) {
      try {
        new MutationObserver(programarRevision).observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden'],
        });
      } catch (err) { /* sin observador, quedan los avisos normales */ }
    }
    programarRevision();
    window.addEventListener('pageshow', programarRevision);
  }

  function alCambiarHistorial() {
    if (saliendo) return;
    let estado = null;
    try { estado = window.history.state; } catch (err) { estado = null; }

    if (ignorarPop) { ignorarPop = false; return; }

    // Entrada con la que se abrió la pantalla. 16/12/2026: ya no se sale
    // del módulo; se vuelve a poner la guardia y se avisa.
    if (estado && estado.__salidaBase) {
      reponerGuardia();
      avisarUsarBotones();
      return;
    }

    // Entradas de visores/ventanas: se cierran las que quedaron por encima.
    // Si no había nada abierto, el "atrás" llegó a la guardia: se repone.
    if (estado && typeof estado.__salidaCapa === 'number') {
      if (estado.__salidaCapa === 0 && !capasAbiertas.length) {
        reponerGuardia();
        avisarUsarBotones();
        return;
      }
      cerrarCapasHasta(estado.__salidaCapa);
      return;
    }

    // Otras entradas (hash internos de Novedades, Informativo, etc.): si hay
    // una ventana abierta, este "atrás" la cierra; si no, la maneja el módulo.
    if (capasAbiertas.length) cerrarCapasHasta(0);
  }

  // Pantallas que ya tienen su propio aviso de salida del navegador (SNC,
  // Liberación, Caja roja) lo consultan para no preguntar dos veces cuando
  // la persona ya confirmó en nuestro aviso.
  function omitirAvisoNavegador() {
    return salidaConfirmada;
  }

  // Guarda el valor inicial justo antes de que la persona interactúe con el campo.
  function capturarAntes(e) {
    const t = e.target;
    if (!t || !t.tagName) return;
    if (t.tagName.toUpperCase() === 'INPUT' && String(t.type || '').toLowerCase() === 'radio') {
      // En un grupo de radios se guarda el estado inicial de todo el grupo
      // la primera vez que se toca cualquiera.
      if (t.name) {
        const grupo = document.getElementsByName(t.name);
        for (const r of grupo) recordarInicial(r);
      }
    }
    recordarInicial(t);
  }

  function alCambiar(e) {
    const t = e.target;
    if (!t || !t.tagName) return;
    if (!esCampoEditable(t)) return;
    // Algunos cambios programáticos disparan input/change; solo cuentan los
    // que hace la persona (eventos confiables del navegador).
    if (e.isTrusted === false) return;
    if (t.tagName.toUpperCase() === 'INPUT' && String(t.type || '').toLowerCase() === 'radio' && t.name) {
      for (const r of document.getElementsByName(t.name)) revisarCampo(r);
      return;
    }
    revisarCampo(t);
  }

  function esNavegacionExterna(el) {
    const hrefAttr = el.getAttribute('href');
    if (!hrefAttr) return false;
    if (/^\s*(#|javascript:|mailto:|tel:)/i.test(hrefAttr)) return false;
    if (el.hasAttribute('download')) return false;
    if (el.target && el.target.toLowerCase() !== '_self') return false;
    try {
      const url = new URL(el.href, window.location.href);
      if (url.origin === window.location.origin
        && url.pathname === window.location.pathname
        && url.search === window.location.search) {
        return false; // solo cambia el #ancla de la misma pantalla
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  function urlDeOnclickLocation(attr) {
    if (!attr) return null;
    if (!/location\s*\.\s*(href\s*=|assign|replace)|window\.location\s*=/.test(attr)) return null;
    const m = attr.match(/location(?:\s*\.\s*href)?\s*=\s*['"]([^'"]+)['"]/)
      || attr.match(/location\s*\.\s*(?:assign|replace)\s*\(\s*['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  }

  function alHacerClic(e) {
    // En el portal no se pregunta por los campos de ingreso ni por el
    // buscador: allí no hay trabajo que guardar.
    if (modoNoSalir) return;
    if (e.defaultPrevented || e.button > 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const t = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
    if (!t) return;

    const enlace = t.closest ? t.closest('a[href]') : null;
    if (enlace) {
      if (!esNavegacionExterna(enlace)) return;
      if (!confirmarSalida()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }

    const conOnclick = t.closest ? t.closest('button[onclick], input[onclick], [role="button"][onclick]') : null;
    if (conOnclick) {
      const destino = urlDeOnclickLocation(conOnclick.getAttribute('onclick') || '');
      if (!destino) return;
      try {
        const url = new URL(destino, window.location.href);
        if (url.href === window.location.href) return;
      } catch (err) { /* si no se entiende, se deja pasar */ }
      if (!confirmarSalida()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
  }

  function alSalir(e) {
    if (modoNoSalir) return;
    if (!estaSucio() || salidaConfirmada) return;
    e.preventDefault();
    e.returnValue = '';
    return '';
  }

  // Cuando una pantalla guarda con fetch y le responde bien, ya no hay nada
  // pendiente por perder: se limpia solo (si la persona no alcanzó a escribir
  // algo nuevo mientras el guardado iba en camino).
  function envolverFetch() {
    const fetchOriginal = window.fetch;
    if (typeof fetchOriginal !== 'function' || fetchOriginal.__salidaSegura) return;
    const fetchEnvuelto = function (input, init) {
      let metodo = 'GET';
      try {
        metodo = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      } catch (err) { /* se queda GET */ }
      const esEscritura = !['GET', 'HEAD', 'OPTIONS'].includes(metodo);
      const marca = secuenciaCambios;
      const promesa = fetchOriginal.apply(this, arguments);
      if (esEscritura && promesa && typeof promesa.then === 'function') {
        promesa.then((res) => {
          if (!res || !res.ok) return;
          let clon = null;
          try { clon = res.clone(); } catch (err) { clon = null; }
          const confirmarLimpieza = (data) => {
            if (data && typeof data === 'object' && (data.error || data.success === false || data.ok === false)) return;
            if (secuenciaCambios === marca) limpiar();
          };
          if (clon && typeof clon.json === 'function') {
            clon.json().then(confirmarLimpieza).catch(() => confirmarLimpieza(null));
          } else {
            confirmarLimpieza(null);
          }
        }).catch(() => {});
      }
      return promesa;
    };
    fetchEnvuelto.__salidaSegura = true;
    window.fetch = fetchEnvuelto;
  }

  function iniciar() {
    document.addEventListener('focusin', capturarAntes, true);
    document.addEventListener('pointerdown', capturarAntes, true);
    document.addEventListener('mousedown', capturarAntes, true);
    document.addEventListener('touchstart', capturarAntes, { capture: true, passive: true });
    document.addEventListener('keydown', capturarAntes, true);
    document.addEventListener('input', alCambiar, true);
    document.addEventListener('change', alCambiar, true);
    document.addEventListener('click', alHacerClic, true);
    window.addEventListener('beforeunload', alSalir);
    window.addEventListener('popstate', alCambiarHistorial);
    document.addEventListener('pointerdown', guardiaTrasPrimerToque, true);
    document.addEventListener('keydown', guardiaTrasPrimerToque, true);
    document.addEventListener('touchstart', guardiaTrasPrimerToque, { capture: true, passive: true });
    marcarBase();
    observarCapas();
    envolverFetch();
  }

  window.SalidaSegura = {
    limpiar,
    estaSucio,
    confirmarSalida,
    omitirAvisoNavegador,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
