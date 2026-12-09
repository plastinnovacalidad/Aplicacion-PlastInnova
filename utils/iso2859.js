// ======================== ISO 2859-1 — MUESTREO SIMPLE ========================
// 23/11/2026 (pedido por Julio, MIGRACIÓN #58): el cálculo pasa a las tablas
// de la norma ISO 2859-1 en vez de la tabla simplificada fija que venía de la
// app anterior (que solo tenía Nivel II / Normal y no dependía del NCA).
//
//   - Tabla I:    letra código según tamaño de lote y nivel de inspección
//                 (S-1, S-2, S-3, S-4, I, II, III).
//   - Tabla II-A: muestreo simple, inspección Normal.
//   - Tabla II-B: muestreo simple, inspección Reforzada.
//   - Tabla II-C: muestreo simple, inspección Reducida.
//
// Las tablas II se escriben en su forma "diagonal": dentro de cada tabla, el
// plan solo depende de cuántos pasos hay entre la letra y la columna del NCA
// (cada fila hacia abajo equivale a una columna de NCA hacia la izquierda).
// Las flechas de la norma se siguen igual que en el papel: ↓ = usar el
// primer plan de abajo, ↑ = usar el primer plan de arriba; al seguir una
// flecha también cambia el tamaño de muestra.
//
// Defectos críticos (decidido por Julio): tolerancia cero sobre la misma
// muestra, Ac 0 / Re 1. Mayores y menores usan su NCA con la tabla. Si los
// planes de mayores y menores salen con muestras distintas (por las
// flechas), se toma la muestra más grande y ambos se evalúan sobre ella (lo
// más estricto). Si la muestra resulta igual o mayor que el lote, se
// inspecciona el 100 %.

const LETRAS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R'];
const MUESTRA_NORMAL = [2, 3, 5, 8, 13, 20, 32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000];

// Columnas de NCA (% de no conformes) de la norma, hasta 10.
const NCA_VALIDOS = [0.010, 0.015, 0.025, 0.040, 0.065, 0.10, 0.15, 0.25, 0.40, 0.65, 1.0, 1.5, 2.5, 4.0, 6.5, 10];
const NIVELES = ['S-1', 'S-2', 'S-3', 'S-4', 'I', 'II', 'III'];
const TIPOS_INSPECCION = ['Normal', 'Reforzada', 'Reducida'];

// Tabla I: límite superior del rango de lote y letra por nivel
// [S-1, S-2, S-3, S-4, I, II, III].
const TABLA_I = [
  [8,        'AAAAAAB'],
  [15,       'AAAAABC'],
  [25,       'AABBBCD'],
  [50,       'ABBCCDE'],
  [90,       'BBCCCEF'],
  [150,      'BBCDDFG'],
  [280,      'BCDEEGH'],
  [500,      'BCDEFHJ'],
  [1200,     'CCEFGJK'],
  [3200,     'CDEGHKL'],
  [10000,    'CDFGJLM'],
  [35000,    'CDFHKMN'],
  [150000,   'DEGJLNP'],
  [500000,   'DEGJMPQ'],
  [Infinity, 'DEHKNQR'],
];

// Contenido de cada celda según su posición en la diagonal (ver arriba).
// null en una posición = flecha; el signo dice hacia dónde.
const ACEPTACION = {
  // Normal: 0/1, ↑, ↓, 1/2, 2/3, 3/4, 5/6, 7/8, 10/11, 14/15, 21/22
  Normal:    { celdas: { 0: 0, 3: 1, 4: 2, 5: 3, 6: 5, 7: 7, 8: 10, 9: 14, 10: 21 }, arriba: [1], abajo: [2], maximo: 10 },
  // Reforzada: misma forma, una columna más estricta, y con 8/9, 12/13, 18/19 arriba.
  Reforzada: { celdas: { 0: 0, 3: 1, 4: 2, 5: 3, 6: 5, 7: 8, 8: 12, 9: 18 }, arriba: [1], abajo: [2], maximo: 9 },
};

