import { COOKIE_NAME } from "@shared/const";
import { salesScopeFor } from "./services/salesScope";
import { callsRouter } from "./routers/calls";
import { teamHubRouter } from "./routers/teamHub";
import { isSalesUser, redactLeadCaptureForSales } from "@shared/salesAccess";
import { LEAD_STAGE_ENUM, buildLeadCapturePatch, deriveContactRelationship } from "@shared/leadPipeline";
import { extractAttribution } from "@shared/attribution";
import { TCPA_FORM_VERSION } from "@shared/leadFormVersion";
import type { ConsentStatus } from "@shared/growthConsent";
import { getSessionCookieOptions } from "./_core/cookies";
import { logAuthEventFromReq } from "./_core/authLog";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, adminProcedure, router, mergeRouters } from "./_core/trpc";
import { enforceRateLimit, getClientIp, HOUR_MS, publicWriteIpRule } from "./_core/rateLimit";
import { evaluateSpam } from "@shared/spamGuard";
import { verifyTurnstile, isTurnstileEnforced } from "./_core/turnstile";
import { z } from "zod";
import * as db from "./db";
import { TRPCError } from "@trpc/server";
import { handleVapiWebhook } from "./integrations/vapi";
import { handleVapiToolCalls } from "./integrations/vapiTools";
import { authenticateVapiToolCall } from "./integrations/vapiToolAuth";
import { evaluateVapiWebhookAuth, logVapiWebhookAuth } from "./integrations/vapiWebhookAuth";
import { handleIncomingSms } from "./integrations/aiVaSms";
import { notifyOwner, textOwnerLeadAlert } from "./_core/notification";
import { googleAdsRouter } from "./routers/googleAds";
import { metaAdsRouter } from "./routers/metaAds";
import { teamAuthRouter } from "./routers/teamAuth";
import { warmSafeRouter } from "./routers/warmSafe";
import { smsCampaignsRouter } from "./routers/smsCampaigns";
import { conversationCrmRouter } from "./routers/conversationCrm";
import { crmOutreachReviewRouter } from "./routers/crmOutreachReview";
import { rebateCalculatorRouter } from "./routers/rebateCalculator";
import { heygenRouter } from "./routers/heygen";
import { runCampaignAnalysis } from "./services/campaignEngine";
import { enqueueLeadCustomerSync } from "./services/leadCustomerAutoSync";
import { generateSocialPost } from "./integrations/ai-content-generator";
import { publishSocialPost, retrySocialPost, PublishError, SOCIAL_PLATFORMS } from "./services/socialPublisher";
import * as marketingCanary from "./services/marketingCanary";
import { redactCredentials } from "./services/credentialSafety";
import { getMetaAuthUrl, SOCIAL_SCOPES } from "./metaAds";
import { isSocialLaneEnabled } from "./services/social/platformClient";
import { getSocialLaneState } from "./services/social/socialLaneStateRepo";
import { takeoffsRouter } from "./routers/takeoffs";
import { customersRouter, findCustomerIdByPhone, normalizePhone, computeRelationships } from "./routers/customers";
import { contactBulkSmsRouter } from "./routers/contactBulkSms";
import { smsConsentRouter } from "./routers/smsConsent";
import { homeownerEmailRouter } from "./routers/homeownerEmail";
import { jobsRouter } from "./routers/jobs";
import { dispatchAuditRouter } from "./routers/dispatchAudit";
import { dispatchRouter } from "./routers/dispatch";
import { quickbooksRouter } from "./routers/quickbooks";
import { notificationsRouter } from "./routers/notifications";
import { opportunitiesRouter } from "./routers/opportunities";
import { commercialOpportunitiesRouter } from "./routers/commercialOpportunities";
import { bidAssistantRouter } from "./routers/bidAssistant";
import { clientWorkspacesRouter } from "./routers/clientWorkspaces";
import { estimatesRouter } from "./routers/estimates";
import { seoRouter } from "./routers/seo";
import { marketIntelRouter } from "./routers/marketIntel";
import { attributionRouter } from "./routers/attribution";
import { analyticsRouter } from "./routers/analytics";
import { executiveDashboardsRouter } from "./routers/executiveDashboards";
import { gbpRouter } from "./routers/gbp";
import { googleCalendarRouter } from "./routers/googleCalendar";
import { portalRouter } from "./routers/portal";
import { growthRouter } from "./routers/growth";
import { marketingAiTasksRouter } from "./routers/marketingAiTasks";
import { crmCommunicationsRouter } from "./routers/crmCommunications";
import { crmContactEnrichmentRouter } from "./routers/crmContactEnrichment";
import { crmFollowupsRouter } from "./routers/crmFollowups";
import { crmTasksRouter } from "./routers/crmTasks";
import { emailAssistantRouter } from "./routers/emailAssistant";
import { enrollSpeedToLead } from "./services/growth/speedToLead";
import { enrollOnContactAdded } from "./services/growth/inboundLead";
import { stopCadenceOnBooking } from "./services/growth/cadenceEngine";
import { ensureReviewRequestForAppointment } from "./services/growth/reviewEngine";
import { parsePreferredDateTime } from "./services/appointmentTime";
import { sendAppointmentConfirmationSms } from "./services/appointmentSms";
import {
  appointments as appointmentsTable,
  teamMembers as teamMembersTable,
  appointmentAttendees as appointmentAttendeesTable,
  customers as customersTable,
  leadCaptures as leadCapturesTable,
  properties as propertiesTable,
} from "../drizzle/schema";
import { resolveTeamMemberId, dayRangeInTimeZone, categorizeFieldJobs } from "../shared/fieldApp";
import {
  normalizeAttendees,
  replaceAttendees,
  syncAppointmentInvites,
  type AttendeeInput,
} from "./services/appointmentInvites";
import {
  resolveAppointmentContext,
  forwardFillPropertyForBooking,
  decidePropertyLink,
  findPropertyByAddress,
} from "./services/appointmentNormalization";
import { formatPropertyAddress } from "@shared/address";
import { APPOINTMENT_TYPE_ENUM } from "../shared/appointmentTypes";
import { isZipInServiceArea, zipFromFormMessage } from "@shared/serviceAreaZips";

// Lead-capture forms that are not limited to the service area.
const NON_AREA_CAPTURE_TYPES = new Set<string>([
  "career_application", "partnership_inquiry", "newsletter", "download_gate",
  "pseg_checklist_download", "lp_referral_partner",
]);
import { and as dAnd, eq as dEq, or as dOr, sql as dSql, gte as dGte, inArray as dInArray, lte as dLte, lt as dLt, asc as dAsc, desc as dDesc, isNull as dIsNull } from "drizzle-orm";

/** Zod shape for an attendee coming from the appointment dialog. */
const attendeeInputSchema = z.object({
  email: z.string().email().max(320),
  name: z.string().max(255).optional().nullable(),
  role: z.enum(["organizer", "team_member", "customer", "guest"]),
  teamMemberId: z.number().int().optional().nullable(),
});

