const express = require('express');
const fs = require('fs');
const path = require('path');

const { CARPETAS_FOTOS, OBSOLETAS_DIR } = require('../settings/paths');
const { validarToken, requerirPermiso, requerirPermisoAlternativo } = require('../middleware/auth');

// 04/12/2026 (pedido por Julio): Crear referencia aparece con cualquiera de
// sus permisos (crear, editar, subir versiones o eliminar). Para trabajar ahí
// hace falta poder LEER la lista de referencias y su foto, así que estas
// consultas aceptan también esos permisos. Guardar y eliminar siguen pidiendo
// su permiso propio, igual que antes.
const puedeLeerReferencias = requerirPermisoAlternativo(['referencias.ver', 'referencias.crear', 'referencias.editar', 'versiones.crear', 'referencias.eliminar']);
const { upload } = require('../utils/upload');
const { sanitizeFilename, nombreBaseParaArchivo, obtenerCarpetaDestino, moverArchivo, buscarArchivoRecursivo, escanearRecursivo } = require('../utils/archivos');
const { aplicarMarcaDeAgua } = require('../utils/logo');
const { validarOBorrar } = require('../utils/validarArchivo');
const { siguienteVersionAutomatica } = require('../utils/versiones');
const { asyncHandler, responderError } = require('../middleware/errores');
const { enTransaccion, getDb } = require('../db/connection');
const refData = require('../data/referencias');
const valoresData = require('../data/valoresCableado');
const indiceFotos = require('../utils/indiceFotos');

const router = express.Router();

// 14/12/2026: buscador de fotos en las carpetas (ver routes/fotosDisco.js).
router.use(require('./fotosDisco'));

// ======================== FOTOS: "SEÑALAR" EN VEZ DE SUBIR ========================
// 14/12/2026 (pedido por Julio): las fotos del circuito se ponen A MANO en
// su carpeta y desde la app solo se señala cuál usar. Por eso, en Crear,
// Nueva versión y Modificación de versión:
//  - La foto señalada (body.foto_id, del buscador) se usa donde está: la
//    app no la copia, no la renombra y no la mueve.
//  - La foto anterior NUNCA se mueve ni se borra de su carpeta: solo se
//    guarda una copia en uploads/obsoletas para el historial.
//  - Solo si la foto no está en la carpeta se puede subir (opción de
//    respaldo): se guarda en la carpeta de circuitos con un nombre libre,
//    sin pisar ningún archivo que ya exista.

// Nombre que no exista en la carpeta: "1028_V2.jpg", si ya existe
// "1028_V2 (2).jpg", etc.
function rutaLibre(carpeta, base, ext) {
  let ruta = path.join(carpeta, base + ext);
  for (let n = 2; fs.existsSync(ruta); n++) ruta = path.join(carpeta, `${base} (${n})${ext}`);
  return ruta;
}

// Copia la foto a uploads/obsoletas (la original se queda donde está).
// Devuelve la ruta de la copia, o null si la foto no existe en disco.
function copiarAObsoletas(ruta, sufijo = '') {
  if (!ruta || !fs.existsSync(ruta)) return null;
  if (!fs.existsSync(OBSOLETAS_DIR)) fs.mkdirSync(OBSOLETAS_DIR, { recursive: true });
  const fechaSufijo = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const ext = path.extname(ruta);
  const destino = rutaLibre(OBSOLETAS_DIR, path.basename(ruta, ext) + '_' + fechaSufijo + sufijo, ext);
  fs.copyFileSync(ruta, destino);
  return destino;
}

// La foto señalada en el buscador (body.foto_id). null si no se señaló.
async function fotoSenalada(req) {
  const id = String((req.body && req.body.foto_id) || '').trim();
  if (!id) return null;
  const f = await indiceFotos.porId('circuito', id);
  if (!f) {
    const error = new Error('No se encontró la foto señalada en la carpeta (¿la movieron o le cambiaron el nombre?). Toca "Actualizar lista" y vuelve a escogerla.');
    error.status = 404;
    error.publico = true;
    throw error;
  }
  return f.ruta;
}

function borrarTemporal(req) {
  if (req.file && fs.existsSync(req.file.path)) { try { fs.unlinkSync(req.file.path); } catch (e) { /* se limpia solo */ } }
}