function normalizarNivel(nivel) {
  const t = String(nivel || 'II').trim().toUpperCase().replace(/\s+/g, '');
  if (/^S-?[1-4]$/.test(t)) return 'S-' + t.slice(-1);
  if (['I', 'II', 'III'].includes(t)) return t;
  if (t === '1') return 'I';
  if (t === '2') return 'II';
  if (t === '3') return 'III';
  return 'II';
}

function normalizarTipo(tipo) {
  const t = String(tipo || 'Normal').trim().toLowerCase();
  if (t.startsWith('refor') || t.startsWith('rigur') || t.startsWith('estric')) return 'Reforzada';
  if (t.startsWith('reduc')) return 'Reducida';
  return 'Normal';
}

// Índice de columna del NCA (el valor de la norma más cercano).
function indiceNca(nca) {
  const v = Number(nca);
  let mejor = 0, dif = Infinity;
  NCA_VALIDOS.forEach((x, i) => { const d = Math.abs(Math.log(x) - Math.log(v > 0 ? v : 0.010)); if (d < dif) { dif = d; mejor = i; } });
  return mejor;
}

function obtenerLetraCodigo(cantidadLote, nivel = 'II') {
  const col = NIVELES.indexOf(normalizarNivel(nivel));
  const fila = TABLA_I.find(([max]) => cantidadLote <= max);
  return fila[1][col];
}

// Plan para una sola clase (mayores o menores). Devuelve la letra a la que
// llevó la flecha, su muestra y Ac/Re.
function planDeClase(letra, nca, tipo) {
  const a = indiceNca(nca);
  // Reducida = la tabla Normal corrida dos letras hacia arriba (las muestras
  // reducidas de la norma son las normales de dos letras antes).
  const desplazamiento = tipo === 'Reducida' ? 2 : 0;
  const tabla = tipo === 'Reforzada' ? ACEPTACION.Reforzada : ACEPTACION.Normal;
  const extra = tipo === 'Reforzada' ? -1 : 0;
  let i = LETRAS.indexOf(letra);
  let sentidoFijo = 0; // al topar con el borde de la tabla se sigue en el sentido contrario
  for (let pasos = 0; pasos < 40; pasos++) {
    const j = Math.max(0, i - desplazamiento);
    // Columna del NCA 1,0 (índice 10) tiene Ac 0 en la letra E (índice 4).
    const d = a - 14 + j + extra;
    let ac = tabla.celdas[d];
    if (ac !== undefined) {
      return { letra_plan: LETRAS[i], n: MUESTRA_NORMAL[j], ac, re: ac + 1 };
    }
    let haciaAbajo;
    if (d < 0 || tabla.abajo.includes(d)) haciaAbajo = true;
    else haciaAbajo = false; // posición de flecha ↑ o pasado el máximo de la fila
    if (sentidoFijo) haciaAbajo = sentidoFijo > 0;
    if (haciaAbajo && i >= LETRAS.length - 1) { haciaAbajo = false; sentidoFijo = -1; }
    if (!haciaAbajo && i <= 0) { haciaAbajo = true; sentidoFijo = 1; }
    i += haciaAbajo ? 1 : -1;
  }
  // No debería pasar con NCA de la norma; respaldo conservador.
  return { letra_plan: letra, n: MUESTRA_NORMAL[LETRAS.indexOf(letra)], ac: 0, re: 1 };
}

