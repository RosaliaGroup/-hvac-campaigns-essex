/**
 * Jessica (Vapi AI caller) — automatic daily call review.
 *
 * Every Vapi end-of-call report is already stored as a callLogs row whose
 * transcript holds "── Full transcript ──" (server/integrations/vapiEndOfCall.ts).
 * Every 10 minutes this grades new ones against Jessica's script (shared/jessicaReview.ts)
 * and stores the result. Weekdays at 6 PM ET one email goes to sales@: number of calls,
 * bookings, each call's score + one-line summary + recording link, worst call first.
 * Fridays the email adds the week's most common mistakes.
 *
 * Off unless Railway JESSICA_REVIEW_ENABLED=true. Needs ANTHROPIC_API_KEY and
 * RESEND_API_KEY (both already set). Report address: JESSICA_REVIEW_EMAIL (default sales@).
 * Its one table is created at runtime (additive).
 */
import { and, gte, like, sql } from "drizzle-orm";
import { callLogs } from "../../drizzle/schema";
import { getDb } from "../db";
import { callAnthropicModelChain } from "../_core/anthropic";
import { sendEmail } from "./emailService";
import { easternParts } from "../../shared/prospectCadence";
import {
  JR_CHECKS, JR_SYSTEM_PROMPT, parseCallLogBlock, parseJessicaReview, topMistakes, unscorableReason, type JessicaReview,
} from "../../shared/jessicaReview";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);
const affected = (r: unknown) => Number((r as any)?.[0]?.affectedRows ?? 0);
const MODELS = () => (process.env.JESSICA_REVIEW_MODEL?.trim() ? [process.env.JESSICA_REVIEW_MODEL.trim()] : []).concat(["claude-sonnet-5", "claude-haiku-4-5"]);
const MAX_PER_SWEEP = 6;
const REPORT_TO = () => process.env.JESSICA_REVIEW_EMAIL?.trim() || "sales@mechanicalenterprise.com";

export function jessicaReviewEnabled(env: Record<string, string | undefined> = process.env) {
  return env.JESSICA_REVIEW_ENABLED?.trim().toLowerCase() === "true";
}

