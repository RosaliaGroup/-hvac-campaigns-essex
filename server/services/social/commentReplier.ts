/**
 * Automatic replies to comments on our Facebook Page and Instagram posts
 * (owner, Nov 30 2026: "set up autoresponse").
 *
 * Every 10 minutes: read comments from the last 14 days on our Page posts and
 * Instagram media, skip any comment we already answered (a reply from the Page
 * or our Instagram username exists, so no extra table is needed), write a short
 * friendly reply with Claude, check it against the social content rules, and
 * post it. Comments that look like a real lead (asking for a quote, price,
 * install, "DM me", etc.) also email sales@ so a person follows up the same day.
 * Complaints, spam and anything sensitive get NO public reply; complaints are
 * emailed instead.
 *
 * Needs the Meta social token with pages_read_user_content,
 * pages_manage_engagement and instagram_manage_comments (SOCIAL_SCOPES).
 * Turned on with SOCIAL_COMMENT_REPLIES_ENABLED=true (same designated instance
 * as the scheduled post worker).
 */
import * as dbModule from "../../db";
import { callAnthropicModelChain } from "../../_core/anthropic";
import { sendEmail } from "../emailService";
import { socialRuleViolation } from "./instagram";
import { saveInboundLead } from "../growth/inboundLead";

const GRAPH = "https://graph.facebook.com/v18.0";
const INBOX = "sales@mechanicalenterprise.com";
const LOOKBACK_DAYS = 14;
const MAX_REPLIES_PER_TICK = 10;

export interface CommentToAnswer {
  platform: "facebook" | "instagram";
  id: string;
  text: string;
  author: string;
  postCaption: string;
  permalink: string;
}

export interface ReplyDecision {
  action: "reply" | "skip" | "escalate";
  reply: string;
  lead: boolean;
  reason?: string;
}

const SYSTEM = `You reply to comments on the Facebook and Instagram posts of Mechanical Enterprise LLC, a licensed heating and cooling installation company in Newark, New Jersey. You write as the company, warm, short and human (1–2 sentences, at most one emoji). Match the comment's language (English or Spanish).

What we do: replace and install heating and cooling systems (furnaces, boilers, heat pumps, central AC, ductless mini-splits) for homeowners and buildings in North and Central New Jersey. Free in-home estimate with a written quote. Book: mechanicalenterprise.com/qualify or call (862) 419-1763.

Rules for every reply:
- Never give prices, ranges or financing terms. If asked about rebates: PSE&G offers instant rebates on qualifying high-efficiency systems for PSE&G customers, and we check what their home qualifies for at the free estimate. Never give a rebate amount or promise a rebate; never mention tax credits or on-bill financing.
- Never ask for or repeat an address or phone number in public. Never share personal details. No other phone numbers.
- Jokes, polls and "thermostat wars" style posts: answer playfully and briefly, no sales pitch.
- A real interest (asks about a quote, price, install, replacement, "DM me", "how much", "do you service my town"): thank them and invite them to book the free estimate at mechanicalenterprise.com/qualify or call (862) 419-1763 → lead=true.
- Complaints, angry or negative comments, anything about a past job, safety (gas smell, carbon monoxide, no heat with elderly or kids): do NOT reply publicly → action "escalate". For a gas smell the person must call their gas utility or 911 — still escalate, never reply.
- Spam, links, scams, bots, comments by other businesses selling something, or nothing to answer (just a tag of a friend): action "skip".

Answer with JSON only: {"action":"reply"|"skip"|"escalate","reply":"...","lead":true|false,"reason":"short"}`;

/** Parse Claude's JSON answer safely. */
export function parseDecision(raw: string): ReplyDecision | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const action = j.action === "reply" || j.action === "escalate" ? j.action : "skip";
    const reply = typeof j.reply === "string" ? j.reply.trim().slice(0, 600) : "";
    if (action === "reply" && !reply) return { action: "skip", reply: "", lead: !!j.lead, reason: "empty reply" };
    return { action, reply, lead: !!j.lead, reason: typeof j.reason === "string" ? j.reason : undefined };
  } catch {
    return null;
  }
}

