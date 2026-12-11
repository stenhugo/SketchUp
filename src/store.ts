import { DurableObject } from "cloudflare:workers";

// All data ligger i en enda Durable Object med inbyggd SQLite.
// Statusflöde: new -> queued -> working -> review -> (queued ...) -> delivered

export type Status = "new" | "queued" | "working" | "review" | "delivered" | "error";
export type Author = "client" | "admin" | "claude" | "sten";

export interface Image {
  mediaType: string;
  data: string; // base64
}

export interface OrderSummary {
  id: string;
  number: number;
  title: string;
  status: Status;
  createdAt: number;
  updatedAt: number;
}

export interface Message {
  id: number;
  createdAt: number;
  author: Author;
  text: string;
  images: Image[];
}

export interface Version {
  id: number;
  createdAt: number;
  reply: string;
  scene: unknown;
}

export interface OrderDetail extends OrderSummary {
  messages: Message[];
  versions: Version[];
  deliveredVersionId: number | null;
}

export interface Job {
  orderId: string;
  number: number;
  title: string;
  instruction: string;
  messages: Message[];
  currentScene: unknown;
}

const STALE_MS = 20 * 60 * 1000; // ett jobb som "arbetar" längre än så läggs tillbaka i kön
const MAX_IMAGE_B64 = 1_500_000; // per bild (lagras en per rad, gränsen är 2 MB)
export const MAX_IMAGES = 10; // per meddelande

// Meddelanden som kunden får se. Dina instruktioner till Claude och Claudes svar är interna.
const CLIENT_VISIBLE: Author[] = ["client", "sten"];

export class Store extends DurableObject {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        instruction TEXT NOT NULL DEFAULT '',
        claimed_at INTEGER,
        delivered_version INTEGER
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        author TEXT NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_order ON messages(order_id);
      CREATE TABLE IF NOT EXISTS images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id INTEGER NOT NULL,
        order_id TEXT NOT NULL,
        media_type TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS images_order ON images(order_id);
      CREATE TABLE IF NOT EXISTS versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        reply TEXT NOT NULL,
        scene TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS versions_order ON versions(order_id);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  // ---------- Kund ----------

  createOrder(text: string, images: Image[] = []): OrderSummary {
    const now = Date.now();
    const id = crypto.randomUUID();
    const number = ((this.sql.exec("SELECT MAX(number) AS n FROM orders").one().n as number | null) ?? 0) + 1;
    const title = makeTitle(text, number);
    this.sql.exec(
      "INSERT INTO orders (id, number, title, status, created_at, updated_at) VALUES (?, ?, ?, 'new', ?, ?)",
      id, number, title, now, now
    );
    this.addMessage(id, "client", text, images);
    return this.summary(id)!;
  }

  addClientMessage(id: string, text: string, images: Image[] = []): OrderSummary | null {
    if (!this.summary(id)) return null;
    this.addMessage(id, "client", text, images);
    this.setStatus(id, "new");
    return this.summary(id);
  }

  listOrders(): OrderSummary[] {
    return this.sql
      .exec("SELECT id, number, title, status, created_at, updated_at FROM orders ORDER BY created_at DESC")
      .toArray()
      .map(rowToSummary);
  }

