/**
 * Owner-approved bulk prospect import into the CRM outreach queue (owner, Dec 6 2026:
 * "find more, need 1000" — developers, general contractors and property owners/managers,
 * NJ only, loaded into CRM outreach so the hourly sender paces them with its usual
 * follow-ups, opt-outs and bounce handling).
 *
 * POST /api/team-hub/prospects/import   header x-hub-secret: TEAM_HUB_SECRET
 * body: { prospects: [{ name, title, company, email, verificationUrl, evidence, audience, phone? }] }
 *   audience: "construction" (developers / GCs → bid, value engineering, equipment buyout)
 *             "property"     (owners / managers → the standard service-partner introduction)
 * GET  /api/team-hub/prospects/import/status (same header) — queue counts by state.
 *
 * This endpoint NEVER sends email. It only adds rows in state "queued"; the existing hourly
 * workflow sends them on weekdays inside its caps and runs every gate again before sending.
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { prospectWorkflowQueue as queue } from "../../drizzle/schema";
import { getDb } from "../db";
import { introduction } from "../../shared/prospectWorkflow";
import {
  isDirectBusinessEmail, isExcludedProspect, isOutsideServiceArea, isPublicBidEntity, isVerifiedProspect,
} from "./outreachProspectRules";
import { ensureProspectTables, resolveDefaultOwner } from "./prospectWorkflow";
import { isOutreachSuppressed } from "./outreachSuppression";

export const IMPORT_MAX_PER_CALL = 200;

function secretOk(req: Request): boolean {
  const want = process.env.TEAM_HUB_SECRET?.trim();
  const got = String(req.headers["x-hub-secret"] ?? "");
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** Intro for developers and general contractors. No license number (owner, Dec 5 2026). */
export function constructionIntroduction(p: { name: string; company: string }): string {
  return `Hi ${p.name.trim().split(/\s+/)[0]},\n\nI’m Ana, President of Mechanical Enterprise, a Newark-based, minority-owned (WMBE-certified) HVAC contractor, NJ Master HVACR licensed. I’m reaching out to ${p.company} about your upcoming New Jersey projects.\n\nWhen a project moves forward, we’d like to help with:\n• HVAC bid – competitive pricing on the mechanical scope\n• Value engineering – we review the design early and suggest equipment/system options that lower cost without hurting performance\n• Equipment buyout – we can price and buy major equipment directly so you lock in cost and lead times\n\nIf you’re not the right person, could you pass this to whoever handles mechanical bidding? Could we set up a short call, or should I send our capability statement?\n\nAna Haynes\nPresident | Mechanical Enterprise LLC\nsales@mechanicalenterprise.com | 862-419-1763\nCertified SBE | SEBD | WMBE\nIf you prefer no further outreach, reply and I’ll remove you from our list.`;
}

export type ImportInput = {
  name?: unknown; title?: unknown; company?: unknown; email?: unknown;
  verificationUrl?: unknown; evidence?: unknown; audience?: unknown; phone?: unknown;
};
export type CleanProspect = {
  name: string; title: string; company: string; email: string; verificationUrl: string;
  evidence: string; audience: "construction" | "property"; phone?: string;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim() : "").slice(0, max);
export const companyKey = (c: string) => c.toLowerCase().replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(llc|inc|corp|co|company|group|the|ltd|lp)\b/g, " ").replace(/\s+/g, " ").trim();

/** Validate one row with the same rules the CRM uses for its own research. Free, no DB. */
export function cleanProspect(p: ImportInput): { ok: CleanProspect } | { reason: string } {
  const c: CleanProspect = {
    name: str(p.name, 255), title: str(p.title, 255), company: str(p.company, 255),
    email: str(p.email, 320).toLowerCase(), verificationUrl: str(p.verificationUrl, 2000),
    evidence: str(p.evidence, 2000), audience: p.audience === "construction" ? "construction" : "property",
  };
  const digits = str(p.phone, 40).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (digits.length === 10) c.phone = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (p.audience !== "construction" && p.audience !== "property") return { reason: "audience must be construction or property" };
  if (c.name.split(/\s+/).length < 2 || !c.title || !c.company) return { reason: "incomplete identity" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) || !isDirectBusinessEmail(c.email)) return { reason: "no direct business email" };
  if (!/^https:\/\//.test(c.verificationUrl)) return { reason: "verificationUrl must be https" };
  if (!c.evidence.toLowerCase().includes(c.email)) return { reason: "evidence must contain the email" };
  if (isPublicBidEntity(c)) return { reason: "public body or school" };
  if (isExcludedProspect(c)) return { reason: "excluded" };
  if (isOutsideServiceArea(c)) return { reason: "outside NJ" };
  if (!isVerifiedProspect(c)) return { reason: "not verified" };
  return { ok: c };
}

export function registerTeamHubProspectImportRoutes(app: Express) {
  app.post("/api/team-hub/prospects/import", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const rows: ImportInput[] = Array.isArray(req.body?.prospects) ? req.body.prospects.slice(0, IMPORT_MAX_PER_CALL) : [];
    if (!rows.length) return res.status(400).json({ error: "prospects[] required" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    await ensureProspectTables(db);
    const ownerId = await resolveDefaultOwner(db);
    if (!ownerId) return res.status(503).json({ error: "No active owner for follow-ups" });
    // One person per company across the whole queue, as the CRM's own research does.
    const known = await db.select({ company: queue.company }).from(queue);
    const companies = new Set(known.map(k => companyKey(k.company)));
    const out = { added: 0, skipped: {} as Record<string, number>, addedEmails: [] as string[] };
    const skip = (r: string) => { out.skipped[r] = (out.skipped[r] ?? 0) + 1; };
    for (const raw of rows) {
      const r = cleanProspect(raw);
      if (!("ok" in r)) { skip(r.reason); continue; }
      const p = r.ok;
      const key = companyKey(p.company);
      if (key && companies.has(key)) { skip("company already in outreach"); continue; }
      if (await isOutreachSuppressed(db, p.email)) { skip("suppressed"); continue; }
      const body = p.audience === "construction" ? constructionIntroduction(p) : introduction(p);
      const ins = await db.insert(queue).values({
        email: p.email, name: p.name, title: p.title, company: p.company,
        verificationUrl: p.verificationUrl, evidence: p.evidence, emailBody: body,
        ownerId, state: "queued", nextTouchAt: new Date(), smsState: "consent_required",
        ...(p.phone ? { phone: p.phone } : {}),
      }).onDuplicateKeyUpdate({ set: { email: sql`${queue.email}` } });
      if (Number((ins as any)?.[0]?.affectedRows ?? 0) === 1) {
        out.added++; out.addedEmails.push(p.email); if (key) companies.add(key);
      } else skip("email already in outreach");
    }
    console.info("[prospect-import]", JSON.stringify({ received: rows.length, added: out.added, skipped: out.skipped }));
    return res.json({ ok: true, received: rows.length, ...out });
  });

  app.get("/api/team-hub/prospects/import/status", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    const rows = await db.select({ state: queue.state, n: sql<number>`COUNT(*)` }).from(queue).groupBy(queue.state);
    return res.json({ ok: true, byState: Object.fromEntries(rows.map(r => [r.state, Number(r.n)])) });
  });
}
