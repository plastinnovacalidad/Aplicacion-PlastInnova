/* ==========================================================================
   Formularios digitales (MIGRACIÓN #73, 01/12/2026, pedido por Julio).
   Copia de la app de formatos del puerto 3000 (features/formatos/script.js)
   con estos cambios para la app Plast Innova:
   - Sesión y permisos de la app (formatos.registrar / .ver / .gestion);
     todas las llamadas llevan Authorization: Bearer.
   - El historial vive en la base de la app y los PDF en la carpeta de
     formatos de Calidad (ver routes/formatos.js).
   - Iconos Font Awesome en vez de emojis y el logo oficial de /marca.
   - Un formulario en edición por cada tipo (antes uno solo para los tres).
   - 01/12/2026 (pedido por Julio): el módulo quedó solo con SG-F-011. Se
     quitaron el Acta de Asistencia (SG-F-006) y la Entrega por Explicación
     de Procesos; al entrar se abre directo el SG-F-011.
   - 02/12/2026 (pedido por Julio): al generar el PDF también se arma la
     imagen "Constancia de método" (PNG) y las dos se guardan en P:
     (4.Entregas de producto\PDF y \Imagenes). Ver construirImagenMetodo.
   - Textos del historial escapados; PDF abierto con la sesión (blob).
   El armado de los PDF (jsPDF) y los campos de cada formato no cambian.
   ========================================================================== */

// Globales que usa js/comun.js (doLogin, cargarPermisosDelUsuario, tienePermiso).
let token = localStorage.getItem("token");
let permisosUsuario = [];
/* ---------- Contenido fijo de checklists (ítems del formato original) ---------- */
const PREP_ITEMS = ["Definición técnica clara","Impacto en proceso definido","Impacto en calidad definido","Riesgos identificados","Método de producción definido","Método de inspección definido"];
const CAP_ITEMS = ["Explicación general realizada","Demostración del proceso","Ejemplos OK vs NO OK","Operarios ejecutan","Corrección en tiempo real"];
const ARRANQUE_ITEMS = ["Producción de prueba realizada","Presencia de calidad","Presencia de líder","Ajustes definidos"];

function siNoSelect(){
  return `<select><option value=""></option><option value="Sí">Sí</option><option value="No">No</option></select>`;
}

function buildChecklist(bodyId, items, cols){
  const body = document.getElementById(bodyId);
  body.innerHTML = "";
  items.forEach(item=>{
    const tr = document.createElement("tr");
    let html = `<td class="item-label">${item}</td><td>${siNoSelect()}</td>`;
    if(cols === "responsable-obs") html += `<td><input type="text"></td><td><input type="text"></td>`;
    else html += `<td><input type="text"></td>`;
    tr.innerHTML = html;
    body.appendChild(tr);
  });
}

/* ---------- Filas dinámicas ---------- */
function addRiesgoRow(){
  const body = document.getElementById("riesgos-body");
  const tr = document.createElement("tr");
  tr.innerHTML = `<td><input type="text"></td><td><input type="text"></td><td><input type="text"></td>
    <td class="col-remove no-print"><button type="button" class="row-remove" aria-label="Quitar fila" title="Quitar fila" onclick="this.closest(\'tr\').remove(); scheduleAutosave();"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></td>`;
  body.appendChild(tr);
}
function addResultadoRow(){
  const body = document.getElementById("resultados-body");
  const tr = document.createElement("tr");
  tr.innerHTML = `<td><input type="text"></td><td><input type="text"></td><td><input type="text"></td><td>${siNoSelect()}</td>
    <td class="col-remove no-print"><button type="button" class="row-remove" aria-label="Quitar fila" title="Quitar fila" onclick="this.closest(\'tr\').remove(); scheduleAutosave();"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></td>`;
  body.appendChild(tr);
}
function addOperarioRow(){
  const body = document.getElementById("operarios-body");
  const tr = document.createElement("tr");
  const sigId = "opsig-" + (opSigCounter++);
  tr.innerHTML = `<td><input type="text"></td><td>${siNoSelect()}</td><td>${siNoSelect()}</td><td>${siNoSelect()}</td>
    <td><div class="mini-sig-wrap">
      <canvas id="${sigId}" class="mini-sig sig-target" width="300" height="90" onclick="openSigModal('${sigId}','Firma operario')"></canvas>
      <button type="button" class="sig-clear no-print" onclick="clearSig('${sigId}')">Limpiar</button>
    </div></td>
    <td class="col-remove no-print"><button type="button" class="row-remove" aria-label="Quitar fila" title="Quitar fila" onclick="this.closest(\'tr\').remove(); scheduleAutosave();"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></td>`;
  body.appendChild(tr);
}

const RIESGOS_INITIAL = 3, RESULTADOS_INITIAL = 4, OPERARIOS_INITIAL = 6;
let opSigCounter = 0;

function rebuildDynamicTables(){
  document.getElementById("riesgos-body").innerHTML = "";
  for(let i=0;i<RIESGOS_INITIAL;i++) addRiesgoRow();
  document.getElementById("resultados-body").innerHTML = "";
  for(let i=0;i<RESULTADOS_INITIAL;i++) addResultadoRow();
  document.getElementById("operarios-body").innerHTML = "";
  for(let i=0;i<OPERARIOS_INITIAL;i++) addOperarioRow();
}

/* ---------- Cobertura automática ---------- */
function calcCobertura(){
  const total = parseFloat(document.getElementById("cob-total").value);
  const cap = parseFloat(document.getElementById("cob-capacitados").value);
  const pend = document.getElementById("cob-pendientes");
  const pct = document.getElementById("cob-pct");
  if(!isNaN(total) && !isNaN(cap) && total > 0){
    pend.value = Math.max(total - cap, 0);
    pct.value = ((cap/total)*100).toFixed(1) + "%";
  } else {
    pend.value = "";
    pct.value = "";
  }
}

/* ---------- Firmas: recuadro grande para firmar ---------- */
const sigCanvases = ["sig1","sig2","sig3","sig4"];
const sigState = {};

function getSigCtx(id){
  if(!sigState[id]){
    sigState[id] = document.getElementById(id).getContext("2d");
  }
  return sigState[id];
}
function clearSig(id){
  const canvas = document.getElementById(id);
  getSigCtx(id).clearRect(0,0,canvas.width,canvas.height);
  canvas.dispatchEvent(new Event("input", {bubbles:true})); // autoguarda el formulario dueño de la firma
}

function bindDrawing(canvas){
  const ctx = getSigCtx(canvas.id);
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#1B2430";
  let drawing = false;

  function pos(e){
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const point = e.touches ? e.touches[0] : e;
    return {x:(point.clientX-rect.left)*scaleX, y:(point.clientY-rect.top)*scaleY};
  }
  function start(e){ drawing = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x,p.y); e.preventDefault(); }
  function move(e){ if(!drawing) return; const p = pos(e); ctx.lineTo(p.x,p.y); ctx.stroke(); e.preventDefault(); }
  function end(){ drawing = false; }

  canvas.addEventListener("mousedown", start);
  canvas.addEventListener("mousemove", move);
  window.addEventListener("mouseup", end);
  canvas.addEventListener("touchstart", start, {passive:false});
  canvas.addEventListener("touchmove", move, {passive:false});
  canvas.addEventListener("touchend", end);
}

let modalTargetId = null;
function openSigModal(targetId, title){
  modalTargetId = targetId;
  document.getElementById("sigModalTitle").textContent = title || "Firma";
  const modalCanvas = document.getElementById("sigModalCanvas");
  const modalCtx = getSigCtx("sigModalCanvas");
  modalCtx.clearRect(0,0,modalCanvas.width,modalCanvas.height);
  const targetCanvas = document.getElementById(targetId);
  modalCtx.drawImage(targetCanvas, 0, 0, modalCanvas.width, modalCanvas.height);
  document.getElementById("sigModalOverlay").style.display = "flex";
}
function modalClearSig(){
  const modalCanvas = document.getElementById("sigModalCanvas");
  getSigCtx("sigModalCanvas").clearRect(0,0,modalCanvas.width,modalCanvas.height);
}
function closeSigModal(save){
  if(save && modalTargetId){
    const targetCanvas = document.getElementById(modalTargetId);
    const tctx = targetCanvas.getContext("2d");
    tctx.clearRect(0,0,targetCanvas.width,targetCanvas.height);
    tctx.drawImage(document.getElementById("sigModalCanvas"), 0, 0, targetCanvas.width, targetCanvas.height);
    targetCanvas.dispatchEvent(new Event("input", {bubbles:true})); // autoguarda el formulario dueño de la firma
  }
  document.getElementById("sigModalOverlay").style.display = "none";
  modalTargetId = null;
}
bindDrawing(document.getElementById("sigModalCanvas"));

/* ---------- Imágenes del método final (SG-F-011, punto 7) ---------- */
let metodoImgs = []; // [{data:"data:image/jpeg;base64,...", caption:""}]