// Reemplaza a refData.retirarOtrasVersionesActivas() en los dos lugares que
// la usaban como "red de seguridad" (crear nueva versión / modificar
// versión actual): antes esa red solo cambiaba el estado en la base de
// datos de cualquier OTRA fila que hubiera quedado 'activa' por error, pero
// dejaba su archivo de foto tal cual estaba, en la carpeta de fotos activas
// — con el tiempo esas fotos huérfanas se iban acumulando ahí mezcladas con
// las de verdad vigentes. Ahora, igual que ya se hace con la versión
// "principal" que se retira más arriba en cada ruta, se mueve cada foto a
// obsoletas si todavía existe en disco antes de marcar la fila.
async function retirarOtrasVersionesActivasConArchivos(referenciaId, idQueQuedaActiva) {
  const strays = await refData.listarOtrasVersionesActivas(referenciaId, idQueQuedaActiva);
  for (const stray of strays) {
    const r = await enviarFotoAObsoletas(stray.imagen_ruta, '_huerfana', stray.id);
    if (r.destino) await refData.marcarVersionObsoletaConRuta(r.destino, stray.id);
    else await refData.marcarVersionObsoleta(stray.id);
  }
}

// Foto que deja de usarse: desde el 14/12/2026 solo se COPIA a
// uploads/obsoletas (antes se movía). Las fotos se ponen a mano en su
// carpeta, así que la app no las saca de ahí; además, borrar una foto de P:
// que alguien tiene abierta fallaba con "EBUSY".
// Devuelve { destino, movida: false, motivo } como antes.
async function enviarFotoAObsoletas(ruta, sufijo) {
  if (!ruta || !fs.existsSync(ruta)) return { destino: null, movida: false, motivo: 'no existe en disco' };
  try {
    return { destino: copiarAObsoletas(ruta, sufijo), movida: false, motivo: null };
  } catch (e) {
    return { destino: null, movida: false, motivo: `no se pudo copiar a obsoletas (${e.code || e.message})` };
  }
}

// ======================== REFERENCIAS Y VERSIONES ========================

router.post('/referencias', validarToken, requerirPermiso('referencias.crear'), upload.single('imagen'), async (req, res) => {
  const { codigo_base, motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (!codigo_base) { borrarTemporal(req); return res.status(400).json({ error: 'codigo_base requerido' }); }
  // 14/12/2026: la foto se señala en la carpeta (foto_id); subirla queda
  // como respaldo (req.file).
  let rutaSenalada = null;
  try { rutaSenalada = await fotoSenalada(req); }
  catch (e) { borrarTemporal(req); return responderError(req, res, e); }
  if (rutaSenalada) borrarTemporal(req);
  else {
    if (!req.file) return res.status(400).json({ error: 'Señala la foto del circuito en la carpeta (o súbela si no está)' });
    if (!(await validarOBorrar(req, res, req.file.path))) return;
  }

  let carpetaDestino = null;
  if (!rutaSenalada) {
    try { carpetaDestino = obtenerCarpetaDestino(req); }
    catch (e) { borrarTemporal(req); return responderError(req, res, e); }
  }

  try {
    const { refId, destinoFinal, versionId } = await enTransaccion(async () => {
      const existente = await refData.existeReferenciaPorCodigo(codigo_base);
      if (existente) {
        // 02/12/2026 (Julio): si la que existe está en la papelera (borrado
        // suave), se dice para que la restaure en vez de crearla de nuevo.
        const previa = await refData.buscarReferenciaPorId(existente.id);
        const error = new Error(previa && previa.activa === 0
          ? 'Esa referencia está eliminada. Restáurala desde la papelera de Crear referencias para volver a usarla.'
          : 'Ya existe esa referencia');
        error.status = 409;
        throw error;
      }

      const resultRef = await refData.crearReferencia(codigo_base, usuarioId);
      const refId = resultRef.lastID;

      let destinoFinal = rutaSenalada;
      if (!destinoFinal) {
        const ext = path.extname(req.file.originalname);
        destinoFinal = rutaLibre(carpetaDestino, sanitizeFilename(nombreBaseParaArchivo(codigo_base)) + '_V1', ext);
        moverArchivo(req.file.path, destinoFinal);
      }

      const resultVersion = await refData.crearVersion(refId, 'V1', destinoFinal, 'activa', usuarioId, 1);
      const versionId = resultVersion.lastID;

      await refData.insertarSeguimientoCambios(
        refId, 'creacion',
        { accion: rutaSenalada ? 'Referencia creada (foto señalada en la carpeta)' : 'Referencia creada', codigo_base, version: 'V1', imagen_ruta: destinoFinal },
        usuarioId, motivo || null
      );

      return { refId, destinoFinal, versionId };
    });
    if (!rutaSenalada) indiceFotos.agregar('circuito', destinoFinal);

    // version_id se incluye para que la pantalla de Crear Referencia pueda,
    // en el mismo flujo, guardar de una vez los valores eléctricos y la
    // configuración de cableado de esta V1 recién creada (PUT a
    // /api/valores-cableado/productos/:version_id) sin tener que volver a
    // consultar nada.
    res.status(201).json({ success: true, referencia: { id: refId, codigo_base }, version: 'V1', version_id: versionId, imagen_ruta: destinoFinal });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, error);
  }
});

