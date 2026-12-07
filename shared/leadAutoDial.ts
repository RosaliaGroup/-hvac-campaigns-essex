/**
 * Pure rules for the web-lead Jessica dial. No database and no network.
 *
 * The live call is still placed by the growth cadence (one dialer). These
 * helpers decide whether that call may go out, what Vapi body to send, and
 * whether a missed connection gets one booking-link text.
 */

import { BLOCKED_EMAIL_DOMAINS } from "./spamGuard";
import { isWithinAutoDialHours, nextAutoDialWindowStart } from "./autoDialHours";
import type { ConsentStatus } from "./growthConsent";
import { isAutomatedContactAllowed } from "./growthConsent";

/** Mechanical Outbound assistant. The live first message uses {{lead_name}}. */
export const MECHANICAL_OUTBOUND_ASSISTANT_ID = "0f768c27-dd34-4543-bc86-5d83f12d5b09";

/** Cadence campaign for form / landing-page / ads leads. Missed-call callbacks use a different campaign. */
export const WEB_LEAD_CAMPAIGN = "lead_cadence";

const DIAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const CALL_RETRY_MS = 5 * 60 * 1000;

const TEST_EMAIL_DOMAINS = new Set<string>([
  ...BLOCKED_EMAIL_DOMAINS,
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "test.test",
]);

/** Company numbers we must never dial (same set as server/services/smsAutoReply.ts). */
const OWN_NUMBER_LAST10 = new Set([
  "8624239396",
  "2014496850",
  "6462269189",
  "8624191763",
  "5516007027",
  "8627819108",
]);

export function isAutoDialEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.VAPI_AUTO_DIAL_ENABLED ?? "").trim().toLowerCase() === "true";
}

/**
 * True only for the existing web-lead cadence call. Missed-call and quiet
 * follow-up calls stay on the original dialer so they are not placed twice
 * and do not pick up the install/replacement first message.
 */
export function shouldUseLeadAutoDial(args: {
  enabled: boolean;
  campaignType: string;
  leadTable?: string | null;
  leadId?: number | null;
}): boolean {
  return args.enabled
    && args.campaignType === WEB_LEAD_CAMPAIGN
    && args.leadTable === "leadCaptures"
    && typeof args.leadId === "number"
    && args.leadId > 0;
}

/** US E.164. Ten digits, or eleven starting with 1. Anything else is unusable. */
export function toUsE164(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export function phoneLast10(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/\D/g, "").slice(-10);
}

export function isOwnCompanyNumber(raw: string | null | undefined): boolean {
  const last10 = phoneLast10(raw);
  return last10.length === 10 && OWN_NUMBER_LAST10.has(last10);
}

/** First name for {{lead_name}}. Falls back to the first token of the full name. */
export function leadNameForPrompt(lead: { firstName?: string | null; name?: string | null }): string {
  const first = (lead.firstName ?? "").trim();
  if (first) return first.split(/\s+/)[0];
  const name = (lead.name ?? "").trim();
  if (name) return name.split(/\s+/)[0];
  return "there";
}

export interface LeadDialFacts {
  phone: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  message?: string | null;
  notes?: string | null;
  captureType?: string | null;
  pageUrl?: string | null;
  consent: ConsentStatus;
  /** This lead already has a Vapi call id. */
  alreadyDialed: boolean;
  /** Some call to this phone was placed in the last 24 hours. */
  recentPhoneDial: boolean;
  optedOut: boolean;
  /** National DNC hit. null = unknown (do not block). */
  nationalDnc: boolean | null;
}

/**
 * Why this lead must not be dialed, or null when the only remaining question
 * is the clock and the credentials. Does not look at the hours window.
 */
export function leadSkipReason(lead: LeadDialFacts): string | null {
  if (lead.alreadyDialed) return "already_dialed";
  if (lead.recentPhoneDial) return "duplicate_24h";
  if (lead.optedOut) return "opted_out";
  if (lead.nationalDnc === true) return "national_dnc";
  if (!isAutomatedContactAllowed(lead.consent)) return "consent_unknown";

  const blob = [lead.firstName, lead.lastName, lead.name, lead.email, lead.message, lead.notes]
    .filter((part) => !!part && String(part).trim())
    .join("\n");
  if (/\bdo[- ]?not[- ]?call\b|\bDNC\b/i.test(blob)) return "do_not_call";
  if (/test lead:\s*dummy data/i.test(blob) || /\b(not a real customer|spam lead|test lead)\b/i.test(blob)) {
    return "test_or_spam";
  }
  const email = (lead.email ?? "").trim().toLowerCase();
  const domain = email.includes("@") ? email.slice(email.lastIndexOf("@") + 1) : "";
  const local = email.includes("@") ? email.slice(0, email.lastIndexOf("@")) : "";
  if (domain && TEST_EMAIL_DOMAINS.has(domain)) return "test_or_spam";
  if (/^(test|spam|fake|asdf)(\+|$)/i.test(local)) return "test_or_spam";
  const displayName = [lead.firstName, lead.lastName, lead.name].filter(Boolean).join(" ").trim();
  if (/^(test|spam|asdf|fake)\b/i.test(displayName)) return "test_or_spam";

  const e164 = toUsE164(lead.phone);
  if (!e164) return "invalid_phone";
  if (isOwnCompanyNumber(e164)) return "company_number";
  // NANP 555 exchanges are fictional. Real leads don't come from them.
  if (phoneLast10(e164).slice(3, 6) === "555") return "test_or_spam";
  return null;
}

export interface VapiCreateCallBody {
  assistantId: string;
  phoneNumberId: string;
  customer: { number: string; name: string };
  assistantOverrides: { variableValues: Record<string, string> };
  metadata: { purpose: string; leadId: string };
}

