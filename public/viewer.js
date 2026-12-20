// 3D-vy i SketchUp-stil (Z uppåt, millimeter), med mätverktyg och .dae-export.
// Används både på kundsidan och på adminsidan.
import * as THREE from "three";
import { OrbitControls } from "/vendor/OrbitControls.js";
import { buildScene, addEdges } from "/scene.js";
import { exportDae } from "/dae.js";

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

export function createViewer(wrap, { objectList } = {}) {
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

  // Mest jämnt ljus och lite riktat, så att sidorna får olika nyans som i SketchUp.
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
  let currentScene = null;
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
    const dist = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.1;
    camera.position.copy(center).add(direction.clone().normalize().multiplyScalar(dist));
    controls.target.copy(center);
    controls.update();
  }

  function show(sceneJson, { fit = true } = {}) {
    scene3d.remove(modelRoot);
    modelRoot.traverse((o) => o.geometry && o.geometry.dispose());
    currentScene = sceneJson || null;
    modelRoot = sceneJson ? buildScene(sceneJson) : new THREE.Group();
    addEdges(modelRoot);
    scene3d.add(modelRoot);
    clearMeasure();
    renderObjectList();
    if (fit) fitView();
  }

  function renderObjectList() {
    if (!objectList) return;
    objectList.innerHTML = "";
    const items = modelRoot.children.filter((c) => c.userData.isModelObject);
    if (!items.length) return;
    const h = document.createElement("h4");
    h.textContent = `Grupper i SketchUp (${items.length})`;
    objectList.appendChild(h);
    for (const g of items) {
      const d = document.createElement("div");
      d.textContent = g.name;
      d.title = "Zooma till " + g.name;
      d.onclick = () => fitView(g);
      objectList.appendChild(d);
    }
  }

  // ---------- Mätverktyg ----------
  let measuring = false;
  let measurePoints = [];
  const measureGroup = new THREE.Group();
  scene3d.add(measureGroup);
  const labels = [];
  const raycaster = new THREE.Raycaster();

  function setMeasuring(on) {
    measuring = on;
    wrap.classList.toggle("measuring", on);
    clearMeasure();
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
    // Fäst mot närmaste hörn inom 12 pixlar.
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

  function updateOverlay() {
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

  function downloadDae() {
    if (!currentScene) return false;
    const title = currentScene.title || "Modell";
    const xml = exportDae(modelRoot, { title });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([xml], { type: "model/vnd.collada+xml" }));
    a.download = `${title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "modell"}.dae`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return true;
  }

  return {
    show,
    fit: () => fitView(),
    top: () => fitView(modelRoot, new THREE.Vector3(0, -0.001, 1)),
    setMeasuring,
    get measuring() { return measuring; },
    downloadDae,
    daeText: () => exportDae(modelRoot, { title: currentScene?.title || "Modell" }),
    get scene() { return currentScene; },
  };
}

// Kopplar en standardverktygsrad (knappar med data-action) till en vy.
export function bindToolbar(toolbar, viewer, onMessage = () => {}) {
  toolbar.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === "fit") viewer.fit();
    if (action === "top") viewer.top();
    if (action === "measure") {
      viewer.setMeasuring(!viewer.measuring);
      btn.classList.toggle("active", viewer.measuring);
      onMessage(viewer.measuring ? "Mätläge: klicka på två punkter i modellen." : "");
    }
    if (action === "export" && !viewer.downloadDae()) onMessage("Det finns ingen modell att exportera.");
  });
}

// Skalar ner bilder till max 1568 px (det Claude ändå använder) och gör om till JPEG.
export function resizeImage(file) {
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

export async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    body: options.body && typeof options.body !== "string" ? JSON.stringify(options.body) : options.body,
  });
  if (res.status === 401) { location.href = "/login"; throw new Error("Inte inloggad."); }
  if (!res.ok) throw new Error((await res.text()) || `Fel ${res.status}`);
  return res.status === 204 ? null : res.json();
}

export function formatTime(ms) {
  return new Date(ms).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}