function renderMetodoImgs(){
  const box = document.getElementById("metodo-imgs");
  if(!box) return;
  box.innerHTML = "";
  metodoImgs.forEach((it,i)=>{
    const card = document.createElement("div");
    card.className = "metodo-img";
    const img = document.createElement("img");
    img.src = it.data;
    const cap = document.createElement("input");
    cap.type = "text";
    cap.placeholder = "Descripción (opcional)";
    cap.value = it.caption || "";
    cap.addEventListener("input", ()=>{ it.caption = cap.value; });
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "img-remove no-print";
    rm.textContent = "Quitar imagen";
    rm.addEventListener("click", ()=>{ metodoImgs.splice(i,1); renderMetodoImgs(); scheduleAutosave(); });
    card.append(img, cap, rm);
    box.appendChild(card);
  });
}

function compressImage(file){
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onerror = ()=>reject(reader.error);
    reader.onload = ()=>{
      const img = new Image();
      img.onerror = ()=>reject(new Error("imagen no válida"));
      img.onload = ()=>{
        const max = 1400, sc = Math.min(1, max/Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width*sc); cv.height = Math.round(img.height*sc);
        const ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0,0,cv.width,cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL("image/jpeg", 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

document.getElementById("metodo-imgs-input").addEventListener("change", async (e)=>{
  const files = Array.from(e.target.files || []);
  for(const f of files){
    try{ metodoImgs.push({ data: await compressImage(f), caption: "" }); }
    catch(err){ showToast("No se pudo cargar una de las imágenes."); }
  }
  e.target.value = "";
  renderMetodoImgs();
  scheduleAutosave();
});

/* ---------- Reset / limpiar formulario ---------- */
function resetForm(){
  document.getElementById("mainForm").reset();
  metodoImgs = [];
  renderMetodoImgs();
  rebuildDynamicTables();
  sigCanvases.forEach(clearSig);
  document.getElementById("cob-pendientes").value = "";
  document.getElementById("cob-pct").value = "";
  clearDraft();
  editandoId.sgf011 = null;
}
async function confirmClear(){
  if(confirm("¿Limpiar el formulario? Lo que hayas llenado se guarda como borrador para que lo puedas buscar y seguir editando después.")){
    if(formHasContent("mainForm")){
      try{ await saveToHistory("Borrador", "sgf011"); }
      catch(e){ showToast(`No se pudo guardar el borrador: ${e.message}`); return; }
      resetForm();
      showToast("Formulario guardado como borrador y formulario en blanco.");
    } else {
      resetForm();
      showToast("Formulario en blanco.");
    }
  }
}

/* ---------- Generar PDF ---------- */
function showToast(msg){
  const toast = document.getElementById("toast");
  toast.textContent = msg;
  toast.classList.add("show");
  setTimeout(()=>toast.classList.remove("show"), 3200);
}

/* ---------- Guardado directo en carpeta (File System Access API) ---------- */
// Plast Innova (MIGRACIÓN #73): la página la sirve esta misma app, así que
// las rutas son relativas y van con la sesión (Authorization: Bearer).
const API_BASE = "";
const PDF_UPLOAD_URL = API_BASE + "/api/formatos/pdf";
const HISTORY_URL = API_BASE + "/api/formatos/historial";
// Una base local por usuario (tablets compartidas): el borrador de una
// persona no aparece en la sesión de otra. Se ajusta al iniciar sesión.
let DB_NAME = "pi_formatos";
const DB_VERSION = 2, STORE_NAME = "handles", HANDLE_KEY = "carpeta_guardado", DRAFT_KEY = "borrador_formulario";
const SAVED_STORE = "formularios_guardados";

function idbOpen(){
  return new Promise((resolve,reject)=>{
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = ()=>{
      const db = req.result;
      if(!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      if(!db.objectStoreNames.contains(SAVED_STORE)) db.createObjectStore(SAVED_STORE, { keyPath: "id" });
    };
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = ()=> reject(req.error);
  });
}
async function idbPutRecord(storeName, value){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(storeName,"readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = resolve; tx.onerror = ()=>reject(tx.error);
  });
}
async function idbGetRecord(storeName, key){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(storeName,"readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = ()=> reject(req.error);
  });
}
async function idbGetAllRecords(storeName){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(storeName,"readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = ()=> resolve(req.result || []);
    req.onerror = ()=> reject(req.error);
  });
}
async function idbDeleteRecord(storeName, key){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(storeName,"readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = resolve; tx.onerror = ()=>reject(tx.error);
  });
}
async function idbSet(key,val){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE_NAME,"readwrite");
    tx.objectStore(STORE_NAME).put(val,key);
    tx.oncomplete = resolve; tx.onerror = ()=>reject(tx.error);
  });
}
async function idbGet(key){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE_NAME,"readonly");
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = ()=> reject(req.error);
  });
}

function updateFolderStatus(){
  document.querySelectorAll(".folder-status-widget").forEach(el=>{
    el.textContent = "El PDF se guarda en 4.Entregas de producto\\PDF y la imagen del método en 4.Entregas de producto\\Imagenes. Los dos se pueden abrir desde Formularios guardados.";
  });
}

/* ---------- Borrador automático: guarda mientras se escribe ---------- */
let autosaveTimer = null;

function updateDraftStatus(saved){
  const el = document.getElementById("draftStatus");
  if(!el) return;
  el.textContent = saved ? "Borrador guardado automáticamente." : "";
}

function scheduleAutosave(){
  if(autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(saveDraftNow, 600);
}

function serializeForm(){
  const form = document.getElementById("mainForm");
  const controls = Array.from(form.querySelectorAll("input,select,textarea")).filter(el=>!el.hasAttribute("data-named") && !el.closest("#metodo-imgs-field"));
  const values = controls.map(el=>{
    if(el.type === "checkbox" || el.type === "radio") return el.checked;
    return el.value;
  });
  const counts = {
    riesgos: document.querySelectorAll("#riesgos-body tr").length,
    resultados: document.querySelectorAll("#resultados-body tr").length,
    operarios: document.querySelectorAll("#operarios-body tr").length,
  };
  const sigs = {
    sig1: document.getElementById("sig1").toDataURL("image/png"),
    sig2: document.getElementById("sig2").toDataURL("image/png"),
    sig3: document.getElementById("sig3").toDataURL("image/png"),
    sig4: document.getElementById("sig4").toDataURL("image/png"),
    operarios: Array.from(document.querySelectorAll("#operarios-body canvas.mini-sig")).map(c=>c.toDataURL("image/png")),
  };
  // Campos agregados después de la versión inicial: se guardan por nombre
  const named = {};
  form.querySelectorAll("[data-named]").forEach(el=>{ named[el.name] = el.value; });
  return { values, counts, sigs, named, metodoImgs: metodoImgs.map(it=>({ data: it.data, caption: it.caption })) };
}

async function saveDraftNow(){
  if(soloLectura.sgf011) return; // formulario de otra persona abierto solo para ver
  try{
    const data = serializeForm();
    data._editId = editandoId.sgf011 || null;
    await idbSet(DRAFT_KEY, data);
    updateDraftStatus(true);
  }catch(e){ /* almacenamiento no disponible en este navegador */ }
}

function drawFromDataUrl(canvas, dataUrl){
  if(!canvas || !dataUrl) return;
  const img = new Image();
  img.onload = ()=>{ canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height); };
  img.src = dataUrl;
}

function restoreDraft(data){
  if(!data) return;
  document.getElementById("riesgos-body").innerHTML = "";
  for(let i=0;i<(data.counts?.riesgos||0);i++) addRiesgoRow();
  document.getElementById("resultados-body").innerHTML = "";
  for(let i=0;i<(data.counts?.resultados||0);i++) addResultadoRow();
  document.getElementById("operarios-body").innerHTML = "";
  for(let i=0;i<(data.counts?.operarios||0);i++) addOperarioRow();

  const form = document.getElementById("mainForm");
  const controls = Array.from(form.querySelectorAll("input,select,textarea")).filter(el=>!el.hasAttribute("data-named") && !el.closest("#metodo-imgs-field"));
  controls.forEach((el,i)=>{
    const v = data.values ? data.values[i] : undefined;
    if(v === undefined) return;
    if(el.type === "checkbox" || el.type === "radio") el.checked = !!v;
    else el.value = v;
  });

  if(data.sigs){
    drawFromDataUrl(document.getElementById("sig1"), data.sigs.sig1);
    drawFromDataUrl(document.getElementById("sig2"), data.sigs.sig2);
    drawFromDataUrl(document.getElementById("sig3"), data.sigs.sig3);
    drawFromDataUrl(document.getElementById("sig4"), data.sigs.sig4);
    const opCanvases = document.querySelectorAll("#operarios-body canvas.mini-sig");
    (data.sigs.operarios||[]).forEach((durl,i)=>{ if(opCanvases[i]) drawFromDataUrl(opCanvases[i], durl); });
  }
  form.querySelectorAll("[data-named]").forEach(el=>{ el.value = data.named?.[el.name] || ""; });
  metodoImgs = (data.metodoImgs || []).map(it=>({ data: it.data, caption: it.caption || "" }));
  renderMetodoImgs();
  calcCobertura();
  updateDraftStatus(true);
}

