// Collada (.dae) export för SketchUp.
// - Enheten är millimeter (<unit meter="0.001">) och Z är uppåt, som i SketchUp.
// - Varje modellobjekt blir en namngiven grupp, och varje del en namngiven undergrupp.
// - Material är enkla färger (lambert), glas får genomskinlighet.

const esc = (s) =>
  String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
const f = (n) => (Math.abs(n) < 1e-9 ? "0" : String(Math.round(n * 1000) / 1000));

export function exportDae(root, { title = "Modell" } = {}) {
  const materials = new Map(); // nyckel -> { id, hex, opacity }
  const geometries = [];
  let geoCounter = 0;
  let nodeCounter = 0;

  function materialId(mat) {
    const hex = mat.userData.hex || "#" + mat.color.getHexString();
    const opacity = mat.userData.opacity ?? mat.opacity ?? 1;
    const key = `${hex}|${opacity}`;
    if (!materials.has(key)) {
      const id = `mat_${hex.slice(1)}${opacity < 1 ? "_glas" : ""}`;
      materials.set(key, { id, hex, opacity });
    }
    return materials.get(key).id;
  }

  function geometryXml(mesh) {
    const id = `geo_${++geoCounter}`;
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const count = pos.count;
    const p = [], n = [], idx = [];
    for (let i = 0; i < count; i++) {
      p.push(f(pos.getX(i)), f(pos.getY(i)), f(pos.getZ(i)));
      n.push(f(nor.getX(i)), f(nor.getY(i)), f(nor.getZ(i)));
      idx.push(i, i);
    }
    const mat = materialId(mesh.material);
    geometries.push(`
    <geometry id="${id}" name="${esc(mesh.name)}">
      <mesh>
        <source id="${id}_pos">
          <float_array id="${id}_pos_arr" count="${count * 3}">${p.join(" ")}</float_array>
          <technique_common><accessor source="#${id}_pos_arr" count="${count}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common>
        </source>
        <source id="${id}_nor">
          <float_array id="${id}_nor_arr" count="${count * 3}">${n.join(" ")}</float_array>
          <technique_common><accessor source="#${id}_nor_arr" count="${count}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common>
        </source>
        <vertices id="${id}_vtx"><input semantic="POSITION" source="#${id}_pos"/></vertices>
        <triangles count="${count / 3}" material="${mat}">
          <input semantic="VERTEX" source="#${id}_vtx" offset="0"/>
          <input semantic="NORMAL" source="#${id}_nor" offset="1"/>
          <p>${idx.join(" ")}</p>
        </triangles>
      </mesh>
    </geometry>`);
    return { id, mat };
  }

  function matrixXml(obj) {
    obj.updateMatrix();
    const e = obj.matrix.elements; // kolumnvis -> radvis för Collada
    const rows = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => f(e[c * 4 + r])).join(" "));
    return `<matrix>${rows.join(" ")}</matrix>`;
  }

  function nodeXml(obj, indent) {
    const pad = " ".repeat(indent);
    const id = `node_${++nodeCounter}`;
    let inner = "";
    if (obj.isMesh) {
      const { id: gid, mat } = geometryXml(obj);
      inner += `\n${pad}  <instance_geometry url="#${gid}"><bind_material><technique_common><instance_material symbol="${mat}" target="#${mat}"/></technique_common></bind_material></instance_geometry>`;
    }
    for (const child of obj.children) {
      if (child.userData.isEdge || child.isLineSegments || child.isLine) continue;
      if (!child.isMesh && !child.isGroup && !child.isObject3D) continue;
      inner += "\n" + nodeXml(child, indent + 2);
    }
    return `${pad}<node id="${id}" name="${esc(obj.name || "Del")}" type="NODE">${matrixXml(obj)}${inner}\n${pad}</node>`;
  }

  const nodes = root.children
    .filter((c) => c.userData.isModelObject)
    .map((c) => nodeXml(c, 6))
    .join("\n");

  const effects = [];
  const mats = [];
  for (const { id, hex, opacity } of materials.values()) {
    // Färgen skrivs som sRGB direkt från hex, så att SketchUp visar exakt samma nyans.
    const [r, g, b] = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((h) => f(parseInt(h, 16) / 255));
    const transparency =
      opacity < 1
        ? `<transparent opaque="A_ONE"><color>1 1 1 ${f(opacity)}</color></transparent><transparency><float>1</float></transparency>`
        : "";
    effects.push(`
    <effect id="${id}_fx"><profile_COMMON><technique sid="common"><lambert>
      <diffuse><color>${r} ${g} ${b} 1</color></diffuse>${transparency}
    </lambert></technique></profile_COMMON></effect>`);
    mats.push(`\n    <material id="${id}" name="${id}"><instance_effect url="#${id}_fx"/></material>`);
  }

  const now = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset>
    <contributor><authoring_tool>Inredning 3D</authoring_tool></contributor>
    <created>${now}</created>
    <modified>${now}</modified>
    <unit name="millimeter" meter="0.001"/>
    <up_axis>Z_UP</up_axis>
  </asset>
  <library_effects>${effects.join("")}
  </library_effects>
  <library_materials>${mats.join("")}
  </library_materials>
  <library_geometries>${geometries.join("")}
  </library_geometries>
  <library_visual_scenes>
    <visual_scene id="scene" name="${esc(title)}">
      <node id="root" name="${esc(title)}" type="NODE">
${nodes}
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#scene"/></scene>
</COLLADA>
`;
}
