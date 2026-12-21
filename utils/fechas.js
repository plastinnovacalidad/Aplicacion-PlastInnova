function ahoraISO() {
  return new Date().toISOString();
}

// Fecha de reporte de garantia -> AAAA-MM-DD (o '' si no se puede leer).
// Acepta AAAA-MM-DD (con o sin hora) y D/M/AAAA, las dos formas que hay en
// la tabla. Anos antes de 2020 se tratan como mal escritas, igual que en el
// CSV y en el reporte de garantias.
function normalizarFechaReporte(texto) {
  const t = String(texto == null ? '' : texto).trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  let a, mes, d;
  if (m) { a = +m[1]; mes = +m[2]; d = +m[3]; }
  else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) { d = +m[1]; mes = +m[2]; a = +m[3]; }
  else return '';
  if (!Number.isInteger(a) || a < 2020 || a > 9999 || mes < 1 || mes > 12 || d < 1) return '';
  if (d > new Date(Date.UTC(a, mes, 0)).getUTCDate()) return '';
  return `${String(a).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

module.exports = { ahoraISO, normalizarFechaReporte };
