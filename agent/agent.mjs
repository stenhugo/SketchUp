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
    const prompt = buildPrompt(job, dir);
    const output = await runClaude(prompt, dir);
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
  for (const m of job.messages) {
    let entry = `### ${who[m.author] || m.author}\n${m.text || "(ingen text)"}`;
    for (const img of m.images || (m.image ? [m.image] : [])) {
      imageCount++;
      const ext = img.mediaType.split("/")[1].replace("jpeg", "jpg");
      const name = `bild-${imageCount}.${ext}`;
      fs.writeFileSync(path.join(dir, name), Buffer.from(img.data, "base64"));
      entry += `\n[Bifogad bild ${imageCount}: ${path.join(dir, name)}]`;
    }
    lines.push(entry);
  }

  const task = job.instruction?.trim()
    ? `Designern ber dig nu om följande:\n${job.instruction.trim()}`
    : job.currentScene
      ? "Uppdatera modellen enligt kundens senaste önskemål i konversationen ovan."
      : "Bygg en ny modell enligt kundens beställning ovan.";

  return `${INSTRUCTIONS}

# Beställning #${job.number}

## Konversationen hittills
${lines.join("\n\n")}

## Nuvarande modell
${job.currentScene ? "Ändra den här modellen, börja inte om:\n```json\n" + JSON.stringify(job.currentScene) + "\n```" : "Det finns ingen modell än."}

## Uppgift
${task}
${imageCount ? `\nDet finns ${imageCount} bifogade bilder. Läs alla med Read-verktyget innan du börjar, och tolka dem: mått och proportioner, fönster, dörrar, möbler, material och färger. Om en bild är en skiss med mått gäller måtten i skissen. Säg kort i din kommentar vad du utläste ur bilderna.` : ""}`;
}

function runClaude(prompt, cwd) {
  return new Promise((resolve, reject) => {
    const args = ["-p", "--output-format", "json", "--allowedTools", "Read"];
    if (CLAUDE_MODEL) args.push("--model", CLAUDE_MODEL);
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
    child.on("close", (code) => {
      clearTimeout(timer);
      let result;
      try { result = JSON.parse(stdout); } catch { /* inte JSON */ }
      if (code !== 0 || !result || result.is_error) {
        const reason = result?.result || stderr.trim() || stdout.trim() || `avslutades med kod ${code}`;
        return reject(new Error(`Claude Code: ${reason.slice(0, 500)}`));
      }
      resolve(String(result.result ?? ""));
    });
    child.stdin.end(prompt);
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
  if (!jsonText) throw new Error("Claudes svar innehöll ingen modell.");
  let scene;
  try { scene = JSON.parse(jsonText); } catch { throw new Error("Claudes modell var inte giltig JSON."); }
  if (!scene || !Array.isArray(scene.objects)) throw new Error("Claudes svar saknade en giltig modell.");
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