// Crear nueva versión usando código_base (para el panel de edición)
router.post('/referencias-codigo/:codigo_base/versiones', validarToken, requerirPermiso('versiones.crear'), upload.single('imagen'), async (req, res) => {
  // Express ya decodifica req.params.codigo_base una vez al enrutar la
  // petición (incluso "%2F" en un segmento con nombre, como ya se
  // documentó en routes/valoresCableado.js) — volver a llamar
  // decodeURIComponent() acá lo decodificaba una SEGUNDA vez. Mientras el
  // código no tuviera un "%" de verdad esto no se notaba, pero un código
  // con un "%" suelto (ej. "SUP-50%-OFF") hacía que este decode extra
  // lanzara "URI malformed" y la petición fallara con un error genérico.
  const codigoBase = req.params.codigo_base || '';
  const { motivo, version: versionManual } = req.body;
  const usuarioId = req.usuario.id;

  if (!codigoBase) { borrarTemporal(req); return res.status(400).json({ error: 'codigo_base requerido' }); }
  if (!motivo || !motivo.trim()) { borrarTemporal(req); return res.status(400).json({ error: 'El motivo del cambio es obligatorio' }); }
  // 14/12/2026: foto señalada en la carpeta (foto_id) o, de respaldo, subida.
  let rutaSenalada = null;
  try { rutaSenalada = await fotoSenalada(req); }
  catch (e) { borrarTemporal(req); return responderError(req, res, e); }
  if (rutaSenalada) borrarTemporal(req);
  else {
    if (!req.file) return res.status(400).json({ error: 'Señala la foto de la nueva versión en la carpeta (o súbela si no está)' });
    if (!(await validarOBorrar(req, res, req.file.path))) return;
  }

  let carpetaDestino = null;
  if (!rutaSenalada) {
    try { carpetaDestino = obtenerCarpetaDestino(req); }
    catch (e) { borrarTemporal(req); return responderError(req, res, e); }
  }

  try {
    const { resultVer, nuevaVersion, destinoFinal } = await enTransaccion(async () => {
      const ref = await refData.buscarReferenciaPorCodigo(codigoBase);
      if (!ref) {
        const error = new Error('Referencia no encontrada');
        error.status = 404;
        throw error;
      }
      if (ref.activa === 0) {
        const error = new Error('Esta referencia está eliminada. Restáurela antes de subirle una nueva versión.');
        error.status = 409;
        throw error;
      }
      const referenciaId = ref.id;

      const versionActiva = await refData.buscarVersionActivaMasReciente(referenciaId);

      let nuevaVersion = 'V1';
      if (versionManual && versionManual.trim()) {
        const vTrim = versionManual.trim().toUpperCase();
        if (!/^V\d+$/i.test(vTrim)) {
          const error = new Error('El número de versión debe tener formato V1, V2, V3...');
          error.status = 400;
          throw error;
        }
        const existeVer = await refData.existeVersion(referenciaId, vTrim);
        if (existeVer) {
          const error = new Error(`Ya existe la versión ${vTrim} para esta referencia`);
          error.status = 409;
          throw error;
        }
        nuevaVersion = vTrim;
      } else {
        nuevaVersion = siguienteVersionAutomatica(versionActiva);
      }

      // OJO: antes esto solo marcaba la versión anterior como 'obsoleta'
      // cuando tenía un imagen_ruta con contenido — si venía vacío (como
      // pasa en versiones importadas de la app vieja de Valores y
      // Cableado), la versión anterior se quedaba marcada 'activa' para
      // siempre, y con el tiempo una misma referencia terminaba con varias
      // versiones "activas" a la vez, cada una mostrando algo distinto
      // según qué consulta se usara para preguntarlo. Ahora se marca
      // obsoleta siempre que exista una versionActiva, tenga o no foto
      // guardada; mover el archivo a obsoletas solo aplica si en verdad
      // hay un archivo en disco que mover.
      let rutaObsoleta = null;
      if (versionActiva) {
        const r = await enviarFotoAObsoletas(versionActiva.imagen_ruta, '', versionActiva.id);
        if (r.destino) {
          rutaObsoleta = r.destino;
          await refData.marcarVersionObsoletaConRuta(r.destino, versionActiva.id);
        } else {
          await refData.marcarVersionObsoleta(versionActiva.id);
        }
        if (r.motivo && versionActiva.imagen_ruta) console.log(`📁 Foto anterior de ${codigoBase} (${versionActiva.imagen_ruta}): ${r.motivo}`);
      }

      let destinoFinal = rutaSenalada;
      if (!destinoFinal) {
        const ext = path.extname(req.file.originalname);
        destinoFinal = rutaLibre(carpetaDestino, sanitizeFilename(nombreBaseParaArchivo(ref.codigo_base)) + '_' + nuevaVersion, ext);
        moverArchivo(req.file.path, destinoFinal);
      }

      const resultVer = await refData.crearVersion(referenciaId, nuevaVersion, destinoFinal, 'activa', usuarioId, 1);
      // Red de seguridad: si por algún motivo anterior a esta corrección
      // quedaron OTRAS versiones también marcadas 'activa' para esta misma
      // referencia, se retiran aquí — así la referencia queda con una sola
      // versión activa (la que se acaba de crear) de una vez por todas.
      await retirarOtrasVersionesActivasConArchivos(referenciaId, resultVer.lastID);

      // Las cotas eléctricas y la configuración de cableado (elec_mediciones,
      // elec_rangos_revision, elec_config_cableado) están guardadas por
      // version_id, no por referencia — así que una versión recién creada
      // nace sin ninguno de esos datos, aunque la versión anterior sí los
      // tuviera.
      //
      // Antes (ver historial de este archivo) esto copiaba automáticamente
      // la ficha de la versión anterior a la nueva, para que Julio no viera
      // todo en blanco justo después de crear una versión. Julio pidió
      // cambiar ese comportamiento: ahora "Nueva versión" tiene su propio
      // bloque de cotas/cableado en pantalla (Public/referencias.html,
      // pestaña "🆕 Nueva versión"), pero A PROPÓSITO en blanco — una
      // versión nueva puede tener especificaciones distintas a la anterior,
      // así que ya no se hereda nada en silencio. Si el usuario llena ese
      // bloque, el propio frontend guarda esos valores contra la versión
      // recién creada (PUT /valores-cableado/productos/:version_id); si lo
      // deja vacío, la versión queda sin ficha hasta completarla luego
      // desde "Modificación de versión".

      await refData.insertarSeguimientoCambios(
        referenciaId, 'nueva_version',
        {
          accion: rutaSenalada ? 'Nueva versión (foto señalada en la carpeta)' : 'Nueva versión', version: { antes: versionActiva?.version, despues: nuevaVersion },
          imagen_ruta: { antes: versionActiva?.imagen_ruta, despues: destinoFinal }, ruta_obsoleta: rutaObsoleta
        },
        usuarioId, motivo || null
      );

      return { resultVer, nuevaVersion, destinoFinal };
    });
    if (!rutaSenalada) indiceFotos.agregar('circuito', destinoFinal);

    res.status(201).json({ success: true, version: { id: resultVer.lastID, version: nuevaVersion, imagen_ruta: destinoFinal, estado: 'activa' } });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, error);
  }
});

