// ======================== BUSCADOR DE REFERENCIAS (tablet y celular) ========================
// 07/12/2026 (opción elegida por Julio en los mockups): hasta 1024 px de
// ancho la lista de referencias de la izquierda se oculta y en su lugar va
// una barra arriba con la referencia actual (se toca para buscar otra) y las
// flechas ‹ › para pasar a la anterior o la siguiente. En el computador
// (más de 1024 px) no cambia nada: la lista sigue al lado.
//
// No tiene datos propios: lee la lista que cada página ya arma y, al elegir
// una referencia, hace clic en su renglón de esa lista. Así la selección,
// los permisos y las consultas al servidor siguen siendo los de cada página.
//
// Lo usan: Valores y Cableado, Circuitos SMD, Metrología, Crear Referencia
// (Editar Referencia) y Crear Referencia (Planos) (Editar Referencia).
// Estilos: css/buscador-referencias.css.
(function () {
  const MEDIA = '(max-width: 1024px)';
  const MAX_RESULTADOS = 60;
  const MAX_RECIENTES = 6;

  function normalizar(t) {
    return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  function el(tag, clase, texto) {
    const e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto != null) e.textContent = texto;
    return e;
  }

  function icono(nombre) {
    const i = el('i', 'fa-solid ' + nombre);
    i.setAttribute('aria-hidden', 'true');
    return i;
  }

  function montar(op) {
    const lista = document.querySelector(op.lista);
    const antesDe = document.querySelector(op.antesDe);
    if (!lista || !antesDe) return null;
    const claveRecientes = 'buscadorReferencias:' + op.id;
    const leer = (fn, item) => { try { return String(fn ? fn(item) || '' : '').trim(); } catch (e) { return ''; } };

    // Lo que se oculta hasta 1024 px (la lista de la izquierda).
    document.querySelectorAll(op.panel).forEach(p => p.classList.add('br-oculto'));
    antesDe.parentElement.classList.add('br-contenedor');

    // ---------- Barra ----------
    const barra = el('div', 'br-barra');
    const actual = el('button', 'br-actual');
    actual.type = 'button';
    actual.setAttribute('aria-haspopup', 'dialog');
    const actualTextos = el('span', 'br-actual-textos');
    const actualCodigo = el('span', 'br-actual-codigo');
    const actualSub = el('span', 'br-actual-sub');
    actualTextos.append(actualCodigo, actualSub);
    actual.append(icono('fa-magnifying-glass'), actualTextos);
    const btnAnt = el('button', 'br-flecha');
    btnAnt.type = 'button';
    btnAnt.setAttribute('aria-label', 'Referencia anterior');
    btnAnt.appendChild(icono('fa-chevron-left'));
    const btnSig = el('button', 'br-flecha');
    btnSig.type = 'button';
    btnSig.setAttribute('aria-label', 'Referencia siguiente');
    btnSig.appendChild(icono('fa-chevron-right'));
    barra.append(actual, btnAnt, btnSig);
    antesDe.parentElement.insertBefore(barra, antesDe);

    // ---------- Hoja de búsqueda ----------
    const hoja = el('div', 'br-hoja');
    hoja.hidden = true;
    hoja.setAttribute('role', 'dialog');
    hoja.setAttribute('aria-modal', 'true');
    hoja.setAttribute('aria-label', 'Buscar referencia');
    const cab = el('div', 'br-hoja-cab');
    const campo = el('label', 'br-campo');
    const etiqueta = el('span', 'br-solo-lector', 'Buscar referencia');
    const input = el('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.placeholder = op.placeholder || 'Buscar referencia';
    const cuenta = el('span', 'br-cuenta');
    campo.append(icono('fa-magnifying-glass'), etiqueta, input, cuenta);
    const cancelar = el('button', 'br-cancelar', 'Cancelar');
    cancelar.type = 'button';
    cab.append(campo, cancelar);
    const filtros = el('div', 'br-filtros');
    const cuerpo = el('div', 'br-cuerpo');
    hoja.append(cab, filtros, cuerpo);
    if (op.pie) {
      const pie = el('div', 'br-pie');
      const b = el('button', 'br-pie-btn');
      b.type = 'button';
      if (op.pie.icono) b.appendChild(icono(op.pie.icono));
      b.appendChild(document.createTextNode(op.pie.texto));
      b.addEventListener('click', () => { cerrar(); op.pie.alHacer(); });
      pie.appendChild(b);
      hoja.appendChild(pie);
      hoja._pie = pie;
    }
    document.body.appendChild(hoja);

    let soloAlerta = false;

    // ---------- Datos (siempre leídos de la lista de la página) ----------
    function asegurarListaCompleta() {
      // Si en el computador se dejó algo escrito en el buscador de la lista,
      // la lista está filtrada: se limpia para poder buscar entre todas.
      const busq = op.busquedaLista ? document.querySelector(op.busquedaLista) : null;
      if (busq && busq.value) {
        busq.value = '';
        busq.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    function items() {
      return Array.from(lista.querySelectorAll(op.item)).map(nodo => ({
        nodo,
        codigo: leer(op.codigo, nodo),
        detalle: leer(op.detalle, nodo),
        alerta: leer(op.alerta, nodo),
        grupo: leer(op.grupo, nodo),
      })).filter(x => x.codigo);
    }

    function activo(todos) {
      return todos.find(x => x.nodo.classList.contains('active')) || null;
    }

    function porCodigo(codigo) {
      return items().find(x => x.codigo === codigo) || null;
    }

    // ---------- Barra: referencia actual ----------
    function pintarBarra() {
      const todos = items();
      const a = activo(todos);
      if (a) {
        actualCodigo.textContent = a.codigo;
        actualSub.textContent = [a.detalle, 'toca para buscar otra'].filter(Boolean).join(' · ');
        actual.setAttribute('aria-label', `Referencia ${a.codigo}. Toca para buscar otra`);
      } else {
        actualCodigo.textContent = 'Buscar referencia';
        actualSub.textContent = todos.length ? `${todos.length} referencias` : 'Cargando referencias…';
        actual.setAttribute('aria-label', 'Buscar referencia');
      }
      const i = a ? todos.indexOf(a) : -1;
      btnAnt.disabled = !todos.length || i <= 0;
      btnSig.disabled = !todos.length || (i >= 0 && i >= todos.length - 1);
    }

    let pendiente = false;
    new MutationObserver(() => {
      if (pendiente) return;
      pendiente = true;
      requestAnimationFrame(() => { pendiente = false; pintarBarra(); });
    }).observe(lista, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

    // ---------- Elegir ----------
    function leerRecientes() {
      try {
        const l = JSON.parse(localStorage.getItem(claveRecientes) || '[]');
        return Array.isArray(l) ? l.filter(x => typeof x === 'string') : [];
      } catch (e) { return []; }
    }

    function guardarReciente(codigo) {
      try {
        const l = leerRecientes().filter(x => x !== codigo);
        l.unshift(codigo);
        localStorage.setItem(claveRecientes, JSON.stringify(l.slice(0, MAX_RECIENTES)));
      } catch (e) { /* sin localStorage: no pasa nada */ }
    }

    function elegir(codigo) {
      asegurarListaCompleta();
      const x = porCodigo(codigo);
      if (!x) return;
      guardarReciente(codigo);
      cerrar();
      x.nodo.click();
      const destino = antesDe.closest('.content-area') || antesDe;
      try { destino.scrollTop = 0; } catch (e) { /* nada */ }
      window.scrollTo(0, 0);
    }

    function mover(paso) {
      asegurarListaCompleta();
      const todos = items();
      if (!todos.length) return;
      const a = activo(todos);
      const i = a ? todos.indexOf(a) + paso : 0;
      if (i < 0 || i >= todos.length) return;
      guardarReciente(todos[i].codigo);
      todos[i].nodo.click();
    }

    // ---------- Hoja: resultados ----------
    function renglon(x, q) {
      const b = el('button', 'br-res');
      b.type = 'button';
      const textos = el('span', 'br-res-textos');
      const cod = el('span', 'br-res-codigo');
      const n = normalizar(x.codigo).indexOf(q);
      if (q && n >= 0) {
        cod.append(document.createTextNode(x.codigo.slice(0, n)));
        cod.append(el('b', null, x.codigo.slice(n, n + q.length)));
        cod.append(document.createTextNode(x.codigo.slice(n + q.length)));
      } else {
        cod.textContent = x.codigo;
      }
      textos.appendChild(cod);
      const sub = [x.grupo && `Grupo ${x.grupo}`, x.detalle].filter(Boolean).join(' · ');
      if (sub) textos.appendChild(el('span', 'br-res-sub', sub));
      b.appendChild(textos);
      if (x.alerta) {
        const al = el('span', 'br-res-alerta');
        al.append(icono('fa-triangle-exclamation'), document.createTextNode(x.alerta));
        b.appendChild(al);
      }
      if (x.nodo.classList.contains('active')) b.classList.add('br-res-activa');
      b.addEventListener('click', () => elegir(x.codigo));
      return b;
    }

    function pintarHoja() {
      const todos = items();
      const q = normalizar(input.value);
      const conAlerta = todos.filter(x => x.alerta);
      // Filtro "solo con aviso" (por ejemplo, Faltan valores), si la página lo maneja.
      filtros.innerHTML = '';
      if (conAlerta.length) {
        const mk = (texto, valor) => {
          const b = el('button', 'br-filtro' + (soloAlerta === valor ? ' activo' : ''), texto);
          b.type = 'button';
          b.setAttribute('aria-pressed', soloAlerta === valor ? 'true' : 'false');
          b.addEventListener('click', () => { soloAlerta = valor; pintarHoja(); input.focus(); });
          return b;
        };
        filtros.append(mk('Todas', false), mk(`${conAlerta[0].alerta} · ${conAlerta.length}`, true));
      }
      filtros.hidden = !conAlerta.length;

      const base = soloAlerta ? conAlerta : todos;
      const coinciden = q ? base.filter(x => normalizar(x.codigo).includes(q) || normalizar(x.grupo) === q) : base;
      cuenta.textContent = todos.length ? `${coinciden.length} de ${todos.length}` : '';
      cuerpo.innerHTML = '';

      if (!todos.length) {
        cuerpo.appendChild(el('p', 'br-vacio', 'Cargando referencias…'));
        return;
      }

      if (!q && !soloAlerta) {
        const recientes = leerRecientes().map(c => todos.find(x => x.codigo === c)).filter(Boolean);
        if (recientes.length) {
          const sec = el('div', 'br-recientes');
          sec.appendChild(el('p', 'br-titulo', 'Vistas hace poco'));
          const chips = el('div', 'br-chips');
          recientes.forEach(x => {
            const c = el('button', 'br-chip', x.codigo);
            c.type = 'button';
            c.addEventListener('click', () => elegir(x.codigo));
            chips.appendChild(c);
          });
          sec.appendChild(chips);
          cuerpo.appendChild(sec);
        }
        cuerpo.appendChild(el('p', 'br-titulo', 'Todas las referencias'));
      }

      if (!coinciden.length) {
        cuerpo.appendChild(el('p', 'br-vacio', 'No hay referencias que coincidan. Revisa el código o escribe solo una parte.'));
        return;
      }
      const res = el('div', 'br-resultados');
      coinciden.slice(0, MAX_RESULTADOS).forEach(x => res.appendChild(renglon(x, q)));
      cuerpo.appendChild(res);
      if (coinciden.length > MAX_RESULTADOS) {
        cuerpo.appendChild(el('p', 'br-vacio', `Se muestran ${MAX_RESULTADOS} de ${coinciden.length}. Escribe más del código para encontrarla.`));
      }
    }

    // ---------- Abrir y cerrar ----------
    let foco = null;
    function abrir() {
      asegurarListaCompleta();
      foco = document.activeElement;
      input.value = '';
      soloAlerta = false;
      if (hoja._pie) hoja._pie.hidden = !(op.pie && (!op.pie.visible || op.pie.visible()));
      hoja.hidden = false;
      document.documentElement.classList.add('br-hoja-abierta');
      pintarHoja();
      setTimeout(() => input.focus(), 30);
    }

    function cerrar() {
      if (hoja.hidden) return;
      hoja.hidden = true;
      document.documentElement.classList.remove('br-hoja-abierta');
      if (foco && document.contains(foco)) { try { foco.focus(); } catch (e) { /* nada */ } }
    }

    actual.addEventListener('click', abrir);
    btnAnt.addEventListener('click', () => mover(-1));
    btnSig.addEventListener('click', () => mover(1));
    cancelar.addEventListener('click', cerrar);
    input.addEventListener('input', pintarHoja);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const primero = cuerpo.querySelector('.br-res');
        if (primero) { e.preventDefault(); primero.click(); }
      } else if (e.key === 'Escape') {
        cerrar();
      }
    });
    hoja.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrar(); });

    // Si la pantalla pasa a computador con la hoja abierta, se cierra.
    const mq = window.matchMedia(MEDIA);
    const alCambiar = () => { if (!mq.matches) cerrar(); };
    if (mq.addEventListener) mq.addEventListener('change', alCambiar); else mq.addListener(alCambiar);

    pintarBarra();
    return { abrir, cerrar, actualizar: pintarBarra };
  }

  window.BuscadorReferencias = { montar };
})();
