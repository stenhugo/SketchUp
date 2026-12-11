import { createViewer, bindToolbar, resizeImage, api, formatTime, el, messageEl } from "/viewer.js";

const $ = (id) => document.getElementById(id);
const STATUS = { new: "Mottagen", working: "Under arbete", delivered: "Levererad" };
const LABELS = { client: "Du", sten: "Designern" };

const viewer = createViewer($("canvas-wrap"), { objectList: $("objects") });
bindToolbar($("toolbar"), viewer, (m) => ($("view-hint").textContent = m));

let orders = [];
let selectedId = location.hash.slice(1) || null;
let current = null; // vald beställning med detaljer

async function loadOrders() {
  const res = await api("/api/orders");
  orders = res.orders;
  renderOrders();
}

function renderOrders() {
  const list = $("orders");
  list.innerHTML = "";
  if (!orders.length) list.append(el("div", { class: "empty" }, "Inga beställningar än."));
  for (const o of orders) {
    const status = o.status === "delivered" || o.status === "new" ? o.status : "working";
    list.append(el("div", { class: `order-item${o.id === selectedId ? " selected" : ""}`, onclick: () => select(o.id) },
      el("div", { class: "title" }, `#${o.number} ${o.title}`),
      el("div", { class: "sub" }, el("span", {}, formatTime(o.createdAt)), el("span", { class: `badge ${status}` }, STATUS[status]))));
  }
}

async function select(id) {
  selectedId = id;
  history.replaceState(null, "", id ? `#${id}` : location.pathname);
  renderOrders();
  if (!id) return showNewOrder();
  current = await api(`/api/orders/${id}`);
  renderOrder();
}

function showNewOrder() {
  current = null;
  selectedId = null;
  renderOrders();
  history.replaceState(null, "", location.pathname);
  $("order-header").replaceChildren(el("h2", {}, "Ny beställning"));
  $("content").classList.add("no-view");
  const side = $("side");
  side.replaceChildren(
    el("div", { class: "notice" },
      "Beskriv rummet du vill ha som 3D-modell: mått, fönster och dörrar, möbler, färger och stil. ",
      "Du kan också bifoga ett foto eller en skiss. När modellen är klar får du se den här och kan ladda ner den för SketchUp."),
    el("div", { class: "log" }),
    composer({
      placeholder: "T.ex. \"Vardagsrum 5 × 4 m, takhöjd 2,5 m, fönster mot söder, grå soffa, runt soffbord i ek och en bokhylla\"",
      button: "Skicka beställning",
      onSend: async (text, image) => {
        const o = await api("/api/orders", { method: "POST", body: { text, image } });
        await loadOrders();
        await select(o.id);
      },
    })
  );
}

function renderOrder() {
  const o = current;
  const status = o.status === "delivered" || o.status === "new" ? o.status : "working";
  $("order-header").replaceChildren(
    el("h2", {}, `#${o.number} ${o.title}`),
    el("span", { class: `badge ${status}` }, STATUS[status]),
    el("span", { class: "spacer" }),
    el("span", { class: "muted" }, `Skickad ${formatTime(o.createdAt)}`)
  );

  const delivered = o.versions.find((v) => v.id === o.deliveredVersionId);
  $("content").classList.toggle("no-view", !delivered);
  if (delivered) viewer.show(delivered.scene);

  const log = el("div", { class: "log" }, o.messages.map((m) => messageEl(m, LABELS)));
  const info =
    status === "delivered"
      ? el("div", { class: "notice" }, "Din modell är klar. Snurra med musen, mät med Mät-knappen och ladda ner .dae-filen för att öppna den i SketchUp (Arkiv → Importera). Vill du ändra något? Skriv nedan.")
      : el("div", { class: "notice" }, "Tack! Din beställning är mottagen och modellen tas fram. Du ser den här när den är klar.");
  $("side").replaceChildren(
    info,
    log,
    composer({
      placeholder: status === "delivered" ? "Önskemål om ändringar, t.ex. \"gör soffan blå och flytta den till vänster vägg\"" : "Vill du lägga till något?",
      button: "Skicka",
      onSend: async (text, image) => {
        await api(`/api/orders/${o.id}/messages`, { method: "POST", body: { text, image } });
        await loadOrders();
        await select(o.id);
      },
    })
  );
  log.scrollTop = log.scrollHeight;
}

function composer({ placeholder, button, onSend }) {
  let image = null;
  const textarea = el("textarea", { rows: 4, placeholder });
  const thumb = el("img", { alt: "" });
  const attachment = el("div", { class: "attachment", hidden: true }, thumb,
    el("button", { type: "button", title: "Ta bort bild", onclick: () => { image = null; attachment.hidden = true; } }, "×"));
  const status = el("span", { class: "status" });
  const file = el("input", { type: "file", accept: "image/*", hidden: true });
  file.addEventListener("change", async () => {
    const f = file.files[0];
    file.value = "";
    if (!f) return;
    try {
      image = await resizeImage(f);
      thumb.src = `data:${image.mediaType};base64,${image.data}`;
      attachment.hidden = false;
    } catch { status.textContent = "Kunde inte läsa bilden."; }
  });
  const send = el("button", { class: "primary", type: "submit" }, button);
  const form = el("form", { class: "compose" }, attachment, textarea,
    el("div", { class: "row" }, el("label", { class: "file-btn", title: "Bifoga foto eller skiss" }, "📷 Bild", file), status, send));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = textarea.value.trim();
    if (!text && !image) { status.textContent = "Skriv något eller bifoga en bild."; return; }
    send.disabled = true;
    status.textContent = "Skickar…";
    try {
      await onSend(text, image);
    } catch (err) {
      status.textContent = err.message;
      send.disabled = false;
    }
  });
  return form;
}

$("btn-new").onclick = showNewOrder;

await loadOrders();
if (selectedId && orders.some((o) => o.id === selectedId)) await select(selectedId);
else if (orders.length) await select(orders[0].id);
else showNewOrder();

// Uppdatera listan då och då så att kunden ser när modellen levereras.
setInterval(async () => {
  const before = JSON.stringify(orders.map((o) => [o.id, o.status]));
  await loadOrders().catch(() => {});
  if (current && JSON.stringify(orders.map((o) => [o.id, o.status])) !== before) await select(current.id);
}, 20000);
