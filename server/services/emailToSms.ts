/**
 * Reply to a text-lead email → the reply goes out as a text (owner, Dec 11 2026:
 * "add the option to reply via email to a text msg").
 *
 * Lead and "needs Ana" emails for texts to (551) 600-7027 carry
 * Reply-To: sales+text-<10 digits>@mechanicalenterprise.com. Google Workspace
 * delivers plus-addresses to sales@, so hitting Reply in Gmail just works.
 *
 * Every minute this reads the sales@ mailbox (the CRM's Gmail connection) for
 * replies to those addresses, strips the quoted email and signature, and texts
 * the rest to the customer from (551) 600-7027. The text shows in the SMS inbox
 * and the contact timeline under the sender's name, so the auto-reply pauses for
 * 12 h (a person took over). A ✅ / ❌ email confirms each one.
 *
 * Only replies written by our team are sent: sent from the connected mailbox, or
 * from an @mechanicalenterprise.com address that passed DMARC. Opted-out numbers
 * are never texted; outside 8 AM–9 PM ET the text waits for 8 AM.
 * Kill switch: EMAIL_TO_SMS_ENABLED=false.
 */
import { and, eq, gte } from "drizzle-orm";
import { isWithinTextingHours } from "../../shared/callingHours";
import { smsInboxMessages } from "../../drizzle/schema";
import { googleCalendarProvider } from "../integrations/google/calendar";
import { sendEmail } from "./emailService";
import { isPhoneOptedOut, mechanicalSmsFrom, phoneLast10Of, recordOutboundSms } from "./smsOutbound";
import { sendTelnyxSms } from "./telnyxSms";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;

const DOMAIN = "mechanicalenterprise.com";
const INBOX = `sales@${DOMAIN}`;
const MAX_TEXT = 1200;
/** Every lead/escalation subject for a text conversation contains the text line's number. */
const SEARCH = 'newer_than:2d subject:"600-7027"';

/** Reply-To address that routes an email reply to this phone as a text. */
export function textReplyAddress(phone: string | null | undefined): string | null {
  const d = phoneLast10Of(phone ?? "");
  return d.length === 10 ? `sales+text-${d}@${DOMAIN}` : null;
}

/** The 10-digit phone from a To/Cc header that contains a reply address. */
export function phoneFromReplyAddress(header: string): string | null {
  const m = header.match(/sales\+text-(\d{10})@mechanicalenterprise\.com/i);
  return m ? m[1] : null;
}

