import * as THREE from "three";
import { OrbitControls } from "/vendor/OrbitControls.js";
import { buildScene, addEdges } from "/scene.js";
import { exportDae } from "/dae.js";

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = "inredning3d.v1";

// ---------------- 3D-vy (Z uppåt, millimeter) ----------------

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const wrap = $("canvas-wrap");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
wrap.appendChild(renderer.domElement);

const scene3d = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 10, 500000);
camera.up.set(0, 0, 1);
camera.position.set(9000, -9000, 7000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.15;

// Ljus som ger SketchUps platta standardutseende: mest jämnt ljus,
// lite riktat ljus så att olika sidor får olika nyans.
scene3d.add(new THREE.AmbientLight(0xffffff, 1.9));
const sun = new THREE.DirectionalLight(0xffffff, 1.3);
sun.position.set(-0.5, -1, 1.6);
scene3d.add(sun);

// Axlar som i SketchUp: röd X, grön Y, blå Z.
const axes = new THREE.Group();
for (const [dir, color] of [[[1, 0, 0], 0xcc0000], [[0, 1, 0], 0x00a000], [[0, 0, 1], 0x0000cc]]) {
  const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(...dir).multiplyScalar(100000)];
  axes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color })));
  const neg = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([pts[0], pts[1].clone().negate()]),
    new THREE.LineDashedMaterial({ color, dashSize: 200, gapSize: 200 })
  );
  neg.computeLineDistances();
  axes.add(neg);
}
axes.traverse((o) => (o.raycast = () => {}));
scene3d.add(axes);

let modelRoot = new THREE.Group();
scene3d.add(modelRoot);

function resize() {
  const { clientWidth: w, clientHeight: h } = wrap;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(wrap);
resize();

function fitView(object = modelRoot, direction = new THREE.Vector3(1, -1.2, 0.9)) {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const dist = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.1;
  camera.position.copy(center).add(direction.clone().normalize().multiplyScalar(dist));
  controls.target.copy(center);
  controls.update();
}

function showScene(sceneJson, { fit = false } = {}) {
  scene3d.remove(modelRoot);
  modelRoot.traverse((o) => o.geometry && o.geometry.dispose());
  modelRoot = sceneJson ? buildScene(sceneJson) : new THREE.Group();
  addEdges(modelRoot);
  scene3d.add(modelRoot);
  clearMeasure();
  renderObjectList();
  if (fit) fitView();
}

function renderObjectList() {
  const list = $("objects");
  list.innerHTML = "";
  const items = modelRoot.children.filter((c) => c.userData.isModelObject);
  if (!items.length) return;
  const h = document.createElement("h4");
  h.textContent = `Grupper i SketchUp (${items.length})`;
  list.appendChild(h);
  for (const g of items) {
    const d = document.createElement("div");
    d.textContent = g.name;
    d.title = "Zooma till " + g.name;
    d.onclick = () => fitView(g);
    list.appendChild(d);
  }
}

// ---------------- Mätverktyg ----------------

let measuring = false;
let measurePoints = [];
const measureGroup = new THREE.Group();
scene3d.add(measureGroup);
const labels = [];
const raycaster = new THREE.Raycaster();

function setMeasuring(on) {
  measuring = on;
  $("btn-measure").classList.toggle("active", on);
  wrap.classList.toggle("measuring", on);
  $("measure-hint").hidden = !on;
  measurePoints = [];
  if (!on) clearMeasure();
}

function clearMeasure() {
  measureGroup.clear();
  labels.splice(0).forEach((l) => l.el.remove());
  measurePoints = [];
}

function pickPoint(ev) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(modelRoot, true).find((h) => h.object.isMesh);
  if (!hit) return null;
  // Fäst mot närmaste hörn om det ligger inom 12 pixlar.
  const pos = hit.object.geometry.attributes.position;
  const v = new THREE.Vector3();
  let best = null, bestDist = 12;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld);
    const s = v.clone().project(camera);
    const px = Math.hypot(((s.x - ndc.x) * rect.width) / 2, ((s.y - ndc.y) * rect.height) / 2);
    if (px < bestDist) { bestDist = px; best = v.clone(); }
  }
  return best || hit.point.clone();
}

function addMarker(p) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff00aa, depthTest: false }));
  m.position.copy(p);
  m.renderOrder = 999;
  m.userData.marker = true;
  measureGroup.add(m);
}

