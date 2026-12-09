// ========================================================================
// Funciones compartidas entre las páginas del sistema.
// Contiene ÚNICAMENTE funciones que eran idénticas, carácter por carácter,
// en varias páginas. Cada página sigue declarando sus propias variables
// globales (token, permisosUsuario, usuarioActual, etc.) tal como antes;
// este archivo solo evita repetir la lógica que ya era igual en todas.
// ========================================================================

// Usada por: index.html, gestion.html, referencias.html, smd.html,
// garantias.html, metrologia.html
function tienePermiso(codigo) {
  return permisosUsuario.includes(codigo);
}

// Usada por: gestion.html, smd.html, garantias.html, dashboard_garantias.html,
// metrologia.html, whatsapp_bot.html — para que ningún texto que la gente
// escribe (nombre de cliente, motivo, nombre de cota, nombre de WhatsApp,
// etc.) se pueda insertar como código en la página.
//
// El truco de "div.textContent = text; devolver div.innerHTML" convierte
// los caracteres peligrosos en texto (&, <, >), pero NO convierte las
// comillas simples ni dobles — y varias páginas usan el resultado también
// dentro de atributos HTML (id="...", alt="...", data-algo="..."), donde
// una comilla sin convertir sí permite "escaparse" del atributo. Por eso
// se agregan esos dos reemplazos extra: son inofensivos para el texto
// normal (una comilla convertida se sigue viendo igual en pantalla) y
// hacen que la misma función sirva para ambos casos.
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ========================================================================
// Login/logout — segunda variante (idéntica carácter por carácter en
// garantias.html, garantias_gestion.html, metrologia.html, iso2859.html y
// whatsapp_bot.html, pero distinta de la de auth-comun.js).
// index.html tiene su propia versión con diferencias reales (valida campos
// vacíos antes de llamar al servidor) y no usa ninguna de las dos.
// Requiere que la página ya haya declarado la variable global `token`.
//
// Julio pidió que, sin importar en qué módulo haya quedado la sesión al
// cerrarse (ya sea por "Cerrar sesión" o porque expiró sola), al volver a
// iniciar sesión SIEMPRE se llegue al panel central — nunca se debe quedar
// en el módulo donde estaba. Por eso, en vez de llamar a la función local
// de la página (init()/initApp(), que solo redibuja ese mismo módulo), se
// redirige directo a index.html.
// ========================================================================
function mostrarLogin() {
  document.getElementById('loginOverlay').style.display = 'flex';
  document.getElementById('appHeader').style.display = 'none';
  document.getElementById('appMain').style.display = 'none';
}

async function doLogin() {
  const user = document.getElementById('loginUser').value.trim();
  const pass = document.getElementById('loginPass').value.trim();
  const err = document.getElementById('loginError');
  err.style.display = 'none';
  try {
    const res = await fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: user, contrasena: pass })
    });
    const data = await res.json();
    if (data.success) {
      token = data.token;
      localStorage.setItem('token', token);
      location.href = 'index.html';
    } else {
      err.textContent = data.error || 'Error al iniciar sesión';
      err.style.display = 'block';
    }
  } catch (e) {
    err.textContent = 'No se pudo conectar al servidor';
    err.style.display = 'block';
  }
}

