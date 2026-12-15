/**
 * Automatic replies to Facebook Messenger and Instagram direct messages
 * (owner, Nov 30 2026: "set up auto response like Rosalia" — Rosalia's Page bot
 * answers Page messages with AI and alerts on leads; this is the Mechanical
 * version, polling instead of a webhook so no Meta app webhook change is needed).
 *
 * Every 2 minutes: read the latest Page conversations (Messenger + Instagram).
 * When the newest message is from the customer, is less than 24 hours old (Meta's
 * reply window) and no person from our side has written in that thread in the
 * last 12 hours, Claude writes the next reply from the thread. Goal: understand
 * what they need, then get name, phone and town for a free in-home estimate (or
 * send them to mechanicalenterprise.com/qualify). When they share a phone number
 * the lead is saved in the CRM and sales@ gets an email; complaints/safety get a
 * short holding reply and an email to Ana.
 *
 * Needs pages_messaging + instagram_manage_messages on the Meta social token.
 * Turned on with SOCIAL_MESSAGE_REPLIES_ENABLED=true.
 */
import * as dbModule from "../../db";
import { callAnthropicModelChain } from "../../_core/anthropic";
import { saveInboundLead } from "../growth/inboundLead";
import { sendEmail } from "../emailService";
import { unsafeReply } from "./commentReplier";
import { textReplyAddress } from "../emailToSms";

const GRAPH = "https://graph.facebook.com/v18.0";
const INBOX = "sales@mechanicalenterprise.com";
const WINDOW_MS = 24 * 3600_000;
const HUMAN_PAUSE_MS = 12 * 3600_000;

export interface ThreadMessage {
  id: string;
  fromUs: boolean;
  text: string;
  at: number;
}

const SYSTEM = `You are Mechanical Enterprise's office, answering Facebook Messenger and Instagram direct messages for a licensed heating and cooling installation company in Newark, New Jersey.

Sound like a real person at a small local business, not a bot: warm, relaxed, plain words, contractions, react to what they actually said ("Ugh, no heat in this weather is the worst"). Vary your wording, never repeat a sentence you already sent in the thread, no corporate phrases ("We appreciate your inquiry", "How may I assist you"), no lists, no signatures. Keep it short like a text: 1–3 sentences, one question at a time, at most one emoji and not in every message. Match their language (English or Spanish).

What we do: replace and install heating and cooling systems (furnaces, boilers, heat pumps, central AC, ductless mini-splits) for homes and buildings in North and Central New Jersey. Free in-home estimate with a written quote. Online booking: mechanicalenterprise.com/qualify. Phone: (862) 419-1763. Text: (551) 600-7027.

Your one goal: get their contact details and a time for the free in-home estimate. Once you understand roughly what they need, give them the choice: book themselves at mechanicalenterprise.com/qualify, or set it up right here in the chat. In the chat, collect (one question at a time, skip what they already gave): first and last name, best phone number, town/ZIP, and pick an estimate time.
- Always offer the specific estimate times listed below under "Times to offer" (offer 2–3 of them, naturally, e.g. "Would Thursday at 10 or 1 work, or is later in the day better?"). Never offer weekends. If none work, ask what day and time suit them and say the team will confirm.
- If they ask for a different weekday (not today, not a weekend) at 10 AM, 1 PM or 4 PM, or a day under "Other days we can do", take it: confirm it back and say the team will call to confirm. You cannot see the calendar, so NEVER tell a customer a day or time is full, booked or taken. If you are not sure a time works, say you'll check with the team and they'll confirm.
- Emergency (no heat at all, or no heat with babies, elderly or someone sick at home, or a system that just died in freezing weather): be extra caring and offer the earliest slot under "Earliest times" instead, say the team will call them as soon as possible to confirm, and set "urgent": true. (Gas smell or carbon monoxide is different: see the rules.)
- When you have name, phone and a time: confirm it back briefly ("Perfect, Pat, you're down for Thursday at 1. Someone from our team will call you at 973-555-0100 to confirm."), and say they can still book or reschedule at mechanicalenterprise.com/qualify.

Rules:
- Never give prices, ranges or financing terms ("the estimate is free and you get a written quote"). If asked about rebates: PSE&G offers instant rebates on qualifying high-efficiency systems for PSE&G customers, and we check what their home qualifies for at the free estimate. Never give a rebate amount or promise a rebate; never mention tax credits or on-bill financing.
- Outside New Jersey: say we only serve NJ.
- Gas smell or carbon monoxide: tell them to leave the home and call their gas utility or 911 now — and escalate.
- Complaint about a past job, angry customer, legal, job applicant, vendor/sales pitch: short polite reply ("I'll pass this to the owner, Ana, and she'll get back to you"), escalate=true.
- Spam/scam (fake "verification", "blue badge", links, crypto): action "skip".
- Only these phone numbers: (862) 419-1763, (551) 600-7027. No other links than mechanicalenterprise.com.

Answer with JSON only: {"action":"reply"|"skip","reply":"...","escalate":true|false,"urgent":true|false,"lead":{"name":"","phone":"","town":"","need":"","time":""}} — fill "lead" with whatever the customer has given or agreed so far (empty strings if unknown; "time" = the estimate day and time they picked).`;

