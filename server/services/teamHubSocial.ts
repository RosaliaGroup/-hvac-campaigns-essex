/**
 * Schedule owner-approved Facebook posts from outside the CRM UI.
 * POST /api/team-hub/social/schedule   header x-hub-secret: TEAM_HUB_SECRET
 * body: { posts: [{ content, imageUrl, scheduledAt }] }
 * GET  /api/team-hub/social/scheduled  (same header) — upcoming scheduled posts.
 *
 * Rows go into socialPosts as status "scheduled"; the existing scheduled-post
 * worker publishes them when due (and cross-posts photos to Instagram when
 * SOCIAL_CROSSPOST_INSTAGRAM=true). Images must be on our own site.
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { and, eq, gte } from "drizzle-orm";
import { socialPosts, growthCadences, growthCadenceTasks, smsInboxMessages } from "../../drizzle/schema";
import { desc, inArray } from "drizzle-orm";
import { isVapiOutboundConfigured } from "./growth/outboundCall";
import { startEpisodeJob, getEpisodeJob } from "./podcast/episodeScript";
import express from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";

// The podcast GitHub Action proves itself with GitHub's OIDC token (no stored secret).
const GH_JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));
export const PODCAST_OIDC_AUDIENCE = "mechanicalenterprise-podcast";
async function podcastAuthOk(req: Request): Promise<boolean> {
  if (secretOk(req)) return true;
  const token = (req.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, GH_JWKS, { issuer: "https://token.actions.githubusercontent.com", audience: PODCAST_OIDC_AUDIENCE });
    return payload.repository === "RosaliaGroup/-hvac-campaigns-essex" && payload.ref === "refs/heads/main"
      && String(payload.job_workflow_ref ?? payload.workflow_ref ?? "").includes(".github/workflows/podcast-daily.yml");
  } catch {
    return false;
  }
}
import { growthSmsEnabled, growthCallsEnabled } from "./growth/cadenceEngine";
import { getDb } from "../db";
import { socialRuleViolation } from "./social/instagram";

function secretOk(req: Request): boolean {
  const want = process.env.TEAM_HUB_SECRET?.trim();
  const got = String(req.headers["x-hub-secret"] ?? "");
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export function registerTeamHubSocialRoutes(app: Express) {
  app.post("/api/team-hub/social/schedule", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const posts = Array.isArray(req.body?.posts) ? req.body.posts.slice(0, 20) : [];
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    const out: Array<Record<string, unknown>> = [];
    for (const p of posts) {
      const content = String(p?.content ?? "").trim();
      const imageUrl = String(p?.imageUrl ?? "").trim();
      const when = new Date(String(p?.scheduledAt ?? ""));
      if (!content || content.length > 5000) { out.push({ error: "bad content" }); continue; }
      if (!/^https:\/\/mechanicalenterprise\.com\/[\w./-]+\.(jpe?g|png)$/i.test(imageUrl)) { out.push({ error: "image must be a .jpg/.png on mechanicalenterprise.com" }); continue; }
      if (isNaN(when.getTime()) || when.getTime() < Date.now() + 10 * 60_000) { out.push({ error: "scheduledAt must be at least 10 minutes ahead" }); continue; }
      const violation = socialRuleViolation(content);
      if (violation) { out.push({ error: `content rule: ${violation}` }); continue; }
      const [dup] = await db.select({ id: socialPosts.id }).from(socialPosts)
        .where(and(eq(socialPosts.platform, "facebook"), eq(socialPosts.content, content))).limit(1);
      if (dup) { out.push({ skipped: "already scheduled", id: dup.id }); continue; }
      await db.insert(socialPosts).values({
        platform: "facebook", content, contentType: "owner_approved", scheduledAt: when,
        mediaUrls: JSON.stringify([imageUrl]), status: "scheduled",
      });
      out.push({ scheduled: when.toISOString() });
    }
    return res.json({ ok: true, results: out });
  });

  const PODCAST_FN = "https://luznebxgkqglxtkpyksb.supabase.co/functions/v1/podcast";
  // ── Podcast ("The Comfort Report"). The GitHub Action starts today's script, polls, then makes the audio.
  app.post("/api/team-hub/podcast/script", async (req: Request, res: Response) => {
    if (!(await podcastAuthOk(req))) return res.status(401).json({ error: "unauthorized" });
    const date = String(req.body?.date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "date YYYY-MM-DD required" });
    return res.json(startEpisodeJob(date, req.body?.force === true));
  });
  app.get("/api/team-hub/podcast/script", async (req: Request, res: Response) => {
    if (!(await podcastAuthOk(req))) return res.status(401).json({ error: "unauthorized" });
    const job = getEpisodeJob(String(req.query.date ?? ""));
    if (!job) return res.status(404).json({ status: "missing" });
    return res.json(job);
  });
  // The Action uploads the finished mp3 here; we pass it to the Supabase function with the hub secret.
  app.post("/api/team-hub/podcast/upload", express.raw({ type: "audio/mpeg", limit: "40mb" }), async (req: Request, res: Response) => {
    if (!(await podcastAuthOk(req))) return res.status(401).json({ error: "unauthorized" });
    const meta = String(req.get("x-episode-meta") ?? "");
    if (!Buffer.isBuffer(req.body) || !req.body.length || !meta) return res.status(400).json({ error: "audio body and x-episode-meta required" });
    const form = new FormData();
    form.append("audio", new Blob([new Uint8Array(req.body)], { type: "audio/mpeg" }), "episode.mp3");
    form.append("meta", Buffer.from(meta, "base64").toString("utf8"));
    const r = await fetch(`${PODCAST_FN}/publish`, { method: "POST", headers: { "x-hub-secret": process.env.TEAM_HUB_SECRET?.trim() ?? "" }, body: form });
    const text = await r.text();
    console.log(`[Podcast] upload → ${r.status} ${text.slice(0, 200)}`);
    return res.status(r.status).type("application/json").send(text);
  });

  // Public: podcast feed + episode list on our own domain (stored in the Supabase "podcast" function).
  // The public site sends only /api/* to this server, so the feed lives at /api/podcast/feed.xml.
  app.get(["/podcast/feed.xml", "/api/podcast/feed.xml"], async (_req: Request, res: Response) => {
    try {
      const r = await fetch(`${PODCAST_FN}/feed`);
      res.status(r.status).type("application/rss+xml; charset=utf-8").set("Cache-Control", "public, max-age=600").send(await r.text());
    } catch {
      res.status(502).send("feed unavailable");
    }
  });
  app.get("/api/podcast/episodes", async (_req: Request, res: Response) => {
    try {
      const r = await fetch(`${PODCAST_FN}/episodes`);
      res.status(r.status).type("application/json").set("Cache-Control", "public, max-age=300").send(await r.text());
    } catch {
      res.status(502).json([]);
    }
  });

  /** Last texts with one number (monitoring the auto-reply). ?last4=8409 */
  app.get("/api/team-hub/sms/thread", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    const last4 = String(req.query.last4 ?? "").replace(/\D/g, "").slice(-4);
    if (last4.length !== 4) return res.status(400).json({ error: "last4 required" });
    const rows = await db.select({ phone: smsInboxMessages.phone, direction: smsInboxMessages.direction, message: smsInboxMessages.message, sentByName: smsInboxMessages.sentByName, isOptOut: smsInboxMessages.isOptOut, createdAt: smsInboxMessages.createdAt })
      .from(smsInboxMessages).orderBy(desc(smsInboxMessages.createdAt)).limit(400);
    return res.json(rows.filter((r) => (r.phone ?? "").replace(/\D/g, "").endsWith(last4)).slice(0, 12).map((r) => ({ ...r, phone: `…${last4}` })));
  });

  /** Speed-to-lead health: switches + the latest cadences with their steps (phones masked). */
  app.get("/api/team-hub/growth/status", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    const cadences = await db.select().from(growthCadences).orderBy(desc(growthCadences.createdAt)).limit(15);
    const tasks = cadences.length
      ? await db.select().from(growthCadenceTasks).where(inArray(growthCadenceTasks.cadenceId, cadences.map((c) => c.id)))
      : [];
    const tail = (v?: string) => (v ? `…${v.trim().slice(-6)}` : null);
    return res.json({
      smsEnabled: growthSmsEnabled(),
      callsEnabled: growthCallsEnabled(),
      callsConfigured: isVapiOutboundConfigured(),
      outboundAssistant: tail(process.env.VAPI_OUTBOUND_ASSISTANT_ID),
      outboundPhoneNumber: tail(process.env.VAPI_PHONE_NUMBER_ID),
      metaConsentForms: (process.env.META_CONSENT_FORM_IDS ?? "").split(",").filter(Boolean).length,
      cadences: cadences.map((c) => ({
        id: c.id, lead: `${c.leadTable}#${c.leadId}`, firstName: c.firstName, phone: c.contactPhone ? `…${c.contactPhone.slice(-4)}` : null,
        hasEmail: !!c.contactEmail, need: c.need, consent: c.consentStatus, campaign: c.campaignType, status: c.status,
        stoppedReason: c.stoppedReason, createdAt: c.createdAt,
        steps: tasks.filter((t) => t.cadenceId === c.id).map((t) => ({ day: t.step, channel: t.channel, status: t.status, dueAt: t.dueAt, dispatchedAt: t.dispatchedAt, error: t.lastError })),
      })),
    });
  });

  app.get("/api/team-hub/social/scheduled", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    const rows = await db.select({ id: socialPosts.id, platform: socialPosts.platform, status: socialPosts.status, scheduledAt: socialPosts.scheduledAt, content: socialPosts.content, mediaUrls: socialPosts.mediaUrls })
      .from(socialPosts).where(gte(socialPosts.scheduledAt, new Date(Date.now() - 86400_000))).limit(100);
    return res.json({ posts: rows.map((r) => ({ ...r, content: String(r.content).slice(0, 80) })) });
  });
}
