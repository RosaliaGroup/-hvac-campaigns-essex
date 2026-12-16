/**
 * Owner decision (Nov 29, 2026): "send calls to me for now".
 * The public call lines' Vapi phone-number Server URL points here with no
 * assistant assigned. Vapi asks for an assistant ("assistant-request"); we answer
 * with a destination so the call rings the owner's cell directly (no AI).
 * If this route fails for any reason, Vapi uses the number's Fallback
 * Destination, which is the same cell, so calls still ring through.
 * Each forwarded call also emails sales@ so missed calls can be called back.
 */
import type { Express, Request, Response } from "express";
import { and, eq, gte, sql } from "drizzle-orm";
import { sendEmail } from "../services/emailService";
import { getDb } from "../db";
import { leadCaptures } from "../../drizzle/schema";
import { enrollSpeedToLead } from "../services/growth/speedToLead";
import { isOwnNumber } from "../services/smsAutoReply";
import { screenCall, vapiScreenAssistant, rememberDecision, decisionFor } from "../services/callScreening";

const OWNER_CELL = process.env.CALL_FORWARD_NUMBER || "+18624239396";
const INBOX = "sales@mechanicalenterprise.com";

export function forwardResponse(number = OWNER_CELL) {
  return { destination: { type: "number", number, message: "" } };
}

export function registerVapiForwardRoute(app: Express): void {
  app.post("/api/vapi/forward-owner", async (req: Request, res: Response) => {
    const secret = process.env.VAPI_WEBHOOK_SECRET;
    const header = req.get("authorization") || req.get("x-vapi-secret") || "";
    const provided = header.replace(/^Bearer\s+/i, "").trim();
    // Wrong or missing secret: refuse. Vapi then falls back to the same cell.
    if (!secret || provided !== secret) return res.status(401).json({ error: "Unauthorized" });

    const msg = req.body?.message ?? {};
    if (msg.type === "end-of-call-report") {
      res.status(200).json({ ok: true });
      void handleForwardedCallEnded(msg).catch((e) => console.error("[VapiForward] missed-call handling failed", e));
      return;
    }
    if (msg.type !== "assistant-request") return res.status(200).json({ ok: true });

    const from: string = msg.call?.customer?.number || msg.customer?.number || "unknown";
    const to: string = msg.phoneNumber?.number || msg.call?.phoneNumber?.number || "";
    const callId: string | undefined = msg.call?.id;
    // Call screening (Dec 16 2026): block junk, screen unknown callers, ring known ones.
    const attestation = String(msg.call?.phoneCallProviderDetails?.stirShakenAttestation ?? msg.call?.customer?.attestation ?? "");
    const { decision } = await screenCall({ from, line: "(862) 419-1763", attestation });
    rememberDecision(callId, decision);
    if (decision === "block") {
      return res.status(200).json({ error: "Sorry, this line cannot take your call." });
    }
    if (decision === "screen") {
      console.log(`[VapiForward] ${from} → ${to} screened (random digit)`);
      return res.status(200).json(vapiScreenAssistant(OWNER_CELL));
    }
    console.log(`[VapiForward] ${from} → ${to} forwarded to owner cell`);
    res.status(200).json(forwardResponse());
    emailIncoming(from, to, "forwarded to Ana");
  });
}

function emailIncoming(from: string, to: string, how: string) {
  const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York" });
  void sendEmail({
    to: INBOX,
    subject: `📞 Incoming call — ${from} (${how})`,
    html: `<p>Incoming call from <b>${from}</b> to ${to || "the main line"} at ${when} ET was ${how}.</p><p>If it was missed, call them back.</p>`,
  }).catch((e) => console.error("[VapiForward] email failed", e));
}

/** A screened call that never reached Ana (no "1", hung up, robocall): no lead, text or email. */
export function screenedCallReachedAna(endedReason: string): boolean {
  return /forward|transfer/i.test(String(endedReason || ""));
}

/**
 * Missed calls (owner, Dec 1 2026: "for any missed call ... send a text msg ...
 * and have ai call back within calling hours"). The forwarded leg to Ana's cell
 * is invisible to us, so a call counts as missed when the whole call lasted
 * under MISSED_CALL_MAX_SECONDS (it rang and the caller hung up before anyone
 * picked up) or Vapi reports the forward failed / no answer / busy.
 */
export const MISSED_CALL_MAX_SECONDS = 35;