async function restoreDraftIfAny(){
  try{
    const data = await idbGet(DRAFT_KEY);
    if(data && data.values && data.values.length){
      openForm("sgf011");
      restoreDraft(data);
      editandoId.sgf011 = data._editId || null;
      showToast("Se recuperó lo que tenías sin guardar.");
    }
  }catch(e){ /* nada guardado aún, o navegador sin soporte */ }
}

function clearDraft(){
  if(autosaveTimer){ clearTimeout(autosaveTimer); autosaveTimer = null; }
  idbSet(DRAFT_KEY, null).catch(()=>{});
  updateDraftStatus(false);
}

// Cualquier tecla, selección o casilla marcada dentro del formulario dispara el guardado
document.getElementById("mainForm").addEventListener("input", scheduleAutosave);
document.getElementById("mainForm").addEventListener("change", scheduleAutosave);

/* ---------- Historial de formularios guardados (buscables y editables) ---------- */
// Antes había un solo currentEditingId para los tres formularios: abrir uno
// guardado y luego generar otro formulario distinto reescribía el guardado.
// Ahora cada formulario lleva el suyo.
const editandoId = { sgf011: null };
// Formulario de otra persona abierto sin permiso para editarlo.
const soloLectura = { sgf011: false };

function newRecordId(){
  return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ("r" + Date.now() + "_" + Math.random().toString(36).slice(2));
}

const FORM_LABELS = {
  sgf011: "SG-F-011 · Control y Entrega",
};

function canvasHasInk(canvas){ // true si la firma tiene algún trazo
  const px = canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  for(let i=3;i<px.length;i+=4){ if(px[i] !== 0) return true; }
  return false;
}

function formHasContent(formId){
  formId = formId || "mainForm";
  // Un formulario solo con firmas (sin texto) también cuenta como lleno y se guarda al limpiar
  const hasSigs = Array.from(document.querySelectorAll(`#${formId} canvas.sig-target`)).some(canvasHasInk);
  if(hasSigs) return true;
  const data = serializeForm();
  return data.values.some(v => v !== "" && v !== false) || Object.values(data.named).some(v => v !== "") || data.metodoImgs.length > 0;
}

async function saveToHistory(status, formType, pdf){
  formType = formType || "sgf011";
  let data, meta;
  {
    data = serializeForm();
    meta = {
      referencia: fv("referencia") || "(sin referencia)",
      area: fv("area") || "",
      fecha_lanzamiento: fv("fecha_lanzamiento") || "",
      estado: radioValue("estado") || "",
      tipo: fChecked("tipo_nuevo") ? "Nuevo" : (fChecked("tipo_actualizado") ? "Actualizado" : ""),
    };
  }
  const id = editandoId[formType] || newRecordId();
  if(!pdf && editandoId[formType]){ // conservar el PDF ya generado si solo se guarda como borrador
    const prev = await apiGetRecord(id).catch(()=> null) || await idbGetRecord(SAVED_STORE, id);
    pdf = prev?.pdf;
  }
  const record = { id, formType, status, savedAt: new Date().toISOString(), meta, data, pdf };
  try{
    await apiPutRecord(record);
  }catch(e){
    // El servidor respondió que no (permiso, datos inválidos...): no se
    // guarda en el equipo para reintentar, se avisa y se deja el formulario como está.
    if(e.status && e.status < 500) throw e;
    // Sin conexión: queda en este equipo y se sube al servidor la próxima vez que se abra el historial
    console.error(e);
    await idbPutRecord(SAVED_STORE, record);
    showToast("Sin conexión con el servidor: se guardó en este equipo y se subirá al historial cuando haya conexión.");
  }
  editandoId[formType] = id;
  return record;
}

