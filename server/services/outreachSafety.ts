/**
 * Email safety switch for sales@ cold outreach (owner, Dec 23, 2026: "make sure you let me know
 * when it's off").
 *
 * Every 30 minutes on weekdays it counts delivery failures (mailer-daemon / postmaster notices,
 * including Mimecast-style recipient blocks) against outreach sent from sales@ in the last 24
 * hours. When failures pass the limit, BOTH cold campaigns stop (the "HVAC service partnership"
 * prospect workflow and the developer campaign) for 2 business days, and Ana gets an email, a
 * text (OWNER_ALERT_PHONE) and a CRM bell. When the pause ends she is told it is back on.
 *
 * Also tells Ana (once a day) when the developer campaign can't send because the sales@ Gmail
 * connection needs reconnecting.
 *
 * On by default. Railway: OUTREACH_SAFETY_ENABLED=false turns the switch off;
 * OUTREACH_SAFETY_MIN_BOUNCES (default 5) and OUTREACH_SAFETY_MAX_RATE (default 0.05).
 * One runtime table (outreachSafety); nothing existing is altered.
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { notifications } from "../../drizzle/schema";
import { addBusinessDays, easternParts } from "../../shared/prospectCadence";
import { prospectMailbox, type ProspectMailbox } from "./prospectGmail";
import { CRM_MAILBOX } from "./gmailCrm";
import { sendEmail } from "./emailService";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);
const affected = (r: unknown) => Number((r as any)?.[0]?.affectedRows ?? 0);

export function safetyEnabled(env: Record<string, string | undefined> = process.env) {
  return env.OUTREACH_SAFETY_ENABLED?.trim().toLowerCase() !== "false";
}
export function safetyLimits(env: Record<string, string | undefined> = process.env) {
  const min = Number(env.OUTREACH_SAFETY_MIN_BOUNCES), rate = Number(env.OUTREACH_SAFETY_MAX_RATE);
  return {
    minBounces: Number.isInteger(min) && min > 0 ? min : 5,
    maxRate: Number.isFinite(rate) && rate > 0 && rate < 1 ? rate : 0.05,
  };
}
/** Pure decision: pause when failures are both numerous and a high share of what was sent. */
export function shouldPause(bounces: number, sent: number, limits = safetyLimits()): boolean {
  if (bounces < limits.minBounces) return false;
  return sent <= 0 || bounces / sent >= limits.maxRate;
}

let ready: Promise<void> | undefined;
async function ensure(db: Db) {
  ready ??= (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS outreachSafety (
      id INT PRIMARY KEY, pausedUntil TIMESTAMP NULL, pausedAt TIMESTAMP NULL, reason TEXT NULL,
      lastCheckAt TIMESTAMP NULL, lastBounces INT NULL, lastSent INT NULL, notices TEXT NULL)`);
    await db.execute(sql`INSERT IGNORE INTO outreachSafety (id) VALUES (1)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS outreachSafetyNotices (
      noticeKey VARCHAR(96) PRIMARY KEY, sentAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  })().catch(e => { ready = undefined; throw e; });
  return ready;
}

/** True while the safety switch has cold outreach paused. Fails open only if the check itself can't run. */
export async function outreachPaused(db: Db, now = new Date()): Promise<{ paused: boolean; until: Date | null; reason: string | null }> {
  if (!safetyEnabled()) return { paused: false, until: null, reason: null };
  await ensure(db);
  const [r] = rowsOf(await db.execute(sql`SELECT pausedUntil, reason FROM outreachSafety WHERE id = 1`));
  const until = r?.pausedUntil ? new Date(r.pausedUntil) : null;
  return { paused: Boolean(until && until > now), until, reason: r?.reason ?? null };
}