// Modificar versión actual (reemplaza imagen, misma versión, mueve anterior a obsoletas)
// Enlazar una foto que YA está en el disco (03/11/2026, pedido por Julio).
// Para versiones que no tienen foto, o cuya foto se cambió directamente en
// la carpeta (E:\ o la de circuitos): no se sube ni se copia nada a ningún
// lado. 14/12/2026: la pantalla manda el id de la foto escogida en el
// buscador (foto_id, ver utils/indiceFotos.js). Se sigue aceptando la forma
// vieja: el NOMBRE del archivo que se escogió (y su
// tamaño, para distinguir si hay dos con el mismo nombre); aquí se busca
// ese archivo en las carpetas activas y se guarda su ruta en la versión.
// La foto anterior solo se COPIA a uploads/obsoletas (la original no se
// mueve, no se borra y no se modifica).
router.post('/referencias/:codigo_base/enlazar-foto', validarToken, requerirPermiso('referencias.editar'), asyncHandler(async (req, res) => {
  const codigoBase = req.params.codigo_base || '';
  const motivo = String(req.body.motivo || '').trim();
  const nombre = path.basename(String(req.body.nombre_archivo || '').trim());
  const tamano = Number(req.body.tamano) || null;
  const usuarioId = req.usuario.id;

  if (!codigoBase) return res.status(400).json({ error: 'codigo_base requerido' });
  if (!motivo) return res.status(400).json({ error: 'El motivo del cambio es obligatorio' });
  let rutaSenalada = null;
  try { rutaSenalada = await fotoSenalada(req); } catch (e) { return responderError(req, res, e); }
  if (!rutaSenalada && !nombre) return res.status(400).json({ error: 'Escoge la foto que ya está en el disco' });
  if (!rutaSenalada && !/\.(jpg|jpeg|png|gif|bmp|webp|tiff)$/i.test(nombre)) return res.status(400).json({ error: 'El archivo escogido no es una imagen' });

  // Buscar el archivo por nombre en las carpetas activas (igual que la app
  // busca una foto que cambió de lugar). Con foto_id ya se sabe cuál es.
  let candidatos = rutaSenalada ? [rutaSenalada] : [];
  if (!rutaSenalada) for (const carpeta of CARPETAS_FOTOS) {
    if (fs.existsSync(carpeta)) candidatos.push(...escanearRecursivo(carpeta).filter(r => path.basename(r).toLowerCase() === nombre.toLowerCase()));
  }
  if (candidatos.length > 1 && tamano) {
    const mismoTamano = candidatos.filter(r => { try { return fs.statSync(r).size === tamano; } catch (e) { return false; } });
    if (mismoTamano.length) candidatos = mismoTamano;
  }
  if (candidatos.length === 0) {
    return res.status(404).json({ error: `No se encontró "${nombre}" en las carpetas de fotos activas (${CARPETAS_FOTOS.join(' | ')}). Escoge la foto directamente desde esas carpetas.` });
  }
  if (candidatos.length > 1) {
    return res.status(409).json({ error: `Hay ${candidatos.length} fotos con el nombre "${nombre}": ${candidatos.join(' | ')}. Cámbiale el nombre a una o avísale a Julio.` });
  }
  const rutaNueva = candidatos[0];

  const ref = await refData.buscarReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  if (ref.activa === 0) return res.status(409).json({ error: 'Esta referencia está eliminada. Restáurela antes de modificar su versión.' });
  const versionActiva = await refData.buscarVersionActivaMasReciente(ref.id);
  if (!versionActiva) return res.status(404).json({ error: 'No hay versión activa para modificar' });

  const rutaAnterior = versionActiva.imagen_ruta;
  const misma = !!rutaAnterior && path.resolve(rutaAnterior).toLowerCase() === path.resolve(rutaNueva).toLowerCase();
  let copiaObsoleta = null;
  let notaAnterior = null;
  if (!rutaAnterior) notaAnterior = 'la versión no tenía foto';
  else if (misma) notaAnterior = 'es la misma foto (se cambió directamente en la carpeta)';
  else if (!fs.existsSync(rutaAnterior)) notaAnterior = 'la foto anterior ya no existía en el disco';
  else {
    copiaObsoleta = copiarAObsoletas(rutaAnterior, '_mod');
    notaAnterior = 'copia de la anterior en obsoletas';
  }

  await enTransaccion(async () => {
    await refData.actualizarImagenVersion(rutaNueva, versionActiva.id);
    await refData.marcarNecesitaPrueba(versionActiva.id, 1);
    // Si había otra versión también 'activa' por error, se retira sin
    // tocar su foto.
    const otras = await refData.listarOtrasVersionesActivas(ref.id, versionActiva.id);
    for (const otra of otras) await refData.marcarVersionObsoleta(otra.id);
    await refData.insertarSeguimientoCambios(
      ref.id, 'modificacion',
      {
        accion: 'Foto señalada en la carpeta (sin subirla)',
        version: versionActiva.version,
        imagen_ruta: { antes: rutaAnterior, despues: rutaNueva },
        ruta_obsoleta: copiaObsoleta,
        foto_anterior: notaAnterior,
      },
      usuarioId, motivo
    );
  });

  res.json({ success: true, message: `Versión ${versionActiva.version}: foto enlazada`, imagen_ruta: rutaNueva, foto_anterior: notaAnterior, ruta_obsoleta: copiaObsoleta });
}));

