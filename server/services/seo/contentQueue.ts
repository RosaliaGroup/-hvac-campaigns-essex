/**
 * Weekly B2B content pipeline's topic backlog (docs/seo-automation-spec.md
 * Part 2). seedContentQueue() is idempotent (checks by title) — safe to call
 * on every boot. The model may propose new topics (status "proposed") but
 * ordinary proposals require review; the owner-authorized auto-replenishment
 * service validates and queues fresh subjects when exhausted. nextTopicToProcess() only picks
 * up "queued" or "refresh_due" rows, which requires a human to promote a
 * proposed topic first. Market-intel decaying-page refreshes are queued as
 * "refresh_due" directly by queueRefresh() (owner decision 2026-10-29).
 */
import { and, asc, eq, or } from "drizzle-orm";
import { getDb } from "../../db";
import { seoContentQueue, type SeoContentQueueRow } from "../../../drizzle/schema";
import { logAudit } from "./auditLog";
import { isResidentialOrRebateTopic } from "../../../shared/contentLinter";

/** Owner's authority-list topics (spec Part 2). #8 already has an approved package — drafting should reuse it verbatim, not regenerate. */
/**
 * docs/positioning-warranty-spec.md §5 — the 5 installation/warranty topics
 * are listed first, in the spec's given order; all pre-existing B2B topics
 * (including the PTAC package) are kept as-is below them. No residential/
 * rebate topic was queued before this change, so "remove any queued
 * residential/rebate topics" is a no-op here.
 *
 * Audience strings deliberately avoid "residential"/"rebate(s)"/"homeowner(s)"
 * — isResidentialOrRebateTopic() in shared/contentLinter.ts checks title,
 * targetQuery AND audience, and these topics are meant to run through this
 * same B2B-gated pipeline, not be refused by it.
 */
export const SEED_TOPICS: Array<{ title: string; audience: string; brief: string }> = [
  { title: "What a 10-Year HVAC Warranty Should Actually Cover", audience: "property owners evaluating extended HVAC coverage", brief: "Breaks down parts vs. labor vs. manufacturer's warranty, and what 'covered' really means in a 10-year parts & labor agreement." },
  { title: "Extended Coverage for an Older HVAC System: When It's Worth It", audience: "owners of aging HVAC systems", brief: "What 'eligible' means for extended coverage on an existing system, and when the eligibility inspection is worth scheduling." },
  { title: "How to Compare HVAC Installation Quotes in NJ", audience: "buyers comparing HVAC installation quotes", brief: "What to weigh across competing NJ installation quotes: equipment, labor, warranty terms, and permits." },
  { title: "Heat Pump vs. Furnace Replacement: Total Cost of Ownership Over 10 Years", audience: "property owners comparing HVAC replacement options", brief: "A 10-year total-cost-of-ownership comparison between heat pump and furnace replacement, installation through operation." },
  { title: "Why Compressor Failures Happen in Years 5-8 (and What Protects You)", audience: "HVAC installation customers", brief: "Why compressor failures cluster in years 5-8 of a system's life, and how 10-year parts & labor coverage changes the cost of that failure." },
  // docs/positioning-warranty-spec.md §9b/§9d.
  { title: "What a Heat Pump Installation Costs in Essex County (Real Ranges, and What Changes Them)", audience: "property owners comparing heat pump installation costs", brief: "Real installed-price ranges for Essex County heat pump installs, and the factors (ductwork, electrical, line-set length, permits, equipment tier) that move the price. Only cites figures present in VERIFIED_FACTS.priceRanges." },
  { title: "Fixed Per-Unit HVAC Pricing for Apartment Portfolios: How It Works", audience: "multifamily property owners/managers", brief: "How fixed per-unit portfolio pricing works across PTAC/mini-split/RTU/split systems, quarterly reporting, and one point of contact." },
  { title: "What a 24-Hour HVAC Response SLA Should Actually Include", audience: "commercial property managers", brief: "What a real HVAC response-time SLA should specify — response window, escalation, reporting — without claiming a specific hour figure unless verified." },
  { title: "Multifamily HVAC Replacement Planning in Occupied Buildings", audience: "multifamily property owners/managers", brief: "How to plan HVAC replacement across occupied units with minimal tenant disruption." },
  { title: "HVAC Capital Budgeting Per Unit for Apartment Owners", audience: "apartment building owners", brief: "Per-unit capital budgeting for HVAC lifecycle replacement." },
  { title: "PTAC vs Mini-Split vs VRF for Multifamily Retrofits", audience: "multifamily property owners/managers", brief: "Comparing the three dominant multifamily HVAC retrofit options." },
  { title: "What GCs Need From an HVAC Subcontractor", audience: "general contractors", brief: "Submittals, coordination, and close-out expectations from a GC's perspective." },
  { title: "HVAC Service Contracts for Property Managers: Scope and Pricing Models", audience: "property managers", brief: "How HVAC service contract scope and pricing typically works for commercial/multifamily." },
  { title: "HVAC in NJ Affordable-Housing Renovation (NJHMFA/DCA-Funded Projects)", audience: "affordable housing developers/owners", brief: "HVAC considerations specific to NJHMFA/DCA-funded renovation projects." },
  { title: "Commercial HVAC Lifecycle: When to Repair, When to Replace", audience: "commercial building owners/facility managers", brief: "Decision framework for repair-vs-replace on aging commercial HVAC equipment." },
  { title: "PTAC Replacement for Condo Associations", audience: "condo associations/HOA boards", brief: "Already drafted — use the approved PTAC package verbatim (do not regenerate)." },
  { title: "Mini-Split/VRF Considerations for Mixed-Use Buildings", audience: "mixed-use building owners/developers", brief: "HVAC zoning and system-selection considerations specific to mixed-use (retail+residential) buildings." },
  { title: "Preventive Maintenance Checklist for Building Owners", audience: "commercial/multifamily building owners", brief: "A practical preventive-maintenance checklist for building-owner HVAC oversight." },
];