/* Historial en la base de la app (tabla formatos_registros). IndexedDB solo guarda lo pendiente por subir. */
function authHeaders(extra){
  return Object.assign({ "Authorization": "Bearer " + (localStorage.getItem("token") || "") }, extra || {});
}
// Error con el estado HTTP y el mensaje que manda el servidor ({ error }).
async function errorDeRespuesta(res, porDefecto){
  let msg = porDefecto || `Error ${res.status}`;
  try{ const j = await res.json(); if(j && j.error) msg = j.error; }catch(e){ /* sin JSON */ }
  const err = new Error(msg);
  err.status = res.status;
  if(res.status === 401){ // sesión vencida: volver a iniciar sesión
    localStorage.removeItem("token");
    setTimeout(()=>location.reload(), 1800);
  }
  return err;
}
async function apiFetchJson(url, options){
  options = Object.assign({}, options || {});
  options.headers = authHeaders(options.headers);
  const res = await fetch(url, options);
  if(!res.ok) throw await errorDeRespuesta(res);
  return res.json();
}
function apiListRecords(){ return apiFetchJson(HISTORY_URL); }
async function apiGetRecord(id){
  const res = await fetch(`${HISTORY_URL}/${encodeURIComponent(id)}`, { headers: authHeaders() });
  if(res.status === 404) return null;
  if(!res.ok) throw await errorDeRespuesta(res, `Error ${res.status} al leer el historial`);
  return res.json();
}
// text/plain: con firmas e imágenes el formulario pasa del límite de 100 kB
// del JSON general de la app (el servidor lo lee con express.text).
function apiPutRecord(record){
  return apiFetchJson(`${HISTORY_URL}/${encodeURIComponent(record.id)}`, {
    method: "PUT", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify(record),
  });
}
function apiDeleteRecord(id){
  return apiFetchJson(`${HISTORY_URL}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// Sube al servidor los formularios que quedaron solo en este equipo (sin conexión o de antes del historial compartido)
async function syncPendingRecords(){
  let pending = [];
  try{ pending = await idbGetAllRecords(SAVED_STORE); }catch(e){ return; }
  for(const record of pending){
    try{
      await apiPutRecord(record);
      await idbDeleteRecord(SAVED_STORE, record.id);
    }catch(e){
      if(e.status && e.status < 500){ console.error("Pendiente rechazado por el servidor:", record.id, e.message); continue; }
      return; // sigue sin conexión; se intenta de nuevo después
    }
  }
}

function fmtSavedDate(iso){
  try{
    const d = new Date(iso);
    return d.toLocaleDateString("es-CO", { day:"2-digit", month:"2-digit", year:"numeric" }) + " " +
           d.toLocaleTimeString("es-CO", { hour:"2-digit", minute:"2-digit" });
  }catch(e){ return ""; }
}

async function renderSavedList(){
  const listEl = document.getElementById("saved-list");
  const emptyEl = document.getElementById("saved-empty");
  if(!listEl) return;
  await syncPendingRecords();
  let records = [];
  try{
    records = await apiListRecords();
  }catch(e){
    console.error(e);
    showToast("No se pudo cargar el historial del servidor. Se muestran solo los guardados en este equipo.");
    try{ records = (await idbGetAllRecords(SAVED_STORE)).map(r=>Object.assign({}, r, { pendiente: true })); }catch(e2){ records = []; }
  }
  records.sort((a,b)=> (b.savedAt||"").localeCompare(a.savedAt||""));

  const term = (document.getElementById("saved-search")?.value || "").trim().toLowerCase();
  if(term){
    records = records.filter(r=>{
      const hay = [r.meta?.referencia, r.meta?.area, r.meta?.estado, r.meta?.tipo, r.status, FORM_LABELS[r.formType]]
        .filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }

  listEl.innerHTML = "";
  emptyEl.style.display = records.length ? "none" : "";

  records.forEach(r=>{
    const item = document.createElement("div");
    item.className = "saved-item";
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    item.onclick = ()=> loadSavedRecord(r.id);
    item.onkeydown = (evt)=>{ if(evt.target === item && (evt.key === "Enter" || evt.key === " ")){ evt.preventDefault(); loadSavedRecord(r.id); } };
    const badgeClass = r.status === "PDF generado" ? "badge-generado" : "badge-borrador";
    // Los textos vienen de lo que escribió cada persona: se escapan.
    const pendiente = r.pendiente ? `<span class="saved-badge badge-pendiente"><i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i> Sin subir</span>` : "";
    item.innerHTML = `
      <div class="saved-item-main">
        <div class="saved-item-doc">${escHtml(FORM_LABELS[r.formType] || r.formType)}</div>
        <div class="saved-item-title">${escHtml(r.meta?.referencia || "(sin referencia)")}</div>
        <div class="saved-item-sub">${escHtml([r.meta?.area, r.meta?.estado, r.meta?.tipo].filter(Boolean).join(" · ") || "Sin datos adicionales")}</div>
        <div class="saved-item-date">Guardado: ${escHtml(fmtSavedDate(r.savedAt))}${r.creadoPor ? ` · ${escHtml(r.creadoPor)}` : ""}</div>
      </div>
      <div class="saved-item-side">
        <span class="saved-badge ${badgeClass}">${escHtml(r.status)}</span>
        ${pendiente}
        ${r.pdf?.url ? `<button type="button" class="btn btn-secondary saved-pdf" title="${escHtml(r.pdf.carpeta + "/" + r.pdf.nombre)}"><i class="fa-solid fa-file-pdf" aria-hidden="true"></i> Ver PDF</button>` : ""}
        ${r.imagen?.url ? `<button type="button" class="btn btn-secondary saved-pdf saved-img" title="${escHtml(r.imagen.carpeta + "/" + r.imagen.nombre)}"><i class="fa-solid fa-image" aria-hidden="true"></i> Ver imagen</button>` : ""}
        ${r.imagen?.url && !r.pendiente ? `<button type="button" class="btn btn-secondary saved-pdf saved-wa"><i class="fa-brands fa-whatsapp" aria-hidden="true"></i> Enviar a mi WhatsApp</button>` : ""}
        ${(r.puedeEliminar || r.pendiente) ? `<button type="button" class="row-remove saved-delete" title="Eliminar" aria-label="Eliminar"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>` : ""}
      </div>`;
    const delBtn = item.querySelector(".saved-delete");
    if(delBtn) delBtn.onclick = (evt)=> deleteSavedRecord(evt, r.id, !!r.pendiente);
    const pdfBtn = item.querySelector(".saved-pdf:not(.saved-img):not(.saved-wa)");
    if(pdfBtn){
      pdfBtn.onclick = (evt)=>{ evt.stopPropagation(); abrirPdfGuardado(r.pdf.url); };
    }
    const imgBtn = item.querySelector(".saved-img");
    if(imgBtn){
      imgBtn.onclick = (evt)=>{ evt.stopPropagation(); abrirPdfGuardado(r.imagen.url); };
    }
    const waBtn = item.querySelector(".saved-wa");
    if(waBtn){
      waBtn.onclick = (evt)=>{ evt.stopPropagation(); enviarImagenWhatsapp(r.id, waBtn); };
    }
    listEl.appendChild(item);
  });
}

async function loadSavedRecord(id){
  let record = null;
  try{ record = await apiGetRecord(id); }catch(e){ console.error(e); }
  if(!record){
    record = await idbGetRecord(SAVED_STORE, id).catch(()=>null);
    if(record) record = Object.assign({}, record, { puedeEditar: true });
  }
  if(!record || !record.data){ showToast("No se pudo abrir el formulario guardado."); return; }
  if(record.formType !== "sgf011"){ showToast("Este formato ya no está disponible en el módulo."); return; }
  editandoId.sgf011 = id;
  marcarSoloLectura("sgf011", record.puedeEditar === false);
  openForm("sgf011");
  restoreDraft(record.data);
  showToast(`${record.puedeEditar === false ? "Viendo" : "Editando"}: ${record.meta?.referencia || "formulario guardado"}`);
}

async function deleteSavedRecord(evt, id, soloLocal){
  evt.stopPropagation();
  if(!confirm("¿Eliminar este formulario guardado? Si tiene PDF o imagen, los archivos pasan a la subcarpeta _Eliminados.")) return;
  if(!soloLocal){
    try{
      await apiDeleteRecord(id);
    }catch(e){
      console.error(e);
      showToast(e.status ? `No se pudo eliminar: ${e.message}` : "No se pudo eliminar: sin conexión con el servidor.");
      return;
    }
  }
  await idbDeleteRecord(SAVED_STORE, id).catch(()=>{});
  Object.keys(editandoId).forEach(k=>{ if(editandoId[k] === id) editandoId[k] = null; });
  renderSavedList();
}

// "Enviar a mi WhatsApp" (02/12/2026): el bot de la app manda la imagen
// "Constancia de método" al teléfono del usuario (Gestión -> Usuarios).
async function enviarImagenWhatsapp(id, boton){
  const html = boton.innerHTML;
  boton.disabled = true;
  boton.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Enviando…';
  try{
    await apiFetchJson(`${HISTORY_URL}/${encodeURIComponent(id)}/whatsapp`, { method: "POST" });
    showToast("Imagen enviada a tu WhatsApp");
  }catch(e){
    showToast(e.message || "No se pudo enviar por WhatsApp");
  }finally{
    boton.disabled = false;
    boton.innerHTML = html;
  }
}

function escHtml(v){
  return String(v == null ? "" : v).replace(/[&<>"']/g, c=>({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

// El PDF se pide con la sesión y se abre como blob (una pestaña nueva no
// lleva el encabezado Authorization). La pestaña se abre antes de esperar
// la respuesta para que el navegador no la bloquee como ventana emergente.
async function abrirPdfGuardado(url){
  const ventana = window.open("", "_blank");
  try{
    const res = await fetch(API_BASE + url, { headers: authHeaders() });
    if(!res.ok) throw await errorDeRespuesta(res, "No se pudo abrir el archivo");
    const blobUrl = URL.createObjectURL(await res.blob());
    if(ventana){ ventana.location.href = blobUrl; }
    else{ const a = document.createElement("a"); a.href = blobUrl; a.target = "_blank"; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(()=>URL.revokeObjectURL(blobUrl), 120000);
  }catch(e){
    if(ventana) ventana.close();
    showToast(e.message || "No se pudo abrir el PDF.");
  }
}

// Formulario de otra persona sin permiso para editarlo: se oculta la barra
// (limpiar / generar PDF) y no se guarda borrador.
function marcarSoloLectura(formType, valor){
  soloLectura[formType] = !!valor;
  const vista = document.getElementById("view-" + formType);
  if(!vista) return;
  const aviso = vista.querySelector(".fd-solo-lectura");
  const barra = vista.querySelector(".fd-toolbar");
  if(aviso) aviso.style.display = valor ? "" : "none";
  if(barra) barra.style.display = valor ? "none" : "";
}

function openSavedList(){
  openForm("guardados");
  renderSavedList();
}

/* ---------- Construcción del PDF real (texto vectorial, sin capturas de pantalla) ---------- */
function buildFilename(){
  const referencia = (document.getElementById("referencia").value || "sin_referencia").trim().replace(/[^a-z0-9-]+/gi,"_");
  const today = new Date().toISOString().slice(0,10);
  return `SG-F-011_Control_Entrega_${referencia}_${today}.pdf`;
}

function fv(name, formId){ // valor de un input/textarea de un formulario por name (por defecto mainForm)
  const el = document.querySelector(`#${formId || "mainForm"} [name="${name}"]`);
  return el ? el.value.trim() : "";
}
function fChecked(name, formId){
  const el = document.querySelector(`#${formId || "mainForm"} [name="${name}"]`);
  return !!(el && el.checked);
}
function radioValue(name, formId){
  const el = document.querySelector(`#${formId || "mainForm"} input[name="${name}"]:checked`);
  return el ? el.value : "";
}
function rowValues(tr){
  const tds = Array.from(tr.querySelectorAll("td")).filter(td=>!td.classList.contains("col-remove"));
  return tds.map(td=>{
    if(td.classList.contains("item-label")) return td.textContent.trim();
    if(td.querySelector("canvas")) return ""; // firmas se dibujan aparte
    const input = td.querySelector("input,select,textarea");
    if(!input) return "";
    if(input.type === "checkbox") return input.checked ? "Sí" : "No";
    return input.value || "";
  });
}

function buildPdfDoc(){
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageW = 210, pageH = 297;
  const marginX = 12;
  const contentW = pageW - marginX*2;
  const NAVY = [31,56,100], LIGHTBLUE = [220,230,241], RED = [211,20,30],
        TEXT = [27,36,48], MUTED = [91,102,117], BORDER = [190,199,209];
  let y = 0;

  function newPage(){ doc.addPage(); y = 14; }
  function ensureSpace(h){ if(y + h > pageH - 16){ newPage(); } }

  // ---------- Encabezado ----------
  doc.setFillColor(...RED);
  doc.rect(0, 0, pageW, 9, "F");
  doc.setFontSize(7.5);
  doc.setTextColor(255,255,255);
  doc.text("www.plast-innova.com.co", pageW - marginX, 6, { align: "right" });

  y = 15;
  const logoW = 38, logoX = marginX;
  try{
    const logoImg = document.querySelector(".brand-mark img");
    if(logoImg && logoImg.complete && logoImg.naturalWidth){
      const h = logoW * (logoImg.naturalHeight/logoImg.naturalWidth);
      doc.addImage(logoParaPdf(logoImg), "PNG", logoX, y, logoW, h);
    }
  }catch(e){ /* si falla el logo, se sigue sin él */ }

  const metaW = 44;
  const metaKW = 19, metaRowH = 5.5;
  const titleAreaStart = logoX + logoW + 4;
  const titleAreaEnd = pageW - marginX - metaW - 4;
  const titleCenterX = (titleAreaStart + titleAreaEnd) / 2;
  const titleMaxWidth = titleAreaEnd - titleAreaStart;

  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED);
  doc.text("Formato integrado", titleCenterX, y+3, { align: "center" });
  doc.setFontSize(11.5);
  doc.setFont("helvetica","bold");
  doc.setTextColor(...NAVY);
  const titleLines = doc.splitTextToSize("Control y Entrega de Producto Nuevo / Modificado", titleMaxWidth);
  doc.text(titleLines, titleCenterX, y+9.5, { align: "center" });
  doc.setFont("helvetica","normal");

  let metaY = y;
  [["Código","SG-F-011"],["Versión","01"],["Fecha","12/03/2024"]].forEach(([k,v])=>{
    doc.setDrawColor(...BORDER);
    doc.setFillColor(...LIGHTBLUE);
    doc.rect(pageW-marginX-metaW, metaY, metaKW, metaRowH, "FD");
    doc.setFillColor(255,255,255);
    doc.rect(pageW-marginX-metaW+metaKW, metaY, metaW-metaKW, metaRowH, "FD");
    doc.setFontSize(7.5);
    doc.setTextColor(...NAVY);
    doc.setFont("helvetica","bold");
    doc.text(k, pageW-marginX-metaW+2, metaY+3.7);
    doc.setFont("helvetica","normal");
    doc.setTextColor(...TEXT);
    doc.text(v, pageW-marginX-metaW+metaKW+2, metaY+3.7);
    metaY += metaRowH;
  });

  y += 24;
  doc.setDrawColor(...BORDER);
  doc.line(marginX, y, pageW-marginX, y);
  y += 5;

  function sectionHead(num, title){
    ensureSpace(11);
    doc.setFillColor(...NAVY);
    doc.rect(marginX, y, contentW, 7, "F");
    doc.setTextColor(255,255,255);
    doc.setFontSize(9.5);
    doc.setFont("helvetica","bold");
    doc.text(num ? `${num}   ${title}` : title, marginX+2.5, y+4.8);
    doc.setFont("helvetica","normal");
    y += 7 + 3.5;
  }

  function labelValue(label, value, width){
    ensureSpace(11);
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.text(label, marginX, y);
    doc.setFontSize(9.5);
    doc.setTextColor(...TEXT);
    const lines = doc.splitTextToSize(value || "—", width);
    doc.text(lines, marginX, y+4.3);
    return lines.length * 4.3;
  }

  function fieldsRow(fields){ // [[label,value,width],...] en una fila horizontal
    const gap = 6;
    const totalW = fields.reduce((a,f)=>a+f[2],0) + gap*(fields.length-1);
    let x = marginX;
    let maxH = 0;
    ensureSpace(11);
    fields.forEach(([label,value,width])=>{
      doc.setFontSize(7.5);
      doc.setTextColor(...MUTED);
      doc.text(label, x, y);
      doc.setFontSize(9.5);
      doc.setTextColor(...TEXT);
      const lines = doc.splitTextToSize(value || "—", width);
      doc.text(lines, x, y+4.3);
      maxH = Math.max(maxH, lines.length*4.3);
      x += width + gap;
    });
    y += maxH + 6.5;
  }

  function checkboxLine(items){ // [[label, checked],...]
    ensureSpace(7);
    let x = marginX;
    items.forEach(([label, checked])=>{
      doc.setDrawColor(...BORDER);
      doc.rect(x, y-3, 3.2, 3.2);
      if(checked){
        doc.setDrawColor(...NAVY);
        doc.setLineWidth(0.5);
        doc.line(x+0.4, y-1.4, x+1.3, y-0.4);
        doc.line(x+1.3, y-0.4, x+2.8, y-2.8);
        doc.setLineWidth(0.2);
      }
      doc.setFontSize(9);
      doc.setTextColor(...TEXT);
      doc.text(label, x+4.5, y-0.4);
      x += 4.5 + doc.getTextWidth(label) + 8;
    });
    y += 7;
  }

  function autoTableBlock(head, body, colStyles){
    ensureSpace(14);
    doc.autoTable({
      head: [head],
      body: body,
      startY: y,
      margin: { left: marginX, right: marginX },
      theme: "grid",
      styles: { fontSize: 8.3, textColor: TEXT, lineColor: BORDER, cellPadding: 1.6, valign: "middle" },
      headStyles: { fillColor: LIGHTBLUE, textColor: NAVY, fontStyle: "bold", fontSize: 8.3 },
      columnStyles: colStyles || {},
    });
    y = doc.lastAutoTable.finalY + 6;
  }

  // ---------- 1. Información general ----------
  sectionHead(1, "Información general");
  fieldsRow([
    ["Referencia", fv("referencia"), 58],
    ["Fecha de lanzamiento", fv("fecha_lanzamiento"), 46],
    ["Área", fv("area"), 58],
  ]);
  checkboxLine([["Nuevo", fChecked("tipo_nuevo")],["Actualizado", fChecked("tipo_actualizado")]]);
  y += 1;
  const descH = labelValue("Descripción del cambio", fv("descripcion_cambio"), contentW);
  y += descH + 6.5;
  fieldsRow([
    ["Responsable calidad", fv("resp_calidad"), 58],
    ["Responsable líder", fv("resp_lider"), 58],
    ["Responsable producción", fv("resp_produccion"), 58],
  ]);

  // ---------- 2. Preparación ----------
  sectionHead(2, "Preparación (antes de ir a planta)");
  autoTableBlock(
    ["Ítem","Sí / No","Observaciones"],
    Array.from(document.querySelectorAll("#prep-body tr")).map(tr=>rowValues(tr)),
    { 0:{cellWidth:70}, 1:{cellWidth:20, halign:"center"} }
  );

  // ---------- 3. Riesgos y condiciones especiales ----------
  sectionHead(3, "Riesgos y condiciones especiales");
  autoTableBlock(
    ["Riesgo","Acción definida","Responsable"],
    Array.from(document.querySelectorAll("#riesgos-body tr")).map(tr=>rowValues(tr))
  );

  // ---------- 4. Capacitación en planta ----------
  sectionHead(4, "Capacitación en planta (checklist)");
  autoTableBlock(
    ["Ítem","Sí / No","Responsable","Observaciones"],
    Array.from(document.querySelectorAll("#capacitacion-body tr")).map(tr=>rowValues(tr)),
    { 0:{cellWidth:55}, 1:{cellWidth:16, halign:"center"} }
  );

  // ---------- 5. Producción de prueba ----------
  sectionHead(5, "Producción de prueba / arranque controlado");
  autoTableBlock(
    ["Ítem","Sí / No","Observaciones"],
    Array.from(document.querySelectorAll("#arranque-body tr")).map(tr=>rowValues(tr)),
    { 0:{cellWidth:70}, 1:{cellWidth:20, halign:"center"} }
  );

  // ---------- 6. Resultados iniciales ----------
  sectionHead(6, "Resultados iniciales");
  autoTableBlock(
    ["Indicador","Resultado","Meta","Cumple"],
    Array.from(document.querySelectorAll("#resultados-body tr")).map(tr=>rowValues(tr)),
    { 3:{cellWidth:22, halign:"center"} }
  );

  // ---------- 7. Método final definido ----------
  sectionHead(7, "Método final definido");
  y += labelValue("Producción", fv("metodo_produccion"), contentW) + 6.5;
  y += labelValue("Inspección", fv("metodo_inspeccion"), contentW) + 6.5;
  y += labelValue("Condiciones especiales", fv("metodo_condiciones"), contentW) + 6.5;

  // Imágenes del método (2 por fila, con su descripción)
  if(metodoImgs.length){
    const gapImg = 6, colW = (contentW - gapImg)/2, maxImgH = 70;
    for(let i=0;i<metodoImgs.length;i+=2){
      const pair = metodoImgs.slice(i,i+2).map(it=>{
        let w = colW, h = maxImgH;
        try{
          const p = doc.getImageProperties(it.data);
          const sc = Math.min(colW/p.width, maxImgH/p.height);
          w = p.width*sc; h = p.height*sc;
        }catch(e){}
        doc.setFontSize(8);
        const capLines = it.caption ? doc.splitTextToSize(it.caption, colW) : [];
        return { it, w, h, capLines };
      });
      const rowH = Math.max(...pair.map(p=>p.h + (p.capLines.length ? p.capLines.length*3.6 + 2 : 0)));
      ensureSpace(rowH + 4);
      pair.forEach((p,k)=>{
        const x = marginX + k*(colW + gapImg);
        try{ doc.addImage(p.it.data, "JPEG", x + (colW - p.w)/2, y, p.w, p.h); }catch(e){}
        if(p.capLines.length){
          doc.setFontSize(8);
          doc.setTextColor(...MUTED);
          doc.text(p.capLines, x, y + p.h + 4);
        }
      });
      y += rowH + 6;
    }
  }

  // ---------- 8. Estado de la referencia ----------
  sectionHead(8, "Estado de la referencia");
  const estado = radioValue("estado");
  checkboxLine([["Crítico", estado==="Crítico"],["En ajuste", estado==="En ajuste"],["Estable", estado==="Estable"]]);
  y += 3;

  // ---------- 9. Criterios para pasar a Estable + firmas ----------
  // 02/12/2026 (pedido por Julio): la sección 9 completa (título, 4
  // criterios y las 3 firmas, unos 75 mm) va en una sola hoja: si no cabe,
  // pasa entera a la siguiente. Antes cada firma revisaba el espacio por su
  // cuenta y, cerca del final de la hoja, quedaba una firma por hoja.
  ensureSpace(10.5 + 4 * 7 + 3 + 24 + 9);
  sectionHead(9, 'Criterios para pasar a "Estable"');
  checkboxLine([["100% operarios capacitados", fChecked("crit_operarios")]]);
  checkboxLine([["Método estandarizado", fChecked("crit_metodo")]]);
  checkboxLine([["Resultados cumplen meta", fChecked("crit_resultados")]]);
  checkboxLine([["Sin reprocesos recurrentes", fChecked("crit_reprocesos")]]);
  y += 3;

  // centrado: título centrado sobre su recuadro. sinSalto: el espacio ya se
  // revisó para toda la fila de firmas (no salta de hoja por su cuenta).
  function drawSignature(canvasId, label, x, w, h, centrado, sinSalto){
    if(!sinSalto) ensureSpace(h + 8);
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    if(centrado) doc.text(label, x + w / 2, y, { align: "center" });
    else doc.text(label, x, y);
    doc.setDrawColor(...BORDER);
    doc.rect(x, y+1.5, w, h);
    try{
      const canvas = document.getElementById(canvasId);
      const dataUrl = canvas.toDataURL("image/png");
      doc.addImage(dataUrl, "PNG", x, y+1.5, w, h);
    }catch(e){ /* firma vacía o no soportada */ }
  }
  const sigW = (contentW - 12) / 3;
  ensureSpace(24 + 8);                 // una sola revisión para las tres
  const sigTopY = y;
  drawSignature("sig1", "Firma calidad", marginX, sigW, 24, true, true);
  drawSignature("sig2", "Firma líder", marginX+sigW+6, sigW, 24, true, true);
  drawSignature("sig3", "Firma producción", marginX+2*(sigW+6), sigW, 24, true, true);
  y = sigTopY + 24 + 9;

  // ---------- 10. Validación por operario ----------
  sectionHead(10, "Validación por operario");
  const opRows = Array.from(document.querySelectorAll("#operarios-body tr"));
  const opCanvases = document.querySelectorAll("#operarios-body canvas.mini-sig");
  const opBody = opRows.map(tr=>{
    const vals = rowValues(tr);
    return [vals[0], vals[1], vals[2], vals[3], ""];
  });
  ensureSpace(14);
  doc.autoTable({
    head: [["Operario","Ejecuta bien","Inspecciona bien","Aprobado","Firma"]],
    body: opBody,
    startY: y,
    margin: { left: marginX, right: marginX },
    theme: "grid",
    styles: { fontSize: 8, textColor: TEXT, lineColor: BORDER, cellPadding: 1.6, minCellHeight: 12, valign:"middle" },
    headStyles: { fillColor: LIGHTBLUE, textColor: NAVY, fontStyle: "bold", fontSize: 8 },
    columnStyles: { 1:{cellWidth:22,halign:"center"}, 2:{cellWidth:26,halign:"center"}, 3:{cellWidth:20,halign:"center"}, 4:{cellWidth:32} },
    didDrawCell: (data)=>{
      if(data.section === "body" && data.column.index === 4){
        const canvas = opCanvases[data.row.index];
        if(canvas){
          try{
            const dataUrl = canvas.toDataURL("image/png");
            const pad = 1;
            doc.addImage(dataUrl, "PNG", data.cell.x+pad, data.cell.y+pad, data.cell.width-pad*2, data.cell.height-pad*2);
          }catch(e){}
        }
      }
    }
  });
  y = doc.lastAutoTable.finalY + 6;

  // ---------- 11. Cobertura de capacitación ----------
  sectionHead(11, "Cobertura de capacitación");
  autoTableBlock(
    ["Total operarios","Capacitados","Pendientes","% Cobertura"],
    [[
      document.getElementById("cob-total").value || "",
      document.getElementById("cob-capacitados").value || "",
      document.getElementById("cob-pendientes").value || "",
      document.getElementById("cob-pct").value || "",
    ]]
  );

  // ---------- 12. Observaciones del departamento de electrónica ----------
  sectionHead(12, "Observaciones del departamento de electrónica");
  ensureSpace(14);
  doc.autoTable({
    body: [[fv("obs_electronica") || "—"]],
    startY: y,
    margin: { left: marginX, right: marginX },
    theme: "grid",
    styles: { fontSize: 9.5, textColor: TEXT, lineColor: BORDER, cellPadding: 3, minCellHeight: 24, valign: "top" },
  });
  y = doc.lastAutoTable.finalY + 6;
  ensureSpace(11);
  doc.setFontSize(7.5);
  doc.setTextColor(...MUTED);
  doc.text("Nombre de quien revisa (electrónica)", marginX, y);
  doc.setFontSize(9.5);
  doc.setTextColor(...TEXT);
  doc.text(fv("nombre_electronica") || "—", marginX, y+4.3);
  y += 11;
  drawSignature("sig4", "Firma departamento de electrónica", marginX, sigW, 24);
  y += 24 + 9;

  // ---------- Control de cambios ----------
  sectionHead(null, "Control de cambios");
  const controlCambiosInputs = Array.from(document.querySelectorAll("#mainForm .section")).find(s=>{
    const h = s.querySelector(".section-head");
    return h && h.textContent.trim() === "Control de cambios";
  })?.querySelectorAll("input");
  const ccVals = controlCambiosInputs ? Array.from(controlCambiosInputs).map(i=>i.value) : ["","","",""];
  autoTableBlock(["Versión","Fecha de aprobación","Sección modificada","Descripción de las modificaciones"], [ccVals]);

  // ---------- Pie de aprobación ----------
  const apInputs = document.querySelector("#mainForm .approval-footer")?.querySelectorAll("input");
  const apVals = apInputs ? Array.from(apInputs).map(i=>i.value) : ["","","",""];
  autoTableBlock(["Fecha","Elaboró","Revisó","Autorizó"], [apVals]);

  return doc;
}

