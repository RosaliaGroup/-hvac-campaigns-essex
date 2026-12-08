/**
 * Follow-up for leads who replied and then went quiet (owner, Dec 5 2026, after Kareem).
 *
 * A reply stops the speed-to-lead cadence and the SMS auto-reply only answers when the
 * customer texts, so a lead who answered once and then stopped got nothing more. Now,
 * for a text conversation where we spoke last and the customer has not booked:
 *
 *   24 h after their last text → one follow-up text offering estimate times, plus a
 *                                bell/push + email for Ana and the lead marked "follow up"
 *   72 h after their last text → Jessica calls (calling hours, 8 AM–9 PM ET daily)
 *
 * Nothing is sent when: they opted out, a person on our team texted after their last
 * message (Ana is handling it), they picked an estimate time / the lead is past
 * "follow up", or their last text is more than 10 days old. Only real inbound leads
 * (a speed-to-lead cadence or a CRM lead for that number) are followed up; commercial
 * leads and bulk/outreach text threads are left alone. A new text from them resets
 * the clock. Texts and calls go through the growth senders, so consent, DNC, STOP and
 * calling hours are all checked there.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { growthCadences, leadCaptures, smsInboxMessages, teamMembers } from "../../../drizzle/schema";
import { isB2bNeed, needDisplayLabel, type LeadNeed } from "../../../shared/growthCadencePlan";
import type { ConsentStatus } from "../../../shared/growthConsent";
import { isWithinTextingHours } from "../../../shared/callingHours";
import { AUTOMATED_SENDERS, isOwnNumber } from "../smsAutoReply";
import { phoneLast10Of } from "../smsOutbound";
import { sendGrowthSms } from "./sms";
import { makeGrowthOutboundCall } from "./outboundCall";
import { sendEmail } from "../emailService";
import { notify } from "../../routers/notifications";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const TEXT_AFTER_MS = 24 * 3600_000;
export const CALL_AFTER_MS = 72 * 3600_000;
const GIVE_UP_AFTER_MS = 10 * 86400_000;
const CAMPAIGN = "quiet_followup";
const INBOX = "sales@mechanicalenterprise.com";

export type ThreadMsg = { direction: "inbound" | "outbound"; message: string; sentByName: string | null; isOptOut: boolean; createdAt: Date };
export type QuietAction = "text" | "call" | "none";

/** Pure decision for one conversation (rows oldest → newest). `doneStep`: 0 nothing yet, 1 texted, 2 called. */
export function quietFollowupAction(rows: ThreadMsg[], doneStep: number, now = Date.now()): { action: QuietAction; lastInboundAt: Date | null; reason: string } {
  const inbound = rows.filter((r) => r.direction === "inbound");
  if (!inbound.length) return { action: "none", lastInboundAt: null, reason: "never replied" };
  if (rows.some((r) => r.isOptOut)) return { action: "none", lastInboundAt: null, reason: "opted out" };
  const lastInbound = inbound[inbound.length - 1];
  const lastInboundAt = new Date(lastInbound.createdAt);
  if (rows[rows.length - 1].direction === "inbound") return { action: "none", lastInboundAt, reason: "waiting on our reply" };
  const humanAfter = rows.some((r) => r.direction === "outbound" && new Date(r.createdAt) > lastInboundAt && !!r.sentByName && !AUTOMATED_SENDERS.has(r.sentByName));
  if (humanAfter) return { action: "none", lastInboundAt, reason: "team member is handling it" };
  const quiet = now - lastInboundAt.getTime();
  if (quiet > GIVE_UP_AFTER_MS) return { action: "none", lastInboundAt, reason: "too old" };
  if (quiet >= CALL_AFTER_MS && doneStep < 2) return { action: "call", lastInboundAt, reason: "quiet 3 days" };
  if (quiet >= TEXT_AFTER_MS && doneStep < 1) return { action: "text", lastInboundAt, reason: "quiet 1 day" };
  return { action: "none", lastInboundAt, reason: "not yet" };
}

/** The bot's rule: estimate 3 days out, a weekend moves to Monday. */
export function estimateDayName(now = new Date()): string {
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  et.setDate(et.getDate() + 3);
  if (et.getDay() === 6) et.setDate(et.getDate() + 2);
  if (et.getDay() === 0) et.setDate(et.getDate() + 1);
  return et.toLocaleDateString("en-US", { weekday: "long" });
}