// Modificación de la versión actual: se sube una foto nueva para la MISMA
// versión (no se crea V2). 14/12/2026: es la opción de RESPALDO de
// Modificación de versión (la normal es señalar la foto en la carpeta, ver
// enlazar-foto). La foto subida se guarda en la carpeta de circuitos con un
// nombre que no exista ("<código>_<versión>.jpg"); la foto anterior no se
// mueve ni se pisa: solo se copia a obsoletas para el historial.
router.post('/referencias/:codigo_base/modificar-version', validarToken, requerirPermiso('referencias.editar'), upload.single('imagen'), async (req, res) => {
  // Mismo motivo que en /referencias-codigo/.../versiones más arriba:
  // Express ya decodifica este parámetro, un decode extra acá era
  // redundante y podía lanzar "URI malformed".
  const codigoBase = req.params.codigo_base || '';
  const { motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (!codigoBase) { if (req.file) fs.unlinkSync(req.file.path); return res.status(400).json({ error: 'codigo_base requerido' }); }
  if (!req.file) return res.status(400).json({ error: 'Debe subir una imagen para la versión actual' });
  // Misma exigencia que ya tiene "Nueva versión": el motivo es obligatorio.
  if (!motivo || !motivo.trim()) { if (req.file) fs.unlinkSync(req.file.path); return res.status(400).json({ error: 'El motivo del cambio es obligatorio' }); }
  if (!(await validarOBorrar(req, res, req.file.path))) return;

  const carpetaActiva = CARPETAS_FOTOS[1] || CARPETAS_FOTOS[0];

  try {
    const { versionActiva, destinoFinal, obsoleta } = await enTransaccion(async () => {
      const ref = await refData.buscarReferenciaPorCodigo(codigoBase);
      if (!ref) {
        const error = new Error('Referencia no encontrada');
        error.status = 404;
        throw error;
      }
      if (ref.activa === 0) {
        const error = new Error('Esta referencia está eliminada. Restáurela antes de modificar su versión.');
        error.status = 409;
        throw error;
      }

      const versionActiva = await refData.buscarVersionActivaMasReciente(ref.id);
      if (!versionActiva) {
        const error = new Error('No hay versión activa para modificar');
        error.status = 404;
        throw error;
      }

      const rutaAnterior = versionActiva.imagen_ruta;
      const anteriorExiste = !!(rutaAnterior && fs.existsSync(rutaAnterior));
      const obsoleta = anteriorExiste
        ? await enviarFotoAObsoletas(rutaAnterior, '_mod')
        : { destino: null, movida: false, motivo: 'la versión no tenía foto' };

      const extNueva = path.extname(req.file.originalname);
      const destinoFinal = rutaLibre(carpetaActiva, sanitizeFilename(nombreBaseParaArchivo(ref.codigo_base)) + '_' + versionActiva.version, extNueva);
      moverArchivo(req.file.path, destinoFinal);

      await refData.actualizarImagenVersion(destinoFinal, versionActiva.id);
      await refData.marcarNecesitaPrueba(versionActiva.id, 1);
      // Misma red de seguridad que en "nueva versión": si esta referencia
      // tenía otra fila también marcada 'activa' por error, se retira aquí.
      await retirarOtrasVersionesActivasConArchivos(ref.id, versionActiva.id);

      await refData.insertarSeguimientoCambios(
        ref.id, 'modificacion',
        {
          accion: anteriorExiste ? 'Modificación de versión actual' : 'Foto agregada a la versión actual',
          version: versionActiva.version,
          imagen_ruta: { antes: rutaAnterior, despues: destinoFinal },
          ruta_obsoleta: obsoleta.destino,
          foto_anterior: obsoleta.motivo || (obsoleta.destino ? 'copia de la anterior en obsoletas' : null),
        },
        usuarioId, motivo || null
      );

      return { versionActiva, destinoFinal, obsoleta };
    });
    indiceFotos.agregar('circuito', destinoFinal);

    res.json({ success: true, message: `Versión ${versionActiva.version} modificada correctamente`, imagen_ruta: destinoFinal, foto_anterior: obsoleta });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    responderError(req, res, error);
  }
});

router.get('/referencias/:id', validarToken, puedeLeerReferencias, asyncHandler(async (req, res) => {
  const referenciaId = parseInt(req.params.id, 10);
  if (isNaN(referenciaId)) return res.status(400).json({ error: 'ID inválido' });

  const ref = await refData.buscarReferenciaPorId(referenciaId);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  const versiones = await refData.listarVersionesPorReferencia(referenciaId);
  const activa = versiones.find(v => v.estado?.toLowerCase() === 'activa');
  res.json({ referencia: ref, version_activa: activa || null, historial: versiones });
}));

router.get('/referencias', validarToken, puedeLeerReferencias, asyncHandler(async (req, res) => {
  const refs = await refData.listarCodigosReferencias();
  // 'necesita_prueba' se manda aparte (no se mezcla en el array principal)
  // para no romper a quien ya espera 'referencias' como una lista plana de
  // strings (Public/referencias.html) — Circuitos SMD es el único que lee
  // este campo nuevo, para poder pintar el punto rojo de "necesita prueba"
  // en toda la lista y no solo en la referencia seleccionada.
  const conPruebaPendiente = await refData.listarCodigosConPruebaPendiente();
  res.json({
    referencias: refs.map(r => r.codigo_base),
    necesitaPrueba: conPruebaPendiente.map(r => r.codigo_base),
  });
}));

router.get('/fotos/*', validarToken, requerirPermiso('referencias.ver'), asyncHandler(async (req, res) => {
  // Mismo motivo que las rutas de arriba — Express también decodifica el
  // parámetro comodín (req.params[0]) de una ruta "/fotos/*".
  const codigoBase = req.params[0] || '';
  const nombreUsuario = req.usuario.nombre || 'Inspector';

  const ref = await refData.buscarIdReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });

  const versionActiva = await refData.buscarVersionActivaPrimera(ref.id);
  if (!versionActiva || !versionActiva.imagen_ruta) return res.status(404).json({ error: 'No hay imagen activa' });

  let filePath = versionActiva.imagen_ruta;
  if (!fs.existsSync(filePath)) {
    const encontrada = buscarArchivoRecursivo(path.basename(filePath));
    if (encontrada) {
      await refData.actualizarImagenVersion(encontrada, versionActiva.id);
      filePath = encontrada;
    } else return res.status(404).json({ error: 'Archivo no encontrado en disco' });
  }

  await aplicarMarcaDeAgua(filePath, nombreUsuario, res);
}));