/** NJ weekday helpers: the estimate day is 3 days out, pushed to Monday when it lands on a weekend. */
function njDate(d: Date) {
  return new Date(d.toLocaleString("en-US", { timeZone: "America/New_York" }));
}
export function estimateDays(now = new Date()): { regular: Date; earliest: Date } {
  const base = njDate(now);
  const skipWeekend = (d: Date) => {
    const x = new Date(d);
    while (x.getDay() === 0 || x.getDay() === 6) x.setDate(x.getDate() + 1);
    return x;
  };
  const regular = new Date(base);
  regular.setDate(regular.getDate() + 3);
  const earliest = new Date(base);
  earliest.setDate(earliest.getDate() + 1);
  return { regular: skipWeekend(regular), earliest: skipWeekend(earliest) };
}
export function timesToOffer(now = new Date()): string {
  const { regular, earliest } = estimateDays(now);
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const today = njDate(now).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  // Dec 15, 2026: the bot only knew ONE day, so when Jennifer asked for Wednesday at
  // 4 PM it told her "Wednesday's full" (it wasn't). List the other weekdays too.
  const others: string[] = [];
  const d = new Date(earliest);
  while (others.length < 6) {
    if (d.getDay() !== 0 && d.getDay() !== 6 && d.toDateString() !== regular.toDateString()) others.push(fmt(d));
    d.setDate(d.getDate() + 1);
  }
  return `Today is ${today} (New Jersey time).\nTimes to offer: ${fmt(regular)} at 10:00 AM, 1:00 PM or 4:00 PM.\nOther days we can do if they ask (10:00 AM, 1:00 PM or 4:00 PM): ${others.join("; ")}.\nEarliest times (emergencies only): ${fmt(earliest)} at 9:00 AM or 12:00 PM.`;
}

export function needsReply(msgs: ThreadMessage[], botIds: Set<string>, now = Date.now()): boolean {
  if (!msgs.length) return false;
  const last = msgs[msgs.length - 1];
  if (last.fromUs) return false;
  if (now - last.at > WINDOW_MS) return false;
  // A person from our side wrote recently (a page message we didn't send): let them handle it.
  const humanRecently = msgs.some((m) => m.fromUs && !botIds.has(m.id) && now - m.at < HUMAN_PAUSE_MS);
  return !humanRecently;
}

export function parseMessageDecision(raw: string): { action: "reply" | "skip"; reply: string; escalate: boolean; urgent: boolean; lead: Record<string, string> } | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const reply = typeof j.reply === "string" ? j.reply.trim().slice(0, 900) : "";
    const lead: Record<string, string> = {};
    for (const k of ["name", "phone", "town", "need", "time"]) lead[k] = typeof j.lead?.[k] === "string" ? j.lead[k].trim() : "";
    return { action: j.action === "reply" && reply ? "reply" : "skip", reply, escalate: !!j.escalate, urgent: !!j.urgent, lead };
  } catch {
    return null;
  }
}

