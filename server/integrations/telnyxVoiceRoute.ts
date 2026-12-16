/**
 * Calls to the Telnyx text line (551) 600-7027 (Dec 5, 2026).
 *
 * Until now the number used Telnyx "Call Forwarding → Ana's cell" (Nov 30), which
 * never tells us about the call, so missed calls on this line got no text and no
 * Jessica callback. With the number's voice connection set to a TeXML Application
 * pointing at /api/telnyx/voice, we answer the call ourselves:
 *
 *   1. <Dial> Ana's cell for 20 seconds (caller ID = the caller, so Ana sees who it is).
 *   2. Answered → nothing else happens.
 *   3. Not answered / busy / failed / caller hung up → missed-call lead (same as
 *      (862) 419-1763: text right away + Jessica callback in calling hours + "📵" email),
 *      then the caller can leave a voicemail, which is emailed to sales@ as a link.
 *
 * Status "completed" with no duration is treated as answered.
 *
 * Every URL carries ?k=TELNYX_VOICE_SECRET; without it the route refuses (403) so no
 * one can create fake leads that trigger texts.
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { sendEmail } from "../services/emailService";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { recordMissedCall } from "./vapiForwardRoute";
import { isOwnNumber } from "../services/smsAutoReply";
import { screenCall, screenDigit, greetingFor, repeatFor } from "../services/callScreening";
import { getDb } from "../db";
import { leadCaptures } from "../../drizzle/schema";

/** Adds the voicemail text to today's missed-call lead for that number, so it shows in the CRM. */
async function appendVoicemailToLead(from: string, text: string) {
  const last10 = from.replace(/\D/g, "").slice(-10);
  if (last10.length !== 10) return;
  const db = await getDb();
  if (!db) return;
  const [lead] = await db.select({ id: leadCaptures.id, message: leadCaptures.message }).from(leadCaptures)
    .where(and(eq(leadCaptures.utmMedium, "missed_call"), sql`RIGHT(${leadCaptures.phone}, 10) = ${last10}`, gte(leadCaptures.createdAt, new Date(Date.now() - 24 * 3600_000))))
    .orderBy(desc(leadCaptures.createdAt)).limit(1);
  if (!lead) return;
  await db.update(leadCaptures).set({ message: `${lead.message ?? ""}\n\nVoicemail: ${text}`.slice(0, 4000) }).where(eq(leadCaptures.id, lead.id));
}

const LINE = "(551) 600-7027";
const LINE_TEL = "+15516007027";
const INBOX = "sales@mechanicalenterprise.com";
const RING_SECONDS = 20;

const ownerCell = () => process.env.CALL_FORWARD_NUMBER || "+18624239396";
const baseUrl = () => (process.env.PUBLIC_BASE_URL || "https://mechanicalenterprise.com").replace(/\/$/, "");

