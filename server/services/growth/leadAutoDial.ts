/**
 * Web-lead half of the ONE Jessica dialer (makeGrowthOutboundCall).
 *
 * Form, landing-page, popup, quote, and Meta leads already enroll in the
 * growth cadence. The day-0 call task is what dialed Facebook leads. When
 * VAPI_AUTO_DIAL_ENABLED=true, that same task is placed here instead of the
 * older /call/phone request: one call, Mechanical Outbound, {{lead_name}},
 * the narrower hours window, and one booking-link text if nobody connects.
 *
 * The flag defaults off. While it is off this module is not used, and the
 * existing cadence call is unchanged. Nothing here sends "New task" email.
 */
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb, createCallLog } from "../../db";
import { getCallDetails } from "../../integrations/vapi";
import { growthTouches, leadCaptures } from "../../../drizzle/schema";
import { getDncScrubProvider } from "../../../shared/dncScrubProvider";
import type { ConsentStatus } from "../../../shared/growthConsent";
import { isWithinTextingHours } from "../../../shared/callingHours";
import {
  MECHANICAL_OUTBOUND_ASSISTANT_ID,
  buildUnconnectedFollowUpSms,
  classifyCallEnd,
  evaluateLeadAutoDial,
  isAutoDialEnabled,
  phoneLast10,
  unconnectedOutcome,
  type LeadDialFacts,
  type VapiCreateCallBody,
} from "../../../shared/leadAutoDial";
import { isPhoneOptedOut } from "../smsOutbound";
import { buildFormUrl } from "../vapiSendForm";
import { recordGrowthTouch } from "./touchLedger";
import { sendGrowthSms } from "./sms";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type AutoDialResult =
  | { outcome: "sent"; callId?: string }
  | { outcome: "failed"; error: string }
  | { outcome: "blocked"; reason: string; terminal: boolean }
  | { outcome: "held"; holdUntil: Date }
  | { outcome: "not_configured" };

export interface AutoDialLead extends LeadDialFacts {
  id: number;
  dialStatus: string | null;
  dialSkipReason: string | null;
  vapiCallId: string | null;
  smsFollowUpAt: Date | null;
}

export interface LeadAutoDialDeps {
  now(): Date;
  loadLead(id: number): Promise<AutoDialLead | null>;
  claim(id: number, now: Date): Promise<boolean>;
  save(id: number, patch: Record<string, unknown>): Promise<void>;
  createCall(apiKey: string, body: VapiCreateCallBody): Promise<{ id: string }>;
  logCall(callId: string, phone: string): Promise<void>;
  recordTouch(args: {
    phone: string | null;
    status: "sent" | "failed" | "blocked";
    blockedReason?: string | null;
    providerMessageId?: string | null;
  }): Promise<void>;
  credentials(): { apiKey: string; phoneNumberId: string } | null;
}

const affected = (result: unknown): number =>
  Number((result as { affectedRows?: number }[])?.[0]?.affectedRows ?? (result as { affectedRows?: number })?.affectedRows ?? 0);

export function readAutoDialCredentials(env: NodeJS.ProcessEnv = process.env): { apiKey: string; phoneNumberId: string } | null {
  const apiKey = env.VAPI_API_KEY?.trim() ?? "";
  const phoneNumberId = env.VAPI_PHONE_NUMBER_ID?.trim() ?? "";
  if (!apiKey || !phoneNumberId) return null;
  return { apiKey, phoneNumberId };
}