// Foto de UNA versión puntual del historial de una referencia (a diferencia
// de /api/fotos/*, que siempre sirve la de la versión activa) — la usan los
// chips de versión de Circuitos SMD para poder mostrar versiones viejas sin
// tener que volver a marcarlas como activas. Vive acá (con el permiso
// 'referencias.ver' de siempre) en vez de reusar
// /api/valores-cableado/foto-circuito/:version_id porque ese endpoint exige
// el permiso 'valores_cableado.ver', que es de un módulo distinto y no todo
// el que puede ver Circuitos SMD lo tiene necesariamente.
router.get('/fotos-version/:version_id', validarToken, puedeLeerReferencias, asyncHandler(async (req, res) => {
  const versionId = parseInt(req.params.version_id, 10);
  if (isNaN(versionId)) return res.status(400).json({ error: 'ID de versión inválido' });

  let filePath = await valoresData.obtenerImagenRutaPorVersion(versionId);
  if (!filePath) return res.status(404).json({ error: 'Esta versión no tiene foto guardada' });

  if (!fs.existsSync(filePath)) {
    const encontrada = buscarArchivoRecursivo(path.basename(filePath));
    if (encontrada) {
      await valoresData.actualizarImagenRutaVersion(versionId, encontrada);
      filePath = encontrada;
    } else return res.status(404).json({ error: 'Archivo no encontrado en disco' });
  }

  const nombreUsuario = req.usuario.nombre || 'Inspector';
  await aplicarMarcaDeAgua(filePath, nombreUsuario, res);
}));

