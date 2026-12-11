/**
 * Checks on the callers' lists (owner rules, Dec 11):
 *  - Service area: NJ only, within SERVICE_RADIUS_MILES of 07105.
 *  - Anyone with an OPEN estimate (pending/accepted) or an open job is a follow-up
 *    for Ana, not a new lead for a caller (Asad Khan: $26k estimate, rebooked as new).
 *
 * Every 15 minutes: ask the Team Hub for open assignments not checked in the last
 * day, find each one's ZIP and open estimates/jobs in the CRM, and send them back.
 * The hub works out the distance; out-of-area or open-estimate work that hasn't
 * been started leaves the caller's list.
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { customers, jobs, leadCaptures, properties, quickbooksSalesDocuments } from "../../drizzle/schema";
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

export type TargetCheck = { zip: string | null; openEstimates: number; openEstimateTotal: number; openJob: boolean };

/** The ZIP for a CRM customer or lead (leadCaptures row), or null if none is on file. */
export async function zipForTarget(type: "customer" | "lead", id: number): Promise<string | null> {
  return (await checkTarget(type, id))?.zip ?? null;
}

/** ZIP plus open estimates/jobs for a CRM customer or lead. A lead that isn't linked
 *  to a customer is matched to one by the same email address. */
export async function checkTarget(type: "customer" | "lead", id: number): Promise<TargetCheck | null> {
  const db = await getDb();
  if (!db) return null;
  let customerId: number | null = null;
  const texts: Array<string | null | undefined> = [];

  if (type === "lead") {
    const [cap] = await db.select({ message: leadCaptures.message, notes: leadCaptures.notes, customerId: leadCaptures.customerId, email: leadCaptures.email })
      .from(leadCaptures).where(eq(leadCaptures.id, id)).limit(1);
    if (!cap) return null;
    texts.push(cap.message, cap.notes);
    customerId = cap.customerId ?? null;
    const email = cap.email?.trim().toLowerCase();
    if (!customerId && email && email.includes("@")) {
      const [c] = await db.select({ id: customers.id }).from(customers).where(sql`LOWER(${customers.email}) = ${email}`).orderBy(desc(customers.id)).limit(1);
      customerId = c?.id ?? null;
    }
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
  let openEstimates = 0, openEstimateTotal = 0, openJob = false;
  if (customerId) {
    const est = await db.select({ amount: quickbooksSalesDocuments.totalAmount }).from(quickbooksSalesDocuments)
      .where(and(eq(quickbooksSalesDocuments.customerId, customerId), eq(quickbooksSalesDocuments.docType, "estimate"), inArray(quickbooksSalesDocuments.status, ["pending", "accepted"])));
    openEstimates = est.length;
    openEstimateTotal = Math.max(0, ...est.map((e) => Number(e.amount) || 0));
    const [j] = await db.select({ id: jobs.id }).from(jobs)
      .where(and(eq(jobs.customerId, customerId), sql`${jobs.archivedAt} IS NULL`, ne(jobs.status, "closed"), ne(jobs.status, "cancelled"))).limit(1);
    openJob = !!j;
  }
  return { zip: firstZip(...texts), openEstimates, openEstimateTotal, openJob };
}

export async function runTeamHubZipSync(): Promise<{ checked: number; found: number }> {
  const j = await hub({ action: "zip_pending" });
  const items: Array<{ id: number; crm_type: "customer" | "lead"; crm_id: number }> = Array.isArray(j?.items) ? j.items : [];
  if (!items.length) return { checked: 0, found: 0 };
  const out: Array<{ id: number; zip: string | null; open_estimates: number; open_estimate_total: number; open_job: boolean }> = [];
  for (const it of items) {
    if (!["customer", "lead"].includes(it.crm_type) || !(Number(it.crm_id) > 0)) continue;
    const c = await checkTarget(it.crm_type, Number(it.crm_id)).catch(() => null);
    out.push({ id: Number(it.id), zip: c?.zip ?? null, open_estimates: c?.openEstimates ?? 0, open_estimate_total: c?.openEstimateTotal ?? 0, open_job: c?.openJob ?? false });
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
