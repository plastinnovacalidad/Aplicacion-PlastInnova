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
//  - Para el botón "atrás" del celular y del navegador se deja una entrada
//    de historial propia: al devolverse, en vez de salir de una vez se
//    muestra el mismo aviso y, si la persona cancela, se queda en la
//    pantalla (en celulares el aviso del navegador "beforeunload" no sale).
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

  // Aviso para el botón "atrás" del celular y del navegador. En celulares
  // el aviso "beforeunload" del navegador muchas veces no se muestra al
  // devolverse, así que se deja una entrada de historial propia: el "atrás"
  // primero cae en esa entrada y ahí sí se puede preguntar con nuestro cuadro.
  // Si la persona cancela, se repone la entrada; si acepta (o no hay cambios),
  // se sigue saliendo a la pantalla anterior.
  const MARCA_GUARDIA = '__salidaSeguraGuardia';
  let habiaPaginaAntes = null;

  function ponerGuardiaHistorial() {
    try {
      if (!window.history || typeof window.history.pushState !== 'function') return;
      if (habiaPaginaAntes === null) habiaPaginaAntes = window.history.length > 1;
      window.history.pushState({ [MARCA_GUARDIA]: true }, '', window.location.href);
    } catch (err) { /* si el navegador no deja, queda el aviso del navegador */ }
  }

  function continuarSalida() {
    try {
      if (habiaPaginaAntes === false) {
        // Se abrió directo, sin página anterior en el historial: ir al portal.
        window.location.href = 'index.html';
        return;
      }
      window.history.back();
    } catch (err) { /* nada */ }
  }

  function alCambiarHistorial() {
    let estado = null;
    try { estado = window.history && window.history.state; } catch (err) { estado = null; }
    // Volvió a una entrada de guardia (por ejemplo, el "atrás" interno de
    // Novedades que pasa de una vista a otra): sigue dentro de la pantalla.
    if (estado && estado[MARCA_GUARDIA]) return;
    // Salió de la entrada de guardia: esta sí es una salida de la pantalla.
    if (!estaSucio() || confirmarSalida()) {
      continuarSalida();
      return;
    }
    // Canceló: se repone la entrada para que el próximo "atrás" vuelva a preguntar.
    ponerGuardiaHistorial();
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
    ponerGuardiaHistorial();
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
