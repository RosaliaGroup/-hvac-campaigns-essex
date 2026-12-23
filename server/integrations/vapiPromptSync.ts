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
  backup: (assistantId: string, old: string) => Promise<void>; assistantId?: string; assistantName?: string }): Promise<{ assistantId: string; changed: boolean }> {
  const f = opts.fetchImpl ?? fetch;
  const H = { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" };
  const wantName = (opts.assistantName ?? "Mechanical Inbound").toLowerCase();
  let id = opts.assistantId ?? process.env.VAPI_INBOUND_ASSISTANT_ID?.trim();
  if (!id) {
    const r = await f(`${VAPI}/assistant?limit=100`, { headers: H });
    if (!r.ok) throw new Error(`Vapi list ${r.status}`);
    const list: any[] = await r.json();
    const hit = list.filter(a => String(a?.name ?? "").trim().toLowerCase() === wantName);
    if (hit.length !== 1) throw new Error(`expected one "${opts.assistantName ?? "Mechanical Inbound"}" assistant, found ${hit.length}`);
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

const TARGETS = [
  { file: "jessica-inbound-prompt.md", name: "Mechanical Inbound", id: () => process.env.VAPI_INBOUND_ASSISTANT_ID?.trim() || undefined, label: "inbound (862-419-1763)" },
  { file: "jessica-outbound-prompt.md", name: "Mechanical Outbound", id: () => process.env.VAPI_OUTBOUND_ASSISTANT_ID?.trim() || undefined, label: "outbound (call-backs to new leads)" },
] as const;

/** Push each Jessica prompt file to its live Vapi assistant, once per prompt version. */
export async function runInboundPromptSync() {
  if (process.env.JESSICA_PROMPT_SYNC_ENABLED?.trim().toLowerCase() !== "true") return null;
  const apiKey = process.env.VAPI_API_KEY?.trim();
  const db = await getDb();
  if (!apiKey || !db) return null;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS vapiPromptBackups (
    id INT AUTO_INCREMENT PRIMARY KEY, assistantId VARCHAR(64) NOT NULL, promptHash VARCHAR(32) NOT NULL,
    previousPrompt MEDIUMTEXT NOT NULL, createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS vapiPromptSyncs (promptHash VARCHAR(32) PRIMARY KEY, syncedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, result TEXT NULL)`);
  const results: Array<{ label: string; changed?: boolean; error?: string }> = [];
  for (const t of TARGETS) {
    const file = path.resolve(process.cwd(), t.file);
    if (!fs.existsSync(file)) { results.push({ label: t.label, error: "file not found" }); continue; }
    const prompt = promptBody(fs.readFileSync(file, "utf8"));
    if (!prompt.includes(ANCHOR)) continue;
    const hash = crypto.createHash("sha256").update(`${t.name}\n${prompt}`).digest("hex").slice(0, 32);
    const claim = await db.execute(sql`INSERT IGNORE INTO vapiPromptSyncs (promptHash) VALUES (${hash})`);
    if (Number((claim as any)?.[0]?.affectedRows ?? 0) !== 1) continue; // this version already handled
    try {
      const r = await syncInboundPrompt({ apiKey, prompt, assistantId: t.id(), assistantName: t.name, backup: async (assistantId, old) => {
        await db.execute(sql`INSERT INTO vapiPromptBackups (assistantId, promptHash, previousPrompt) VALUES (${assistantId}, ${hash}, ${old})`);
      } });
      await db.execute(sql`UPDATE vapiPromptSyncs SET result = ${JSON.stringify(r)} WHERE promptHash = ${hash}`);
      results.push({ label: t.label, changed: r.changed });
    } catch (e) {
      // Release the claim so a fixed deploy can try again.
      await db.execute(sql`DELETE FROM vapiPromptSyncs WHERE promptHash = ${hash}`);
      results.push({ label: t.label, error: (e as Error).message.slice(0, 200) });
    }
  }
  const changed = results.filter(r => r.changed);
  const failed = results.filter(r => r.error);
  if (changed.length || failed.length) {
    const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    await sendEmail({ to: "sales@mechanicalenterprise.com",
      subject: failed.length && !changed.length ? "⚠️ Jessica's prompt update to Vapi failed" : "📞 Jessica's prompt updated in Vapi",
      html: `<div style="font:14px sans-serif">${changed.map(r => `<p>✅ Updated Jessica's ${esc(r.label)} prompt from the CRM code.</p>`).join("")}`
        + `${failed.map(r => `<p>⚠️ Couldn't update the ${esc(r.label)} prompt: ${esc(r.error ?? "")}. Nothing was changed there.</p>`).join("")}`
        + `<p style="font-size:12px;color:#777">The previous prompts are saved in the CRM database (vapiPromptBackups) in case one needs to go back.</p></div>` }).catch(() => false);
  }
  console.info("[vapi-prompt-sync]", JSON.stringify(results));
  return results;
}
