// ======================== REFERENCIAS DE MOLDE AGRUPADAS POR PRODUCTO ========================
// 05/12/2026 (pedido por Julio): lo usan Metrología (metrologia.html) y
// Crear Referencia (Planos) → Editar Referencia (referencias_metrologia.html).
//
// El grupo de cada referencia es la carpeta de su plano en
// P:\30. Inyeccion\30.14 Planos de producto ("🟢 1039" -> "1039"). Si la
// referencia no tiene su plano ahí (por ejemplo, se subió una versión desde
// la app), se usa el número de su código; la letra final (H, L, P…) cuenta si
// existe una carpeta con ese nombre en P: (lista "carpetas", del servidor).
// Sin número -> "Otras" (al final).
//
// 07/12/2026 (reportado por Julio): antes la letra solo contaba si alguna
// referencia tenía su plano en esa carpeta; como las de 1036H tenían versiones
// subidas desde la app, caían en 1036. Ahora se usa la lista real de carpetas.
// Si P: no respondió (lista vacía), las letras H, L y P van en su propio grupo.
(function () {
  const OTRAS = 'Otras';

  function carpetaDelPlano(ruta) {
    const partes = String(ruta || '').split(/[\\/]/).filter(Boolean);
    if (partes.length < 2) return null;
    const i = partes.findIndex(p => /planos de producto/i.test(p));
    let carpeta = null;
    if (i >= 0 && partes.length > i + 2) carpeta = partes[i + 1];
    else if (/^\p{Extended_Pictographic}/u.test(partes[partes.length - 2])) carpeta = partes[partes.length - 2];
    if (!carpeta) return null;
    const limpio = carpeta.replace(/^[^\p{L}\p{N}]+/u, '').trim();
    return limpio || null;
  }

  function gruposDeCarpeta(todas) {
    return new Set((todas || []).map(r => carpetaDelPlano(r.archivo_ruta)).filter(Boolean));
  }

  function grupoDe(ref, gruposCarpeta, carpetasP) {
    const deCarpeta = carpetaDelPlano(ref.archivo_ruta);
    if (deCarpeta) return deCarpeta;
    const m = String(ref.codigo_base || '').match(/(\d{3,4})([A-Za-z])?(?![\d])/);
    if (!m) return OTRAS;
    const hayListaP = carpetasP.length > 0;
    const lista = [...new Set([...carpetasP, ...gruposCarpeta])];
    const buscar = (nombre) => lista.find(g => g.toUpperCase() === nombre.toUpperCase());
    if (m[2]) {
      const conLetra = buscar(m[1] + m[2]);
      if (conLetra) return conLetra;
      if (!hayListaP && /[HLP]/i.test(m[2])) return m[1] + m[2].toUpperCase();
    }
    if (buscar(m[1])) return buscar(m[1]);
    return lista.find(g => g.startsWith(m[1] + ' ')) || m[1];
  }

  function compararGrupos(a, b) {
    if (a === OTRAS) return 1;
    if (b === OTRAS) return -1;
    const na = parseInt(a, 10), nb = parseInt(b, 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    return a.localeCompare(b, 'es', { numeric: true });
  }

  // refs: las que se van a mostrar (ya filtradas por la búsqueda).
  // todas: la lista completa — los nombres de grupo salen de ella, para que
  // una pieza no cambie de grupo mientras se busca.
  // carpetas: nombres de las carpetas de producto de P: (puede venir vacía).
  // Devuelve [{ nombre, piezas }] ordenado por número de producto.
  function agrupar(refs, todas, carpetas) {
    const gruposCarpeta = gruposDeCarpeta(todas || refs);
    const carpetasP = Array.isArray(carpetas) ? carpetas : [];
    const mapa = new Map();
    (refs || []).forEach(r => {
      const g = grupoDe(r, gruposCarpeta, carpetasP);
      if (!mapa.has(g)) mapa.set(g, []);
      mapa.get(g).push(r);
    });
    return [...mapa.keys()].sort(compararGrupos).map(nombre => ({
      nombre,
      piezas: mapa.get(nombre).sort((a, b) => String(a.codigo_base).localeCompare(String(b.codigo_base), 'es', { numeric: true })),
    }));
  }

  function grupoDeReferencia(ref, todas, carpetas) {
    return grupoDe(ref, gruposDeCarpeta(todas), Array.isArray(carpetas) ? carpetas : []);
  }

  window.ReferenciasPorProducto = { agrupar, grupoDeReferencia, carpetaDelPlano };
})();