let ready: Promise<void> | undefined;
export function ensureJessicaTables(db: Db): Promise<void> {
  ready ??= (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS jessicaCallReviews (
      callLogId INT PRIMARY KEY, status VARCHAR(16) NOT NULL, score INT NULL, outcome VARCHAR(32) NULL,
      review JSON NULL, reason VARCHAR(64) NULL, attempts INT NOT NULL DEFAULT 0, error TEXT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS jessicaReviewRuns (
      runKey VARCHAR(64) PRIMARY KEY, startedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  })().catch(e => { ready = undefined; throw e; });
  return ready;
}

/** Start of the current Eastern day. */
function easternDayStart(now: Date): Date {
  const p = easternParts(now);
  return new Date(now.getTime() - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - now.getMilliseconds());
}

function etLabel(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(d);
}

/** Grade new Jessica calls (any not yet reviewed, last 3 days). */
export async function sweepJessicaCalls(db: Db, now = new Date()): Promise<number> {
  await ensureJessicaTables(db);
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  const since = new Date(now.getTime() - 3 * 86_400_000);
  const calls = await db.select().from(callLogs)
    .where(and(gte(callLogs.createdAt, since), like(callLogs.transcript, "%── Full transcript ──%")))
    .limit(200);
  const done = new Set(rowsOf(await db.execute(sql`SELECT callLogId FROM jessicaCallReviews
    WHERE status IN ('done','skipped') OR attempts >= 3`)).map(r => Number(r.callLogId)));
  let n = 0;
  for (const c of calls) {
    if (done.has(c.id) || n >= MAX_PER_SWEEP) continue;
    const block = parseCallLogBlock(c.transcript);
    const skip = unscorableReason(c.duration ?? null, block.transcript, block.ended);
    if (skip) {
      await db.execute(sql`INSERT INTO jessicaCallReviews (callLogId, status, reason) VALUES (${c.id}, 'skipped', ${skip})
        ON DUPLICATE KEY UPDATE status = 'skipped', reason = ${skip}`);
      continue;
    }
    if (!apiKey) break;
    n++;
    try {
      const when = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(c.createdAt);
      const r = await callAnthropicModelChain({ apiKey, models: MODELS(), system: JR_SYSTEM_PROMPT, maxTokens: 1500,
        messages: [{ role: "user", content: `Call date/time (New Jersey): ${when}\nDirection: ${c.direction}\nDuration: ${c.duration ?? "?"}s\nEnded: ${block.ended ?? "?"}\n\nTRANSCRIPT:\n${block.transcript.slice(0, 40_000)}` }] });
      const review = r.ok && r.text ? parseJessicaReview(r.text) : null;
      if (!review) throw new Error(r.error ?? "review was not valid JSON");
      await db.execute(sql`INSERT INTO jessicaCallReviews (callLogId, status, score, outcome, review, attempts)
        VALUES (${c.id}, 'done', ${review.score}, ${review.outcome}, ${JSON.stringify(review)}, 1)
        ON DUPLICATE KEY UPDATE status = 'done', score = ${review.score}, outcome = ${review.outcome},
          review = ${JSON.stringify(review)}, attempts = attempts + 1, error = NULL`);
    } catch (e) {
      await db.execute(sql`INSERT INTO jessicaCallReviews (callLogId, status, attempts, error) VALUES (${c.id}, 'failed', 1, ${(e as Error).message.slice(0, 500)})
        ON DUPLICATE KEY UPDATE status = 'failed', attempts = attempts + 1, error = ${(e as Error).message.slice(0, 500)}`);
    }
  }
  return n;
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const phoneFmt = (p: string) => { const d = p.replace(/\D/g, "").slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p; };

export type ReportCall = { id: number; direction: string; phone: string; at: Date; duration: number | null;
  recordingUrl: string | null; status: string; review: JessicaReview | null; reason: string | null };

export function reportHtml(day: Date, calls: ReportCall[], weekly: Array<{ item: string; count: number }> | null): string {
  const scored = calls.filter(c => c.review).sort((a, b) => a.review!.score - b.review!.score);
  const other = calls.filter(c => !c.review);
  const booked = scored.filter(c => c.review!.outcome === "booked").length;
  const forms = scored.filter(c => c.review!.outcome === "form_sent").length;
  const callbacks = scored.filter(c => c.review!.flags.includes("callback_requested") || c.review!.outcome === "callback");
  const avg = scored.length ? Math.round(scored.reduce((s, c) => s + c.review!.score, 0) / scored.length) : null;
  const t = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(d);
  const label = (k: string) => JR_CHECKS.find(c => c.key === k)?.label ?? k;
  const color = (s: number) => (s >= 80 ? "#1b7f3b" : s >= 60 ? "#b7791f" : "#c53030");
  const row = (c: ReportCall) => {
    const r = c.review!;
    const misses = r.misses.map(m => `<li><b>${esc(label(m.check))}</b>: ${esc(m.note)}</li>`).join("");
    const flags = r.flags.length ? `<div style="color:#c53030;font-size:12px">⚑ ${esc(r.flags.join(", ").replace(/_/g, " "))}</div>` : "";
    return `<tr><td style="vertical-align:top;padding:8px;border-bottom:1px solid #eee;font-size:22px;font-weight:700;color:${color(r.score)}">${r.score}</td>`
      + `<td style="padding:8px;border-bottom:1px solid #eee;font:14px sans-serif">`
      + `<div><b>${esc(t(c.at))}</b> · ${c.direction} · ${esc(phoneFmt(c.phone))} · ${c.duration ?? "?"}s · <i>${esc(r.outcome.replace(/_/g, " "))}</i></div>`
      + `<div style="margin:4px 0">${esc(r.summary)}</div>${flags}`
      + (misses ? `<ul style="margin:4px 0 4px 18px;padding:0;font-size:13px">${misses}</ul>` : "")
      + (r.worstMoment ? `<div style="font-size:12px;color:#555">Worst moment: “${esc(r.worstMoment)}”</div>` : "")
      + (c.recordingUrl ? `<div style="font-size:13px"><a href="${esc(c.recordingUrl)}">▶ Recording</a></div>` : "")
      + `</td></tr>`;
  };
  return `<div style="font:14px sans-serif;max-width:720px">`
    + `<h2 style="margin:0 0 4px">Jessica's calls — ${esc(etLabel(day))}</h2>`
    + `<p style="margin:0 0 12px">${calls.length} calls · ${scored.length} scored${avg != null ? ` · average <b>${avg}</b>/100` : ""} · <b>${booked}</b> booked · ${forms} booking forms sent`
    + `${callbacks.length ? ` · <b style="color:#c53030">${callbacks.length} asked for a callback</b>` : ""}</p>`
    + (callbacks.length ? `<p style="background:#fff5f5;padding:8px;border-radius:6px"><b>Call back:</b> ${callbacks.map(c => esc(phoneFmt(c.phone))).join(", ")}</p>` : "")
    + (scored.length ? `<table cellspacing="0" style="width:100%;border-collapse:collapse">${scored.map(row).join("")}</table>` : `<p>No calls to score today.</p>`)
    + (other.length ? `<p style="font-size:13px;color:#555;margin-top:12px">Not scored: ${other.map(c => `${esc(t(c.at))} ${esc(phoneFmt(c.phone))} (${esc((c.reason ?? c.status ?? "pending").replace(/_/g, " "))})`).join(" · ")}</p>` : "")
    + (weekly && weekly.length ? `<h3 style="margin:16px 0 4px">This week's most common mistakes</h3><ol style="margin:0 0 0 18px;padding:0">${weekly.map(w => `<li>${esc(w.item)} — ${w.count} calls</li>`).join("")}</ol><p style="font-size:12px;color:#777">Ask Claude for a prompt fix for any of these; nothing changes in Vapi without your OK.</p>` : "")
    + `<p style="font-size:12px;color:#777;margin-top:16px">Automatic review by the CRM. Scores are AI estimates — open the recording before acting on one. Turn off with Railway JESSICA_REVIEW_ENABLED=false.</p></div>`;
}

async function loadCalls(db: Db, from: Date, to: Date): Promise<ReportCall[]> {
  const rows = rowsOf(await db.execute(sql`SELECT c.id, c.direction, c.phoneNumber, c.createdAt, c.duration, c.recordingUrl, c.status,
      r.status AS rStatus, r.review, r.reason
    FROM callLogs c LEFT JOIN jessicaCallReviews r ON r.callLogId = c.id
    WHERE c.createdAt >= ${from} AND c.createdAt < ${to} AND c.transcript LIKE ${"%── Full transcript ──%"}
    ORDER BY c.createdAt`));
  return rows.map(r => ({
    id: Number(r.id), direction: String(r.direction), phone: String(r.phoneNumber ?? ""), at: new Date(r.createdAt),
    duration: r.duration == null ? null : Number(r.duration), recordingUrl: r.recordingUrl ?? null, status: String(r.status ?? ""),
    review: r.rStatus === "done" && r.review ? (typeof r.review === "string" ? JSON.parse(r.review) : r.review) : null,
    reason: r.reason ?? (r.rStatus === "failed" ? "review failed" : null),
  }));
}

/** Weekdays at/after 6 PM ET, once per day. */
export async function runJessicaReport(db: Db, now = new Date()) {
  const p = easternParts(now);
  if (p.weekday === "Sat" || p.weekday === "Sun" || p.hour < 18 || p.hour > 21) return null;
  await ensureJessicaTables(db);
  const key = `report-${p.year}-${p.month}-${p.day}`;
  // Grade anything left before claiming the day.
  await sweepJessicaCalls(db, now);
  const claim = await db.execute(sql`INSERT IGNORE INTO jessicaReviewRuns (runKey) VALUES (${key})`);
  if (affected(claim) !== 1) return null;
  const start = easternDayStart(now);
  const calls = await loadCalls(db, start, now);
  let weekly: Array<{ item: string; count: number }> | null = null;
  if (p.weekday === "Fri") {
    const week = await loadCalls(db, new Date(start.getTime() - 6 * 86_400_000), now);
    weekly = topMistakes(week.map(c => c.review).filter(Boolean) as JessicaReview[]);
  }
  const scored = calls.filter(c => c.review);
  const booked = scored.filter(c => c.review!.outcome === "booked").length;
  const ok = await sendEmail({ to: REPORT_TO(),
    subject: `📞 Jessica's calls ${p.month}/${p.day}: ${calls.length} calls, ${booked} booked${scored.length ? `, lowest score ${Math.min(...scored.map(c => c.review!.score))}` : ""}`,
    html: reportHtml(now, calls, weekly) });
  if (!ok) await db.execute(sql`DELETE FROM jessicaReviewRuns WHERE runKey = ${key}`); // retry on the next tick
  return { ok, calls: calls.length, scored: scored.length };
}

/**
 * On-demand report (owner, Dec 23: "I want Jessica report now"): grades every unreviewed call
 * in the window, then emails the report. Covers today plus the previous `days - 1` days.
 * Does not use up the 6 PM daily run.
 */
export async function sendJessicaReportNow(db: Db, days = 1, now = new Date()) {
  await ensureJessicaTables(db);
  for (let i = 0; i < 12; i++) if ((await sweepJessicaCalls(db, now)) === 0) break;
  const span = Math.max(1, Math.min(7, Math.floor(days)));
  const start = new Date(easternDayStart(now).getTime() - (span - 1) * 86_400_000);
  const calls = await loadCalls(db, start, now);
  const scored = calls.filter(c => c.review);
  const booked = scored.filter(c => c.review!.outcome === "booked").length;
  const weekly = span >= 3 ? topMistakes(scored.map(c => c.review!) as JessicaReview[]) : null;
  const p = easternParts(now);
  const ok = await sendEmail({ to: REPORT_TO(),
    subject: `📞 Jessica's calls${span > 1 ? ` (last ${span} days)` : ""} as of ${p.month}/${p.day}: ${calls.length} calls, ${booked} booked${scored.length ? `, lowest score ${Math.min(...scored.map(c => c.review!.score))}` : ""}`,
    html: reportHtml(now, calls, weekly) });
  return { ok, calls: calls.length, scored: scored.length, booked };
}

export function startJessicaReview() {
  let running = false;
  const tick = async () => {
    if (running || !jessicaReviewEnabled()) return;
    running = true;
    try {
      const db = await getDb();
      if (!db) return;
      const n = await sweepJessicaCalls(db);
      if (n) console.info("[jessica-review] graded", n);
      const rep = await runJessicaReport(db);
      if (rep) console.info("[jessica-review] report", JSON.stringify(rep));
    } catch (e) {
      console.warn("[jessica-review]", (e as Error).message.slice(0, 200));
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 150_000).unref?.();
  setInterval(() => void tick(), 10 * 60_000).unref?.();
}