/** POST https://api.vapi.ai/call — the create-call API. Does not log the body. */
export async function createVapiCall(
  apiKey: string,
  body: VapiCreateCallBody,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string }> {
  const response = await fetchImpl("https://api.vapi.ai/call", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Vapi API error: ${text.slice(0, 300)}`);
  let data: { id?: string } = {};
  try {
    data = JSON.parse(text) as { id?: string };
  } catch {
    throw new Error("Vapi API error: unreadable response");
  }
  if (!data.id) throw new Error("Vapi API error: response missing call id");
  return { id: data.id };
}

/** True when this phone already got an outbound growth call in the last 24 hours. */
export async function hasRecentSentCall(db: Db, phone: string | null, now = new Date()): Promise<boolean> {
  const last10 = phoneLast10(phone);
  if (last10.length < 10) return false;
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [touch] = await db
    .select({ id: growthTouches.id })
    .from(growthTouches)
    .where(and(
      eq(growthTouches.channel, "call"),
      eq(growthTouches.status, "sent"),
      gte(growthTouches.createdAt, since),
      sql`RIGHT(REGEXP_REPLACE(${growthTouches.contactPhone}, '[^0-9]', ''), 10) = ${last10}`,
    ))
    .limit(1);
  return !!touch;
}

async function otherLeadDialedRecently(db: Db, phone: string | null, excludeId: number, now: Date): Promise<boolean> {
  const last10 = phoneLast10(phone);
  if (last10.length < 10) return false;
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ id: leadCaptures.id })
    .from(leadCaptures)
    .where(and(
      ne(leadCaptures.id, excludeId),
      gte(leadCaptures.dialedAt, since),
      sql`RIGHT(REGEXP_REPLACE(${leadCaptures.phone}, '[^0-9]', ''), 10) = ${last10}`,
    ))
    .limit(1);
  return !!row;
}

function mask(phone: string | null | undefined): string {
  const last4 = phoneLast10(phone).slice(-4);
  return last4 ? `***${last4}` : "***";
}

/**
 * Decide, claim, and place at most one call for this lead. Inject `deps` in tests.
 * A second caller loses the claim and does not dial.
 */
export async function runLeadAutoDial(args: {
  leadId: number;
  purpose: string;
  campaignType: string;
  cadenceId?: number | null;
  step?: number | null;
}, deps: LeadAutoDialDeps): Promise<AutoDialResult> {
  const now = deps.now();
  const lead = await deps.loadLead(args.leadId);
  if (!lead) return { outcome: "blocked", reason: "lead_missing", terminal: true };

  const creds = deps.credentials();
  const decision = evaluateLeadAutoDial({
    now,
    lead,
    leadId: args.leadId,
    purpose: args.purpose,
    apiKey: creds?.apiKey ?? null,
    phoneNumberId: creds?.phoneNumberId ?? null,
    assistantId: MECHANICAL_OUTBOUND_ASSISTANT_ID,
  });

  if (decision.action === "hold") {
    await deps.save(args.leadId, { dialStatus: "queued", dialSkipReason: null });
    console.info(`[LeadAutoDial] lead #${args.leadId} queued until ${decision.until.toISOString()}`);
    return { outcome: "held", holdUntil: decision.until };
  }

  if (decision.action === "skip") {
    // already_dialed means this row has a call id. Overwriting dialStatus would
    // erase answered / no_answer and could drop the follow-up text.
    if (decision.reason !== "already_dialed") {
      await deps.save(args.leadId, { dialStatus: "skipped", dialSkipReason: decision.reason });
    }
    await deps.recordTouch({ phone: lead.phone, status: "blocked", blockedReason: decision.reason });
    console.info(`[LeadAutoDial] lead #${args.leadId} skipped: ${decision.reason}`);
    return { outcome: "blocked", reason: decision.reason, terminal: true };
  }

  if (decision.action === "not_configured") {
    await deps.recordTouch({ phone: lead.phone, status: "blocked", blockedReason: "calls_not_configured" });
    console.warn(`[LeadAutoDial] lead #${args.leadId} not dialed: VAPI_API_KEY or VAPI_PHONE_NUMBER_ID missing`);
    return { outcome: "not_configured" };
  }

  const claimed = await deps.claim(args.leadId, now);
  if (!claimed) {
    await deps.recordTouch({ phone: lead.phone, status: "blocked", blockedReason: "already_dialed" });
    return { outcome: "blocked", reason: "already_dialed", terminal: true };
  }

  let callId: string | null = null;
  try {
    const call = await deps.createCall(creds!.apiKey, decision.body);
    callId = call.id;
    await deps.save(args.leadId, {
      dialStatus: "placed",
      vapiCallId: call.id,
      dialedAt: deps.now(),
      dialSkipReason: null,
    });
    await deps.logCall(call.id, decision.to).catch(() => undefined);
    await deps.recordTouch({ phone: decision.to, status: "sent", providerMessageId: call.id });
    console.info(`[LeadAutoDial] lead #${args.leadId} dialed ${mask(decision.to)} call ${call.id}`);
    return { outcome: "sent", callId: call.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Vapi outbound call failed";
    if (callId) {
      // The call exists. Record it and do not let the poller dial again.
      await deps.save(args.leadId, { dialStatus: "placed", vapiCallId: callId, dialedAt: deps.now() }).catch(() => undefined);
      await deps.recordTouch({ phone: decision.to, status: "sent", providerMessageId: callId }).catch(() => undefined);
      return { outcome: "sent", callId };
    }
    await deps.save(args.leadId, { dialStatus: "failed", dialSkipReason: "call_failed" }).catch(() => undefined);
    await deps.recordTouch({ phone: decision.to, status: "failed", blockedReason: message.slice(0, 60) }).catch(() => undefined);
    console.warn(`[LeadAutoDial] lead #${args.leadId} call failed: ${message.slice(0, 180)}`);
    return { outcome: "failed", error: message };
  }
}

export async function placeWebLeadAutoDial(args: {
  db: Db;
  phone: string | null;
  purpose: string;
  consentStatus: ConsentStatus;
  campaignType: string;
  cadenceId?: number | null;
  leadId?: number | null;
  step?: number | null;
  now?: Date;
}): Promise<AutoDialResult> {
  if (!args.leadId) return { outcome: "blocked", reason: "lead_missing", terminal: true };
  const deps = realDeps(args.db, {
    purpose: args.purpose,
    campaignType: args.campaignType,
    cadenceId: args.cadenceId,
    leadId: args.leadId,
    step: args.step,
    now: args.now,
  });
  return runLeadAutoDial({
    leadId: args.leadId,
    purpose: args.purpose,
    campaignType: args.campaignType,
    cadenceId: args.cadenceId,
    step: args.step,
  }, deps);
}

function realDeps(db: Db, touch: {
  purpose: string;
  campaignType: string;
  cadenceId?: number | null;
  leadId: number;
  step?: number | null;
  now?: Date;
}): LeadAutoDialDeps {
  const now = () => touch.now ?? new Date();
  return {
    now,
    credentials: () => readAutoDialCredentials(),
    async loadLead(id) {
      const [row] = await db.select().from(leadCaptures).where(eq(leadCaptures.id, id)).limit(1);
      if (!row) return null;
      const at = now();
      let optedOut = false;
      try {
        optedOut = row.phone ? await isPhoneOptedOut(db, row.phone) : false;
      } catch (err) {
        throw new Error(`opt-out check failed: ${err instanceof Error ? err.message : "unknown"}`);
      }
      const dnc = row.phone ? await getDncScrubProvider().checkDnc(row.phone) : null;
      const recent = (await hasRecentSentCall(db, row.phone, at)) || (await otherLeadDialedRecently(db, row.phone, id, at));
      return {
        id: row.id,
        phone: row.phone,
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName,
        name: row.name,
        message: row.message,
        notes: row.notes,
        captureType: row.captureType,
        pageUrl: row.pageUrl,
        consent: row.consentStatus,
        alreadyDialed: !!row.vapiCallId,
        recentPhoneDial: recent,
        optedOut,
        nationalDnc: dnc,
        dialStatus: row.dialStatus,
        dialSkipReason: row.dialSkipReason,
        vapiCallId: row.vapiCallId,
        smsFollowUpAt: row.smsFollowUpAt,
      };
    },
    async claim(id, claimedAt) {
      const result = await db.update(leadCaptures).set({
        dialStatus: "dialing",
        dialedAt: claimedAt,
      }).where(and(
        eq(leadCaptures.id, id),
        isNull(leadCaptures.vapiCallId),
        or(isNull(leadCaptures.dialStatus), eq(leadCaptures.dialStatus, "queued"), eq(leadCaptures.dialStatus, "failed")),
      ));
      return affected(result) === 1;
    },
    async save(id, patch) {
      await db.update(leadCaptures).set(patch).where(eq(leadCaptures.id, id));
    },
    createCall: (apiKey, body) => createVapiCall(apiKey, body),
    async logCall(callId, phone) {
      await createCallLog({ callId, direction: "outbound", phoneNumber: phone, status: "in_progress", leadCaptureId: touch.leadId });
    },
    async recordTouch(entry) {
      await recordGrowthTouch(db, {
        channel: "call",
        contactPhone: entry.phone,
        leadTable: "leadCaptures",
        leadId: touch.leadId,
        campaignType: touch.campaignType,
        cadenceId: touch.cadenceId,
        step: touch.step,
        status: entry.status,
        blockedReason: entry.blockedReason ?? null,
        providerMessageId: entry.providerMessageId ?? null,
        body: touch.purpose,
      });
    },
  };
}

async function sendFollowUpForLead(db: Db, lead: {
  id: number;
  phone: string | null;
  firstName: string | null;
  name: string | null;
  consentStatus: ConsentStatus;
  dialStatus: string | null;
  dialSkipReason: string | null;
  smsFollowUpAt: Date | null;
}): Promise<boolean> {
  if (lead.smsFollowUpAt) return false;
  if (!unconnectedOutcome(classifyCallEnd(lead.dialStatus === "voicemail" ? "voicemail" : lead.dialStatus === "failed" ? "failed" : "customer-did-not-answer"))) {
    return false;
  }
  if (!isWithinTextingHours(new Date())) return false;

  const claimedAt = new Date();
  const claim = await db.update(leadCaptures).set({ smsFollowUpAt: claimedAt }).where(and(
    eq(leadCaptures.id, lead.id),
    isNull(leadCaptures.smsFollowUpAt),
  ));
  if (affected(claim) !== 1) return false;

  const message = buildUnconnectedFollowUpSms(lead.firstName || lead.name, buildFormUrl());
  const result = await sendGrowthSms({
    db,
    phone: lead.phone,
    message,
    consentStatus: lead.consentStatus,
    campaignType: "lead_auto_dial_sms",
    leadTable: "leadCaptures",
    leadId: lead.id,
  });

  if (result.outcome === "sent") {
    console.info(`[LeadAutoDial] lead #${lead.id} follow-up text sent`);
    return true;
  }
  if (result.outcome === "held") {
    await db.update(leadCaptures).set({ smsFollowUpAt: null }).where(eq(leadCaptures.id, lead.id));
    return false;
  }
  if (result.outcome === "failed" && lead.dialSkipReason !== "sms_retry") {
    await db.update(leadCaptures).set({ smsFollowUpAt: null, dialSkipReason: "sms_retry" }).where(eq(leadCaptures.id, lead.id));
    console.warn(`[LeadAutoDial] lead #${lead.id} follow-up text failed once; one retry left`);
    return false;
  }
  const reason = result.outcome === "blocked" ? result.reason : "sms_failed";
  await db.update(leadCaptures).set({ dialSkipReason: reason.slice(0, 64) }).where(eq(leadCaptures.id, lead.id));
  console.warn(`[LeadAutoDial] lead #${lead.id} follow-up text not sent: ${reason}`);
  return false;
}

/** End-of-call webhook: record how Jessica's outbound call ended, then text if it never connected. */
export async function noteAutoDialCallEnded(args: { callId: string; endedReason: string | null }): Promise<void> {
  if (!isAutoDialEnabled() || !args.callId) return;
  const ended = classifyCallEnd(args.endedReason);
  const db = await getDb();
  if (!db) return;
  const [lead] = await db.select().from(leadCaptures).where(eq(leadCaptures.vapiCallId, args.callId)).limit(1);
  if (!lead) return;
  // Unknown endings are not texts and must leave the "placed" set so the
  // status sweep does not ask Vapi about the same call every minute.
  if (ended === "unknown") {
    if (lead.dialStatus === "placed" || lead.dialStatus === "dialing") {
      await db.update(leadCaptures).set({ dialStatus: "ended" }).where(eq(leadCaptures.id, lead.id));
    }
    return;
  }
  const outcome = ended === "answered" ? "answered" : ended;
  if (lead.dialStatus !== outcome) {
    await db.update(leadCaptures).set({ dialStatus: outcome }).where(eq(leadCaptures.id, lead.id));
  }
  if (outcome === "answered") return;
  await sendFollowUpForLead(db, { ...lead, dialStatus: outcome });
}

/**
 * If the end-of-call webhook never arrives, ask Vapi once a call has had time
 * to finish. In-progress calls are left alone. No-answer, voicemail, and failed
 * endings then take the same one-text path as the webhook.
 */
export async function refreshStuckAutoDials(db: Db, now = new Date()): Promise<void> {
  if (!isAutoDialEnabled()) return;
  const creds = readAutoDialCredentials();
  if (!creds) return;
  const cutoff = new Date(now.getTime() - 3 * 60 * 1000);
  const rows = await db
    .select({ id: leadCaptures.id, vapiCallId: leadCaptures.vapiCallId })
    .from(leadCaptures)
    .where(and(
      inArray(leadCaptures.dialStatus, ["placed", "dialing"]),
      isNotNull(leadCaptures.vapiCallId),
      lte(leadCaptures.dialedAt, cutoff),
    ))
    .limit(15);
  for (const row of rows) {
    if (!row.vapiCallId) continue;
    try {
      const detail = await getCallDetails(creds.apiKey, row.vapiCallId) as { status?: string; endedReason?: string | null };
      if (String(detail?.status ?? "") !== "ended") continue;
      await noteAutoDialCallEnded({ callId: row.vapiCallId, endedReason: detail?.endedReason ?? null });
    } catch (err) {
      console.warn(`[LeadAutoDial] status check failed for lead #${row.id}: ${err instanceof Error ? err.message : "unknown"}`);
    }
  }
}

/** Safety net for texts that were waiting on the texting window, or a missed webhook. */
export async function deliverUnconnectedFollowUps(db: Db): Promise<number> {
  if (!isAutoDialEnabled()) return 0;
  const rows = await db
    .select()
    .from(leadCaptures)
    .where(and(
      inArray(leadCaptures.dialStatus, ["no_answer", "voicemail", "failed"]),
      isNull(leadCaptures.smsFollowUpAt),
      // A Vapi id means the call was actually created. An API failure has no id
      // and must not text the lead while the cadence retries the dial.
      isNotNull(leadCaptures.vapiCallId),
    ))
    .limit(25);
  let sent = 0;
  for (const row of rows) {
    if (await sendFollowUpForLead(db, row)) sent++;
  }
  return sent;
}