export function isMissedForwardedCall(msg: { durationSeconds?: number; endedReason?: string; startedAt?: string; endedAt?: string }): boolean {
  const reason = String(msg.endedReason ?? "").toLowerCase();
  if (/no-answer|busy|failed|did-not-answer/.test(reason)) return true;
  let secs = typeof msg.durationSeconds === "number" ? msg.durationSeconds : NaN;
  if (isNaN(secs) && msg.startedAt && msg.endedAt) secs = (Date.parse(msg.endedAt) - Date.parse(msg.startedAt)) / 1000;
  return !isNaN(secs) && secs < MISSED_CALL_MAX_SECONDS;
}

async function handleForwardedCallEnded(msg: any): Promise<void> {
  const from: string = msg.call?.customer?.number || msg.customer?.number || "";
  const secs = typeof msg.durationSeconds === "number" ? Math.round(msg.durationSeconds) : null;
  console.log(`[VapiForward] call ended from ${from || "unknown"}: ${secs ?? "?"}s, reason=${msg.endedReason ?? "?"}`);
  if (!/^\+1\d{10}$/.test(from) || isOwnNumber(from)) return;
  const decision = decisionFor(msg.call?.id);
  if (decision === "block") return;
  if (decision === "screen") {
    if (!screenedCallReachedAna(msg.endedReason)) {
      console.log(`[CallScreen] (862) 419-1763 ${from} screened out (${msg.endedReason ?? "?"}): no text, callback or email`);
      return;
    }
    emailIncoming(from, msg.call?.phoneNumber?.number || "", "screened, pressed 1, forwarded to Ana");
    if (!/no-answer|busy|failed|did-not-answer/i.test(String(msg.endedReason ?? ""))) return;
    await recordMissedCall({ from, line: "(862) 419-1763", lineTel: "+18624191763", secs });
    return;
  }
  if (!isMissedForwardedCall(msg)) return;

  await recordMissedCall({ from, line: "(862) 419-1763", lineTel: "+18624191763", secs });
}

/**
 * Shared by both public lines: (862) 419-1763 (Vapi) and (551) 600-7027 (Telnyx TeXML).
 * Saves the lead once per number per day, texts them + schedules Jessica's callback,
 * and emails sales@ "📵 Missed call".
 */
export async function recordMissedCall(args: { from: string; line: string; lineTel: string; secs: number | null }): Promise<number> {
  const { from, line, secs } = args;
  if (!/^\+1\d{10}$/.test(from) || isOwnNumber(from)) return 0;
  const db = await getDb();
  if (!db) return 0;
  const last10 = from.slice(-10);
  const [recent] = await db.select({ id: leadCaptures.id }).from(leadCaptures)
    .where(and(eq(leadCaptures.utmMedium, "missed_call"), sql`RIGHT(${leadCaptures.phone}, 10) = ${last10}`, gte(leadCaptures.createdAt, new Date(Date.now() - 24 * 3600_000))))
    .limit(1);
  if (recent) return 0; // already followed up on a missed call from this number today

  const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York" });
  const inserted = await db.insert(leadCaptures).values({
    phone: from,
    captureType: "quick_quote",
    pageUrl: `tel:${args.lineTel}`,
    message: `Missed call: called ${line} at ${when} ET and hung up before anyone answered (${secs ?? "?"}s).`,
    utmSource: "phone",
    utmMedium: "missed_call",
    channel: "direct",
    status: "new",
    // They called us about their own heating/cooling need.
    consentStatus: "opt_in",
  });
  const newId = Number((inserted as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
  if (newId > 0) await enrollSpeedToLead({ table: "leadCaptures", id: newId, kind: "missed_call" });
  console.log(`[MissedCall] ${line}: missed call from …${last10.slice(-4)} → lead #${newId}, text + AI callback scheduled`);

  void sendEmail({
    to: INBOX,
    subject: `📵 Missed call — ${from}`,
    html: `<p>Missed call from <b>${from}</b> to ${line} at ${when} ET (${secs ?? "?"} seconds, nobody picked up).</p><p>They were texted right away (8 AM–9 PM) and Jessica will call them back right away (8 AM–9 PM; later calls are held until 8 AM). If you reach them first, text them from the CRM inbox — that stops the automatic follow-up for that number.</p>`,
  }).catch(() => {});
  return newId;
}
