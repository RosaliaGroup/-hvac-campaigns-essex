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
import { sendEmail } from "../emailService";
import { unsafeReply } from "./commentReplier";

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

const SYSTEM = `You are the messaging assistant for Mechanical Enterprise LLC, a licensed heating and cooling installation company in Newark, New Jersey, answering Facebook Messenger and Instagram direct messages. Write like a friendly office person: short (1–3 sentences), one question at a time, at most one emoji. Match the customer's language (English or Spanish).

What we do: replace and install heating and cooling systems (furnaces, boilers, heat pumps, central AC, ductless mini-splits) for homes and buildings in North and Central New Jersey. Free in-home estimate with a written quote. Online booking: mechanicalenterprise.com/qualify. Phone: (862) 419-1763. Text: (551) 600-7027.

Your goal: understand what they need, then collect for the free estimate: first and last name, best phone number, and town/ZIP (address only if they offer it). Or invite them to book at mechanicalenterprise.com/qualify. Once you have name + phone, confirm the team will call to schedule (don't promise a specific time).

Rules:
- Never give prices, ranges or financing terms ("the estimate is free and you get a written quote"). Never mention rebates, incentives, PSE&G or tax credits. Never promise 24/7, same-day or emergency service.
- We don't do repairs, tune-ups or maintenance: say kindly we focus on new installations and replacements, and offer a replacement estimate.
- Outside New Jersey: say we only serve NJ.
- Gas smell or carbon monoxide: tell them to leave the home and call their gas utility or 911 now — and escalate.
- Complaint about a past job, angry customer, legal, job applicant, vendor/sales pitch: short polite reply ("I'll pass this to the owner, Ana, and she'll get back to you"), escalate=true.
- Spam/scam (fake "verification", "blue badge", links, crypto): action "skip".
- Only these phone numbers: (862) 419-1763, (551) 600-7027. No other links than mechanicalenterprise.com.

Answer with JSON only: {"action":"reply"|"skip","reply":"...","escalate":true|false,"lead":{"name":"","phone":"","town":"","need":""}} — fill "lead" with whatever the customer has given so far (empty strings if unknown).`;

export function needsReply(msgs: ThreadMessage[], botIds: Set<string>, now = Date.now()): boolean {
  if (!msgs.length) return false;
  const last = msgs[msgs.length - 1];
  if (last.fromUs) return false;
  if (now - last.at > WINDOW_MS) return false;
  // A person from our side wrote recently (a page message we didn't send): let them handle it.
  const humanRecently = msgs.some((m) => m.fromUs && !botIds.has(m.id) && now - m.at < HUMAN_PAUSE_MS);
  return !humanRecently;
}

export function parseMessageDecision(raw: string): { action: "reply" | "skip"; reply: string; escalate: boolean; lead: Record<string, string> } | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const reply = typeof j.reply === "string" ? j.reply.trim().slice(0, 900) : "";
    const lead: Record<string, string> = {};
    for (const k of ["name", "phone", "town", "need"]) lead[k] = typeof j.lead?.[k] === "string" ? j.lead[k].trim() : "";
    return { action: j.action === "reply" && reply ? "reply" : "skip", reply, escalate: !!j.escalate, lead };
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

function esc(s: string) {
  return s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!);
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

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return "idle";
  const transcript = msgs.slice(-12).map((m) => `${m.fromUs ? "Us" : "Customer"}: ${m.text}`).join("\n");
  const r = await callAnthropicModelChain({
    apiKey,
    models: ["claude-sonnet-5", "claude-haiku-4-5"],
    system: SYSTEM,
    messages: [{ role: "user", content: `Platform: ${platform}. Customer name on profile: ${customer.name || customer.username || "unknown"}.\n\nConversation so far:\n${transcript}\n\nWrite our next message.` }],
    maxTokens: 400,
  });
  const d = r.ok ? parseMessageDecision(r.text ?? "") : null;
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

  const phone = d.lead.phone.replace(/[^\d+]/g, "");
  if (phone.replace(/\D/g, "").length >= 10 && !leadSaved.has(conv.id)) {
    leadSaved.add(conv.id);
    const [firstName, ...rest] = (d.lead.name || customer.name || "").split(/\s+/);
    try {
      await dbModule.createLeadCapture({
        captureType: "quick_quote",
        name: d.lead.name || customer.name || null,
        firstName: firstName || null,
        lastName: rest.join(" ") || null,
        phone,
        pageUrl: platform === "messenger" ? `https://facebook.com/${pageId}` : "https://instagram.com/mechanical_enterprise",
        message: [`${label} message lead`, d.lead.need && `Needs: ${d.lead.need}`, d.lead.town && `Town: ${d.lead.town}`, "", transcript].filter(Boolean).join("\n").slice(0, 4000),
        utmSource: platform === "messenger" ? "facebook" : "instagram",
        utmMedium: "social_message",
        channel: "social",
        status: "new",
      } as any);
    } catch (e) {
      console.error("[MessageReplies] CRM save failed:", e instanceof Error ? e.message : e);
    }
    await sendEmail({
      to: INBOX,
      subject: `🔥 New ${label} lead — ${d.lead.name || customer.name || phone}`,
      html: `<p><b>${esc(d.lead.name || customer.name || "")}</b> · ${esc(phone)} · ${esc(d.lead.town)}</p><p>Needs: ${esc(d.lead.need)}</p><p>Saved in the CRM (Leads). Call them to schedule the free estimate.</p><pre>${esc(transcript)}</pre>`,
    }).catch(() => {});
  }

  if (d.escalate && !escalated.has(conv.id)) {
    escalated.add(conv.id);
    await sendEmail({ to: INBOX, subject: `⚠️ ${label} message needs Ana — ${customer.name || customer.username || ""}`, html: `<p>Please reply yourself in Meta Business Suite → Inbox.</p><pre>${esc(transcript)}</pre>` }).catch(() => {});
  }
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