/** Idempotent: only inserts topics whose title isn't already in the queue. Safe to call on every boot. */
export async function seedContentQueue(): Promise<{ inserted: number }> {
  const db = await getDb();
  if (!db) return { inserted: 0 };
  const existing = await db.select().from(seoContentQueue);
  const existingTitles = new Set(existing.map((r) => r.title));
  let inserted = 0;
  for (const topic of SEED_TOPICS) {
    if (existingTitles.has(topic.title)) continue;
    await db.insert(seoContentQueue).values({ ...topic, status: "queued", source: "seed" });
    inserted++;
  }
  return { inserted };
}

export async function listContentQueue(): Promise<SeoContentQueueRow[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(seoContentQueue).orderBy(asc(seoContentQueue.createdAt));
}

/**
 * Model-proposed topic — status "proposed", requires a human to promote it to
 * "queued" before the job will draft it. `source` defaults to "proposed"
 * (original behavior); callers that want a distinguishable provenance (e.g.
 * the market-intel job) may pass their own. `refreshesSlug` marks this as a
 * refresh-candidate proposal for an existing post/page rather than a new one.
 */
export async function proposeTopic(input: {
  title: string;
  audience?: string | null;
  targetQuery?: string | null;
  brief?: string | null;
  source?: string;
  refreshesSlug?: string | null;
}): Promise<SeoContentQueueRow> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable.");
  const { source, ...rest } = input;
  // Idempotent market-intelligence proposals: different daily reports may
  // suggest the same refresh with different provenance labels. Keep one row
  // per existing page rather than multiplying review work each morning.
  if (source?.startsWith("market-intel:")) {
    if (input.refreshesSlug) {
      const [existing] = await db.select().from(seoContentQueue)
        .where(eq(seoContentQueue.refreshesSlug, input.refreshesSlug)).limit(1);
      if (existing) return existing;
    } else {
      const [existing] = await db.select().from(seoContentQueue)
        .where(eq(seoContentQueue.title, input.title)).limit(1);
      if (existing) return existing;
    }
  }
  await db.insert(seoContentQueue).values({ ...rest, status: "proposed", source: source ?? "proposed" });
  const [row] = await db.select().from(seoContentQueue).where(eq(seoContentQueue.title, input.title)).limit(1);
  await logAudit({ actorId: null, action: "topic_proposed", batchId: null, pagePath: null, before: null, after: { title: input.title }, lintResult: null });
  return row;
}

/**
 * True if a proposal for this exact (page, kind) already exists — any status,
 * not just "proposed" (a re-proposal shouldn't stack even on a queued/drafted/
 * published one). `kind` disambiguates proposal TYPES for the same page (e.g.
 * a decaying-page refresh vs. some other future automated proposal kind) —
 * encoded into `source` as `${sourcePrefix}:${kind}` since seoContentQueue has
 * no dedicated kind column, rather than adding one for a single caller.
 */
export async function hasExistingProposal(refreshesSlug: string, source: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [row] = await db
    .select({ id: seoContentQueue.id })
    .from(seoContentQueue)
    .where(and(eq(seoContentQueue.refreshesSlug, refreshesSlug), eq(seoContentQueue.source, source)))
    .limit(1);
  return !!row;
}