export function voiceSecretOk(provided: unknown, secret = process.env.TELNYX_VOICE_SECRET): boolean {
  if (!secret || typeof provided !== "string" || provided.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
}

const xmlEsc = (v: string) => v.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
const param = (req: Request, ...names: string[]) => {
  for (const n of names) {
    const v = (req.body ?? {})[n] ?? (req.query ?? {})[n];
    if (v != null && v !== "") return String(v);
  }
  return "";
};

export function inboundTexml(callerId: string, secret: string) {
  const action = `${baseUrl()}/api/telnyx/voice/dial-status?k=${encodeURIComponent(secret)}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Dial timeout="${RING_SECONDS}" action="${xmlEsc(action)}" method="POST"${/^\+\d{10,15}$/.test(callerId) ? ` callerId="${xmlEsc(callerId)}"` : ""}>
    <Number>${xmlEsc(ownerCell())}</Number>
  </Dial>
</Response>`;
}

/** Unknown caller: greeting, one repeat, then hang up. Pressing 1 posts to /screen. */
export function screenTexml(secret: string, digit: string = screenDigit()) {
  const action = xmlEsc(`${baseUrl()}/api/telnyx/voice/screen?k=${encodeURIComponent(secret)}&d=${encodeURIComponent(digit)}`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather numDigits="1" timeout="8" action="${action}" method="POST">
    <Say voice="alice">${xmlEsc(greetingFor(digit))}</Say>
  </Gather>
  <Gather numDigits="1" timeout="8" action="${action}" method="POST">
    <Say voice="alice">${xmlEsc(repeatFor(digit))}</Say>
  </Gather>
  <Hangup/>
</Response>`;
}

const rejectTexml = `<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="rejected"/></Response>`;

/**
 * Missed = the cell didn't pick up (no-answer / busy / failed / caller hung up first),
 * or it "answered" and dropped within 5 s. Ana's carrier voicemail normally picks up
 * after ~25 s, past the 20 s ring, so it doesn't count as an answer.
 */
export function isMissedDial(status: string, durationRaw: string): boolean {
  const s = status.toLowerCase();
  if (/no-answer|busy|failed|cancel/.test(s)) return true;
  const secs = Number(durationRaw);
  return s === "completed" && durationRaw !== "" && Number.isFinite(secs) && secs < 5;
}

export function missedTexml(secret: string) {
  const k = encodeURIComponent(secret);
  const vm = xmlEsc(`${baseUrl()}/api/telnyx/voice/voicemail?k=${k}`);
  const text = xmlEsc(`${baseUrl()}/api/telnyx/voice/voicemail-text?k=${k}`);
  // recordingStatusCallback fires even when the caller hangs up at the end of the message
  // (the Record action does not), so the voicemail always reaches us.
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Thanks for calling Mechanical Enterprise. Sorry we missed you. We'll text you right away and call you back shortly. You can also leave a message after the tone.</Say>
  <Record maxLength="120" playBeep="true" action="${vm}" method="POST" recordingStatusCallback="${vm}" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed" transcription="true" transcriptionCallback="${text}" transcriptionCallbackMethod="POST" />
</Response>`;
}

const vmSeen = new Set<string>();
/** True the first time we see this recording (the action and the status callback both report it). */
export function firstVoicemailReport(id: string): boolean {
  if (!id) return true;
  if (vmSeen.has(id)) return false;
  vmSeen.add(id);
  if (vmSeen.size > 500) vmSeen.delete(vmSeen.values().next().value as string);
  return true;
}

/** The recording link from Telnyx expires, so fetch the audio now and attach it to the email. */
async function fetchRecording(url: string): Promise<{ content: Buffer; filename: string; contentType: string } | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) return null;
    const type = r.headers.get("content-type") || (/\.wav(\?|$)/i.test(url) ? "audio/wav" : "audio/mpeg");
    return { content: buf, filename: `voicemail.${/wav/i.test(type) ? "wav" : "mp3"}`, contentType: type };
  } catch {
    return null;
  }
}

const xml = (res: Response, body: string) => res.status(200).type("text/xml").send(body);
const hangup = `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;

function emailIncoming(from: string) {
  const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York" });
  void sendEmail({
    to: INBOX,
    subject: `📞 Incoming call — ${from || "unknown"} (forwarded to Ana)`,
    html: `<p>Incoming call from <b>${xmlEsc(from || "unknown")}</b> to ${LINE} at ${when} ET is ringing Ana's cell.</p><p>If nobody answers, they get a text and a Jessica callback automatically.</p>`,
  }).catch(() => {});
}

