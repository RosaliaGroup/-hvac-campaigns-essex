/**
 * Push Jessica's inbound prompt from this repo (jessica-inbound-prompt.md) to the live
 * "Mechanical Inbound" Vapi assistant, so prompt fixes no longer need pasting by hand.
 * Owner (Dec 23, 2026) approved the Nov 25 call-screening fix (block list, solicitors,
 * callers asking for Ana by name, no booking text until they want a new system).
 *
 * Runs once per prompt version (hash), at startup, only when Railway
 * JESSICA_PROMPT_SYNC_ENABLED=true. Safety:
 *  - finds the assistant by name ("Mechanical Inbound", or VAPI_INBOUND_ASSISTANT_ID);
 *  - refuses unless the live prompt is recognisably Jessica's inbound prompt;
 *  - saves the live prompt to the database (vapiPromptBackups) before changing it;
 *  - changes ONLY the system message text; voice, tools and every other setting stay as they are;
 *  - emails sales@ what changed.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { sendEmail } from "../services/emailService";

const VAPI = "https://api.vapi.ai";
const ANCHOR = "You are Jessica";

/** The prompt body: everything after the first line that is exactly "---". */
export function promptBody(md: string): string {
  const lines = md.split(/\r?\n/);
  const i = lines.findIndex(l => l.trim() === "---");
  return (i >= 0 ? lines.slice(i + 1) : lines).join("\n").trim();
}

/** Replace the system message text in a Vapi model object, leaving everything else as is. */
export function withSystemPrompt(model: any, prompt: string): any {
  const messages = Array.isArray(model?.messages) ? model.messages : [];
  const idx = messages.findIndex((m: any) => m?.role === "system");
  if (idx < 0) throw new Error("live assistant has no system message");
  const next = messages.map((m: any, i: number) => (i === idx ? { ...m, content: prompt } : m));
  return { ...model, messages: next };
}

export async function syncInboundPrompt(opts: { apiKey: string; prompt: string; fetchImpl?: typeof fetch;
  backup: (assistantId: string, old: string) => Promise<void> }): Promise<{ assistantId: string; changed: boolean }> {
  const f = opts.fetchImpl ?? fetch;
  const H = { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" };
  let id = process.env.VAPI_INBOUND_ASSISTANT_ID?.trim();
  if (!id) {
    const r = await f(`${VAPI}/assistant?limit=100`, { headers: H });
    if (!r.ok) throw new Error(`Vapi list ${r.status}`);
    const list: any[] = await r.json();
    const hit = list.filter(a => String(a?.name ?? "").trim().toLowerCase() === "mechanical inbound");
    if (hit.length !== 1) throw new Error(`expected one "Mechanical Inbound" assistant, found ${hit.length}`);
    id = String(hit[0].id);
  }
  const g = await f(`${VAPI}/assistant/${encodeURIComponent(id)}`, { headers: H });
  if (!g.ok) throw new Error(`Vapi get ${g.status}`);
  const a: any = await g.json();
  const current = String(a?.model?.messages?.find((m: any) => m?.role === "system")?.content ?? "");
  if (!current.includes(ANCHOR) || !/Mechanical Enterprise/.test(current)) throw new Error("live prompt doesn't look like Jessica's — not changed");
  if (current.trim() === opts.prompt.trim()) return { assistantId: id, changed: false };
  await opts.backup(id, current);
  const p = await f(`${VAPI}/assistant/${encodeURIComponent(id)}`, { method: "PATCH", headers: H,
    body: JSON.stringify({ model: withSystemPrompt(a.model, opts.prompt) }) });
  if (!p.ok) throw new Error(`Vapi update ${p.status}: ${(await p.text()).slice(0, 200)}`);
  return { assistantId: id, changed: true };
}

export async function runInboundPromptSync() {
  if (process.env.JESSICA_PROMPT_SYNC_ENABLED?.trim().toLowerCase() !== "true") return null;
  const apiKey = process.env.VAPI_API_KEY?.trim();
  const db = await getDb();
  if (!apiKey || !db) return null;
  const file = path.resolve(process.cwd(), "jessica-inbound-prompt.md");
  if (!fs.existsSync(file)) { console.warn("[vapi-prompt-sync] jessica-inbound-prompt.md not found"); return null; }
  const prompt = promptBody(fs.readFileSync(file, "utf8"));
  if (!prompt.includes(ANCHOR)) return null;
  const hash = crypto.createHash("sha256").update(prompt).digest("hex").slice(0, 32);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS vapiPromptBackups (
    id INT AUTO_INCREMENT PRIMARY KEY, assistantId VARCHAR(64) NOT NULL, promptHash VARCHAR(32) NOT NULL,
    previousPrompt MEDIUMTEXT NOT NULL, createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS vapiPromptSyncs (promptHash VARCHAR(32) PRIMARY KEY, syncedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, result TEXT NULL)`);
  const claim = await db.execute(sql`INSERT IGNORE INTO vapiPromptSyncs (promptHash) VALUES (${hash})`);
  if (Number((claim as any)?.[0]?.affectedRows ?? 0) !== 1) return null; // this version already handled
  try {
    const r = await syncInboundPrompt({ apiKey, prompt, backup: async (assistantId, old) => {
      await db.execute(sql`INSERT INTO vapiPromptBackups (assistantId, promptHash, previousPrompt) VALUES (${assistantId}, ${hash}, ${old})`);
    } });
    await db.execute(sql`UPDATE vapiPromptSyncs SET result = ${JSON.stringify(r)} WHERE promptHash = ${hash}`);
    if (r.changed) await sendEmail({ to: "sales@mechanicalenterprise.com", subject: "📞 Jessica's inbound prompt updated in Vapi",
      html: `<p style="font:14px sans-serif">Jessica's inbound prompt (862-419-1763) was updated from the CRM code: blocked numbers, sales-call screening, callers asking for Ana by name get a message taken (their requested name is never used as theirs), and no booking text until the caller wants a new or replacement system.</p><p style="font:12px sans-serif;color:#777">The previous prompt is saved in the CRM database (vapiPromptBackups) in case it needs to go back.</p>` }).catch(() => false);
    console.info("[vapi-prompt-sync]", JSON.stringify(r));
    return r;
  } catch (e) {
    // Release the claim so a fixed deploy can try again.
    await db.execute(sql`DELETE FROM vapiPromptSyncs WHERE promptHash = ${hash}`);
    console.warn("[vapi-prompt-sync] failed", (e as Error).message.slice(0, 200));
    return null;
  }
}