export function followupText(firstName: string | null, now = new Date()) {
  const hi = firstName?.trim() ? `Hi ${firstName.trim().split(/\s+/)[0]}` : "Hi";
  return `${hi}, it's Mechanical Enterprise following up. Still want a free in-home estimate? I can do ${estimateDayName(now)} at 10, 1 or 4, or book at mechanicalenterprise.com/qualify. Reply STOP to opt out.`;
}

let ready: Promise<unknown> | undefined;
async function stateDb(): Promise<Db | null> {
  const db = await getDb();
  if (!db) return null;
  ready ??= db.execute(sql`
    CREATE TABLE IF NOT EXISTS quietLeadFollowups (
      phoneLast10 varchar(10) NOT NULL,
      lastInboundAt timestamp NOT NULL,
      step int NOT NULL DEFAULT 0,
      updatedAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (phoneLast10, lastInboundAt)
    )`).catch((e) => { ready = undefined; throw e; });
  await ready;
  return db;
}

const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []) as T[];

async function leadContext(db: Db, last10: string) {
  const [cadence] = await db.select({ firstName: growthCadences.firstName, need: growthCadences.need, consent: growthCadences.consentStatus, status: growthCadences.status, leadTable: growthCadences.leadTable, leadId: growthCadences.leadId })
    .from(growthCadences).where(sql`RIGHT(${growthCadences.contactPhone}, 10) = ${last10}`).orderBy(desc(growthCadences.createdAt)).limit(1);
  const captures = await db.select({ id: leadCaptures.id, firstName: leadCaptures.firstName, name: leadCaptures.name, status: leadCaptures.status, message: leadCaptures.message, consent: leadCaptures.consentStatus })
    .from(leadCaptures).where(and(sql`RIGHT(${leadCaptures.phone}, 10) = ${last10}`, gte(leadCaptures.createdAt, new Date(Date.now() - 60 * 86400_000))))
    .orderBy(desc(leadCaptures.createdAt)).limit(5);
  const booked = cadence?.status === "booked" ||
    captures.some((c) => /Estimate time they picked:\s*(?!not yet)\S/i.test(c.message ?? "") ||
      ["assessment_scheduled", "assessment_completed", "proposal_sent", "won", "lost", "booked"].includes(String(c.status)));
  const consent: ConsentStatus = (cadence?.consent as ConsentStatus) ?? (captures[0]?.consent as ConsentStatus) ?? "unknown";
  return {
    firstName: cadence?.firstName ?? captures[0]?.firstName ?? captures[0]?.name?.split(/\s+/)[0] ?? null,
    need: (cadence?.need ?? "general") as LeadNeed,
    consent,
    booked,
    lead: captures[0] ?? null,
    cadenceLead: cadence ? { table: cadence.leadTable, id: cadence.leadId } : null,
  };
}

async function alertAna(db: Db, phone: string, ctx: Awaited<ReturnType<typeof leadContext>>, rows: ThreadMsg[], textSent: boolean) {
  const who = ctx.firstName || phone;
  const transcript = rows.slice(-8).map((r) => `${r.direction === "inbound" ? "Them" : "Us"}: ${r.message}`).join("\n");
  const title = `📲 Follow up: ${who} replied, then went quiet`;
  const body = `${phone}. ${textSent ? "We sent a follow-up text with estimate times." : "Follow-up text not sent (consent/opt-out check) — call or text them yourself."} Jessica calls in 2 days if they stay quiet.`;
  if (ctx.lead && ["new", "contacted"].includes(String(ctx.lead.status))) {
    await db.update(leadCaptures).set({ status: "follow_up", followUpAt: new Date() }).where(eq(leadCaptures.id, ctx.lead.id)).catch(() => undefined);
  }
  const [owner] = await db.select({ id: teamMembers.id }).from(teamMembers).where(sql`LOWER(${teamMembers.email}) = ${INBOX}`).limit(1);
  if (owner) {
    await notify(db, { teamMemberIds: [owner.id], type: "lead_followup", title: title.slice(0, 255), body, link: "/contacts/communications" } as never).catch(() => 0);
  }
  const esc = (v: string) => v.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  await sendEmail({
    to: INBOX,
    subject: title.slice(0, 150),
    html: `<p><b>${esc(who)}</b> · ${esc(phone)}</p><p>${esc(body)}</p><pre>${esc(transcript)}</pre><p>If you text them from the CRM, the automatic follow-up stops.</p>`,
  }).catch(() => false);
}

