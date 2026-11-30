/**
 * Automatic replies to texts sent to (551) 600-7027 (owner, Nov 30 2026).
 *
 * Same brain as the Messenger / Instagram replies (social/messageReplier.ts):
 * natural texting tone, goal = name + town + a time for the free in-home
 * estimate (3 days out, weekend → Monday; earliest weekday for no-heat
 * emergencies), or the booking link. The sender's phone is already known, so
 * the lead is saved in the CRM once they give a name or pick a time.
 *
 * Never replies to: STOP/HELP/START (handled by the carrier), opted-out numbers,
 * the owner's / team's own numbers, a review-request reply, or a thread where a
 * person from the team texted in the last 12 hours. Waits ~25 s so a burst of
 * texts gets one answer. Turned on with SMS_AUTO_REPLY_ENABLED=true.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import { smsInboxMessages } from "../../drizzle/schema";
import { phoneLast10Of, mechanicalSmsFrom } from "./smsOutbound";
import { sendTelnyxSms } from "./telnyxSms";
import { decideConversationReply, recordLeadAndEscalation } from "./social/messageReplier";
import { unsafeReply } from "./social/commentReplier";

export const SMS_BOT_NAME = "Auto-reply (Claude)";
const HUMAN_PAUSE_MS = 12 * 3600_000;
const OWN_NUMBERS = new Set(["8624239396", "2014496850", "6462269189", "8624191763", "5516007027", "8627819108"]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;

export interface SmsThreadRow {
  direction: "inbound" | "outbound";
  message: string;
  sentByName: string | null;
  isOptOut: boolean;
  createdAt: Date;
}

/** Pure decision: should the bot answer this text thread now? */
export function smsNeedsReply(rows: SmsThreadRow[], now = Date.now()): boolean {
  if (!rows.length) return false;
  if (rows.some((r) => r.isOptOut)) return false;
  const last = rows[rows.length - 1];
  if (last.direction !== "inbound") return false;
  const human = rows.some(
    (r) => r.direction === "outbound" && r.sentByName && r.sentByName !== SMS_BOT_NAME && now - new Date(r.createdAt).getTime() < HUMAN_PAUSE_MS,
  );
  return !human;
}

export function isOwnNumber(e164: string): boolean {
  return OWN_NUMBERS.has(phoneLast10Of(e164) ?? "");
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/** Called by the inbound webhook for ordinary messages (not STOP/HELP/START, not review replies). */
export function scheduleSmsAutoReply(db: AnyDb, e164: string): void {
  if (process.env.SMS_AUTO_REPLY_ENABLED !== "true") return;
  if (isOwnNumber(e164)) return;
  const key = phoneLast10Of(e164) ?? e164;
  const prev = pending.get(key);
  if (prev) clearTimeout(prev);
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      void autoReply(db, e164).catch((e) => console.error("[SmsAutoReply] failed:", e instanceof Error ? e.message : e));
    }, 25_000),
  );
}

async function autoReply(db: AnyDb, e164: string): Promise<void> {
  const last10 = phoneLast10Of(e164);
  if (!last10) return;
  const since = new Date(Date.now() - 14 * 86400_000);
  const rows: SmsThreadRow[] = (
    await db
      .select({
        direction: smsInboxMessages.direction,
        message: smsInboxMessages.message,
        sentByName: smsInboxMessages.sentByName,
        isOptOut: smsInboxMessages.isOptOut,
        createdAt: smsInboxMessages.createdAt,
      })
      .from(smsInboxMessages)
      .where(and(eq(smsInboxMessages.phoneLast10, last10), gte(smsInboxMessages.createdAt, since)))
      .orderBy(desc(smsInboxMessages.createdAt))
      .limit(14)
  ).reverse();
  if (!smsNeedsReply(rows)) return;

  const transcript = rows.map((r) => `${r.direction === "inbound" ? "Customer" : "Us"}: ${r.message}`).join("\n");
  const d = await decideConversationReply("text message (SMS) to (551) 600-7027 — the customer's phone number is already known, don't ask for it", "unknown", transcript);
  if (!d) return;

  if (d.action === "reply") {
    const bad = unsafeReply(d.reply);
    if (bad) {
      d.escalate = true;
    } else {
      const sent = await sendTelnyxSms(e164, d.reply);
      await db.insert(smsInboxMessages).values({
        phone: e164,
        phoneLast10: last10,
        direction: "outbound",
        message: d.reply,
        isOptOut: false,
        isRead: true,
        sentByName: SMS_BOT_NAME,
        textBeltId: sent.messageId ?? null,
        providerMessageId: sent.messageId ?? null,
        fromNumber: mechanicalSmsFrom(),
        toNumber: e164,
        provider: "telnyx",
        source: "inbox_reply",
        deliveryStatus: sent.success ? "accepted" : "failed",
        sentAt: sent.success ? new Date() : null,
      });
      console.log(`[SmsAutoReply] ${sent.success ? "replied" : "send failed"} to …${last10.slice(-4)}`);
    }
  }

  await recordLeadAndEscalation({
    key: `sms:${last10}`,
    label: "Text (551) 600-7027",
    d,
    customerName: d.lead.name,
    transcript,
    pageUrl: "https://mechanicalenterprise.com/contact",
    utmSource: "sms",
    replyWhere: "CRM → SMS inbox",
    knownPhone: e164,
  });
}