// Envía el PDF al servidor, que lo guarda en files/<subcarpeta del formato>
async function uploadPdf(blob, filename, formType, imagen){
  if(!editandoId[formType]) editandoId[formType] = newRecordId();
  const body = new FormData();
  body.append("id", editandoId[formType]);
  body.append("nombre", filename);
  body.append("formato", formType);
  body.append("referencia", fv("referencia"));
  body.append("archivo", blob, filename);
  if(imagen) body.append("imagen", imagen, nombreImagenMetodo());
  const res = await fetch(PDF_UPLOAD_URL, { method: "POST", body, headers: authHeaders() });
  if(!res.ok) throw await errorDeRespuesta(res, `Error ${res.status} al guardar el PDF`);
  return res.json(); // { nombre, carpeta, url, imagen: { nombre, carpeta, url } }
}
/* ---------- Imagen "Constancia de método" (01/12/2026, pedido por Julio) ----------
   PNG para imprimir o compartir por WhatsApp en planta, con los datos del
   SG-F-011: referencia, fecha, área, tipo, estado, método final (producción,
   inspección, novedades) y responsables. Diseño definido por Julio (medidas
   en px de diseño, se exporta al doble: 1120 px de ancho). Los textos se
   copian tal como se escribieron; solo se parten las líneas que no caben. */