// ========================================================================
// Carga de permisos del usuario — dos variantes que existían repetidas:
//
// cargarPermisosDelUsuario(): usada por garantias.html, index.html y
// metrologia.html. Estas 3 vuelven a consultar /api/me para obtener el rol
// (en vez de confiar en la variable global usuarioActual), así que la
// lógica se puede compartir tal cual. Dejan el resultado en la variable
// global `permisosUsuario`, igual que antes. Devuelve true/false según si
// la consulta tuvo éxito: metrologia.html solo llama a su propia
// aplicarPermisosUI() cuando es true, igual que en el código original
// (donde esa llamada estaba dentro del mismo try, después de calcular
// permisosUsuario).
//
// cargarPermisosConUsuarioActual(): usada por gestion.html, referencias.html
// y smd.html. Estas 3 SÍ confían en que usuarioActual.rol ya está disponible
// (no vuelven a consultar /api/me). Devuelve la lista de roles obtenida (o
// null si falló la consulta) para que gestion.html/smd.html, que la guardan
// en su propia variable global `rolesCache` para usarla después en la
// administración de roles, puedan seguir haciéndolo exactamente igual que
// antes -si la consulta falla, rolesCache se queda como estaba, igual que
// en el código original-.
// ========================================================================
async function cargarPermisosDelUsuario() {
  try {
    const res = await fetch('/api/roles', { headers: { 'Authorization': 'Bearer ' + token } });
    const data = await res.json();
    const rolesCache = data.roles || [];
    const me = await fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + token } }).then(r => r.json());
    const miRol = rolesCache.find(r => r.nombre === me.rol);
    permisosUsuario = miRol ? miRol.permisos.map(p => p.codigo) : [];
    return true;
  } catch (e) {
    permisosUsuario = [];
    return false;
  }
}

async function cargarPermisosConUsuarioActual() {
  try {
    const res = await fetch('/api/roles', { headers: { 'Authorization': 'Bearer ' + token } });
    const data = await res.json();
    const roles = data.roles || [];
    const miRol = roles.find(r => r.nombre === usuarioActual.rol);
    permisosUsuario = miRol ? miRol.permisos.map(p => p.codigo) : [];
    return roles;
  } catch (e) {
    permisosUsuario = [];
    return null;
  }
}

// ========================================================================
// Mantener viva la sesión mientras la persona usa la pantalla.
// El servidor cierra la sesión tras 1 hora sin actividad (SESSION_INACTIVITY_MS
// en settings/paths.js), y antes solo contaba como actividad lo que llegaba al
// servidor (abrir, buscar, guardar...). Quien pasaba mucho rato llenando un
// formulario sin guardar perdía la sesión al final. Ahora, si hubo mouse,
// teclado, scroll o toques en la pantalla, cada 5 minutos se le avisa al
// servidor (GET /api/me, que ya renueva la sesión). Sin movimiento no se
// avisa nada, así que la sesión de quien se va se sigue cerrando a la hora.
// ========================================================================
// ========================================================================
// Cambio obligatorio de contraseña (auditoría 01/12/2026, H-01).
// Si la sesión tiene la marca "debe cambiar la contraseña", el servidor no
// deja usar ningún módulo. Las páginas de módulos (todas cargan este
// archivo) mandan entonces al portal, donde está la pantalla para cambiarla.
// ========================================================================
(function revisarCambioObligatorioDeContrasena() {
  if (/(^|\/)(index\.html)?$/.test(location.pathname)) return; // el portal lo maneja él mismo
  let tokenActual = null;
  try { tokenActual = localStorage.getItem('token'); } catch (e) { /* sin acceso a localStorage */ }
  if (!tokenActual) return;
  fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + tokenActual }, cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(me => { if (me && me.debeCambiarContrasena) location.href = 'index.html'; })
    .catch(() => { /* sin conexión: la página sigue como siempre */ });
})();

(function mantenerSesionConActividad() {
  if (window.__seguimientoActividadSesion) return;
  window.__seguimientoActividadSesion = true;
  const CADA_MS = 5 * 60 * 1000;
  let huboActividad = false;
  const marcar = () => { huboActividad = true; };
  ['mousemove', 'mousedown', 'keydown', 'input', 'wheel', 'scroll', 'touchstart'].forEach((evento) => {
    window.addEventListener(evento, marcar, { passive: true, capture: true });
  });
  setInterval(() => {
    if (!huboActividad) return;
    huboActividad = false;
    let tokenActual = null;
    try { tokenActual = localStorage.getItem('token'); } catch (e) { /* sin acceso a localStorage */ }
    if (!tokenActual) return;
    fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + tokenActual }, cache: 'no-store' }).catch(() => {});
  }, CADA_MS);
})();