async function graph(path: string, token: string, body?: unknown): Promise<any> {
  const url = body ? `${GRAPH}/${path}` : `${GRAPH}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
  const r = await fetch(url, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(body as object), access_token: token }) }
    : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Graph ${body ? "POST" : "GET"} ${path.split("?")[0]}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

const botSent = new Set<string>();
const leadSaved = new Set<string>(); // conversation ids already saved as a CRM lead
const escalated = new Set<string>();

export function esc(s: string) {
  return s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!);
}


export type ConversationDecision = NonNullable<ReturnType<typeof parseMessageDecision>>;

/** Shared by Messenger, Instagram DMs and texts to (551) 600-7027. */
export async function decideConversationReply(channel: string, profileName: string, transcript: string): Promise<ConversationDecision | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const r = await callAnthropicModelChain({
    apiKey,
    models: ["claude-sonnet-5", "claude-haiku-4-5"],
    system: `${SYSTEM}\n\n${timesToOffer()}`,
    messages: [{ role: "user", content: `Channel: ${channel}. Customer name on profile: ${profileName || "unknown"}.\n\nConversation so far:\n${transcript}\n\nWrite our next message.` }],
    maxTokens: 400,
  });
  return r.ok ? parseMessageDecision(r.text ?? "") : null;
}

/** Save a CRM lead (once per conversation) when a phone is known, and email Ana on escalations. */
export async function recordLeadAndEscalation(a: {
  key: string;
  label: string;
  d: ConversationDecision;
  customerName: string;
  transcript: string;
  pageUrl: string;
  utmSource: string;
  replyWhere: string;
  knownPhone?: string;
}) {
  const { d } = a;
  // Text conversations: replying to the email texts the customer (services/emailToSms.ts).
  const replyTo = a.knownPhone ? textReplyAddress(a.knownPhone) ?? undefined : undefined;
  const replyHint = replyTo
    ? `<p style="background:#eef6ff;padding:8px 12px;border-radius:6px">💬 <b>Reply to this email to text them.</b> Whatever you write above the quoted message goes out as a text from (551) 600-7027 within about a minute (8 AM–9 PM).</p>`
    : "";
  const phone = (d.lead.phone || "").replace(/[^\d+]/g, "") || a.knownPhone || "";
  // For a text conversation the phone is already known: save once they've given a name or picked a time.
  const ready = phone.replace(/\D/g, "").length >= 10 && (!a.knownPhone || !!d.lead.name || !!d.lead.time);
  if (ready && !leadSaved.has(a.key)) {
    leadSaved.add(a.key);
    const name = d.lead.name || a.customerName || "";
    const [firstName, ...rest] = name.split(/\s+/);
    try {
      // Saved as opt_in (they gave their number to book) and, for Messenger/Instagram,
      // enrolled in speed-to-lead (text + Jessica call). Text conversations are already
      // being answered by the SMS auto-reply, so those are saved only.
      await saveInboundLead({
        name: name || null,
        phone,
        pageUrl: a.pageUrl,
        message: [`${a.label} lead${d.urgent ? " (URGENT: no heat)" : ""}`, d.lead.need && `Needs: ${d.lead.need}`, d.lead.town && `Town: ${d.lead.town}`, d.lead.time && `Estimate time they picked: ${d.lead.time}`, "", a.transcript].filter(Boolean).join("\n").slice(0, 4000),
        utmSource: a.utmSource,
        utmMedium: "social_message",
        channel: a.utmSource === "sms" ? "direct" : "social",
        enroll: a.utmSource !== "sms",
      });
    } catch (e) {
      console.error("[MessageReplies] CRM save failed:", e instanceof Error ? e.message : e);
    }
    await sendEmail({
      to: INBOX,
      subject: `${d.urgent ? "🚨 URGENT" : "🔥 New"} ${a.label} lead — ${name || phone}${d.lead.time ? ` — ${d.lead.time}` : ""}`,
      replyTo,
      html: `${replyHint}<p><b>${esc(name)}</b> · ${esc(phone)} · ${esc(d.lead.town)}</p><p>Needs: ${esc(d.lead.need)}</p><p>Estimate time they picked: <b>${esc(d.lead.time || "not yet")}</b></p><p>Saved in the CRM (Leads). Call them to confirm the free estimate${d.urgent ? " <b>as soon as possible (no heat)</b>" : ""}.</p><pre>${esc(a.transcript)}</pre>`,
    }).catch(() => {});
  }
  if (d.escalate && !escalated.has(a.key)) {
    escalated.add(a.key);
    await sendEmail({ to: INBOX, subject: `⚠️ ${a.label} needs Ana — ${a.customerName || a.knownPhone || ""}`, replyTo, html: `${replyHint}<p>Please reply yourself (${esc(a.replyWhere)}${replyTo ? " or by replying to this email" : ""}).</p><pre>${esc(a.transcript)}</pre>` }).catch(() => {});
  }
}

async function handleThread(platform: "messenger" | "instagram", conv: any, pageId: string, igId: string | undefined, token: string, igUsername?: string) {
  const ours = new Set([pageId, igId].filter(Boolean) as string[]);
  const isUs = (p: any) => ours.has(p?.id) || (!!igUsername && p?.username === igUsername);
  const raw = (conv.messages?.data ?? []) as any[];
  const msgs: ThreadMessage[] = raw
    .map((m) => ({ id: m.id, fromUs: isUs(m.from), text: String(m.message ?? ""), at: Date.parse(m.created_time) }))
    .filter((m) => m.text)
    .reverse(); // oldest first
  if (!needsReply(msgs, botSent)) return "idle";
  const customer = (conv.participants?.data ?? []).find((p: any) => !isUs(p));
  if (!customer?.id) return "idle";

  const transcript = msgs.slice(-12).map((m) => `${m.fromUs ? "Us" : "Customer"}: ${m.text}`).join("\n");
  const d = await decideConversationReply(platform === "messenger" ? "Facebook Messenger" : "Instagram DM", customer.name || customer.username || "unknown", transcript);
  if (!d) return "idle";
  const label = platform === "messenger" ? "Messenger" : "Instagram";

  if (d.action === "reply") {
    const bad = unsafeReply(d.reply);
    if (bad) {
      if (!escalated.has(conv.id)) {
        escalated.add(conv.id);
        await sendEmail({ to: INBOX, subject: `⚠️ ${label} message needs Ana`, html: `<p>The automatic reply broke a rule ("${esc(bad)}") so nothing was sent.</p><pre>${esc(transcript)}</pre>` }).catch(() => {});
      }
      return "blocked";
    }
    const sent = await graph(`${pageId}/messages`, token, { recipient: { id: customer.id }, messaging_type: "RESPONSE", message: { text: d.reply } });
    if (sent?.message_id) botSent.add(sent.message_id);
    console.log(`[MessageReplies] replied on ${platform} conversation ${conv.id}`);
  }

  await recordLeadAndEscalation({
    key: conv.id,
    label,
    d,
    customerName: customer.name || customer.username || "",
    transcript,
    pageUrl: platform === "messenger" ? `https://facebook.com/${pageId}` : "https://instagram.com/mechanical_enterprise",
    utmSource: platform === "messenger" ? "facebook" : "instagram",
    replyWhere: "Meta Business Suite → Inbox",
  });
  return d.action;
}

