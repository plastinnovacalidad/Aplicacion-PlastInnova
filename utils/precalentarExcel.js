'use strict';

// ======================== PRECALENTADO DE LOS EXCEL ========================
// Rendimiento (Fase 2, auditoría 10/12/2026): las pantallas de Lotes,
// Inventario, Productos no conformes y Producción leen sus libros de Excel
// directamente de P: (cientos de miles de filas). La primera persona que
// abre una de esas pantallas después de arrancar la app esperaba toda esa
// lectura; ahora se hace sola, por detrás, sin que nadie la pida.
//
// Cómo funciona:
//   1. Espera unos segundos a que el servidor quede atendiendo.
//   2. Si el bot de WhatsApp está activo, espera a que termine de conectarse
//      (hasta un máximo). Es importante: el bot y estas lecturas compiten por
//      la misma unidad de red y, si coinciden, WhatsApp Web no alcanza a
//      quedar listo (ver el comentario de ESPERA_PRIMER_ARRANQUE_MS en
//      whatsapp_bot_service.js). Si el bot no está activo o no conecta, se
//      sigue igual pasado el tope.
//   3. Calienta los cuatro módulos de a uno (no todos a la vez), para no
//      saturar la red ni el hilo principal.
//
// No cambia nada de lo que hacen esos módulos: llama a su listo(), que es la
// misma función que ya se dispara cuando alguien abre la pantalla. Si el
// módulo ya estaba leído (por ejemplo porque una persona lo abrió antes), no
// vuelve a leer nada. Los errores se avisan y no detienen el resto.
//
// Se puede desactivar con SIN_TAREAS_AUTOMATICAS=1 (igual que las demás
// tareas de arranque) y el tiempo del primer paso se ajusta con
// PRECALENTADO_ESPERA_MS.

const ESPERA_INICIAL_MS = (() => {
  const n = parseInt(process.env.PRECALENTADO_ESPERA_MS, 10);
  return Number.isFinite(n) && n >= 0 ? n : 20 * 1000;
})();

// Tope de espera a que el bot de WhatsApp quede conectado. Si se pasa, se
// calienta igual: es peor dejar la app sin datos que esperar al bot.
const ESPERA_MAXIMA_BOT_MS = 10 * 60 * 1000;
const REVISION_BOT_MS = 5 * 1000;

// Cada paso: cómo pedirlo y de dónde sacar cuántos registros quedaron.
const PASOS = [
  {
    id: 'lotes', nombre: 'Lotes (rendimiento)', modulo: () => require('./lotesDirecto'),
    cuenta: (e) => `${e.lotes} lote(s)`,
  },
  {
    id: 'inventario', nombre: 'Inventario de almacenes', modulo: () => require('./inventarioDirecto'),
    cuenta: (e) => `${e.codigos} código(s)`,
  },
  {
    id: 'pnc', nombre: 'Productos no conformes', modulo: () => require('./pncDirecto'),
    cuenta: (e) => `${e.registros} registro(s)`,
  },
  {
    id: 'produccion', nombre: 'Producción', modulo: () => require('./produccionDirecto'),
    cuenta: (e) => `${e.registros} registro(s)`,
  },
];

let temporizador = null;
let enCurso = null;
let ultimaCorrida = null;

const esperar = (ms) => new Promise((res) => { const t = setTimeout(res, ms); if (t.unref) t.unref(); });
const segundos = (ms) => `${Math.round(ms / 100) / 10} s`;

// ¿El bot de WhatsApp ya quedó conectado? Responde null cuando no hay bot
// que esperar (SIN_WHATSAPP=1 en las copias de prueba). Ojo: no se puede usar
// "el cliente ya existe" para decidir, porque el bot recién crea su cliente
// 2 minutos después de arrancar (ESPERA_PRIMER_ARRANQUE_MS).
function botListo() {
  if (process.env.SIN_WHATSAPP === '1') return null;
  try {
    const bot = require('../whatsapp_bot_service');
    if (typeof bot.estaListo !== 'function') return null;
    return !!bot.estaListo();
  } catch (e) {
    return null;
  }
}

async function esperarAlBot() {
  const t = Date.now();
  let avisado = false;
  while (Date.now() - t < ESPERA_MAXIMA_BOT_MS) {
    const listo = botListo();
    if (listo === null) return;            // no hay bot que esperar
    if (listo) {
      if (avisado) console.log(`✅ Bot de WhatsApp conectado. Se sigue con el precalentado (${segundos(Date.now() - t)} de espera).`);
      return;
    }
    if (!avisado) {
      console.log('⏳ Precalentado en espera: primero deja conectarse al bot de WhatsApp (comparten el disco de red).');
      avisado = true;
    }
    await esperar(REVISION_BOT_MS);
  }
  console.log('⚠️ El bot de WhatsApp no conectó a tiempo; se precalientan los Excel igual.');
}

async function ejecutar(esperaMs = ESPERA_INICIAL_MS) {
  if (enCurso) return enCurso;
  enCurso = (async () => {
    const inicio = Date.now();
    if (esperaMs > 0) await esperar(esperaMs);

    await esperarAlBot();

    const detalle = [];
    let fallos = 0;
    for (const paso of PASOS) {
      const t = Date.now();
      try {
        const modulo = paso.modulo();
        await modulo.listo();
        const ms = Date.now() - t;
        let cuenta = '';
        try { cuenta = paso.cuenta(modulo.estado() || {}); } catch (e) { cuenta = 'sin datos'; }
        detalle.push({ id: paso.id, ok: true, ms, cuenta });
        console.log(`📑 ${paso.nombre}: listo en ${segundos(ms)} (${cuenta}).`);
      } catch (e) {
        fallos++;
        detalle.push({ id: paso.id, ok: false, ms: Date.now() - t, error: e.message });
        console.error(`⚠️ ${paso.nombre}: no se pudo leer (${e.message}). El módulo sigue funcionando como antes.`);
      }
    }

    ultimaCorrida = {
      cuando: new Date().toISOString(),
      ms: Date.now() - inicio,
      fallos,
      detalle,
    };
    console.log(fallos
      ? `⚠️ Precalentado terminado con ${fallos} problema(s) en ${segundos(ultimaCorrida.ms)}.`
      : `✅ Precalentado de Excel terminado en ${segundos(ultimaCorrida.ms)}.`);
    return ultimaCorrida;
  })().finally(() => { enCurso = null; });
  return enCurso;
}

// Se llama al arrancar la app, después de que el servidor ya atiende.
function programar(esperaMs = ESPERA_INICIAL_MS) {
  if (temporizador) return;
  temporizador = setTimeout(() => {
    temporizador = null;
    ejecutar(0).catch((e) => console.error('⚠️ Precalentado de Excel:', e.message));
  }, esperaMs);
  if (temporizador.unref) temporizador.unref();
}

function estado() {
  return {
    programado: !!temporizador,
    enCurso: !!enCurso,
    ultimaCorrida,
  };
}

module.exports = { PASOS, programar, ejecutar, estado };
