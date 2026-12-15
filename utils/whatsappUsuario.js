// ======================== ENVÍO AL WHATSAPP DEL USUARIO ========================
// Pedido por Julio (02/12/2026): al guardar en los módulos de Calidad, el bot
// de WhatsApp de la app le manda el documento (imagen o PDF) a quien guardó,
// al teléfono de su usuario (Gestión -> Usuarios). Reemplaza los botones de
// "Compartir" (que en las tablets con http:// no podían adjuntar archivos).
//
// - El guardado NUNCA depende de esto: si el usuario no tiene teléfono o el
//   bot no está conectado, el registro queda guardado igual y solo se avisa.
// - enviarEnSegundoPlano(): revisa al momento si hay teléfono y manda el
//   archivo por detrás (no hace esperar a la tablet). Devuelve
//   { programado: true } o { programado: false, motivo }.
// - enviarAhora(): espera el resultado (botón "Enviar a mi WhatsApp").
//   Devuelve { enviado, motivo }.
// El módulo del bot se pide al momento de usarlo (require perezoso), igual
// que en app_circuitos.js, para no cargarlo al arrancar las rutas.
const usuarios = require('../data/usuarios');

const SIN_TELEFONO = 'Tu usuario no tiene teléfono de WhatsApp. Agrégalo en Gestión → Usuarios.';

async function telefonoDe(usuario) {
  if (!usuario || !usuario.id) return null;
  const u = await usuarios.buscarUsuarioPorId(usuario.id);
  const tel = u && String(u.telefono || '').trim();
  return tel || null;
}

function bot() {
  return require('../whatsapp_bot_service');
}

// archivo: { ruta } | { buffer, mimetype, nombre } | null (solo texto).
// También acepta un arreglo de archivos (Novedades de planta: la imagen del
// reporte y las fotos adjuntas). La primera imagen lleva el pie y las demás
// se envían sin texto.
async function enviarA(telefono, archivo, pie) {
  const w = bot();
  const lista = (Array.isArray(archivo) ? archivo : [archivo]).filter(Boolean);
  if (!lista.length) {
    if (typeof w.enviarTextoA !== 'function') return { enviado: false, motivo: 'El envío por WhatsApp no está disponible.' };
    return (await w.enviarTextoA(telefono, pie)) || { enviado: false, motivo: 'No se pudo enviar por WhatsApp' };
  }
  if (typeof w.enviarArchivoConPie !== 'function') return { enviado: false, motivo: 'El envío por WhatsApp no está disponible.' };
  let enviados = 0;
  let motivo = '';
  for (let i = 0; i < lista.length; i++) {
    const r = (await w.enviarArchivoConPie(telefono, lista[i], i === 0 ? pie : null))
      || { enviado: false, motivo: 'No se pudo enviar por WhatsApp' };
    if (r.enviado) enviados++;
    else if (!motivo) motivo = r.motivo || 'No se pudo enviar por WhatsApp';
  }
  if (enviados === lista.length) return { enviado: true };
  return {
    enviado: false,
    motivo: enviados ? `Se enviaron ${enviados} de ${lista.length} archivos. ${motivo}` : motivo,
  };
}

async function enviarAhora(usuario, archivo, pie) {
  const tel = await telefonoDe(usuario);
  if (!tel) return { enviado: false, motivo: SIN_TELEFONO, sinTelefono: true };
  return enviarA(tel, archivo, pie);
}

// obtenerArchivo puede ser el archivo o una función (async) que lo arma; así
// el PDF se genera por detrás, después de responder.
async function enviarEnSegundoPlano(usuario, obtenerArchivo, pie, etiqueta) {
  let tel = null;
  try { tel = await telefonoDe(usuario); } catch (e) { tel = null; }
  if (!tel) return { programado: false, motivo: SIN_TELEFONO };
  setImmediate(async () => {
    try {
      const archivo = typeof obtenerArchivo === 'function' ? await obtenerArchivo() : obtenerArchivo;
      const r = await enviarA(tel, archivo, pie);
      if (r && r.enviado) console.log(`📲 ${etiqueta || 'Documento'} enviado por WhatsApp a ${usuario.nombre || 'usuario ' + usuario.id}.`);
      else console.error(`⚠️ ${etiqueta || 'Documento'} no se envió por WhatsApp a ${usuario.nombre || 'usuario ' + usuario.id}: ${(r && r.motivo) || 'sin motivo'}`);
    } catch (e) {
      console.error(`⚠️ ${etiqueta || 'Documento'} no se envió por WhatsApp:`, e.message);
    }
  });
  return { programado: true };
}

module.exports = { enviarAhora, enviarEnSegundoPlano, SIN_TELEFONO };