// Plan completo de un lote.
//   cantidadLote: N
//   opciones: { nivel, ncaMayores, ncaMenores, tipoInspeccion }
function calcularPlan(cantidadLote, opciones = {}) {
  const N = Math.max(1, parseInt(cantidadLote, 10) || 1);
  const nivel = normalizarNivel(opciones.nivel);
  const tipo = normalizarTipo(opciones.tipoInspeccion);
  const ncaMay = NCA_VALIDOS[indiceNca(opciones.ncaMayores != null ? opciones.ncaMayores : 1.0)];
  const ncaMen = NCA_VALIDOS[indiceNca(opciones.ncaMenores != null ? opciones.ncaMenores : 2.5)];
  const letra = obtenerLetraCodigo(N, nivel);
  const may = planDeClase(letra, ncaMay, tipo);
  const men = planDeClase(letra, ncaMen, tipo);
  const nTabla = Math.max(may.n, men.n);
  const n = Math.min(nTabla, N);
  return {
    plan_muestreo: 'Simple',
    tipo_inspeccion: tipo,
    nivel,
    letra,
    n,
    n_tabla: nTabla,
    cien_por_ciento: nTabla >= N,
    nca: { critico: 0, mayor: ncaMay, menor: ncaMen },
    ac: { critico: 0, mayor: may.ac, menor: men.ac },
    re: { critico: 1, mayor: may.re, menor: men.re },
    detalle: { mayor: may, menor: men },
  };
}

// Compatibilidad: el cálculo de siempre (Nivel II, Normal, NCA 1,0 / 2,5).
function calcularMuestreo(cantidadLote) {
  return calcularPlan(cantidadLote, {});
}

function evaluarDecision(defectosCriticos, defectosMayores, defectosMenores, isoPlan) {
  if (defectosCriticos >= isoPlan.re.critico) return 'Rechazado';
  if (defectosMayores >= isoPlan.re.mayor) return 'Rechazado';
  if (defectosMenores >= isoPlan.re.menor) return 'Rechazado';
  return 'Aceptado';
}

// Heurística de sugerencia de cambio de tipo de inspección
// (Normal/Reforzada/Reducida), basada en los últimos 10 muestreos "Final" de
// la referencia. No es el esquema de cambio formal del estándar ISO 2859-1
// (que exige conteos consecutivos exactos); es una aproximación simplificada,
// igual que en la app original. Recibe `db` ya como el wrapper async/await de
// este proyecto (db/connection.js), no el sqlite3 crudo de la app anterior.
async function sugerirPlan(db, referencia, planActual) {
  const rows = await db.all(
    `SELECT m.decision FROM iso_muestreos m
     JOIN iso_lotes l ON m.id_lote = l.id_lote
     WHERE l.referencia = ? AND m.tipo = 'Final'
     ORDER BY m.fecha_hora DESC LIMIT 10`,
    [referencia]
  );
  const total = rows.length;
  if (total === 0) return { sugerencia: 'Normal', motivo: 'Sin historial de auditorías finales' };

  const rechazados = rows.filter(r => r.decision === 'Rechazado').length;
  const aceptados = rows.filter(r => r.decision === 'Aceptado' || r.decision === 'Aceptado_con_obs').length;

  if (planActual === 'Reforzada') {
    if (aceptados >= 5) return { sugerencia: 'Normal', motivo: `${aceptados} lotes aceptados consecutivamente` };
    return { sugerencia: 'Reforzada', motivo: 'Aún en periodo de reforzada' };
  }
  if (planActual === 'Reducida') {
    if (rechazados >= 1) return { sugerencia: 'Normal', motivo: 'Rechazo detectado en plan reducido' };
    if (aceptados >= 10) return { sugerencia: 'Reducida', motivo: 'Continúa estable' };
    return { sugerencia: 'Normal', motivo: 'Volver a normal por precaución' };
  }
  // planActual === 'Normal' (o cualquier valor no reconocido, por seguridad)
  if (rechazados >= 2) return { sugerencia: 'Reforzada', motivo: `${rechazados} rechazos en los últimos ${total} lotes` };
  if (aceptados >= 10) return { sugerencia: 'Reducida', motivo: `${aceptados} lotes aceptados consecutivamente` };
  return { sugerencia: 'Normal', motivo: 'Histórico estable' };
}

module.exports = {
  calcularPlan,
  calcularMuestreo,
  evaluarDecision,
  sugerirPlan,
  obtenerLetraCodigo,
  normalizarNivel,
  normalizarTipo,
  NCA_VALIDOS,
  NIVELES,
  TIPOS_INSPECCION,
};