/** Email + text + bell to Ana, at most once per key. */
export async function tellOwner(db: Db, key: string, subject: string, text: string, html?: string): Promise<boolean> {
  await ensure(db);
  const claim = await db.execute(sql`INSERT IGNORE INTO outreachSafetyNotices (noticeKey) VALUES (${key.slice(0, 96)})`);
  if (affected(claim) !== 1) return false;
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await sendEmail({ to: process.env.OUTREACH_SAFETY_EMAIL?.trim() || CRM_MAILBOX, subject,
    html: html ?? `<p style="font:14px sans-serif;white-space:pre-wrap">${esc(text)}</p>` }).catch(() => false);
  try {
    const { textOwnerLeadAlert } = await import("../_core/notification");
    await textOwnerLeadAlert(`${subject}\n${text}`.slice(0, 460));
  } catch { /* texting is best-effort */ }
  try {
    const { resolveDefaultOwner } = await import("./prospectWorkflow");
    const owner = await resolveDefaultOwner(db);
    if (owner) await db.insert(notifications).values({ teamMemberId: owner, type: "prospect_followup",
      title: subject.slice(0, 250), body: text.slice(0, 500), entityType: "lead", entityId: null, link: "/growth" });
  } catch { /* bell is best-effort */ }
  return true;
}

export async function runSafetyCheck(db: Db, openMailbox: () => Promise<ProspectMailbox>, now = new Date()) {
  if (!safetyEnabled()) return null;
  const p = easternParts(now);
  if (p.weekday === "Sat" || p.weekday === "Sun" || p.hour < 9 || p.hour > 18) return null;
  await ensure(db);
  const state = await outreachPaused(db, now);
  const [row] = rowsOf(await db.execute(sql`SELECT pausedUntil, pausedAt FROM outreachSafety WHERE id = 1`));
  // Pause just ended → tell Ana it's back on (once per pause).
  if (!state.paused && row?.pausedUntil) {
    await db.execute(sql`UPDATE outreachSafety SET pausedUntil = NULL WHERE id = 1`);
    await tellOwner(db, `resumed-${new Date(row.pausedAt ?? row.pausedUntil).toISOString()}`,
      "✅ Cold email outreach is back ON (sales@)",
      "The 2-day safety pause has ended. The service partnership and developer campaigns resume at their normal pace. To keep them off, ask Claude or set Railway PROSPECT_WORKFLOW_ENABLED=false and DEVELOPER_OUTREACH_ENABLED=false.");
  }
  if (state.paused) return { paused: true, until: state.until };
  const since = Math.floor((now.getTime() - 86_400_000) / 1000);
  const mb = await openMailbox();
  await mb.verifyIdentity();
  const bounces = await mb.countMatching(`in:anywhere {from:mailer-daemon from:postmaster} after:${since}`);
  const sent = await mb.outreachSentSince(since);
  await db.execute(sql`UPDATE outreachSafety SET lastCheckAt = ${now}, lastBounces = ${bounces}, lastSent = ${sent} WHERE id = 1`);
  if (!shouldPause(bounces, sent)) return { paused: false, bounces, sent };
  const until = addBusinessDays(now, 2);
  const reason = `${bounces} delivery failures / blocks against ${sent} emails sent in the last 24 hours`;
  await db.execute(sql`UPDATE outreachSafety SET pausedUntil = ${until}, pausedAt = ${now}, reason = ${reason} WHERE id = 1`);
  const untilText = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(until);
  await tellOwner(db, `paused-${now.toISOString().slice(0, 13)}`,
    "⛔ Cold email outreach is OFF (safety pause)",
    `Sales@ cold emails are paused: ${reason}. Too many bounces and spam blocks can get sales@ marked as spam, which would hurt your real customer email too.\n\nPaused until ${untilText} ET; it turns back on by itself and I'll tell you. Customer replies, bids and the email assistant are NOT affected.`);
  return { paused: true, until, bounces, sent };
}

export function startOutreachSafety() {
  let running = false;
  const tick = async () => {
    if (running || !safetyEnabled()) return;
    running = true;
    try {
      const db = await getDb();
      if (!db) return;
      const r = await runSafetyCheck(db, prospectMailbox);
      if (r?.paused) console.warn("[outreach-safety]", JSON.stringify(r));
    } catch (e) {
      console.warn("[outreach-safety]", (e as Error).message.slice(0, 200));
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 120_000).unref?.();
  setInterval(() => void tick(), 30 * 60_000).unref?.();
}