/** Final safety check before anything is posted publicly. */
export function unsafeReply(reply: string): string | null {
  const rule = socialRuleViolation(reply);
  if (rule) return rule;
  // Only our public numbers may appear.
  const phones = reply.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? [];
  for (const p of phones) {
    const d = p.replace(/\D/g, "");
    if (d !== "8624191763" && d !== "5516007027") return p;
  }
  if (/https?:\/\/(?!(www\.)?mechanicalenterprise\.com)/i.test(reply)) return "external link";
  return null;
}

async function graphGet(path: string, token: string): Promise<any> {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${GRAPH}/${path}${sep}access_token=${encodeURIComponent(token)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Graph GET ${path.split("?")[0]}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

async function graphPost(path: string, token: string, body: Record<string, string>): Promise<any> {
  const r = await fetch(`${GRAPH}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, access_token: token }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Graph POST ${path}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

/** Comments on our posts that nobody from our side has answered yet. */
export async function findUnansweredComments(): Promise<{ comments: CommentToAnswer[]; token: string; pageId: string; igId?: string } | null> {
  const cred = (await dbModule.getAiVaCredentials("facebook")) as Record<string, string> | undefined;
  if (!cred?.accessToken || !cred.pageId) return null;
  const token = cred.accessToken;
  const since = Math.floor((Date.now() - LOOKBACK_DAYS * 86400_000) / 1000);
  const out: CommentToAnswer[] = [];

  // Facebook Page posts
  try {
    const fb = await graphGet(
      `${cred.pageId}/posts?since=${since}&limit=30&fields=id,message,permalink_url,comments.limit(50){id,message,from,created_time,comments.limit(20){from}}`,
      token
    );
    for (const post of fb.data ?? []) {
      for (const c of post.comments?.data ?? []) {
        if (!c.message || c.from?.id === cred.pageId) continue;
        const answered = (c.comments?.data ?? []).some((r: any) => r.from?.id === cred.pageId);
        if (answered) continue;
        out.push({ platform: "facebook", id: c.id, text: c.message, author: c.from?.name ?? "", postCaption: String(post.message ?? "").slice(0, 400), permalink: post.permalink_url ?? "" });
      }
    }
  } catch (e) {
    console.error("[CommentReplies] facebook read failed:", e instanceof Error ? e.message : e);
  }

  // Instagram media
  if (cred.instagramAccountId) {
    try {
      const me = await graphGet(`${cred.instagramAccountId}?fields=username`, token);
      const media = await graphGet(
        `${cred.instagramAccountId}/media?limit=30&fields=id,caption,permalink,timestamp,comments.limit(50){id,text,username,timestamp,replies{username}}`,
        token
      );
      for (const m of media.data ?? []) {
        if (m.timestamp && Date.parse(m.timestamp) / 1000 < since) continue;
        for (const c of m.comments?.data ?? []) {
          if (!c.text || c.username === me.username) continue;
          const answered = (c.replies?.data ?? []).some((r: any) => r.username === me.username);
          if (answered) continue;
          out.push({ platform: "instagram", id: c.id, text: c.text, author: c.username ?? "", postCaption: String(m.caption ?? "").slice(0, 400), permalink: m.permalink ?? "" });
        }
      }
    } catch (e) {
      console.error("[CommentReplies] instagram read failed:", e instanceof Error ? e.message : e);
    }
  }
  // Ads (owner, Nov 30: "include comments on your ads"). Ad posts are hidden ("dark") Page posts and
  // Instagram media that don't show up in /posts or /media, so list them from the ad account.
  try {
    const ads = (await dbModule.getAiVaCredentials("meta_ads")) as Record<string, string> | undefined;
    const adsToken = ads?.access_token || ads?.user_access_token;
    const acct = (ads?.ad_account_id || process.env.META_AD_ACCOUNT_ID || "842920828353492").replace(/^act_/, "");
    if (adsToken) {
      const list = await graphGet(
        `act_${acct}/ads?limit=50&effective_status=["ACTIVE","PAUSED","IN_PROCESS","WITH_ISSUES"]&fields=name,creative{effective_object_story_id,effective_instagram_media_id}`,
        adsToken
      );
      const seenFb = new Set(out.map((c) => c.id));
      for (const ad of list.data ?? []) {
        const story = ad.creative?.effective_object_story_id;
        const igMedia = ad.creative?.effective_instagram_media_id;
        if (story) {
          try {
            const cm = await graphGet(`${story}/comments?limit=50&fields=id,message,from,created_time,comments.limit(20){from}`, token);
            for (const c of cm.data ?? []) {
              if (!c.message || seenFb.has(c.id) || c.from?.id === cred.pageId) continue;
              if (c.created_time && Date.parse(c.created_time) / 1000 < since) continue;
              if ((c.comments?.data ?? []).some((r: any) => r.from?.id === cred.pageId)) continue;
              out.push({ platform: "facebook", id: c.id, text: c.message, author: c.from?.name ?? "", postCaption: `Our ad: ${ad.name ?? ""}`, permalink: `https://facebook.com/${story}` });
            }
          } catch (e) {
            console.error("[CommentReplies] ad post read failed:", e instanceof Error ? e.message : e);
          }
        }
        if (igMedia && cred.instagramAccountId) {
          try {
            const me = await graphGet(`${cred.instagramAccountId}?fields=username`, token);
            const cm = await graphGet(`${igMedia}/comments?limit=50&fields=id,text,username,timestamp,replies{username}`, token);
            for (const c of cm.data ?? []) {
              if (!c.text || c.username === me.username) continue;
              if (c.timestamp && Date.parse(c.timestamp) / 1000 < since) continue;
              if ((c.replies?.data ?? []).some((r: any) => r.username === me.username)) continue;
              out.push({ platform: "instagram", id: c.id, text: c.text, author: c.username ?? "", postCaption: `Our ad: ${ad.name ?? ""}`, permalink: "" });
            }
          } catch (e) {
            console.error("[CommentReplies] ad media read failed:", e instanceof Error ? e.message : e);
          }
        }
      }
    }
  } catch (e) {
    console.error("[CommentReplies] ads read failed:", e instanceof Error ? e.message : e);
  }

  return { comments: out, token, pageId: cred.pageId, igId: cred.instagramAccountId || undefined };
}