// GET datos de referencia para edición (simplificado)
router.get('/imagen/:referencia', validarToken, puedeLeerReferencias, asyncHandler(async (req, res) => {
  // Mismo motivo que las rutas de arriba.
  const codigoBase = req.params.referencia || '';
  const ref = await refData.buscarReferenciaConCreador(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });

  const versionActiva = await refData.buscarVersionActivaPrimera(ref.id);

  res.json({
    datos: {
      id: ref.id,
      codigo_base: ref.codigo_base,
      version_actual: versionActiva?.version || '',
      imagen_ruta: versionActiva?.imagen_ruta || '',
      estado: versionActiva?.estado || '',
      creado_por: ref.creado_por_nombre || 'Desconocido',
      fecha_creacion: ref.created_at,
      version_id: versionActiva?.id || null,
      necesita_prueba: versionActiva?.necesita_prueba || 0,
      // 0 solo si de verdad está eliminada (borrado suave); cualquier otro
      // valor (1, undefined en una fila muy vieja sin migrar todavía) se
      // trata como activa. Lo usa Public/referencias.html para mostrar el
      // botón de Eliminar/Restaurar y bloquear los formularios de versión.
      activa: ref.activa === 0 ? 0 : 1
    }
  });
}));

// ======================== BORRADO SUAVE ========================
// La referencia se marca inactiva: desaparece de /api/referencias (listas y
// buscadores del día a día) y las rutas de arriba que le crean/modifican
// una versión quedan bloqueadas, pero la fila, sus versiones, sus fotos y
// su historial en registro_cambios NO se tocan — se puede restaurar en
// cualquier momento. Mismo permiso para eliminar y restaurar: quien puede
// una cosa puede la otra.
router.post('/referencias/:codigo_base/eliminar', validarToken, requerirPermiso('referencias.eliminar'), asyncHandler(async (req, res) => {
  const codigoBase = req.params.codigo_base || '';
  const { motivo } = req.body;
  const usuarioId = req.usuario.id;

  if (!motivo || !motivo.trim()) return res.status(400).json({ error: 'El motivo de la eliminación es obligatorio' });

  const ref = await refData.buscarReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  if (ref.activa === 0) return res.status(409).json({ error: 'Esta referencia ya está eliminada' });

  await refData.marcarReferenciaEliminada(ref.id, usuarioId);
  await refData.insertarSeguimientoCambios(
    ref.id, 'eliminacion',
    { accion: 'Referencia eliminada (borrado suave)', codigo_base: codigoBase },
    usuarioId, motivo
  );

  res.json({ success: true, message: `Referencia ${codigoBase} eliminada correctamente` });
}));