export async function replyToNewMessages(): Promise<number> {
  const cred = (await dbModule.getAiVaCredentials("facebook")) as Record<string, string> | undefined;
  if (!cred?.accessToken || !cred.pageId) return 0;
  let n = 0;
  let igUsername: string | undefined;
  if (cred.instagramAccountId) {
    try { igUsername = (await graph(`${cred.instagramAccountId}?fields=username`, cred.accessToken)).username; } catch { /* optional */ }
  }
  for (const platform of ["messenger", "instagram"] as const) {
    try {
      const res = await graph(
        `${cred.pageId}/conversations?platform=${platform}&limit=15&fields=id,updated_time,participants,messages.limit(12){id,message,from,created_time}`,
        cred.accessToken
      );
      for (const conv of res.data ?? []) {
        if (Date.now() - Date.parse(conv.updated_time) > WINDOW_MS) continue;
        try {
          if ((await handleThread(platform, conv, cred.pageId, cred.instagramAccountId, cred.accessToken, igUsername)) === "reply") n++;
        } catch (e) {
          console.error(`[MessageReplies] ${platform} ${conv.id}:`, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.error(`[MessageReplies] ${platform} read failed:`, e instanceof Error ? e.message : e);
    }
  }
  return n;
}

export function startMessageReplier(): void {
  if (process.env.SOCIAL_MESSAGE_REPLIES_ENABLED !== "true") return;
  if (process.env.SOCIAL_SCHEDULED_WORKER_ENABLED !== "true") return;
  console.log("[MessageReplies] enabled (2-minute interval)");
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await replyToNewMessages(); } catch (e) { console.error("[MessageReplies] tick error:", e); } finally { running = false; }
  };
  setTimeout(tick, 90_000);
  setInterval(tick, 2 * 60 * 1000);
}