  getOrder(id: string, forClient: boolean): OrderDetail | null {
    const row = this.sql.exec("SELECT * FROM orders WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    let messages = this.messages(id);
    let versions = this.sql
      .exec("SELECT id, created_at, reply, scene FROM versions WHERE order_id = ? ORDER BY id", id)
      .toArray()
      .map(rowToVersion);
    const delivered = (row.delivered_version as number | null) ?? null;
    if (forClient) {
      messages = messages.filter((m) => CLIENT_VISIBLE.includes(m.author));
      versions = versions.filter((v) => v.id === delivered).map((v) => ({ ...v, reply: "" }));
    }
    const summary = rowToSummary(row);
    // Kunden ser bara "under arbete" eller "levererad", inte dina interna steg.
    if (forClient && summary.status !== "delivered" && summary.status !== "new") summary.status = "working";
    return { ...summary, messages, versions, deliveredVersionId: delivered };
  }

  // ---------- Admin ----------

  queue(id: string, instruction: string, images: Image[] = []): OrderSummary | null {
    if (!this.summary(id)) return null;
    if (instruction.trim() || images.length) this.addMessage(id, "admin", instruction.trim(), images);
    this.sql.exec("UPDATE orders SET instruction = ?, claimed_at = NULL WHERE id = ?", instruction.trim(), id);
    this.setStatus(id, "queued");
    return this.summary(id);
  }

  cancelQueue(id: string): OrderSummary | null {
    if (!this.summary(id)) return null;
    const hasVersion = this.sql.exec("SELECT COUNT(*) AS n FROM versions WHERE order_id = ?", id).one().n as number;
    this.sql.exec("UPDATE orders SET claimed_at = NULL WHERE id = ?", id);
    this.setStatus(id, hasVersion ? "review" : "new");
    return this.summary(id);
  }

  deliver(id: string, versionId: number, note: string): OrderSummary | null {
    const v = this.sql.exec("SELECT id FROM versions WHERE id = ? AND order_id = ?", versionId, id).toArray()[0];
    if (!v) return null;
    if (note.trim()) this.addMessage(id, "sten", note.trim());
    this.sql.exec("UPDATE orders SET delivered_version = ? WHERE id = ?", versionId, id);
    this.setStatus(id, "delivered");
    return this.summary(id);
  }

  deleteOrder(id: string): void {
    this.sql.exec("DELETE FROM images WHERE order_id = ?", id);
    this.sql.exec("DELETE FROM messages WHERE order_id = ?", id);
    this.sql.exec("DELETE FROM versions WHERE order_id = ?", id);
    this.sql.exec("DELETE FROM orders WHERE id = ?", id);
  }

  agentLastSeen(): number | null {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = 'agent_seen'").toArray()[0];
    return row ? Number(row.value) : null;
  }

  // ---------- Agenten på Stens dator ----------

  claimJob(): Job | null {
    const now = Date.now();
    this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('agent_seen', ?)", String(now));
    this.sql.exec(
      "UPDATE orders SET status = 'queued' WHERE status = 'working' AND claimed_at IS NOT NULL AND claimed_at < ?",
      now - STALE_MS
    );
    const row = this.sql.exec("SELECT * FROM orders WHERE status = 'queued' ORDER BY updated_at LIMIT 1").toArray()[0];
    if (!row) return null;
    const id = row.id as string;
    this.sql.exec("UPDATE orders SET status = 'working', claimed_at = ?, updated_at = ? WHERE id = ?", now, now, id);
    const latest = this.sql.exec("SELECT scene FROM versions WHERE order_id = ? ORDER BY id DESC LIMIT 1", id).toArray()[0];
    return {
      orderId: id,
      number: row.number as number,
      title: row.title as string,
      instruction: row.instruction as string,
      messages: this.messages(id),
      currentScene: latest ? JSON.parse(latest.scene as string) : null,
    };
  }

  submitResult(id: string, reply: string, scene: unknown): OrderSummary | null {
    if (!this.summary(id)) return null;
    this.sql.exec(
      "INSERT INTO versions (order_id, created_at, reply, scene) VALUES (?, ?, ?, ?)",
      id, Date.now(), reply, JSON.stringify(scene)
    );
    this.addMessage(id, "claude", reply || "Klart.");
    this.setStatus(id, "review");
    return this.summary(id);
  }

  submitError(id: string, error: string): OrderSummary | null {
    if (!this.summary(id)) return null;
    this.addMessage(id, "claude", `Fel: ${error}`);
    this.setStatus(id, "error");
    return this.summary(id);
  }

  // ---------- Hjälpare ----------

  private addMessage(orderId: string, author: Author, text: string, images: Image[] = []) {
    const now = Date.now();
    const messageId = this.sql
      .exec("INSERT INTO messages (order_id, created_at, author, text) VALUES (?, ?, ?, ?) RETURNING id", orderId, now, author, text)
      .one().id as number;
    for (const img of images.filter(validImage).slice(0, MAX_IMAGES)) {
      this.sql.exec(
        "INSERT INTO images (message_id, order_id, media_type, data) VALUES (?, ?, ?, ?)",
        messageId, orderId, img.mediaType, img.data
      );
    }
  }

  private messages(orderId: string): Message[] {
    const images = new Map<number, Image[]>();
    for (const r of this.sql.exec("SELECT message_id, media_type, data FROM images WHERE order_id = ? ORDER BY id", orderId)) {
      const list = images.get(r.message_id as number) ?? [];
      list.push({ mediaType: r.media_type as string, data: r.data as string });
      images.set(r.message_id as number, list);
    }
    return this.sql
      .exec("SELECT id, created_at, author, text FROM messages WHERE order_id = ? ORDER BY id", orderId)
      .toArray()
      .map((r) => ({
        id: r.id as number,
        createdAt: r.created_at as number,
        author: r.author as Author,
        text: r.text as string,
        images: images.get(r.id as number) ?? [],
      }));
  }

  private setStatus(id: string, status: Status) {
    this.sql.exec("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?", status, Date.now(), id);
  }

  private summary(id: string): OrderSummary | null {
    const row = this.sql.exec("SELECT id, number, title, status, created_at, updated_at FROM orders WHERE id = ?", id).toArray()[0];
    return row ? rowToSummary(row) : null;
  }
}

function validImage(img: Image | null | undefined): img is Image {
  return !!img && typeof img.data === "string" && img.data.length > 0 && img.data.length <= MAX_IMAGE_B64 &&
    /^image\/(jpeg|png|webp|gif)$/.test(img.mediaType);
}

function rowToSummary(r: Record<string, SqlStorageValue>): OrderSummary {
  return {
    id: r.id as string,
    number: r.number as number,
    title: r.title as string,
    status: r.status as Status,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}

function rowToVersion(r: Record<string, SqlStorageValue>): Version {
  return { id: r.id as number, createdAt: r.created_at as number, reply: r.reply as string, scene: JSON.parse(r.scene as string) };
}

function makeTitle(text: string, number: number): string {
  const first = text.trim().split("\n")[0].trim();
  if (!first) return `Beställning ${number}`;
  return first.length > 60 ? first.slice(0, 57) + "…" : first;
}
