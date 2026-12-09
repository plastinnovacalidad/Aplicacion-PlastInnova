const fs = require('fs');
const path = require('path');
const { CARPETAS_FOTOS, OBSOLETAS_DIR } = require('../settings/paths');

// ======================== HELPERS DE ARCHIVOS ========================
// Auditoría 01/12/2026 (H-12): las búsquedas recursivas ya no se caen por
// una carpeta sin permiso o un archivo que desaparece a mitad del recorrido
// (esa entrada se omite), no entran dos veces en la misma carpeta real
// (enlaces o uniones que forman un ciclo) y no bajan más de
// PROFUNDIDAD_MAXIMA niveles. Lo que devuelven es igual que antes.
const PROFUNDIDAD_MAXIMA = 10;

function rutaReal(dir) {
  try { return fs.realpathSync(dir); } catch (e) { return path.resolve(dir); }
}

function leerCarpeta(dir) {
  try { return fs.readdirSync(dir); } catch (e) { return []; }
}

function buscarEnDir(dir, nombreArchivo, profundidad = 0, visitadas = new Set()) {
  if (profundidad > PROFUNDIDAD_MAXIMA) return null;
  const real = rutaReal(dir);
  if (visitadas.has(real)) return null;
  visitadas.add(real);
  const buscado = nombreArchivo.toLowerCase();
  for (const item of leerCarpeta(dir)) {
    const fullPath = path.join(dir, item);
    let stat;
    try { stat = fs.statSync(fullPath); } catch (e) { continue; }
    if (stat.isDirectory()) {
      const encontrado = buscarEnDir(fullPath, nombreArchivo, profundidad + 1, visitadas);
      if (encontrado) return encontrado;
    } else if (item.toLowerCase() === buscado) {
      return fullPath;
    }
  }
  return null;
}

// Rendimiento (01/12/2026): caché de búsquedas FALLIDAS. Cuando una foto
// guardada ya no está en su ruta, se busca por nombre recorriendo las
// carpetas de fotos (lento, sobre todo en E:\ y la NAS). Si ese nombre no
// apareció, durante BUSQUEDA_FALLIDA_TTL_MS se responde "no está" sin volver
// a recorrer el disco. Pasado ese tiempo se busca de nuevo (así aparece una
// foto que se haya copiado después). Lo que sí se encuentra no se guarda:
// se busca siempre. Máximo MAX_BUSQUEDAS_FALLIDAS nombres en memoria.
const BUSQUEDA_FALLIDA_TTL_MS = 5 * 60 * 1000;
const MAX_BUSQUEDAS_FALLIDAS = 500;
const busquedasFallidas = new Map(); // clave -> vence (ms)

function claveBusqueda(nombreArchivo, carpetas) {
  return String(nombreArchivo).toLowerCase() + '|' + carpetas.map(c => path.resolve(c).toLowerCase()).join('|');
}

function buscarArchivoRecursivo(nombreArchivo, carpetas = CARPETAS_FOTOS) {
  const clave = claveBusqueda(nombreArchivo, carpetas);
  const vence = busquedasFallidas.get(clave);
  if (vence !== undefined) {
    if (Date.now() < vence) return null;
    busquedasFallidas.delete(clave);
  }
  for (const carpeta of carpetas) {
    if (!fs.existsSync(carpeta)) continue;
    const resultado = buscarEnDir(carpeta, nombreArchivo);
    if (resultado) return resultado;
  }
  if (busquedasFallidas.size >= MAX_BUSQUEDAS_FALLIDAS) {
    busquedasFallidas.delete(busquedasFallidas.keys().next().value); // la más vieja
  }
  busquedasFallidas.set(clave, Date.now() + BUSQUEDA_FALLIDA_TTL_MS);
  return null;
}

function escanearRecursivo(dir, extensiones = /\.(jpg|jpeg|png|gif|bmp|webp|tiff)$/i, profundidad = 0, visitadas = new Set()) {
  const rutas = [];
  if (profundidad > PROFUNDIDAD_MAXIMA || !fs.existsSync(dir)) return rutas;
  const real = rutaReal(dir);
  if (visitadas.has(real)) return rutas;
  visitadas.add(real);
  for (const item of leerCarpeta(dir)) {
    const fullPath = path.join(dir, item);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) rutas.push(...escanearRecursivo(fullPath, extensiones, profundidad + 1, visitadas));
      else if (extensiones.test(item)) rutas.push(fullPath);
    } catch(e) {}
  }
  return rutas;
}

// Pausa sin gastar CPU (auditoría 01/12/2026, H-12): antes era un ciclo
// "while" que dejaba el procesador al 100 % mientras esperaba. Atomics.wait
// duerme el hilo el tiempo indicado. moverArchivo sigue siendo sincrónica
// (la usan más de 20 rutas así) y solo espera cuando el archivo está
// bloqueado (EBUSY/EPERM), igual que antes.
const ESPERA_COMPARTIDA = new Int32Array(new SharedArrayBuffer(4));
function dormir(ms) {
  Atomics.wait(ESPERA_COMPARTIDA, 0, 0, ms);
}

