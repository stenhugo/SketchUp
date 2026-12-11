import { Store, MAX_IMAGES, type Image } from "./store";
export { Store };

export interface Env {
  ASSETS: Fetcher;
  STORE: DurableObjectNamespace<Store>;
  SITE_PASSWORD: string; // kundens lösenord
  ADMIN_PASSWORD: string; // ditt lösenord till adminsidan
  AGENT_TOKEN: string; // nyckel för agenten på din dator
  DISCORD_WEBHOOK_URL?: string;
}

type Role = "client" | "admin";
const COOKIE = "inredning_session";
const SESSION_DAYS = 30;

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    const missing = ["SITE_PASSWORD", "ADMIN_PASSWORD", "AGENT_TOKEN"].filter((k) => !env[k as keyof Env]);
    if (missing.length) return text(500, `Saknade secrets: ${missing.join(", ")}. Se README.`);

    const store = env.STORE.get(env.STORE.idFromName("main"));
    const notify = (msg: string) => ctx.waitUntil(discord(env, msg));

    // ---------- Agenten (Bearer-nyckel, ingen cookie) ----------
    if (path.startsWith("/api/agent/")) {
      const auth = request.headers.get("Authorization") ?? "";
      if (!timingSafeEqual(await hmacHex("cmp", auth), await hmacHex("cmp", `Bearer ${env.AGENT_TOKEN}`))) {
        return text(401, "Fel agentnyckel");
      }
      if (path === "/api/agent/claim" && request.method === "POST") {
        const job = await store.claimJob();
        return job ? json(job) : new Response(null, { status: 204 });
      }
      if (path === "/api/agent/result" && request.method === "POST") {
        const body = (await request.json()) as { orderId: string; reply?: string; scene?: unknown; error?: string };
        if (body.error) {
          const o = await store.submitError(body.orderId, String(body.error).slice(0, 2000));
          if (o) notify(`⚠️ Claude stötte på ett fel i beställning #${o.number} "${o.title}"\n${url.origin}/admin#${o.id}`);
          return o ? json(o) : text(404, "Okänd beställning");
        }
        if (!isScene(body.scene)) return text(400, "Ogiltig modell");
        const o = await store.submitResult(body.orderId, String(body.reply ?? ""), body.scene);
        if (o) notify(`✅ Claude är klar med beställning #${o.number} "${o.title}". Granska och leverera:\n${url.origin}/admin#${o.id}`);
        return o ? json(o) : text(404, "Okänd beställning");
      }
      return text(404, "Okänd adress");
    }

    // ---------- Inloggning ----------
    if (path === "/login") {
      if (request.method === "POST") return handleLogin(request, env);
      return html(loginPage());
    }
    if (path === "/logout") {
      return new Response(null, {
        status: 303,
        headers: { Location: "/login", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
      });
    }

    const role = await currentRole(request, env);
    if (!role) {
      if (path.startsWith("/api/")) return text(401, "Inte inloggad");
      return Response.redirect(new URL("/login", url).toString(), 303);
    }

    // ---------- Admin ----------
    if (path === "/admin" || path === "/admin.html" || path.startsWith("/api/admin/")) {
      if (role !== "admin") return path.startsWith("/api/") ? text(403, "Endast admin") : Response.redirect(new URL("/", url).toString(), 303);
      if (path === "/admin" || path === "/admin.html") {
        return env.ASSETS.fetch(new Request(new URL("/admin", url), request));
      }
      if (path === "/api/admin/orders" && request.method === "GET") {
        return json({ orders: await store.listOrders(), agentLastSeen: await store.agentLastSeen() });
      }
      const m = path.match(/^\/api\/admin\/orders\/([\w-]+)(?:\/(queue|deliver|cancel))?$/);
      if (m) {
        const [, id, action] = m;
        if (!action && request.method === "GET") return orNotFound(await store.getOrder(id, false));
        if (!action && request.method === "DELETE") {
          await store.deleteOrder(id);
          return json({ ok: true });
        }
        const body = (await request.json().catch(() => ({}))) as { instruction?: string; versionId?: number; note?: string; images?: Image[] };
        if (action === "queue" && request.method === "POST") {
          return orNotFound(await store.queue(id, String(body.instruction ?? ""), imagesOf(body)));
        }
        if (action === "cancel" && request.method === "POST") return orNotFound(await store.cancelQueue(id));
        if (action === "deliver" && request.method === "POST") {
          return orNotFound(await store.deliver(id, Number(body.versionId), String(body.note ?? "")));
        }
      }
      return text(404, "Okänd adress");
    }

    // ---------- Kund ----------
    if (path === "/api/orders") {
      if (request.method === "GET") return json({ orders: await store.listOrders() });
      if (request.method === "POST") {
        const body = (await request.json().catch(() => null)) as MessageBody | null;
        const images = imagesOf(body);
        if (!body || (!body.text?.trim() && !images.length)) return text(400, "Skriv en beskrivning eller bifoga en bild.");
        const o = await store.createOrder(String(body.text ?? "").slice(0, 10000), images);
        notify(`🆕 Ny beställning #${o.number}: "${o.title}"${imageNote(images)}\n${url.origin}/admin#${o.id}`);
        return json(o);
      }
    }
    const om = path.match(/^\/api\/orders\/([\w-]+)(\/messages)?$/);
    if (om) {
      const [, id, messages] = om;
      if (!messages && request.method === "GET") return orNotFound(await store.getOrder(id, true));
      if (messages && request.method === "POST") {
        const body = (await request.json().catch(() => null)) as MessageBody | null;
        const images = imagesOf(body);
        if (!body || (!body.text?.trim() && !images.length)) return text(400, "Skriv något eller bifoga en bild.");
        const o = await store.addClientMessage(id, String(body.text ?? "").slice(0, 10000), images);
        if (o) notify(`✏️ Nytt önskemål på beställning #${o.number} "${o.title}"${imageNote(images)}\n${url.origin}/admin#${o.id}`);
        return orNotFound(o);
      }
    }

    if (path.startsWith("/api/")) return text(404, "Okänd adress");
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

// ---------- Bilder ----------

interface MessageBody {
  text?: string;
  images?: Image[];
  image?: Image; // äldre form med en bild
}

function imagesOf(body: { images?: Image[]; image?: Image } | null): Image[] {
  if (!body) return [];
  const list = Array.isArray(body.images) ? body.images : body.image ? [body.image] : [];
  return list.filter((i) => i && typeof i.data === "string" && typeof i.mediaType === "string").slice(0, MAX_IMAGES);
}

function imageNote(images: Image[]): string {
  return images.length === 1 ? " (med 1 bild)" : images.length > 1 ? ` (med ${images.length} bilder)` : "";
}

// ---------- Discord ----------

async function discord(env: Env, content: string): Promise<void> {
  if (!env.DISCORD_WEBHOOK_URL) return;
  try {
    await fetch(env.DISCORD_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
    });
  } catch {
    // En misslyckad notis ska inte stoppa beställningen.
  }
}