let downPos = null;
renderer.domElement.addEventListener("pointerdown", (e) => (downPos = [e.clientX, e.clientY]));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (!measuring || !downPos || Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]) > 4) return;
  const p = pickPoint(e);
  if (!p) return;
  if (measurePoints.length === 2) clearMeasure();
  measurePoints.push(p);
  addMarker(p);
  if (measurePoints.length === 2) {
    const [a, b] = measurePoints;
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xff00aa, depthTest: false }));
    line.renderOrder = 998;
    measureGroup.add(line);
    const d = a.distanceTo(b);
    const el = document.createElement("div");
    el.className = "measure-label";
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y), dz = Math.abs(b.z - a.z);
    el.textContent = `${Math.round(d)} mm` + (d > 1 ? `  (x ${Math.round(dx)} · y ${Math.round(dy)} · z ${Math.round(dz)})` : "");
    wrap.appendChild(el);
    labels.push({ el, pos: a.clone().add(b).multiplyScalar(0.5) });
  }
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && measuring) setMeasuring(false);
});

function updateOverlay() {
  // Markörer med konstant storlek på skärmen
  for (const m of measureGroup.children) {
    if (m.userData.marker) m.scale.setScalar(camera.position.distanceTo(m.position) * 0.004);
  }
  const rect = wrap.getBoundingClientRect();
  for (const l of labels) {
    const s = l.pos.clone().project(camera);
    l.el.style.left = `${((s.x + 1) / 2) * rect.width}px`;
    l.el.style.top = `${((1 - s.y) / 2) * rect.height}px`;
    l.el.style.display = s.z < 1 ? "" : "none";
  }
}

renderer.setAnimationLoop(() => {
  controls.update();
  updateOverlay();
  renderer.render(scene3d, camera);
});

// ---------------- Tillstånd ----------------

let state = load() || { history: [], scene: null, versions: [] };

function load() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { return null; }
}
function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Fullt i webbläsarens lagring: släng gamla bilder och versioner och försök igen.
    state.history.forEach((t, i) => { if (i < state.history.length - 2) delete t.image; });
    state.versions = state.versions.slice(-5);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ger upp tyst */ }
  }
}

// ---------------- Chatt ----------------

const log = $("log");
let pendingImage = null; // { mediaType, data, url }
let busy = false;

function addMessage(role, text, image) {
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  if (image) {
    const img = document.createElement("img");
    img.src = `data:${image.mediaType};base64,${image.data}`;
    el.appendChild(img);
  }
  const span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return span;
}

function renderLog() {
  log.innerHTML = "";
  if (!state.history.length) {
    const d = document.createElement("div");
    d.className = "empty-hint";
    d.textContent = "Beskriv ett rum eller ladda upp ett foto eller en skiss. Fortsätt sedan att be om ändringar, t.ex. \"gör soffan grå\" eller \"flytta fönstret 500 mm åt vänster\".";
    log.appendChild(d);
  }
  for (const t of state.history) addMessage(t.role, t.text, t.image);
}

function setStatus(s) { $("status").textContent = s; }

function setBusy(on) {
  busy = on;
  $("send").disabled = on;
  $("send").textContent = on ? "Arbetar…" : "Skicka";
}

$("file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    pendingImage = await resizeImage(file);
    $("attachment-img").src = `data:${pendingImage.mediaType};base64,${pendingImage.data}`;
    $("attachment").hidden = false;
  } catch {
    setStatus("Kunde inte läsa bilden.");
  }
});
$("attachment-remove").onclick = () => { pendingImage = null; $("attachment").hidden = true; };

// Skalar ner till max 1568 px (det Claude ändå använder) och JPEG.
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1568 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve({ mediaType: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1] });
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

