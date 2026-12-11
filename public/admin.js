import { createViewer, bindToolbar, imagePicker, api, formatTime, el, messageEl } from "/viewer.js";

const $ = (id) => document.getElementById(id);
const STATUS = {
  new: "Ny",
  queued: "I kö till Claude",
  working: "Claude arbetar",
  review: "Klar för granskning",
  delivered: "Levererad",
  error: "Fel",
};
const LABELS = { client: "Kunden", admin: "Du till Claude", claude: "Claude", sten: "Du till kunden" };

const viewer = createViewer($("canvas-wrap"), { objectList: $("objects") });
bindToolbar($("toolbar"), viewer, (m) => ($("view-hint").textContent = m));

let orders = [];
let selectedId = location.hash.slice(1) || null;
let current = null;
let selectedVersionId = null;

async function loadOrders() {
  const res = await api("/api/admin/orders");
  orders = res.orders;
  const seen = res.agentLastSeen;
  const online = seen && Date.now() - seen < 60000;
  $("agent-status").replaceChildren(
    el("span", { class: `dot${online ? " on" : ""}` }),
    online ? "Agenten på din dator är igång" : seen ? `Agenten senast aktiv ${formatTime(seen)}` : "Agenten har inte startats än"
  );
  renderOrders();
}

function renderOrders() {
  const list = $("orders");
  list.innerHTML = "";
  if (!orders.length) list.append(el("div", { class: "empty" }, "Inga beställningar än."));
  for (const o of orders) {
    list.append(el("div", { class: `order-item${o.id === selectedId ? " selected" : ""}`, onclick: () => select(o.id) },
      el("div", { class: "title" }, `#${o.number} ${o.title}`),
      el("div", { class: "sub" }, el("span", {}, formatTime(o.updatedAt)), el("span", { class: `badge ${o.status}` }, STATUS[o.status] || o.status))));
  }
}

async function select(id, { keepVersion = false } = {}) {
  selectedId = id;
  history.replaceState(null, "", `#${id}`);
  renderOrders();
  current = await api(`/api/admin/orders/${id}`);
  if (!keepVersion || !current.versions.some((v) => v.id === selectedVersionId)) {
    selectedVersionId = current.versions.at(-1)?.id ?? null;
  }
  renderOrder();
}

function renderOrder() {
  const o = current;
  $("order-header").replaceChildren(
    el("h2", {}, `#${o.number} ${o.title}`),
    el("span", { class: `badge ${o.status}` }, STATUS[o.status] || o.status),
    el("span", { class: "spacer" }),
    el("span", { class: "muted" }, `Beställd ${formatTime(o.createdAt)}`),
    el("button", { class: "danger", onclick: removeOrder }, "Ta bort")
  );

  // Versioner
  const hasVersions = o.versions.length > 0;
  $("content").classList.toggle("no-view", !hasVersions);
  const versionSelect = $("version-select");
  versionSelect.replaceChildren(...o.versions.map((v, i) =>
    el("option", { value: v.id, selected: v.id === selectedVersionId ? "selected" : null },
      `Version ${i + 1}${v.id === o.deliveredVersionId ? " (levererad)" : ""} · ${formatTime(v.createdAt)}`)));
  versionSelect.onchange = () => {
    selectedVersionId = Number(versionSelect.value);
    viewer.show(o.versions.find((v) => v.id === selectedVersionId)?.scene, { fit: false });
  };
  if (hasVersions) viewer.show(o.versions.find((v) => v.id === selectedVersionId)?.scene);

  const log = el("div", { class: "log" }, o.messages.map((m) => messageEl(m, LABELS)));

  // Kontroller
  const busy = o.status === "queued" || o.status === "working";
  const instruction = el("textarea", {
    rows: 3,
    placeholder: hasVersions
      ? "Instruktion till Claude, t.ex. \"gör soffan 20 cm längre\". Lämna tomt för att låta Claude utgå från kundens senaste önskemål."
      : "Extra instruktion till Claude (valfritt). Claude utgår alltid från kundens beställning och alla bilder i den. Du kan också bifoga egna bilder.",
  });
  const status = el("span", { class: "status" }, busy ? "Väntar på agenten på din dator. Är den igång?" : "");
  const picker = imagePicker({ onStatus: (m) => (status.textContent = m) });
  const sendBtn = el("button", { class: "primary", disabled: busy ? "disabled" : null, onclick: async () => {
    sendBtn.disabled = true;
    await act(`/api/admin/orders/${o.id}/queue`, { instruction: instruction.value, images: picker.images });
  } }, hasVersions ? "Skicka ändring till Claude" : "Skicka till Claude");

  const cancelBtn = busy
    ? el("button", { onclick: () => act(`/api/admin/orders/${o.id}/cancel`, {}) }, "Avbryt")
    : null;

  const note = el("textarea", { rows: 2, placeholder: "Meddelande till kunden (valfritt)" });
  const deliverBtn = el("button", { class: "success", disabled: !hasVersions || busy ? "disabled" : null, onclick: async () => {
    if (!confirm("Leverera den valda versionen till kunden?")) return;
    await act(`/api/admin/orders/${o.id}/deliver`, { versionId: selectedVersionId, note: note.value });
  } }, "Leverera vald version");

  async function act(path, body) {
    status.textContent = "Sparar…";
    try {
      await api(path, { method: "POST", body });
      await loadOrders();
      await select(o.id, { keepVersion: true });
    } catch (err) {
      status.textContent = err.message;
    }
  }

  $("side").replaceChildren(
    log,
    el("div", { class: "compose" },
      el("h3", {}, "Claude"),
      picker.thumbs,
      instruction,
      el("div", { class: "row" }, picker.button, status, cancelBtn, sendBtn),
      el("h3", {}, "Leverans"),
      note,
      el("div", { class: "row" }, el("span", { class: "status" }, hasVersions ? "" : "Ingen version att leverera än."), deliverBtn))
  );
  log.scrollTop = log.scrollHeight;
}

async function removeOrder() {
  if (!confirm("Ta bort beställningen permanent? Det går inte att ångra.")) return;
  await api(`/api/admin/orders/${current.id}`, { method: "DELETE" });
  current = null;
  selectedId = null;
  $("order-header").replaceChildren();
  $("side").replaceChildren();
  $("content").classList.add("no-view");
  await loadOrders();
}

await loadOrders();
if (selectedId && orders.some((o) => o.id === selectedId)) await select(selectedId);
else if (orders.length) await select(orders[0].id);
else $("side").replaceChildren(el("div", { class: "empty" }, "Inga beställningar än. Du får en notis i Discord när kunden skickar en."));

// Håll listan och agentstatusen färsk, och ladda om vald beställning när dess status ändras.
setInterval(async () => {
  const before = current && orders.find((o) => o.id === current.id)?.status;
  await loadOrders().catch(() => {});
  const after = current && orders.find((o) => o.id === current.id)?.status;
  if (current && before !== after) await select(current.id, { keepVersion: false });
}, 8000);
