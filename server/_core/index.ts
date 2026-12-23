import { startContactNameBackfill } from "../services/backfillContactNames";
import { startGmailCrmScheduler } from "../services/gmailCrm";
import { startEmailAssistantScheduler } from "../services/emailAssistant";
import { startThumbtackLeadScheduler } from "../services/thumbtackLeads";
import { startTeamHubZipScheduler } from "../services/teamHubZips";
import { startQuietLeadFollowupScheduler } from "../services/growth/quietLeadFollowup";
import { start30DayCadenceScheduler } from "../services/crm30DaySync";
import { startVerifiedProspectPhoneBackfill } from "../services/backfillVerifiedProspectPhones";
import { startVerifiedSocialBackfill } from "../services/contactProfile/store";
import { startScheduledSocialPostWorker } from "../services/social/scheduledPostWorker";
import { startCommentReplier } from "../services/social/commentReplier";
import { startMessageReplier } from "../services/social/messageReplier";
import { startGbpReviewReplier } from "../services/gbp/reviewReplier";
import { startSmsAutoReplySweep } from "../services/smsAutoReply";
import { startEmailToSms } from "../services/emailToSms";
import { getDb as getDbForSweep } from "../db";
import { startLushaConnectionProbe } from "../services/lushaCredentialProbe";
import { startAutomaticContactEnrichment } from "../services/automaticContactEnrichment";
import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { registerSeoRoutes } from "../seo";
import { startScheduledSmsProcessor } from "../services/scheduledSms";
import { startSalesDocPoller } from "../services/salesDocPoller";
import { startDueReminderSweep } from "../services/dueReminderSweep";
import { registerClickToCallRoutes } from "../services/clickToCall";
import { registerTeamHubStatsRoute } from "../services/teamHubStats";
import { registerTeamHubAnswerRoute } from "../services/teamHubAnswer";
import { registerTeamHubBookingRoute } from "../services/teamHubBooking";
import { registerTeamHubFollowupRoute } from "../services/teamHubFollowup";
import { registerTeamHubSocialRoutes } from "../services/teamHubSocial";
import { registerTeamHubMailRoutes } from "../services/teamHubMail";
import { registerTeamHubProspectImportRoutes } from "../services/teamHubProspectImport";
import { registerTeamHubInviteRoute } from "../services/teamHubInvite";
import { registerTeamHubDeveloperOutreachRoutes } from "../services/teamHubDeveloperOutreach";
import { startDeveloperOutreach } from "../services/developerOutreach";
import { startJessicaReview } from "../services/jessicaReview";
import { startOutreachSafety } from "../services/outreachSafety";
import { startDailyLeadSummary } from "../services/dailyLeadSummary";
import { startWeeklyCallerCheck } from "../services/weeklyCallerCheck";
import { startFiledProjectFeed } from "../services/filedProjects";
import { runInboundPromptSync } from "../integrations/vapiPromptSync";
import { startCallQcSweep } from "../services/callQc";
import { registerSmsWebhookRoutes, assertWebhookSecurityOrExit } from "../services/smsWebhook";
import { registerHvacHomeownerImportRoute } from "../services/hvacHomeownerImportRoute";
import { registerHomeownerUnsubscribeRoute, startHomeownerEmailLane } from "../services/homeownerEmailLane";
import { attachBodyParsers } from "./bodyParser";
import { registerMetaLeadWebhookRoutes } from "../services/metaLeadWebhook";
import { registerVapiToolRoutes } from "../services/vapiSendForm";
import { registerQuickbooksRoutes } from "../integrations/accounting/routes";
import { registerGoogleCalendarRoutes } from "../integrations/google/routes";
import { registerPublicGbpRoutes } from "../services/gbp/publicRoutes";
import { registerDedicatedGbpRoutes } from "../integrations/gbpDedicatedRoutes";
import { registerSeoSyncRoutes, startSeoSyncScheduler } from "../services/seo/routes";
import { registerActionLinkRoutes } from "../services/seo/actionLinkRoutes";
import { startNightlyDraftScheduler } from "../services/seo/nightlyDraftJob";
import { startWeeklyContentScheduler } from "../services/seo/contentPipeline";
import { startAutoMergeScheduler } from "../services/seo/autoMerge";
import { seedContentQueue } from "../services/seo/contentQueue";
import { startStaleOptimizingSweep } from "../services/seo/draftManagement";
import { startMarketIntelScheduler } from "../services/seo/intel/job";
import { registerGa4SyncRoutes, startGa4SyncScheduler } from "../services/ga4/routes";
import { registerGbpSyncRoutes, startGbpSyncScheduler } from "../services/gbp/routes";
import { registerVapiRecapRoute } from "../integrations/vapiRecapRoute";
import { registerVapiForwardRoute } from "../integrations/vapiForwardRoute";
import { registerTelnyxVoiceRoutes } from "../integrations/telnyxVoiceRoute";
import { registerServiceBookingRoute } from "../integrations/serviceBookingRoute";
import { registerVapiToolsRoute } from "../integrations/vapiToolsRoute";
import { startProspectWorkflow } from "../services/prospectWorkflow";
import { startGrowthCadencePoller } from "../services/growth/cadenceEngine";
import { startReviewEnginePoller } from "../services/growth/reviewEngine";
import { startImportReleaseSweep } from "../services/growth/contactImport";
import { registerSocialActionRoutes } from "../services/social/vetoRoutes";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  // Fail-fast in production if webhook signature verification is not configured.
  assertWebhookSecurityOrExit();

  const app = express();
  const server = createServer(app);
  // Body parsers + raw-body capture for webhook signature verification.
  attachBodyParsers(app);
  // SEO: dynamic sitemap.xml (must be before static file serving)
  registerSeoRoutes(app);
  // OAuth callback under /api/oauth/callback
  registerOAuthRoutes(app);
  // SMS reply webhook — Telnyx inbound (active) + legacy TextBelt format fallback
  registerSmsWebhookRoutes(app);
  registerClickToCallRoutes(app);
  registerTeamHubStatsRoute(app);
  registerTeamHubAnswerRoute(app);
  registerTeamHubBookingRoute(app);
  registerTeamHubFollowupRoute(app);
  registerTeamHubSocialRoutes(app);
  registerTeamHubMailRoutes(app);
  registerTeamHubProspectImportRoutes(app);
  registerTeamHubInviteRoute(app);
  registerTeamHubDeveloperOutreachRoutes(app);
  // Temporary token-gated, outbound-disabled purchased-homeowner import.
  registerHvacHomeownerImportRoute(app);
  // Public, token-verified unsubscribe for the homeowner email campaign (link + one-click POST).
  registerHomeownerUnsubscribeRoute(app);
  // Meta Lead Gen webhook (Instant Form submissions)
  registerMetaLeadWebhookRoutes(app);
  // Vapi tool webhook — Jessica's sendForm (Mechanical booking link via Telnyx).
  // Authenticated by VAPI_TOOL_SECRET; separate from the tRPC vapiTools webhook.
  registerVapiToolRoutes(app);
  // QuickBooks OAuth callback (/api/integrations/quickbooks/callback)
  registerQuickbooksRoutes(app);
  // Google Calendar OAuth callback (/api/integrations/google-calendar/callback)
  registerGoogleCalendarRoutes(app);
  registerPublicGbpRoutes(app);
  registerDedicatedGbpRoutes(app);
  // SEO Intelligence — Search Console sync (POST /api/seo/sync)
  registerSeoSyncRoutes(app);
  // SEO autopublish — unauthenticated veto link (GET/POST /api/seo/action)
  registerActionLinkRoutes(app);
  // Social Lane — unauthenticated veto/revert links (GET/POST /api/social/veto, /api/social/revert)
  registerSocialActionRoutes(app);
  // GA4 Analytics — Analytics Data API sync (POST /api/analytics/ga4/sync)
  registerGa4SyncRoutes(app);
  // Local SEO — Google Business Profile sync (POST /api/gbp/sync)
  registerGbpSyncRoutes(app);
  // Vapi (Jessica) end-of-call recap — persist to Mechanical CRM + notify (POST /api/vapi/call-recap)
  registerVapiRecapRoute(app);
  // Owner decision Nov 29: public call lines ring the owner's cell directly (POST /api/vapi/forward-owner)
  registerVapiForwardRoute(app);
  // (551) 600-7027 calls via a Telnyx TeXML app: ring Ana, missed → text + Jessica callback.
  registerTelnyxVoiceRoutes(app);
  // Website chat service-call payments — Stripe card checkout or Zelle/Venmo instructions (POST /api/service-booking)
  registerServiceBookingRoute(app);
  // Vapi function tools (getCallerInfo/bookHVAC/rescheduleHVAC/sendReferralLink) — Vapi-shaped REST adapter over the vapiTools dispatcher (POST /api/vapi/tools)
  registerVapiToolsRoute(app);
  // API responses (incl. auth.me and every session-scoped read) must never be
  // cached or restored from the back button / bfcache — always re-fetched and
  // re-authorized. Applied before the tRPC handler so it covers all responses.
  app.use("/api/trpc", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    next();
  });
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    // Codespaces/standby safety: run the app UI and API against an isolated
    // development database, but never start a second automated sender or any
    // background side-effect pollers while in independent-development mode.
    if (process.env.STANDBY_DISABLE_AUTOMATION === "true") {
      console.warn("[STANDBY] All background automation/schedulers are disabled");
      return;
    }
    // Start background SMS scheduler (checks every 5 min for due sends)
    startScheduledSmsProcessor();
    // Start QuickBooks sales-document poller (incremental sync + follow-up dispatch)
    startSalesDocPoller();
    // Hourly sweep: task due dates + bid deadlines -> bell + email reminders
    startDueReminderSweep();
    // Start daily Search Console → cache sync for SEO Intelligence
    startSeoSyncScheduler();
    startGmailCrmScheduler();
    startEmailAssistantScheduler();
    startThumbtackLeadScheduler();
    // Callers' lists: ZIP of each assigned contact -> hub marks out-of-area (25 mi of 07105).
    startTeamHubZipScheduler();
    // Leads who replied and then went quiet: text at 24 h, Jessica call at 72 h.
    startQuietLeadFollowupScheduler();
    start30DayCadenceScheduler();
    startVerifiedProspectPhoneBackfill();
    startVerifiedSocialBackfill();
    startScheduledSocialPostWorker();
    startCommentReplier();
    startMessageReplier();
    startGbpReviewReplier();
    void getDbForSweep().then((db) => { if (db) startSmsAutoReplySweep(db); });
    // Replies to text-lead emails (sales+text-<phone>@) go out as texts.
    void getDbForSweep().then((db) => { if (db) startEmailToSms(db); });
    startLushaConnectionProbe();
    startAutomaticContactEnrichment();
    startContactNameBackfill();
    // Start daily GA4 Analytics Data API → cache sync for Marketing Analytics
    startGa4SyncScheduler();
    // Start daily Business Profile → cache sync for Local SEO
    startGbpSyncScheduler();
    // SEO autopublish (docs/seo-automation-addendum-autopublish.md) — all
    // gated off by default via their own env flags; seeding the content queue
    // is always safe (idempotent, by-title check).
    seedContentQueue().catch((err) => console.error("[SEO] content queue seed failed:", err));
    startNightlyDraftScheduler();
    startWeeklyContentScheduler();
    startAutoMergeScheduler();
    // Recovery sweep: a page can't be permanently stuck showing "optimizing"
    // in SEO Opportunities — anything past 30min gets kicked back to
    // needs_review (content preserved) with an audit row.
    startStaleOptimizingSweep();
    // Growth system (docs/growth-system-spec.md) — speed-to-lead's day-0 SMS
    // dispatches inline at enrollment; this poller carries every later cadence
    // step (day-0 call, day-1/3/7/14) plus the review engine + §7 import release.
    startGrowthCadencePoller();
    startProspectWorkflow();
    // Purchased-homeowner email lane — inert until HOMEOWNER_EMAIL_ENABLED + postal address are set.
    startHomeownerEmailLane();
    startReviewEnginePoller();
    startImportReleaseSweep();
    // Daily Market Intelligence Report (docs/market-intel-spec.md) — gated
    // off by default via SEO_INTEL_ENABLED.
    startMarketIntelScheduler();
    // Per-call QC (transcribe + score recorded rep calls) — gated by CALL_QC_ENABLED, needs migration 0085.
    startCallQcSweep();
    // Developer HVAC bid outreach from sales@ (intro → day 5 → day 12) — gated by DEVELOPER_OUTREACH_ENABLED.
    startDeveloperOutreach();
    // Jessica (Vapi) call grading + weekday 6 PM report — gated by JESSICA_REVIEW_ENABLED.
    startJessicaReview();
    // Email safety switch: too many bounces/blocks pauses cold outreach and tells Ana (on by default).
    startOutreachSafety();
    // 6:30 PM ET daily new-lead summary (on by default; DAILY_LEAD_SUMMARY_ENABLED=false).
    startDailyLeadSummary();
    // Friday 4 PM ET caller check from Team Hub data (on by default; WEEKLY_CALLER_CHECK_ENABLED=false).
    startWeeklyCallerCheck();
    // Every other Monday: planning/zoning filings -> developer contacts -> project intros (FILED_PROJECTS_ENABLED=false).
    startFiledProjectFeed();
    // Jessica inbound prompt -> Vapi, once per prompt version (JESSICA_PROMPT_SYNC_ENABLED=true).
    setTimeout(() => void runInboundPromptSync().catch(e => console.warn("[vapi-prompt-sync]", (e as Error).message)), 60_000).unref?.();
  });
}

startServer().catch(console.error);