function moverArchivo(origen, destino) {
  function reintentar(fn, intentos = 10, delay = 50) {
    for (let i = 0; i < intentos; i++) {
      try { fn(); return; }
      catch (e) {
        const esBusy = e.code === 'EBUSY' || e.code === 'EPERM';
        if (esBusy && i < intentos - 1) {
          console.log(`⏳ ${e.code} en ${path.basename(origen)}, reintentando (${i + 1}/${intentos})...`);
          dormir(delay);
          delay = Math.min(delay * 1.5, 500);
          continue;
        }
        throw e;
      }
    }
  }

  try {
    // Intentar rename primero (atómico, no deja handles abiertos)
    reintentar(() => fs.renameSync(origen, destino));
  } catch (e) {
    // Fallback: copy + unlink (para diferentes unidades / dispositivos)
    reintentar(() => fs.copyFileSync(origen, destino));
    reintentar(() => fs.unlinkSync(origen));
  }
}

// Rendimiento (01/12/2026): misma idea que moverArchivo (renombrar con los
// mismos reintentos si el archivo está ocupado, o copiar y borrar si son
// unidades distintas), pero sin bloquear el servidor mientras espera. La
// usan los archivados de PDF a la NAS (SNC).
async function moverArchivoAsync(origen, destino) {
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  async function reintentar(fn, intentos = 10, delay = 50) {
    for (let i = 0; i < intentos; i++) {
      try { return await fn(); }
      catch (e) {
        const esBusy = e.code === 'EBUSY' || e.code === 'EPERM';
        if (esBusy && i < intentos - 1) {
          console.log(`⏳ ${e.code} en ${path.basename(origen)}, reintentando (${i + 1}/${intentos})...`);
          await esperar(delay);
          delay = Math.min(delay * 1.5, 500);
          continue;
        }
        throw e;
      }
    }
  }
  try {
    await reintentar(() => fs.promises.rename(origen, destino));
  } catch (e) {
    await reintentar(() => fs.promises.copyFile(origen, destino));
    await reintentar(() => fs.promises.unlink(origen));
  }
}

function sanitizeFilename(str) {
  return str.replace(/[^a-zA-Z0-9]/g, '-');
}

function nombreBaseParaArchivo(codigoBase) {
  // Quita el prefijo "SUP/" al inicio (insensible a mayúsculas/minúsculas)
  return codigoBase.replace(/^SUP\//i, '');
}

function obtenerCarpetaDestino(req) {
  // Antes existía una opción "ruta_personalizada": si venía en el body, se
  // usaba tal cual como carpeta destino con solo comprobar que existiera en
  // disco — sin pasar por CARPETAS_FOTOS. Ninguna pantalla del sistema
  // llegó a mandar ese campo (se buscó en todo Public/*.html y no aparece
  // en ningún formulario), así que en la práctica era una puerta abierta de
  // más: cualquiera con permiso para subir un plano/foto podía mandar esa
  // ruta apuntando a Public/ (u otra carpeta cualquiera del servidor) y
  // salirse de las carpetas permitidas. Se quita: solo queda la selección
  // por carpeta_idx, que sí está limitada a CARPETAS_FOTOS.
  const idx = parseInt(req.body.carpeta_idx || '1', 10);
  const carpeta = CARPETAS_FOTOS[idx] || CARPETAS_FOTOS[1];
  if (!carpeta || !fs.existsSync(carpeta)) {
    const error = new Error('Carpeta destino no disponible');
    error.publico = true; // mensaje para la persona (ver middleware/errores.js)
    throw error;
  }
  return carpeta;
}

// Borra de uploads/obsoletas los archivos (fotos y planos reemplazados por
// una versión nueva) con más de `diasRetencion` días de antigüedad. Se llama
// una vez al arrancar el servidor y luego cada 24 horas (ver
// app_circuitos.js), así que puede correr muchas veces sin problema: cada
// vez solo borra lo que ya pasó el tiempo de retención, nunca más.
//
// Rendimiento (01/12/2026): ahora es asíncrona (devuelve una promesa con la
// cantidad borrada) y recorre los archivos de a uno (sin Promise.all), para
// no detener el servidor mientras revisa la carpeta. La regla es la misma:
// se borra cada archivo cuya fecha de modificación tenga más de
// `diasRetencion` días; las carpetas no se borran; si un archivo falla se
// avisa y se sigue con el resto.
async function limpiarObsoletas(diasRetencion = 90) {
  let borrados = 0;
  try { await fs.promises.access(OBSOLETAS_DIR); } catch (e) { return borrados; }
  const limiteMs = diasRetencion * 24 * 60 * 60 * 1000;
  const ahora = Date.now();

  async function recorrer(dir) {
    for (const item of await fs.promises.readdir(dir)) {
      const fullPath = path.join(dir, item);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (stat.isDirectory()) {
          await recorrer(fullPath);
        } else if (ahora - stat.mtimeMs > limiteMs) {
          await fs.promises.unlink(fullPath);
          borrados++;
        }
      } catch (e) {
        console.error(`⚠️ No se pudo revisar/borrar ${fullPath}:`, e.message);
      }
    }
  }

  await recorrer(OBSOLETAS_DIR);
  return borrados;
}

module.exports = {
  buscarEnDir,
  buscarArchivoRecursivo,
  escanearRecursivo,
  moverArchivo,
  moverArchivoAsync,
  sanitizeFilename,
  nombreBaseParaArchivo,
  obtenerCarpetaDestino,
  limpiarObsoletas,
};