const IMG_W = 560, IMG_ESCALA = 2;
const IMG_FUENTE = '"Segoe UI", Roboto, Arial, "Segoe UI Emoji", "Noto Color Emoji", "Apple Color Emoji", sans-serif';
const IMG_ESTADOS = {
  "Estable":   { texto: "#1E7E34", punto: "#1E7E34" },
  "En ajuste": { texto: "#A15C00", punto: "#E08E00" },
  "Crítico":   { texto: "#B02A37", punto: "#B02A37" },
};

function imgFont(ctx, tam, peso, cursiva){
  ctx.font = `${cursiva ? "italic " : ""}${peso || 400} ${tam}px ${IMG_FUENTE}`;
}

// Parte el texto al ancho disponible respetando saltos de línea y líneas en
// blanco. Una palabra más ancha que la línea se corta por caracteres.
function imgPartir(ctx, texto, ancho){
  const lineas = [];
  String(texto).replace(/\r\n?/g, "\n").split("\n").forEach(parrafo=>{
    if(parrafo === ""){ lineas.push(""); return; }
    let actual = "";
    parrafo.split(/(\s+)/).forEach(trozo=>{
      if(trozo === "") return;
      const prueba = actual + trozo;
      if(ctx.measureText(prueba).width <= ancho){ actual = prueba; return; }
      if(actual.trim() !== ""){ lineas.push(actual.replace(/\s+$/, "")); actual = ""; }
      if(/^\s+$/.test(trozo)) return;
      let palabra = trozo;
      while(ctx.measureText(palabra).width > ancho){
        let n = palabra.length - 1;
        while(n > 1 && ctx.measureText(palabra.slice(0, n)).width > ancho) n--;
        lineas.push(palabra.slice(0, n));
        palabra = palabra.slice(n);
      }
      actual = palabra;
    });
    lineas.push(actual.replace(/\s+$/, ""));
  });
  return lineas;
}

