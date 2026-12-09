// ========================================================================
// Muestreos ISO 2859-1 — namespace principal (navegación dentro de la
// página, sin cambiar la URL, igual que hacía la app independiente
// original). Todo queda bajo "Iso2859App"/"Iso2859*" en vez de nombres
// globales sueltos (antes era `app`, `dashboard`, `lote`, etc. directamente
// en window) para no chocar con nada de las demás páginas de este sistema.
// ========================================================================
// Pequeño helper para no repetir el header de autorización en cada fetch
// de los archivos de este módulo (a diferencia de la app original, aquí
// todas las rutas exigen sesión iniciada).
function isoFetch(url, opciones = {}) {
  const headers = Object.assign({ 'Authorization': 'Bearer ' + token }, opciones.headers || {});
  return fetch(url, Object.assign({}, opciones, { headers }));
}
function isoFetchJSON(url, opciones = {}) {
  const headers = Object.assign({ 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }, opciones.headers || {});
  return fetch(url, Object.assign({}, opciones, { headers }));
}

// MIGRACIÓN #59: un solo tipo de muestreo (Auditoría Final) y sin origen.
// En la base de datos los lotes nuevos quedan con modulo 'Produccion'; si es
// de proveedor, se anota en la observación.

// Lo último que eligió el inspector (área, máquina) se
// recuerda en este equipo para no volver a escribirlo en cada muestreo.
const IsoRecordar = {
  clave: 'iso2859.ultimo',
  leer() {
    try { return JSON.parse(localStorage.getItem(this.clave) || '{}') || {}; } catch (e) { return {}; }
  },
  guardar(cambios) {
    try { localStorage.setItem(this.clave, JSON.stringify(Object.assign(this.leer(), cambios))); } catch (e) { /* sin almacenamiento: no pasa nada */ }
  },
};