router.post('/referencias/:codigo_base/restaurar', validarToken, requerirPermiso('referencias.eliminar'), asyncHandler(async (req, res) => {
  const codigoBase = req.params.codigo_base || '';
  const usuarioId = req.usuario.id;

  const ref = await refData.buscarReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  if (ref.activa !== 0) return res.status(409).json({ error: 'Esta referencia no está eliminada' });

  await refData.restaurarReferencia(ref.id);
  await refData.insertarSeguimientoCambios(
    ref.id, 'restauracion',
    { accion: 'Referencia restaurada', codigo_base: codigoBase },
    usuarioId, null
  );

  res.json({ success: true, message: `Referencia ${codigoBase} restaurada correctamente` });
}));

// Lista para la "papelera" (pantalla de restaurar) — mismo permiso que
// eliminar, ya que solo tiene sentido para quien también puede restaurar.
router.get('/referencias-eliminadas', validarToken, requerirPermiso('referencias.eliminar'), asyncHandler(async (req, res) => {
  const eliminadas = await refData.listarCodigosReferenciasEliminadas();
  res.json({ referencias: eliminadas });
}));

// PUT: marcar/desmarcar necesita_prueba en una versión
router.put('/versiones/:id/prueba', validarToken, requerirPermiso('referencias.editar'), asyncHandler(async (req, res) => {
  const versionId = parseInt(req.params.id, 10);
  const { necesita_prueba } = req.body;
  if (isNaN(versionId)) return res.status(400).json({ error: 'ID de versión inválido' });

  await refData.marcarNecesitaPrueba(versionId, necesita_prueba ? 1 : 0);
  res.json({ success: true, necesita_prueba: necesita_prueba ? 1 : 0 });
}));

router.get('/versiones/:codigo_base', validarToken, requerirPermiso('referencias.ver'), asyncHandler(async (req, res) => {
  // Mismo motivo que las rutas de arriba.
  const codigoBase = req.params.codigo_base || '';
  const ref = await refData.buscarIdReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  const versiones = await refData.listarVersionesPorReferencia(ref.id);
  res.json({ versiones });
}));

router.get('/seguimiento/:codigo_base', validarToken, requerirPermiso('referencias.ver'), asyncHandler(async (req, res) => {
  // Mismo motivo que las rutas de arriba.
  const codigoBase = req.params.codigo_base || '';
  const ref = await refData.buscarIdReferenciaPorCodigo(codigoBase);
  if (!ref) return res.status(404).json({ error: 'Referencia no encontrada' });
  const seguimiento = await refData.listarSeguimientoPorReferencia(codigoBase);
  res.json({ seguimiento });
}));

router.get('/rutas-fotos', validarToken, requerirPermiso('referencias.ver'), asyncHandler(async (req, res) => {
  const rutas = [];
  for (const carpeta of CARPETAS_FOTOS) {
    if (fs.existsSync(carpeta)) rutas.push(...escanearRecursivo(carpeta));
  }
  rutas.sort((a, b) => a.localeCompare(b));
  res.json({ rutas });
}));

module.exports = router;