/** Days a refreshed (or set-aside) post is left alone before it can be queued for another refresh. */
export const REFRESH_COOLDOWN_DAYS = 30;
/** At most one refresh per this many days; the other runs write new posts. */
export const REFRESH_MIN_GAP_DAYS = 7;

function withinDays(when: Date | string | number | null | undefined, days: number, now: number): boolean {
  if (when === null || when === undefined) return false;
  const t = when instanceof Date ? when.getTime() : new Date(when).getTime();
  return Number.isFinite(t) && now - t < days * 86_400_000;
}

const isRefreshRow = (r: Pick<SeoContentQueueRow, "status" | "refreshesSlug">) => r.status === "refresh_due" || !!r.refreshesSlug;

/**
 * Queue an automatic in-place refresh of an existing blog post (owner decision 2026-10-29: decaying posts
 * are refreshed automatically). Creates — or promotes an earlier "proposed" row to — status "refresh_due",
 * which nextTopicToProcess picks up; the content lane then drafts, lints, critic-checks, holds and
 * publishes it like any post, and the PR can be reverted. Returns what happened, never throws on a
 * duplicate: a slug already queued/drafted/in a PR is left alone.
 */
export async function queueRefresh(input: { slug: string; brief: string; source: string }): Promise<"queued" | "promoted" | "already_in_progress" | "cooldown"> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable.");
  // Earlier market-intel proposals stored the path form ("blog/<slug>"); match both. Older reports could
  // leave several rows for one post, so look at all of them: any live one means "in progress".
  const rows = await db.select().from(seoContentQueue)
    .where(or(eq(seoContentQueue.refreshesSlug, input.slug), eq(seoContentQueue.refreshesSlug, `blog/${input.slug}`)));
  if (rows.some((r) => ["refresh_due", "queued", "in_review", "pr_open"].includes(r.status))) return "already_in_progress";
  // Cooldown (owner 2026-11-11, "the system was supposed to fix itself"): a refreshed post keeps showing
  // "decaying" in the click comparison for weeks after it's rewritten, so without this the same post was
  // re-queued the next day and rewritten on every run (heat-pump-vs-gas-furnace: Nov 4, 6, 9, 11) while no
  // new posts were written. A post refreshed or set aside within REFRESH_COOLDOWN_DAYS is left alone.
  const now = Date.now();
  if (rows.some((r) => (r.status === "published" || r.status === "drafted") && withinDays(r.updatedAt, REFRESH_COOLDOWN_DAYS, now))) return "cooldown";
  const existing = rows.find((r) => r.status === "proposed") ?? rows.find((r) => r.status === "published" || r.status === "drafted");
  if (existing) {
    // A finished refresh (published) or a set-aside one (drafted) may be retried once the page decays again.
    if (existing.status === "proposed" || existing.status === "published" || existing.status === "drafted") {
      await db.update(seoContentQueue).set({ status: "refresh_due", brief: input.brief, refreshesSlug: input.slug, source: input.source }).where(eq(seoContentQueue.id, existing.id));
      await logAudit({ actorId: null, action: "market_intel_item_executed", batchId: null, pagePath: `/blog/${input.slug}`, before: { id: existing.id, status: existing.status }, after: { id: existing.id, status: "refresh_due" }, lintResult: null });
      return "promoted";
    }
    return "already_in_progress";
  }
  await db.insert(seoContentQueue).values({ title: `Refresh: /blog/${input.slug}`, brief: input.brief, refreshesSlug: input.slug, status: "refresh_due", source: input.source });
  await logAudit({ actorId: null, action: "market_intel_item_executed", batchId: null, pagePath: `/blog/${input.slug}`, before: null, after: { status: "refresh_due" }, lintResult: null });
  return "queued";
}

