// ========================================================================
// Caja roja (MIGRACIÓN #53) — registro de piezas por referencia y lote.
//
// Funciona sin conexión: el maestro de referencias se guarda en la tablet
// (localStorage) y cada registro se guarda primero en la tablet y luego se
// envía al servidor. Si no hay red, queda "pendiente" y se reenvía solo
// cuando vuelve la conexión (cada 20 s, al recuperar la red y al abrir la
// página). Cada registro lleva un identificador propio (uid) para que un
// reenvío nunca lo duplique en el servidor.
//
// Abrir sin señal (23/11/2026): con la app en https://, la tablet guarda
// una copia de esta página (Public/sw-caja-roja.js) la primera vez que la
// abre con conexión; desde ahí, recargarla o abrirla sin red funciona.
// Mientras la app siga en http:// (o en una tablet que nunca la abrió con
// conexión), la limitación de antes sigue: si se recarga sin red, no abre
// hasta que vuelva. Para ese caso, la página pide confirmación antes de
// recargar o salir sin red, y Caja roja tiene apagado el gesto de deslizar
// hacia abajo para recargar (css/caja_roja.css).
// ========================================================================

let token = localStorage.getItem('token');
let permisosUsuario = [];
let usuarioActual = null;

(function () {
  'use strict';

  // ---------------------------------------------------------------- claves
  const K_MAESTRO = 'cajaRoja.maestro';
  const K_PENDIENTES = 'cajaRoja.pendientes';
  const K_RECIENTES = 'cajaRoja.recientes';
  const K_AREA = 'cajaRoja.area';
  const K_AREAS = 'cajaRoja.areas';
  const K_USUARIO = 'cajaRoja.usuario';

  // 30/11/2026: las referencias vienen de la tabla única (todo el ERP), así
  // que hay más tipos además de LAM, CIR, SUP e INY. Los tipos que son un
  // número (1048DR, 2015D...) se muestran con la descripción de su primera
  // referencia (ver descTipo).
  const ORDEN_TIPOS = ['LAM', 'CIR', 'SUP', 'INY', 'CRO', 'COM', 'MET', 'BOL', 'CAB'];
  const NOMBRE_TIPOS = {
    LAM: 'Lámpara', CIR: 'Circuito', SUP: 'Sin cablear', INY: 'Inyección',
    CRO: 'Cromado', COM: 'Componente', MET: 'Metalizado', BOL: 'Bolsa', CAB: 'Cable',
    POL: 'Polímero', ARM: 'Armado', PIG: 'Pigmento', LAS: 'Soporte metálico', REP: 'Repuesto',
    ORN: 'Perfil', RES: 'Resina', STI: 'Sticker', MAT: 'Material', PUR: 'Sin cromar',
    EST: 'Estaño', PIC: 'Catalizador', SERCP: 'Servicio', DIO: 'Diodo', MP: 'Materia prima',
    MUE: 'Muestra', OR: 'Oring',
  };
  let descTipo = new Map();
  const VOLTAJES = ['24', '12', 'MUL', 'MULTI'];
  const SIN_VOLTAJE = 'Sin voltaje';
  const SIN_COLOR = 'Sin color';
  // 16/12/2026 (Julio): AH = Azul hielo, RS = Rosado y PC = Pasta color (los
  // tres colores unidos: amarillo, rojo y cristal).
  const COLORES = { AM: 'Amarillo', RO: 'Rojo', AZ: 'Azul', BL: 'Blanco', VE: 'Verde', MO: 'Morado', HU: 'Humo', CR: 'Cristal',
    AH: 'Azul hielo', RS: 'Rosado', PC: 'Pasta color' };
  const MAX_LISTA = 200;
  // 27/11/2026 (pedido por Julio): más de esta cantidad en un solo registro
  // pide confirmación. El 26/11 entraron dos registros de 2.311 y 2.008
  // piezas que parecen un número de lote escrito en Cantidad.
  const CANTIDAD_CONFIRMAR = 100;
  const LOTE_ENVIO = 100;

  // ---------------------------------------------------------------- estado
  let items = [];          // [{ id, ref, desc, tipo, modelo, numero, color, voltaje }]
  let maestroVersion = null;
  let pendientes = [];     // registros aún no confirmados por el servidor
  let recientes = [];      // últimos 10 registros hechos en esta tablet
  let seleccion = {};      // { tipo, modelo, color, voltaje }
  let enLinea = navigator.onLine;
  let sesionVencida = false;
  let enviando = false;
  let registrosServidor = [];
  let areas = { activas: [], todas: [] }; // catálogo iso_areas + históricas usadas
  let saliendo = false;    // true cuando la salida es a propósito (Cerrar Sesión)

  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------- almacenamiento
  function leer(clave, porDefecto) {
    try { const v = localStorage.getItem(clave); return v ? JSON.parse(v) : porDefecto; }
    catch (e) { return porDefecto; }
  }
  function guardar(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); return true; }
    catch (e) { return false; }
  }

  // ------------------------------------------------------------ utilidades
  function hoy() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function horaActual() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  }
  // crypto.randomUUID solo existe en https/localhost; getRandomValues sí
  // funciona por http en la red local.
  function nuevoUid() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  function fechaCorta(iso) {
    if (!iso) return '';
    const [a, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}/${m}/${a}`;
  }
  function numero(n) { return Number(n || 0).toLocaleString('es-CO'); }
  function esc(t) { return escapeHtml(t == null ? '' : String(t)); }

  let toastTimer = null;
  function toast(texto, tipo) {
    const t = $('crToast');
    t.className = 'cr-toast visible ' + (tipo || '');
    t.innerHTML = texto;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'cr-toast'; }, 2800);
  }

  async function api(url, opciones = {}) {
    const headers = Object.assign({ 'Authorization': 'Bearer ' + token }, opciones.headers || {});
    const res = await fetch(url, Object.assign({}, opciones, { headers, cache: 'no-store' }));
    let data = null;
    try { data = await res.json(); } catch (e) { /* respuesta sin JSON */ }
    return { res, data };
  }

  // -------------------------------------------------------- referencias
  // TIPO/MODELO/COLOR(es)/VOLTAJE. Modelo = primer segmento con número
  // (en INY puede tener prefijo: REP/1060). Voltaje = último segmento si es
  // 12, 24 o MUL. Color = lo que queda entre los dos.
  function interpretar(ref) {
    const seg = ref.split('/');
    const tipo = seg[0];
    // 30/11/2026: las del ERP que empiezan por número (1036H/AHAM/12,
    // 1007AP EXP...) no tienen tipo de letras: el primer pedazo es el modelo.
    if (/\d/.test(tipo)) {
      let fin = seg.length, voltaje = SIN_VOLTAJE;
      if (seg.length > 1 && VOLTAJES.includes(seg[seg.length - 1])) { voltaje = seg[seg.length - 1]; fin = seg.length - 1; }
      return { tipo, modelo: tipo, numero: tipo.replace(/\s+/g, ''), color: seg.slice(1, fin).join('/') || SIN_COLOR, voltaje };
    }
    let iModelo = seg.findIndex((s, i) => i > 0 && /\d/.test(s));
    if (iModelo === -1) iModelo = Math.min(1, seg.length - 1);
    const numeroModelo = seg[iModelo] || '';
    const modelo = seg.slice(1, iModelo + 1).join('/');
    let fin = seg.length;
    let voltaje = SIN_VOLTAJE;
    if (seg.length - 1 > iModelo && VOLTAJES.includes(seg[seg.length - 1])) {
      voltaje = seg[seg.length - 1];
      fin = seg.length - 1;
    }
    const color = seg.slice(iModelo + 1, fin).join('/') || SIN_COLOR;
    return { tipo, modelo, numero: numeroModelo, color, voltaje };
  }

  function nombreColor(codigo) {
    if (codigo === SIN_COLOR) return '';
    const partes = [];
    for (const parte of codigo.split('/')) {
      if (COLORES[parte]) { partes.push(COLORES[parte]); continue; }
      // AMRO -> Amarillo · Rojo (si todos los pedazos de 2 letras se conocen)
      const trozos = parte.match(/.{1,2}/g) || [];
      if (parte.length % 2 === 0 && trozos.every(t => COLORES[t])) partes.push(...trozos.map(t => COLORES[t]));
      else partes.push(parte);
    }
    return partes.join(' · ');
  }

  function cargarItems(lista) {
    items = (lista || []).map(([id, ref, desc]) => Object.assign({ id, ref, desc }, interpretar(ref)));
    descTipo = new Map();
    for (const it of items) if (!descTipo.has(it.tipo)) descTipo.set(it.tipo, it.desc || '');
    $('crMaestroVacio').style.display = items.length ? 'none' : 'block';
  }

  // ------------------------------------------------------------- áreas
  // Cargar muestra las áreas activas del catálogo (iso_areas). Consultar,
  // Reporte y Editar muestran además las áreas históricas ya usadas en Caja
  // roja para poder encontrar y corregir registros viejos. La tablet guarda
  // la lista para poder seguir registrando sin señal.
  function leerAreasCache() {
    const c = leer(K_AREAS, null);
    if (c && Array.isArray(c.activas) && Array.isArray(c.todas)) return c;
    return null;
  }

  function ponerOpciones(id, lista, primera) {
    const sel = $(id);
    const actual = sel.value;
    sel.innerHTML = (primera ? `<option value="">${esc(primera)}</option>` : '')
      + lista.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
    if (actual && lista.includes(actual)) sel.value = actual;
    else if (primera) sel.value = '';
  }

  function aplicarAreas() {
    ponerOpciones('crArea', areas.activas, 'Selecciona…');
    // Al abrir (o si el catálogo se actualiza antes de elegir), recupera el
    // área que esta tablet dejó seleccionada, siempre que siga activa.
    const selArea = $('crArea');
    if (!selArea.value) {
      const guardada = leer(K_AREA, '');
      if (guardada && areas.activas.includes(guardada)) selArea.value = guardada;
    }
    ponerOpciones('crFiltroArea', areas.todas, 'Todas');
    ponerOpciones('crRepArea', areas.todas, 'Todas');
    ponerOpciones('crEdArea', areas.todas, '');
  }

  async function actualizarAreas() {
    try {
      const { res, data } = await api('/api/caja-roja/areas');
      if (res.status === 401) { marcarSesionVencida(); return; }
      if (!res.ok || !data || !Array.isArray(data.activas) || !Array.isArray(data.todas)) return;
      areas = { activas: data.activas, todas: data.todas };
      guardar(K_AREAS, areas);
      aplicarAreas();
    } catch (e) {
      // Sin conexión: se usan las áreas que ya tenga guardadas la tablet.
    }
  }

  // ----------------------------------------------------------- maestro
  async function actualizarMaestro() {
    try {
      const v = maestroVersion ? '?version=' + encodeURIComponent(maestroVersion) : '';
      const { res, data } = await api('/api/caja-roja/maestro' + v);
      marcarConexion(true);
      if (res.status === 401) { marcarSesionVencida(); return; }
      if (!res.ok || !data) return;
      if (!data.sinCambios) {
        maestroVersion = data.actualizado;
        cargarItems(data.items);
        if (!guardar(K_MAESTRO, { actualizado: data.actualizado, total: data.total, items: data.items })) {
          console.warn('No se pudo guardar el maestro en la tablet (sin espacio).');
        }
        buscar();
      }
      mostrarInfoMaestro(data.actualizado, data.total);
    } catch (e) {
      marcarConexion(false);
    }
  }

  function mostrarInfoMaestro(actualizado, total) {
    $('crMaestroInfo').textContent = actualizado
      ? ` · ${numero(total)} referencias · actualizado el ${fechaCorta(actualizado.slice(0, 10))}`
      : ' · sin cargar';
  }

  // ---------------------------------------------------------- búsqueda
  function candidatos() {
    const q = $('crBuscar').value.trim().toUpperCase().replace(/\s+/g, '');
    if (!q) return [];
    // 30/11/2026: también las que empiezan por lo escrito (1048DR/..., CRO/...).
    let lista = items.filter(it => it.numero.startsWith(q) || it.modelo.startsWith(q) ||
      it.tipo.replace(/\s+/g, '').startsWith(q) || it.ref.replace(/\s+/g, '').startsWith(q));
    if (!lista.length) lista = items.filter(it => it.ref.includes(q));
    return lista;
  }

  const PASOS = [
    { clave: 'tipo', titulo: 'Tipo' },
    { clave: 'modelo', titulo: 'Variante / modelo' },
    { clave: 'color', titulo: 'Color' },
    { clave: 'voltaje', titulo: 'Voltaje' },
  ];

  function ordenarOpciones(clave, opciones, q) {
    if (clave === 'tipo') {
      const pos = (t) => { const k = ORDEN_TIPOS.indexOf(t); return k === -1 ? 99 : k; };
      return opciones.sort((a, b) => pos(a) - pos(b) || a.localeCompare(b));
    }
    if (clave === 'voltaje') {
      const orden = [...VOLTAJES, SIN_VOLTAJE];
      return opciones.sort((a, b) => orden.indexOf(a) - orden.indexOf(b));
    }
    if (clave === 'modelo') {
      return opciones.sort((a, b) => {
        const ea = a.split('/').pop() === q ? 0 : 1;
        const eb = b.split('/').pop() === q ? 0 : 1;
        return ea - eb || a.length - b.length || a.localeCompare(b);
      });
    }
    return opciones.sort((a, b) => (a === SIN_COLOR ? -1 : 0) - (b === SIN_COLOR ? -1 : 0) || a.localeCompare(b));
  }

  function etiquetaOpcion(clave, valor) {
    if (clave === 'tipo') {
      const nombre = NOMBRE_TIPOS[valor] || (descTipo.get(valor) || '').slice(0, 28);
      return `<b>${esc(valor)}</b><small>${esc(nombre)}</small>`;
    }
    if (clave === 'color') {
      const nombre = nombreColor(valor);
      return `<b>${esc(valor)}</b>${nombre && nombre !== valor ? `<small>${esc(nombre)}</small>` : ''}`;
    }
    if (clave === 'voltaje') {
      const multi = valor === 'MUL' || valor === 'MULTI';
      return `<b>${esc(multi || valor === SIN_VOLTAJE ? valor : valor + ' V')}</b>${multi ? '<small>Multivoltaje</small>' : ''}`;
    }
    return `<b>${esc(valor)}</b>`;
  }

  // Recorre los pasos en orden: cada paso filtra por lo ya elegido; si un
  // paso tiene una sola opción se elige solo.
  function buscar() {
    const q = $('crBuscar').value.trim().toUpperCase().replace(/\s+/g, '');
    let lista = candidatos();
    let html = '';
    for (const paso of PASOS) {
      if (!lista.length) break;
      const opciones = ordenarOpciones(paso.clave, [...new Set(lista.map(it => it[paso.clave]))], q);
      if (seleccion[paso.clave] && !opciones.includes(seleccion[paso.clave])) delete seleccion[paso.clave];
      if (opciones.length === 1) seleccion[paso.clave] = opciones[0];
      const elegido = seleccion[paso.clave];
      html += `<div class="cr-paso${elegido ? ' hecho' : ''}">
        <div class="cr-paso-titulo">${esc(paso.titulo)}${opciones.length === 1 ? ' <span class="cr-auto">única opción</span>' : ''}</div>
        <div class="cr-opciones">${opciones.map(o =>
          `<button type="button" class="cr-opcion${o === elegido ? ' activa' : ''}" data-clave="${paso.clave}" data-valor="${esc(o)}">${etiquetaOpcion(paso.clave, o)}</button>`
        ).join('')}</div>
      </div>`;
      if (!elegido) break;
      lista = lista.filter(it => it[paso.clave] === elegido);
    }
    $('crPasos').innerHTML = html;
    pintarLista(lista);

    const unico = lista.length === 1 && PASOS.every(p => seleccion[p.clave]) ? lista[0] : null;
    mostrarFinal(unico);
  }

  function pintarLista(lista) {
    $('crContador').textContent = numero(lista.length);
    if (!$('crBuscar').value.trim()) {
      $('crLista').innerHTML = '<div class="cr-lista-vacia">Escribe un número para ver las referencias.</div>';
      return;
    }
    if (!lista.length) {
      $('crLista').innerHTML = '<div class="cr-lista-vacia">No hay referencias con ese número.</div>';
      return;
    }
    const visibles = lista.slice(0, MAX_LISTA);
    $('crLista').innerHTML = visibles.map(it =>
      `<button type="button" class="cr-item" data-ref="${esc(it.ref)}"><span class="cr-item-ref">${esc(it.ref)}</span><span class="cr-item-desc">${esc(it.desc)}</span></button>`
    ).join('') + (lista.length > MAX_LISTA ? `<div class="cr-lista-vacia">y ${numero(lista.length - MAX_LISTA)} más… sigue eligiendo arriba.</div>` : '');
  }

  let itemFinal = null;
  function mostrarFinal(it) {
    const cambio = (it && it.ref) !== (itemFinal && itemFinal.ref);
    itemFinal = it;
    $('crFinal').style.display = it ? 'flex' : 'none';
    if (!it) return;
    $('crFinalRef').textContent = it.ref;
    if (cambio) {
      $('crErrorRegistro').textContent = '';
      setTimeout(() => $('crCantidad').focus(), 30); // 26/11/2026: primero Cantidad, el lote va de último
    }
  }

  function limpiarBusqueda() {
    $('crBuscar').value = '';
    seleccion = {};
    $('crLote').value = '';
    $('crCantidad').value = '';
    buscar();
    $('crBuscar').focus();
  }

  // ---------------------------------------------------------- registrar
  function confirmarCantidad(cantidad, ref) {
    if (cantidad <= CANTIDAD_CONFIRMAR) return true;
    return confirm(`¿Seguro que son ${numero(cantidad)} piezas de ${ref}?\n\nRevisa que no sea el número del lote escrito en Cantidad.`);
  }

  // 25/11/2026 (pedido por Julio): el lote ya no es obligatorio. Un
  // registro sin lote se guarda con el lote vacío y se muestra "Sin lote".
  function textoLote(lote, mayuscula) {
    if (lote) return (mayuscula ? 'Lote ' : 'lote ') + lote;
    return mayuscula ? 'Sin lote' : 'sin lote';
  }

  function registrar() {
    const err = $('crErrorRegistro');
    err.textContent = '';
    if (!itemFinal) return;
    const fecha = $('crFecha').value;
    const area = $('crArea').value;
    const lote = $('crLote').value.trim().toUpperCase();
    const cantidad = Number($('crCantidad').value);
    if (!fecha) { err.textContent = 'Elige la fecha.'; $('crFecha').focus(); return; }
    if (!area) { err.textContent = 'Elige el área.'; $('crArea').focus(); return; }
    if (!Number.isInteger(cantidad) || cantidad < 1) { err.textContent = 'Escribe una cantidad entera mayor que 0.'; $('crCantidad').focus(); return; }
    if (!confirmarCantidad(cantidad, itemFinal.ref)) { $('crCantidad').focus(); $('crCantidad').select(); return; }

    // Evita el doble toque: misma referencia, lote, área y fecha hace menos de 2 minutos.
    const hace2min = Date.now() - 2 * 60 * 1000;
    const repetido = recientes.find(r => r.referencia === itemFinal.ref && r.lote === lote && r.area === area && r.fecha === fecha && r.creadoMs > hace2min);
    if (repetido && !confirm(`Ya registraste ${itemFinal.ref} ${textoLote(lote)} hace un momento (${repetido.cantidad} und). ¿Registrar otra vez?`)) return;

    const registro = {
      uid: nuevoUid(),
      fecha, hora_registro: horaActual(), area,
      f120_id: itemFinal.id, referencia: itemFinal.ref, descripcion: itemFinal.desc,
      lote, cantidad,
      usuario_nombre: usuarioActual ? usuarioActual.nombre : '',
      sin_conexion: !enLinea,
      creadoMs: Date.now(),
      estado: 'pendiente',
    };
    pendientes.push(registro);
    const guardado = guardar(K_PENDIENTES, pendientes);
    recientes.unshift(Object.assign({}, registro));
    recientes = recientes.slice(0, 10);
    guardar(K_RECIENTES, recientes);

    toast(`<i class="fa-solid fa-check"></i> ${esc(registro.referencia)} · ${esc(textoLote(lote, true))} · ${numero(cantidad)} und`, 'ok');
    if (!guardado) toast('<i class="fa-solid fa-triangle-exclamation"></i> No se pudo guardar en la tablet. No cierres la página hasta que se envíe.', 'error');
    limpiarBusqueda();
    pintarRecientes();
    enviarPendientes();
  }

  // ------------------------------------------------- envío al servidor
  let avisoWhatsappMostrado = false;
  async function enviarPendientes() {
    const porEnviar = pendientes.filter(p => p.estado === 'pendiente');
    if (enviando || !porEnviar.length || sesionVencida) { actualizarAviso(); return; }
    enviando = true;
    try {
      for (let i = 0; i < porEnviar.length; i += LOTE_ENVIO) {
        const tanda = porEnviar.slice(i, i + LOTE_ENVIO).map(p => ({
          uid: p.uid, fecha: p.fecha, hora_registro: p.hora_registro, area: p.area,
          f120_id: p.f120_id, referencia: p.referencia, descripcion: p.descripcion,
          lote: p.lote, cantidad: p.cantidad, sin_conexion: p.sin_conexion,
        }));
        let r;
        try {
          r = await api('/api/caja-roja/registros', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ registros: tanda }),
          });
        } catch (e) { marcarConexion(false); break; }
        marcarConexion(true);
        if (r.res.status === 401) { marcarSesionVencida(); break; }
        if (!r.res.ok || !r.data || !Array.isArray(r.data.resultados)) {
          mostrarAviso((r.data && r.data.error) || 'El servidor no aceptó los registros.', false);
          break;
        }
        for (const resultado of r.data.resultados) {
          const p = pendientes.find(x => x.uid === resultado.uid);
          if (!p) continue;
          if (resultado.estado === 'rechazado') { p.estado = 'rechazado'; p.error = resultado.error; }
          else p.estado = 'enviado';
          const rec = recientes.find(x => x.uid === resultado.uid);
          if (rec) { rec.estado = p.estado; rec.error = p.error; }
        }
        // 02/12/2026: el servidor manda un mensaje al WhatsApp de quien
        // registró. Si no se pudo (sin teléfono), se avisa una sola vez.
        const w = r.data.whatsapp;
        if (w && !w.programado && !avisoWhatsappMostrado) {
          avisoWhatsappMostrado = true;
          toast(`<i class="fa-brands fa-whatsapp"></i> ${esc(w.motivo || 'No se pudo enviar a tu WhatsApp')}`, 'error');
        }
        pendientes = pendientes.filter(p => p.estado !== 'enviado');
        guardar(K_PENDIENTES, pendientes);
        guardar(K_RECIENTES, recientes);
      }
    } finally {
      enviando = false;
      pintarRecientes();
      actualizarAviso();
    }
  }

  function descartarRechazado(uid) {
    if (!confirm('¿Descartar este registro? No se enviará al servidor.')) return;
    pendientes = pendientes.filter(p => p.uid !== uid);
    recientes = recientes.filter(p => p.uid !== uid);
    guardar(K_PENDIENTES, pendientes);
    guardar(K_RECIENTES, recientes);
    pintarRecientes();
    actualizarAviso();
  }

  // ---------------------------------------------------- estado conexión
  function marcarConexion(ok) {
    enLinea = ok;
    const el = $('crConexion');
    el.classList.toggle('sin', !ok);
    actualizarAviso();
  }

  function marcarSesionVencida() {
    sesionVencida = true;
    actualizarAviso();
  }

  function mostrarAviso(texto, conBoton) {
    $('crAviso').style.display = 'flex';
    $('crAvisoTexto').textContent = texto;
    $('crBtnEnviarAhora').style.display = conBoton ? '' : 'none';
  }

  function actualizarAviso() {
    const nPend = pendientes.filter(p => p.estado === 'pendiente').length;
    const nRech = pendientes.filter(p => p.estado === 'rechazado').length;
    const txt = $('crConexionTexto');
    txt.textContent = enLinea ? (nPend ? `En línea · ${nPend} por enviar` : 'En línea') : `Sin conexión${nPend ? ' · ' + nPend + ' por enviar' : ''}`;

    if (sesionVencida && nPend) {
      mostrarAviso(`Tu sesión se cerró. Hay ${nPend} registro(s) guardados en esta tablet: inicia sesión de nuevo y vuelve a entrar a Caja roja para enviarlos.`, false);
    } else if (nRech) {
      mostrarAviso(`${nRech} registro(s) no fueron aceptados por el servidor. Revísalos en "Últimos registros".`, false);
    } else if (nPend && !enLinea) {
      mostrarAviso(`Sin conexión con el servidor. ${nPend} registro(s) guardados en esta tablet; se enviarán solos cuando vuelva la conexión.`, true);
    } else if (nPend) {
      mostrarAviso(`${nPend} registro(s) por enviar.`, true);
    } else {
      $('crAviso').style.display = 'none';
    }
  }

  function pintarRecientes() {
    if (!recientes.length) {
      $('crRecientes').innerHTML = '<div class="cr-lista-vacia">Aún no hay registros.</div>';
      return;
    }
    const etiquetas = {
      enviado: '<span class="cr-estado ok"><i class="fa-solid fa-check"></i> Enviado</span>',
      pendiente: '<span class="cr-estado pend"><i class="fa-solid fa-clock"></i> Por enviar</span>',
      rechazado: '<span class="cr-estado err"><i class="fa-solid fa-xmark"></i> Rechazado</span>',
    };
    $('crRecientes').innerHTML = recientes.map(r => `
      <div class="cr-reciente">
        <span class="cr-rec-hora">${esc(r.hora_registro.slice(0, 5))}</span>
        <span class="cr-rec-ref">${esc(r.referencia)}</span>
        <span class="cr-rec-lote">${esc(textoLote(r.lote, true))}</span>
        <span class="cr-rec-cant">${numero(r.cantidad)} und</span>
        <span class="cr-rec-area">${esc(r.area)}</span>
        ${etiquetas[r.estado] || ''}
        ${r.estado === 'rechazado' ? `<span class="cr-rec-error">${esc(r.error || '')}</span><button type="button" class="cr-btn-mini" data-descartar="${esc(r.uid)}">Descartar</button>` : ''}
      </div>`).join('');
  }

  // ---------------------------------------------------------- consultar
  async function consultar() {
    const params = new URLSearchParams();
    if ($('crDesde').value) params.set('desde', $('crDesde').value);
    if ($('crHasta').value) params.set('hasta', $('crHasta').value);
    if ($('crFiltroArea').value) params.set('area', $('crFiltroArea').value);
    $('crTablaCuerpo').innerHTML = '<tr><td colspan="11" class="cr-cargando">Cargando…</td></tr>';
    try {
      const { res, data } = await api('/api/caja-roja/registros?' + params.toString());
      marcarConexion(true);
      if (res.status === 401) { marcarSesionVencida(); registrosServidor = []; }
      else if (!res.ok) { toast(esc((data && data.error) || 'No se pudo consultar'), 'error'); registrosServidor = []; }
      else {
        registrosServidor = data.registros || [];
        $('crNotaConsulta').textContent = data.soloPropios ? 'Solo ves los registros que hiciste tú.' : '';
      }
    } catch (e) {
      marcarConexion(false);
      registrosServidor = [];
      toast('<i class="fa-solid fa-wifi"></i> Sin conexión: solo se muestran los registros por enviar de esta tablet.', 'error');
    }
    pintarTabla();
  }

  function filasVisibles() {
    const desde = $('crDesde').value, hasta = $('crHasta').value, area = $('crFiltroArea').value;
    const locales = pendientes
      .filter(p => (!desde || p.fecha >= desde) && (!hasta || p.fecha <= hasta) && (!area || p.area === area))
      .map(p => Object.assign({ local: true }, p));
    const q = $('crFiltroTexto').value.trim().toUpperCase();
    return [...locales, ...registrosServidor].filter(r => !q ||
      [r.referencia, r.lote, r.usuario_nombre, r.descripcion, r.f120_id, r.area].some(v => String(v || '').toUpperCase().includes(q)));
  }

  // Rendimiento (01/12/2026): el filtro de texto espera a que se deje de
  // escribir (FILTRO_ESPERA_MS) y no vuelve a pintar si el texto filtrado no
  // cambió. pintarTabla() recuerda con qué texto pintó la última vez.
  const FILTRO_ESPERA_MS = 280;
  let textoFiltroPintado = null;
  let esperaFiltroTexto = null;
  const textoFiltroActual = () => $('crFiltroTexto').value.trim().toUpperCase();
  function filtrarTextoConEspera() {
    clearTimeout(esperaFiltroTexto);
    esperaFiltroTexto = setTimeout(() => {
      if (textoFiltroActual() === textoFiltroPintado) return;
      pintarTabla();
    }, FILTRO_ESPERA_MS);
  }

  function pintarTabla() {
    textoFiltroPintado = textoFiltroActual();
    const filas = filasVisibles();
    const puedeEliminar = tienePermiso('caja_roja.gestion');
    // MIGRACIÓN #64: la columna de acciones también se ve para quien puede
    // editar sus propios registros.
    const hayAcciones = puedeEliminar || tienePermiso('caja_roja.registrar');
    document.querySelectorAll('.cr-col-acc').forEach(c => { c.style.display = hayAcciones ? '' : 'none'; });
    if (!filas.length) {
      $('crTablaCuerpo').innerHTML = '<tr><td colspan="11" class="cr-cargando">No hay registros con esos filtros.</td></tr>';
    } else {
      $('crTablaCuerpo').innerHTML = filas.map((r, i) => `
        <tr class="${r.local ? 'cr-fila-local' : ''}">
          <td class="num">${i + 1}</td>
          <td>${esc(fechaCorta(r.fecha))}</td>
          <td>${esc((r.hora_registro || '').slice(0, 5))}</td>
          <td>${esc(r.area)}</td>
          <td class="desc">${esc(r.usuario_nombre)}</td>
          <td class="dato">${esc(r.f120_id)}</td>
          <td class="dato">${esc(r.referencia)}${r.local ? ` <span class="cr-estado ${r.estado === 'rechazado' ? 'err' : 'pend'}">${r.estado === 'rechazado' ? 'Rechazado' : 'Por enviar'}</span>` : ''}${!r.local && r.editado_en ? ` <button type="button" class="cr-estado edit" data-editado="${r.id}" title="${esc(textoEditado(r))}">Editado</button>` : ''}${!r.local && !r.maestro_id ? ' <span class="cr-estado sinenlace" title="La referencia no está en la tabla de referencias del ERP. Edítala para elegir una que sí esté.">Sin enlazar</span>' : ''}</td>
          <td class="desc">${esc(r.descripcion)}</td>
          <td class="dato">${r.lote ? esc(r.lote) : '<span style="color:#a0aec0">Sin lote</span>'}</td>
          <td class="num">${numero(r.cantidad)}</td>
          <td class="cr-col-acc"${hayAcciones ? '' : ' style="display:none"'}>${puedeEditar(r) ? `<button type="button" class="cr-btn-icono cr-btn-editar" data-editar="${r.id}" title="Editar registro" aria-label="Editar registro"><i class="fa-solid fa-pen"></i></button>` : ''}${!r.local && puedeEliminar ? `<button type="button" class="cr-btn-icono" data-eliminar="${r.id}" title="Eliminar registro" aria-label="Eliminar registro"><i class="fa-solid fa-trash"></i></button>` : ''}</td>
        </tr>`).join('');
    }
    const total = filas.reduce((s, r) => s + Number(r.cantidad || 0), 0);
    $('crTotalTexto').textContent = `${numero(filas.length)} registro(s)`;
    $('crTotalCant').textContent = numero(total);
  }

  // ------------------------------------------- editar (MIGRACIÓN #64)
  // 'gestion' edita cualquier registro; 'registrar' solo los que cargó él.
  // El servidor vuelve a comprobarlo.
  function puedeEditar(r) {
    if (r.local) return false;
    if (tienePermiso('caja_roja.gestion')) return true;
    return tienePermiso('caja_roja.registrar') && !!usuarioActual && Number(r.usuario_id) === Number(usuarioActual.id);
  }

  function textoEditado(r) {
    let cuando = '';
    try { cuando = new Date(r.editado_en).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }); } catch (e) { cuando = r.editado_en; }
    return `Editado por ${r.editado_por_nombre || '—'} el ${cuando}`;
  }

  let edicionId = null;
  let edicionRef = null;

  function elegirRefEdicion(ref) {
    edicionRef = ref;
    $('crEdRefSel').innerHTML = `${esc(ref.ref)}<small>${esc(ref.desc || '')}</small>`;
    $('crEdBuscar').value = '';
    $('crEdLista').innerHTML = '';
  }

  function buscarEnEdicion() {
    const q = $('crEdBuscar').value.trim().toUpperCase().replace(/\s+/g, '');
    if (q.length < 2) { $('crEdLista').innerHTML = q ? '<div class="cr-ed-nota">Escribe al menos 2 caracteres.</div>' : ''; return; }
    const hallados = items.filter(it => it.ref.replace(/\s+/g, '').includes(q)).slice(0, 30);
    $('crEdLista').innerHTML = hallados.length
      ? hallados.map(it => `<button type="button" class="cr-ed-opcion" data-ref="${esc(it.ref)}">${esc(it.ref)}<small>${esc(it.desc || '')}</small></button>`).join('')
      : '<div class="cr-ed-nota">No hay referencias del maestro con ese número.</div>';
  }

  function abrirEdicion(id) {
    const r = registrosServidor.find(x => String(x.id) === String(id));
    if (!r || !puedeEditar(r)) return;
    edicionId = r.id;
    $('crEdInfo').textContent = `Registrado por ${r.usuario_nombre || '—'} el ${fechaCorta(r.fecha)}${r.hora_registro ? ' a las ' + r.hora_registro.slice(0, 5) : ''}`
      + (r.editado_en ? ` · ${textoEditado(r)}` : '');
    $('crEdFecha').value = r.fecha;
    const areaEd = $('crEdArea');
    if (![...areaEd.options].some(o => o.value === r.area)) {
      const op = document.createElement('option');
      op.value = r.area; op.textContent = r.area;
      areaEd.appendChild(op);
    }
    areaEd.value = r.area;
    elegirRefEdicion({ ref: r.referencia, id: r.f120_id, desc: r.descripcion });
    $('crEdCantidad').value = r.cantidad;
    $('crEdLote').value = r.lote || '';
    $('crEdError').textContent = '';
    $('crEdGuardar').disabled = false;
    $('crModalEditar').style.display = 'flex';
    setTimeout(() => $('crEdCantidad').focus(), 30);
  }

  function cerrarEdicion() {
    $('crModalEditar').style.display = 'none';
    edicionId = null;
    edicionRef = null;
  }

  async function guardarEdicion() {
    if (edicionId == null) return;
    const err = $('crEdError');
    err.textContent = '';
    const fecha = $('crEdFecha').value;
    const area = $('crEdArea').value;
    const cantidad = Number($('crEdCantidad').value);
    const lote = $('crEdLote').value.trim().toUpperCase();
    if (!fecha) { err.textContent = 'Elige la fecha.'; $('crEdFecha').focus(); return; }
    if (!area) { err.textContent = 'Elige el área.'; $('crEdArea').focus(); return; }
    if (!edicionRef) { err.textContent = 'Elige la referencia.'; $('crEdBuscar').focus(); return; }
    if (!Number.isInteger(cantidad) || cantidad < 1) { err.textContent = 'Escribe una cantidad entera mayor que 0.'; $('crEdCantidad').focus(); return; }
    if (!confirmarCantidad(cantidad, edicionRef.ref)) { $('crEdCantidad').focus(); $('crEdCantidad').select(); return; }
    $('crEdGuardar').disabled = true;
    try {
      const { res, data } = await api('/api/caja-roja/registros/' + encodeURIComponent(edicionId), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fecha, area, referencia: edicionRef.ref, cantidad, lote }),
      });
      if (!res.ok) { err.textContent = (data && data.error) || 'No se pudo guardar.'; return; }
      if (data.sinCambios) { cerrarEdicion(); toast('No hubo cambios.', 'ok'); return; }
      const nuevo = data.registro;
      registrosServidor = registrosServidor.map(x => (String(x.id) === String(nuevo.id) ? Object.assign({}, x, nuevo) : x));
      // Si está en "Últimos registros" de esta tablet, se actualiza también.
      const rec = recientes.find(x => x.uid === nuevo.uid);
      if (rec) {
        Object.assign(rec, { fecha: nuevo.fecha, area: nuevo.area, referencia: nuevo.referencia, descripcion: nuevo.descripcion, f120_id: nuevo.f120_id, lote: nuevo.lote, cantidad: nuevo.cantidad });
        guardar(K_RECIENTES, recientes);
        pintarRecientes();
      }
      cerrarEdicion();
      pintarTabla();
      toast(`<i class="fa-solid fa-check"></i> Registro actualizado: ${esc(nuevo.referencia)} · ${esc(textoLote(nuevo.lote, true))} · ${numero(nuevo.cantidad)} und`, 'ok');
    } catch (e) {
      marcarConexion(false);
      err.textContent = 'Sin conexión: no se puede editar ahora. Intenta cuando vuelva la conexión.';
    } finally {
      $('crEdGuardar').disabled = false;
    }
  }

  async function eliminar(id) {
    const r = registrosServidor.find(x => String(x.id) === String(id));
    if (!r) return;
    if (!confirm(`¿Eliminar el registro de ${r.referencia}, ${textoLote(r.lote)} (${r.cantidad} und)?`)) return;
    try {
      const { res, data } = await api('/api/caja-roja/registros/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!res.ok) { toast(esc((data && data.error) || 'No se pudo eliminar'), 'error'); return; }
      registrosServidor = registrosServidor.filter(x => String(x.id) !== String(id));
      pintarTabla();
      toast('<i class="fa-solid fa-trash"></i> Registro eliminado', 'ok');
    } catch (e) {
      marcarConexion(false);
      toast('Sin conexión: no se puede eliminar ahora.', 'error');
    }
  }

  function exportarCsv() {
    const filas = filasVisibles().filter(r => !r.local);
    if (!filas.length) { toast('No hay registros enviados para exportar.', 'error'); return; }
    const campo = (v) => {
      const s = String(v == null ? '' : v);
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lineas = [['fecha', 'hora_registro', 'area', 'nombre', 'f120_id', 'f120_referencia', 'f120_descripcion', 'lote', 'cantidad'].join(';')];
    for (const r of filas) {
      lineas.push([r.fecha, r.hora_registro, r.area, r.usuario_nombre, r.f120_id, r.referencia, r.descripcion, r.lote, r.cantidad].map(campo).join(';'));
    }
    const blob = new Blob(['﻿' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `caja_roja_${$('crDesde').value || 'inicio'}_${$('crHasta').value || hoy()}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // 30/11/2026: se quitó subirMaestro(): las referencias se cargan en Gestión -> Referencias.


  // ------------------------------------------------------ reporte semanal
  // Semana de lunes a domingo. Los datos los calcula el servidor
  // (/api/caja-roja/resumen); sin conexión el reporte no se puede armar.
  const DIAS_CORTOS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const TOP_INICIAL = 15;
  let repLunes = null;
  let repDatos = null;
  let repVerTodas = false;
  let repPeticion = 0;

  function lunesDe(fecha) {
    const d = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }
  function sumarDias(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
  function textoDia(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  // Número de semana ISO (la que usa normalmente producción).
  function semanaIso(d) {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
    const inicio = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((t - inicio) / 86400000 + 1) / 7);
  }
  function textoRango(ini, fin) {
    if (ini.getMonth() === fin.getMonth()) return `${ini.getDate()} al ${fin.getDate()} de ${MESES[fin.getMonth()]} de ${fin.getFullYear()}`;
    if (ini.getFullYear() === fin.getFullYear()) return `${ini.getDate()} de ${MESES[ini.getMonth()]} al ${fin.getDate()} de ${MESES[fin.getMonth()]} de ${fin.getFullYear()}`;
    return `${ini.getDate()} de ${MESES[ini.getMonth()]} de ${ini.getFullYear()} al ${fin.getDate()} de ${MESES[fin.getMonth()]} de ${fin.getFullYear()}`;
  }
  function porcentaje(parte, total) {
    if (!total) return '0 %';
    const v = (parte / total) * 100;
    return (v < 10 ? v.toFixed(1) : Math.round(v)).toString().replace('.', ',') + ' %';
  }

  // 27/11/2026: variación contra la semana anterior como píldora con flecha.
  // Subir es desfavorable (rojo), bajar es mejora (verde); la flecha y el
  // signo la distinguen también sin color.
  function variacionHtml(actual, anterior, unidad) {
    actual = Number(actual) || 0; anterior = Number(anterior) || 0;
    if (!actual && !anterior) return '<span class="cr-var cr-var-igual">—</span>';
    if (!anterior) return '<span class="cr-var cr-var-sube" title="La semana anterior no tuvo registros">Nueva</span>';
    const dif = actual - anterior;
    if (!dif) return '<span class="cr-var cr-var-igual"><i class="fa-solid fa-equals"></i> Igual</span>';
    const sube = dif > 0;
    return `<span class="cr-var ${sube ? 'cr-var-sube' : 'cr-var-baja'}" title="${sube ? '+' : '-'}${numero(Math.abs(dif))} ${unidad || 'piezas'} frente a la semana anterior (${numero(anterior)})"><i class="fa-solid fa-arrow-${sube ? 'up' : 'down'}"></i> ${porcentaje(Math.abs(dif), anterior)}</span>`;
  }

  function moverSemana(n) {
    repLunes = sumarDias(repLunes, 7 * n);
    cargarReporte();
  }

  function pintarEncabezadoSemana() {
    const fin = sumarDias(repLunes, 6);
    const esActual = textoDia(repLunes) === textoDia(lunesDe(new Date()));
    $('crSemTitulo').textContent = `Semana ${semanaIso(repLunes)}${esActual ? ' · esta semana' : ''}`;
    $('crSemRango').textContent = textoRango(repLunes, fin);
    $('crSemSiguiente').disabled = esActual;
    $('crSemActual').style.display = esActual ? 'none' : '';
    const ahora = new Date();
    $('crRepImpresionSub').textContent = `Semana ${semanaIso(repLunes)} · ${textoRango(repLunes, fin)} · ${$('crRepArea').value || 'Todas las áreas'} · Generado el ${fechaCorta(textoDia(ahora))} ${horaActual().slice(0, 5)}${usuarioActual ? ' por ' + usuarioActual.nombre : ''}`;
  }

  async function cargarReporte() {
    if (!repLunes) repLunes = lunesDe(new Date());
    pintarEncabezadoSemana();
    const params = new URLSearchParams({ desde: textoDia(repLunes), hasta: textoDia(sumarDias(repLunes, 6)) });
    if ($('crRepArea').value) params.set('area', $('crRepArea').value);
    const peticion = ++repPeticion;
    $('crReporte').classList.add('cargando');
    try {
      const { res, data } = await api('/api/caja-roja/resumen?' + params.toString());
      if (peticion !== repPeticion) return; // ya se pidió otra semana
      marcarConexion(true);
      if (res.status === 401) { marcarSesionVencida(); return; }
      if (!res.ok || !data) { toast(esc((data && data.error) || 'No se pudo armar el reporte'), 'error'); return; }
      repDatos = data;
      repVerTodas = false;
      pintarReporte();
    } catch (e) {
      if (peticion !== repPeticion) return;
      marcarConexion(false);
      toast('<i class="fa-solid fa-wifi"></i> Sin conexión: el reporte necesita el servidor.', 'error');
    } finally {
      if (peticion === repPeticion) $('crReporte').classList.remove('cargando');
    }
  }

  function pintarReporte() {
    const d = repDatos;
    const t = d.totales;
    $('crKpiPiezas').textContent = numero(t.piezas);
    const ant = d.anterior ? d.anterior.piezas : 0;
    let comp = '';
    if (!ant && !t.piezas) comp = 'Sin registros esta semana ni la anterior';
    else if (!ant) comp = 'La semana anterior no hubo registros';
    else {
      const dif = t.piezas - ant;
      const icono = dif > 0 ? 'fa-arrow-up' : dif < 0 ? 'fa-arrow-down' : 'fa-equals';
      const palabra = dif > 0 ? 'más' : dif < 0 ? 'menos' : 'igual';
      comp = dif === 0
        ? `<i class="fa-solid ${icono}"></i> Igual que la semana anterior (${numero(ant)})`
        : `<i class="fa-solid ${icono}"></i> ${porcentaje(Math.abs(dif), ant)} ${palabra} que la semana anterior (${numero(ant)})`;
    }
    // 27/11/2026: la comparación va como píldora (sube en rojo, baja en verde).
    if (ant && t.piezas) comp = `${variacionHtml(t.piezas, ant)} vs. semana anterior (${numero(ant)})`;
    $('crKpiComparacion').innerHTML = comp;
    const prom = d.promedioAnterior;
    $('crKpiPromedio').textContent = prom
      ? `Promedio de ${prom.semanas === 1 ? 'la semana anterior' : `las ${prom.semanas} semanas anteriores`}: ${numero(prom.piezas)}`
      : '';
    const antReg = d.anterior ? d.anterior.registros : 0;
    const antRefs = d.anterior ? d.anterior.referencias : 0;
    $('crKpiRegistrosVar').innerHTML = antReg ? `${variacionHtml(t.registros, antReg, 'registros')} vs. sem. ant. (${numero(antReg)})` : '';
    $('crKpiRefsVar').innerHTML = antRefs ? `${variacionHtml(t.referencias, antRefs, 'referencias')} vs. sem. ant. (${numero(antRefs)})` : '';
    $('crKpiRegistros').textContent = numero(t.registros);
    $('crKpiLotes').textContent = t.lotes === 1 ? '1 lote' : `${numero(t.lotes)} lotes`;
    $('crKpiRefs').textContent = numero(t.referencias);
    const top = d.porReferencia[0];
    $('crKpiTopRef').textContent = top ? `La que más: ${top.referencia} (${numero(top.piezas)})` : '';
    const fab = [...d.porArea].sort((a, b) => b.piezas - a.piezas)[0];
    $('crKpiFabrica').textContent = fab ? fab.area : '—';
    $('crKpiFabricaSub').textContent = fab ? `${numero(fab.piezas)} piezas · ${porcentaje(fab.piezas, t.piezas)} del total` : '';

    pintarTendencia();
    pintarHallazgos();
    pintarGraficaDias();
    pintarGraficaFabricas();
    pintarTopReferencias();
    pintarMatriz();
  }

  // Tendencia de 8 semanas (la del reporte es la última). Tocar una barra
  // abre esa semana. La línea roja punteada es el promedio de las semanas
  // anteriores que tuvieron registros (utils/cajaRojaHallazgos.js).
  const ALTO_TENDENCIA = 150;
  function pintarTendencia() {
    const ten = repDatos.tendencia;
    const prom = repDatos.promedioAnterior;
    if (!Array.isArray(ten) || !ten.length) {
      $('crTendLeyenda').innerHTML = '';
      $('crGrafTendencia').innerHTML = '<div class="cr-lista-vacia">No hay datos de tendencia.</div>';
      return;
    }
    const n = ten.length;
    const max = Math.max(1, ...ten.map(s => s.piezas), prom ? prom.piezas : 0) * 1.12;
    $('crTendLeyenda').innerHTML = '<span><i class="cr-ley cr-ley-actual"></i>Semana del reporte</span><span><i class="cr-ley cr-ley-ant"></i>Semana anterior</span>'
      + (prom ? `<span><i class="cr-ley cr-ley-prom"></i>Promedio ${prom.semanas === 1 ? 'semana anterior' : `${prom.semanas} semanas anteriores`}: <strong>${numero(prom.piezas)}</strong></span>` : '');
    const linea = prom ? `<div class="cr-tend-prom" style="bottom:${((prom.piezas / max) * ALTO_TENDENCIA).toFixed(1)}px"></div>` : '';
    const columnas = ten.map((s, i) => {
      const clase = i === n - 1 ? ' actual' : i === n - 2 ? ' anterior' : '';
      const alto = s.piezas ? Math.max(2, (s.piezas / max) * ALTO_TENDENCIA) : 0;
      const texto = `Semana ${s.semana}, ${fechaCorta(s.desde)} al ${fechaCorta(s.hasta)}: ${numero(s.piezas)} piezas`;
      return `<button type="button" class="cr-tend-col${clase}" data-desde="${esc(s.desde)}" title="${texto}" aria-label="${texto}">
        <span class="cr-tend-valor">${s.piezas ? numero(s.piezas) : '—'}</span>
        <span class="cr-tend-barra" style="height:${alto.toFixed(1)}px"></span>
      </button>`;
    }).join('');
    const eje = ten.map((s, i) => `<span class="${i === n - 1 ? 'actual' : ''}"><strong>S${s.semana}</strong>${esc(s.desde.slice(8, 10))}/${esc(s.desde.slice(5, 7))}</span>`).join('');
    $('crGrafTendencia').innerHTML = `<div class="cr-tend-area">${linea}${columnas}</div><div class="cr-tend-eje">${eje}</div>`;
  }

  function pintarHallazgos() {
    const lista = Array.isArray(repDatos.hallazgos) ? repDatos.hallazgos : [];
    const ETIQUETAS = { alerta: 'Alerta', mejora: 'Mejora', dato: 'Dato' };
    $('crHallazgos').innerHTML = lista.length
      ? lista.map(h => {
        const tipo = ETIQUETAS[h.tipo] ? h.tipo : 'dato';
        return `<li><span class="cr-tag cr-tag-${tipo}">${ETIQUETAS[tipo]}</span><span>${esc(h.texto)}</span></li>`;
      }).join('')
      : '<li class="cr-lista-vacia">Sin datos para comparar.</li>';
  }

  function diasSemana() {
    return Array.from({ length: 7 }, (_, i) => sumarDias(repLunes, i));
  }

  function pintarGraficaDias() {
    const totales = {};
    for (const r of repDatos.porFechaArea) totales[r.fecha] = (totales[r.fecha] || 0) + r.piezas;
    const dias = diasSemana();
    const max = Math.max(1, ...dias.map(dd => totales[textoDia(dd)] || 0));
    $('crGrafDias').innerHTML = dias.map((dd, i) => {
      const v = totales[textoDia(dd)] || 0;
      const alto = v ? Math.max(2, Math.round((v / max) * 100)) : 0;
      return `<div class="cr-bv" title="${DIAS_CORTOS[i]} ${dd.getDate()}: ${numero(v)} piezas">
        <span class="cr-bv-valor">${v ? numero(v) : ''}</span>
        <div class="cr-bv-pista"><div class="cr-bv-barra" style="height:${alto}%"></div></div>
        <span class="cr-bv-dia">${DIAS_CORTOS[i]} ${dd.getDate()}</span>
      </div>`;
    }).join('');
  }

  // ?reas del reporte: si hay una elegida, solo esa; si no, las que tienen
  // registros esta semana o la anterior (el cat?logo tiene muchas m?s ?reas
  // que las que se usan en una semana y no conviene llenar la gr?fica de ceros).
  function areasDelReporte() {
    const area = $('crRepArea').value;
    if (area) return [area];
    const nombres = new Set();
    for (const f of (repDatos.porArea || [])) nombres.add(f.area);
    for (const f of ((repDatos.anterior && repDatos.anterior.porArea) || [])) nombres.add(f.area);
    const orden = areas.todas || [];
    return [...nombres].sort((a, b) => {
      const ia = orden.indexOf(a), ib = orden.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'es');
    });
  }

  function pintarGraficaFabricas() {
    const lista = areasDelReporte().map(f => {
      const fila = repDatos.porArea.find(r => r.area === f);
      return { area: f, piezas: fila ? fila.piezas : 0, registros: fila ? fila.registros : 0 };
    });
    if (!lista.length) {
      $('crGrafFabricas').innerHTML = '<div class="cr-lista-vacia">No hay registros por ?rea en esta semana ni la anterior.</div>';
      return;
    }
    const max = Math.max(1, ...lista.map(f => f.piezas));
    const total = repDatos.totales.piezas;
    const antArea = {};
    ((repDatos.anterior && repDatos.anterior.porArea) || []).forEach(r => { antArea[r.area] = r.piezas; });
    $('crGrafFabricas').innerHTML = lista.map(f => `
      <div class="cr-bh" title="${esc(f.area)}: ${numero(f.piezas)} piezas en ${numero(f.registros)} registro(s) · semana anterior: ${numero(antArea[f.area] || 0)}">
        <span class="cr-bh-nombre">${esc(f.area)}</span>
        <div class="cr-bh-pista"><div class="cr-bh-barra" style="width:${f.piezas ? Math.max(1, (f.piezas / max) * 100) : 0}%"></div></div>
        <span class="cr-bh-valor">${numero(f.piezas)}<small>${porcentaje(f.piezas, total)}</small></span>
        <span class="cr-bh-var">${variacionHtml(f.piezas, antArea[f.area] || 0)}</span>
      </div>`).join('');
  }

  function pintarTopReferencias() {
    const lista = repDatos.porReferencia;
    const total = repDatos.totales.piezas;
    const visibles = repVerTodas ? lista : lista.slice(0, TOP_INICIAL);
    const max = Math.max(1, ...lista.map(r => r.piezas));
    // 27/11/2026: semana anterior, variación y % acumulado (Pareto).
    const antRef = {};
    ((repDatos.anterior && repDatos.anterior.porReferencia) || []).forEach(r => { antRef[r.referencia] = r.piezas; });
    let acumulado = 0;
    const btn = $('crRepVerTodas');
    btn.style.display = lista.length > TOP_INICIAL ? '' : 'none';
    btn.textContent = repVerTodas ? `Ver solo las ${TOP_INICIAL} primeras` : `Ver todas (${numero(lista.length)})`;
    $('crRepTopCuerpo').innerHTML = visibles.length ? visibles.map((r, i) => {
      acumulado += r.piezas;
      const ant = antRef[r.referencia] || 0;
      return `
      <tr>
        <td class="num">${i + 1}</td>
        <td class="dato">${esc(r.referencia)}</td>
        <td class="desc">${esc(r.descripcion)}</td>
        <td class="cr-col-barra"><div class="cr-celda-barra"><div class="cr-celda-barra-pista"><div style="width:${Math.max(1, (r.piezas / max) * 100)}%"></div></div><span>${numero(r.piezas)}</span></div></td>
        <td class="num${ant ? '' : ' cero'}">${ant ? numero(ant) : '—'}</td>
        <td class="num">${variacionHtml(r.piezas, ant)}</td>
        <td class="num">${porcentaje(r.piezas, total)}</td>
        <td class="num">${porcentaje(acumulado, total)}</td>
        <td class="num">${numero(r.registros)}</td>
        <td class="num">${numero(r.lotes)}</td>
      </tr>`;
    }).join('')
      : '<tr><td colspan="10" class="cr-cargando">No hubo registros en esta semana.</td></tr>';
  }

  function pintarMatriz() {
    const columnas = areasDelReporte();
    if (!columnas.length) {
      $('crRepMatrizCabeza').innerHTML = '';
      $('crRepMatrizCuerpo').innerHTML = '<tr><td class="cr-cargando">No hay registros por ?rea en esta semana ni la anterior.</td></tr>';
      return;
    }
    const mapa = {};
    for (const r of repDatos.porFechaArea) mapa[r.fecha + '|' + r.area] = r.piezas;
    $('crRepMatrizCabeza').innerHTML = `<tr><th>Día</th>${columnas.map(c => `<th class="num" title="${esc(c)}">${esc(c).replace(/\//g, '/<wbr>')}</th>`).join('')}${columnas.length > 1 ? '<th class="num">Total</th>' : ''}</tr>`;
    const totCol = columnas.map(() => 0);
    // 27/11/2026: cada celda se colorea según cuántas piezas tiene (más
    // oscuro = más piezas), para ver de un vistazo dónde se concentró.
    let maxCelda = 1;
    diasSemana().forEach(dd => columnas.forEach(c => { maxCelda = Math.max(maxCelda, mapa[textoDia(dd) + '|' + c] || 0); }));
    const celda = (v) => {
      if (!v) return '<td class="num cero">—</td>';
      const t = v / maxCelda;
      return `<td class="num cr-calor${t > 0.55 ? ' fuerte' : ''}" style="background:rgba(44,67,162,${(0.08 + t * 0.82).toFixed(2)})">${numero(v)}</td>`;
    };
    const filas = diasSemana().map((dd, i) => {
      const f = textoDia(dd);
      const vals = columnas.map((c, k) => { const v = mapa[f + '|' + c] || 0; totCol[k] += v; return v; });
      const tot = vals.reduce((a, b) => a + b, 0);
      return `<tr><td>${DIAS_CORTOS[i]} ${fechaCorta(f)}</td>${vals.map(celda).join('')}${columnas.length > 1 ? `<td class="num total">${tot ? numero(tot) : '—'}</td>` : ''}</tr>`;
    });
    const granTotal = totCol.reduce((a, b) => a + b, 0);
    filas.push(`<tr class="cr-fila-total"><td>Total semana</td>${totCol.map(v => `<td class="num">${numero(v)}</td>`).join('')}${columnas.length > 1 ? `<td class="num">${numero(granTotal)}</td>` : ''}</tr>`);
    $('crRepMatrizCuerpo').innerHTML = filas.join('');
  }


  // ------------------------------------------ resumen semanal en PDF
  // Pedido por Julio (27/11/2026): en vez de una imagen, un documento con el
  // resumen de la semana y, por cada fábrica, su top 10 de referencias y los
  // días en que se cargó. Lo arma el servidor (GET /api/caja-roja/resumen-pdf,
  // ver utils/pdfCajaRoja.js), que guarda una copia en la carpeta de registros.
  // 02/12/2026: en vez del menú de compartir, el bot de la app manda el PDF
  // al WhatsApp de quien lo pide (?whatsapp=1). Si no se pudo enviar (sin
  // teléfono o bot caído), el PDF se descarga para no perderlo.
  async function compartirResumenPdf() {
    if (!repLunes) return;
    const btn = $('crBtnResumenPdf');
    const htmlBtn = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generando…';
    try {
      const desde = textoDia(repLunes), hasta = textoDia(sumarDias(repLunes, 6));
      const res = await fetch(`/api/caja-roja/resumen-pdf?desde=${desde}&hasta=${hasta}&whatsapp=1`, { headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store' });
      marcarConexion(true);
      if (res.status === 401) { marcarSesionVencida(); return; }
      if (!res.ok) {
        let msg = 'No se pudo generar el PDF';
        try { msg = (await res.json()).error || msg; } catch (e) { /* sin JSON */ }
        toast(esc(msg), 'error');
        return;
      }
      const blob = await res.blob();
      const guardadoComo = res.headers.get('X-Archivo-Guardado');
      const errorGuardado = res.headers.get('X-Error-Guardado');
      const wa = res.headers.get('X-Whatsapp');
      const waOk = wa === 'ok';
      const partes = [];
      if (guardadoComo) partes.push(`<i class="fa-solid fa-folder-open"></i> Guardado en la carpeta de registros: ${esc(decodeURIComponent(guardadoComo))}`);
      else if (errorGuardado) partes.push(`<i class="fa-solid fa-triangle-exclamation"></i> ${esc(decodeURIComponent(errorGuardado))}`);
      if (waOk) partes.push('<i class="fa-brands fa-whatsapp"></i> El resumen se envía a tu WhatsApp.');
      else {
        partes.push(`<i class="fa-brands fa-whatsapp"></i> No se envió a WhatsApp: ${esc(decodeURIComponent(wa || 'sin respuesta del servidor'))} El PDF se descargó.`);
        descargarArchivo(blob, `caja_roja_resumen_semana_${semanaIso(repLunes)}_${repLunes.getFullYear()}.pdf`);
      }
      toast(partes.join('<br>'), waOk && !errorGuardado ? 'ok' : 'error');
    } catch (e) {
      marcarConexion(false);
      toast('Sin conexión: el resumen en PDF necesita el servidor.', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = htmlBtn;
    }
  }

  function descargarArchivo(blob, nombre) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ------------------------------------------------------------- pestañas
  function cambiarPestana(tab) {
    document.querySelectorAll('.cr-tabs .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    $('crPanelCargar').style.display = tab === 'cargar' ? '' : 'none';
    $('crPanelConsultar').style.display = tab === 'consultar' ? '' : 'none';
    $('crPanelReporte').style.display = tab === 'reporte' ? '' : 'none';
    if (tab === 'consultar') consultar();
    if (tab === 'reporte') cargarReporte();
  }

  // -------------------------------------------------------------- eventos
  function enlazarEventos() {
    $('crBuscar').addEventListener('input', () => { seleccion = {}; buscar(); });
    $('crLimpiar').addEventListener('click', limpiarBusqueda);
    $('crPasos').addEventListener('click', (e) => {
      const b = e.target.closest('.cr-opcion');
      if (!b) return;
      const clave = b.dataset.clave;
      const idx = PASOS.findIndex(p => p.clave === clave);
      // Cambiar un paso borra lo elegido en los siguientes.
      PASOS.slice(idx).forEach(p => delete seleccion[p.clave]);
      seleccion[clave] = b.dataset.valor;
      buscar();
    });
    $('crLista').addEventListener('click', (e) => {
      const b = e.target.closest('.cr-item');
      if (!b) return;
      const it = items.find(x => x.ref === b.dataset.ref);
      if (!it) return;
      seleccion = { tipo: it.tipo, modelo: it.modelo, color: it.color, voltaje: it.voltaje };
      buscar();
    });
    $('crBtnRegistrar').addEventListener('click', registrar);
    // 26/11/2026 (pedido por Julio): orden Cantidad -> Lote -> Registrar.
    $('crCantidad').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('crLote').focus(); } });
    $('crLote').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); registrar(); } });
    $('crArea').addEventListener('change', () => guardar(K_AREA, $('crArea').value));
    $('crBtnEnviarAhora').addEventListener('click', () => enviarPendientes());
    $('crRecientes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-descartar]');
      if (b) descartarRechazado(b.dataset.descartar);
    });

    document.querySelectorAll('.cr-tabs .tab-btn').forEach(b => b.addEventListener('click', () => cambiarPestana(b.dataset.tab)));
    $('crBtnConsultar').addEventListener('click', consultar);
    $('crFiltroTexto').addEventListener('input', filtrarTextoConEspera);
    $('crBtnExportar').addEventListener('click', exportarCsv);
    $('crTablaCuerpo').addEventListener('click', (e) => {
      const b = e.target.closest('[data-eliminar]');
      if (b) eliminar(b.dataset.eliminar);
      const ed = e.target.closest('[data-editar]');
      if (ed) abrirEdicion(ed.dataset.editar);
      const tag = e.target.closest('[data-editado]');
      if (tag) {
        const r = registrosServidor.find(x => String(x.id) === String(tag.dataset.editado));
        if (r) toast(`<i class="fa-solid fa-pen"></i> ${esc(textoEditado(r))}`, 'ok');
      }
    });
    $('crEdCerrar').addEventListener('click', cerrarEdicion);
    $('crEdCancelar').addEventListener('click', cerrarEdicion);
    $('crEdGuardar').addEventListener('click', guardarEdicion);
    $('crModalEditar').addEventListener('click', (e) => { if (e.target === $('crModalEditar')) cerrarEdicion(); });
    $('crEdBuscar').addEventListener('input', buscarEnEdicion);
    $('crEdLista').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ref]');
      if (!b) return;
      const it = items.find(x => x.ref === b.dataset.ref);
      if (it) elegirRefEdicion({ ref: it.ref, id: it.id, desc: it.desc });
    });
    $('crEdCantidad').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('crEdLote').focus(); } });
    $('crEdLote').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); guardarEdicion(); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('crModalEditar').style.display !== 'none') cerrarEdicion(); });
    $('crSemAnterior').addEventListener('click', () => moverSemana(-1));
    $('crSemSiguiente').addEventListener('click', () => moverSemana(1));
    $('crSemActual').addEventListener('click', () => { repLunes = lunesDe(new Date()); cargarReporte(); });
    $('crRepArea').addEventListener('change', cargarReporte);
    // Tocar una semana de la tendencia abre esa semana.
    $('crGrafTendencia').addEventListener('click', (e) => {
      const b = e.target.closest('.cr-tend-col');
      if (!b || !b.dataset.desde) return;
      const [a, m, d] = b.dataset.desde.split('-').map(Number);
      repLunes = lunesDe(new Date(a, m - 1, d));
      cargarReporte();
    });
    $('crBtnImprimir').addEventListener('click', () => window.print());
    $('crBtnResumenPdf').addEventListener('click', compartirResumenPdf);
    $('crRepVerTodas').addEventListener('click', () => { repVerTodas = !repVerTodas; pintarTopReferencias(); });

    window.addEventListener('online', () => { marcarConexion(true); enviarPendientes(); actualizarMaestro(); actualizarAreas(); });
    window.addEventListener('offline', () => marcarConexion(false));
    // Sin red y sin copia guardada de la página, recargar o salir deja la
    // tablet sin poder volver a abrir Caja roja hasta que vuelva la señal:
    // el navegador pide confirmación antes. Con la copia guardada (service
    // worker activo) recargar es seguro y no se pregunta nada.
    window.addEventListener('beforeunload', (e) => {
      if (window.SalidaSegura && window.SalidaSegura.omitirAvisoNavegador()) return;
      if (saliendo) return;
      const sinRed = !navigator.onLine || !enLinea;
      const paginaGuardada = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
      if (sinRed && !paginaGuardada) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    setInterval(() => { if (pendientes.some(p => p.estado === 'pendiente')) enviarPendientes(); }, 20000);
  }

  // -------------------------------------------------------------- arranque
  function iniciar() {
    $('crNombre').textContent = usuarioActual ? usuarioActual.nombre : '—';
    $('crFecha').value = hoy();
    $('crDesde').value = hoy();
    $('crHasta').value = hoy();
    const cacheAreas = leerAreasCache();
    if (cacheAreas) areas = cacheAreas;
    aplicarAreas();

    const puedeRegistrar = tienePermiso('caja_roja.registrar');
    $('crTabCargar').style.display = puedeRegistrar ? '' : 'none';
    $('crMaestroGestion').style.display = tienePermiso('caja_roja.gestion') ? 'flex' : 'none';
    // El reporte muestra lo de todas las personas: solo con ver/gestión.
    $('crTabReporte').style.display = (tienePermiso('caja_roja.ver') || tienePermiso('caja_roja.gestion')) ? '' : 'none';
    repLunes = lunesDe(new Date());

    const cache = leer(K_MAESTRO, null);
    if (cache && Array.isArray(cache.items)) {
      maestroVersion = cache.actualizado;
      cargarItems(cache.items);
      mostrarInfoMaestro(cache.actualizado, cache.total);
    } else {
      cargarItems([]);
    }
    pendientes = leer(K_PENDIENTES, []);
    recientes = leer(K_RECIENTES, []);
    // 25/11/2026: el lote dejó de ser obligatorio. Los registros que el
    // servidor rechazó antes por "El lote es obligatorio" vuelven a quedar
    // por enviar (el servidor ignora los que ya tenga, por su uid).
    let reenviar = 0;
    for (const p of pendientes) {
      if (p.estado === 'rechazado' && p.error === 'El lote es obligatorio') {
        p.estado = 'pendiente'; delete p.error; reenviar++;
        const rec = recientes.find(x => x.uid === p.uid);
        if (rec) { rec.estado = 'pendiente'; delete rec.error; }
      }
    }
    if (reenviar) { guardar(K_PENDIENTES, pendientes); guardar(K_RECIENTES, recientes); }

    enlazarEventos();
    pintarRecientes();
    buscar();
    marcarConexion(enLinea);
    cambiarPestana(puedeRegistrar ? 'cargar' : 'consultar');
    actualizarAreas();
    actualizarMaestro();
    enviarPendientes();
    if (puedeRegistrar) $('crBuscar').focus();
  }

  // ------------------------------------------------------------ sesión
  const PERMISOS_MODULO = ['caja_roja.registrar', 'caja_roja.ver', 'caja_roja.gestion'];

  async function comprobarSesion() {
    let res, data;
    try {
      res = await fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + token } });
      data = await res.json();
    } catch (e) {
      // Sin red justo al abrir: si esta tablet ya había entrado antes con
      // este mismo token, se sigue con lo guardado para poder registrar.
      const guardado = leer(K_USUARIO, null);
      if (guardado && guardado.token === token) {
        usuarioActual = guardado.usuario;
        permisosUsuario = guardado.permisos || [];
        enLinea = false;
        return true;
      }
      return false;
    }
    if (!(res.ok && data)) {
      localStorage.removeItem('token');
      token = null;
      return false;
    }
    usuarioActual = { id: data.id, nombre: data.usuario, rol: data.rol };
    await cargarPermisosDelUsuario();
    guardar(K_USUARIO, { token, usuario: usuarioActual, permisos: permisosUsuario });
    return true;
  }

  async function init() {
    token = localStorage.getItem('token');
    if (!token) { $('loginOverlay').style.display = 'flex'; return; }
    const ok = await comprobarSesion();
    if (!ok) { $('loginOverlay').style.display = 'flex'; return; }
    if (!PERMISOS_MODULO.some(p => tienePermiso(p))) {
      alert('No tienes permiso para acceder al módulo Caja roja.');
      location.href = 'index.html';
      return;
    }
    $('userNameDisplay').textContent = `${usuarioActual.nombre} (${usuarioActual.rol || 'Usuario'})`;
    const btnVolver = $('btnVolverPortal');
    if (btnVolver) btnVolver.style.display = tienePermiso('portal.volver') ? 'inline-flex' : 'none';
    $('loginOverlay').style.display = 'none';
    $('appHeader').style.display = 'flex';
    $('appMain').style.display = 'block';
    iniciar();
  }

  window.doLogout = async function () {
    const nPend = pendientes.filter(p => p.estado === 'pendiente').length;
    if (nPend && !confirm(`Hay ${nPend} registro(s) sin enviar. Quedan guardados en esta tablet y se enviarán cuando alguien vuelva a entrar a Caja roja. ¿Cerrar sesión?`)) return;
    try { await fetch('/api/logout', { method: 'POST', headers: { 'Authorization': 'Bearer ' + token } }); } catch (e) { /* sin red */ }
    localStorage.removeItem('token');
    token = null;
    saliendo = true;
    location.reload();
  };

  // Copia de la página en la tablet para abrir sin señal. El navegador solo
  // lo permite en https:// (isSecureContext); en http:// no hace nada y todo
  // sigue como antes. El alcance './caja_roja' hace que solo afecte a esta
  // página: los demás módulos no se enteran.
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw-caja-roja.js', { scope: './caja_roja' })
        .catch((e) => console.warn('Caja roja: no se pudo guardar la página para uso sin señal:', e.message));
    });
  }

  // doLogin viene de js/comun.js (al iniciar sesión siempre se vuelve al portal).
  document.addEventListener('DOMContentLoaded', () => {
    $('loginPass').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginUser').addEventListener('keypress', (e) => { if (e.key === 'Enter') doLogin(); });
    init();
  });
})();