export async function runQuietLeadFollowups(now = new Date()): Promise<{ texted: number; called: number; checked: number }> {
  const stats = { texted: 0, called: 0, checked: 0 };
  if (!isWithinTextingHours(now)) return stats;
  const db = await stateDb();
  if (!db) return stats;
  const phones = await db.selectDistinct({ phone: smsInboxMessages.phone }).from(smsInboxMessages)
    .where(and(eq(smsInboxMessages.direction, "inbound"), gte(smsInboxMessages.createdAt, new Date(now.getTime() - GIVE_UP_AFTER_MS))));
  for (const { phone } of phones) {
    const last10 = phone ? phoneLast10Of(phone) : null;
    if (!phone || !last10 || isOwnNumber(phone)) continue;
    stats.checked++;
    const rows = (await db.select({ direction: smsInboxMessages.direction, message: smsInboxMessages.message, sentByName: smsInboxMessages.sentByName, isOptOut: smsInboxMessages.isOptOut, createdAt: smsInboxMessages.createdAt })
      .from(smsInboxMessages).where(and(eq(smsInboxMessages.phoneLast10, last10), gte(smsInboxMessages.createdAt, new Date(now.getTime() - 14 * 86400_000))))
      .orderBy(desc(smsInboxMessages.createdAt)).limit(30)).reverse() as ThreadMsg[];
    const peek = quietFollowupAction(rows, 2, now.getTime());
    if (!peek.lastInboundAt) continue;
    const [state] = rowsOf<{ step: number }>(await db.execute(sql`SELECT step FROM quietLeadFollowups WHERE phoneLast10 = ${last10} AND lastInboundAt = ${peek.lastInboundAt}`));
    const decision = quietFollowupAction(rows, Number(state?.step ?? 0), now.getTime());
    if (decision.action === "none") continue;
    const ctx = await leadContext(db, last10);
    if (ctx.booked) continue;
    // Only real inbound leads (speed-to-lead or a CRM lead), never bulk/commercial outreach threads.
    if (!ctx.cadenceLead && !ctx.lead) continue;
    if (isB2bNeed(ctx.need)) continue;
    const leadRef = ctx.lead ? { leadTable: "leadCaptures" as const, leadId: ctx.lead.id } : ctx.cadenceLead ? { leadTable: ctx.cadenceLead.table, leadId: ctx.cadenceLead.id } : {};

    if (decision.action === "text") {
      const r = await sendGrowthSms({ db, phone, message: followupText(ctx.firstName, now), consentStatus: ctx.consent, campaignType: CAMPAIGN, step: 1, ...leadRef, now });
      if (r.outcome === "held") continue; // retry in the next texting window
      await alertAna(db, phone, ctx, rows, r.outcome === "sent");
      if (r.outcome === "sent") stats.texted++;
      await db.execute(sql`INSERT INTO quietLeadFollowups (phoneLast10, lastInboundAt, step) VALUES (${last10}, ${decision.lastInboundAt}, 1) ON DUPLICATE KEY UPDATE step = GREATEST(step, 1)`);
      console.log(`[QuietFollowup] …${last10.slice(-4)}: follow-up text ${r.outcome}`);
    } else {
      const r = await makeGrowthOutboundCall({ db, phone, purpose: "quiet_followup_day3", consentStatus: ctx.consent, campaignType: CAMPAIGN, step: 2, firstName: ctx.firstName, needLabel: needDisplayLabel(ctx.need), ...leadRef, now });
      if (r.outcome === "held") continue; // outside calling hours: try again later
      if (r.outcome === "sent") stats.called++;
      await db.execute(sql`INSERT INTO quietLeadFollowups (phoneLast10, lastInboundAt, step) VALUES (${last10}, ${decision.lastInboundAt}, 2) ON DUPLICATE KEY UPDATE step = 2`);
      console.log(`[QuietFollowup] …${last10.slice(-4)}: Jessica call ${r.outcome}`);
    }
  }
  return stats;
}

export function startQuietLeadFollowupScheduler() {
  if (process.env.NODE_ENV !== "production" || process.env.QUIET_FOLLOWUP_ENABLED === "false") return;
  const tick = () => runQuietLeadFollowups()
    .then((s) => { if (s.texted || s.called) console.info("[QuietFollowup] run:", JSON.stringify(s)); })
    .catch((e) => console.error("[QuietFollowup] run failed:", e instanceof Error ? e.message : e));
  const first = setTimeout(tick, 3 * 60_000);
  first.unref();
  const timer = setInterval(tick, 15 * 60_000);
  timer.unref();
}