export function messageEl(m, labels) {
  const images = m.images || (m.image ? [m.image] : []);
  return el("div", { class: `msg ${m.author}` },
    el("div", { class: "meta" }, `${labels[m.author] || m.author} · ${formatTime(m.createdAt)}`),
    images.length
      ? el("div", { class: "msg-images" }, images.map((img, i) =>
          el("img", { src: dataUrl(img), alt: `Bild ${i + 1}`, title: "Klicka för full storlek", onclick: () => openLightbox(images, i) })))
      : null,
    m.text ? el("div", { class: "text" }, m.text) : null);
}

export const dataUrl = (img) => `data:${img.mediaType};base64,${img.data}`;

// Visar en bild i full storlek med möjlighet att bläddra och ladda ner.
export function openLightbox(images, index = 0) {
  let i = index;
  const img = el("img", { alt: "" });
  const counter = el("span");
  const download = el("a", { class: "button-link" }, "Ladda ner");
  const show = () => {
    img.src = dataUrl(images[i]);
    counter.textContent = images.length > 1 ? `${i + 1} / ${images.length}` : "";
    download.href = img.src;
    download.download = `bild-${i + 1}.${images[i].mediaType.split("/")[1].replace("jpeg", "jpg")}`;
  };
  const close = () => { box.remove(); window.removeEventListener("keydown", onKey); };
  const step = (d) => { i = (i + d + images.length) % images.length; show(); };
  const onKey = (e) => {
    if (e.key === "Escape") close();
    if (e.key === "ArrowRight") step(1);
    if (e.key === "ArrowLeft") step(-1);
  };
  const box = el("div", { class: "lightbox", onclick: (e) => e.target === box && close() },
    img,
    el("div", { class: "lightbox-bar" },
      images.length > 1 ? el("button", { onclick: () => step(-1) }, "‹ Föregående") : null,
      counter,
      images.length > 1 ? el("button", { onclick: () => step(1) }, "Nästa ›") : null,
      download,
      el("button", { onclick: close }, "Stäng")));
  window.addEventListener("keydown", onKey);
  document.body.append(box);
  show();
}

// Knapp för att bifoga en eller flera bilder, med miniatyrer som går att ta bort.
// Den bildväljare som syns just nu. Cmd+V / Ctrl+V var som helst på sidan
// lägger in inklistrade bilder i den (utom när man klistrar in i ett annat fält).
let activePicker = null;
document.addEventListener("paste", (e) => {
  const picker = activePicker;
  if (!picker || !picker.thumbs.isConnected) return;
  const t = e.target;
  const inOtherField = t instanceof Element && t.matches("input, textarea, [contenteditable]") && !t.closest("form")?.contains(picker.thumbs);
  if (inOtherField) return;
  const files = [...(e.clipboardData?.items || [])]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!files.length) return;
  // Klistrar man in bild + text (t.ex. från Word) följer texten med som vanligt.
  if (!e.clipboardData.types.includes("text/plain")) e.preventDefault();
  picker.addFiles(files);
});

export function imagePicker({ max = 10, onStatus = () => {} } = {}) {
  let images = [];
  const thumbs = el("div", { class: "thumbs" });
  const file = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  const render = () => {
    thumbs.replaceChildren(...images.map((img, i) =>
      el("div", { class: "attachment" },
        el("img", { src: dataUrl(img), alt: "" }),
        el("button", { type: "button", title: "Ta bort bild", onclick: () => { images.splice(i, 1); render(); } }, "×"))));
  };
  const addFiles = async (files) => {
    for (const f of files) {
      if (images.length >= max) { onStatus(`Högst ${max} bilder per meddelande.`); break; }
      try { images.push(await resizeImage(f)); } catch { onStatus(`Kunde inte läsa ${f.name || "bilden"}. Prova JPEG eller PNG.`); }
    }
    render();
  };
  file.addEventListener("change", () => {
    const files = [...file.files];
    file.value = "";
    addFiles(files);
  });
  const button = el("label", { class: "file-btn", title: "Bifoga foton eller skisser (eller klistra in med Cmd+V)" }, "📷 Bilder", file);
  const picker = {
    thumbs,
    button,
    addFiles,
    get images() { return images; },
    clear() { images = []; render(); },
  };
  activePicker = picker;
  return picker;
}