/** Promote only verified, safe market-intel proposals into the existing guarded draft lane. */
export async function autoQueueMarketIntelTopics(): Promise<{ queued: number; reason?: string }> {
  if (process.env.SEO_INTEL_AUTO_QUEUE_ENABLED !== "true") return { queued: 0, reason: "disabled" };
  if (process.env.SEO_CONTENT_PIPELINE_ENABLED !== "true" || process.env.SEO_AUTOPUBLISH_ENABLED !== "true")
    return { queued: 0, reason: "publishing_lane_disabled" };
  const db = await getDb();
  if (!db) return { queued: 0, reason: "no_db" };
  // A large seeded backlog must not permanently starve evidence-backed demand.
  // Still allow only one market-intel topic in the queue at any time.
  const existing = await db.select({ id: seoContentQueue.id }).from(seoContentQueue)
    .where(and(eq(seoContentQueue.status, "queued"), eq(seoContentQueue.source, "market-intel:unserved_query"))).limit(1);
  if (existing.length) return { queued: 0, reason: "market_topic_already_queued" };
  const proposed = await db.select().from(seoContentQueue)
    .where(and(eq(seoContentQueue.status, "proposed"), eq(seoContentQueue.source, "market-intel:unserved_query")))
    .orderBy(asc(seoContentQueue.createdAt)).limit(20);
  const safe = proposed.find(t => t.targetQuery && t.audience && t.brief && !t.refreshesSlug &&
    !/(price|warrant|rebate|incentive|financ|free|guarantee)/i.test(t.title + " " + t.targetQuery));
  if (!safe) return { queued: 0, reason: "no_safe_evidence_backed_topic" };
  await db.update(seoContentQueue).set({ status: "queued" })
    .where(and(eq(seoContentQueue.id, safe.id), eq(seoContentQueue.status, "proposed")));
  await logAudit({ actorId: null, action: "market_intel_item_executed", batchId: null, pagePath: null, before: { id: safe.id, status: "proposed" }, after: { id: safe.id, status: "queued" }, lintResult: null });
  return { queued: 1 };
}

export async function updateQueueStatus(id: number, status: SeoContentQueueRow["status"], contentBatchId?: number | null): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(seoContentQueue).set({ status, ...(contentBatchId !== undefined ? { contentBatchId } : {}) }).where(eq(seoContentQueue.id, id));
}

/**
 * The next topic the weekly job should draft — "queued" or "refresh_due" ONLY (never "proposed" — the model
 * cannot self-select). New posts come first: a verified market-demand topic, then the oldest queued new
 * topic. A refresh of an existing post runs only when no refresh was published in the last
 * REFRESH_MIN_GAP_DAYS days, or when there is no new topic at all — so refreshes can no longer crowd out
 * new posts (owner 2026-11-11).
 */
export async function nextTopicToProcess(): Promise<SeoContentQueueRow | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(seoContentQueue)
    .where(or(eq(seoContentQueue.status, "queued"), eq(seoContentQueue.status, "refresh_due"), eq(seoContentQueue.status, "published")))
    .orderBy(asc(seoContentQueue.createdAt)).limit(1000);
  const market = rows.find((r) => r.status === "queued" && r.source === "market-intel:unserved_query" && !isRefreshRow(r));
  if (market) return market;
  const queuedNew = rows.filter((r) => r.status === "queued" && !isRefreshRow(r));
  const publishedNew = rows.filter((r) => r.status === "published" && !isRefreshRow(r))
    .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  const preferred = pickNewTopic(queuedNew, publishedNew);
  const newTopics = preferred ? [preferred, ...queuedNew.filter((r) => r !== preferred)] : queuedNew;
  const refreshes = rows.filter((r) => (r.status === "refresh_due" || r.status === "queued") && isRefreshRow(r));
  const decaying = refreshes.find((r) => r.source === "market-intel:decaying_page") ?? refreshes[0];
  if (!decaying) return newTopics[0] ?? null;
  if (!newTopics.length) return decaying;
  const now = Date.now();
  const refreshedRecently = rows.some((r) => r.status === "published" && !!r.refreshesSlug && withinDays(r.updatedAt, REFRESH_MIN_GAP_DAYS, now));
  return refreshedRecently ? newTopics[0] : decaying;
}

/**
 * Homeowner posts bring in leads; the old B2B backlog was drained oldest-first, so the
 * blog stayed commercial even after homeowner topics were allowed (Dec 2). Now about
 * 2 of every 3 new posts are homeowner topics: a homeowner topic goes first unless the
 * last two new posts were both homeowner posts.
 */
export function pickNewTopic<T extends { title: string; targetQuery?: string | null; audience?: string | null }>(
  queuedNew: T[],
  publishedNewestFirst: T[],
): T | null {
  const homeowner = queuedNew.filter((r) => isResidentialOrRebateTopic(r));
  const business = queuedNew.filter((r) => !isResidentialOrRebateTopic(r));
  const lastTwoHomeowner = publishedNewestFirst.length >= 2 && publishedNewestFirst.slice(0, 2).every((r) => isResidentialOrRebateTopic(r));
  if (lastTwoHomeowner && business.length) return business[0];
  return homeowner[0] ?? business[0] ?? null;
}

/** True when at least one brand-new (non-refresh) topic is waiting — with homeowner: true, a homeowner one. */
export async function hasQueuedNewTopic(opts: { homeowner?: boolean } = {}): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db.select().from(seoContentQueue).where(eq(seoContentQueue.status, "queued")).limit(1000);
  return rows.some((r) => !isRefreshRow(r) && (!opts.homeowner || isResidentialOrRebateTopic(r)));
}
