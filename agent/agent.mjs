#!/usr/bin/env node
// Agent som körs på din dator. Den frågar webbplatsen efter beställningar som du
// har skickat till Claude, kör Claude Code (din prenumeration, inte API:t) och
// laddar upp resultatet så att du kan granska och leverera det på adminsidan.
//
// Start:  node agent/agent.mjs        (kräver Node 18+ och att `claude` är installerat och inloggat)
// Inställningar läses från agent/.env (se agent/.env.example) eller miljövariabler.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnvFile(path.join(here, ".env"));

const SITE_URL = (process.env.SITE_URL || "").replace(/\/+$/, "");
const AGENT_TOKEN = process.env.AGENT_TOKEN || "";
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || ""; // tomt = Claude Codes standardmodell
const POLL_SECONDS = Number(process.env.POLL_SECONDS || 10);
const TIMEOUT_MINUTES = Number(process.env.TIMEOUT_MINUTES || 15);
const INSTRUCTIONS = fs.readFileSync(path.join(here, "instructions.md"), "utf8");
const OUTPUT_DIR = path.join(here, "output");

if (!SITE_URL || !AGENT_TOKEN) {
  console.error("Sätt SITE_URL och AGENT_TOKEN i agent/.env (kopiera agent/.env.example).");
  process.exit(1);
}

const log = (...a) => console.log(new Date().toLocaleTimeString("sv-SE"), ...a);