// Imagen para compartir un muestreo (PNG que arma el servidor, ver
// utils/imagenMuestreoIso.js). Se pide con el token y se maneja como blob.
// "Enviar a mi WhatsApp" (02/12/2026) la manda con el bot de la app al
// teléfono del usuario; "Descargar" la baja al equipo.
const IsoImagen = {
  async obtener(idMuestreo) {
    const res = await isoFetch(`/api/iso2859/reportes/imagen/${encodeURIComponent(idMuestreo)}`);
    if (!res.ok) throw new Error('No se pudo generar la imagen');
    const blob = await res.blob();
    return { id: idMuestreo, blob, url: URL.createObjectURL(blob), nombre: `muestreo_${idMuestreo}.png` };
  },
  descargar(img) {
    const a = document.createElement('a');
    a.href = img.url;
    a.download = img.nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },
  // 02/12/2026: "Compartir" se cambió por "Enviar a mi WhatsApp": el bot de
  // la app manda la imagen al teléfono del usuario (Gestión -> Usuarios).
  async enviarWhatsapp(img, boton) {
    const antes = boton ? boton.innerHTML : '';
    if (boton) { boton.disabled = true; boton.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Enviando...'; }
    try {
      const res = await isoFetchJSON(`/api/iso2859/muestreos/${encodeURIComponent(img.id)}/whatsapp`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      alert(res.ok ? 'Imagen enviada a tu WhatsApp.' : (data.error || 'No se pudo enviar por WhatsApp'));
    } catch (e) {
      alert('No se pudo enviar por WhatsApp (revisa tu conexión).');
    } finally {
      if (boton && boton.isConnected) { boton.disabled = false; boton.innerHTML = antes; }
    }
  },
  // Estado del envío automático al guardar ({ programado } o { programado: false, motivo }).
  textoWhatsapp(w) {
    if (!w) return '';
    return w.programado ? 'La imagen se envía a tu WhatsApp.' : `No se envió a WhatsApp: ${w.motivo || ''}`;
  },
  // Botones Descargar / Enviar a mi WhatsApp sobre una imagen ya cargada.
  conectarBotones(contenedor, img) {
    const d = contenedor.querySelector('[data-img="descargar"]');
    const w = contenedor.querySelector('[data-img="whatsapp"]');
    if (d) d.addEventListener('click', () => this.descargar(img));
    if (w) w.addEventListener('click', () => this.enviarWhatsapp(img, w));
  },
  botonesHtml() {
    return `<button type="button" class="btn-secondary" data-img="descargar"><i class="fa-solid fa-download"></i> Descargar</button>
      <button type="button" class="btn-primary" data-img="whatsapp"><i class="fa-brands fa-whatsapp"></i> Enviar a mi WhatsApp</button>`;
  },
  // Estado de la copia en la carpeta de formatos (5.Formato de muestreo).
  // carpeta: { ok, ruta } o { ok: false, error } tal como lo manda el servidor.
  textoCarpeta(carpeta) {
    if (!carpeta) return '';
    return carpeta.ok
      ? `Guardada en la carpeta de formatos: ${carpeta.ruta}`
      : carpeta.error;
  },
  async reintentarCarpeta(idMuestreo) {
    const res = await isoFetchJSON(`/api/iso2859/muestreos/${encodeURIComponent(idMuestreo)}/guardar-imagen`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, ruta: data.ruta } : { ok: false, error: data.error || 'error desconocido' };
  },
  // Ventana con la imagen (desde el Historial).
  async abrirVisor(idMuestreo) {
    const capa = document.createElement('div');
    capa.className = 'hi-modal-overlay';
    capa.innerHTML = `<div class="hi-modal-panel card" style="max-width:520px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <h3 style="margin:0;"><i class="fa-solid fa-image"></i> Imagen del muestreo #${escapeHtml(String(idMuestreo))}</h3>
          <button type="button" data-img="cerrar" aria-label="Cerrar" style="background:none; border:none; font-size:1.6rem; cursor:pointer; color:#a0aec0;">&times;</button>
        </div>
        <div class="iso-img-wrap"><p style="color:#718096;">Generando imagen...</p></div>
        <div class="iso-img-botones">${this.botonesHtml()}</div>
      </div>`;
    let img = null;
    const cerrar = () => { capa.remove(); document.removeEventListener('keydown', alEscape); if (img) URL.revokeObjectURL(img.url); };
    const alEscape = (e) => { if (e.key === 'Escape') cerrar(); };
    capa.addEventListener('click', (e) => { if (e.target === capa) cerrar(); });
    capa.querySelector('[data-img="cerrar"]').addEventListener('click', cerrar);
    document.addEventListener('keydown', alEscape);
    document.body.appendChild(capa);
    try {
      img = await this.obtener(idMuestreo);
      capa.querySelector('.iso-img-wrap').innerHTML = `<img src="${img.url}" alt="Imagen del muestreo ${escapeHtml(String(idMuestreo))}">`;
      this.conectarBotones(capa, img);
    } catch (e) {
      capa.querySelector('.iso-img-wrap').innerHTML = '<p style="color:#c53030;">No se pudo generar la imagen.</p>';
    }
  },
};

const Iso2859App = {
  navigateParams: {},
  vistaActual: null,

  // 04/12/2026 (pedido por Julio): el módulo abre con cualquier permiso de
  // Muestreo, pero solo salen las pestañas que se le dieron. Se abre en la
  // primera que tenga.
  permisosVista() {
    const g = tienePermiso('iso2859.gestion');
    const p = {
      ver: g || tienePermiso('iso2859.ver'),
      crearLote: g || tienePermiso('iso2859.crear_lote'),
      muestrear: g || tienePermiso('iso2859.muestrear'),
      reportes: g || tienePermiso('iso2859.reportes'),
    };
    // El tablero es de consulta (iso2859.ver). Si la persona no tiene
    // ninguna otra pestaña (por ejemplo, solo "Cambiar el plan"), se le
    // deja el tablero para que el módulo no quede vacío.
    p.tablero = p.ver || (!p.crearLote && !p.muestrear && !p.reportes);
    return p;
  },

  primeraVista() {
    const p = this.permisosVista();
    if (p.tablero) return 'dashboard';
    if (p.crearLote || p.muestrear) return 'nuevo-muestreo';
    return 'reportes';
  },

  iniciar() {
    this.renderSubnav();
    this.navigate(this.primeraVista());
  },

  renderSubnav() {
    const p = this.permisosVista();
    const puedeVer = p.ver;
    const puedeCrearLote = p.crearLote;
    const puedeMuestrear = p.muestrear;
    const puedeReportes = p.reportes;

    const links = document.getElementById('isoSubnavLinks');
    let html = p.tablero ? `<button data-vista="dashboard" onclick="Iso2859App.navigate('dashboard')"><i class="fa-solid fa-chart-line"></i> Dashboard</button>` : '';
    if (puedeMuestrear || puedeCrearLote) {
      html += `<button data-vista="nuevo-muestreo" onclick="Iso2859App.navigate('nuevo-muestreo')"><i class="fa-solid fa-plus"></i> Nuevo muestreo</button>`;
    }
    if (puedeVer) html += `<button data-vista="historial" onclick="Iso2859App.navigate('historial')"><i class="fa-solid fa-table-list"></i> Historial</button>`;
    if (puedeReportes) html += `<button data-vista="reportes" onclick="Iso2859App.navigate('reportes')"><i class="fa-solid fa-file-pdf"></i> Reportes</button>`;
    links.innerHTML = html;
  },

  marcarActivo(vista) {
    const activa = vista === 'muestreo' ? 'nuevo-muestreo' : vista;
    document.querySelectorAll('#isoSubnavLinks button[data-vista]').forEach(b => {
      b.classList.toggle('activo', b.dataset.vista === activa);
    });
  },

  // Después de guardar un muestreo se vuelve directo al formulario (con lo
  // último recordado) para encadenar el siguiente sin pasos de más.
  terminarMuestreo() {
    this.navigate('nuevo-muestreo');
  },

  navigate(vista, params = {}) {
    // Si otra pantalla manda al tablero a alguien que no lo tiene, va a su
    // primera pestaña permitida.
    if (vista === 'dashboard' && !this.permisosVista().tablero) vista = this.primeraVista();
    this.vistaActual = vista;
    this.navigateParams = params;
    this.marcarActivo(vista);
    const cont = document.getElementById('iso2859Content');
    cont.innerHTML = '';
    window.scrollTo(0, 0);
    const area = document.getElementById('moduloArea');
    if (area) area.scrollTop = 0;
    switch (vista) {
      case 'dashboard': Iso2859Dashboard.render(); break;
      case 'nuevo-lote': Iso2859Revision.renderNuevoMuestreo(); break;
      case 'nuevo-muestreo': Iso2859Revision.renderNuevoMuestreo(); break;
      case 'muestreo': Iso2859Muestreo.render(params.idLote, params.tipo, params.idRevision, params); break;
      case 'historial': Iso2859Historial.render(); break;
      case 'reportes': Iso2859Reportes.render(); break;
      default: this.navigate(this.primeraVista());
    }
  },
};