$("prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});

$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const prompt = $("prompt").value.trim();
  if (!prompt && !pendingImage) return;
  const image = pendingImage ? { mediaType: pendingImage.mediaType, data: pendingImage.data } : undefined;

  if (!state.history.length) log.innerHTML = "";
  addMessage("user", prompt || "(bild)", image);
  $("prompt").value = "";
  pendingImage = null;
  $("attachment").hidden = true;

  const replyEl = addMessage("assistant", "");
  replyEl.innerHTML = '<span class="working">Tänker…</span>';
  setBusy(true);
  setStatus("");

  try {
    const body = { history: state.history, scene: state.scene, prompt, image };
    const fullText = await streamChat(body, (text) => {
      const visible = text.split("```")[0].trim();
      const jsonPart = text.length - visible.length;
      replyEl.textContent = visible;
      if (jsonPart > 20) setStatus(`Bygger modellen… ${Math.round(jsonPart / 1000)} kB`);
      log.scrollTop = log.scrollHeight;
    });

    const { reply, scene } = parseAnswer(fullText);
    replyEl.textContent = reply || "Klart.";
    state.history.push({ role: "user", text: prompt || "(bild)", ...(image ? { image } : {}) });
    state.history.push({ role: "assistant", text: reply || "Klart." });
    if (scene) {
      if (state.scene) state.versions.push(state.scene);
      state.versions = state.versions.slice(-20);
      const first = !state.scene;
      state.scene = scene;
      showScene(scene, { fit: first });
      setStatus(`Modellen uppdaterad: ${scene.objects.length} grupper.`);
    } else {
      setStatus("Inget nytt 3D-underlag i svaret. Modellen är oförändrad.");
    }
    save();
  } catch (err) {
    replyEl.parentElement.className = "msg error";
    replyEl.textContent = err.message || String(err);
    setStatus("");
  } finally {
    setBusy(false);
  }
});

// Läser Anthropics SSE-ström som workern skickar vidare och returnerar hela texten.
async function streamChat(body, onText) {
  const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) { location.href = "/login"; throw new Error("Inte inloggad."); }
  if (!res.ok) throw new Error(await res.text() || `Fel ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", text = "", stopReason = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const dataLine = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (!dataLine) continue;
      let ev;
      try { ev = JSON.parse(dataLine); } catch { continue; }
      if (ev.type === "content_block_start" && ev.content_block?.type === "fallback") {
        text = ""; // en annan modell tar över, börja om
      } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
        text += ev.delta.text;
        onText(text);
      } else if (ev.type === "message_delta" && ev.delta?.stop_reason) {
        stopReason = ev.delta.stop_reason;
      } else if (ev.type === "error") {
        throw new Error(`Fel från Claude: ${ev.error?.message || "okänt fel"}`);
      }
    }
  }
  if (stopReason === "refusal") throw new Error("Claude avböjde den här förfrågan. Försök formulera om den.");
  if (stopReason === "max_tokens") throw new Error("Svaret blev för långt och klipptes av. Försök med en enklare ändring.");
  return text;
}

function parseAnswer(text) {
  const fence = text.lastIndexOf("```json");
  let reply = text, jsonText = null;
  if (fence >= 0) {
    reply = text.slice(0, fence).trim();
    const start = fence + 7;
    const end = text.indexOf("```", start);
    jsonText = text.slice(start, end >= 0 ? end : undefined);
  } else {
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a >= 0 && b > a) { jsonText = text.slice(a, b + 1); reply = text.slice(0, a).trim(); }
  }
  if (!jsonText) return { reply, scene: null };
  let scene;
  try { scene = JSON.parse(jsonText); } catch {
    throw new Error("Claude skickade en modell som inte gick att läsa (ogiltig JSON). Försök igen.");
  }
  if (!scene || !Array.isArray(scene.objects)) throw new Error("Svaret saknade en giltig modell. Försök igen.");
  return { reply, scene };
}

// ---------------- Verktygsfältet ----------------

$("btn-fit").onclick = () => fitView();
$("btn-top").onclick = () => fitView(modelRoot, new THREE.Vector3(0, -0.001, 1));
$("btn-measure").onclick = () => setMeasuring(!measuring);
$("btn-undo").onclick = () => {
  if (!state.versions.length) { setStatus("Det finns ingen tidigare version."); return; }
  state.scene = state.versions.pop();
  showScene(state.scene);
  save();
  addMessage("assistant", "(Ångrade senaste ändringen.)");
};
$("btn-new").onclick = () => {
  if (!confirm("Börja om? Nuvarande modell och chatt tas bort (exportera först om du vill spara).")) return;
  state = { history: [], scene: null, versions: [] };
  save();
  showScene(null);
  renderLog();
  setStatus("");
};
$("btn-export").onclick = () => {
  if (!state.scene) { setStatus("Det finns ingen modell att exportera än."); return; }
  const title = state.scene.title || "Modell";
  const xml = exportDae(modelRoot, { title });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([xml], { type: "model/vnd.collada+xml" }));
  a.download = `${title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "modell"}.dae`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

// Gör det möjligt att testa vyn utan Claude: window.loadScene({...})
window.loadScene = (s) => { state.scene = s; showScene(s, { fit: true }); save(); };
window.exportDaeText = () => exportDae(modelRoot, { title: state.scene?.title || "Modell" });

renderLog();
showScene(state.scene, { fit: true });