export function buildVapiCreateCallBody(args: {
  assistantId?: string;
  phoneNumberId: string;
  lead: LeadDialFacts;
  leadId: number;
  purpose: string;
}): VapiCreateCallBody {
  const leadName = leadNameForPrompt(args.lead);
  const to = toUsE164(args.lead.phone) as string;
  return {
    assistantId: args.assistantId ?? MECHANICAL_OUTBOUND_ASSISTANT_ID,
    phoneNumberId: args.phoneNumberId,
    customer: { number: to, name: leadName },
    // No firstMessage here. The assistant's own first message reads {{lead_name}}.
    assistantOverrides: {
      variableValues: {
        lead_name: leadName,
        lead_source: (args.lead.captureType ?? "").slice(0, 80),
        lead_email: (args.lead.email ?? "").slice(0, 120),
        lead_page: (args.lead.pageUrl ?? "").slice(0, 180),
        lead_need: (args.lead.message ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      },
    },
    metadata: { purpose: args.purpose.slice(0, 80), leadId: String(args.leadId) },
  };
}

export type DialDecision =
  | { action: "dial"; to: string; body: VapiCreateCallBody }
  | { action: "hold"; until: Date; reason: "outside_hours" }
  | { action: "skip"; reason: string }
  | { action: "not_configured" };

export function evaluateLeadAutoDial(args: {
  now: Date;
  lead: LeadDialFacts;
  leadId: number;
  purpose: string;
  apiKey: string | null;
  phoneNumberId: string | null;
  assistantId?: string | null;
}): DialDecision {
  const skip = leadSkipReason(args.lead);
  if (skip) return { action: "skip", reason: skip };
  if (!isWithinAutoDialHours(args.now)) {
    return { action: "hold", until: nextAutoDialWindowStart(args.now), reason: "outside_hours" };
  }
  const apiKey = args.apiKey?.trim() ?? "";
  const phoneNumberId = args.phoneNumberId?.trim() ?? "";
  if (!apiKey || !phoneNumberId) return { action: "not_configured" };
  const body = buildVapiCreateCallBody({
    assistantId: args.assistantId?.trim() || MECHANICAL_OUTBOUND_ASSISTANT_ID,
    phoneNumberId,
    lead: args.lead,
    leadId: args.leadId,
    purpose: args.purpose,
  });
  return { action: "dial", to: body.customer.number, body };
}

export function isRecentDial(dialedAt: Date | null | undefined, now: Date, windowMs = DIAL_WINDOW_MS): boolean {
  if (!dialedAt) return false;
  const t = dialedAt instanceof Date ? dialedAt.getTime() : new Date(dialedAt).getTime();
  if (!Number.isFinite(t)) return false;
  const age = now.getTime() - t;
  return age >= 0 && age < windowMs;
}

/**
 * A failed Vapi attempt is retried once, five minutes later, then parked.
 * The task leaves the open set so the 60-second poller cannot redial every minute.
 * No email is sent from this decision.
 */
export function nextCallFailureState(lastError: string | null | undefined, error: string, now: Date):
  | { status: "held"; dueAt: Date; lastError: string }
  | { status: "failed"; lastError: string } {
  const message = (error || "Vapi outbound call failed").slice(0, 480);
  if ((lastError ?? "").startsWith("retry ")) {
    return { status: "failed", lastError: message.slice(0, 500) };
  }
  return {
    status: "held",
    dueAt: new Date(now.getTime() + CALL_RETRY_MS),
    lastError: `retry 1: ${message}`.slice(0, 500),
  };
}

export type CallEndClass = "answered" | "no_answer" | "voicemail" | "failed" | "unknown";

/** Map a Vapi endedReason onto the follow-up rule. Unknown reasons do not get a text. */
export function classifyCallEnd(endedReason: string | null | undefined): CallEndClass {
  const reason = (endedReason ?? "").toLowerCase().trim();
  if (!reason) return "unknown";
  if (reason.includes("voicemail")) return "voicemail";
  if (
    reason.includes("did-not-answer")
    || reason.includes("no-answer")
    || reason.includes("customer-busy")
    || reason.includes("silence-timed-out")
  ) return "no_answer";
  if (reason.includes("failed") || reason.includes("error")) return "failed";
  if (
    reason.includes("customer-ended")
    || reason.includes("assistant-ended")
    || reason.includes("assistant-said-end-call")
    || reason.includes("assistant-forwarded")
    || reason.includes("exceeded-max-duration")
  ) return "answered";
  return "unknown";
}

export function unconnectedOutcome(ended: CallEndClass): "no_answer" | "voicemail" | "failed" | null {
  if (ended === "no_answer" || ended === "voicemail" || ended === "failed") return ended;
  return null;
}

/**
 * One text when Jessica does not connect. Installations and replacements and
 * the free in-home assessment only. No prices, financing, 24/7, or repair offers.
 */
export function buildUnconnectedFollowUpSms(name: string | null | undefined, formUrl: string): string {
  const who = leadNameForPrompt({ firstName: name, name });
  const greeting = who === "there" ? "Hi" : `Hi ${who}`;
  return `Mechanical Enterprise: ${greeting}, we tried to reach you about a heating or cooling installation or replacement. Book a free in-home assessment here: ${formUrl} Reply STOP to opt out.`;
}

export function followUpPlan(args: {
  endedReason: string | null;
  alreadySent: boolean;
  withinTextHours: boolean;
}): { action: "none" } | { action: "wait" } | { action: "send"; outcome: "no_answer" | "voicemail" | "failed" } {
  const outcome = unconnectedOutcome(classifyCallEnd(args.endedReason));
  if (!outcome || args.alreadySent) return { action: "none" };
  if (!args.withinTextHours) return { action: "wait" };
  return { action: "send", outcome };
}
