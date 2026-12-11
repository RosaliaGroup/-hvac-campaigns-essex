/**
 * Service-area check for the callers' lists (owner rule: 25 miles from 07105, NJ only).
 *
 * Every 15 minutes: ask the Team Hub which assigned contacts/leads have no ZIP yet,
 * find each one's ZIP in the CRM (service address, billing address, form message,
 * notes), and send it back. The hub works out the distance; anything out of area
 * that hasn't been worked is marked "out_of_area" and leaves the caller's list.
 */
import { desc, eq, or } from "drizzle-orm";
import { customers, leadCaptures, properties } from "../../drizzle/schema";
import { firstZip } from "../../shared/serviceArea";
import { getDb } from "../db";

const HUB_FN = "https://luznebxgkqglxtkpyksb.supabase.co/functions/v1/team-hub";

async function hub(body: Record<string, unknown>): Promise<any> {
  const secret = process.env.TEAM_HUB_SECRET?.trim();
  if (!secret) throw new Error("TEAM_HUB_SECRET not set");
  const r = await fetch(HUB_FN, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, secret }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`hub ${r.status}: ${j?.error ?? "request failed"}`);
  return j;
}

/** The ZIP for a CRM customer or lead (leadCaptures row), or null if none is on file. */
export async function zipForTarget(type: "customer" | "lead", id: number): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  let customerId: number | null = null;
  const texts: Array<string | null | undefined> = [];

  if (type === "lead") {
    const [cap] = await db.select({ message: leadCaptures.message, notes: leadCaptures.notes, customerId: leadCaptures.customerId })
      .from(leadCaptures).where(eq(leadCaptures.id, id)).limit(1);
    if (!cap) return null;
    texts.push(cap.message, cap.notes);
    customerId = cap.customerId ?? null;
  } else {
    customerId = id;
  }

  if (customerId) {
    const props = await db.select({ zip: properties.zip, isPrimary: properties.isPrimary }).from(properties)
      .where(eq(properties.customerId, customerId)).orderBy(desc(properties.isPrimary)).limit(5);
    const [c] = await db.select({ billingZip: customers.billingZip, notes: customers.notes, email: customers.email, phone: customers.phone })
      .from(customers).where(eq(customers.id, customerId)).limit(1);
    // Service address first, then billing, then anything they wrote to us.
    const pre = [...props.map((p) => p.zip), c?.billingZip];
    texts.unshift(...pre);
    texts.push(c?.notes);
    if (type === "customer" && c && (c.email || c.phone)) {
      const conds = [c.email ? eq(leadCaptures.email, c.email) : undefined, c.phone ? eq(leadCaptures.phone, c.phone) : undefined].filter(Boolean) as any[];
      const caps = await db.select({ message: leadCaptures.message, notes: leadCaptures.notes }).from(leadCaptures)
        .where(or(eq(leadCaptures.customerId, customerId), ...conds)).orderBy(desc(leadCaptures.id)).limit(5);
      for (const cap of caps) texts.push(cap.message, cap.notes);
    }
  }
  return firstZip(...texts);
}

export async function runTeamHubZipSync(): Promise<{ checked: number; found: number }> {
  const j = await hub({ action: "zip_pending" });
  const items: Array<{ id: number; crm_type: "customer" | "lead"; crm_id: number }> = Array.isArray(j?.items) ? j.items : [];
  if (!items.length) return { checked: 0, found: 0 };
  const out: Array<{ id: number; zip: string | null }> = [];
  for (const it of items) {
    if (!["customer", "lead"].includes(it.crm_type) || !(Number(it.crm_id) > 0)) continue;
    const zip = await zipForTarget(it.crm_type, Number(it.crm_id)).catch(() => null);
    out.push({ id: Number(it.id), zip });
  }
  await hub({ action: "set_zips", items: out });
  return { checked: out.length, found: out.filter((o) => o.zip).length };
}

export function startTeamHubZipScheduler() {
  if (process.env.NODE_ENV !== "production" || !process.env.TEAM_HUB_SECRET) return;
  const tick = () => runTeamHubZipSync()
    .then((s) => { if (s.checked) console.info("[TeamHubZips] run:", JSON.stringify(s)); })
    .catch((e) => console.error("[TeamHubZips] run failed:", e instanceof Error ? e.message : e));
  const first = setTimeout(tick, 2 * 60_000);
  first.unref();
  const timer = setInterval(tick, 15 * 60_000);
  timer.unref();
}