function imgTextoVacio(v){
  const t = String(v || "").trim();
  return t === "" || t === "—" || t === "-";
}

function imgFecha(iso){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || "");
}

// "Generado dd/mm/aaaa hh:mm a. m." en hora de Colombia.
function imgGeneradoAhora(){
  const partes = {};
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true })
    .formatToParts(new Date()).forEach(p=>{ partes[p.type] = p.value; });
  const ampm = String(partes.dayPeriod || "").toUpperCase() === "PM" ? "p. m." : "a. m.";
  return `Generado ${partes.day}/${partes.month}/${partes.year} ${partes.hour}:${partes.minute} ${ampm}`;
}

function imgRect(ctx, x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Datos para la imagen, sacados del formulario SG-F-011.
function datosImagenMetodo(){
  const cond = fv("metodo_condiciones");
  const elec = fv("obs_electronica");
  const condVacia = imgTextoVacio(cond), elecVacia = imgTextoVacio(elec);
  let novedades = condVacia ? "" : cond;
  if(!elecVacia && elec.trim() !== cond.trim()){
    novedades = (novedades ? novedades + "\n" : "") + "Electrónica: " + elec;
  }
  const tipos = [];
  if(fChecked("tipo_nuevo")) tipos.push("🆕 Nuevo");
  if(fChecked("tipo_actualizado")) tipos.push("🔄 Actualizado");
  return {
    referencia: fv("referencia") || "(sin referencia)",
    fecha: imgFecha(fv("fecha_lanzamiento")),
    area: fv("area"),
    tipos,
    estado: radioValue("estado"),
    produccion: imgTextoVacio(fv("metodo_produccion")) ? "—" : fv("metodo_produccion"),
    inspeccion: imgTextoVacio(fv("metodo_inspeccion")) ? "—" : fv("metodo_inspeccion"),
    novedades,
    responsables: [["CALIDAD", fv("resp_calidad")], ["LÍDER", fv("resp_lider")], ["PRODUCCIÓN", fv("resp_produccion")]],
  };
}

async function construirImagenMetodo(){
  const d = datosImagenMetodo();
  if(document.fonts && document.fonts.ready) await document.fonts.ready;
  const medir = document.createElement("canvas").getContext("2d");

  // ---- medidas (primera pasada)
  const M = 20;
  const pill = d.estado && IMG_ESTADOS[d.estado] ? d.estado : null;
  imgFont(medir, 12, 700);
  const pillW = pill ? Math.ceil(medir.measureText(pill).width) + 36 : 0;
  imgFont(medir, 27, 800);
  const refLineas = imgPartir(medir, d.referencia, IMG_W - 2 * M - (pill ? pillW + 12 : 0));
  const metaItems = [];
  if(d.fecha) metaItems.push("📅 " + d.fecha);
  if(d.area) metaItems.push("🏭 " + d.area);
  d.tipos.forEach(t=>metaItems.push(t));
  imgFont(medir, 13, 700);
  const metaLineas = imgPartir(medir, metaItems.join("     "), IMG_W - 2 * M);
  const rojoH = M + 14 + 4 + refLineas.length * 32 + (metaItems.length ? 8 + metaLineas.length * 18 : 0) + M - 4;

  const COL = 128, LH = 19.5;
  const sinNovedades = !d.novedades;
  const franjas = [
    { emoji: "⚙️", titulo: "CÓMO SE HACE", sub: "Producción", color: "#1F3864", fondo: "#E8EEF7", texto: d.produccion },
    { emoji: "🔍", titulo: "QUÉ REVISAR", sub: "Inspección", color: "#1E7E34", fondo: "#E6F4EA", texto: d.inspeccion },
    sinNovedades
      ? { emoji: "✔️", titulo: "NOVEDADES", sub: "Condiciones especiales", color: "#8A94A3", fondo: "#F1F3F6", texto: "Sin novedades especiales.", gris: true }
      : { emoji: "⚠️", titulo: "NOVEDADES", sub: "Condiciones especiales", color: "#C77700", fondo: "#FFF3DC", texto: d.novedades },
  ];
  franjas.forEach(f=>{
    imgFont(medir, 13.5, 400, f.gris);
    f.lineas = imgPartir(medir, f.texto, IMG_W - COL - 28);
    f.h = Math.max(78, Math.ceil(f.lineas.length * LH + 24));
  });

  const colW = IMG_W / 3;
  imgFont(medir, 12.5, 400);
  const resp = d.responsables.map(([etq, nombre])=>({ etq, lineas: imgPartir(medir, imgTextoVacio(nombre) ? "—" : nombre, colW - 20) }));
  const respH = 10 + 14 + 4 + Math.max(...resp.map(r=>r.lineas.length)) * 17 + 10;

  const H = 58 + rojoH + franjas.reduce((s, f)=>s + f.h, 0) + (franjas.length - 1) + respH + 28;

  // ---- dibujo (segunda pasada)
  const canvas = document.createElement("canvas");
  canvas.width = IMG_W * IMG_ESCALA;
  canvas.height = Math.ceil(H * IMG_ESCALA);
  const ctx = canvas.getContext("2d");
  ctx.scale(IMG_ESCALA, IMG_ESCALA);
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, IMG_W, H);

  // a) encabezado blanco
  const logo = document.querySelector("#view-sgf011 .brand-mark img");
  if(logo && logo.complete && logo.naturalWidth){
    const lw = 30 * logo.naturalWidth / logo.naturalHeight;
    ctx.drawImage(logo, M, 14, lw, 30);
  }
  ctx.textAlign = "right";
  imgFont(ctx, 11, 400); ctx.fillStyle = "#5B6675";
  ctx.fillText("Constancia de método · Entrega de producto", IMG_W - M, 25);
  imgFont(ctx, 12, 700); ctx.fillStyle = "#1F3864";
  ctx.fillText("SG-F-011", IMG_W - M, 42);
  ctx.textAlign = "left";

  // b) franja roja
  let y = 58;
  const grad = ctx.createLinearGradient(0, 0, IMG_W, 0);
  grad.addColorStop(0, "#B0000A"); grad.addColorStop(1, "#E30613");
  ctx.fillStyle = grad;
  ctx.fillRect(0, y, IMG_W, rojoH);
  imgFont(ctx, 11, 400); ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.fillText("REFERENCIA", M, y + M + 10);
  imgFont(ctx, 27, 800); ctx.fillStyle = "#FFFFFF";
  let ty = y + M + 14 + 4 + 26;
  refLineas.forEach(l=>{ ctx.fillText(l, M, ty); ty += 32; });
  if(pill){
    const c = IMG_ESTADOS[pill];
    const px = IMG_W - M - pillW, py = y + M - 2;
    ctx.fillStyle = "#FFFFFF"; imgRect(ctx, px, py, pillW, 24, 12); ctx.fill();
    ctx.fillStyle = c.punto; ctx.beginPath(); ctx.arc(px + 14, py + 12, 4, 0, Math.PI * 2); ctx.fill();
    imgFont(ctx, 12, 700); ctx.fillStyle = c.texto;
    ctx.fillText(pill, px + 24, py + 16.5);
  }
  if(metaItems.length){
    imgFont(ctx, 13, 700); ctx.fillStyle = "#FFFFFF";
    ty += 8 - 32 + 18 + 4;
    metaLineas.forEach(l=>{ ctx.fillText(l, M, ty); ty += 18; });
  }
  y += rojoH;

  // c) franjas del método
  franjas.forEach((f, i)=>{
    if(i > 0){ ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, y, IMG_W, 1); y += 1; }
    ctx.fillStyle = f.color; ctx.fillRect(0, y, COL, f.h);
    ctx.fillStyle = f.fondo; ctx.fillRect(COL, y, IMG_W - COL, f.h);
    // columna izquierda: emoji, título y subtítulo centrados
    imgFont(ctx, 12.5, 700);
    const tituloL = imgPartir(ctx, f.titulo, COL - 12);
    imgFont(ctx, 10, 400);
    const subL = imgPartir(ctx, f.sub, COL - 12);
    const bloque = 26 + 4 + tituloL.length * 15 + 2 + subL.length * 13;
    let cy = y + (f.h - bloque) / 2;
    ctx.textAlign = "center";
    imgFont(ctx, 22, 400); ctx.fillStyle = "#FFFFFF";
    ctx.fillText(f.emoji, COL / 2, cy + 22);
    cy += 26 + 4;
    imgFont(ctx, 12.5, 700);
    tituloL.forEach(l=>{ ctx.fillText(l, COL / 2, cy + 11); cy += 15; });
    cy += 2;
    imgFont(ctx, 10, 400); ctx.fillStyle = "rgba(255,255,255,.85)";
    subL.forEach(l=>{ ctx.fillText(l, COL / 2, cy + 9); cy += 13; });
    ctx.textAlign = "left";
    // columna derecha: texto
    imgFont(ctx, 13.5, 400, f.gris); ctx.fillStyle = f.gris ? "#8A94A3" : "#1B2430";
    let ly = y + 12 + 14.5;
    f.lineas.forEach(l=>{ ctx.fillText(l, COL + 14, ly); ly += LH; });
    y += f.h;
  });

  // d) responsables
  ctx.strokeStyle = "#CBD3DC"; ctx.lineWidth = 1;
  resp.forEach((r, i)=>{
    const x = i * colW;
    ctx.strokeRect(x + 0.5, y + 0.5, colW - 1, respH - 1);
    imgFont(ctx, 10, 400); ctx.fillStyle = "#5B6675";
    ctx.fillText(r.etq, x + 10, y + 10 + 10);
    imgFont(ctx, 12.5, 400); ctx.fillStyle = "#1B2430";
    let ry = y + 10 + 14 + 4 + 12;
    r.lineas.forEach(l=>{ ctx.fillText(l, x + 10, ry); ry += 17; });
  });
  y += respH;

  // e) pie azul
  ctx.fillStyle = "#1F3864"; ctx.fillRect(0, y, IMG_W, 28);
  imgFont(ctx, 10.5, 400); ctx.fillStyle = "#DFE6F0";
  ctx.fillText("www.plast-innova.com.co", M, y + 18);
  ctx.textAlign = "right";
  ctx.fillText(imgGeneradoAhora(), IMG_W - M, y + 18);
  ctx.textAlign = "left";

  return new Promise((ok, mal)=>canvas.toBlob(b=> b ? ok(b) : mal(new Error("No se pudo crear la imagen")), "image/png"));
}