async function call(pathname, body) {
  const res = await fetch(SITE_URL + pathname, {
    method: "POST",
    headers: { Authorization: `Bearer ${AGENT_TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) throw new Error("Webbplatsen godtog inte AGENT_TOKEN. Kontrollera att den är samma som GitHub-secret AGENT_TOKEN.");
  if (!res.ok) throw new Error(`${pathname}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function main() {
  log(`Agenten är igång. Frågar ${SITE_URL} var ${POLL_SECONDS}:e sekund. Avsluta med Ctrl+C.`);
  for (;;) {
    try {
      const job = await call("/api/agent/claim");
      if (job) await runJob(job);
    } catch (err) {
      log("Fel:", err.message);
    }
    await new Promise((r) => setTimeout(r, POLL_SECONDS * 1000));
  }
}

async function runJob(job) {
  const imageTotal = job.messages.reduce((n, m) => n + (m.images?.length || 0), 0);
  log(`Beställning #${job.number} "${job.title}": startar Claude${imageTotal ? ` med ${imageTotal} bild(er)` : ""}…`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `inredning-${job.number}-`));
  try {
    const { prompt, images } = buildPrompt(job, dir);
    const output = await runClaude(prompt, images, dir);
    const { reply, scene } = parseAnswer(output);
    await call("/api/agent/result", { orderId: job.orderId, reply, scene });
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const file = path.join(OUTPUT_DIR, `bestallning-${job.number}-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(scene, null, 2));
    log(`Beställning #${job.number}: klar (${scene.objects.length} grupper). Granska på ${SITE_URL}/admin#${job.orderId}`);
  } catch (err) {
    log(`Beställning #${job.number}: misslyckades: ${err.message}`);
    await call("/api/agent/result", { orderId: job.orderId, error: err.message }).catch(() => {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildPrompt(job, dir) {
  const who = { client: "KUNDEN", admin: "DESIGNERN (till dig)", claude: "DU (tidigare svar)", sten: "DESIGNERN (till kunden)" };
  const lines = [];
  let imageCount = 0;
  const images = [];
  for (const m of job.messages) {
    let entry = `### ${who[m.author] || m.author}\n${m.text || "(ingen text)"}`;
    for (const img of m.images || (m.image ? [m.image] : [])) {
      imageCount++;
      const ext = img.mediaType.split("/")[1].replace("jpeg", "jpg");
      const name = `bild-${imageCount}.${ext}`;
      fs.writeFileSync(path.join(dir, name), Buffer.from(img.data, "base64"));
      images.push({ number: imageCount, file: path.join(dir, name), mediaType: img.mediaType, data: img.data });
      entry += `\n[Bifogad bild ${imageCount}: ${path.join(dir, name)}]`;
    }
    lines.push(entry);
  }

  const task = job.instruction?.trim()
    ? `Designern ber dig nu om följande:\n${job.instruction.trim()}`
    : job.currentScene
      ? "Uppdatera modellen enligt kundens senaste önskemål i konversationen ovan. Om beställningen är vag och modellen bara är ett tomt eller enkelt rum, utveckla den till ett komplett, möblerat rum enligt din egen tolkning."
      : "Bygg en ny modell enligt kundens beställning ovan. Om beställningen är vag eller saknar mått, tolka den fritt och bygg ett komplett, möblerat rum med egna rimliga lösningar.";

  const imageNote = imageCount
    ? `
Det finns ${imageCount} bifogade bilder. De visas för dig direkt i det här meddelandet, i samma ordning som de är numrerade ovan (bild 1 först). Filerna finns också på disk om du vill öppna dem igen med Read-verktyget.
Titta noga på varje bild och avgör först vad den är: ett foto av ett rum, en skiss eller planritning, en inspirationsbild, eller en skärmbild/ett dokument med text (t.ex. en beskrivning, en lista, ett meddelande eller en kravspecifikation). Läs ALL text i bilderna, även handskriven text, etiketter och mått. Text i en bild är en del av beställningen och ska följas precis som om kunden hade skrivit den i meddelandet.
Säg kort i din kommentar vad varje bild var och vad du utläste ur den.`
    : "";

  const prompt = `${INSTRUCTIONS}

# Beställning #${job.number}

## Konversationen hittills
${lines.join("\n\n")}

## Nuvarande modell
${job.currentScene ? "Ändra den här modellen, börja inte om:\n```json\n" + JSON.stringify(job.currentScene) + "\n```" : "Det finns ingen modell än."}

## Uppgift
${task}
${imageNote}`;
  return { prompt, images };
}

// Bilderna skickas direkt i meddelandet till Claude (stream-json), så att Claude ser dem
// utan att behöva använda Read-verktyget. Om din version av Claude Code inte klarar det
// körs Claude i stället med vanlig text och får läsa bildfilerna med Read.
async function runClaude(prompt, images, cwd) {
  if (!images.length) return runClaudeText(prompt, cwd);
  try {
    return await runClaudeWithImages(prompt, images, cwd);
  } catch (err) {
    if (!err.retryAsText) throw err;
    log(`Kunde inte skicka bilderna direkt (${err.message.slice(0, 200)}). Försöker igen där Claude läser bildfilerna själv.`);
    return runClaudeText(prompt, cwd);
  }
}

function baseArgs() {
  const args = ["-p", "--allowedTools", "Read"];
  if (CLAUDE_MODEL) args.push("--model", CLAUDE_MODEL);
  return args;
}

function runClaudeText(prompt, cwd) {
  return spawnClaude([...baseArgs(), "--output-format", "json"], prompt, cwd).then(({ code, stdout, stderr }) => {
    let result;
    try { result = JSON.parse(stdout); } catch { /* inte JSON */ }
    if (code !== 0 || !result || result.is_error) {
      const reason = result?.result || stderr.trim() || stdout.trim() || `avslutades med kod ${code}`;
      throw new Error(`Claude Code: ${reason.slice(0, 500)}`);
    }
    return String(result.result ?? "");
  });
}

async function runClaudeWithImages(prompt, images, cwd) {
  const content = [{ type: "text", text: prompt }];
  for (const img of images) {
    content.push({ type: "text", text: `Bifogad bild ${img.number} (${path.basename(img.file)}):` });
    content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
  }
  const input = JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" }) + "\n";
  const args = [...baseArgs(), "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
  const { code, stdout, stderr } = await spawnClaude(args, input, cwd);
  let result = null;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === "result") result = ev;
    } catch { /* inte JSON */ }
  }
  if (result && !result.is_error && code === 0) return String(result.result ?? "");
  const reason = result?.result || stderr.trim() || stdout.trim().slice(-500) || `avslutades med kod ${code}`;
  const err = new Error(`Claude Code: ${String(reason).slice(0, 500)}`);
  // Inget resultat alls tyder på att stream-json inte stöds: prova textläget.
  err.retryAsText = !result;
  throw err;
}

function spawnClaude(args, input, cwd) {
  return new Promise((resolve, reject) => {
    // Utan ANTHROPIC_API_KEY använder Claude Code din inloggade prenumeration i stället för API:t.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    const child = spawn(CLAUDE_BIN, args, { cwd, shell: process.platform === "win32", env });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Claude tog längre tid än ${TIMEOUT_MINUTES} minuter.`)); }, TIMEOUT_MINUTES * 60000);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(err.code === "ENOENT" ? `Hittar inte "${CLAUDE_BIN}". Är Claude Code installerat?` : err.message));
    });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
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
  const why = (msg) => new Error(reply.trim() ? `${msg} Claude skrev: ${reply.trim().slice(0, 1500)}` : msg);
  if (!jsonText) throw why("Claude byggde ingen modell.");
  let scene;
  try { scene = JSON.parse(jsonText); } catch { throw new Error("Claudes modell var inte giltig JSON."); }
  if (!scene || !Array.isArray(scene.objects)) throw why("Claudes svar saknade en giltig modell.");
  if (!scene.objects.length) throw why("Claude lämnade en tom modell.");
  return { reply, scene };
}

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

main();