// ---------- Inloggning ----------

// Sessionen är en HMAC av lösenordet och rollen. Byter du lösenord blir gamla
// inloggningar ogiltiga automatiskt, och inget behöver lagras på servern.
async function sessionToken(password: string, role: Role): Promise<string> {
  return `${role}.${await hmacHex(password, `inredning-3d-session-v2:${role}`)}`;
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

async function currentRole(request: Request, env: Env): Promise<Role | null> {
  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=((?:client|admin)\\.[a-f0-9]+)`));
  if (!match) return null;
  if (timingSafeEqual(match[1], await sessionToken(env.ADMIN_PASSWORD, "admin"))) return "admin";
  if (timingSafeEqual(match[1], await sessionToken(env.SITE_PASSWORD, "client"))) return "client";
  return null;
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const form = await request.formData();
  const given = await hmacHex("cmp", String(form.get("password") ?? ""));
  let role: Role | null = null;
  if (timingSafeEqual(given, await hmacHex("cmp", env.ADMIN_PASSWORD))) role = "admin";
  else if (timingSafeEqual(given, await hmacHex("cmp", env.SITE_PASSWORD))) role = "client";
  if (!role) {
    await new Promise((r) => setTimeout(r, 800)); // bromsar gissningar
    return html(loginPage("Fel lösenord."), 401);
  }
  const token = await sessionToken(role === "admin" ? env.ADMIN_PASSWORD : env.SITE_PASSWORD, role);
  return new Response(null, {
    status: 303,
    headers: {
      Location: role === "admin" ? "/admin" : "/",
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

// ---------- Hjälpare ----------

function isScene(s: unknown): boolean {
  return !!s && typeof s === "object" && Array.isArray((s as { objects?: unknown }).objects);
}

function orNotFound(v: unknown): Response {
  return v ? json(v) : text(404, "Hittades inte");
}

function json(v: unknown, status = 200): Response {
  return new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