// Nombre sugerido (el servidor lo vuelve a limpiar y lo hace único).
function nombreImagenMetodo(){
  const ref = (fv("referencia") || "sin_referencia").trim().replace(/[\/\\\s]+/g, "_");
  return `SG-F-011_Metodo_${ref}.png`;
}

let logoPdfCache = null;
function logoParaPdf(img){
  if(logoPdfCache) return logoPdfCache;
  const ancho = Math.min(600, img.naturalWidth);
  const cv = document.createElement("canvas");
  cv.width = ancho;
  cv.height = Math.round(ancho * img.naturalHeight / img.naturalWidth);
  cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
  logoPdfCache = cv.toDataURL("image/png");
  return logoPdfCache;
}

const HTML_BTN_GENERAR = '<i class="fa-solid fa-file-pdf" aria-hidden="true"></i> <span>Generar PDF y guardar</span>';
const HTML_BTN_GENERANDO = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> <span>Generando...</span>';

async function generatePdf(){
  const btn = document.getElementById("generateBtn");
  const filename = buildFilename();

  btn.disabled = true;
  btn.innerHTML = HTML_BTN_GENERANDO;

  try{
    const blob = buildPdfDoc().output("blob");
    const imagen = await construirImagenMetodo();
    const pdf = await uploadPdf(blob, filename, "sgf011", imagen);
    await saveToHistory("PDF generado", "sgf011", { nombre: pdf.nombre, carpeta: pdf.carpeta, url: pdf.url });
    let aviso = `Guardados: ${pdf.carpeta}/${pdf.nombre}${pdf.imagen ? ` y ${pdf.imagen.carpeta}/${pdf.imagen.nombre}` : ""}`;
    if(pdf.whatsapp && pdf.whatsapp.programado) aviso += " · la imagen se envía a tu WhatsApp";
    else if(pdf.whatsapp && pdf.whatsapp.motivo) aviso += ` · WhatsApp: ${pdf.whatsapp.motivo}`;
    showToast(aviso);
    finishAfterSave();
  }catch(err){
    console.error(err);
    btn.disabled = false;
    btn.innerHTML = HTML_BTN_GENERAR;
    showToast(`No se pudo guardar: ${err.message}`);
  }
}

function finishAfterSave(){
  const btn = document.getElementById("generateBtn");
  btn.disabled = false;
  btn.innerHTML = HTML_BTN_GENERAR;
  resetForm();
}

/* ---------- Portal: navegación entre formularios ---------- */
function openForm(id){
  document.querySelectorAll(".form-view").forEach(v=>v.style.display="none");
  const view = document.getElementById("view-"+id);
  if(view) view.style.display = "";
  window.scrollTo(0,0);
}
// Ya no hay pantalla de tarjetas: "volver" lleva al SG-F-011 (o a
// Guardados si la persona solo puede consultar).
function goHome(){
  if(soloLectura.sgf011){ resetForm(); marcarSoloLectura("sgf011", false); }
  if(tienePermiso("formatos.registrar")) openForm("sgf011");
  else openSavedList();
}

/* ---------- Inicialización (después de validar la sesión) ---------- */
function iniciarFormatos(){
  buildChecklist("prep-body", PREP_ITEMS, "obs-only");
  buildChecklist("capacitacion-body", CAP_ITEMS, "responsable-obs");
  buildChecklist("arranque-body", ARRANQUE_ITEMS, "obs-only");
  rebuildDynamicTables();
  updateFolderStatus();
  // Se entra directo al SG-F-011. Con solo formatos.ver no se llenan
  // formularios: se entra a Guardados y no hay botón para volver al formato.
  const puedeLlenar = tienePermiso("formatos.registrar");
  document.querySelectorAll(".fd-solo-registrar").forEach(el=>{ el.style.display = puedeLlenar ? "" : "none"; });
  if(puedeLlenar){
    openForm("sgf011");
    restoreDraftIfAny();
  } else {
    openSavedList();
  }
  syncPendingRecords();
}

/* ---------- Sesión (mismo patrón que Liberación de producto) ---------- */
const PERMISOS_MODULO_FORMATOS = ["formatos.registrar", "formatos.ver", "formatos.gestion"];
let usuarioFormatos = null;

async function initFormatos(){
  token = localStorage.getItem("token");
  if(!token){ document.getElementById("loginOverlay").style.display = "flex"; return; }
  try{
    const res = await fetch("/api/me", { headers: { "Authorization": "Bearer " + token } });
    const data = await res.json();
    if(!res.ok || !data) throw new Error("sin sesión");
    usuarioFormatos = { id: data.id, nombre: data.usuario, rol: data.rol };
  }catch(e){
    localStorage.removeItem("token");
    document.getElementById("loginOverlay").style.display = "flex";
    return;
  }
  await cargarPermisosDelUsuario();
  if(!PERMISOS_MODULO_FORMATOS.some(p => tienePermiso(p))){
    alert("No tienes permiso para acceder al módulo Formularios digitales.");
    location.href = "index.html";
    return;
  }
  DB_NAME = "pi_formatos_u" + usuarioFormatos.id;
  document.getElementById("userNameDisplay").textContent = `${usuarioFormatos.nombre} (${usuarioFormatos.rol || "Usuario"})`;
  const btnVolver = document.getElementById("btnVolverPortal");
  if(btnVolver) btnVolver.style.display = tienePermiso("portal.volver") ? "inline-flex" : "none";
  document.getElementById("loginOverlay").style.display = "none";
  document.getElementById("appHeader").style.display = "flex";
  document.getElementById("appMain").style.display = "block";
  iniciarFormatos();
}

window.doLogout = async function(){
  // El borrador automático queda en este equipo (base local de este usuario).
  try{ await fetch("/api/logout", { method: "POST", headers: authHeaders() }); }catch(e){ /* sin red */ }
  localStorage.removeItem("token");
  location.reload();
};

// doLogin viene de js/comun.js (al iniciar sesión siempre se vuelve al portal).
document.getElementById("loginPass").addEventListener("keypress", (e)=>{ if(e.key === "Enter") doLogin(); });
document.getElementById("loginUser").addEventListener("keypress", (e)=>{ if(e.key === "Enter") doLogin(); });
initFormatos();