export const appRouter = router({
    // if you need to use socket.io, read and register route in server/_core/index.ts, all api should start with '/api/' so that the gateway can route correctly
  system: systemRouter,
  googleAds: googleAdsRouter,
  metaAds: metaAdsRouter,
  teamAuth: teamAuthRouter,
  warmSafe: warmSafeRouter,
  smsCampaigns: smsCampaignsRouter,
  conversationCrm: conversationCrmRouter,
  crmOutreachReview: crmOutreachReviewRouter,
  crmCommunications: crmCommunicationsRouter,
  crmContactEnrichment: crmContactEnrichmentRouter,
  crmFollowups: crmFollowupsRouter,
  crmTasks: crmTasksRouter,
  emailAssistant: emailAssistantRouter,
  rebateCalculator: rebateCalculatorRouter,
  heygen: heygenRouter,
  takeoffs: takeoffsRouter,
  customers: customersRouter,
  contactBulkSms: contactBulkSmsRouter,
  smsConsent: smsConsentRouter,
  homeownerEmail: homeownerEmailRouter,
  jobs: jobsRouter,
  dispatchAudit: dispatchAuditRouter,
  dispatch: dispatchRouter,
  quickbooks: quickbooksRouter,
  // Commercial Opportunities (P2) extend the same system, nested under `commercial`.
  notifications: notificationsRouter,
  calls: callsRouter,
  teamHub: teamHubRouter,
  opportunities: mergeRouters(opportunitiesRouter, router({ commercial: commercialOpportunitiesRouter })),
  bidAssistant: bidAssistantRouter,
  clientWorkspaces: clientWorkspacesRouter,
  estimates: estimatesRouter,
  seo: seoRouter,
  marketIntel: marketIntelRouter,
  attribution: attributionRouter,
  analytics: analyticsRouter,
  executiveDashboards: executiveDashboardsRouter,
  gbp: gbpRouter,
  googleCalendar: googleCalendarRouter,
  // Customer-facing self-service portal (separate auth realm; see server/routers/portal).
  portal: portalRouter,
  // Growth system (docs/growth-system-spec.md): §7 CSV import admin + §10 scoreboard.
  growth: growthRouter,
  marketingAiTasks: marketingAiTasksRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      // Defeat the back button / bfcache restoring an authenticated view after
      // logout: tell the browser never to serve this response from cache.
      if (typeof ctx.res.setHeader === "function") {
        ctx.res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
        ctx.res.setHeader("Pragma", "no-cache");
        ctx.res.setHeader("Expires", "0");
      }
      const userId =
        typeof ctx.user?.id === "number" ? ctx.user.id : (ctx.user?.openId ?? null);
      logAuthEventFromReq(ctx.req, { event: "logout", outcome: "success", userId });
      return {
        success: true,
      } as const;
    }),
    saveVideoInterests: protectedProcedure
      .input(z.object({ interests: z.array(z.string()) }))
      .mutation(async ({ ctx, input }) => {
        await db.saveUserVideoInterests(ctx.user.id, input.interests.join(','));
        return { success: true };
      }),
    getVideoInterests: protectedProcedure.query(async ({ ctx }) => {
      const user = await db.getUserById(ctx.user.id);
      const raw = user?.videoInterests ?? '';
      return { interests: raw ? raw.split(',') : [] };
    }),
  }),

  // Lead management router
  leads: router({
    create: protectedProcedure
      .input(
        z.object({
          name: z.string().min(1),
          contact: z.string().min(1),
          contactType: z.enum(["phone", "email"]),
          source: z.string().min(1),
          service: z.string().min(1),
          status: z.enum(["new", "contacted", "quoted", "won", "lost"]).default("new"),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const leadInsert = await db.createLead(input);

        // Growth system speed-to-lead (§1) — fire-and-forget, never blocks or fails
        // lead creation. Mirrors enqueueLeadCustomerSync's convention just below.
        const newLeadId = Number((leadInsert as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
        if (newLeadId > 0) void enrollSpeedToLead({ table: "leads", id: newLeadId });

        // Policy: every new lead becomes a QuickBooks customer. Fire-and-forget —
        // never blocks or fails lead creation (a `leads` row has exactly one of
        // phone/email, in `contact`, keyed by `contactType`).
        enqueueLeadCustomerSync({
          name: input.name,
          email: input.contactType === "email" ? input.contact : null,
          phone: input.contactType === "phone" ? input.contact : null,
          source: `lead:${input.source}`,
          origin: `lead.create:${input.source}`,
        });

        // Send email notification to owner
        await notifyOwner({
          title: `New Lead: ${input.name}`,
          content: `A new lead has been logged in the tracker:\n\nName: ${input.name}\nContact: ${input.contact} (${input.contactType})\nSource: ${input.source}\nService: ${input.service}\nStatus: ${input.status}\nNotes: ${input.notes || "None"}\n\nLog in to your marketing dashboard to follow up.`,
        });
        
        return { success: true };
      }),
    
    list: protectedProcedure.query(async () => {
      return await db.getAllLeads();
    }),
    
    updateStatus: protectedProcedure
      .input(
        z.object({
          leadId: z.number(),
          status: z.enum(["new", "contacted", "quoted", "won", "lost"]),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateLeadStatus(input.leadId, input.status);
        return { success: true };
      }),
  }),

  // Lead capture router (public - no auth required)
  leadCaptures: router({
    create: publicProcedure
      .input(
        z.object({
          email: z.string().email().optional(),
          phone: z.string().optional(),
          firstName: z.string().optional(),
          lastName: z.string().optional(),
          name: z.string().optional(),
          captureType: z.enum(["exit_popup", "inline_form", "newsletter", "download_gate", "quick_quote", "qualify_form", "scroll_popup_residential", "scroll_popup_commercial", "exit_popup_residential", "exit_popup_commercial", "lp_heat_pump", "lp_commercial_vrv", "lp_emergency", "lp_fb_residential", "lp_fb_commercial", "lp_rebate_guide", "lp_maintenance", "lp_referral_partner", "lp_maintenance_subscription", "career_application", "partnership_inquiry", "pseg_checklist_download"]),
          pageUrl: z.string().optional(),
          message: z.string().optional(),
          // Which lead-capture form version submitted this (see shared/leadFormVersion.ts).
          // Only a match against the current TCPA_FORM_VERSION seeds consentStatus="opt_in".
          formVersion: z.string().max(32).optional(),
          // First-touch marketing attribution: the client sends document.referrer
          // (empty string for a direct visit). UTM/gclid are parsed from pageUrl.
          referrer: z.string().optional(),
          // ── Spam protection (never persisted) ──
          // Honeypots: hidden off-screen inputs a human never fills.
          website: z.string().optional(),
          company_url: z.string().optional(),
          // Epoch-ms captured at page load; submits <4s later are robotic.
          _ts: z.number().optional(),
          // Cloudflare Turnstile token (present only on widget-enabled forms).
          cfTurnstileResponse: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const clientIp = getClientIp(ctx);
        const route = input.pageUrl ?? input.captureType ?? "unknown";
        // Rate limit: per-form 20/IP/hour + shared public-FORM backstop
        // (10/IP/10min across all public form endpoints; Turnstile is the gate).
        enforceRateLimit(
          [
            { bucket: "leadCapture.ip", key: clientIp, max: 20, windowMs: HOUR_MS },
            publicWriteIpRule(clientIp),
          ],
          { route, ip: clientIp },
        );

        // ── Spam protection ──────────────────────────────────────────────
        // On any positive signal we return a SUCCESS-shaped response (never an
        // error) and log the reason: a rejection just teaches the bot to mutate.
        //
        // Layer 3 (Turnstile) — THE single point of enforcement for every public
        // form that reaches this mutation, so a form that forgets to render the
        // widget is still checked. Fail-closed when TURNSTILE_ENFORCED=true and a
        // secret is set: a missing OR invalid token is rejected and the lead is
        // NOT inserted. With the kill switch off (or no secret) we fall back to
        // verify-if-present, so a bad rollout is disabled by flipping the env var
        // with no deploy. `ts.skipped` (no secret) => success => always passes.
        const ts = await verifyTurnstile(input.cfTurnstileResponse, clientIp);
        const enforced = isTurnstileEnforced();
        if (!ts.success && (enforced || input.cfTurnstileResponse)) {
          console.warn(
            `[spam-guard] turnstile reject ts=${new Date().toISOString()} ` +
              `route=${route} ip=${clientIp} enforced=${enforced} ` +
              `reason=${(ts.errorCodes ?? ["missing-input-response"]).join(",")}`,
          );
          return { success: true }; // success-shaped 200, but the lead is NOT persisted
        }
        // Layer 1 (content): scored over RAW user fields only — never a
        // server-composed string. name = whatever the user actually typed.
        const rawName = input.name ?? ([input.firstName, input.lastName].filter(Boolean).join(" ") || undefined);
        // Browser autofill can populate the hidden company_url field.
        // A successfully verified Turnstile challenge is stronger evidence of a
        // human than that single field. Retain every other spam signal.
        // Never relax this check when Turnstile was skipped or failed.
        const companyUrlAutofillOverride =
          ts.success && !ts.skipped && Boolean(input.company_url?.trim()) &&
          !input.website?.trim();
        const guard = evaluateSpam({
          name: rawName,
          email: input.email,
          phone: input.phone,
          website: input.website,
          company_url: companyUrlAutofillOverride ? "" : input.company_url,
          ts: input._ts,
        });
        if (companyUrlAutofillOverride && !guard.blocked) {
          console.info("[spam-guard] accepted verified form with autofilled company_url");
        }
        if (guard.blocked) {
          console.warn(`[spam-guard] blocked captureType=${input.captureType} score=${guard.score} reasons=${guard.reasons.join(",")}`);
          return { success: true };
        }
        // ─────────────────────────────────────────────────────────────────

        // Validate that at least email or phone is provided
        if (!input.email && !input.phone) {
          throw new Error("Either email or phone is required");
        }

        // Service area (owner rule, Dec 11): residential web forms only take NJ
        // ZIPs within 20 miles of 07105. The inline form checks this in the
        // browser; this catches cached pages and direct posts. Commercial and
        // non-lead forms (careers, partners, downloads) are not limited.
        const formZip = zipFromFormMessage(input.message);
        const commercialForm =
          /commercial/i.test(input.captureType) || /\bVariant:\s*commercial\b/i.test(input.message ?? "");
        const areaLimited = !NON_AREA_CAPTURE_TYPES.has(input.captureType) && !commercialForm;
        if (areaLimited && formZip && isZipInServiceArea(formZip) === false) {
          console.info(`[service-area] out-of-area ${input.captureType} zip=${formZip} not saved`);
          return { success: true, outOfArea: true as const };
        }

        // Derive first-touch attribution from the landing URL + referrer. Self-host
        // (the landing page's own host) is passed so internal navigation is not
        // miscounted as a referral. `channel` defaults to "unknown" — never organic.
        let selfHost: string | undefined;
        try {
          if (input.pageUrl && /^https?:\/\//i.test(input.pageUrl)) selfHost = new URL(input.pageUrl).host;
        } catch { /* ignore malformed pageUrl */ }
        const attribution = extractAttribution(input.pageUrl, input.referrer, selfHost);
        // Strip attribution-only + spam-protection fields; neither is persisted.
        const {
          referrer: _referrer,
          website: _website,
          company_url: _companyUrl,
          _ts: _tsField,
          cfTurnstileResponse: _cfToken,
          ...captureInput
        } = input;

        // Web-lead consent gate: "opt_in" is earned, not assumed. Only a submit from
        // a form that actually shipped the TCPA disclosure line (formVersion matches
        // the current TCPA_FORM_VERSION) gets seeded "opt_in" — everything else
        // (a stale/un-updated form, or formVersion omitted entirely) falls back to
        // the column's "unknown" default. See shared/growthConsent.ts + drizzle/schema.ts.
        const consentStatus: ConsentStatus =
          input.formVersion === TCPA_FORM_VERSION ? "opt_in" : "unknown";

        const captureInsert = await db.createLeadCapture({ ...captureInput, ...attribution, consentStatus });

        // Growth system speed-to-lead (§1) — fire-and-forget, never blocks or fails
        // the public form submission.
        const newCaptureId = Number((captureInsert as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
        if (newCaptureId > 0) void enrollSpeedToLead({ table: "leadCaptures", id: newCaptureId });

        // Policy: every new lead becomes a QuickBooks customer. Fire-and-forget —
        // never blocks or fails the public form submission. Guaranteed to have at
        // least one of email/phone by the check above.
        enqueueLeadCustomerSync({
          name: input.name ?? null,
          firstName: input.firstName ?? null,
          lastName: input.lastName ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          source: `web:${input.captureType}`,
          origin: `leadCapture:${input.captureType}`,
        });

        // Send email notification to owner
        const contactInfo = [];
        if (input.firstName || input.lastName) {
          const fullName = [input.firstName, input.lastName].filter(Boolean).join(' ');
          contactInfo.push(`Name: ${fullName}`);
        } else if (input.name) {
          contactInfo.push(`Name: ${input.name}`);
        }
        if (input.email) contactInfo.push(`Email: ${input.email}`);
        if (input.phone) contactInfo.push(`Phone: ${input.phone}`);
        
        contactInfo.push(`Marketing channel: ${attribution.channel ?? "unknown"}`);
        if (input.phone || input.email) {
          await textOwnerLeadAlert(`New lead (${input.captureType.replace(/_/g, " ")}): ${contactInfo.join("\n")}\nPage: ${input.pageUrl || "unknown"}`);
        }
        await notifyOwner({
          title: `New Lead Capture: ${input.captureType.replace(/_/g, ' ')}`,
          content: `A visitor has submitted their contact information:\n\n${contactInfo.join('\n')}\nCapture Type: ${input.captureType}\nPage: ${input.pageUrl || 'Unknown'}\nMessage: ${input.message || 'None'}\n\nLog in to your dashboard to follow up.`,
        });

        // Send email notifications via Resend
        const resendApiKey = process.env.RESEND_API_KEY;
        if (resendApiKey) {
          const leadName = input.name || [input.firstName, input.lastName].filter(Boolean).join(' ') || "Visitor";
          const timestamp = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'full', timeStyle: 'short' });

          // Parse message fields into a map for structured display
          const msgFields: Record<string, string> = {};
          (input.message ?? "").split('\n').forEach(line => {
            const idx = line.indexOf(': ');
            if (idx > 0) msgFields[line.slice(0, idx).trim()] = line.slice(idx + 2).trim();
          });

          // Determine email subject and content based on capture type
          const isCareer = input.captureType === "career_application";
          const isPartnership = input.captureType === "partnership_inquiry";
          const isChecklist = input.captureType === "pseg_checklist_download";
          const clientSubject = isChecklist
            ? "Your Free PSE&G Rebate Checklist – Mechanical Enterprise"
            : isCareer
            ? "We received your application – Mechanical Enterprise"
            : isPartnership
            ? "We received your partnership inquiry – Mechanical Enterprise"
            : "We received your quote request – Mechanical Enterprise";
          const clientBody = isChecklist
            ? ""
            : isCareer
            ? "We've received your job application and our team will review it within <strong>3-5 business days</strong>."
            : isPartnership
            ? "We've received your partnership inquiry and will be in touch within <strong>24-48 hours</strong> to discuss next steps."
            : "We've received your quote request and a member of our team will follow up with you within <strong>24 hours</strong>.";
          const salesSubject = isChecklist
            ? `PSE&G Checklist Download – ${leadName}`
            : isCareer
            ? `New Job Application – ${leadName}`
            : isPartnership
            ? `New Partnership Inquiry – ${leadName}`
            : `New Quote Request – ${leadName}`;
          const salesHeading = isChecklist ? "PSE&G Checklist Download" : isCareer ? "New Job Application" : isPartnership ? "New Partnership Inquiry" : "New Quote Request";

          // 1. Client confirmation email (or checklist delivery)
          if (input.email) {
            const checklistHtml = isChecklist ? `
                    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
                      <h2 style="color:#1e3a5f">Your PSE&G Rebate Checklist</h2>
                      <p>Hi ${leadName}, here's your complete NJ PSE&G Rebate Checklist. Use this to make sure your application doesn't get rejected.</p>
                      <div style="background:#f8f9fa;border-radius:8px;padding:20px;margin:20px 0">
                        <h3 style="color:#1e3a5f;margin-top:0">Before You Apply — Required Documents</h3>
                        <table style="width:100%;border-collapse:collapse">
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Current equipment age, make, and model number</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; PSE&G utility account number (from your bill)</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Property address must match PSE&G account exactly</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Proof of property ownership (deed or tax record)</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; If renting: written landlord authorization</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Photos of existing HVAC equipment and labels</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Square footage of conditioned space</td></tr>
                        </table>
                        <h3 style="color:#1e3a5f">Equipment Requirements</h3>
                        <table style="width:100%;border-collapse:collapse">
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; New equipment must be ENERGY STAR certified</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Heat pumps: minimum 15.2 SEER2 / 7.8 HSPF2</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Equipment must be on PSE&G's qualified products list</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Installation by a PSE&G-certified contractor (required)</td></tr>
                        </table>
                        <h3 style="color:#1e3a5f">After Installation — Critical Timing</h3>
                        <table style="width:100%;border-collapse:collapse">
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Submit rebate application within 90 days of installation</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Include paid invoice with contractor license number</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Include AHRI certificate for new equipment</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Keep all permits and inspection records</td></tr>
                          <tr><td style="padding:8px 0;border-bottom:1px solid #eee">&#9744; Allow 6-8 weeks for rebate processing</td></tr>
                        </table>
                      </div>
                      <div style="background:#1e3a5f;color:#fff;border-radius:8px;padding:20px;margin:20px 0;text-align:center">
                        <h3 style="margin-top:0;color:#ff6b35">Skip the Paperwork — We Handle Everything</h3>
                        <p style="margin-bottom:16px;font-size:14px">As a PSE&G certified contractor, we file every item on this checklist for you at no extra cost.</p>
                        <a href="https://mechanicalenterprise.com/pseg-rebate-contractor-nj" style="background:#ff6b35;color:#fff;padding:14px 28px;border-radius:6px;text-decoration:none;font-weight:bold;font-size:16px">Book Free Assessment</a>
                      </div>
                      <div style="text-align:center;margin:24px 0">
                        <a href="tel:8624191763" style="background:#ff6b35;color:#fff;padding:14px 28px;border-radius:6px;text-decoration:none;font-weight:bold;font-size:16px">Call Us Now: (862) 419-1763</a>
                      </div>
                      <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
                      <p style="color:#999;font-size:12px">Mechanical Enterprise LLC &bull; PSE&G Certified Contractor &bull; WMBE/SBE Certified &bull; <a href="https://mechanicalenterprise.com">mechanicalenterprise.com</a></p>
                    </div>` : "";

            try {
              await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${resendApiKey}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  from: "Mechanical Enterprise <noreply@mechanicalenterprise.com>",
                  to: [input.email],
                  subject: clientSubject,
                  html: isChecklist ? checklistHtml : `
                    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
                      <h2 style="color:#1e3a5f">Thank you, ${leadName}!</h2>
                      <p>${clientBody}</p>
                      <p>Need immediate assistance? Give us a call — we're happy to help.</p>
                      <div style="text-align:center;margin:32px 0">
                        <a href="tel:8624191763" style="background:#ff6b35;color:#fff;padding:14px 28px;border-radius:6px;text-decoration:none;font-weight:bold;font-size:16px">Call Us Now: (862) 419-1763</a>
                      </div>
                      <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
                      <p style="color:#999;font-size:12px">Mechanical Enterprise LLC &bull; Essex County, NJ &bull; <a href="https://mechanicalenterprise.com">mechanicalenterprise.com</a></p>
                    </div>
                  `,
                }),
              });
            } catch (e) {
              console.error("Lead capture client email error:", e);
            }
          }

          // 2. Sales team notification email
          try {
            // Build details section based on capture type
            let detailsHtml = "";
            if (isCareer) {
              detailsHtml = `
                <h3 style="margin-bottom:4px">Application Details</h3>
                <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666;width:40%">Position</td><td style="padding:6px 0;font-weight:bold">${msgFields["Position"] ?? "Not specified"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Experience</td><td style="padding:6px 0">${msgFields["Experience"] ?? "Not specified"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Licensed/Certified</td><td style="padding:6px 0">${msgFields["Licensed"] ?? "Not specified"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Cover Letter</td><td style="padding:6px 0">${msgFields["Cover Letter"] ?? "None"}</td></tr>
                </table>`;
            } else if (isPartnership) {
              detailsHtml = `
                <h3 style="margin-bottom:4px">Partnership Details</h3>
                <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666;width:40%">Company</td><td style="padding:6px 0;font-weight:bold">${msgFields["Company"] ?? "Not specified"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Partnership Type</td><td style="padding:6px 0">${msgFields["Partnership Type"] ?? "Not specified"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Website</td><td style="padding:6px 0">${msgFields["Website"] ?? "N/A"}</td></tr>
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Message</td><td style="padding:6px 0">${msgFields["Message"] ?? "None"}</td></tr>
                </table>`;
            } else {
              const serviceLine = msgFields["Service"] || "Not specified";
              // Remove the "Service: X" prefix from message to avoid duplication
              const cleanMessage = (input.message ?? "").replace(/^Service:.*\n\n?/, "").trim();
              detailsHtml = `
                <h3 style="margin-bottom:4px">Request Details</h3>
                <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
                  <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666;width:40%">Service Requested</td><td style="padding:6px 0;font-weight:bold">${serviceLine}</td></tr>
                  ${cleanMessage ? `<tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Message</td><td style="padding:6px 0">${cleanMessage}</td></tr>` : ""}
                </table>`;
            }

            await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${resendApiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                from: "Mechanical Enterprise <noreply@mechanicalenterprise.com>",
                to: ["sales@mechanicalenterprise.com"],
                subject: salesSubject,
                html: `
                  <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
                    <h2 style="color:#1e3a5f">${salesHeading}</h2>
                    <h3 style="margin-bottom:4px">Contact Info</h3>
                    <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666;width:40%">Name</td><td style="padding:6px 0">${leadName}</td></tr>
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Email</td><td style="padding:6px 0">${input.email ?? "N/A"}</td></tr>
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Phone</td><td style="padding:6px 0">${input.phone ?? "N/A"}</td></tr>
                    </table>
                    ${detailsHtml}
                    <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666;width:40%">Page</td><td style="padding:6px 0">${input.pageUrl ?? "Unknown"}</td></tr>
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Submitted</td><td style="padding:6px 0">${timestamp}</td></tr>
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Source</td><td style="padding:6px 0">${input.captureType.replace(/_/g, " ")}</td></tr>
                      <tr style="border-bottom:1px solid #eee"><td style="padding:6px 0;color:#666">Marketing channel</td><td style="padding:6px 0">${attribution.channel ?? "unknown"}</td></tr>
                    </table>
                    <p style="color:#999;font-size:12px">Log in to the <a href="https://mechanicalenterprise.com/lead-dashboard">dashboard</a> to follow up.</p>
                  </div>
                `,
              }),
            });
          } catch (e) {
            console.error("Lead capture sales email error:", e);
          }
        }

        return { success: true };
      }),
    
    list: protectedProcedure
      .input(
        z.object({
          status: z.enum(LEAD_STAGE_ENUM).optional(),
          captureType: z.string().optional(),
          search: z.string().optional(),
          limit: z.number().optional().default(100),
          offset: z.number().optional().default(0),
        })
      )
      .query(async ({ input, ctx }) => {
        // Setters see only the leads assigned to them (Daily Hub batch).
        const scope = await salesScopeFor(ctx.user);
        const fetched = scope
          ? (await db.getAllLeadCaptures({ ...input, limit: 5000, offset: 0 }))
              .filter((l: any) => scope.leads.has(Number(l.id)))
              .slice(input.offset ?? 0, (input.offset ?? 0) + (input.limit ?? 100))
          : await db.getAllLeadCaptures(input);
        const leads = fetched.map((l: any) =>
          isSalesUser(ctx.user) ? redactLeadCaptureForSales(l) : l,
        );
        // Attach the SAME server-derived relationship the Contacts list uses,
        // so a lead reads identically in both screens (stage alone is not enough
        // — an appointment or won job also counts).
        const dbi = await db.getDb();
        if (!dbi || leads.length === 0) {
          return leads.map((l: any) => ({ ...l, relationship: deriveContactRelationship({ leadStages: [l.status] }) }));
        }
        const relationships = await computeRelationships(
          dbi,
          leads.map((l: any) => ({ id: l.id, customerId: l.customerId, phone: l.phone, email: l.email, leadStages: [l.status] })),
        );
        return leads.map((l: any) => ({ ...l, relationship: relationships.get(l.id) ?? deriveContactRelationship({ leadStages: [l.status] }) }));
      }),

    /** Read-only rolling 30-day marketing baseline; no inferred qualification. */
    marketingBaseline: protectedProcedure.query(async () => {
      const dbi = await db.getDb();
      if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const rows = await dbi.select({
        id: leadCapturesTable.id, createdAt: leadCapturesTable.createdAt,
        status: leadCapturesTable.status, channel: leadCapturesTable.channel,
        captureType: leadCapturesTable.captureType, followUpAt: leadCapturesTable.followUpAt,
        assignedTo: leadCapturesTable.assignedTo, firstTouchLandingPath: leadCapturesTable.firstTouchLandingPath,
      }).from(leadCapturesTable).where(dGte(leadCapturesTable.createdAt, since));
      const byChannel: Record<string, number> = {};
      const byCaptureType: Record<string, number> = {};
      const byStage: Record<string, number> = {};
      let qualifiedStage = 0, newUnassigned = 0, followUpOverdue = 0;
      const qualifiedStages = new Set(["qualified", "assessment_scheduled", "assessment_completed", "proposal_sent", "won", "booked"]);
      const now = Date.now();
      for (const row of rows) {
        const channel = row.channel || "unknown";
        byChannel[channel] = (byChannel[channel] || 0) + 1;
        byCaptureType[row.captureType] = (byCaptureType[row.captureType] || 0) + 1;
        byStage[row.status] = (byStage[row.status] || 0) + 1;
        if (qualifiedStages.has(row.status)) qualifiedStage++;
        if (row.status === "new" && !row.assignedTo) newUnassigned++;
        if (row.followUpAt && new Date(row.followUpAt).getTime() < now && !["won", "lost"].includes(row.status)) followUpOverdue++;
      }
      return { windowDays: 30, since: since.toISOString(), totalCaptures: rows.length,
        qualifiedStage, qualificationDefinition: "Qualified or advanced pipeline stage; not independently verified lead quality",
        newUnassigned, followUpOverdue, byChannel, byCaptureType, byStage };
    }),

    /** Read-only operational audit: unassigned web leads and actual cadence/touch records. */
    followUpAudit: protectedProcedure.query(async () => {
      const dbi = await db.getDb();
      if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const { growthCadences, growthCadenceTasks, growthTouches } = await import("../drizzle/schema");
      const since = new Date(Date.now() - 30 * 86400000);
      const captures = await dbi.select({
        id: leadCapturesTable.id, status: leadCapturesTable.status,
        assignedTo: leadCapturesTable.assignedTo, createdAt: leadCapturesTable.createdAt,
        captureType: leadCapturesTable.captureType, consentStatus: leadCapturesTable.consentStatus,
        formVersion: leadCapturesTable.formVersion,
      }).from(leadCapturesTable).where(dGte(leadCapturesTable.createdAt, since));
      const ids = captures.map(c => c.id);
      const cadences = ids.length ? await dbi.select({
        id: growthCadences.id, leadId: growthCadences.leadId, status: growthCadences.status,
      }).from(growthCadences).where(dAnd(dEq(growthCadences.leadTable, "leadCaptures"), dInArray(growthCadences.leadId, ids))) : [];
      const cadenceIds = cadences.map(c => c.id);
      const tasks = cadenceIds.length ? await dbi.select({
        cadenceId: growthCadenceTasks.cadenceId, channel: growthCadenceTasks.channel,
        status: growthCadenceTasks.status,
      }).from(growthCadenceTasks).where(dInArray(growthCadenceTasks.cadenceId, cadenceIds)) : [];
      const touches = ids.length ? await dbi.select({
        leadId: growthTouches.leadId, channel: growthTouches.channel,
        status: growthTouches.status,
      }).from(growthTouches).where(dAnd(dEq(growthTouches.leadTable, "leadCaptures"), dInArray(growthTouches.leadId, ids))) : [];
      const byTaskStatus: Record<string, number> = {};
      const byTouchOutcome: Record<string, number> = {};
      for (const t of tasks) byTaskStatus[t.status] = (byTaskStatus[t.status] || 0) + 1;
      for (const t of touches) {
        const key = t.channel + ":" + t.status;
        byTouchOutcome[key] = (byTouchOutcome[key] || 0) + 1;
      }
      const cadenceLeadIds = new Set(cadences.map(c => c.leadId));
      const touchLeadIds = new Set(touches.filter(t => t.status === "sent").map(t => t.leadId));
      const missingCadenceDetails = captures.filter(c => !cadenceLeadIds.has(c.id)).map(c => ({
        leadId: c.id,
        captureType: c.captureType,
        consentStatus: c.consentStatus,
        formVersionPresent: !!c.formVersion,
        currentFormVersion: c.formVersion === TCPA_FORM_VERSION,
        assigned: !!c.assignedTo,
      }));
      const { teamMembers } = await import("../drizzle/schema");
      const activeTeam = await dbi.select({ id: teamMembers.id, name: teamMembers.name, role: teamMembers.role })
        .from(teamMembers).where(dEq(teamMembers.status, "active"));
      const leadReview = captures.map(c => ({
        leadId: c.id, status: c.status, assignedTo: c.assignedTo,
        captureType: c.captureType, consentStatus: c.consentStatus,
        formVersionPresent: !!c.formVersion,
        currentFormVersion: c.formVersion === TCPA_FORM_VERSION,
        hasCadence: cadenceLeadIds.has(c.id),
        hasRecordedSentTouch: touchLeadIds.has(c.id),
      }));
      const missingByConsent: Record<string, number> = {};
      for (const row of missingCadenceDetails) missingByConsent[row.consentStatus] = (missingByConsent[row.consentStatus] || 0) + 1;
      return {
        windowDays: 30, totalCaptures: captures.length,
        unassigned: captures.filter(c => !c.assignedTo && c.status === "new").length,
        withoutCadence: captures.filter(c => !cadenceLeadIds.has(c.id)).length,
        withoutRecordedSentTouch: captures.filter(c => !touchLeadIds.has(c.id)).length,
        cadenceCount: cadences.length, byTaskStatus, byTouchOutcome,
        missingCadenceDetails, missingByConsent, activeTeam, leadReview,
        note: "Sent touch means provider accepted/logged an outbound attempt, not recipient delivery or human contact.",
      };
    }),

    assignWebsiteLead: adminProcedure
      .input(z.object({ leadId: z.number().int().positive(), teamMemberId: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { teamMembers } = await import("../drizzle/schema");
        const [member] = await dbi.select({ id: teamMembers.id, name: teamMembers.name })
          .from(teamMembers).where(dAnd(dEq(teamMembers.id, input.teamMemberId), dEq(teamMembers.status, "active"))).limit(1);
        if (!member) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active team member." });
        const [lead] = await dbi.select({
          id: leadCapturesTable.id, assignedTo: leadCapturesTable.assignedTo,
          followUpAt: leadCapturesTable.followUpAt, status: leadCapturesTable.status,
        }).from(leadCapturesTable).where(dEq(leadCapturesTable.id, input.leadId)).limit(1);
        if (!lead) throw new TRPCError({ code: "NOT_FOUND" });
        if (lead.assignedTo) throw new TRPCError({ code: "CONFLICT", message: "Lead is already assigned; refresh first." });
        // Create an immediate human follow-up due time only if one is not already set.
        // Never send SMS, initiate calls, change consent, or claim the lead was contacted.
        const [result] = await dbi.update(leadCapturesTable).set({
          assignedTo: member.name,
          ...(lead.followUpAt ? {} : { followUpAt: new Date() }),
        }).where(dAnd(dEq(leadCapturesTable.id, input.leadId), dIsNull(leadCapturesTable.assignedTo)));
        if (!result || result.affectedRows !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: "Lead assignment changed; refresh and try again." });
        }
        return { success: true, followUpDue: !lead.followUpAt };
      }),

    /** Admin-only verified OAuth user selection for outreach task ownership. */
    outreachOwnerCandidates: adminProcedure.query(async () => {
      const dbi = await db.getDb();
      if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const { users, teamMembers } = await import("../drizzle/schema");
      const logins = await dbi.select({ id: users.id, name: users.name, email: users.email, role: users.role })
        .from(users).where(dEq(users.role, "admin")).limit(100);
      const members = await dbi.select({ id: teamMembers.id, name: teamMembers.name, email: teamMembers.email })
        .from(teamMembers).where(dEq(teamMembers.status, "active"));
      const activeEmails = new Set(members.map(m => m.email.trim().toLowerCase()));
      return logins.map(u => ({ ...u, activeTeamMatch: Boolean(u.email && activeEmails.has(u.email.trim().toLowerCase())) }));
    }),

    /** Explicit admin action; never silently assigns to a guessed user ID. */
    reconcileOutreachOwner: adminProcedure
      .input(z.object({ userId: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { users, teamMembers } = await import("../drizzle/schema");
        const [user] = await dbi.select({ id: users.id, name: users.name, email: users.email })
          .from(users).where(dAnd(dEq(users.id, input.userId), dEq(users.role, "admin"))).limit(1);
        if (!user?.email) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an authenticated administrator with an email." });
        const [member] = await dbi.select({ name: teamMembers.name })
          .from(teamMembers).where(dAnd(dEq(teamMembers.status, "active"), dSql`lower(trim(${teamMembers.email})) = ${user.email.trim().toLowerCase()}`)).limit(1);
        if (!member) throw new TRPCError({ code: "BAD_REQUEST", message: "Login email does not match an active CRM team member." });
        const { assignAll30DayTasks } = await import("./services/crm30DayTasks");
        const result = await assignAll30DayTasks(user.id, member.name);
        return result;
      }),

    /** Assign to the real authenticated team session, never an unrelated OAuth user. */
    reconcileOutreachToSelf: adminProcedure
      .input(z.object({ teamMemberId: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const dbi = await db.getDb();
        if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { users, teamMembers } = await import("../drizzle/schema");
        const openId = ctx.user.openId;
        let assigneeId: number;
        let assigneeName: string;
        if (openId.startsWith("team:")) {
          const memberId = Number(openId.slice(5));
          if (!Number.isSafeInteger(memberId) || memberId <= 0 || memberId !== input.teamMemberId || ctx.user.id !== -memberId) {
            throw new TRPCError({ code: "FORBIDDEN", message: "Select your own active team profile." });
          }
          const [member] = await dbi.select({ id: teamMembers.id, name: teamMembers.name, role: teamMembers.role })
            .from(teamMembers).where(dAnd(dEq(teamMembers.id, memberId), dEq(teamMembers.status, "active"))).limit(1);
          if (!member || member.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Active team administrator required." });
          assigneeId = -member.id; // SDK's documented team-session identity
          assigneeName = member.name;
        } else {
          const [login] = await dbi.select({ id: users.id, name: users.name })
            .from(users).where(dEq(users.id, ctx.user.id)).limit(1);
          if (!login) throw new TRPCError({ code: "UNAUTHORIZED", message: "Signed-in user not found." });
          const [member] = await dbi.select({ name: teamMembers.name })
            .from(teamMembers).where(dAnd(dEq(teamMembers.id, input.teamMemberId), dEq(teamMembers.status, "active"))).limit(1);
          if (!member) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active CRM team profile." });
          assigneeId = login.id;
          assigneeName = member.name;
        }
        const { assignAll30DayTasks } = await import("./services/crm30DayTasks");
        return assignAll30DayTasks(assigneeId, assigneeName);
      }),

    /** Inspect exact commercial URLs in GSC and count real CRM captures; no synthetic submissions. */
    commercialAudienceAudit: adminProcedure.query(async () => {
      const paths = [
        "/commercial/for-property-management",
        "/commercial/for-contractors-developers",
        "/commercial/for-commercial-partners",
      ] as const;
      const dbi = await db.getDb();
      if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const since = new Date(Date.now() - 30 * 86400000);
      const captures = await dbi.select({
        id: leadCapturesTable.id, pageUrl: leadCapturesTable.pageUrl,
        firstTouchLandingPath: leadCapturesTable.firstTouchLandingPath,
        message: leadCapturesTable.message, channel: leadCapturesTable.channel,
        status: leadCapturesTable.status,
      }).from(leadCapturesTable).where(dGte(leadCapturesTable.createdAt, since));
      const { getSearchConsoleAccessToken, getSeoSiteUrl, getSiteOrigin, inspectUrl } = await import("./integrations/searchConsole");
      const siteUrl = getSeoSiteUrl();
      const origin = getSiteOrigin();
      let accessToken: string | null = null;
      let connectionError: string | null = null;
      try { accessToken = await getSearchConsoleAccessToken(); }
      catch (e) { connectionError = e instanceof Error ? e.message : "Search Console unavailable"; }
      const results = [];
      for (const path of paths) {
        let inspection: { coverageState: string | null; lastCrawlTime: string | null } | null = null;
        let inspectionError: string | null = connectionError;
        if (accessToken) {
          try {
            const r = await inspectUrl({ accessToken, siteUrl, inspectionUrl: origin + path });
            inspection = { coverageState: r.coverageState, lastCrawlTime: r.lastCrawlTime };
          } catch (e) { inspectionError = e instanceof Error ? e.message : "Inspection failed"; }
        }
        const matched = captures.filter(row => {
          let pagePath = "";
          try { pagePath = row.pageUrl ? new URL(row.pageUrl, origin).pathname : ""; } catch {}
          return row.firstTouchLandingPath === path || pagePath === path ||
            row.message?.includes(`Page: audience-${path.slice("/commercial/for-".length)}`);
        });
        const byChannel: Record<string, number> = {};
        const byStage: Record<string, number> = {};
        for (const row of matched) {
          byChannel[row.channel ?? "unknown"] = (byChannel[row.channel ?? "unknown"] ?? 0) + 1;
          byStage[row.status] = (byStage[row.status] ?? 0) + 1;
        }
        results.push({ path, inspection, inspectionError, captures30d: matched.length, byChannel, byStage });
      }
      return { checkedAt: new Date().toISOString(), results,
        note: "GSC URL Inspection is a point-in-time Google report; 30-day CRM captures are not independently verified qualified leads." };
    }),

    /** Single lead capture for the full-page Lead detail (Task 8B). */
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const dbi = await db.getDb();
        if (!dbi) return null;
        const raw = (await dbi.select().from(leadCapturesTable).where(dEq(leadCapturesTable.id, input.id)).limit(1))[0];
        if (!raw) return null;
        const cap = isSalesUser(ctx.user) ? redactLeadCaptureForSales(raw) : raw;
        const rel = await computeRelationships(dbi, [
          { id: cap.id, customerId: cap.customerId, phone: cap.phone, email: cap.email, leadStages: [cap.status] },
        ]);
        return { ...cap, relationship: rel.get(cap.id) ?? deriveContactRelationship({ leadStages: [cap.status] }) };
      }),

    updateStatus: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          status: z.enum(LEAD_STAGE_ENUM),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateLeadCaptureStatus(input.id, input.status);
        return { success: true };
      }),

    addNote: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          notes: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateLeadCaptureNotes(input.id, input.notes);
        return { success: true };
      }),

    /** Edit lead details from the Lead Inbox popup. */
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          firstName: z.string().max(255).optional().nullable(),
          lastName: z.string().max(255).optional().nullable(),
          phone: z.string().max(50).optional().nullable(),
          email: z.string().email().max(320).optional().nullable().or(z.literal("").transform(() => null)),
          /** Requested service — stored on `message`. */
          message: z.string().max(2000).optional().nullable(),
          /** Source — stored on `captureType` (validated against the DB enum). */
          captureType: z.string().max(100).optional(),
          assignedTo: z.string().max(255).optional().nullable(),
          notes: z.string().max(5000).optional().nullable(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...edit } = input;
        await db.updateLeadCapture(id, buildLeadCapturePatch(edit));
        // A comment/Thumbtack lead that just got a phone or email joins speed-to-lead.
        if (edit.phone || edit.email) void enrollOnContactAdded(id).catch(() => false);
        return { success: true };
      }),

    /**
     * Appointments tied to a lead — by customerId when converted, else a
     * phone/email fallback so pre-conversion bookings still show. Includes the
     * assigned technician's name for the popup.
     */
    appointments: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) return [];
        const cap = (await dbi.select().from(leadCapturesTable).where(dEq(leadCapturesTable.id, input.id)).limit(1))[0];
        if (!cap) return [];
        const phoneKey = normalizePhone(cap.phone);
        const emailKey = cap.email?.trim().toLowerCase() || null;
        const conds = [];
        if (cap.customerId) conds.push(dEq(appointmentsTable.customerId, cap.customerId));
        if (phoneKey) conds.push(dSql`RIGHT(REGEXP_REPLACE(${appointmentsTable.phone}, '[^0-9]', ''), 10) = ${phoneKey}`);
        if (emailKey) conds.push(dSql`LOWER(${appointmentsTable.email}) = ${emailKey}`);
        if (conds.length === 0) return [];
        return await dbi
          .select({
            id: appointmentsTable.id,
            appointmentType: appointmentsTable.appointmentType,
            serviceType: appointmentsTable.serviceType,
            scheduledAt: appointmentsTable.scheduledAt,
            preferredDate: appointmentsTable.preferredDate,
            preferredTime: appointmentsTable.preferredTime,
            status: appointmentsTable.status,
            assignedToId: appointmentsTable.assignedToId,
            assigneeName: teamMembersTable.name,
            googleCalendarEventId: appointmentsTable.googleCalendarEventId,
            // Property linkage — powers the Lead card's Property section.
            customerId: appointmentsTable.customerId,
            propertyId: appointmentsTable.propertyId,
            propertyAddress: appointmentsTable.propertyAddress,
            propertyType: appointmentsTable.propertyType,
            phone: appointmentsTable.phone,
          })
          .from(appointmentsTable)
          .leftJoin(teamMembersTable, dEq(teamMembersTable.id, appointmentsTable.assignedToId))
          .where(dOr(...conds))
          .orderBy(dDesc(appointmentsTable.scheduledAt), dDesc(appointmentsTable.createdAt))
          .limit(50);
      }),

    stats: protectedProcedure.query(async () => {
      return await db.getLeadCaptureStats();
    }),

    analytics: protectedProcedure.query(async () => {
      return await db.getLeadCaptureAnalytics();
    }),
  }),

  // AI Virtual Assistant router
  aiVa: router({
    saveCredentials: adminProcedure
      .input(
        z.object({
          service: z.enum(["vapi", "facebook", "google_business", "google_ads_config"] as const),
          credentials: z.record(z.string(), z.string()),
        })
      )
      .mutation(async ({ input }) => {
        // Store credentials securely (encrypted)
        const credentials = input.credentials as Record<string, string>;
        await db.saveAiVaCredentials(input.service, credentials);
        return { success: true };
      }),

    // SECURITY: returns only non-secret metadata (connected + which keys are
    // configured). Credential VALUES (tokens/keys/secrets) never leave the
    // server — see redactCredentials.
    getCredentials: protectedProcedure
      .input(z.object({ service: z.enum(["vapi", "facebook", "google_business", "google_ads_config"] as const) }))
      .query(async ({ input }) => {
        const creds = await db.getAiVaCredentials(input.service);
        return redactCredentials(input.service, creds);
      }),

    getAllCredentials: protectedProcedure
      .query(async () => {
        // Return non-secret status only — no raw or encrypted credential values.
        const services = ["vapi", "facebook", "google_business", "google_ads_config"] as const;
        const summaries = await Promise.all(
          services.map(async (service) => {
            const creds = await db.getAiVaCredentials(service);
            return redactCredentials(service, creds);
          })
        );
        // Only services that actually have credentials configured.
        return summaries.filter((s) => s.connected);
      }),

    // ── Social Lane (docs/social-lane-spec.md, owner build instruction #5) ──
    // Status panel: per-platform Connect / Manual-queue state, and the
    // env-driven kill-switch summary. Facebook/Instagram share one Meta
    // connection; GBP/Nextdoor/LinkedIn are manual-queue platforms (no write
    // API path here, or none that's verified live — see the spec's §0 pre-flight).
    socialLane: router({
      status: protectedProcedure.query(async () => {
        const [fbCreds, gbpCreds, laneState] = await Promise.all([
          db.getAiVaCredentials("facebook"),
          Promise.resolve(null),
          getSocialLaneState(),
        ]);
        const fbConnected = !!(fbCreds as Record<string, string>)?.accessToken;
        const igConnected = fbConnected && !!(fbCreds as Record<string, string>)?.instagramAccountId;
        const { getGbpTarget } = await import("./integrations/gbp");
        const savedGbp = await db.getAiVaCredentials("google_business");
        const gbpConnected = !!(savedGbp.accountId && savedGbp.locationId) || !!getGbpTarget();

        return {
          socialLaneEnabled: isSocialLaneEnabled(),
          circuitBreakerPaused: laneState.circuitBreakerPaused,
          circuitBreakerReason: laneState.circuitBreakerReason,
          platforms: {
            facebook: { mode: "connect" as const, connected: fbConnected },
            instagram: { mode: "connect" as const, connected: igConnected, note: "Shares the Facebook connection above." },
            google_business: {
              mode: gbpConnected ? "connect" : "manual" as const,
              connected: gbpConnected,
              note: "Uses shared Google OAuth and the configured Local SEO location. Connection requires a successful access check; automatic posting remains disabled until a controlled test succeeds.",
            },
            nextdoor: { mode: "manual" as const, connected: false, note: "No public posting API — always manual queue." },
            linkedin: { mode: "manual" as const, connected: false, note: "Company-page posting needs LinkedIn Community Management API approval — manual queue until granted." },
            youtube: { mode: "manual" as const, connected: false, note: "YouTube Shorts — manual upload until a YouTube OAuth connection is added." },
            apple_business: { mode: "manual" as const, connected: false, note: "Apple Business Connect Showcases — no posting API, always manual." },
            houzz: { mode: "manual" as const, connected: false, note: "Houzz project photos — no posting API, always manual. Consented job photos only." },
            pinterest: { mode: "manual" as const, connected: false, note: "Pinterest pins — manual until a Pinterest OAuth connection is added." },
          },
        };
      }),

      /** Read-only verification of the existing Google Business Profile posting connection.
       * Do not assume GBP access just because Search Console or Google Ads is connected.
       */
      /** Discover accounts and their locations using the existing shared Google grant. */
      discoverGoogleBusinessLocations: adminProcedure.query(async () => {
        const { describeGbpApiFailure } = await import("./services/gbp/apiError");
        const { getGbpAccessToken } = await import("./integrations/gbp");
        const token = await getGbpAccessToken();
        const headers = { Authorization: `Bearer ${token}` };
        const accounts: Array<{ name: string; accountName: string }> = [];
        let next = "";
        for (let i = 0; i < 10; i++) {
          const url = new URL("https://mybusinessaccountmanagement.googleapis.com/v1/accounts");
          url.searchParams.set("pageSize", "20");
          if (next) url.searchParams.set("pageToken", next);
          const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
          if (!res.ok) throw new Error(await describeGbpApiFailure(res, "Business Profile account discovery"));
          const json = await res.json() as { accounts?: Array<{ name: string; accountName?: string }>; nextPageToken?: string };
          accounts.push(...(json.accounts ?? []).map(a => ({ name: a.name, accountName: a.accountName ?? a.name })));
          next = json.nextPageToken ?? "";
          if (!next) break;
        }
        const locations: Array<{ accountId: string; locationId: string; title: string; accountName: string; address: string }> = [];
        for (const account of accounts) {
          let page = "";
          for (let i = 0; i < 10; i++) {
            const url = new URL(`https://mybusinessbusinessinformation.googleapis.com/v1/${account.name}/locations`);
            url.searchParams.set("readMask", "name,title,storefrontAddress");
            url.searchParams.set("pageSize", "100");
            if (page) url.searchParams.set("pageToken", page);
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
            if (!res.ok) {
              if (res.status === 403 || res.status === 404) break;
              throw new Error(await describeGbpApiFailure(res, "Business Profile locations lookup"));
            }
            const json = await res.json() as { locations?: Array<{ name: string; title?: string; storefrontAddress?: { addressLines?: string[]; locality?: string; administrativeArea?: string } }>; nextPageToken?: string };
            for (const loc of json.locations ?? []) {
              const accountId = account.name.replace(/^accounts\//, "");
              const locationId = loc.name.replace(/^locations\//, "");
              if (!/^\d+$/.test(accountId) || !/^\d+$/.test(locationId)) continue;
              locations.push({ accountId, locationId, title: loc.title ?? loc.name, accountName: account.accountName,
                address: [...(loc.storefrontAddress?.addressLines ?? []), loc.storefrontAddress?.locality, loc.storefrontAddress?.administrativeArea].filter(Boolean).join(", ") });
            }
            page = json.nextPageToken ?? "";
            if (!page) break;
          }
        }
        return { locations, accountsFound: accounts.length };
      }),

      /** Persist only user-selected non-secret IDs. Never select a business automatically. */
      selectGoogleBusinessLocation: adminProcedure
        .input(z.object({ accountId: z.string().regex(/^\d+$/), locationId: z.string().regex(/^\d+$/) }))
        .mutation(async ({ input }) => {
          const { getGbpAccessToken } = await import("./integrations/gbp");
          const token = await getGbpAccessToken();
          const url = `https://mybusinessbusinessinformation.googleapis.com/v1/locations/${input.locationId}?readMask=name,title`;
          const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000) });
          if (!response.ok) throw new Error(`Selected Business Profile location could not be verified (HTTP ${response.status}).`);
          const location = await response.json() as { name?: string; title?: string };
          if (location.name !== `locations/${input.locationId}`) throw new Error("Location ID mismatch");
          await db.saveAiVaCredentials("google_business", { accountId: input.accountId, locationId: input.locationId });
          return { saved: true, title: location.title ?? location.name ?? "" };
        }),

      verifyGoogleBusinessPosting: adminProcedure.query(async () => {
        const { getGbpTarget, getGbpAccessToken } = await import("./integrations/gbp");
        const selected = await db.getAiVaCredentials("google_business");
        const target = selected.accountId && selected.locationId ? { accountId: selected.accountId, locationId: selected.locationId, locationResource: `locations/${selected.locationId}` } : getGbpTarget();
        if (!target) return {
          ready: false, reason: "Existing Google connection found, but the Business Profile account/location target is not configured. Set GBP_ACCOUNT_ID and GBP_LOCATION_ID after verifying the correct profile.",
          locationName: null, missing: ["GBP_ACCOUNT_ID", "GBP_LOCATION_ID"],
        };
        try {
          const token = await getGbpAccessToken();
          const response = await fetch(
            `https://mybusinessbusinessinformation.googleapis.com/v1/${target.locationResource}?readMask=name,title`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000) },
          );
          if (!response.ok) return { ready: false, reason: `Shared Google connection cannot access configured Business Profile location (HTTP ${response.status}). Reconnect Google with Business Profile permission if needed.`, locationName: null, missing: [] };
          const location = await response.json() as { title?: string; name?: string };
          return { ready: true, reason: "Existing Google OAuth location access verified. A controlled local-post test is still required before automated publishing.", locationName: location.title ?? location.name ?? null, missing: [] };
        } catch (error) {
          return { ready: false, reason: `Shared Google OAuth access failed: ${error instanceof Error ? error.message.slice(0,150) : "unknown error"}`, locationName: null, missing: [] };
        }
      }),

      // Admin-only: build the Meta OAuth URL for the "Connect" button. Reuses
      // the SAME Meta app/token-exchange as the existing Meta Ads OAuth
      // connection (server/metaAds.ts), with posting-scoped permissions and
      // its own callback that saves under the "facebook" credential service.
      connectUrl: adminProcedure
        .input(z.object({ redirectUri: z.string().url() }))
        .query(({ input }) => {
          return { url: getMetaAuthUrl(input.redirectUri, SOCIAL_SCOPES) };
        }),
    }),

    listCallLogs: protectedProcedure
      .input(
        z.object({
          limit: z.number().optional().default(50),
          offset: z.number().optional().default(0),
        })
      )
      .query(async ({ input }) => {
        return await db.getCallLogs(input.limit, input.offset);
      }),

    listSmsConversations: protectedProcedure
      .input(
        z.object({
          limit: z.number().optional().default(50),
          offset: z.number().optional().default(0),
        })
      )
      .query(async ({ input }) => {
        return await db.getSmsConversations(input.limit, input.offset);
      }),

    listSocialPosts: protectedProcedure
      .input(
        z.object({
          status: z.enum(["draft", "scheduled", "posted", "failed"] as const).optional(),
          limit: z.number().optional().default(50),
          offset: z.number().optional().default(0),
        })
      )
      .query(async ({ input }) => {
        return await db.getSocialPosts(input.status, input.limit, input.offset);
      }),

    getAnalytics: protectedProcedure
      .input(
        z.object({
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return await db.getAiVaAnalytics(input.startDate, input.endDate);
      }),

    // Generate AI content for a social post
    generatePostContent: protectedProcedure
      .input(
        z.object({
          platform: z.enum(SOCIAL_PLATFORMS),
          contentType: z.enum(["hvac_tip", "rebate_alert", "seasonal_advice", "energy_savings", "faq", "customer_testimonial", "maintenance_reminder", "before_after"] as const),
        })
      )
      .mutation(async ({ input }) => {
        const result = await generateSocialPost(input.contentType, input.platform);
        return result;
      }),

    // Schedule a post (save to DB as scheduled)
    schedulePost: protectedProcedure
      .input(
        z.object({
          platform: z.enum(SOCIAL_PLATFORMS),
          content: z.string().min(1),
          contentType: z.string().optional(),
          scheduledAt: z.string(), // ISO string
          mediaUrls: z.array(z.string()).optional(),
        })
      )
      .mutation(async ({ input }) => {
        await db.createSocialPost({
          platform: input.platform,
          content: input.content,
          contentType: input.contentType,
          scheduledAt: new Date(input.scheduledAt),
          mediaUrls: input.mediaUrls ? JSON.stringify(input.mediaUrls) : null,
          status: "scheduled",
        });
        return { success: true };
      }),

    // Publish a post to the selected platform. Idempotent: reuses an existing
    // record and never creates a duplicate external post. Persists failures.
    publishPost: protectedProcedure
      .input(
        z.object({
          // Optional existing socialPosts row to publish/reuse (e.g. a scheduled post).
          id: z.number().int().optional(),
          platform: z.enum(SOCIAL_PLATFORMS),
          content: z.string().min(1),
          contentType: z.string().optional(),
          mediaUrls: z.array(z.string()).optional(),
          // Clicking "Publish" is an explicit human approval; defaults to approved.
          approved: z.boolean().optional().default(true),
        })
      )
      .mutation(async ({ input }) => {
        try {
          const result = await publishSocialPost({
            id: input.id,
            platform: input.platform,
            content: input.content,
            contentType: input.contentType,
            mediaUrls: input.mediaUrls,
            approved: input.approved,
          });
          return { success: result.status !== "failed", ...result };
        } catch (err) {
          if (err instanceof PublishError) throw new Error(err.message);
          throw err;
        }
      }),

    // Retry a failed post on its existing row (no duplicate post / row).
    retryPost: protectedProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => {
        try {
          const result = await retrySocialPost(input.id);
          return { success: result.status !== "failed", ...result };
        } catch (err) {
          if (err instanceof PublishError) throw new Error(err.message);
          throw err;
        }
      }),

    // Delete a scheduled post
    deletePost: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteSocialPost(input.id);
        return { success: true };
      }),

    // ── Marketing Publishing Canary (ADMIN ONLY, temporary) ──────────────────
    // Exercises the live publish path against ONE connected destination using
    // fixed, clearly-labeled test content. No real content, no schema change.
    canary: router({
      status: adminProcedure.query(async () => {
        return await marketingCanary.getStatus();
      }),

      runSuccess: adminProcedure
        .input(
          z.object({
            platform: z.enum(marketingCanary.CANARY_PLATFORMS),
            // The UI confirmation checkbox — must be explicitly true.
            confirmed: z.literal(true),
          })
        )
        .mutation(async ({ input, ctx }) => {
          try {
            return await marketingCanary.runSuccessCanary(input.platform, ctx.user?.id ?? null, input.confirmed);
          } catch (err) {
            if (err instanceof marketingCanary.CanaryError) throw new Error(err.message);
            throw err;
          }
        }),

      runFailureRetry: adminProcedure
        .input(
          z.object({
            platform: z.enum(marketingCanary.CANARY_PLATFORMS),
            confirmed: z.literal(true),
          })
        )
        .mutation(async ({ input, ctx }) => {
          try {
            return await marketingCanary.runFailureRetryCanary(input.platform, ctx.user?.id ?? null, input.confirmed);
          } catch (err) {
            if (err instanceof marketingCanary.CanaryError) throw new Error(err.message);
            throw err;
          }
        }),

      audit: adminProcedure.query(async () => {
        return await marketingCanary.getAudit();
      }),

      safetyChecks: adminProcedure.query(async () => {
        return await marketingCanary.runSafetyChecks();
      }),

      deleteExternal: adminProcedure
        .input(z.object({ id: z.number().int() }))
        .mutation(async ({ input }) => {
          try {
            return await marketingCanary.deleteCanaryExternal(input.id);
          } catch (err) {
            if (err instanceof marketingCanary.CanaryError) throw new Error(err.message);
            throw err;
          }
        }),
    }),
  }),

  // Lead Scoring endpoints
  leadScoring: router({
    
    // Get scored leads list
    getScoredLeads: protectedProcedure
      .input(
        z.object({
          priority: z.enum(["hot", "warm", "cold"] as const).optional(),
          limit: z.number().optional().default(50),
        })
      )
      .query(async ({ input }) => {
        return await db.getLeadsByPriority(input.priority, input.limit);
      }),

    // Get top leads by score
    getTopLeads: protectedProcedure
      .input(
        z.object({
          limit: z.number().optional().default(10),
        })
      )
      .query(async ({ input }) => {
        return await db.getTopLeads(input.limit);
      }),

    // Get lead score statistics
    getScoreStats: protectedProcedure
      .query(async () => {
        return await db.getLeadScoreStats();
      }),

    // Get lead interaction data for scoring
    getLeadInteractions: protectedProcedure
      .input(
        z.object({
          leadId: z.number(),
        })
      )
      .query(async ({ input }) => {
        return await db.getLeadInteractionData(input.leadId);
      }),

    // Manually recalculate lead score
    recalculateScore: protectedProcedure
      .input(
        z.object({
          leadId: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        // Get interaction data
        const interactions = await db.getLeadInteractionData(input.leadId);
        if (!interactions) {
          throw new Error("Lead not found");
        }

        // Import scoring service
        const { calculateLeadScore, calculatePriority } = await import("./services/leadScoring");

        // Calculate scores
        const callCount = interactions.calls?.length || 0;
        const smsCount = interactions.sms?.length || 0;
        const socialCount = interactions.social?.length || 0;

        const scoringData = {
          totalCalls: callCount,
          inboundCalls: interactions.calls?.filter(c => c.direction === 'inbound').length || 0,
          totalSms: smsCount,
          inboundSms: interactions.sms?.filter(s => s.direction === 'inbound').length || 0,
          socialInteractions: socialCount,
        };

        const breakdown = calculateLeadScore(scoringData);
        const priority = calculatePriority(breakdown.total);

        // Update database
        await db.updateLeadScore(
          input.leadId,
          breakdown.total,
          priority,
          JSON.stringify(breakdown),
          callCount + smsCount + socialCount
        );

        return { score: breakdown.total, priority, breakdown };
      }),
  }),

  // Appointments router (booked by Jessica or staff)
  appointments: router({
    list: protectedProcedure
      .input(z.object({
        limit: z.number().optional().default(100),
        offset: z.number().optional().default(0),
        status: z.enum(["pending", "confirmed", "completed", "cancelled", "rescheduled", "arrived"]).optional(),
        assignedToId: z.number().optional(),
        customerId: z.number().optional(),
        /** Filter on scheduledAt range (ISO strings) */
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
        /** Return only rows with NO scheduledAt (the backlog) */
        unscheduledOnly: z.boolean().optional(),
      }))
      .query(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) return [];
        const conditions = [];
        if (input.status) conditions.push(dEq(appointmentsTable.status, input.status));
        if (input.assignedToId) conditions.push(dEq(appointmentsTable.assignedToId, input.assignedToId));
        if (input.customerId) conditions.push(dEq(appointmentsTable.customerId, input.customerId));
        if (input.unscheduledOnly) conditions.push(dIsNull(appointmentsTable.scheduledAt));
        if (input.from) conditions.push(dGte(appointmentsTable.scheduledAt, new Date(input.from)));
        if (input.to) conditions.push(dLte(appointmentsTable.scheduledAt, new Date(input.to)));
        const where = conditions.length ? dAnd(...conditions) : undefined;
        return await dbi.select().from(appointmentsTable).where(where)
          .orderBy(dDesc(appointmentsTable.scheduledAt), dDesc(appointmentsTable.createdAt))
          .limit(input.limit).offset(input.offset);
      }),

    /** Active team members for the assignee dropdown. */
    assignees: protectedProcedure.query(async () => {
      const dbi = await db.getDb();
      if (!dbi) return [];
      return await dbi.select({ id: teamMembersTable.id, name: teamMembersTable.name })
        .from(teamMembersTable).where(dEq(teamMembersTable.status, "active"));
    }),

    /** Active team members WITH emails — for inviting coworkers as attendees (Task 8). */
    teamRoster: protectedProcedure.query(async () => {
      const dbi = await db.getDb();
      if (!dbi) return [];
      return await dbi
        .select({ id: teamMembersTable.id, name: teamMembersTable.name, email: teamMembersTable.email })
        .from(teamMembersTable)
        .where(dEq(teamMembersTable.status, "active"));
    }),

    /** Invited people + their invite status for one appointment (Task 8). */
    attendees: protectedProcedure
      .input(z.object({ appointmentId: z.number().int() }))
      .query(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) return [];
        return await dbi
          .select()
          .from(appointmentAttendeesTable)
          .where(dEq(appointmentAttendeesTable.appointmentId, input.appointmentId))
          .orderBy(appointmentAttendeesTable.id);
      }),

    /** Staff manual booking. Auto-links customer by phone; sends SMS confirmation. */
    create: protectedProcedure
      .input(z.object({
        fullName: z.string().min(1).max(255),
        phone: z.string().min(7).max(50),
        email: z.string().email().max(320).optional().nullable(),
        propertyAddress: z.string().max(1000).optional().nullable(),
        propertyType: z.enum(["residential", "commercial"]).default("residential"),
        appointmentType: z.enum(APPOINTMENT_TYPE_ENUM),
        /** Second dropdown (equipment/job), see shared/appointmentTypes.ts. */
        serviceType: z.string().max(100).optional().nullable(),
        jobType: z.enum(["service_call", "diagnostic", "repair", "maintenance", "installation", "replacement", "estimate", "commercial_hvac", "residential_hvac", "boiler", "furnace", "ac", "heat_pump", "mini_split", "rooftop_unit", "refrigeration", "other"]).optional().nullable(),
        priority: z.enum(["normal", "urgent", "emergency"]).default("normal"),
        source: z.enum(["website", "phone", "referral", "partner", "repeat_customer", "other"]).optional().nullable(),
        scheduledAt: z.string().datetime(),
        durationMinutes: z.number().int().min(15).max(480).default(60),
        assignedToId: z.number().int().optional().nullable(),
        /** Google reminder in minutes (15/30/60/120/1440); null = none. */
        reminderMinutes: z.number().int().min(0).max(10080).optional().nullable(),
        /** Attach a Google Meet link to the calendar event. */
        googleMeetRequested: z.boolean().default(false),
        customerId: z.number().int().optional().nullable(),
        propertyId: z.number().int().optional().nullable(),
        jobId: z.number().int().optional().nullable(),
        issueDescription: z.string().optional().nullable(),
        notes: z.string().optional().nullable(),
        /** Set false to skip the customer SMS (e.g. internal blocks) */
        sendConfirmation: z.boolean().default(true),
        /** Coworkers / external guests to invite (Task 8). */
        attendees: z.array(attendeeInputSchema).optional(),
        /** Auto-invite the customer at their email. */
        includeCustomer: z.boolean().default(true),
        /** Set false to skip calendar-event creation + invite emails. */
        sendInvites: z.boolean().default(true),
      }))
      .mutation(async ({ input, ctx }) => {
        const scheduled = new Date(input.scheduledAt);
        const dbi = await db.getDb();
        if (!dbi) throw new Error("Database not available");
        // Server-side normalization: resolve authoritative customer/property, validate
        // the propertyId↔customerId relationship, and backfill blank contact/address
        // fields. Phone auto-link runs first so phone-matched customers also resolve.
        const autoCustomerId = input.customerId ?? (await findCustomerIdByPhone(input.phone));
        const resolved = await resolveAppointmentContext(dbi, {
          customerId: autoCustomerId,
          propertyId: input.propertyId,
          fullName: input.fullName,
          phone: input.phone,
          email: input.email,
          propertyAddress: input.propertyAddress,
          propertyType: input.propertyType,
        });
        const customerId = resolved.customerId;
        const baseValues = {
          fullName: resolved.fullName ?? input.fullName,
          phone: resolved.phone ?? input.phone,
          email: resolved.email ?? undefined,
          propertyAddress: resolved.propertyAddress ?? undefined,
          propertyType: resolved.propertyType ?? input.propertyType,
          appointmentType: input.appointmentType,
          serviceType: input.serviceType ?? undefined,
          reminderMinutes: input.reminderMinutes ?? undefined,
          googleMeetRequested: input.googleMeetRequested,
          // Keep the legacy varchars in sync for anything still reading them
          preferredDate: scheduled.toLocaleDateString("en-US", { timeZone: "America/New_York" }),
          preferredTime: scheduled.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" }),
          scheduledAt: scheduled,
          durationMinutes: input.durationMinutes,
          jobType: input.jobType ?? undefined,
          priority: input.priority,
          source: input.source ?? undefined,
          assignedToId: input.assignedToId ?? undefined,
          customerId: resolved.customerId ?? undefined,
          jobId: input.jobId ?? undefined,
          issueDescription: input.issueDescription ?? undefined,
          notes: input.notes ?? undefined,
          status: "confirmed" as const,
          bookedBy: ctx.user?.name || ctx.user?.email || "staff",
        };

        // Forward-fill (NEW booking only): when the booking resolved to a customer
        // and carries a service address but no explicit property, REUSE a matching
        // same-customer property, or CREATE one ONLY when the typed address is
        // complete (Street+City+State+ZIP). An incomplete free-text line is NOT
        // auto-promoted — the appointment stays valid with a null propertyId for
        // staff to reconcile via appointments.linkProperty. Address-deduped,
        // idempotent, never cross-customer. Runs INSIDE the insert transaction; a
        // failure aborts the booking rather than silently dropping the link. Touches
        // no other/historical appointment (no bulk backfill).
        const { id, propertyId } = await dbi.transaction(async (tx) => {
          const linkedPropertyId =
            resolved.propertyId ??
            (customerId != null
              ? await forwardFillPropertyForBooking(
                  tx,
                  customerId,
                  resolved.propertyAddress ?? input.propertyAddress,
                  resolved.propertyType ?? input.propertyType,
                )
              : null);
          const insertResult = await tx
            .insert(appointmentsTable)
            .values({ ...baseValues, propertyId: linkedPropertyId ?? undefined });
          const insertId = Number((insertResult as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
          return { id: insertId, propertyId: linkedPropertyId };
        });
        // Values snapshot for the SMS/invite helpers below (they read address/type).
        const values = { ...baseValues, propertyId: propertyId ?? undefined };

        let smsSent = false;
        if (input.sendConfirmation) {
          const sms = await sendAppointmentConfirmationSms(values);
          smsSent = sms.sent;
        }

        // Attendees + calendar invites (Task 8) — best effort, never blocks the booking.
        let invitesSent = false;
        if (id > 0) {
          const attendees = normalizeAttendees((input.attendees ?? []) as AttendeeInput[], {
            customerEmail: input.includeCustomer ? input.email ?? undefined : undefined,
            customerName: input.fullName,
          });
          await replaceAttendees(id, attendees);
          if (input.sendInvites && attendees.length > 0) {
            await syncAppointmentInvites({ appointmentId: id });
            invitesSent = true;
          }
        }
        // Growth system (§2): a booking stops that contact's active lead cadence.
        // Fire-and-forget, best-effort — never blocks or fails the booking.
        void stopCadenceOnBooking(dbi, baseValues.phone).catch(() => {});
        return { id, customerId, propertyId: propertyId ?? null, smsSent, invitesSent };
      }),

    /**
     * User-driven reconciliation for an existing appointment: link a property to
     * it, either by choosing an EXISTING same-customer property (`propertyId`) or
     * CREATING one from an explicit address (`create`). This is the ONLY path that
     * links/creates a property for a historical appointment, and it runs only on an
     * explicit request — never as a side effect, never in bulk.
     *
     * Guarantees (server-validated, inside one transaction):
     *  - same-customer only — the property must belong to the appointment's customer
     *    (CONFLICT otherwise); never links across customers,
     *  - deduped — a create whose addressLine1 already exists for the customer reuses
     *    that property instead of duplicating,
     *  - idempotent — re-linking the same target rewrites the same propertyId,
     *  - an appointment with no customer is resolved by phone to a single existing
     *    customer (reported via `linkedCustomer`), else rejected — no ambiguous guesses.
     */
    linkProperty: protectedProcedure
      .input(
        z
          .object({
            appointmentId: z.number().int().positive(),
            propertyId: z.number().int().positive().optional(),
            create: z
              .object({
                addressLine1: z.string().min(1).max(255),
                addressLine2: z.string().max(255).optional().nullable(),
                city: z.string().max(120).optional().nullable(),
                state: z.string().max(10).optional().nullable(),
                zip: z.string().max(20).optional().nullable(),
                label: z.string().max(255).optional().nullable(),
                propertyType: z.enum(["residential", "commercial"]).optional(),
              })
              .optional(),
          })
          .refine(v => (v.propertyId == null) !== (v.create == null), {
            message: "Provide exactly one of propertyId or create.",
          }),
      )
      .mutation(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

        const appt = (
          await dbi.select().from(appointmentsTable).where(dEq(appointmentsTable.id, input.appointmentId)).limit(1)
        )[0];
        if (!appt) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found." });

        // Resolve the owning customer. A phone-only-matched appointment (customerId
        // NULL) is attached to that single customer as part of THIS explicit action;
        // reported via `linkedCustomer`. No match → reject rather than guess.
        let resolvedCustomerId: number;
        let linkedCustomer = false;
        if (appt.customerId != null) {
          resolvedCustomerId = appt.customerId;
        } else {
          const matched = await findCustomerIdByPhone(appt.phone);
          if (matched == null) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This appointment isn't linked to a customer yet. Link it to a customer before adding a property.",
            });
          }
          resolvedCustomerId = matched;
          linkedCustomer = true;
        }

        const result = await dbi.transaction(async (tx) => {
          let decision;
          if (input.propertyId != null) {
            const prop =
              (
                await tx
                  .select({ id: propertiesTable.id, customerId: propertiesTable.customerId })
                  .from(propertiesTable)
                  .where(dEq(propertiesTable.id, input.propertyId))
                  .limit(1)
              )[0] ?? null;
            decision = decidePropertyLink({ resolvedCustomerId, mode: "existing", existingProperty: prop });
          } else {
            const c = input.create!;
            const dedupeMatchId = await findPropertyByAddress(tx, resolvedCustomerId, c.addressLine1);
            decision = decidePropertyLink({ resolvedCustomerId, mode: "create", dedupeMatchId });
          }

          let propertyId: number;
          let createdProperty = false;
          if (decision.action === "link") {
            propertyId = decision.propertyId;
          } else {
            const c = input.create!;
            const hasAny =
              (
                await tx
                  .select({ id: propertiesTable.id })
                  .from(propertiesTable)
                  .where(dEq(propertiesTable.customerId, resolvedCustomerId))
                  .limit(1)
              ).length > 0;
            const ins = await tx.insert(propertiesTable).values({
              customerId: resolvedCustomerId,
              label: c.label ?? null,
              addressLine1: c.addressLine1.trim(),
              addressLine2: c.addressLine2 ?? null,
              city: c.city ?? null,
              state: c.state ?? null,
              zip: c.zip ?? null,
              propertyType:
                c.propertyType ?? (appt.propertyType as "residential" | "commercial" | null) ?? "residential",
              isPrimary: !hasAny,
            });
            propertyId = Number((ins as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
            createdProperty = true;
          }

          // Write the link (+ the resolved customer if it was NULL). Idempotent; the
          // linked property's address becomes the authoritative propertyAddress.
          const propRow = (
            await tx.select().from(propertiesTable).where(dEq(propertiesTable.id, propertyId)).limit(1)
          )[0];
          await tx
            .update(appointmentsTable)
            .set({ customerId: resolvedCustomerId, propertyId, propertyAddress: formatPropertyAddress(propRow) })
            .where(dEq(appointmentsTable.id, appt.id));

          return { propertyId, createdProperty };
        });

        return {
          appointmentId: appt.id,
          customerId: resolvedCustomerId,
          propertyId: result.propertyId,
          createdProperty: result.createdProperty,
          linkedCustomer,
        };
      }),

    /** Staff edit — any field. Sends reschedule SMS when scheduledAt changes. */
    update: protectedProcedure
      .input(z.object({
        id: z.number().int(),
        fullName: z.string().min(1).max(255).optional(),
        phone: z.string().min(7).max(50).optional(),
        email: z.string().email().max(320).optional().nullable(),
        propertyAddress: z.string().max(1000).optional().nullable(),
        propertyType: z.enum(["residential", "commercial"]).optional(),
        appointmentType: z.enum(APPOINTMENT_TYPE_ENUM).optional(),
        serviceType: z.string().max(100).optional().nullable(),
        reminderMinutes: z.number().int().min(0).max(10080).optional().nullable(),
        googleMeetRequested: z.boolean().optional(),
        jobType: z.enum(["service_call", "diagnostic", "repair", "maintenance", "installation", "replacement", "estimate", "commercial_hvac", "residential_hvac", "boiler", "furnace", "ac", "heat_pump", "mini_split", "rooftop_unit", "refrigeration", "other"]).optional().nullable(),
        priority: z.enum(["normal", "urgent", "emergency"]).optional(),
        source: z.enum(["website", "phone", "referral", "partner", "repeat_customer", "other"]).optional().nullable(),
        scheduledAt: z.string().datetime().optional(),
        durationMinutes: z.number().int().min(15).max(480).optional(),
        assignedToId: z.number().int().optional().nullable(),
        customerId: z.number().int().optional().nullable(),
        propertyId: z.number().int().optional().nullable(),
        issueDescription: z.string().optional().nullable(),
        notes: z.string().optional().nullable(),
        status: z.enum(["pending", "confirmed", "completed", "cancelled", "rescheduled", "arrived"]).optional(),
        sendConfirmation: z.boolean().default(true),
        /** When provided, REPLACES the attendee list (Task 8). Omit to leave unchanged. */
        attendees: z.array(attendeeInputSchema).optional(),
        /** Auto-invite the customer at their email when replacing attendees. */
        includeCustomer: z.boolean().default(true),
        /** Set false to skip re-syncing the calendar event + invites. */
        sendInvites: z.boolean().default(true),
      }))
      .mutation(async ({ input }) => {
        const dbi = await db.getDb();
        if (!dbi) throw new Error("Database not available");
        const existing = (await dbi.select().from(appointmentsTable).where(dEq(appointmentsTable.id, input.id)).limit(1))[0];
        if (!existing) throw new Error("Appointment not found");

        const { id, sendConfirmation, scheduledAt, attendees: attendeesInput, sendInvites, includeCustomer, ...rest } = input;
        const patch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rest)) {
          if (v !== undefined) patch[k] = v;
        }

        let rescheduled = false;
        if (scheduledAt) {
          const newDate = new Date(scheduledAt);
          rescheduled = !existing.scheduledAt || newDate.getTime() !== new Date(existing.scheduledAt).getTime();
          patch.scheduledAt = newDate;
          patch.preferredDate = newDate.toLocaleDateString("en-US", { timeZone: "America/New_York" });
          patch.preferredTime = newDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
          if (rescheduled && !patch.status && existing.scheduledAt) patch.status = "rescheduled";
        }

        // Re-run auto-link if phone changed and no explicit customerId given
        if (patch.phone && input.customerId === undefined && !existing.customerId) {
          const linked = await findCustomerIdByPhone(patch.phone as string);
          if (linked) patch.customerId = linked;
        }

        // When a customer/property linkage is being set, validate the
        // propertyId↔customerId relationship (reject mismatches) and backfill the
        // location from the linked property if the user didn't type one.
        if (input.propertyId !== undefined || input.customerId !== undefined) {
          const effCustomerId = input.customerId !== undefined ? input.customerId : ((patch.customerId as number | undefined) ?? existing.customerId ?? null);
          const effPropertyId = input.propertyId !== undefined ? input.propertyId : (existing.propertyId ?? null);
          const resolved = await resolveAppointmentContext(dbi, {
            customerId: effCustomerId,
            propertyId: effPropertyId,
            fullName: (patch.fullName as string) ?? existing.fullName,
            phone: (patch.phone as string) ?? existing.phone,
            email: (patch.email as string | null) ?? existing.email,
            propertyAddress: (patch.propertyAddress as string | null) ?? existing.propertyAddress,
            propertyType: (patch.propertyType as "residential" | "commercial") ?? existing.propertyType,
          });
          patch.customerId = resolved.customerId ?? null;
          patch.propertyId = resolved.propertyId ?? null;
          // When a property is linked, its authoritative address ALWAYS wins — even over a
          // typed value in this patch. Otherwise only backfill a blank address.
          if (resolved.propertyId != null) patch.propertyAddress = resolved.propertyAddress ?? null;
          else if (patch.propertyAddress === undefined && resolved.propertyAddress) patch.propertyAddress = resolved.propertyAddress;
          if (resolved.propertyType) patch.propertyType = resolved.propertyType;
        }

        if (Object.keys(patch).length > 0) {
          await dbi.update(appointmentsTable).set(patch).where(dEq(appointmentsTable.id, id));
        }

        let smsSent = false;
        if (rescheduled && sendConfirmation) {
          const merged = { ...existing, ...patch } as typeof existing;
          const sms = await sendAppointmentConfirmationSms(merged, { isReschedule: Boolean(existing.scheduledAt) });
          smsSent = sms.sent;
        }

        // Attendees + calendar sync (Task 8) — best effort, never blocks the edit.
        if (attendeesInput !== undefined) {
          const normalized = normalizeAttendees(attendeesInput as AttendeeInput[], {
            customerEmail: includeCustomer
              ? (patch.email as string | undefined) ?? existing.email ?? undefined
              : undefined,
            customerName: (patch.fullName as string | undefined) ?? existing.fullName,
          });
          await replaceAttendees(id, normalized);
        }
        if (sendInvites) {
          const nowCancelled = patch.status === "cancelled" && existing.status !== "cancelled";
          if (nowCancelled) {
            await syncAppointmentInvites({ appointmentId: id, cancel: true });
          } else if (attendeesInput !== undefined || rescheduled || Object.keys(patch).length > 0) {
            await syncAppointmentInvites({ appointmentId: id });
          }
        }
        return { success: true, rescheduled, smsSent };
      }),

    stats: protectedProcedure.query(async () => {
      return await db.getAppointmentStats();
    }),

    weeklyTrend: protectedProcedure.query(async () => {
      return await db.getWeeklyAppointmentCounts(8);
    }),

    updateStatus: protectedProcedure
      .input(z.object({
        id: z.number(),
        status: z.enum(["pending", "confirmed", "completed", "cancelled", "rescheduled", "arrived"]),
      }))
      .mutation(async ({ input }) => {
        await db.updateAppointmentStatus(input.id, input.status);
        // Cancel the Google event / send cancellation ICS when cancelled (Task 8).
        if (input.status === "cancelled") {
          await syncAppointmentInvites({ appointmentId: input.id, cancel: true });
        }
        // Growth system review engine (§5) — trigger on appointment completion.
        // Fire-and-forget, idempotent (UNIQUE appointmentId); never blocks this mutation.
        if (input.status === "completed") {
          const dbi = await db.getDb();
          if (dbi) void ensureReviewRequestForAppointment(dbi, input.id);
        }
        return { success: true };
      }),

    /**
     * Field App (mobile) feed — today's appointments assigned to the logged-in
     * team member, oldest-first (the day's running order). Joins the linked
     * customer (companyName/displayName) and the assigned technician's name so
     * the phone card needs no extra round-trips. Read-only; never touches
     * QuickBooks, Google Calendar, or the core CRM schema.
     */
    fieldToday: protectedProcedure
      .input(z.object({ now: z.string().datetime().optional() }).optional())
      .query(async ({ input, ctx }) => {
        const memberId = resolveTeamMemberId(ctx.user);
        // Manus OAuth users have no field assignments → empty feed (not an error).
        if (memberId == null) return { memberId: null, appointments: [] as const };

        const dbi = await db.getDb();
        if (!dbi) return { memberId, appointments: [] as const };

        const now = input?.now ? new Date(input.now) : new Date();
        const { start, endExclusive } = dayRangeInTimeZone(now);

        const rows = await dbi
          .select({
            id: appointmentsTable.id,
            scheduledAt: appointmentsTable.scheduledAt,
            durationMinutes: appointmentsTable.durationMinutes,
            appointmentType: appointmentsTable.appointmentType,
            serviceType: appointmentsTable.serviceType,
            status: appointmentsTable.status,
            priority: appointmentsTable.priority,
            fullName: appointmentsTable.fullName,
            phone: appointmentsTable.phone,
            propertyAddress: appointmentsTable.propertyAddress,
            notes: appointmentsTable.notes,
            issueDescription: appointmentsTable.issueDescription,
            customerId: appointmentsTable.customerId,
            jobId: appointmentsTable.jobId,
            assignedToId: appointmentsTable.assignedToId,
            companyName: customersTable.companyName,
            customerDisplayName: customersTable.displayName,
            technicianName: teamMembersTable.name,
          })
          .from(appointmentsTable)
          .leftJoin(customersTable, dEq(appointmentsTable.customerId, customersTable.id))
          .leftJoin(teamMembersTable, dEq(appointmentsTable.assignedToId, teamMembersTable.id))
          .where(
            dAnd(
              dEq(appointmentsTable.assignedToId, memberId),
              dGte(appointmentsTable.scheduledAt, start),
              dLt(appointmentsTable.scheduledAt, endExclusive),
            ),
          )
          .orderBy(dAsc(appointmentsTable.scheduledAt));

        return { memberId, appointments: rows };
      }),

    /**
     * Field App (mobile) "My Jobs" dashboard feed — a technician's appointments
     * split into Overdue / Today / Upcoming / Completed Today (see
     * shared/fieldApp.ts → categorizeFieldJobs). Read-only; never touches
     * QuickBooks, Google Calendar, SMS, or the core CRM schema.
     *
     * Scoping & permissions:
     *   - A technician always sees only their own assigned work
     *     (resolveTeamMemberId(ctx.user)).
     *   - An admin (ctx.user.role === "admin") may preview another technician by
     *     passing `technicianId`. For non-admins `technicianId` is ignored, so a
     *     technician can never read another's board — enforced here on the server.
     *
     * Query is bounded to [today − 60d, today + 90d] so it stays a small,
     * index-friendly window; categorizeFieldJobs drops cancelled/unscheduled rows.
     */
    fieldJobs: protectedProcedure
      .input(
        z
          .object({
            now: z.string().datetime().optional(),
            technicianId: z.number().int().positive().optional(),
          })
          .optional(),
      )
      .query(async ({ input, ctx }) => {
        const callerMemberId = resolveTeamMemberId(ctx.user);
        const isAdmin = ctx.user?.role === "admin";

        // Admins may preview a chosen technician; everyone else is pinned to self.
        const viewingMemberId =
          isAdmin && input?.technicianId ? input.technicianId : callerMemberId;

        const emptySections = { overdue: [], today: [], upcoming: [], completedToday: [] } as const;

        // OAuth/admin with no team profile and no selection → nothing to show yet
        // (the client surfaces the technician picker for admins).
        if (viewingMemberId == null) {
          return {
            memberId: callerMemberId,
            viewingMemberId: null,
            isAdmin,
            technicianName: null,
            sections: emptySections,
          };
        }

        const dbi = await db.getDb();
        if (!dbi) {
          return {
            memberId: callerMemberId,
            viewingMemberId,
            isAdmin,
            technicianName: null,
            sections: emptySections,
          };
        }

        const now = input?.now ? new Date(input.now) : new Date();
        const { start, endExclusive } = dayRangeInTimeZone(now);
        const DAY = 24 * 60 * 60 * 1000;
        const windowStart = new Date(start.getTime() - 60 * DAY); // overdue lookback
        const windowEnd = new Date(endExclusive.getTime() + 90 * DAY); // upcoming lookahead

        const rows = await dbi
          .select({
            id: appointmentsTable.id,
            scheduledAt: appointmentsTable.scheduledAt,
            durationMinutes: appointmentsTable.durationMinutes,
            appointmentType: appointmentsTable.appointmentType,
            serviceType: appointmentsTable.serviceType,
            status: appointmentsTable.status,
            priority: appointmentsTable.priority,
            fullName: appointmentsTable.fullName,
            phone: appointmentsTable.phone,
            propertyAddress: appointmentsTable.propertyAddress,
            notes: appointmentsTable.notes,
            issueDescription: appointmentsTable.issueDescription,
            customerId: appointmentsTable.customerId,
            jobId: appointmentsTable.jobId,
            assignedToId: appointmentsTable.assignedToId,
            companyName: customersTable.companyName,
            customerDisplayName: customersTable.displayName,
            technicianName: teamMembersTable.name,
          })
          .from(appointmentsTable)
          .leftJoin(customersTable, dEq(appointmentsTable.customerId, customersTable.id))
          .leftJoin(teamMembersTable, dEq(appointmentsTable.assignedToId, teamMembersTable.id))
          .where(
            dAnd(
              dEq(appointmentsTable.assignedToId, viewingMemberId),
              dGte(appointmentsTable.scheduledAt, windowStart),
              dLt(appointmentsTable.scheduledAt, windowEnd),
            ),
          )
          .orderBy(dAsc(appointmentsTable.scheduledAt));

        // Resolve the viewed technician's name even when they have zero jobs
        // (so the admin preview banner can name them).
        const technicianName =
          rows.find(r => r.technicianName)?.technicianName ??
          (
            await dbi
              .select({ name: teamMembersTable.name })
              .from(teamMembersTable)
              .where(dEq(teamMembersTable.id, viewingMemberId))
              .limit(1)
          )[0]?.name ??
          null;

        return {
          memberId: callerMemberId,
          viewingMemberId,
          isAdmin,
          technicianName,
          sections: categorizeFieldJobs(rows, now),
        };
      }),
  }),

  // AI Scripts management router
  aiScripts: router({
    create: protectedProcedure
      .input(
        z.object({
          title: z.string().min(1),
          category: z.enum(["master", "residential", "commercial", "vrv_vrf", "objections", "custom"]),
          content: z.string().min(1),
          isActive: z.boolean().default(true),
        })
      )
      .mutation(async ({ input }) => {
        await db.createAiScript(input);
        return { success: true };
      }),

    getAll: protectedProcedure.query(async () => {
      return await db.getAllAiScripts();
    }),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        return await db.getAiScriptById(input.id);
      }),

    getByCategory: protectedProcedure
      .input(z.object({ category: z.string() }))
      .query(async ({ input }) => {
        return await db.getAiScriptsByCategory(input.category);
      }),

    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          title: z.string().min(1).optional(),
          category: z.enum(["master", "residential", "commercial", "vrv_vrf", "objections", "custom"]).optional(),
          content: z.string().min(1).optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...updates } = input;
        await db.updateAiScript(id, updates);
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteAiScript(input.id);
        return { success: true };
      }),
  }),

  // Webhook endpoints for external services
  // PUBLIC by design: called by external services (Vapi, Telnyx) that cannot
  // hold a session. Payload validation is the auth boundary here.
  webhooks: router({

    // Vapi voice AI webhook (raw call events → callLogs).
    // COMPATIBILITY-STAGE auth: a Bearer <VAPI_WEBHOOK_SECRET> guard runs as
    // middleware BEFORE input parsing. During the Vapi-dashboard transition
    // (VAPI_WEBHOOK_AUTH_ENFORCED not set) a MISSING header is temporarily
    // accepted-and-logged so live call logging is not dropped, but an explicitly
    // wrong/malformed credential is always rejected. Once the dashboard sends the
    // header and VAPI_WEBHOOK_AUTH_ENFORCED=true is set, this fails closed.
    // See integrations/vapiWebhookAuth.ts — remove that module once enforced.
    vapi: publicProcedure
      .use(async ({ ctx, next }) => {
        const decision = evaluateVapiWebhookAuth(ctx.req?.headers?.authorization);
        logVapiWebhookAuth(decision);
        if (decision.outcome === "reject") {
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
        }
        return next();
      })
      .input(z.any())
      .mutation(async ({ input }) => {
        await handleVapiWebhook(input);
        return { success: true };
      }),

    // Vapi tool-calls webhook (Jessica's canonical tools: bookHVAC / rescheduleHVAC / getCallerInfo / sendReferralLink)
    // AuthN runs as middleware — BEFORE input parsing or any tool execution — so an
    // unauthenticated caller can never reach the dispatcher. Reuses VAPI_WEBHOOK_SECRET
    // via `Authorization: Bearer <secret>` (constant-time; fail-closed if unset).
    vapiTools: publicProcedure
      .use(async ({ ctx, next }) => {
        const auth = authenticateVapiToolCall(ctx.req?.headers?.authorization);
        if (!auth.ok) {
          if (auth.reason === "not_configured") {
            console.error(
              "[VapiTools] VAPI_WEBHOOK_SECRET not configured — refusing tool-calls webhook (fail-closed)",
            );
          }
          // Never reveal whether the failure was config vs. bad credential.
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
        }
        return next();
      })
      .input(z.any())
      .mutation(async ({ input }) => {
        const result = await handleVapiToolCalls(input);
        return result;
      }),

    // AI VA inbound SMS webhook (Telnyx). Records the inbound text to the AI VA
    // conversation inbox and returns an acknowledgement reply.
    aiVaSmsInbound: publicProcedure
      .input(z.any())
      .mutation(async ({ input }) => {
        const response = await handleIncomingSms(input);
        return { response };
      }),
  }),

  // Marketing Autopilot — autonomous campaign engine
  autopilot: router({
    analyze: protectedProcedure.query(async () => {
      return await runCampaignAnalysis();
    }),

    // Refresh analysis on demand
    refresh: protectedProcedure.mutation(async () => {
      return await runCampaignAnalysis();
    }),
  }),
});

export type AppRouter = typeof appRouter;
