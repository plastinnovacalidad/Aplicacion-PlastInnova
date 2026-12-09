// ========================================================================
// Editor de permisos de un rol (Gestión → Roles), 04/12/2026.
// Reemplaza la ventana de casillas con códigos (snc.registrar, etc.).
// Usa las explicaciones de js/gestion/permisos-explicados.js.
//
// No cambia cómo se guarda: manda los mismos ids de permisos a
// POST /api/roles o PUT /api/roles/:id, igual que antes. El servidor sigue
// revisando todo (no se pueden dar permisos que uno no tiene, roles de
// sistema, aviso por WhatsApp de permisos delicados).
//
// Usa variables y funciones globales de gestion.html: token, rolesCache,
// permisosDisponibles, tienePermiso, escapeHtml, cargarRolesAdmin y
// cargarMisPermisos.
// ========================================================================
(function () {
  const DATOS = window.PERMISOS_EXPLICADOS;
  const MAX_MODULOS_SIN_MENU = 4; // misma regla del inicio (index.html)
  let estado = null;

  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHtml(String(t == null ? '' : t));

  // Módulos de la explicación + "Otros permisos" para cualquier permiso del
  // servidor que todavía no tenga explicación (así nunca se pierde uno).
  function modulosConOtros() {
    const conocidos = new Set();
    DATOS.MODULOS.forEach(m => m.perms.forEach(p => conocidos.add(p.codigo)));
    const otros = (permisosDisponibles || []).filter(p => !conocidos.has(p.codigo));
    if (!otros.length) return DATOS.MODULOS;
    const t = (o, cods) => cods.some(c => !!o[c]);
    return DATOS.MODULOS.concat([{
      id: 'otros', area: 'sistema', nombre: 'Otros permisos', icono: 'fa-solid fa-layer-group', sub: 'Todavía sin explicación',
      perms: otros.map(p => ({ codigo: p.codigo, titulo: p.descripcion || p.codigo, para: 'revisar con el administrador.', vera: [], hace: [p.descripcion || ''] })),
      presets: [], acceso: o => t(o, otros.map(p => p.codigo)), vacioTxt: 'Sin estos permisos.',
      bloques: otros.map(p => ({ n: p.descripcion || p.codigo, ic: 'fa-key', col: '1 / -1', h: 48, ve: o => !!o[p.codigo], por: [p.codigo] }))
    }]);
  }

  function marcados() {
    const o = {};
    estado.sel.forEach(c => { o[c] = true; });
    return o;
  }

  function nombreBloque(b, o) { return typeof b.n === 'function' ? b.n(o) : b.n; }

  // ---------------------------------------------------------------- abrir
  window.abrirEditorRol = function (rolId) {
    const rol = rolId ? rolesCache.find(r => r.id === rolId) : null;
    estado = {
      rolId: rol ? rol.id : null,
      esSistema: !!(rol && Number(rol.es_sistema) === 1),
      sel: new Set(rol ? (rol.permisos || []).map(p => p.codigo) : []),
      original: new Set(rol ? (rol.permisos || []).map(p => p.codigo) : []),
      mod: DATOS.MODULOS[0].id,
      foco: null,
      modulos: modulosConOtros(),
      nombreOriginal: rol ? rol.nombre : '',
      descOriginal: rol ? (rol.descripcion || '') : ''
    };
    // Abre en el primer módulo donde el rol ya tiene algo.
    const primero = estado.modulos.find(m => m.perms.some(p => estado.sel.has(p.codigo)));
    if (primero) estado.mod = primero.id;

    $('erTitulo').textContent = rol ? 'Editar rol' : 'Crear rol';
    $('erNombre').value = rol ? rol.nombre : '';
    $('erNombre').disabled = estado.esSistema;
    $('erNombre').title = estado.esSistema ? 'Los roles de sistema no se pueden renombrar' : '';
    $('erDesc').value = rol ? (rol.descripcion || '') : '';
    $('erError').style.display = 'none';
    $('erGuardar').disabled = false;
    pintar();
    $('editorRolOverlay').classList.add('activo');
    document.body.style.overflow = 'hidden';
    (rol ? $('erDesc') : $('erNombre')).focus();
  };

  function hayCambios() {
    if (!estado) return false;
    if ($('erNombre').value.trim() !== estado.nombreOriginal) return true;
    if ($('erDesc').value.trim() !== estado.descOriginal) return true;
    if (estado.sel.size !== estado.original.size) return true;
    for (const c of estado.sel) if (!estado.original.has(c)) return true;
    return false;
  }

  window.cerrarEditorRol = function (forzar) {
    if (!forzar && hayCambios() && !confirm('Tienes cambios sin guardar en este rol. ¿Salir sin guardar?')) return;
    $('editorRolOverlay').classList.remove('activo');
    document.body.style.overflow = '';
    estado = null;
  };

  // ---------------------------------------------------------------- pintar
  function pintar() {
    pintarResumen();
    pintarNav();
    pintarModulo();
  }

  function pintarResumen() {
    const o = marcados();
    const abiertos = estado.modulos.filter(m => m.id !== 'admin' && m.id !== 'otros' && m.acceso(o));
    const areas = new Set(abiertos.map(m => m.area));
    const sencillo = abiertos.length <= MAX_MODULOS_SIN_MENU || areas.size <= 1;
    const delicados = DATOS.SENSIBLES.filter(c => estado.sel.has(c));
    const nombresDelicados = delicados.map(c => {
      for (const m of estado.modulos) { const p = m.perms.find(x => x.codigo === c); if (p) return p.titulo.toLowerCase(); }
      return c;
    });
    $('erResumen').innerHTML = `
      <span><i class="fa-solid fa-house" aria-hidden="true" style="color:#2C43A2"></i>Abre <b>${abiertos.length}</b> ${abiertos.length === 1 ? 'módulo' : 'módulos'} en el inicio</span>
      <span><i class="fa-solid fa-table-columns" aria-hidden="true" style="color:#2C43A2"></i>${abiertos.length === 0 ? 'Su inicio sale vacío' : (sencillo ? 'Inicio sencillo, sin menú lateral' : 'Inicio con menú de áreas')}</span>
      ${delicados.length
        ? `<span class="er-delicado"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i>Permisos delicados: ${esc(nombresDelicados.join(', '))}</span>`
        : '<span><i class="fa-solid fa-shield-halved" aria-hidden="true" style="color:#00753A"></i>Sin permisos delicados</span>'}`;
  }

  function pintarNav() {
    const o = marcados();
    let html = '';
    let areaActual = null;
    estado.modulos.forEach(m => {
      if (m.area !== areaActual) {
        areaActual = m.area;
        html += `<div class="er-nav-area">${esc(DATOS.AREAS[m.area].nombre)}</div>`;
      }
      const n = m.perms.filter(p => estado.sel.has(p.codigo)).length;
      const area = DATOS.AREAS[m.area];
      const txt = n ? `${n} de ${m.perms.length} permisos` : 'Sin permisos';
      html += `<button type="button" class="er-mod${m.id === estado.mod ? ' activo' : ''}" data-mod="${m.id}" style="--area-c:${area.color};--area-t:${area.tinte}"${m.id === estado.mod ? ' aria-current="true"' : ''}>
        <span class="er-mod-ic"><i class="${m.icono}" aria-hidden="true"></i></span>
        <span class="er-mod-txt"><b>${esc(m.nombre)}</b><small class="${n ? 'con' : ''}">${txt}</small></span>
      </button>`;
    });
    $('erNav').innerHTML = html;
    $('erNav').querySelectorAll('.er-mod').forEach(b => b.addEventListener('click', () => {
      estado.mod = b.dataset.mod;
      estado.foco = null;
      pintarNav();
      pintarModulo();
      $('erMain').scrollTop = 0;
    }));
  }

  function lista(items, clase, icono) {
    if (!items || !items.length) return '';
    return `<span class="er-lista ${clase}">${items.map(t => `<span><i class="fa-solid ${icono}" aria-hidden="true"></i><span>${esc(t)}</span></span>`).join('')}</span>`;
  }

  function pintarModulo() {
    const m = estado.modulos.find(x => x.id === estado.mod);
    const area = DATOS.AREAS[m.area];
    const o = marcados();

    let perms = '';
    m.perms.forEach(p => {
      if (p.grupo) perms += `<div class="er-grupo">${esc(p.grupo)}</div>`;
      const on = estado.sel.has(p.codigo);
      // No se puede dar un permiso que uno mismo no tiene (el servidor
      // también lo bloquea). Sí se puede quitar.
      const noPuedeDar = !on && typeof tienePermiso === 'function' && !tienePermiso(p.codigo);
      const bloqueado = p.dep && !estado.sel.has(p.dep);
      let nota = p.nota || '';
      if (bloqueado) nota = 'Primero marca «' + (m.perms.find(x => x.codigo === p.dep) || {}).titulo + '».';
      if (noPuedeDar) nota = 'No lo puedes dar: tú no tienes este permiso.';
      perms += `<label class="er-perm${on ? ' on' : ''}${bloqueado ? ' bloq' : ''}${noPuedeDar ? ' nodar' : ''}">
        <input type="checkbox" data-codigo="${esc(p.codigo)}"${on ? ' checked' : ''}${noPuedeDar ? ' disabled' : ''}>
        <span class="er-check" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
        <span class="er-perm-txt">
          <span><span class="er-perm-titulo">${esc(p.titulo)}</span><br><span class="er-para"><strong>Para quién:</strong> ${esc(p.para)}</span></span>
          ${(p.vera && p.vera.length) || (p.hace && p.hace.length) ? `<span class="er-dos">
            <span>${p.vera && p.vera.length ? `<span class="er-lista-t ve"><i class="fa-solid fa-eye" aria-hidden="true"></i>Va a ver</span>${lista(p.vera, 've', 'fa-check')}` : ''}</span>
            <span>${p.hace && p.hace.length ? `<span class="er-lista-t hace"><i class="fa-solid fa-pen" aria-hidden="true"></i>Va a poder</span>${lista(p.hace, 'hace', 'fa-check')}` : ''}</span>
          </span>` : ''}
          ${p.nopuede && p.nopuede.length ? `<span class="er-no"><i class="fa-solid fa-xmark" aria-hidden="true" style="margin-top:3px"></i><span><strong>Con solo este permiso no podrá:</strong> ${esc(p.nopuede.join(', '))}.</span></span>` : ''}
          ${nota ? `<span class="er-nota"><i class="fa-solid fa-circle-info" aria-hidden="true" style="margin-top:2px"></i><span>${esc(nota)}</span></span>` : ''}
          ${p.aviso ? `<span class="er-aviso"><i class="fa-solid fa-shield-halved" aria-hidden="true" style="margin-top:2px"></i><span>${esc(p.aviso)}</span></span>` : ''}
          <span class="er-codigo">Código interno: ${esc(p.codigo)}</span>
        </span>
      </label>`;
    });

    const presets = (m.presets || []).length
      ? `<div class="er-presets"><span>Empezar con:</span>${m.presets.map((pr, i) => `<button type="button" class="er-preset" data-preset="${i}">${esc(pr[0])}</button>`).join('')}</div>`
      : '';

    $('erMain').innerHTML = `
      <div class="er-mod-head" style="--area-c:${area.color};--area-t:${area.tinte}">
        <span class="er-mod-ic"><i class="${m.icono}" aria-hidden="true"></i></span>
        <div><h2>${esc(m.nombre)}</h2><p>${esc(m.sub || area.nombre)}</p></div>
      </div>
      ${presets}
      ${m.notaAcceso ? `<div class="er-nota-acceso"><i class="fa-solid fa-circle-info" aria-hidden="true" style="margin-top:2px"></i><span>${esc(m.notaAcceso)}</span></div>` : ''}
      <div class="er-cols">
        <div class="er-perms">${perms}</div>
        <div class="er-preview" id="erPreview"></div>
      </div>`;

    $('erMain').querySelectorAll('input[type="checkbox"][data-codigo]').forEach(chk => {
      chk.addEventListener('change', () => cambiarPermiso(chk.dataset.codigo, chk.checked));
    });
    $('erMain').querySelectorAll('.er-preset').forEach(b => b.addEventListener('click', () => aplicarPreset(m, m.presets[Number(b.dataset.preset)][1])));
    pintarPreview(m, o);
  }

  function pintarPreview(m, o) {
    const area = DATOS.AREAS[m.area];
    const acceso = m.acceso(o);
    let cuerpo;
    if (!acceso && !m.bloques.some(b => b.siempre)) {
      cuerpo = `<div class="er-sin-acceso"><i class="fa-solid fa-lock" aria-hidden="true"></i><b>${esc(m.vacioTxt || 'No ve este módulo')}</b><span>${m.id === 'admin' || m.id === 'otros' ? '' : 'No le aparece en su inicio.'}</span></div>`;
    } else {
      cuerpo = '<div class="er-bloques">' + m.bloques.map(b => {
        const ve = !!b.ve(o);
        const foco = estado.foco && b.por.includes(estado.foco.codigo);
        const etiqueta = foco ? (ve ? '<span class="er-foco puso"><i class="fa-solid fa-plus" aria-hidden="true"></i>Lo puso este permiso</span>' : '<span class="er-foco quito"><i class="fa-solid fa-minus" aria-hidden="true"></i>Lo quitó este permiso</span>') : '';
        return `<div class="er-bloque${ve ? '' : ' oculto'}${foco ? ' foco' : ''}" style="grid-column:${b.col};min-height:${b.h}px">
          <span class="er-bloque-n"><i class="fa-solid ${ve ? b.ic : 'fa-lock'}" aria-hidden="true"></i>${esc(nombreBloque(b, o))}</span>
          ${ve ? '<span class="er-bloque-lineas"><span style="width:90%"></span><span style="width:65%"></span></span>' : '<span class="er-bloque-no">No lo ve</span>'}
          ${etiqueta}
        </div>`;
      }).join('') + '</div>';
    }
    const minus = (t) => t.charAt(0).toLowerCase() + t.slice(1);
    const ven = m.bloques.filter(b => b.ve(o)).map(b => minus(nombreBloque(b, o)));
    const noVen = m.bloques.filter(b => !b.ve(o)).map(b => minus(nombreBloque(b, o)));
    let frase;
    if (!acceso && !ven.length) frase = m.id === 'admin' ? 'No entra a Gestión ni tiene el botón para volver al inicio en los módulos.' : `No verá ${m.nombre}.`;
    else frase = `Ve: ${ven.join(', ')}.` + (noVen.length ? ` No ve: ${noVen.join(', ')}.` : ' Ve todo el módulo.');

    $('erPreview').innerHTML = `
      <h3><i class="fa-solid fa-eye" aria-hidden="true" style="color:#2C43A2"></i>Así le sale ${esc(m.nombre)}</h3>
      <div class="er-pantalla">
        <div class="er-pantalla-top"><i class="${m.icono}" aria-hidden="true"></i>${esc(m.nombre)}<small>${esc(area.nombre)}</small></div>
        ${cuerpo}
      </div>
      <div class="er-leyenda">
        <span><i style="border:1px solid #DFE3EA;background:#FFFFFF"></i>Lo ve</span>
        <span><i style="background:repeating-linear-gradient(135deg,#F7F8FA 0 3px,#DFE3EA 3px 6px)"></i>No lo ve</span>
        <span><i style="border:2px solid #2C43A2"></i>Lo cambió el último permiso</span>
      </div>
      <p class="er-frase">${esc(frase)}</p>`;
  }

  // ---------------------------------------------------------------- cambios
  function cambiarPermiso(codigo, on) {
    if (on) estado.sel.add(codigo); else estado.sel.delete(codigo);
    estado.foco = { codigo, puso: on };
    pintarResumen();
    pintarNav();
    pintarModulo();
  }

  function aplicarPreset(m, codigos) {
    const sinPermiso = codigos.filter(c => typeof tienePermiso === 'function' && !tienePermiso(c) && !estado.sel.has(c));
    m.perms.forEach(p => estado.sel.delete(p.codigo));
    codigos.forEach(c => { if (!sinPermiso.includes(c)) estado.sel.add(c); });
    estado.foco = null;
    pintar();
    if (sinPermiso.length) alert('Algunos permisos no se marcaron porque tú no los tienes.');
  }

  // ---------------------------------------------------------------- guardar
  window.guardarEditorRol = async function () {
    const nombre = $('erNombre').value.trim();
    const descripcion = $('erDesc').value.trim();
    const err = $('erError');
    err.style.display = 'none';
    if (!nombre) {
      err.textContent = 'Escribe el nombre del rol.';
      err.style.display = 'block';
      $('erNombre').focus();
      return;
    }
    const permisos = (permisosDisponibles || []).filter(p => estado.sel.has(p.codigo)).map(p => p.id);
    const url = estado.rolId ? '/api/roles/' + estado.rolId : '/api/roles';
    const method = estado.rolId ? 'PUT' : 'POST';
    const cuerpo = { descripcion, permisos };
    if (!estado.esSistema) cuerpo.nombre = nombre;
    $('erGuardar').disabled = true;
    try {
      const res = await fetch(url, {
        method, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify(cuerpo)
      });
      if (res.ok) {
        cerrarEditorRol(true);
        await cargarRolesAdmin();
        await cargarMisPermisos();
      } else {
        const e = await res.json().catch(() => ({}));
        err.textContent = 'No se pudo guardar: ' + (e.error || 'error desconocido');
        err.style.display = 'block';
      }
    } catch (e) {
      err.textContent = 'Error de conexión: ' + e.message;
      err.style.display = 'block';
    } finally {
      $('erGuardar').disabled = false;
    }
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && estado && $('editorRolOverlay').classList.contains('activo')) cerrarEditorRol();
  });
})();
