/**
 * Developer outreach admin routes (header x-hub-secret: TEAM_HUB_SECRET).
 *
 *   POST /api/team-hub/developer-outreach/import   { rows: DevImportRow[], dryRun?: boolean }
 *        Adds contacts to the queue. Rows with step >= 1 + introAt are carry-overs that were
 *        already emailed by hand; the server finds their thread and sends the next step.
 *   GET  /api/team-hub/developer-outreach/status    counts by state + today's activity
 *   GET  /api/team-hub/developer-outreach/export    CSV of every contact and status (lead sheet sync)
 *
 *   POST /api/team-hub/jessica-review/run           { days?: 1-7 } grade + email Jessica's report now
 *
 * Auth: x-hub-secret = TEAM_HUB_SECRET or CRM_AUTOMATION_KEY.
 * The contact list is never committed to this public repository; it is posted here instead.
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { sendJessicaReportNow } from "./jessicaReview";
import { createDevStore, easternDayStart, ensureDeveloperTables, importDeveloperContacts, developerOutreachEnabled, type DevImportRow } from "./developerOutreach";

/**
 * TEAM_HUB_SECRET, or CRM_AUTOMATION_KEY: a separate key only for these automation routes
 * (owner, Dec 23, 2026: "Add separate key"). It can't reach any other team-hub route.
 */
function secretOk(req: Request): boolean {
  const got = String(req.headers["x-hub-secret"] ?? "");
  return [process.env.TEAM_HUB_SECRET, process.env.CRM_AUTOMATION_KEY].some(v => {
    const want = v?.trim();
    if (!want || want.length < 24 || got.length !== want.length) return false;
    return timingSafeEqual(Buffer.from(got), Buffer.from(want));
  });
}

const csv = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function registerTeamHubDeveloperOutreachRoutes(app: Express) {
  app.post("/api/team-hub/developer-outreach/import", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(403).json({ error: "forbidden" });
    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as DevImportRow[]) : null;
    if (!rows || rows.length > 2000) return res.status(400).json({ error: "rows[] (max 2000) required" });
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "database unavailable" });
      await ensureDeveloperTables(db);
      const out = await importDeveloperContacts(createDevStore(db), rows, req.body?.dryRun === true);
      return res.json({ ok: true, dryRun: req.body?.dryRun === true, ...out });
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message.slice(0, 200) });
    }
  });

  app.get("/api/team-hub/developer-outreach/status", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(403).json({ error: "forbidden" });
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "database unavailable" });
      await ensureDeveloperTables(db);
      const store = createDevStore(db);
      const now = new Date();
      const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);
      const recent = rowsOf(await db.execute(sql`SELECT email, kind, detail, createdAt FROM developerOutreachEvents ORDER BY id DESC LIMIT 50`));
      const runs = rowsOf(await db.execute(sql`SELECT runKey, startedAt, summary FROM developerOutreachRuns ORDER BY startedAt DESC LIMIT 10`));
      return res.json({ enabled: developerOutreachEnabled(), counts: await store.counts(),
        today: await store.dayEvents(easternDayStart(now)), recent, runs });
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message.slice(0, 200) });
    }
  });

  // POST /api/team-hub/jessica-review/run  { days?: 1-7 } — grade and email Jessica's report now.
  app.post("/api/team-hub/jessica-review/run", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(403).json({ error: "forbidden" });
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "database unavailable" });
      return res.json(await sendJessicaReportNow(db, Number(req.body?.days ?? 1) || 1));
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message.slice(0, 200) });
    }
  });

  app.get("/api/team-hub/developer-outreach/export", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(403).json({ error: "forbidden" });
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "database unavailable" });
      await ensureDeveloperTables(db);
      const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);
      const rows = rowsOf(await db.execute(sql`SELECT email, name, title, company, county, priority, kind, project, state, step,
        introAt, lastSentAt, nextDueAt, pausedUntil, note, lastError FROM developerOutreach ORDER BY id`));
      const cols = ["email", "name", "title", "company", "county", "priority", "kind", "project", "state", "step",
        "introAt", "lastSentAt", "nextDueAt", "pausedUntil", "note", "lastError"];
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      return res.send([cols.join(","), ...rows.map(r => cols.map(c => csv(r[c])).join(","))].join("\n"));
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message.slice(0, 200) });
    }
  });
}
