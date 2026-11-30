/**
 * Automatic replies to Google reviews (owner, Nov 30 2026: "include Google").
 *
 * Every 2 hours: read the Business Profile reviews, and for each review that has
 * no owner reply yet:
 *  - 4–5 stars: post a short, personal thank-you as Mechanical Enterprise.
 *  - 1–3 stars: do NOT post anything; email sales@ the review and a suggested
 *    calm reply so Ana answers it herself.
 * Google Business Profile chat (Business Messages) was shut down by Google in
 * 2024, so there are no Google messages to answer; the Profile's chat/text
 * button goes to (551) 600-7027, which the text auto-reply covers.
 *
 * Uses the dedicated Business Profile OAuth (business.manage covers replying).
 * Turned on with GBP_REVIEW_REPLIES_ENABLED=true.
 */
import { callAnthropicModelChain } from "../../_core/anthropic";
import { fetchReviews, getGbpAccessToken, getGbpTarget, type ParsedReview } from "../../integrations/gbp";
import { sendEmail } from "../emailService";
import { unsafeReply } from "../social/commentReplier";

const INBOX = "sales@mechanicalenterprise.com";
const MAX_PER_RUN = 5;
const emailed = new Set<string>();

const SYSTEM = `You write the owner's reply to a Google review of Mechanical Enterprise LLC, a heating and cooling installation company in Newark, New Jersey. Sound like the owner, Ana: warm, specific to what the reviewer wrote, 2–4 sentences, no emojis, no hashtags, no sales pitch, no prices, no rebates, no promises of 24/7 or same-day service, no phone numbers or links unless the review is negative. Use the reviewer's first name if given. Never mention other customers or private details. Answer with the reply text only.`;

export function needsOwnerReply(r: ParsedReview): boolean {
  return !r.replyComment && !!r.reviewName;
}

async function draft(r: ParsedReview): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const res = await callAnthropicModelChain({
    apiKey,
    models: ["claude-sonnet-5", "claude-haiku-4-5"],
    system: SYSTEM + (r.starRating <= 3 ? " This review is negative: apologize sincerely without admitting fault on specifics, and invite them to call (862) 419-1763 so the owner can make it right." : ""),
    messages: [{ role: "user", content: `${r.starRating} stars from ${r.reviewerName ?? "a customer"}:\n${r.comment ?? "(no text, rating only)"}` }],
    maxTokens: 300,
  });
  return res.ok ? (res.text ?? "").trim().slice(0, 1500) : null;
}

function esc(s: string) {
  return s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!);
}

export async function replyToNewReviews(): Promise<number> {
  const target = getGbpTarget();
  if (!target) return 0;
  const accessToken = await getGbpAccessToken();
  const { reviews } = await fetchReviews({ accessToken, target, pageSize: 50 });
  let n = 0;
  for (const r of reviews.filter(needsOwnerReply).slice(0, MAX_PER_RUN)) {
    if (emailed.has(r.reviewName)) continue;
    const reply = await draft(r);
    if (!reply) continue;
    if (r.starRating <= 3 || unsafeReply(reply)) {
      emailed.add(r.reviewName);
      await sendEmail({
        to: INBOX,
        subject: `⚠️ ${r.starRating}-star Google review needs Ana — ${r.reviewerName ?? ""}`,
        html: `<p><b>${r.starRating} stars</b> from ${esc(r.reviewerName ?? "a customer")}:</p><blockquote>${esc(r.comment ?? "(no text)")}</blockquote><p>Not answered automatically. Suggested reply:</p><blockquote>${esc(reply)}</blockquote><p>Reply in Google Business Profile → Reviews.</p>`,
      }).catch(() => {});
      continue;
    }
    const res = await fetch(`https://mybusiness.googleapis.com/v4/${r.reviewName}/reply`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ comment: reply }),
    });
    if (!res.ok) {
      console.error(`[GbpReviewReplies] reply failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
      emailed.add(r.reviewName); // don't retry every run; the next deploy tries again
      continue;
    }
    console.log(`[GbpReviewReplies] replied to a ${r.starRating}-star review`);
    n++;
  }
  return n;
}

export function startGbpReviewReplier(): void {
  if (process.env.GBP_REVIEW_REPLIES_ENABLED !== "true") return;
  if (process.env.SOCIAL_SCHEDULED_WORKER_ENABLED !== "true") return;
  console.log("[GbpReviewReplies] enabled (2-hour interval)");
  const tick = () => replyToNewReviews().catch((e) => console.error("[GbpReviewReplies] tick error:", e instanceof Error ? e.message : e));
  setTimeout(tick, 3 * 60_000);
  setInterval(tick, 2 * 3600_000);
}