export function registerTelnyxVoiceRoutes(app: Express): void {
  app.post("/api/telnyx/voice", (req: Request, res: Response) => {
    const k = String(req.query.k ?? "");
    if (!voiceSecretOk(k)) return res.status(403).send("Forbidden");
    const from = param(req, "From", "from");
    const attestation = param(req, "StirVerstat", "StirShakenAttestation", "ShakenStirAttestation", "shaken_stir_attestation", "StirAttestation");
    const spamFlag = param(req, "SpamScore", "CallerSpam", "spam");
    void (async () => {
      const { decision } = await screenCall({ from, line: LINE, attestation, spamFlag });
      if (decision === "block") return xml(res, rejectTexml);
      if (decision === "screen") return xml(res, screenTexml(k));
      console.log(`[TelnyxVoice] ${from || "unknown"} → ${LINE}: ringing owner cell`);
      xml(res, inboundTexml(from, k));
      emailIncoming(from);
    })().catch(() => xml(res, inboundTexml(from, k)));
  });

  // Unknown caller pressed a key on the greeting: "1" rings Ana; anything else ends the call.
  app.post("/api/telnyx/voice/screen", (req: Request, res: Response) => {
    const k = String(req.query.k ?? "");
    if (!voiceSecretOk(k)) return res.status(403).send("Forbidden");
    const from = param(req, "From", "from");
    const digits = param(req, "Digits", "digits");
    const want = /^[2-9]$/.test(String(req.query.d ?? "")) ? String(req.query.d) : "1";
    if (digits.trim() !== want) {
      console.log(`[CallScreen] ${LINE} ${from || "unknown"} pressed "${digits}" — screened out`);
      return xml(res, hangup);
    }
    console.log(`[CallScreen] ${LINE} ${from || "unknown"} pressed ${want} — ringing owner cell`);
    xml(res, inboundTexml(from, k));
    emailIncoming(from);
  });

  app.post("/api/telnyx/voice/dial-status", (req: Request, res: Response) => {
    const k = String(req.query.k ?? "");
    if (!voiceSecretOk(k)) return res.status(403).send("Forbidden");
    const from = param(req, "From", "from");
    const status = param(req, "DialCallStatus", "DialStatus", "CallStatus");
    const duration = param(req, "DialCallDuration", "CallDuration");
    console.log(`[TelnyxVoice] dial ended from ${from || "unknown"}: status=${status || "?"} duration=${duration || "?"}`);
    if (!isMissedDial(status, duration)) return xml(res, hangup);
    if (isOwnNumber(from)) console.log(`[TelnyxVoice] ${from} is one of our own numbers: voicemail offered, no lead/text`);
    xml(res, missedTexml(k));
    void recordMissedCall({ from, line: LINE, lineTel: LINE_TEL, secs: duration ? Math.round(Number(duration)) : 0 })
      .catch((e) => console.error("[TelnyxVoice] missed-call handling failed", e));
  });

  app.post("/api/telnyx/voice/voicemail", (req: Request, res: Response) => {
    const k = String(req.query.k ?? "");
    if (!voiceSecretOk(k)) return res.status(403).send("Forbidden");
    xml(res, hangup);
    const from = param(req, "From", "from");
    const url = param(req, "RecordingUrl", "recording_url", "PublicRecordingUrl");
    const secs = param(req, "RecordingDuration", "recording_duration");
    const id = param(req, "RecordingSid", "recording_sid", "CallSid", "call_sid");
    console.log(`[TelnyxVoice] voicemail from ${from || "unknown"}: ${secs || "?"}s, url=${url ? "yes" : "no"}, fields=${Object.keys(req.body ?? {}).join(",")}`);
    if (!url || (secs !== "" && Number(secs) < 2) || !firstVoicemailReport(id || url)) return;
    void (async () => {
      const audio = await fetchRecording(url);
      await sendEmail({
        to: INBOX,
        subject: `🎙️ Voicemail — ${from || "unknown"} (${LINE})`,
        html: `<p>Voicemail from <b>${xmlEsc(from || "unknown")}</b> on ${LINE} (${xmlEsc(secs || "?")} s).</p>` +
          (audio ? `<p>The recording is attached. Tap it to listen.</p>` : `<p><a href="${xmlEsc(url)}">Listen to the voicemail</a> (link from Telnyx; it may expire).</p>`) +
          `<p>A written version follows in a separate email when Telnyx finishes transcribing it.</p>`,
        attachments: audio ? [audio] : undefined,
      });
    })().catch((e) => console.error("[TelnyxVoice] voicemail email failed", e));
  });

  app.post("/api/telnyx/voice/voicemail-text", (req: Request, res: Response) => {
    const k = String(req.query.k ?? "");
    if (!voiceSecretOk(k)) return res.status(403).send("Forbidden");
    res.status(200).json({ ok: true });
    const from = param(req, "From", "from");
    const text = param(req, "TranscriptionText", "transcription_text", "Transcription");
    console.log(`[TelnyxVoice] voicemail text from ${from || "unknown"}: ${text ? `${text.length} chars` : "empty"}, fields=${Object.keys(req.body ?? {}).join(",")}`);
    if (!text.trim()) return;
    void sendEmail({
      to: INBOX,
      subject: `📝 Voicemail text — ${from || "unknown"} (${LINE})`,
      html: `<p>Voicemail from <b>${xmlEsc(from || "unknown")}</b> on ${LINE}:</p><blockquote>${xmlEsc(text)}</blockquote><p>(Automatic transcription, may contain mistakes.)</p>`,
    }).catch(() => {});
    void appendVoicemailToLead(from, text).catch(() => {});
  });
}
