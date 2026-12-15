// ========================================================================
// Módulo "Valores y Cableado" — ficha de valores eléctricos medidos y
// configuración de cableado por referencia/color/versión de Circuitos SMD.
// Adaptado de la app aparte "circuitos-app" que Julio ya tenía funcionando
// (mismo diseño de panel oscuro tipo instrumento), pero ahora usando el
// login y los permisos del portal, y leyendo el mismo catálogo de
// referencia/versión/foto de circuito que ya usa Circuitos SMD (no hay
// catálogo duplicado).
// ========================================================================
const ValoresCableadoApp = (() => {
  const API = '/api/valores-cableado';

  // Mapeo de colores conocido (igual que en circuitos-app). Un color que no
  // esté en esta lista simplemente se muestra con su propio código y un
  // punto gris — no es un error, solo un color sin nombre bonito todavía.
  const COLOR_MAP = {
    'AH': { name: 'Azul Hielo', hex: '#a5d8ff' },
    'AM': { name: 'Amarillo', hex: '#facc15' },
    'RO': { name: 'Rojo', hex: '#ef4444' },
    'AZ': { name: 'Azul', hex: '#3b82f6' },
    'BL': { name: 'Blanco', hex: '#f8fafc' },
    'MO': { name: 'Morado', hex: '#a855f7' },
    'RS': { name: 'Rosado', hex: '#ec4899' },
    'VE': { name: 'Verde', hex: '#22c55e' },
    'UNICA': { name: 'Única', hex: '#94a3b8' },
  };

  let allData = [];
  // Partes de la ficha que puede ver (las manda el servidor, MIGRACIÓN #78).
  let secciones = { especificaciones: false, fotoCircuito: false, fotoCableado: false, fotoOrganizacion: false, revision: false, minimo: false, maximo: false, observaciones: false };
  let refsData = {};
  let selectedKey = null;
  let selectedVersion = null;
  let searchText = '';
  const gruposReferenciasAbiertos = new Set();
  const textoReferencia = (codigo) => String(codigo || '').replace(/^SUP\//i, '');
  // Pestaña activa del panel de Observaciones/Recomendaciones (ver más abajo,
  // sección OBSERVACIONES / RECOMENDACIONES). Se recuerda acá afuera para que
  // no se resetee a "obs" cada vez que se repinta la ficha (por ejemplo al
  // cambiar de versión con los chips).
  let tabObsRec = 'obs';

  async function iniciar() {
    await cargarDatos();
    setupEventos();
    actualizarBotonMuestreo();
  }

  async function cargarDatos() {
    try {
      const res = await fetch(`${API}/productos`, { headers: { 'Authorization': 'Bearer ' + token } });
      const json = await res.json();
      allData = json.data || [];
      // Qué partes de la ficha puede ver (MIGRACIÓN #78). Lo que no, el
      // servidor ni siquiera lo manda; aquí solo se arma la ficha con lo visible.
      if (json.secciones) secciones = json.secciones;
      construirSidebar();
    } catch (err) {
      console.error('Error cargando datos de Valores y Cableado:', err);
    }
  }

  // ========== SIDEBAR ==========
  // Referencias agrupadas como en Metrología: cada producto (ej. SUP/0111)
  // se despliega para elegir su referencia completa de color (AM, AZ, etc.).
  // Las versiones se siguen eligiendo dentro de la ficha.
  function construirSidebar() {
    const list = document.getElementById('vc-ref-list');
    list.innerHTML = '';

    const grupos = {};
    allData.forEach(p => {
      const key = p.codigo_completo || `${p.ref_base || 'SIN_REF'}/${p.color || 'SIN_COLOR'}`;
      if (!grupos[key]) grupos[key] = [];
      grupos[key].push(p);
    });
    refsData = grupos;

    const claves = Object.keys(grupos).sort((a, b) => a.localeCompare(b, 'es'));
    const countEl = document.getElementById('vc-ref-count');
    if (countEl) countEl.textContent = claves.length;

    const texto = searchText.toLowerCase();
    const filtradas = claves.filter(k => !texto || k.toLowerCase().includes(texto));

    if (filtradas.length === 0) {
      list.innerHTML = '<div style="padding:1rem; color:#999; font-size:0.85rem;">No hay referencias que coincidan con la búsqueda.</div>';
      return;
    }

    const porReferencia = new Map();
    filtradas.forEach(key => {
      const partes = key.split('/');
      const referencia = partes.length >= 2 ? partes.slice(0, 2).join('/') : key;
      if (!porReferencia.has(referencia)) porReferencia.set(referencia, []);
      porReferencia.get(referencia).push(key);
    });

    [...porReferencia.entries()].sort(([a], [b]) => a.localeCompare(b, 'es')).forEach(([referencia, clavesGrupo]) => {
      const contieneActiva = clavesGrupo.includes(selectedKey);
      const abierto = !!texto || contieneActiva || gruposReferenciasAbiertos.has(referencia);
      const grupo = document.createElement('div');
      grupo.className = 'vc-ref-grupo' + (abierto ? ' abierto' : '') + (contieneActiva ? ' con-activa' : '');
      const botonGrupo = document.createElement('button');
      botonGrupo.type = 'button';
      botonGrupo.className = 'vc-ref-grupo-btn';
      botonGrupo.setAttribute('aria-expanded', abierto ? 'true' : 'false');
      botonGrupo.innerHTML = `<i class="fa-solid fa-chevron-right vc-ref-grupo-chevron"></i><span>${escapeHtml(textoReferencia(referencia))}</span><small>${clavesGrupo.length} ${clavesGrupo.length === 1 ? 'referencia' : 'referencias'}</small>`;
      botonGrupo.addEventListener('click', () => {
        const abrir = !grupo.classList.contains('abierto');
        grupo.classList.toggle('abierto', abrir);
        botonGrupo.setAttribute('aria-expanded', abrir ? 'true' : 'false');
        if (abrir) gruposReferenciasAbiertos.add(referencia); else gruposReferenciasAbiertos.delete(referencia);
      });
      const contenido = document.createElement('div');
      contenido.className = 'vc-ref-grupo-items';

      clavesGrupo.forEach(key => {
      const productos = grupos[key];

      // Punto rojo — mismo patrón que "necesita prueba" en Circuitos SMD
      // (Public/smd.html, .prueba-dot): en vez de calcular esto en el
      // servidor, se reusan los datos que ya trajo /productos y se revisa
      // la versión que se vería de entrada (misma que elige mostrarFicha)
      // con la misma regla de la alerta "FALTAN VALORES".
      const versionPorDefecto = elegirVersionPorDefecto(productos);
      const faltanValores = contarCamposFaltantes(versionPorDefecto) > 0;

      const item = document.createElement('div');
      item.className = 'vc-ref-item' + (key === selectedKey ? ' active' : '');
      item.dataset.key = key;
      // El "N v." que antes aparecía acá (cantidad de versiones) se quitó
      // por pedido de Julio — el nombre de la referencia queda solo, y el
      // punto rojo (cuando aplica) es la única marca aparte del nombre.
      item.innerHTML = `
          <span class="vc-ref-name">${escapeHtml(textoReferencia(key))}</span>
        ${faltanValores ? `<span class="vc-ref-dot" title="Le faltan valores"></span>` : ''}
      `;
      item.addEventListener('click', () => seleccionarClave(key));
        contenido.appendChild(item);
      });
      grupo.appendChild(botonGrupo);
      grupo.appendChild(contenido);
      list.appendChild(grupo);
    });
  }

  function seleccionarClave(key) {
    selectedKey = key;
    selectedVersion = null;
    // El muestreo siempre es de la referencia abierta: al cambiar de ficha
    // se cierra el panel y se limpia lo que se estaba escribiendo.
    reiniciarMuestreo();
    cerrarPanelMuestreo();
    construirSidebar();
    mostrarFicha();
  }

  // Elige qué versión mostrar de entrada al abrir una ficha (el usuario
  // siempre puede cambiarla con los chips de versión). Antes se tomaba
  // simplemente productos[0]/versiones[0], que viene ordenado alfabéticamente
  // ("V1" antes que "V3") — así que si Julio cambiaba la foto en Circuitos
  // SMD sobre la versión más reciente, acá se seguía viendo la versión vieja
  // con su foto vieja, dando la impresión de que "en Valores no cambió".
  // Además, algunas referencias importadas de la app vieja de Valores y
  // Cableado quedaron con dos versiones marcadas "activa" a la vez (una es
  // la real de Circuitos SMD, con su foto; la otra es la que trajo esa
  // importación, sin foto) — por eso el criterio no es solo "la activa",
  // sino primero preferir la(s) activa(s) que sí tengan foto de circuito
  // cargada, y entre las que queden, la de número de versión más alto.
  function elegirVersionPorDefecto(productos) {
    const numeroDe = (v) => {
      const m = /(\d+)/.exec(v || '');
      return m ? parseInt(m[1], 10) : -Infinity;
    };
    const tieneFotoCircuito = (p) => (p.imagenes || []).some(i => i.tipo === 'circuito');
    const masAlta = (lista) => lista.reduce((mejor, p) => numeroDe(p.version) > numeroDe(mejor.version) ? p : mejor, lista[0]);

    const activas = productos.filter(p => p.estado === 'activa');
    const base = activas.length > 0 ? activas : productos;
    const conFoto = base.filter(tieneFotoCircuito);
    return masAlta(conFoto.length > 0 ? conFoto : base);
  }

  // Cuántos campos de la ficha le faltan a una versión — misma regla que la
  // alerta "⚠️ FALTAN VALORES" de la ficha (ver mostrarFicha más abajo),
  // pero como función aparte para poder reusarla también en la lista de la
  // izquierda (el punto rojo, ver construirSidebar). Los 4 campos de
  // "Medias (Bajas)" no cuentan si la versión tiene marcado que no aplican.
  const CAMPOS_MEDIAS_BAJAS = ['amperaje_medias', 'potencia_medias', 'amperaje_min_medias', 'potencia_min_medias'];

  // ========== TIPO DE CIRCUITO (ver MIGRACIÓN #51 en db/init.js) ==========
  // Cada prueba es una combinación de cables: Bajas = blanco + azul, Altas =
  // se le suma el rojo, y cada variante agrega sus propios cables (amarillo
  // = cambio de color en bicolor / direccional en stop, negro = stop). La
  // variante principal ('p') usa los campos de siempre; las demás vienen
  // como "<variante>_<prueba>_<funcion>_<medida>" (ver data/valoresCableado.js).
  const VARIANTES_POR_TIPO_VC = {
    normal: [{ k: 'p', n: 'Principal', extra: [] }],
    bicolor: [{ k: 'p', n: 'Color 1', extra: [] }, { k: 'color2', n: 'Color 2', extra: ['amarillo'] }],
    stop: [{ k: 'p', n: 'Principal', extra: [] }, { k: 'stop', n: 'Stop', extra: ['negro'] }, { k: 'direccional', n: 'Direccional', extra: ['negro', 'amarillo'] }],
  };
  const CAMPO_PRINCIPAL_VC = {
    rev_bajas_amperaje: 'amperaje_medias', rev_bajas_potencia: 'potencia_medias',
    rev_altas_amperaje: 'amperaje_altas', rev_altas_potencia: 'potencia_altas',
    min_bajas_amperaje: 'amperaje_min_medias', min_bajas_potencia: 'potencia_min_medias',
    min_altas_amperaje: 'amperaje_min_altas', min_altas_potencia: 'potencia_min_altas',
    max_altas_amperaje: 'amperaje_max', max_altas_potencia: 'potencia_max',
  };
  const NOMBRES_CABLE_VC = { blanco: 'Blanco', azul: 'Azul', rojo: 'Rojo', amarillo: 'Amarillo', negro: 'Negro' };
  const variantesDe = (p) => VARIANTES_POR_TIPO_VC[p.tipo_circuito] || VARIANTES_POR_TIPO_VC.normal;
  const valorPrueba = (p, variante, prueba, funcion, medida) => {
    const k = `${prueba}_${funcion}_${medida}`;
    return variante === 'p' ? p[CAMPO_PRINCIPAL_VC[k]] : p[`${variante}_${k}`];
  };
  const cablesDePrueba = (funcion, va) => ['blanco', 'azul', ...(funcion === 'altas' ? ['rojo'] : []), ...va.extra];

  // 03/12/2026 (MIGRACIÓN #78): solo cuenta lo que la persona puede ver.
  function contarCamposFaltantes(p) {
    const noAplicaMedias = (p.no_aplica_medias === 1 || p.no_aplica_medias === true || p.no_aplica_medias === '1');
    const s = secciones;
    const campos = [
      ...(s.revision ? ['voltaje_revision', 'amperaje_altas', 'potencia_altas', ...(noAplicaMedias ? [] : ['amperaje_medias', 'potencia_medias'])] : []),
      ...(s.minimo ? ['voltaje_min', 'amperaje_min_altas', 'potencia_min_altas', ...(noAplicaMedias ? [] : ['amperaje_min_medias', 'potencia_min_medias'])] : []),
      ...(s.maximo ? ['voltaje_max', 'amperaje_max', 'potencia_max'] : []),
      ...(s.especificaciones ? ['cortar_puntas', 'posicion_punto', 'empujar_cables', 'referencia_cable'] : []),
      ...(s.fotoCableado ? ['forma_cableado'] : []),
    ];
    const pruebaVisible = { rev: s.revision, min: s.minimo, max: s.maximo };
    const vacio = (v) => v === null || v === undefined || v === '';
    let faltan = campos.filter(c => vacio(p[c])).length;
    // Variantes extra del tipo de circuito (Color 2, Stop, Direccional):
    // cuentan igual que las de la principal (Máximo solo Altas; Bajas no
    // cuenta si la versión no maneja medias).
    for (const va of variantesDe(p)) {
      if (va.k === 'p') continue;
      for (const prueba of ['rev', 'min', 'max']) {
        if (!pruebaVisible[prueba]) continue;
        for (const funcion of ['bajas', 'altas']) {
          if (funcion === 'bajas' && (prueba === 'max' || noAplicaMedias)) continue;
          for (const medida of ['amperaje', 'potencia']) {
            if (vacio(valorPrueba(p, va.k, prueba, funcion, medida))) faltan++;
          }
        }
      }
    }
    return faltan;
  }

  // ========== FICHA ==========
  function mostrarFicha() {
    const main = document.getElementById('vc-main-panel');
    if (!selectedKey || !refsData[selectedKey]) {
      main.innerHTML = `
        <div class="vc-empty-state">
          <div class="vc-empty-icon">⚡</div>
          <h2>Selecciona una referencia</h2>
          <p>Elige o busca una referencia para ver su ficha de valores y cableado</p>
        </div>`;
      return;
    }

    const productos = refsData[selectedKey];

    if (productos.length === 0) {
      main.innerHTML = `<div class="vc-empty-state"><h2>Sin datos para esta selección</h2></div>`;
      return;
    }

    const versiones = [...new Set(productos.map(p => p.version).filter(Boolean))];
    let currentProduct = productos[0];
    if (selectedVersion && versiones.includes(selectedVersion)) {
      const found = productos.find(p => p.version === selectedVersion);
      if (found) currentProduct = found;
    } else if (versiones.length > 0) {
      currentProduct = elegirVersionPorDefecto(productos);
      selectedVersion = currentProduct.version;
    }

    const p = currentProduct;

    // ==================== ALERTA DE VALORES FALTANTES ====================
    // Julio pidió una alerta roja flotante, mismo estilo que "⚠️ NECESITA
    // PRUEBA" en Circuitos SMD, cuando a esta ficha le falte cualquiera de
    // sus campos — así se nota de una vez que la referencia está incompleta,
    // sin tener que revisar campo por campo. Cuenta TODOS los campos de la
    // ficha (eléctricos y de cableado), no solo los eléctricos.
    //
    // Los 4 campos de "Medias (Bajas)" son la excepción: algunas referencias
    // no los manejan por diseño (solo Altas). Cuando la versión tiene
    // marcado "no_aplica_medias" (ver Editar Referencia), esos 4 campos se
    // sacan de la cuenta de faltantes y se muestran como "N/A" más abajo en
    // vez de contar como un campo sin llenar.
    const noAplicaMedias = (p.no_aplica_medias === 1 || p.no_aplica_medias === true || p.no_aplica_medias === '1');
    const camposFaltantes = contarCamposFaltantes(p);

    const imgs = p.imagenes || [];
    const imgCircuito = imgs.find(i => i.tipo === 'circuito');
    const imgCableado = imgs.find(i => i.tipo === 'cableado');
    const imgOrganizacion = imgs.find(i => i.tipo === 'organizacion');

    const fmt = (v) => (v !== null && v !== undefined && v !== '' ? escapeHtml(String(v)) : '—');
    const fmtNum = (v) => {
      if (v === null || v === undefined || v === '') return '—';
      const str = String(v).trim();
      if (/^-?\d+(\.\d+)?$/.test(str)) {
        const n = parseFloat(str);
        return n.toFixed(n % 1 === 0 ? 0 : 2);
      }
      // Rango "min-max" guardado como texto (ej. "65-115", muy común en
      // amperaje/potencia). Antes esto caía al parseFloat de abajo, que
      // solo lee el primer número y descarta el resto en silencio —
      // "65-115" se mostraba como "65", perdiendo el máximo del rango.
      const rango = str.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
      if (rango) {
        const a = parseFloat(rango[1]);
        const b = parseFloat(rango[2]);
        return `${a.toFixed(a % 1 === 0 ? 0 : 2)}-${b.toFixed(b % 1 === 0 ? 0 : 2)}`;
      }
      return escapeHtml(str);
    };
    const boolVal = (v) => {
      // Antes null/undefined (campo nunca configurado) caía al mismo "NO ✗"
      // que un false real, dando a entender que alguien SÍ revisó ese campo
      // y decidió que era "no" — en vez de mostrar que todavía no se ha
      // definido.
      if (v === null || v === undefined || v === '') return '—';
      if (v === 1 || v === true || v === '1' || v === 'true') return `<span class="vc-val-yes">SÍ ✓</span>`;
      return `<span class="vc-val-no">NO <span class="vc-x-red">✗</span></span>`;
    };
    // ==================== CUADROS NEGROS (Revisión / Mínimo / Máximo) ====================
    // Julio escogió la "idea A" de la maqueta: los 3 cuadros de siempre, cada
    // uno con una tabla adentro — un renglón por prueba (variante + Bajas/
    // Altas) con los puntos de colores de los cables que hay que conectar.
    // Todo va en columnas fijas (nombre | corriente | potencia) para que los
    // números siempre queden en el mismo lugar, y los renglones salen en el
    // mismo orden en los 3 cuadros para compararlos en horizontal. Lo que no
    // aplica o no tiene valores queda en negro (oculto) pero conserva su
    // espacio, para que lo demás no se mueva:
    //  - Bajas no se muestra si la versión "no maneja medias".
    //  - Prueba Máximo solo se hace en Altas.
    //  - Un renglón sin corriente ni potencia queda en negro.
    const tieneValor = (v) => v !== null && v !== undefined && String(v).trim() !== '';
    const variantes = variantesDe(p);
    const variasVariantes = variantes.length > 1;
    const puntosCables = (cables) => `<span class="vc-cables">${cables.map(c => `<i class="vc-cable vc-cable-${c}" title="${NOMBRES_CABLE_VC[c]}"></i>`).join('')}</span>`;
    // Si un campo viejo trae dos rangos juntos (ej. "85-125 95-135"), cada
    // uno va en su propia línea en vez de partirse donde caiga.
    // 10/12/2026 (pedido por Julio): los textos que vienen pegados al número
    // (ej. "Bajas/Blan: 595-615" o "10.5 AMARILLO 11.8 MORADO") ya no se
    // parten palabra por palabra: cada número queda con su etiqueta pequeña
    // encima, para que no se monten ni se salgan del cuadro.
    const esNumero = (t) => /^[\d.,]+(-[\d.,]+)?$/.test(t);
    const partesValor = (v) => {
      const items = [];
      let pendiente = null;   // etiqueta que termina en ":" y va con el número siguiente
      for (const t of String(v).trim().split(/\s+/)) {
        if (esNumero(t)) { items.push({ val: t, lbl: pendiente }); pendiente = null; continue; }
        const limpio = t.replace(/:$/, '');
        if (t.endsWith(':') || !items.length || items[items.length - 1].lbl) pendiente = pendiente ? `${pendiente} ${limpio}` : limpio;
        else items[items.length - 1].lbl = limpio;
      }
      if (pendiente) items.push({ val: '', lbl: pendiente });
      return items;
    };
    const valorCelda = (v) => {
      if (!tieneValor(v)) return '<span class="vc-val">—</span>';
      const items = partesValor(v);
      if (items.length === 1 && !items[0].lbl) return `<span class="vc-val">${fmtNum(items[0].val)}</span>`;
      return `<span class="vc-val vc-val-varios">${items.map(x => `<span class="vc-item">${x.lbl ? `<small class="vc-item-lbl">${escapeHtml(x.lbl)}</small>` : ''}${x.val ? `<span>${fmtNum(x.val)}</span>` : ''}</span>`).join('')}</span>`;
    };
    const renglonPrueba = (prueba, funcion, va) => {
      const amp = valorPrueba(p, va.k, prueba, funcion, 'amperaje');
      const pot = valorPrueba(p, va.k, prueba, funcion, 'potencia');
      const oculto = (funcion === 'bajas' && (prueba === 'max' || noAplicaMedias)) || (!tieneValor(amp) && !tieneValor(pot));
      const nombre = variasVariantes ? va.n : (funcion === 'bajas' ? 'Bajas' : 'Altas');
      // 10/12/2026: las 3 celdas van sueltas dentro de la tabla del cuadro
      // (.vc-pruebas), así las columnas se ajustan al número más largo y
      // nunca se montan unos sobre otros.
      const oc = oculto ? ' vc-oculto' : '';
      const aria = oculto ? ' aria-hidden="true"' : '';
      return `
                  <span class="vc-c vc-prueba-tag${oc}"${aria}>${puntosCables(cablesDePrueba(funcion, va))}<span class="vc-prueba-nombre">${escapeHtml(nombre)}</span></span>
                  <span class="vc-c vc-c-num${oc}"${aria}>${valorCelda(amp)}</span>
                  <span class="vc-c vc-c-num${oc}"${aria}>${valorCelda(pot)}</span>`;
    };
    const cuadroDisplay = (clase, titulo, prueba, voltaje) => `
            <div class="vc-display-box ${clase}">
              <div class="vc-display-title">${titulo}</div>
              <div class="vc-display-volt"${tieneValor(voltaje) ? '' : ' style="visibility:hidden" aria-hidden="true"'}>
                <span class="vc-lbl">Voltage</span>${tieneValor(voltaje) ? valorCelda(voltaje) : `<span class="vc-val">${fmtNum(voltaje)}</span>`}<span class="vc-unit">V</span>
              </div>
              <div class="vc-display-section vc-pruebas">
                <span class="vc-cab vc-cab-prueba">Prueba</span><span class="vc-cab">Current (mA)</span><span class="vc-cab">Power (W)</span>
                ${['bajas', 'altas'].map((funcion, g) => `
                  ${g ? '<div class="vc-prueba-sep"></div>' : ''}
                  ${variasVariantes ? `<div class="vc-display-section-label"${funcion === 'bajas' && (prueba === 'max' || noAplicaMedias) ? ' style="visibility:hidden"' : ''}>═══ ${funcion === 'bajas' ? 'Bajas' : 'Altas'} ═══</div>` : ''}
                  ${variantes.map(va => renglonPrueba(prueba, funcion, va)).join('')}`).join('')}
              </div>
            </div>`;

    // ==================== OBSERVACIONES / RECOMENDACIONES ====================
    // Julio pidió lo mismo que ya existe en Circuitos SMD: una nota general
    // de la referencia (Observaciones, una sola por referencia, la puede
    // editar quien tenga el permiso) y un hilo de mensajes cortos
    // (Recomendaciones, cualquiera con permiso de crear puede enviar uno,
    // pero solo ve los que él mismo envió a menos que tenga el permiso de
    // "ver todas" — esa regla ya la aplica el backend, acá solo se respeta
    // el resultado). Usa los MISMOS permisos y los MISMOS endpoints que
    // Circuitos SMD (observaciones.ver/editar, recomendaciones.ver/crear/
    // eliminar) porque es la misma referencia (mismo codigo_base) — no hace
    // falta duplicar nada.
    const puedeVerObs = tienePermiso('observaciones.ver');
    const puedeEditarObs = tienePermiso('observaciones.editar');
    const puedeVerRec = tienePermiso('recomendaciones.ver') || tienePermiso('recomendaciones.crear');
    const puedeCrearRec = tienePermiso('recomendaciones.crear');
    const puedeEliminarRec = tienePermiso('recomendaciones.eliminar');
    // 03/12/2026 (MIGRACIÓN #78): además hace falta valores_cableado.observaciones.
    const mostrarObsRec = secciones.observaciones && (puedeVerObs || puedeVerRec);
    // Si la pestaña recordada ya no aplica (por ejemplo el usuario perdió el
    // permiso, o nunca lo tuvo), cae a la primera pestaña disponible.
    if (tabObsRec === 'obs' && !puedeVerObs) tabObsRec = puedeVerRec ? 'rec' : 'obs';
    if (tabObsRec === 'rec' && !puedeVerRec) tabObsRec = puedeVerObs ? 'obs' : 'rec';

    const obsRecHtml = !mostrarObsRec ? '' : `
      <div class="vc-obsrec-card">
        <div class="vc-obsrec-tabs">
          ${puedeVerObs ? `<button type="button" class="vc-obsrec-tab${tabObsRec === 'obs' ? ' active' : ''}" data-vctab="obs">📋 Observaciones</button>` : ''}
          ${puedeVerRec ? `<button type="button" class="vc-obsrec-tab${tabObsRec === 'rec' ? ' active' : ''}" data-vctab="rec">📝 Recomendaciones</button>` : ''}
        </div>
        ${puedeVerObs ? `
        <div class="vc-obsrec-content${tabObsRec === 'obs' ? ' active' : ''}" id="vc-content-obs">
          <textarea class="vc-obs-textarea" id="vc-obs-textarea" placeholder="No hay observaciones para esta referencia..."${puedeEditarObs ? '' : ' readonly'}></textarea>
          <div class="vc-obs-meta" id="vc-obs-meta"></div>
          <div class="vc-obs-actions" id="vc-obs-actions">
            ${puedeEditarObs ? `<button type="button" class="vc-btn-enviar" id="vc-btn-guardar-obs">💾 Guardar observación</button>` : ''}
          </div>
        </div>` : ''}
        ${puedeVerRec ? `
        <div class="vc-obsrec-content${tabObsRec === 'rec' ? ' active' : ''}" id="vc-content-rec">
          <div class="vc-rec-lista" id="vc-rec-lista"><div class="vc-rec-empty">Cargando…</div></div>
          ${puedeCrearRec ? `
          <div class="vc-rec-form">
            <textarea class="vc-rec-textarea" id="vc-rec-input" placeholder="Escribe una recomendación..."></textarea>
            <div class="vc-rec-actions"><button type="button" class="vc-btn-enviar" id="vc-btn-enviar-rec">Enviar recomendación</button></div>
          </div>` : ''}
        </div>` : ''}
      </div>
    `;

    // Julio pidió quitar el título/subtítulo que repetía la referencia acá
    // arriba de las fotos ("⚡ 0111 — Am — V4" / "SUP/0111/Am/Mul") — es
    // redundante con la referencia que ya está seleccionada y resaltada en
    // el panel de la izquierda, y así se gana espacio en pantalla. Los
    // chips de versión SÍ se conservan (no son solo un encabezado, sirven
    // para cambiar de versión) — el bloque completo del header ahora solo
    // aparece cuando hay más de una versión que elegir.
    const fichaHeaderHtml = versiones.length <= 1 ? '' : `
      <div class="vc-ficha-header">
        <div class="vc-version-chips">
          ${versiones.map(v => `
            <button type="button" class="vc-version-chip ${v === selectedVersion ? 'active' : ''}" data-version="${escapeHtml(v)}">${escapeHtml(v)}</button>
          `).join('')}
        </div>
      </div>
    `;

    main.innerHTML = `
      <div class="vc-ficha">
        ${fichaHeaderHtml}

        <!-- Alerta flotante de valores faltantes — mismo estilo que
             "⚠️ NECESITA PRUEBA" en Circuitos SMD. Vive fuera de
             .vc-ficha-scroll para quedar siempre visible aunque se
             desplace hacia abajo. -->
        <div class="vc-alerta-badge${camposFaltantes > 0 ? ' visible' : ''}">
          <span>⚠️ FALTAN ${camposFaltantes} VALOR${camposFaltantes === 1 ? '' : 'ES'}</span>
        </div>

        <div class="vc-ficha-scroll">
          <!-- Orden pedido por Julio: primero las especificaciones de
               cableado, luego las fotos, luego los valores y al final
               observaciones/recomendaciones. -->
          ${secciones.especificaciones ? `
          <div class="vc-specs-card">
            <div class="vc-specs-header">⚙️ Especificaciones de Cableado</div>
            <div class="vc-specs-grid">
              <div class="vc-cell"><label>Cortar Puntas</label><div class="vc-val">${boolVal(p.cortar_puntas)}</div></div>
              <div class="vc-cell"><label>Referencia Cable</label><div class="vc-val">${fmt(p.referencia_cable)}</div></div>
              <div class="vc-cell"><label>Posición Punto</label><div class="vc-val">${fmt(p.posicion_punto)}</div></div>
              <div class="vc-cell"><label>Empujar Cables</label><div class="vc-val">${boolVal(p.empujar_cables)}</div></div>
            </div>
          </div>` : ''}

          ${secciones.fotoCircuito || secciones.fotoCableado || secciones.fotoOrganizacion ? `
          <div class="vc-fotos-row vc-n-${[secciones.fotoCircuito, secciones.fotoCableado, secciones.fotoOrganizacion].filter(Boolean).length}">
            ${secciones.fotoCircuito ? `
            <div class="vc-foto-box" id="vc-foto-circuito">
              <div class="vc-foto-content" id="vc-foto-circuito-content">
                ${imgCircuito ? `<span class="vc-foto-placeholder">Cargando…</span>` : '<span class="vc-foto-placeholder">Sin imagen de circuito</span>'}
              </div>
            </div>` : ''}
            ${secciones.fotoCableado ? `
            <div class="vc-foto-box" id="vc-foto-cableado">
              <div class="vc-foto-content" id="vc-foto-cableado-content">
                ${imgCableado ? `<span class="vc-foto-placeholder">Cargando…</span>` : '<span class="vc-foto-placeholder">Sin imagen de cableado</span>'}
              </div>
            </div>` : ''}
            ${secciones.fotoOrganizacion ? `
            <div class="vc-foto-box" id="vc-foto-organizacion">
              <div class="vc-foto-content" id="vc-foto-organizacion-content">
                ${imgOrganizacion ? `<span class="vc-foto-placeholder">Cargando…</span>` : '<span class="vc-foto-placeholder">Sin imagen de organización</span>'}
              </div>
            </div>` : ''}
          </div>` : ''}

          ${secciones.revision || secciones.minimo || secciones.maximo ? `
          <div class="vc-displays-row vc-n-${[secciones.revision, secciones.minimo, secciones.maximo].filter(Boolean).length}">
            ${secciones.revision ? cuadroDisplay('green', '🔧 Revisión (14V)', 'rev', p.voltaje_revision) : ''}
            ${secciones.minimo ? cuadroDisplay('blue', '🔽 Prueba Mínimo', 'min', p.voltaje_min) : ''}
            ${secciones.maximo ? cuadroDisplay('orange', '🔼 Prueba Máximo', 'max', p.voltaje_max) : ''}
          </div>` : ''}

          ${!Object.values(secciones).some(Boolean) ? '<div class="vc-empty-state"><h2>Sin datos para mostrar</h2><p>Tu usuario no tiene permiso para ver ninguna parte de la ficha. Pídelo en Gestión → Roles.</p></div>' : ''}

          ${obsRecHtml}

          <!-- La tarjeta de Auditoría de Cambios que estuvo acá brevemente
               se quitó: Julio pidió que ese historial se vea centralizado en
               "Crear Referencia" (Public/referencias.html, que ya sirve a
               Circuitos SMD y a Valores y Cableado), no repetido en cada
               pantalla de trabajo del día a día. -->
        </div>
      </div>
    `;

    main.querySelectorAll('.vc-version-chip').forEach(btn => {
      btn.addEventListener('click', () => cambiarVersion(btn.dataset.version));
    });

    if (imgCircuito && secciones.fotoCircuito) cargarFotoCircuito(imgCircuito.version_id);
    if (imgCableado && secciones.fotoCableado) cargarFotoCableado(imgCableado.forma_cableado);
    if (imgOrganizacion && secciones.fotoOrganizacion) cargarFotoOrganizacion(imgOrganizacion.nombre);

    if (mostrarObsRec) {
      wireObsRecPanel();
      if (puedeVerObs) cargarObservacionesVC();
      if (puedeVerRec) cargarRecomendacionesVC(puedeEliminarRec);
    }

    actualizarBotonMuestreo();
  }

  // ========== OBSERVACIONES / RECOMENDACIONES ==========
  // Igual que en Circuitos SMD (Public/smd.html), pero apuntando a
  // "selectedKey" (que es el mismo codigo_completo === codigo_base de la
  // referencia) en vez de "referenciaActiva". No cambian al cambiar de
  // versión (chips) porque Observaciones/Recomendaciones son por referencia
  // completa, no por versión — por eso mostrarFicha() las vuelve a pedir
  // cada vez que se repinta (cambio de versión incluido), pero siempre
  // devuelven lo mismo mientras "selectedKey" no cambie.
  function irATabObsRec(tab) {
    tabObsRec = tab;
    document.querySelectorAll('.vc-obsrec-tab').forEach(b => b.classList.toggle('active', b.dataset.vctab === tab));
    document.querySelectorAll('.vc-obsrec-content').forEach(c => c.classList.remove('active'));
    const content = document.getElementById(tab === 'obs' ? 'vc-content-obs' : 'vc-content-rec');
    if (content) content.classList.add('active');
  }

  function wireObsRecPanel() {
    document.querySelectorAll('.vc-obsrec-tab').forEach(btn => {
      btn.addEventListener('click', () => irATabObsRec(btn.dataset.vctab));
    });
    const btnGuardarObs = document.getElementById('vc-btn-guardar-obs');
    if (btnGuardarObs) btnGuardarObs.addEventListener('click', guardarObservacionVC);
    const btnEnviarRec = document.getElementById('vc-btn-enviar-rec');
    if (btnEnviarRec) btnEnviarRec.addEventListener('click', enviarRecomendacionVC);
  }

  async function cargarObservacionesVC() {
    if (!selectedKey) return;
    const claveEnCurso = selectedKey;
    const textarea = document.getElementById('vc-obs-textarea');
    const meta = document.getElementById('vc-obs-meta');
    if (!textarea) return;
    try {
      const res = await fetch('/api/observaciones/' + encodeURIComponent(selectedKey), {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      // Si el usuario ya cambió de referencia mientras esperábamos esta
      // respuesta, no la pintamos — igual que en smd.html.
      if (selectedKey !== claveEnCurso) return;
      if (res.status === 403) { textarea.value = ''; if (meta) meta.textContent = ''; return; }
      const data = await res.json();
      if (selectedKey !== claveEnCurso) return;
      if (data.observacion) {
        textarea.value = data.observacion.observacion || '';
        const fecha = data.observacion.actualizado_en
          ? new Date(data.observacion.actualizado_en).toLocaleString('es-ES')
          : '';
        const autor = data.observacion.actualizado_por_nombre || '';
        if (meta) meta.textContent = fecha ? `Última actualización: ${fecha}${autor ? ' por ' + autor : ''}` : '';
      } else {
        textarea.value = '';
        if (meta) meta.textContent = '';
      }
    } catch (e) {
      if (selectedKey !== claveEnCurso) return;
      textarea.value = '';
      if (meta) meta.textContent = '';
    }
  }

  async function guardarObservacionVC() {
    if (!selectedKey) return;
    const textarea = document.getElementById('vc-obs-textarea');
    const btn = document.getElementById('vc-btn-guardar-obs');
    if (!textarea || !btn) return;
    const texto = textarea.value;
    btn.disabled = true; btn.textContent = 'Guardando...';
    try {
      const res = await fetch('/api/observaciones/' + encodeURIComponent(selectedKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ observacion: texto })
      });
      if (res.ok) {
        await cargarObservacionesVC();
      } else {
        const err = await res.json().catch(() => ({}));
        alert('Error: ' + (err.error || 'No se pudo guardar'));
      }
    } catch (e) {
      alert('Error de conexión: ' + e.message);
    } finally {
      btn.disabled = false; btn.textContent = '💾 Guardar observación';
    }
  }

  async function cargarRecomendacionesVC(puedeEliminarRec) {
    if (!selectedKey) return;
    const claveEnCurso = selectedKey;
    const listaContainer = document.getElementById('vc-rec-lista');
    if (!listaContainer) return;
    try {
      const res = await fetch('/api/recomendaciones/' + encodeURIComponent(selectedKey), {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      if (selectedKey !== claveEnCurso) return;
      if (res.status === 403) { listaContainer.innerHTML = '<div class="vc-rec-empty">No tienes permiso para ver recomendaciones.</div>'; return; }
      const data = await res.json();
      if (selectedKey !== claveEnCurso) return;
      const lista = data.recomendaciones || [];
      if (lista.length === 0) { listaContainer.innerHTML = '<div class="vc-rec-empty">No hay recomendaciones para esta referencia.</div>'; return; }
      let html = '<div class="vc-rec-list">';
      lista.forEach(rec => {
        const fecha = new Date(rec.fecha).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        const deleteBtn = puedeEliminarRec ? `<button type="button" class="vc-rec-bubble-delete" title="Eliminar">×</button>` : '';
        html += `<div class="vc-rec-bubble" data-recid="${rec.id}">${deleteBtn}<div class="vc-rec-bubble-header"><span class="vc-rec-bubble-author">${escapeHtml(rec.autor)}</span><span class="vc-rec-bubble-date">${fecha}</span></div><div class="vc-rec-bubble-text">${escapeHtml(rec.recomendacion)}</div></div>`;
      });
      html += '</div>';
      listaContainer.innerHTML = html;
      if (puedeEliminarRec) {
        listaContainer.querySelectorAll('.vc-rec-bubble-delete').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const bubble = btn.closest('.vc-rec-bubble');
            borrarRecomendacionVC(parseInt(bubble.dataset.recid, 10));
          });
        });
      }
    } catch (e) {
      if (selectedKey !== claveEnCurso) return;
      listaContainer.innerHTML = '<div class="vc-rec-empty">Error al cargar recomendaciones.</div>';
    }
  }

  async function enviarRecomendacionVC() {
    if (!selectedKey) return;
    const input = document.getElementById('vc-rec-input');
    const btn = document.getElementById('vc-btn-enviar-rec');
    if (!input || !btn) return;
    const texto = input.value.trim();
    if (!texto) { alert('Escribe una recomendación'); return; }
    btn.disabled = true; btn.textContent = 'Guardando...';
    try {
      const res = await fetch('/api/recomendacion', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ referencia: selectedKey, recomendacion: texto })
      });
      if (res.ok) {
        input.value = '';
        await cargarRecomendacionesVC(tienePermiso('recomendaciones.eliminar'));
      } else {
        const err = await res.json().catch(() => ({}));
        alert('Error: ' + (err.error || 'Error al guardar'));
      }
    } catch (e) {
      alert('Error de conexión: ' + e.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Enviar recomendación';
    }
  }

  async function borrarRecomendacionVC(id) {
    if (!confirm('¿Seguro que quieres eliminar esta recomendación?')) return;
    try {
      const res = await fetch('/api/recomendacion/' + id, { method: 'DELETE', headers: { 'Authorization': 'Bearer ' + token } });
      if (res.ok) await cargarRecomendacionesVC(true);
      else { const err = await res.json().catch(() => ({})); alert('Error: ' + (err.error || 'No se pudo eliminar')); }
    } catch (e) { alert('Error de conexión'); }
  }

  // La foto de circuito viene protegida (con marca de agua del nombre de
  // quien la ve), igual que en Circuitos SMD — no es un <img src> directo,
  // hay que pedirla autenticado y el servidor devuelve un data: URL. Solo se
  // toca el "content" interno de la caja, para no perder el botón de editar
  // (Crear Referencia) que va al lado.
  // Al abrir otra ficha se cancelan las fotos que todavía se estaban
  // cargando (04/11/2026): el servidor deja de prepararlas y las de la ficha
  // nueva no esperan turno. (La ficha nueva reemplaza el HTML, así que una
  // respuesta vieja tampoco alcanzaría a pintarse en ella.)
  const abortFotos = { circuito: null, cableado: null, organizacion: null };
  function nuevaSenalFoto(tipo) {
    if (abortFotos[tipo]) abortFotos[tipo].abort();
    abortFotos[tipo] = new AbortController();
    return abortFotos[tipo].signal;
  }

  async function cargarFotoCircuito(versionId) {
    const content = document.getElementById('vc-foto-circuito-content');
    if (!content) return;
    const signal = nuevaSenalFoto('circuito');
    try {
      const res = await fetch(`${API}/foto-circuito/${versionId}`, { headers: { 'Authorization': 'Bearer ' + token }, signal });
      const data = await res.json();
      if (res.ok && data.fotos && data.fotos.length > 0) {
        const foto = data.fotos[0];
        content.innerHTML = `<img src="${foto.data}" alt="Circuito" onclick="ValoresCableadoApp.verImagen('${foto.data}')"><div class="vc-foto-label">CIRCUITO</div>`;
      } else {
        content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de circuito</span>';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de circuito</span>';
    }
  }

  // Foto de "forma de cableado": antes era siempre un <img> directo a un
  // link público de Drive; ahora puede ser un archivo real subido por Julio
  // (servido autenticado, como la de circuito) o, mientras no se haya
  // vuelto a subir, el link de Drive de siempre — el backend decide cuál de
  // los dos hay y este código solo pinta lo que le llegue.
  async function cargarFotoCableado(formaCableado) {
    const content = document.getElementById('vc-foto-cableado-content');
    if (!content) return;
    const signal = nuevaSenalFoto('cableado');
    try {
      const res = await fetch(`${API}/foto-cableado/${encodeURIComponent(formaCableado)}`, { headers: { 'Authorization': 'Bearer ' + token }, signal });
      const data = await res.json();
      if (res.ok && data && (data.data || data.url)) {
        const src = data.tipo === 'archivo' ? data.data : data.url;
        // data.url es el link de Google Drive "legacy" guardado en la BD
        // (texto libre de cuando la app usaba solo links, ver comentario
        // más arriba) — antes se interpolaba sin escapar dentro de
        // innerHTML y de un onclick="...('...')" inline, el mismo patrón
        // inseguro que se corrigió arriba para el botón de subir foto. Acá
        // se construye el <img> con el DOM directamente (src como propiedad,
        // no como texto HTML) y el clic se conecta con addEventListener, así
        // el valor nunca pasa por un parser de HTML ni se compila como JS.
        content.innerHTML = '';
        const img = document.createElement('img');
        img.src = src;
        img.alt = 'Cableado';
        img.addEventListener('click', () => verImagen(src));
        img.addEventListener('error', () => {
          content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de cableado</span>';
        });
        const label = document.createElement('div');
        label.className = 'vc-foto-label';
        label.textContent = 'CABLEADO';
        content.appendChild(img);
        content.appendChild(label);
      } else {
        content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de cableado</span>';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de cableado</span>';
    }
  }

  // Foto de "organización del circuito en la canasta" (MIGRACIÓN #99): archivo
  // de la carpeta Organizacion canastas, servido autenticado igual que la de
  // cableado. El <img> se arma con DOM y la etiqueta va en español.
  async function cargarFotoOrganizacion(nombre) {
    const content = document.getElementById('vc-foto-organizacion-content');
    if (!content) return;
    const signal = nuevaSenalFoto('organizacion');
    try {
      const res = await fetch(`${API}/foto-organizacion/${encodeURIComponent(nombre)}`, { headers: { 'Authorization': 'Bearer ' + token }, signal });
      const data = await res.json();
      if (res.ok && data && (data.data || data.url)) {
        const src = data.tipo === 'archivo' ? data.data : data.url;
        content.innerHTML = '';
        const img = document.createElement('img');
        img.src = src;
        img.alt = 'Organización en canasta';
        img.addEventListener('click', () => verImagen(src));
        img.addEventListener('error', () => {
          content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de organización</span>';
        });
        const label = document.createElement('div');
        label.className = 'vc-foto-label';
        label.textContent = 'ORGANIZACIÓN CANASTA';
        content.appendChild(img);
        content.appendChild(label);
      } else {
        content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de organización</span>';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      content.innerHTML = '<span class="vc-foto-placeholder">Sin imagen de organización</span>';
    }
  }

  // ========== SUBIR FOTO DE CABLEADO ==========
  let pendingUploadForma = null;

  function subirFotoCableado(formaCableado) {
    pendingUploadForma = formaCableado;
    document.getElementById('vc-hidden-file-input').click();
  }

  async function onArchivoCableadoSeleccionado(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !pendingUploadForma) return;
    const formaCableado = pendingUploadForma;
    pendingUploadForma = null;

    const formData = new FormData();
    formData.append('imagen', file);
    try {
      const res = await fetch(`${API}/fotos-cableado/${encodeURIComponent(formaCableado)}`, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token },
        body: formData
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await cargarFotoCableado(formaCableado);
      } else {
        alert(data.error || 'No se pudo subir la foto de cableado');
      }
    } catch (err) {
      alert('Error de conexión al subir la foto');
    }
  }

  function cambiarVersion(v) {
    selectedVersion = v;
    mostrarFicha();
  }

  function verImagen(src) {
    if (!src) return;
    const modal = document.getElementById('vc-img-modal');
    const img = document.getElementById('vc-img-modal-img');
    img.src = src;
    modal.classList.add('active');
  }

  // La edición de valores eléctricos y especificaciones de cableado ya no
  // vive acá — se hace desde el módulo "Crear Referencia" del portal
  // (pestaña "⚡ Valores y Cableado" al editar una referencia), para que
  // solo haya un único lugar donde se modifican estos datos.

  function setupEventos() {
    const searchInput = document.getElementById('vc-search-ref');
    searchInput.addEventListener('input', (e) => { searchText = e.target.value.trim(); construirSidebar(); });

    document.querySelector('.vc-img-modal-close').addEventListener('click', () => {
      document.getElementById('vc-img-modal').classList.remove('active');
    });
    document.getElementById('vc-img-modal').addEventListener('click', (e) => {
      if (e.target.id === 'vc-img-modal') document.getElementById('vc-img-modal').classList.remove('active');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      document.getElementById('vc-img-modal').classList.remove('active');
      if (MUESTREO.abierto) cerrarPanelMuestreo();
    });

    const hiddenInput = document.getElementById('vc-hidden-file-input');
    if (hiddenInput) hiddenInput.addEventListener('change', onArchivoCableadoSeleccionado);

    const fab = document.getElementById('vc-muestreo-fab');
    if (fab) fab.addEventListener('click', abrirPanelMuestreo);
  }

  // ======================================================================
  // MUESTREO ISO 2859-1 DESDE LA FICHA (MIGRACIÓN #97, 14/12/2026)
  // ----------------------------------------------------------------------
  // Julio pidió poder muestrear sin salir de Valores y Cableado: un botón
  // flotante "Hacer muestreo" abre un panel que no tapa los valores. En
  // computador/tablet horizontal es una tercera columna (la ficha se
  // reduce); en celular/tablet vertical es una hoja inferior que se puede
  // minimizar a la barra del encabezado para seguir revisando los cuadros.
  //
  // El lote se busca en el libro de Superficie (backend). Si está, se usan
  // sus datos reales (cantidad, fecha, línea/máquina, OP, operario); si no,
  // se permite escribir la cantidad a mano. El plan, los defectos y la
  // decisión son los mismos de Muestreos ISO, así queda un solo registro.
  // ======================================================================
  const MUESTREO = {
    abierto: false,
    minimizado: false,
    inicioEn: null,
    loteCodigo: '',
    lote: null,
    manual: false,
    cantidad: null,
    plan: null,
    planRef: null,
    cargandoLote: false,
    cargandoPlan: false,
    guardando: false,
    coincide: true,
    sinColorPendiente: false,
    sinColorUsado: false,
    aviso: null,
    error: null,
    exito: null,
    observaciones: '',
    defectos: [],
    defectosIniciados: false,
    catalogo: {},
    historial: null,
    historialCargando: false,
    recientes: null,
    recientesCargando: false,
    recientesAviso: null,
  };
  let muestreoPlanTimer = null;
  let muestreoCatalogoTimer = null;

  function permisoMuestrear() {
    return tienePermiso('valores_cableado.muestrear');
  }

  function muestreoDisponible() {
    return !!selectedKey && !!refsData[selectedKey] && permisoMuestrear();
  }

  function reiniciarMuestreo() {
    clearTimeout(muestreoPlanTimer);
    clearTimeout(muestreoCatalogoTimer);
    MUESTREO.loteCodigo = '';
    MUESTREO.lote = null;
    MUESTREO.manual = false;
    MUESTREO.cantidad = null;
    MUESTREO.plan = null;
    MUESTREO.planRef = null;
    MUESTREO.cargandoLote = false;
    MUESTREO.cargandoPlan = false;
    MUESTREO.guardando = false;
    MUESTREO.coincide = true;
    MUESTREO.sinColorPendiente = false;
    MUESTREO.sinColorUsado = false;
    MUESTREO.aviso = null;
    MUESTREO.error = null;
    MUESTREO.exito = null;
    MUESTREO.observaciones = '';
    MUESTREO.defectos = [];
    MUESTREO.defectosIniciados = false;
    MUESTREO.historial = null;
    MUESTREO.historialCargando = false;
    MUESTREO.recientes = null;
    MUESTREO.recientesCargando = false;
    MUESTREO.recientesAviso = null;
  }

  function actualizarBotonMuestreo() {
    const fab = document.getElementById('vc-muestreo-fab');
    const app = document.querySelector('.vc-app');
    if (!fab) return;
    const disponible = muestreoDisponible();
    fab.hidden = !disponible || MUESTREO.abierto;
    if (app) app.classList.toggle('con-muestreo', disponible && !MUESTREO.abierto);
    const detalle = document.getElementById('vc-muestreo-fab-detalle');
    if (detalle) {
      detalle.textContent = (MUESTREO.plan && MUESTREO.plan.n)
        ? `Inspeccionar ${MUESTREO.plan.n} pieza${MUESTREO.plan.n === 1 ? '' : 's'}`
        : 'ISO 2859-1';
    }
  }

  function abrirPanelMuestreo() {
    if (!muestreoDisponible()) return;
    MUESTREO.abierto = true;
    MUESTREO.minimizado = false;
    if (!MUESTREO.inicioEn) MUESTREO.inicioEn = Date.now();
    MUESTREO.error = null;
    renderPanelMuestreo();
    actualizarBotonMuestreo();
    if (MUESTREO.historial === null && !MUESTREO.historialCargando) cargarHistorialMuestreos();
    if (MUESTREO.recientes === null && !MUESTREO.recientesCargando) cargarLotesRecientes();
  }

  function cerrarPanelMuestreo() {
    MUESTREO.abierto = false;
    MUESTREO.minimizado = false;
    MUESTREO.inicioEn = null;
    const panel = document.getElementById('vc-muestreo-panel');
    if (panel) {
      panel.classList.remove('abierto', 'minimizado');
      panel.setAttribute('aria-hidden', 'true');
    }
    actualizarBotonMuestreo();
  }

  function alternarMinimizadoMuestreo() {
    MUESTREO.minimizado = !MUESTREO.minimizado;
    const panel = document.getElementById('vc-muestreo-panel');
    if (panel) panel.classList.toggle('minimizado', MUESTREO.minimizado);
  }

  function extraerCodigoMuestreo(valor) {
    if (!valor) return '';
    const t = String(valor).trim();
    const idx = t.indexOf(' - ');
    return (idx === -1 ? t : t.slice(0, idx)).trim();
  }

  function claseSeveridadMuestreo(sev) {
    if (sev === 'Crítico') return 'critico';
    if (sev === 'Mayor') return 'mayor';
    if (sev === 'Menor') return 'menor';
    return '';
  }

  function etiquetaDefectoMuestreo(d) {
    const desc = String((d && (d.descripcion || d.area)) || '').trim();
    const sev = (d && d.severidad) || 'Menor';
    return desc ? `${desc} (${sev})` : sev;
  }

  function htmlLoteMuestreo() {
    const l = MUESTREO.lote;
    if (!l) return '';
    return `
      <div class="vc-mc-lote-card">
        <h4><span><i class="fa-solid fa-box-open"></i> ${escapeHtml(MUESTREO.loteCodigo || l.lote || '')}</span><button type="button" class="vc-mc-cambiar-lote" id="vc-mc-cambiar-lote"><i class="fa-solid fa-rotate"></i> Cambiar</button></h4>
        <div class="vc-mc-lote-grid">
          <span><small>Referencia en Superficie</small><b>${escapeHtml(l.referencia || '—')}</b></span>
          ${(MUESTREO.sinColorPendiente || MUESTREO.sinColorUsado)
            ? `<span><small>Referencia de la ficha</small><b>${escapeHtml(selectedKey || '')}</b></span>`
            : ''}
          <span><small>Cantidad del lote</small><b>${l.cantidad != null ? escapeHtml(String(l.cantidad)) : '—'}</b></span>
          <span><small>Fecha de entrega</small><b>${escapeHtml(l.fecha || '—')}</b></span>
          <span><small>Línea / máquina</small><b>${escapeHtml(l.linea || '—')}</b></span>
          <span><small>OP</small><b>${escapeHtml(l.op || '—')}</b></span>
          <span><small>Operario</small><b>${escapeHtml(l.operario || '—')}</b></span>
          <span class="ancho"><small>Origen del dato</small><b><i class="fa-solid fa-file-excel"></i> Superficie${(MUESTREO.sinColorPendiente || MUESTREO.sinColorUsado) ? ' · referencia sin color' : ''}</b></span>
        </div>
      </div>`;
  }

  function htmlPlanMuestreo() {
    const plan = MUESTREO.plan;
    if (!plan) return '';
    return `
      <div class="vc-mc-plan" id="vc-mc-plan-contenedor">
        <h4><i class="fa-solid fa-table-list"></i> Plan ISO 2859-1</h4>
        <div class="vc-mc-plan-muestra">
          <strong>${escapeHtml(String(plan.n))}</strong>
          <span>pieza${plan.n === 1 ? '' : 's'} a inspeccionar · letra ${escapeHtml(plan.letra || '—')}</span>
        </div>
        <div class="vc-mc-plan-linea">
          Nivel <b>${escapeHtml(plan.nivel || '—')}</b> ·
          Inspección <b>${escapeHtml(plan.tipo_inspeccion || '—')}</b> ·
          Lote <b>${MUESTREO.cantidad != null ? escapeHtml(String(MUESTREO.cantidad)) : '—'}</b>
        </div>
        ${plan.cien_por_ciento ? '<div class="vc-mc-aviso info" style="margin-top:.5rem">El lote es más pequeño que la muestra de la tabla: se inspecciona el 100 %.</div>' : ''}
        <div class="vc-mc-acre">
          <div><small>Críticos</small><b>Ac ${escapeHtml(String(plan.ac.critico))} / Re ${escapeHtml(String(plan.re.critico))}</b></div>
          <div><small>Mayores</small><b>Ac ${escapeHtml(String(plan.ac.mayor))} / Re ${escapeHtml(String(plan.re.mayor))}</b></div>
          <div><small>Menores</small><b>Ac ${escapeHtml(String(plan.ac.menor))} / Re ${escapeHtml(String(plan.re.menor))}</b></div>
        </div>
      </div>`;
  }

  function htmlDefectosMuestreo() {
    const filas = MUESTREO.defectos.map((d, i) => `
      <div class="vc-mc-def-fila" data-index="${i}" data-severidad="${escapeHtml(d.severidad || '')}">
        <input type="text" class="vc-mc-def-codigo" data-index="${i}" list="vc-mc-defectos"
               value="${escapeHtml(d.codigo || '')}" placeholder="Código o descripción" autocomplete="off">
        <input type="number" class="vc-mc-def-cantidad" data-index="${i}" min="1" step="1"
               value="${escapeHtml(String(d.cantidad || 1))}" inputmode="numeric">
        <span class="vc-mc-sev ${claseSeveridadMuestreo(d.severidad)}">${d.severidad ? escapeHtml(d.severidad) : '—'}</span>
        <button type="button" class="vc-mc-btn-icono" data-quitar="${i}" title="Quitar hallazgo"><i class="fa-solid fa-xmark"></i></button>
      </div>`).join('');
    return `
      <div class="vc-mc-seccion">
        <h4><span><i class="fa-solid fa-triangle-exclamation"></i> Hallazgos</span>
          <button type="button" class="vc-mc-btn secundario" id="vc-mc-agregar" style="min-height:34px;padding:.35rem .6rem;font-size:.75rem;"><i class="fa-solid fa-plus"></i> Agregar</button>
        </h4>
        <div class="vc-mc-def-lista" id="vc-mc-def-lista">
          ${filas || '<div class="vc-mc-def-vacio">Sin hallazgos: si todo está bien, el lote se acepta.</div>'}
        </div>
        <datalist id="vc-mc-defectos"></datalist>
        <div class="vc-mc-nota" style="margin-top:.45rem;">Escribe el código o la descripción; el sistema marca la severidad del catálogo y calcula Aceptado/Rechazado con Ac/Re.</div>
      </div>`;
  }

  // Últimos lotes de Superficie de ESTA ficha: un clic y se completan lote,
  // cantidad y demás datos del libro, y se calcula cuántas revisar. Si el
  // libro no se puede leer o esta referencia no tiene lotes recientes, el
  // registro manual de abajo sigue disponible.
  function htmlLotesRecientesMuestreo() {
    if (MUESTREO.recientesCargando && !MUESTREO.recientes) {
      return `<div class="vc-mc-seccion"><div class="vc-mc-nota"><i class="fa-solid fa-spinner fa-spin"></i> Cargando últimos lotes de Superficie…</div></div>`;
    }
    if (!MUESTREO.recientes) return '';
    const aviso = MUESTREO.recientesAviso
      ? `<div class="vc-mc-aviso info">${escapeHtml(MUESTREO.recientesAviso)}</div>` : '';
    if (!MUESTREO.recientes.length) {
      return `<div class="vc-mc-seccion">${aviso}<div class="vc-mc-nota">No hay lotes recientes de esta referencia en Superficie. Escribe el código del lote o regístralo manualmente abajo.</div></div>`;
    }
    const filas = MUESTREO.recientes.map((l, i) => {
      const sel = MUESTREO.loteCodigo && l.lote && MUESTREO.loteCodigo === l.lote;
      const detalle = [l.fecha || '', l.cantidad != null ? `${l.cantidad} uds` : '', l.op || '', l.operario || '']
        .filter(Boolean).join(' · ');
      return `<button type="button" class="vc-mc-reciente${sel ? ' seleccionado' : ''}" data-reciente="${i}">
        <span><b>${escapeHtml(l.lote || '')}</b><small>${escapeHtml(detalle || 'Sin fecha ni cantidad en el libro')}</small></span>
        <i class="fa-solid fa-chevron-right"></i>
      </button>`;
    }).join('');
    return `<div class="vc-mc-seccion">
      <h4><span><i class="fa-solid fa-clock-rotate-left"></i> Últimos lotes de esta referencia</span></h4>
      ${aviso}
      <div class="vc-mc-recientes">${filas}</div>
      <div class="vc-mc-nota">Toca un lote para usar sus datos de Superficie y ver cuántas piezas revisar.</div>
    </div>`;
  }

  function htmlFormularioMuestreo() {
    const loteVal = escapeHtml(MUESTREO.loteCodigo || '');
    const buscando = MUESTREO.cargandoLote;
    let html = '';
    if (MUESTREO.aviso) html += `<div class="vc-mc-aviso info">${escapeHtml(MUESTREO.aviso)}</div>`;
    if (MUESTREO.error) html += `<div class="vc-mc-aviso error">${escapeHtml(MUESTREO.error)}</div>`;
    // 15/12/2026 (pedido por Julio): lote encontrado en Superficie sin color.
    // Se pide confirmación explícita antes de calcular el plan y permitir guardar.
    if (MUESTREO.sinColorPendiente && MUESTREO.lote) {
      html += `<div class="vc-mc-aviso info vc-mc-sincolor">
        <p><i class="fa-solid fa-circle-info"></i> El lote <b>${escapeHtml(MUESTREO.loteCodigo || MUESTREO.lote.lote || '')}</b> está en Superficie con la referencia <b>${escapeHtml(MUESTREO.lote.referencia || 'sin color')}</b> (sin color). ¿Quieres muestrearlo con la referencia de esta ficha: <b>${escapeHtml(selectedKey || '')}</b>?</p>
        <button type="button" class="vc-mc-btn exito ancho" id="vc-mc-confirmar-sin-color">
          <i class="fa-solid fa-check"></i> Muestrear con esta referencia
        </button>
      </div>`;
    }

    if (!MUESTREO.lote) {
      html += htmlLotesRecientesMuestreo();
      html += `
      <div class="vc-mc-campo">
        <label>Lote *</label>
        <div class="vc-mc-fila">
          <div class="vc-mc-campo">
            <input type="text" id="vc-mc-lote" value="${loteVal}" placeholder="Ej. D1074001436" autocomplete="off">
          </div>
          <button type="button" class="vc-mc-btn" id="vc-mc-buscar" ${buscando ? 'disabled' : ''}>
            <i class="fa-solid ${buscando ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}"></i> ${buscando ? 'Buscando…' : 'Buscar'}
          </button>
        </div>
        <div class="vc-mc-nota">Se busca en el archivo de Superficie para traer cantidad, fecha, línea/máquina, OP y operario. Si el lote está allí sin color, podrás confirmar el muestreo con esta referencia. Si el lote no está en el archivo, puedes registrarlo manualmente.</div>
       </div>`;
    }

    html += htmlLoteMuestreo();

    if (MUESTREO.manual || (MUESTREO.lote && MUESTREO.cantidad == null)) {
      html += `
        <div class="vc-mc-campo">
          <label>Cantidad del lote *</label>
          <input type="number" id="vc-mc-cantidad" min="1" step="1" inputmode="numeric"
                 value="${MUESTREO.cantidad != null ? escapeHtml(String(MUESTREO.cantidad)) : ''}" placeholder="Ej. 1500">
          <div class="vc-mc-nota">${MUESTREO.lote ? 'El archivo no trajo la cantidad de este lote. Escribe la cantidad real.' : 'Escribe la cantidad total del lote para calcular la muestra de la norma.'}</div>
        </div>`;
    }

    if (MUESTREO.cargandoPlan) {
      html += `<div class="vc-mc-aviso info"><i class="fa-solid fa-spinner fa-spin"></i> Calculando plan de muestreo…</div>`;
    }
    html += htmlPlanMuestreo();

    if (MUESTREO.plan) {
      html += htmlDefectosMuestreo();
      html += `
        <div class="vc-mc-campo">
          <label>Observaciones</label>
          <textarea id="vc-mc-obs" maxlength="4000" placeholder="Notas del muestreo (opcional)">${escapeHtml(MUESTREO.observaciones || '')}</textarea>
        </div>
        <div class="vc-mc-decision" id="vc-mc-decision"></div>
        <button type="button" class="vc-mc-btn exito ancho" id="vc-mc-guardar">
          <i class="fa-solid fa-floppy-disk"></i> Registrar muestreo
        </button>`;
    } else {
      html += `<div class="vc-mc-nota">El plan y los Ac/Re aparecen cuando el lote tenga una cantidad.</div>`;
    }

    html += `<div class="vc-mc-seccion" id="vc-mc-historial-seccion">
      <h4><span><i class="fa-solid fa-clock-rotate-left"></i> Muestreos de esta referencia</span></h4>
      <div id="vc-mc-historial"></div>
    </div>`;
    return html;
  }

  function htmlExitoMuestreo() {
    const r = MUESTREO.exito;
    const rechazado = r.decision === 'Rechazado';
    return `
      <div class="vc-mc-exito ${rechazado ? 'rechazado' : ''}">
        <i class="fa-solid ${rechazado ? 'fa-circle-xmark' : 'fa-circle-check'}"></i>
        <h3>${rechazado ? 'Lote rechazado' : 'Lote aceptado'}</h3>
        <p>Muestreo <b>#${escapeHtml(String(r.id_muestreo))}</b> registrado para el lote
           <b>${escapeHtml(r.lote.id_lote)}</b>.<br>
           Muestra de <b>${escapeHtml(String(r.plan.n))}</b> piezas ·
           <b>${escapeHtml(String(r.resumen.no_conformes))}</b> no conforme(s) ·
           Origen <b>${escapeHtml(r.lote.origen)}</b>.</p>
        <button type="button" class="vc-mc-btn ancho" id="vc-mc-otro"><i class="fa-solid fa-plus"></i> Hacer otro muestreo</button>
      </div>
      <div class="vc-mc-seccion" id="vc-mc-historial-seccion">
        <h4><span><i class="fa-solid fa-clock-rotate-left"></i> Muestreos de esta referencia</span></h4>
        <div id="vc-mc-historial"></div>
      </div>`;
  }

  function htmlHistorialMuestreo() {
    const cont = document.getElementById('vc-mc-historial');
    if (!cont) return;
    if (MUESTREO.historialCargando) {
      cont.innerHTML = '<div class="vc-mc-nota">Cargando muestreos…</div>';
      return;
    }
    const lista = MUESTREO.historial;
    if (!lista) {
      cont.innerHTML = '<div class="vc-mc-nota">Cargando muestreos…</div>';
      return;
    }
    if (!lista.length) {
      cont.innerHTML = '<div class="vc-mc-nota">Todavía no hay muestreos registrados para esta referencia.</div>';
      return;
    }
    cont.innerHTML = `<div class="vc-mc-historial">${lista.map(f => {
      const fecha = f.fecha_hora
        ? new Date(String(f.fecha_hora).replace(' ', 'T')).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '';
      const est = f.decision === 'Aceptado' ? 'aceptado' : f.decision === 'Rechazado' ? 'rechazado' : '';
      const defs = (f.defectos || []).map(d => `${d.codigo_defecto} ×${d.cantidad}`).join(', ');
      return `<div class="vc-mc-hist-item">
        <header><b>${escapeHtml(f.id_lote)}</b><span class="estado ${est}">${escapeHtml(f.decision || '—')}</span></header>
        <div>${escapeHtml(fecha)} · muestra ${escapeHtml(String(f.cantidad_muestreada || 0))} · ${escapeHtml(String(f.no_conformes || 0))} NC</div>
        ${defs ? `<p>${escapeHtml(defs)}</p>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  function renderPanelMuestreo() {
    const panel = document.getElementById('vc-muestreo-panel');
    if (!panel) return;
    if (!MUESTREO.abierto || !muestreoDisponible()) {
      panel.classList.remove('abierto', 'minimizado');
      panel.setAttribute('aria-hidden', 'true');
      actualizarBotonMuestreo();
      return;
    }
    const esCelular = window.matchMedia && window.matchMedia('(max-width: 820px)').matches;
    panel.classList.add('abierto');
    panel.setAttribute('aria-hidden', 'false');
    panel.innerHTML = `
      <div class="vc-muestreo-head">
        <i class="fa-solid fa-clipboard-check"></i>
        <div class="vc-muestreo-titulo">
          <strong>Muestreo ISO 2859-1</strong>
          <small>${escapeHtml(selectedKey || '')}</small>
        </div>
        ${esCelular ? '<button type="button" class="vc-muestreo-icono" id="vc-mc-min" title="Minimizar"><i class="fa-solid fa-minus"></i></button>' : ''}
        <button type="button" class="vc-muestreo-icono" id="vc-mc-cerrar" title="Cerrar"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="vc-muestreo-body">
        ${MUESTREO.exito ? htmlExitoMuestreo() : htmlFormularioMuestreo()}
      </div>`;
    if (MUESTREO.minimizado) panel.classList.add('minimizado');
    wirePanelMuestreo();
    htmlHistorialMuestreo();
    actualizarDecisionPrevia();
  }

  function wirePanelMuestreo() {
    const panel = document.getElementById('vc-muestreo-panel');
    if (!panel) return;

    const btnCerrar = panel.querySelector('#vc-mc-cerrar');
    if (btnCerrar) btnCerrar.addEventListener('click', cerrarPanelMuestreo);
    const btnMin = panel.querySelector('#vc-mc-min');
    if (btnMin) btnMin.addEventListener('click', alternarMinimizadoMuestreo);

    const btnOtro = panel.querySelector('#vc-mc-otro');
    if (btnOtro) btnOtro.addEventListener('click', () => {
      const historial = MUESTREO.historial;
      reiniciarMuestreo();
      MUESTREO.inicioEn = Date.now();
      MUESTREO.historial = historial;
      renderPanelMuestreo();
      if (MUESTREO.recientes === null && !MUESTREO.recientesCargando) cargarLotesRecientes();
      const inp = document.getElementById('vc-mc-lote');
      if (inp) inp.focus();
    });

    const btnCambiarLote = panel.querySelector('#vc-mc-cambiar-lote');
    if (btnCambiarLote) btnCambiarLote.addEventListener('click', () => {
      MUESTREO.loteCodigo = '';
      MUESTREO.lote = null;
      MUESTREO.manual = false;
      MUESTREO.cantidad = null;
      MUESTREO.plan = null;
      MUESTREO.planRef = null;
      MUESTREO.defectos = [];
      MUESTREO.defectosIniciados = false;
      MUESTREO.aviso = null;
      MUESTREO.error = null;
      MUESTREO.coincide = true;
      MUESTREO.sinColorPendiente = false;
      MUESTREO.sinColorUsado = false;
      renderPanelMuestreo();
    });

    const btnConfirmarSinColor = panel.querySelector('#vc-mc-confirmar-sin-color');
    if (btnConfirmarSinColor) btnConfirmarSinColor.addEventListener('click', confirmarMuestreoSinColor);

    panel.querySelectorAll('.vc-mc-reciente').forEach((btn) => {
      btn.addEventListener('click', () => seleccionarLoteReciente(Number(btn.dataset.reciente)));
    });

    const btnBuscar = panel.querySelector('#vc-mc-buscar');
    if (btnBuscar) btnBuscar.addEventListener('click', buscarLoteMuestreo);
    const inputLote = panel.querySelector('#vc-mc-lote');
    if (inputLote) {
      inputLote.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); buscarLoteMuestreo(); }
      });
    }

    const inputCantidad = panel.querySelector('#vc-mc-cantidad');
    if (inputCantidad) {
      inputCantidad.addEventListener('input', () => {
        const n = parseInt(inputCantidad.value, 10);
        MUESTREO.cantidad = Number.isFinite(n) && n > 0 ? n : null;
        MUESTREO.manual = true;
        programarPlanMuestreo();
      });
    }

    const btnAgregar = panel.querySelector('#vc-mc-agregar');
    if (btnAgregar) btnAgregar.addEventListener('click', agregarDefectoMuestreo);

    panel.querySelectorAll('.vc-mc-def-codigo').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.index);
        if (!MUESTREO.defectos[i]) return;
        MUESTREO.defectos[i].codigo = input.value;
        actualizarSeveridadDefecto(i);
        buscarCatalogoDefectos(input.value);
      });
    });
    panel.querySelectorAll('.vc-mc-def-cantidad').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.index);
        if (!MUESTREO.defectos[i]) return;
        const n = parseInt(input.value, 10);
        MUESTREO.defectos[i].cantidad = Number.isFinite(n) && n > 0 ? n : 0;
        actualizarDecisionPrevia();
      });
    });
    panel.querySelectorAll('[data-quitar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        MUESTREO.defectos.splice(Number(btn.dataset.quitar), 1);
        renderPanelMuestreo();
      });
    });

    const obs = panel.querySelector('#vc-mc-obs');
    if (obs) obs.addEventListener('input', () => { MUESTREO.observaciones = obs.value; });

    const btnGuardar = panel.querySelector('#vc-mc-guardar');
    if (btnGuardar) btnGuardar.addEventListener('click', guardarMuestreo);
  }

  function actualizarDecisionPrevia() {
    const cont = document.getElementById('vc-mc-decision');
    if (!cont) return;
    const plan = MUESTREO.plan;
    if (!plan) {
      cont.className = 'vc-mc-decision';
      cont.innerHTML = 'El plan y la decisión aparecen cuando el lote tenga cantidad.';
      return;
    }
    let crit = 0, may = 0, men = 0;
    for (const d of MUESTREO.defectos) {
      const codigo = extraerCodigoMuestreo(d.codigo);
      if (!codigo) continue;
      const cant = parseInt(d.cantidad, 10) || 0;
      if (d.severidad === 'Crítico') crit += cant;
      else if (d.severidad === 'Mayor') may += cant;
      else if (d.severidad === 'Menor') men += cant;
    }
    const rechazado = crit >= plan.re.critico || may >= plan.re.mayor || men >= plan.re.menor;
    const total = crit + may + men;
    cont.className = 'vc-mc-decision ' + (rechazado ? 'rechazado' : 'aceptado');
    cont.innerHTML = `
      <strong>${rechazado ? 'Rechazado' : 'Aceptado'}</strong>
      ${total === 0 ? 'Sin hallazgos: el lote se acepta.' : `${total} no conforme(s): críticos ${crit} (Re ≥ ${plan.re.critico}) · mayores ${may} (Re ≥ ${plan.re.mayor}) · menores ${men} (Re ≥ ${plan.re.menor}).`}`;
  }

  function actualizarSeveridadDefecto(i) {
    const d = MUESTREO.defectos[i];
    if (!d) return;
    const codigo = extraerCodigoMuestreo(d.codigo);
    const def = codigo ? MUESTREO.catalogo[codigo] : null;
    if (def) {
      d.severidad = def.severidad || 'Menor';
      d.descripcion = def.descripcion || '';
    } else if (!codigo) {
      d.severidad = null;
      d.descripcion = '';
    }
    const fila = document.querySelector(`.vc-mc-def-fila[data-index="${i}"]`);
    if (fila) {
      fila.dataset.severidad = d.severidad || '';
      const marca = fila.querySelector('.vc-mc-sev');
      if (marca) {
        marca.className = 'vc-mc-sev ' + claseSeveridadMuestreo(d.severidad);
        marca.textContent = d.severidad || '—';
      }
    }
    actualizarDecisionPrevia();
  }

  function buscarCatalogoDefectos(q) {
    clearTimeout(muestreoCatalogoTimer);
    const texto = String(q || '').trim();
    if (!texto) return;
    muestreoCatalogoTimer = setTimeout(async () => {
      try {
        const res = await fetch(`${API}/muestreos/defectos?q=${encodeURIComponent(texto)}`, {
          headers: { 'Authorization': 'Bearer ' + token }
        });
        if (!res.ok) return;
        const defs = await res.json();
        defs.forEach(d => { MUESTREO.catalogo[d.codigo] = d; });
        const dl = document.getElementById('vc-mc-defectos');
        if (dl) {
          dl.innerHTML = defs.map(d => `<option value="${escapeHtml(d.codigo)}" label="${escapeHtml(etiquetaDefectoMuestreo(d))}"></option>`).join('');
        }
        // Si el código exacto ya se conoce, marca la severidad sin esperar a
        // que el inspector vuelva a tocar el campo.
        MUESTREO.defectos.forEach((d, i) => {
          if (d.codigo && MUESTREO.catalogo[extraerCodigoMuestreo(d.codigo)]) actualizarSeveridadDefecto(i);
        });
      } catch (e) {
        // Sin conexión no se bloquea el muestreo: el backend valida al guardar.
      }
    }, 250);
  }

  function agregarDefectoMuestreo() {
    MUESTREO.defectos.push({ codigo: '', cantidad: 1, severidad: null, descripcion: '' });
    renderPanelMuestreo();
    const inputs = document.querySelectorAll('.vc-mc-def-codigo');
    const ultimo = inputs[inputs.length - 1];
    if (ultimo) ultimo.focus();
  }

  function programarPlanMuestreo() {
    clearTimeout(muestreoPlanTimer);
    muestreoPlanTimer = setTimeout(cargarPlanMuestreo, 500);
  }

  async function cargarPlanMuestreo() {
    const clave = selectedKey;
    const cantidad = MUESTREO.cantidad;
    if (!clave || !cantidad) {
      MUESTREO.plan = null;
      MUESTREO.cargandoPlan = false;
      renderPanelMuestreo();
      actualizarBotonMuestreo();
      return;
    }
    MUESTREO.cargandoPlan = true;
    renderPanelMuestreo();
    try {
      const res = await fetch(`${API}/muestreos/plan?referencia=${encodeURIComponent(clave)}&cantidad=${encodeURIComponent(cantidad)}`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo calcular el plan de muestreo.');
      if (selectedKey !== clave) return;
      MUESTREO.plan = data.plan;
      MUESTREO.planRef = data.referencia || null;
      MUESTREO.error = null;
      if (!MUESTREO.defectosIniciados) {
        MUESTREO.defectosIniciados = true;
        if (!MUESTREO.defectos.length) MUESTREO.defectos.push({ codigo: '', cantidad: 1, severidad: null, descripcion: '' });
      }
    } catch (e) {
      if (selectedKey !== clave) return;
      MUESTREO.plan = null;
      MUESTREO.error = e.message;
    } finally {
      if (selectedKey === clave) {
        MUESTREO.cargandoPlan = false;
        renderPanelMuestreo();
        actualizarBotonMuestreo();
      }
    }
  }

  async function buscarLoteMuestreo() {
    const input = document.getElementById('vc-mc-lote');
    const lote = (input ? input.value : MUESTREO.loteCodigo || '').trim();
    if (!lote) {
      MUESTREO.error = 'Escribe el lote que quieres buscar.';
      renderPanelMuestreo();
      return;
    }
    const clave = selectedKey;
    MUESTREO.loteCodigo = lote;
    MUESTREO.cargandoLote = true;
    MUESTREO.error = null;
    MUESTREO.aviso = null;
    MUESTREO.exito = null;
    MUESTREO.plan = null;
    MUESTREO.coincide = true;
    MUESTREO.sinColorPendiente = false;
    MUESTREO.sinColorUsado = false;
    renderPanelMuestreo();
    try {
      const res = await fetch(`${API}/muestreos/lote?lote=${encodeURIComponent(lote)}&referencia=${encodeURIComponent(clave)}`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo buscar el lote.');
      if (selectedKey !== clave) return;

      if (data.encontrado && data.lote) {
        MUESTREO.lote = data.lote;
        MUESTREO.loteCodigo = data.lote.lote || lote;
        const cant = parseInt(data.lote.cantidad, 10);
        MUESTREO.cantidad = Number.isFinite(cant) && cant > 0 ? cant : null;
        MUESTREO.manual = !MUESTREO.cantidad;
        MUESTREO.coincide = data.coincide !== false;
        // Si no coincide pero Superficie la registró sin color (misma base y
        // sufijo), queda pendiente de confirmación con el botón; no se
        // muestra como error de "otra referencia".
        MUESTREO.sinColorPendiente = !MUESTREO.coincide && data.sinColor === true;
        MUESTREO.sinColorUsado = false;
        MUESTREO.aviso = (data.coincide === false && !MUESTREO.sinColorPendiente)
          ? `El lote ${MUESTREO.loteCodigo} está en Superficie con la referencia ${data.lote.referencia}.`
          : null;
        MUESTREO.error = (data.coincide === false && !MUESTREO.sinColorPendiente)
          ? 'Ese lote pertenece a otra referencia. Abre la ficha correcta o revisa el lote antes de muestrear.'
          : null;
        MUESTREO.defectos = [];
        MUESTREO.defectosIniciados = false;
        renderPanelMuestreo();
        // Si está pendiente la confirmación por referencia sin color, o si el
        // lote es de otra referencia, no se calcula el plan todavía.
        if (MUESTREO.cantidad && MUESTREO.coincide) await cargarPlanMuestreo();
      } else {
        MUESTREO.lote = null;
        MUESTREO.manual = true;
        MUESTREO.cantidad = null;
        MUESTREO.plan = null;
        MUESTREO.coincide = true;
        MUESTREO.sinColorPendiente = false;
        MUESTREO.sinColorUsado = false;
        MUESTREO.aviso = data.aviso || 'Ese lote no está en el archivo de Superficie. Puedes registrarlo manualmente escribiendo la cantidad del lote.';
        MUESTREO.defectos = [];
        MUESTREO.defectosIniciados = false;
        renderPanelMuestreo();
      }
    } catch (e) {
      if (selectedKey !== clave) return;
      MUESTREO.error = e.message || 'No se pudo buscar el lote.';
      MUESTREO.manual = true;
      MUESTREO.lote = null;
      MUESTREO.sinColorPendiente = false;
      MUESTREO.sinColorUsado = false;
      renderPanelMuestreo();
    } finally {
      if (selectedKey === clave) {
        MUESTREO.cargandoLote = false;
        renderPanelMuestreo();
      }
    }
  }

  async function cargarLotesRecientes() {
    const clave = selectedKey;
    if (!clave) return;
    MUESTREO.recientesCargando = true;
    renderPanelMuestreo();
    try {
      const res = await fetch(`${API}/muestreos/lotes-recientes?referencia=${encodeURIComponent(clave)}&limit=10`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const data = await res.json().catch(() => ({}));
      if (selectedKey !== clave) return;
      if (!res.ok) {
        MUESTREO.recientes = [];
        MUESTREO.recientesAviso = data.error || 'No se pudieron cargar los últimos lotes de Superficie. Puedes escribir el lote o registrarlo manualmente.';
      } else {
        MUESTREO.recientes = Array.isArray(data.lotes) ? data.lotes : [];
        MUESTREO.recientesAviso = data.aviso || null;
      }
    } catch (e) {
      if (selectedKey !== clave) return;
      MUESTREO.recientes = [];
      MUESTREO.recientesAviso = 'No se pudieron cargar los últimos lotes de Superficie. Puedes escribir el lote o registrarlo manualmente.';
    } finally {
      if (selectedKey === clave) {
        MUESTREO.recientesCargando = false;
        renderPanelMuestreo();
      }
    }
  }

  // Un clic en un lote reciente = mismo resultado que buscarlo por código:
  // se completan los datos del libro y se calcula cuántas piezas revisar.
  // La lista ya viene filtrada por esta referencia en el servidor.
  async function seleccionarLoteReciente(indice) {
    const l = MUESTREO.recientes && MUESTREO.recientes[indice];
    if (!l || !l.lote) return;
    MUESTREO.lote = l;
    MUESTREO.loteCodigo = l.lote;
    const cant = parseInt(l.cantidad, 10);
    MUESTREO.cantidad = Number.isFinite(cant) && cant > 0 ? cant : null;
    MUESTREO.manual = !MUESTREO.cantidad;
    MUESTREO.coincide = true;
    MUESTREO.sinColorPendiente = false;
    MUESTREO.sinColorUsado = false;
    MUESTREO.aviso = null;
    MUESTREO.error = null;
    MUESTREO.plan = null;
    MUESTREO.defectos = [];
    MUESTREO.defectosIniciados = false;
    renderPanelMuestreo();
    if (MUESTREO.cantidad) await cargarPlanMuestreo();
  }

  // Confirmación para lotes que en Superficie figuran sin color: se muestrea
  // con la referencia de la ficha abierta y se conserva la referencia
  // original de Superficie en el registro (ver guardarMuestreo).
  async function confirmarMuestreoSinColor() {
    if (!MUESTREO.lote || !MUESTREO.sinColorPendiente) return;
    MUESTREO.sinColorPendiente = false;
    MUESTREO.sinColorUsado = true;
    MUESTREO.coincide = true;
    MUESTREO.error = null;
    MUESTREO.aviso = `Se muestrea con la referencia de esta ficha (${selectedKey}). En Superficie el lote figura como ${MUESTREO.lote.referencia || 'sin color'} (sin color).`;
    renderPanelMuestreo();
    if (MUESTREO.cantidad) await cargarPlanMuestreo();
    else actualizarBotonMuestreo();
  }

  async function cargarHistorialMuestreos() {
    const clave = selectedKey;
    if (!clave) return;
    MUESTREO.historialCargando = true;
    htmlHistorialMuestreo();
    try {
      const res = await fetch(`${API}/muestreos?referencia=${encodeURIComponent(clave)}&limit=10`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const data = await res.json().catch(() => ({}));
      if (selectedKey !== clave) return;
      MUESTREO.historial = res.ok ? (data.data || []) : [];
    } catch (e) {
      if (selectedKey !== clave) return;
      MUESTREO.historial = [];
    } finally {
      if (selectedKey === clave) {
        MUESTREO.historialCargando = false;
        htmlHistorialMuestreo();
      }
    }
  }

  async function guardarMuestreo() {
    if (!muestreoDisponible() || MUESTREO.guardando) return;
    if (MUESTREO.sinColorPendiente) {
      alert('Confirma primero el botón "Muestrear con esta referencia" para registrar el lote sin color.');
      return;
    }
    if (!MUESTREO.coincide) {
      alert('El lote pertenece a otra referencia. Abre la ficha correcta antes de registrar el muestreo.');
      return;
    }
    if (!MUESTREO.loteCodigo) {
      alert('Escribe el lote que se va a muestrear.');
      return;
    }
    if (!MUESTREO.cantidad || MUESTREO.cantidad < 1) {
      alert('Escribe la cantidad del lote (mayor que cero) para calcular el plan.');
      return;
    }
    if (!MUESTREO.plan) {
      alert('Todavía no está calculado el plan de muestreo. Espera un momento o vuelve a escribir la cantidad.');
      return;
    }

    const defectos = [];
    for (const d of MUESTREO.defectos) {
      const codigo = extraerCodigoMuestreo(d.codigo);
      if (!codigo) continue;
      const cantidad = parseInt(d.cantidad, 10) || 0;
      if (cantidad < 1) {
        alert(`La cantidad del defecto "${codigo}" debe ser mayor que cero.`);
        return;
      }
      defectos.push({ codigo, cantidad, severidad: d.severidad || null });
    }

    const obs = document.getElementById('vc-mc-obs');
    const l = MUESTREO.lote;
    const cuerpo = {
      id_lote: MUESTREO.loteCodigo,
      referencia: selectedKey,
      cantidad_total: MUESTREO.cantidad,
      // Si el lote vino de Superficie, el servidor vuelve a consultarlo y
      // usa esos datos; esto es solo un respaldo para el registro manual.
      fecha_entrega: l ? l.fecha : null,
      maquina: l ? l.linea : null,
      op: l ? l.op : null,
      operario: l ? l.operario : null,
      origen: l ? 'Superficie' : 'Manual',
      referencia_superficie: l ? l.referencia : null,
      confirmar_sin_color: MUESTREO.sinColorUsado === true,
      // MIGRACIÓN #98: tiempo real desde que se abrió el panel de muestreo
      // hasta que se pulsa "Registrar muestreo" (máximo 4 horas).
      duracion_segundos: MUESTREO.inicioEn
        ? Math.max(1, Math.min(14400, Math.round((Date.now() - MUESTREO.inicioEn) / 1000)))
        : null,
      observaciones: obs ? obs.value : MUESTREO.observaciones,
      defectos,
    };

    const btn = document.getElementById('vc-mc-guardar');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Registrando…';
    }
    MUESTREO.guardando = true;
    try {
      const res = await fetch(`${API}/muestreos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify(cuerpo),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo registrar el muestreo.');
      MUESTREO.exito = data;
      MUESTREO.plan = data.plan || MUESTREO.plan;
      MUESTREO.inicioEn = null;
      MUESTREO.aviso = null;
      MUESTREO.error = null;
      renderPanelMuestreo();
      cargarHistorialMuestreos();
      actualizarBotonMuestreo();
    } catch (e) {
      alert(e.message || 'No se pudo registrar el muestreo.');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Registrar muestreo';
      }
    } finally {
      MUESTREO.guardando = false;
    }
  }

  return { iniciar, verImagen, subirFotoCableado };
})();