async function decide(c: CommentToAnswer): Promise<ReplyDecision | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const r = await callAnthropicModelChain({
    apiKey,
    models: ["claude-sonnet-5", "claude-haiku-4-5"],
    system: SYSTEM,
    messages: [{ role: "user", content: `Platform: ${c.platform}\nOur post: ${c.postCaption}\n\nComment by ${c.author}: ${c.text}` }],
    maxTokens: 300,
  });
  return r.ok ? parseDecision(r.text ?? "") : null;
}

function esc(s: string) {
  return s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!);
}

async function notify(c: CommentToAnswer, subject: string, note: string, reply?: string) {
  await sendEmail({
    to: INBOX,
    subject,
    html: `<p><b>${c.platform === "facebook" ? "Facebook" : "Instagram"} comment</b> by ${esc(c.author)}:</p><blockquote>${esc(c.text)}</blockquote>` +
      (reply ? `<p>We replied: <i>${esc(reply)}</i></p>` : "") +
      `<p>${esc(note)}</p>${c.permalink ? `<p><a href="${esc(c.permalink)}">Open the post</a></p>` : ""}`,
  }).catch((e) => console.error("[CommentReplies] email failed:", e));
}

/** First line of the private message that opens a DM from a lead comment. */
export function privateReplyText(author: string) {
  const first = author.trim().split(/\s+/)[0]?.replace(/[^A-Za-zÀ-ÿ'-]/g, "") ?? "";
  return `Hi${first ? ` ${first}` : ""}! Thanks for your comment on our post. Happy to set up a free in-home estimate. Just reply here with your name, phone number and town, and a good day and time, or book online at mechanicalenterprise.com/qualify.`;
}

async function graphPostJson(path: string, token: string, body: unknown): Promise<any> {
  const r = await fetch(`${GRAPH}/${path}?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Graph POST ${path}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

/**
 * A comment that looks like a real lead: save it in CRM Leads and send ONE private
 * reply (Messenger / Instagram DM) so the DM bot can collect their phone. Once they
 * answer with a phone number, the DM lead goes into speed-to-lead (text + Jessica call).
 */
async function handleCommentLead(c: CommentToAnswer, found: { token: string; pageId: string; igId?: string }, publicReply: string) {
  let dmSent = false;
  try {
    const sender = c.platform === "facebook" ? found.pageId : found.igId;
    if (sender) {
      await graphPostJson(`${sender}/messages`, found.token, {
        recipient: { comment_id: c.id },
        message: { text: privateReplyText(c.author) },
      });
      dmSent = true;
    }
  } catch (e) {
    console.error(`[CommentReplies] private reply failed on ${c.id}:`, e instanceof Error ? e.message : e);
  }
  try {
    await saveInboundLead({
      name: c.author || null,
      message: [`${c.platform === "facebook" ? "Facebook" : "Instagram"} comment lead`, `Comment: ${c.text}`, `On: ${c.postCaption}`, `We replied publicly: ${publicReply}`, dmSent ? "Private message sent asking for phone + town (the DM bot takes over when they answer)." : "Private message could not be sent: message them on the platform."].join("\n"),
      pageUrl: c.permalink || null,
      utmSource: c.platform,
      utmMedium: "social_comment",
      channel: "social",
      dedupeKey: `comment:${c.id}`,
    });
  } catch (e) {
    console.error("[CommentReplies] CRM save failed:", e instanceof Error ? e.message : e);
  }
  await notify(
    c,
    `🔥 New comment lead — ${c.platform} — ${c.author}`,
    dmSent
      ? "Saved in CRM Leads. We sent them a private message asking for their phone and town; when they answer, the DM bot books them and they get the text + Jessica call. Add a phone in the Lead Inbox if you get it another way: that starts the follow-up too."
      : "Saved in CRM Leads. The private message could not be sent, so message them on the platform today. Adding their phone in the Lead Inbox starts the text + Jessica call.",
    publicReply,
  );
}

export async function replyToNewComments(): Promise<{ replied: number; escalated: number; skipped: number }> {
  const found = await findUnansweredComments();
  const stats = { replied: 0, escalated: 0, skipped: 0 };
  if (!found) return stats;
  for (const c of found.comments.filter((x) => !handled.has(x.id)).slice(0, MAX_REPLIES_PER_TICK)) {
    const d = await decide(c);
    if (!d) continue; // AI unavailable: try again next tick
    if (d.action === "escalate") {
      handled.add(c.id);
      await notify(c, `⚠️ Comment needs Ana — ${c.platform}`, `Not answered publicly (${d.reason ?? "sensitive"}). Please reply yourself.`);
      stats.escalated++;
      continue;
    }
    if (d.action === "skip") {
      handled.add(c.id);
      stats.skipped++;
      continue;
    }
    const bad = unsafeReply(d.reply);
    if (bad) {
      handled.add(c.id);
      await notify(c, `⚠️ Comment reply blocked — ${c.platform}`, `The automatic reply broke a content rule ("${bad}"), so nothing was posted. Please reply yourself.`);
      stats.escalated++;
      continue;
    }
    try {
      if (c.platform === "facebook") await graphPost(`${c.id}/comments`, found.token, { message: d.reply });
      else await graphPost(`${c.id}/replies`, found.token, { message: d.reply });
      console.log(`[CommentReplies] replied on ${c.platform} comment ${c.id}${d.lead ? " (lead)" : ""}`);
      stats.replied++;
      if (d.lead) await handleCommentLead(c, found, d.reply);
    } catch (e) {
      console.error(`[CommentReplies] reply failed on ${c.id}:`, e instanceof Error ? e.message : e);
    }
  }
  return stats;
}

// Skipped/escalated comments have no reply from us, so they would be seen again
// every tick; remember them for the life of the process (after a restart they are
// looked at once more, so an escalation email can repeat at most once per deploy).
const handled = new Set<string>();

export function startCommentReplier(): void {
  if (process.env.SOCIAL_COMMENT_REPLIES_ENABLED !== "true") return;
  if (process.env.SOCIAL_SCHEDULED_WORKER_ENABLED !== "true") return;
  console.log("[CommentReplies] enabled (10-minute interval)");
  const tick = () =>
    replyToNewComments()
      .then((s) => { if (s.replied || s.escalated) console.log("[CommentReplies] tick", s); })
      .catch((err) => console.error("[CommentReplies] tick error:", err));
  setTimeout(tick, 60_000);
  setInterval(tick, 10 * 60 * 1000);
}
