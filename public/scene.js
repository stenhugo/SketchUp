// Bygger three.js-objekt från modellens JSON. Allt är i millimeter och Z är uppåt,
// precis som i SketchUp. Varje objekt i JSON blir en namngiven grupp.
import * as THREE from "three";

export const GLASS_COLOR = "#a9c8de";
export const GLASS_OPACITY = 0.35;
const CIRCLE_SEGMENTS = 24; // SketchUps standard för cirklar

const DEG = Math.PI / 180;
const materialCache = new Map();

export function materialFor(color, opacity = 1) {
  const hex = normalizeColor(color);
  const key = `${hex}|${opacity}`;
  if (!materialCache.has(key)) {
    // Lambert: matt, ingen glans eller reflex, som SketchUp.
    const m = new THREE.MeshLambertMaterial({
      color: hex,
      side: THREE.DoubleSide,
      transparent: opacity < 1,
      opacity,
      depthWrite: opacity >= 1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    m.userData.hex = hex;
    m.userData.opacity = opacity;
    materialCache.set(key, m);
  }
  return materialCache.get(key);
}

export function normalizeColor(c) {
  if (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  if (typeof c === "string" && /^#[0-9a-f]{3}$/i.test(c)) return ("#" + [...c.slice(1)].map((x) => x + x).join("")).toLowerCase();
  return "#cccccc";
}

const num = (v, d = 0) => (typeof v === "number" && isFinite(v) ? v : d);
const vec = (v, n, d = 0) => Array.from({ length: n }, (_, i) => num(Array.isArray(v) ? v[i] : undefined, d));

// Låda där (x, y, z) är mitten av undersidan.
function box(name, x, y, z, w, d, h, color, rotationDeg = 0, opacity = 1) {
  w = Math.max(1, w); d = Math.max(1, d); h = Math.max(1, h);
  const geo = new THREE.BoxGeometry(w, d, h);
  geo.translate(0, 0, h / 2);
  const mesh = new THREE.Mesh(geo, materialFor(color, opacity));
  mesh.name = name || "Del";
  mesh.position.set(x, y, z);
  mesh.rotation.z = rotationDeg * DEG;
  return mesh;
}

function cylinder(name, x, y, z, r, h, color) {
  r = Math.max(1, r); h = Math.max(1, h);
  const geo = new THREE.CylinderGeometry(r, r, h, CIRCLE_SEGMENTS);
  geo.rotateX(Math.PI / 2); // Y-upp -> Z-upp
  geo.translate(0, 0, h / 2);
  const mesh = new THREE.Mesh(geo, materialFor(color));
  mesh.name = name || "Del";
  mesh.position.set(x, y, z);
  return mesh;
}

function buildGroup(obj) {
  const g = new THREE.Group();
  const [px, py, pz] = vec(obj.position, 3);
  g.position.set(px, py, pz);
  g.rotation.z = num(obj.rotation) * DEG;
  for (const p of Array.isArray(obj.parts) ? obj.parts : []) {
    const [x, y, z] = vec(p.at, 3);
    if (p.shape === "cylinder") {
      g.add(cylinder(p.name, x, y, z, num(p.radius, 50), num(p.height, 100), p.color));
    } else {
      const [w, d, h] = vec(p.size, 3, 100);
      g.add(box(p.name, x, y, z, w, d, h, p.color, num(p.rotation)));
    }
  }
  return g;
}

function buildWall(obj) {
  const g = new THREE.Group();
  const [sx, sy] = vec(obj.start, 2);
  const [ex, ey] = vec(obj.end, 2);
  const L = Math.hypot(ex - sx, ey - sy);
  const H = num(obj.height, 2500);
  const T = num(obj.thickness, 150);
  const color = obj.color || "#f2efe8";
  g.position.set(sx, sy, 0);
  g.rotation.z = Math.atan2(ey - sy, ex - sx);
  if (L < 1) return g;

  // Lokalt: x längs väggen 0..L, y över tjockleken, z uppåt.
  const piece = (name, x0, x1, z0, z1) => {
    if (x1 - x0 > 0.5 && z1 - z0 > 0.5) g.add(box(name, (x0 + x1) / 2, 0, z0, x1 - x0, T, z1 - z0, color));
  };

  const openings = (Array.isArray(obj.openings) ? obj.openings : [])
    .map((o) => {
      const x0 = Math.max(0, num(o.offset));
      const x1 = Math.min(L, x0 + num(o.width, 900));
      const kind = ["window", "door", "opening"].includes(o.kind) ? o.kind : "window";
      const sill = kind === "door" ? Math.max(0, num(o.sill, 0)) : Math.max(0, num(o.sill, 800));
      const top = Math.min(H, sill + num(o.height, kind === "door" ? 2100 : 1200));
      return { ...o, kind, x0, x1, sill, top };
    })
    .filter((o) => o.x1 - o.x0 > 1 && o.top - o.sill > 1)
    .sort((a, b) => a.x0 - b.x0);

  let cursor = 0;
  for (const o of openings) {
    const x0 = Math.max(o.x0, cursor);
    piece("Vägg", cursor, x0, 0, H);
    piece("Vägg under öppning", x0, o.x1, 0, o.sill);
    piece("Vägg över öppning", x0, o.x1, o.top, H);
    cursor = Math.max(cursor, o.x1);
    addOpeningInsert(g, o, x0, T);
  }
  piece("Vägg", cursor, L, 0, H);
  return g;
}

function addOpeningInsert(g, o, x0, T) {
  if (o.kind === "opening") return;
  const F = 50; // karmbredd
  const w = o.x1 - x0;
  const h = o.top - o.sill;
  if (w <= 2 * F + 10 || h <= 2 * F + 10) return;
  const frame = o.frameColor || "#ffffff";
  const label = o.name || (o.kind === "door" ? "Dörr" : "Fönster");
  const insert = new THREE.Group();
  insert.name = label;
  insert.userData.openingId = o.id;
  insert.add(box("Karm vänster", x0 + F / 2, 0, o.sill, F, T, h, frame));
  insert.add(box("Karm höger", o.x1 - F / 2, 0, o.sill, F, T, h, frame));
  insert.add(box("Karm överstycke", (x0 + o.x1) / 2, 0, o.top - F, w - 2 * F, T, F, frame));
  if (o.kind === "window") {
    insert.add(box("Karm underkant", (x0 + o.x1) / 2, 0, o.sill, w - 2 * F, T, F, frame));
    insert.add(box("Glas", (x0 + o.x1) / 2, 0, o.sill + F, w - 2 * F, 10, h - 2 * F, GLASS_COLOR, 0, GLASS_OPACITY));
  } else {
    insert.add(box("Dörrblad", (x0 + o.x1) / 2, 0, o.sill, w - 2 * F, 40, h - F, o.leafColor || "#ffffff"));
  }
  g.add(insert);
}

// Returnerar en grupp med ett barn per modellobjekt.
export function buildScene(scene) {
  const root = new THREE.Group();
  root.name = (scene && scene.title) || "Modell";
  const objects = scene && Array.isArray(scene.objects) ? scene.objects : [];
  for (const obj of objects) {
    if (!obj || typeof obj !== "object") continue;
    const g = obj.type === "wall" ? buildWall(obj) : buildGroup(obj);
    g.name = obj.name || obj.id || "Objekt";
    g.userData.id = obj.id;
    g.userData.isModelObject = true;
    root.add(g);
  }
  return root;
}

// Svarta kanter som i SketchUp (bara riktiga kanter, inte trianglarnas diagonaler).
const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x000000 });
export function addEdges(root) {
  const meshes = [];
  root.traverse((o) => o.isMesh && meshes.push(o));
  for (const m of meshes) {
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 20), edgeMaterial);
    lines.userData.isEdge = true;
    lines.raycast = () => {};
    m.add(lines);
  }
}
