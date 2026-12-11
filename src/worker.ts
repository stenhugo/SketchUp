import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT } from "./prompt";

export interface Env {
  ASSETS: Fetcher;
  SITE_PASSWORD: string;
  ANTHROPIC_API_KEY: string;
  CLAUDE_MODEL?: string;
  CLAUDE_EFFORT?: string;
}

const COOKIE = "inredning_session";
const SESSION_DAYS = 30;

// Modeller som stöder serverside-fallback vid "refusal".
const FALLBACK_MODELS = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (!env.SITE_PASSWORD) {
      return text(500, "SITE_PASSWORD är inte satt. Se README för hur du lägger till den som GitHub secret.");
    }

    if (url.pathname === "/login") {
      if (request.method === "POST") return handleLogin(request, env);
      return html(loginPage());
    }
    if (url.pathname === "/logout") {
      return new Response(null, {
        status: 303,
        headers: { Location: "/login", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
      });
    }

    if (!(await isLoggedIn(request, env))) {
      if (url.pathname.startsWith("/api/")) return text(401, "Inte inloggad");
      return Response.redirect(new URL("/login", url).toString(), 303);
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      return handleChat(request, env);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

// ---------- Inloggning ----------

// Sessionens token är en HMAC av lösenordet. Byter du lösenord blir alla gamla
// inloggningar ogiltiga automatiskt. Inget behöver lagras på servern.
async function sessionToken(env: Env): Promise<string> {
  return hmacHex(env.SITE_PASSWORD, "inredning-3d-session-v1");
}

async function hmacHex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function isLoggedIn(request: Request, env: Env): Promise<boolean> {
  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  if (!match) return false;
  return timingSafeEqual(match[1], await sessionToken(env));
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const form = await request.formData();
  const given = String(form.get("password") ?? "");
  // Jämför HMAC:ar av lika längd i stället för lösenorden direkt.
  const ok = timingSafeEqual(await hmacHex("cmp", given), await hmacHex("cmp", env.SITE_PASSWORD));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 800)); // bromsar gissningar
    return html(loginPage("Fel lösenord."), 401);
  }
  const token = await sessionToken(env);
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/",
      "Set-Cookie": `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

function loginPage(error = ""): string {
  return `<!DOCTYPE html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Logga in · Inredning 3D</title>
<style>
body{margin:0;height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:linear-gradient(#cfe3f5,#f4f6f8)}
form{background:#fff;padding:32px;border-radius:10px;box-shadow:0 4px 24px #0002;display:grid;gap:12px;width:280px}
h1{font-size:20px;margin:0 0 4px}
input,button{font:inherit;padding:10px;border-radius:6px;border:1px solid #bbb}
button{background:#1f5fa8;color:#fff;border:0;cursor:pointer}
.err{color:#b00020;font-size:14px}
</style></head><body>
<form method="post" action="/login">
<h1>Inredning 3D</h1>
<input type="password" name="password" placeholder="Lösenord" autofocus required autocomplete="current-password">
${error ? `<div class="err">${error}</div>` : ""}
<button type="submit">Logga in</button>
</form></body></html>`;
}

// ---------- Claude ----------

type ImageMedia = "image/jpeg" | "image/png" | "image/webp" | "image/gif";
interface ChatImage {
  mediaType: ImageMedia;
  data: string; // base64 utan prefix
}
interface HistoryTurn {
  role: "user" | "assistant";
  text: string;
  image?: ChatImage;
}
interface ChatRequest {
  history: HistoryTurn[];
  scene: unknown;
  prompt: string;
  image?: ChatImage;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function userContent(text: string, image?: ChatImage): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (image && IMAGE_TYPES.has(image.mediaType) && image.data) {
    blocks.push({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } });
  }
  blocks.push({ type: "text", text: text || "(tomt)" });
  return blocks;
}

async function handleChat(request: Request, env: Env): Promise<Response> {
  if (!env.ANTHROPIC_API_KEY) return text(500, "ANTHROPIC_API_KEY är inte satt. Se README.");

  let body: ChatRequest;
  try {
    body = (await request.json()) as ChatRequest;
  } catch {
    return text(400, "Ogiltig förfrågan");
  }
  if (!body.prompt?.trim() && !body.image) return text(400, "Skriv något eller ladda upp en bild.");

  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  for (const turn of (body.history ?? []).slice(-40)) {
    if (turn.role === "user") messages.push({ role: "user", content: userContent(turn.text, turn.image) });
    else messages.push({ role: "assistant", content: [{ type: "text", text: turn.text || "(ok)" }] });
  }
  // Cachea historiken: brytpunkt på sista blocket före den nya frågan.
  const last = messages.at(-1);
  if (last && Array.isArray(last.content)) {
    const block = last.content.at(-1) as { cache_control?: unknown };
    block.cache_control = { type: "ephemeral" };
  }

  const sceneJson = body.scene ? JSON.stringify(body.scene) : "";
  const current = sceneJson
    ? `Nuvarande modell (ändra den, börja inte om):\n\`\`\`json\n${sceneJson}\n\`\`\``
    : "Det finns ingen modell än. Bygg en ny.";
  messages.push({ role: "user", content: userContent(`${current}\n\nÖnskemål:\n${body.prompt || "Bygg rummet utifrån bilden."}`, body.image) });

  const model = env.CLAUDE_MODEL || "claude-opus-5-5";
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

  try {
    // Strömmen skickas vidare rått till webbläsaren (SSE), så workern behöver
    // knappt någon CPU-tid medan Claude arbetar.
    const upstream = await client.beta.messages
      .create({
        model,
        max_tokens: 64000,
        stream: true,
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        messages,
        output_config: { effort: (env.CLAUDE_EFFORT as "low" | "medium" | "high") || "medium" },
        ...(FALLBACK_MODELS.has(model)
          ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
          : {}),
      })
      .asResponse();

    return new Response(upstream.body, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return text(502, "API-nyckeln godtogs inte av Anthropic.");
    if (err instanceof Anthropic.RateLimitError) return text(429, "För många anrop just nu, vänta en stund och försök igen.");
    if (err instanceof Anthropic.BadRequestError) return text(400, `Claude avvisade förfrågan: ${err.message}`);
    if (err instanceof Anthropic.APIError) return text(502, `Fel från Claude (${err.status}): ${err.message}`);
    return text(502, `Kunde inte nå Claude: ${(err as Error).message}`);
  }
}

// ---------- Hjälpare ----------

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
