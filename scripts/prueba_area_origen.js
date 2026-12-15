// Prueba de la función que asigna el área origen de un rechazo
// (utils/flujoRechazos.js, mapa de flujo de rechazos del Tablero de calidad).
// No toca la base de datos ni los archivos: usa la tabla de prefijos por
// defecto (la que carga la MIGRACIÓN #96).
//
// Uso (en la carpeta de la app):  node scripts/prueba_area_origen.js
// Termina con código 0 si todo pasa y 1 si algún caso falla.
'use strict';
const assert = require('assert');
const { asignarAreaOrigen, indicePrefijos, partirMotivo, PREFIJOS_POR_DEFECTO, semanaAnterior } = require('../utils/flujoRechazos');

const idx = indicePrefijos(PREFIJOS_POR_DEFECTO);
// [motivo, archivo que lo detectó, área origen esperada, ¿detectado en casa?]
const CASOS = [
  // Regla 1: el prefijo dice el área origen.
  ['S5 - Falta Estaño', 'f1', 'Superficie', false],
  ['S5 - Falta Estaño', 'cab', 'Superficie', false],
  ['I12 - Chispeado', 'iny', 'Inyección', true],
  ['I12 - Chispeado', 'f2', 'Inyección', false],
  ['PT16-PISTA UNIDA', 'f2', 'Proveedor tarjetas', false],          // sin espacios
  ['pt16 - pista unida', 'f1', 'Proveedor tarjetas', false],        // minúsculas
  ['AWG3 - Medida inadecuada', 'cab', 'Problemas de cable', false], // AWG antes que A
  ['A2 - Aro rayado', 'f1', 'Aros metálicos', false],
  ['PE1 - Mal ensamblado', 'f3', 'Pre ensamble', false],            // PE antes que P
  ['PL4 - Led apagado', 'f1', 'Proveedor led', false],
  ['PR2 - Tornillo malo', 'f2', 'Proveedor tornillos', false],
  ['T3 - Mal metalizado', 'f1', 'Metalizado', false],
  ['R1 - Resina', 'f2', 'Resina', false],
  ['C4 - Cromo manchado', 'f1', 'Cromo', false],
  // Regla 2: M (mala manipulación) es del área que lo detectó, en casa.
  ['M1 - Golpe', 'f2', 'Fábrica 2', true],
  ['M1 - Golpe', 'iny', 'Inyección', true],
  // Regla 3: lo que detectan las cromadoras va a Cromo, en casa.
  ['I12 - Chispeado', 'loc', 'Cromo', true],
  ['S5 - Falta Estaño', 'int', 'Cromo', true],
  ['', 'loc', 'Cromo', true],
  // Regla 4: K detectado en Cableado es de Cableado, en casa.
  ['K2 - Mal ponchado', 'cab', 'Cableado', true],
  ['K2 - Mal ponchado', 'f1', 'Cableado', false],
  // Regla 5: prefijos que no están en la tabla y filas sin motivo.
  ['Tr1 - Mal Troquelado', 'f2', 'Sin asignar (TR)', false],         // TR no es T
  ['XYZ9 - Algo', 'f1', 'Sin asignar (XYZ)', false],
  ['', 'f1', 'Sin motivo', false],
  [null, 'iny', 'Sin motivo', false],
];

let fallos = 0;
for (const [motivo, archivo, origen, casa] of CASOS) {
  const r = asignarAreaOrigen(motivo, archivo, idx);
  try {
    assert.strictEqual(r.origen, origen);
    assert.strictEqual(r.casa, casa);
    console.log(`✔ ${JSON.stringify(motivo)} (${r.detecta}) → ${r.origen}${r.casa ? ' · en casa' : ''}`);
  } catch (e) {
    fallos++;
    console.error(`✘ ${JSON.stringify(motivo)} (${archivo}): esperado ${origen}${casa ? ' en casa' : ''}, salió ${r.origen}${r.casa ? ' en casa' : ''}`);
  }
}

// Código y nombre del problema.
try {
  assert.deepStrictEqual(partirMotivo('PT16-PISTA UNIDA'), { prefijo: 'PT', codigo: 'PT16', nombre: 'PISTA UNIDA' });
  assert.deepStrictEqual(partirMotivo('  i12 -  Chispeado '), { prefijo: 'I', codigo: 'I12', nombre: 'Chispeado' });
  assert.deepStrictEqual(partirMotivo('Tr1 - Mal Troquelado'), { prefijo: 'TR', codigo: 'TR1', nombre: 'Mal Troquelado' });
  console.log('✔ código y nombre del motivo');
} catch (e) { fallos++; console.error('✘ código y nombre del motivo:', e.message); }

// Semana anterior completa (lunes a domingo).
try {
  assert.deepStrictEqual(semanaAnterior('2026-12-09'), { desde: '2026-11-30', hasta: '2026-12-06' }); // miércoles
  assert.deepStrictEqual(semanaAnterior('2026-12-07'), { desde: '2026-11-30', hasta: '2026-12-06' }); // lunes
  assert.deepStrictEqual(semanaAnterior('2026-12-13'), { desde: '2026-11-30', hasta: '2026-12-06' }); // domingo
  console.log('✔ semana anterior (lunes a domingo)');
} catch (e) { fallos++; console.error('✘ semana anterior:', e.message); }

console.log(fallos ? `\n${fallos} caso(s) fallaron.` : `\nTodo bien: ${CASOS.length + 2} pruebas.`);
process.exit(fallos ? 1 : 0);