/** Just what the person typed: no quoted email, no signature. */
export function extractReplyText(plain: string, signatureFirstLine?: string | null): string {
  const lines = plain.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const sig = (signatureFirstLine ?? "").trim().toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (/^>/.test(t)) break;
    if (/^On .+(wrote|escribió):?$/i.test(t)) break;
    // Gmail wraps a long "On … wrote:" over two lines.
    if (/^On .+/i.test(t) && /(wrote|escribió):?$/i.test((lines[i + 1] ?? "").trim())) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(t)) break;
    if (/^(From|De):\s.+/i.test(t) && out.length) break;
    if (/^--\s*$/.test(t)) break;
    if (/^_{5,}$/.test(t)) break;
    if (/^Sent from my (iPhone|iPad|Android|phone)/i.test(t)) break;
    if (sig && t.toLowerCase() === sig) break;
    out.push(line);
  }
  return out.join("\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Written by our team, not spoofed from outside. */
export function isTrustedTeamReply(from: string, labelIds: string[], authResults: string): boolean {
  if (/noreply@/i.test(from)) return false; // our own notifications
  if (labelIds.includes("SENT")) return true; // sent from the connected mailbox itself
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  return addr.endsWith(`@${DOMAIN}`) && /dmarc=pass/i.test(authResults);
}

function senderName(from: string): string {
  const display = from.replace(/<[^>]+>/, "").replace(/"/g, "").trim();
  if (display && !display.includes("@")) return display;
  const local = (from.match(/<?([^@<\s]+)@/)?.[1] ?? "Team").split(/[.+_]/)[0];
  return local.charAt(0).toUpperCase() + local.slice(1);
}

async function gmail(path: string) {
  const { accessToken } = await googleCalendarProvider.getValidAccessToken();
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Gmail ${path.split("?")[0]} failed (${res.status})`);
  return res.json();
}

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
function partText(p: Part | undefined, mime: string): string {
  if (!p) return "";
  if (p.mimeType === mime && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  for (const c of p.parts ?? []) {
    const t = partText(c, mime);
    if (t) return t;
  }
  return "";
}
function bodyText(payload: Part): string {
  const plain = partText(payload, "text/plain");
  if (plain) return plain;
  const html = partText(payload, "text/html")
    .replace(/<blockquote[\s\S]*$/i, "")
    .replace(/<div class="gmail_quote[\s\S]*$/i, "");
  return html
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(div|p|li)>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
}

let sigLine: { line: string; at: number } | null = null;
async function signatureFirstLine(): Promise<string> {
  if (sigLine && Date.now() - sigLine.at < 6 * 3600_000) return sigLine.line;
  const sa = await gmail(`settings/sendAs/${encodeURIComponent(INBOX)}`).catch(() => null);
  const text = typeof sa?.signature === "string" ? sa.signature.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(div|p)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&") : "";
  const line = text.split("\n").map((l: string) => l.trim()).find(Boolean) ?? "";
  sigLine = { line, at: Date.now() };
  return line;
}

const done = new Set<string>();
const heldNotice = new Set<string>();

/** Already texted (survives restarts): same text to the same phone since the email arrived. */
async function alreadySent(db: AnyDb, last10: string, text: string, since: Date): Promise<boolean> {
  const rows = await db
    .select({ id: smsInboxMessages.id })
    .from(smsInboxMessages)
    .where(and(eq(smsInboxMessages.phoneLast10, last10), eq(smsInboxMessages.direction, "outbound"), eq(smsInboxMessages.message, text), gte(smsInboxMessages.createdAt, since)))
    .limit(1);
  return rows.length > 0;
}

export async function processEmailReplies(db: AnyDb): Promise<number> {
  let sent = 0;
  const list = await gmail(`messages?q=${encodeURIComponent(SEARCH)}&maxResults=25`);
  for (const { id } of (list.messages ?? []) as { id: string }[]) {
    if (done.has(id)) continue;
    const msg = await gmail(`messages/${encodeURIComponent(id)}?format=full`);
    const header = (n: string) =>
      (msg.payload?.headers ?? []).filter((h: { name: string }) => h.name.toLowerCase() === n.toLowerCase()).map((h: { value: string }) => h.value).join(", ");
    const last10 = phoneFromReplyAddress(`${header("To")}, ${header("Cc")}`);
    const from = header("From");
    if (!last10 || !isTrustedTeamReply(from, msg.labelIds ?? [], header("Authentication-Results"))) {
      done.add(id);
      continue;
    }
    // A sent reply also lands in the inbox as a copy: handle each Message-ID once.
    const key = header("Message-ID") || id;
    if (done.has(key)) { done.add(id); continue; }

    const text = extractReplyText(bodyText(msg.payload ?? {}), await signatureFirstLine());
    const who = senderName(from);
    const e164 = `+1${last10}`;
    const tail = `…${last10.slice(-4)}`;
    const receivedAt = new Date(Number(msg.internalDate) - 60_000);
    const finish = () => { done.add(id); done.add(key); };

    if (!text) { finish(); continue; }
    if (await alreadySent(db, last10, text, receivedAt)) { finish(); continue; }
    if (text.length > MAX_TEXT) {
      finish();
      await sendEmail({ to: INBOX, subject: `❌ Not texted to ${tail}: reply too long`, html: `<p>Your reply was ${text.length} characters; texts are limited to ${MAX_TEXT}. Please shorten it and reply again.</p>` });
      continue;
    }
    if (await isPhoneOptedOut(db, e164)) {
      finish();
      await sendEmail({ to: INBOX, subject: `❌ Not texted to ${tail}: they opted out`, html: `<p>This number replied STOP, so texts to it are blocked. Please call them instead: ${e164}.</p>` });
      continue;
    }
    if (!isWithinTextingHours(new Date())) {
      if (!heldNotice.has(key)) {
        heldNotice.add(key);
        await sendEmail({ to: INBOX, subject: `⏰ Text to ${tail} will go out at 8 AM`, html: `<p>Texts only go out 8 AM–9 PM. Your reply will be texted at 8 AM:</p><blockquote>${escapeHtml(text)}</blockquote>` });
      }
      continue; // not done: the next run after 8 AM sends it
    }

    finish();
    const r = await sendTelnyxSms(e164, text);
    await recordOutboundSms(db, {
      phone: e164,
      message: text,
      telnyxMessageId: r.messageId ?? null,
      fromNumber: mechanicalSmsFrom(),
      source: "inbox_reply",
      deliveryStatus: r.success ? "accepted" : "failed",
      sentByName: `${who} (email reply)`,
    }).catch((e: unknown) => console.error("[EmailToSms] record failed:", e instanceof Error ? e.message : e));
    console.log(`[EmailToSms] ${r.success ? "texted" : "send failed"} ${tail} from ${who}`);
    if (r.success) sent++;
    await sendEmail({
      to: INBOX,
      subject: r.success ? `✅ Texted ${tail}: ${text.slice(0, 50)}` : `❌ Text to ${tail} failed`,
      html: r.success
        ? `<p>Sent from (551) 600-7027 to ${e164}:</p><blockquote>${escapeHtml(text)}</blockquote><p>The automatic replies pause for 12 hours on this conversation. Their answer shows in the CRM SMS inbox, and you can keep replying to the lead email.</p>`
        : `<p>The text to ${e164} did not go through (${escapeHtml(r.error ?? "unknown error")}). Please reply from the CRM SMS inbox or call them.</p>`,
    });
  }
  return sent;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!).replace(/\n/g, "<br>");
}

export function startEmailToSms(db: AnyDb): void {
  if (process.env.EMAIL_TO_SMS_ENABLED === "false") return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // No Gmail connection → nothing to do (and nothing to log every minute).
      const ok = await googleCalendarProvider.getValidAccessToken().then(() => true, () => false);
      if (ok) await processEmailReplies(db);
    } catch (e) {
      console.error("[EmailToSms] tick error:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 60_000);
  setInterval(() => void tick(), 60_000);
  console.log("[EmailToSms] enabled (1-minute interval)");
}
