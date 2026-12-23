/**
 * Developer / filed-project HVAC bid outreach, run by the CRM server.
 *
 * Owner (Ana, Dec 23, 2026): "To work without me having to sign on" — the
 * developer campaign that was sent by hand from Chrome now runs here, through
 * the CRM's Gmail connection to sales@ (same OAuth as the service campaign).
 *
 * Each weekday hour 9–16 ET (from :20, after the service campaign's cycle):
 *   1. Find the original thread for contacts imported as already emailed.
 *   2. Read threads for replies, bounces, opt-outs, out-of-office and new addresses.
 *   3. Send due follow-ups (day 5 bump, day 12 last touch) in the original thread.
 *   4. Send new intros: 20/weekday the first week, then 40; one per company per day;
 *      four-county contacts first. sales@ never passes 20 sent in one hour.
 * At 5 PM ET weekdays: one summary email to sales@.
 *
 * Off unless Railway DEVELOPER_OUTREACH_ENABLED=true. Tables are created at
 * runtime (additive CREATE TABLE IF NOT EXISTS, same pattern as the prospect
 * workflow) — nothing existing is altered.
 */
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { customers, leads, notifications } from "../../drizzle/schema";
import {
  DEV_HOURLY_SENT_CEILING, DEV_MAILING_ADDRESS_DEFAULT, DEV_REPORT_SUBJECT_PREFIX, DEV_SEQUENCE_LENGTH,
  classifyReply, dailyIntroLimit, devSendingHour, easternDay, followUpBody, introBody, introSubject,
  introsThisHour, isBounceSender, isWeekday, replySubject, stepDueAt, validEmail, type DevKind,
} from "../../shared/developerOutreach";
import { easternHourStartEpochSec, easternParts, normalizeCompany } from "../../shared/prospectCadence";
import { GmailStopError, prospectMailbox, type ProspectMailbox } from "./prospectGmail";
import { CRM_MAILBOX } from "./gmailCrm";
import { isOutreachSuppressed, recordOutreachSuppression } from "./outreachSuppression";
import { logCommunication, upsertExternalContact } from "./crmCommunications";
import { resolveDefaultOwner } from "./prospectWorkflow";
import { sendEmail } from "./emailService";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);
const affected = (r: unknown) => Number((r as any)?.[0]?.affectedRows ?? (r as any)?.affectedRows ?? 0);
const REPORT_TO = () => process.env.DEVELOPER_OUTREACH_REPORT_EMAIL?.trim() || CRM_MAILBOX;
const mailingAddress = () => process.env.OUTREACH_MAILING_ADDRESS?.trim() || DEV_MAILING_ADDRESS_DEFAULT;

export function developerOutreachEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.DEVELOPER_OUTREACH_ENABLED?.trim().toLowerCase() === "true";
}

export type DevState = "queued" | "active" | "paused" | "replied" | "bounced" | "opted_out" | "moved" | "skipped" | "done";
export type DevRow = {
  id: number; email: string; name: string; title: string; company: string; county: string | null;
  priority: string; kind: DevKind; project: string | null; greeting: string | null; introSubject: string | null;
  state: DevState; step: number; threadId: string | null; introAt: Date | null; lastSentAt: Date | null;
  nextDueAt: Date | null; pausedUntil: Date | null; lastInboundAt: Date | null; lastCheckedAt: Date | null;
  leadId: number | null; contactId: number | null; note: string | null;
};
export type DevEventKind = "intro" | "follow_up" | "reply" | "bounce" | "opt_out" | "out_of_office" | "new_email" | "skipped" | "error";

let ready: Promise<void> | undefined;
export function ensureDeveloperTables(db: Db): Promise<void> {
  ready ??= (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS developerOutreach (
      id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(320) NOT NULL,
      name VARCHAR(255) NOT NULL, title VARCHAR(255) NOT NULL DEFAULT '', company VARCHAR(255) NOT NULL,
      county VARCHAR(64) NULL, priority VARCHAR(32) NOT NULL DEFAULT 'nearby', kind VARCHAR(16) NOT NULL DEFAULT 'dev',
      project VARCHAR(500) NULL, greeting VARCHAR(120) NULL, introSubject VARCHAR(255) NULL,
      state VARCHAR(16) NOT NULL DEFAULT 'queued', step INT NOT NULL DEFAULT 0, threadId VARCHAR(255) NULL,
      introAt TIMESTAMP NULL, lastSentAt TIMESTAMP NULL, nextDueAt TIMESTAMP NULL, pausedUntil TIMESTAMP NULL,
      lastInboundAt TIMESTAMP NULL, lastCheckedAt TIMESTAMP NULL, leadId INT NULL, contactId INT NULL,
      note TEXT NULL, lastError TEXT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY developerOutreach_email_uq (email), KEY developerOutreach_state_idx (state, nextDueAt))`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS developerOutreachEvents (
      id INT AUTO_INCREMENT PRIMARY KEY, rowId INT NULL, email VARCHAR(320) NOT NULL,
      kind VARCHAR(24) NOT NULL, detail TEXT NULL, createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY developerOutreachEvents_time_idx (createdAt))`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS developerOutreachRuns (
      runKey VARCHAR(64) PRIMARY KEY, startedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, summary TEXT NULL)`);
  })().catch(e => { ready = undefined; throw e; });
  return ready;
}

const toDate = (v: unknown): Date | null => (v ? new Date(v as any) : null);
function asRow(r: any): DevRow {
  return {
    ...r, id: Number(r.id), step: Number(r.step ?? 0),
    leadId: r.leadId == null ? null : Number(r.leadId), contactId: r.contactId == null ? null : Number(r.contactId),
    introAt: toDate(r.introAt), lastSentAt: toDate(r.lastSentAt), nextDueAt: toDate(r.nextDueAt),
    pausedUntil: toDate(r.pausedUntil), lastInboundAt: toDate(r.lastInboundAt), lastCheckedAt: toDate(r.lastCheckedAt),
  };
}

// ---------------------------------------------------------------------------
// Store (DB boundary) — injectable for tests
// ---------------------------------------------------------------------------
export interface DevStore {
  claim(key: string): Promise<boolean>;
  /** The email safety switch (outreachSafety.ts) has cold outreach paused. */
  safetyPaused(): Promise<boolean>;
  /** Tell Ana once per day that sending is blocked (e.g. Gmail needs reconnecting). */
  tellOwnerBlocked(why: string): Promise<void>;
  saveRun(key: string, summary: string): Promise<void>;
  startedAt(): Promise<Date | null>;
  needThread(limit: number): Promise<DevRow[]>;
  sweepRows(now: Date, limit: number): Promise<DevRow[]>;
  queued(limit: number): Promise<DevRow[]>;
  /** Intros sent since `from` (start of the Eastern day). */
  introsSentOn(from: Date): Promise<number>;
  companiesTouchedOn(from: Date): Promise<Set<string>>;
  engagedCompanies(): Promise<Set<string>>;
  /**
   * The other sales@ campaign ("HVAC service partnership", prospectWorkflowQueue): addresses it is
   * still emailing or that replied there, and companies it emailed in the last 30 days.
   * A person or company in it never gets this campaign's emails too.
   */
  serviceCampaign(now: Date): Promise<{ emails: Set<string>; companies: Set<string> }>;
  byEmail(email: string): Promise<DevRow | null>;
  update(id: number, patch: Partial<Record<keyof DevRow | "lastError", unknown>>): Promise<void>;
  insert(row: Partial<DevRow> & { email: string; name: string; company: string }): Promise<boolean>;
  event(row: Pick<DevRow, "id" | "email"> | null, kind: DevEventKind, detail: string, email?: string): Promise<void>;
  isSuppressed(email: string): Promise<boolean>;
  suppress(email: string, reason: "hard_bounce" | "opt_out", messageId?: string): Promise<void>;
  /** CRM contact + lead for an emailed contact; returns ids. */
  ensureCrm(row: DevRow): Promise<{ contactId: number | null; leadId: number | null }>;
  logOutbound(row: DevRow, sent: { id: string; threadId: string }, subject: string, body: string, now: Date): Promise<void>;
  logInbound(row: DevRow, msg: { id: string; from: string; subject: string; text: string }, threadId: string, now: Date): Promise<void>;
  /** Replies get a bell for the follow-up owner and an alert email to sales@. */
  alertReply(row: DevRow, what: string, snippet: string, threadId: string): Promise<void>;
  /** New-address rule (Ana, Dec 11): update CRM contact email + note. */
  moveContact(row: DevRow, newEmail: string, note: string): Promise<void>;
  dayEvents(from: Date): Promise<Record<string, number>>;
  counts(): Promise<Record<string, number>>;
  sendReport(subject: string, html: string): Promise<boolean>;
}

export function createDevStore(db: Db): DevStore {
  const one = async (q: ReturnType<typeof sql>) => rowsOf(await db.execute(q))[0];
  const all = async (q: ReturnType<typeof sql>) => rowsOf(await db.execute(q));
  return {
    async safetyPaused() {
      const { outreachPaused } = await import("./outreachSafety");
      return (await outreachPaused(db)).paused;
    },
    async tellOwnerBlocked(why) {
      const { tellOwner } = await import("./outreachSafety");
      await tellOwner(db, `dev-blocked-${new Date().toISOString().slice(0, 10)}`, "⛔ Developer emails are OFF: sales@ needs attention",
        `The developer outreach could not send: ${why}. Reconnect sales@ in CRM → Integrations (Gmail). It starts again by itself once it's connected.`);
    },
    async claim(key) {
      const r = await db.execute(sql`INSERT IGNORE INTO developerOutreachRuns (runKey) VALUES (${key})`);
      return affected(r) === 1;
    },
    async saveRun(key, summary) {
      await db.execute(sql`UPDATE developerOutreachRuns SET summary = ${summary.slice(0, 60000)} WHERE runKey = ${key}`);
    },
    async startedAt() {
      // Ramp-up starts with the first intro this server sent (carry-over rows don't count).
      const r = await one(sql`SELECT MIN(createdAt) AS t FROM developerOutreachEvents WHERE kind = 'intro'`);
      return toDate(r?.t);
    },
    async needThread(limit) {
      return (await all(sql`SELECT * FROM developerOutreach WHERE state IN ('active','paused') AND threadId IS NULL ORDER BY id LIMIT ${limit}`)).map(asRow);
    },
    async sweepRows(now, limit) {
      // Due rows first (so every send is preceded by a fresh check), then the least recently checked.
      return (await all(sql`SELECT * FROM developerOutreach
        WHERE threadId IS NOT NULL AND (state IN ('active','paused')
          OR (state = 'done' AND lastSentAt > ${new Date(now.getTime() - 21 * 86_400_000)}))
        ORDER BY (state = 'active' AND nextDueAt IS NOT NULL AND nextDueAt <= ${now}) DESC,
          COALESCE(lastCheckedAt, '1970-01-01') ASC LIMIT ${limit}`)).map(asRow);
    },
    async queued(limit) {
      return (await all(sql`SELECT * FROM developerOutreach WHERE state = 'queued'
        ORDER BY FIELD(priority, 'urgent', '4-county', 'nearby') ASC, id ASC LIMIT ${limit}`)).map(asRow);
    },
    async introsSentOn(from) {
      const r = await one(sql`SELECT COUNT(*) AS n FROM developerOutreachEvents WHERE kind = 'intro' AND createdAt >= ${from}`);
      return Number(r?.n ?? 0);
    },
    async companiesTouchedOn(from) {
      const rows = await all(sql`SELECT d.company FROM developerOutreachEvents e JOIN developerOutreach d ON d.id = e.rowId
        WHERE e.kind = 'intro' AND e.createdAt >= ${from}`);
      return new Set(rows.map(r => normalizeCompany(String(r.company))));
    },
    async engagedCompanies() {
      const rows = await all(sql`SELECT company FROM developerOutreach WHERE state IN ('replied','opted_out')`);
      return new Set(rows.map(r => normalizeCompany(String(r.company))));
    },
    async serviceCampaign(now) {
      const rows = await all(sql`SELECT LOWER(email) AS email, company, state, followUpAt FROM prospectWorkflowQueue
        WHERE state IN ('waiting','nurture','preparing','replied','human_owned','opted_out')
          OR (followUpAt IS NOT NULL AND followUpAt > ${new Date(now.getTime() - 30 * 86_400_000)}) LIMIT 20000`).catch(() => null);
      if (!rows) throw new Error("service campaign list unavailable");
      return { emails: new Set(rows.map(r => String(r.email))),
        companies: new Set(rows.map(r => normalizeCompany(String(r.company ?? ""))).filter(Boolean)) };
    },
    async byEmail(email) {
      const r = await one(sql`SELECT * FROM developerOutreach WHERE email = ${email.toLowerCase()} LIMIT 1`);
      return r ? asRow(r) : null;
    },
    async update(id, patch) {
      const entries = Object.entries(patch).filter(([k]) => /^[A-Za-z]+$/.test(k));
      if (!entries.length) return;
      const sets = entries.map(([k, v]) => sql`${sql.raw(k)} = ${v instanceof Date ? v : v ?? null}`);
      await db.execute(sql`UPDATE developerOutreach SET ${sql.join(sets, sql`, `)} WHERE id = ${id}`);
    },
    async insert(row) {
      const r = await db.execute(sql`INSERT IGNORE INTO developerOutreach
        (email, name, title, company, county, priority, kind, project, greeting, introSubject, state, step, threadId, introAt, lastSentAt, nextDueAt, note)
        VALUES (${row.email.toLowerCase()}, ${row.name}, ${row.title ?? ""}, ${row.company}, ${row.county ?? null},
          ${row.priority ?? "nearby"}, ${row.kind ?? "dev"}, ${row.project ?? null}, ${row.greeting ?? null},
          ${row.introSubject ?? null}, ${row.state ?? "queued"}, ${row.step ?? 0}, ${row.threadId ?? null},
          ${row.introAt ?? null}, ${row.lastSentAt ?? null}, ${row.nextDueAt ?? null}, ${row.note ?? null})`);
      return affected(r) === 1;
    },
    async event(row, kind, detail, email) {
      await db.execute(sql`INSERT INTO developerOutreachEvents (rowId, email, kind, detail)
        VALUES (${row?.id ?? null}, ${(email ?? row?.email ?? "").toLowerCase()}, ${kind}, ${detail.slice(0, 4000)})`);
    },
    isSuppressed: email => isOutreachSuppressed(db, email),
    async suppress(email, reason, messageId) { await recordOutreachSuppression(db, email, reason, messageId); },
    async ensureCrm(row) {
      let contactId = row.contactId, leadId = row.leadId;
      const notes = [`Developer HVAC bid outreach (sales@).`, row.title ? `Role: ${row.title}` : "",
        row.county ? `County: ${row.county}` : "", row.project ? `Project: ${row.project}` : ""].filter(Boolean).join("\n");
      if (!contactId) {
        const c = await upsertExternalContact(db, { name: row.name, company: row.company, title: row.title || null,
          email: row.email, source: "developer-outreach", notes });
        contactId = c.id;
      }
      if (!leadId) {
        const [existing] = await db.select({ id: leads.id }).from(leads)
          .where(and(eq(leads.contact, row.email), eq(leads.contactType, "email"))).limit(1);
        if (existing) leadId = existing.id;
        else {
          const r = await db.insert(leads).values({ name: row.name, contact: row.email, contactType: "email",
            source: "developer-outreach", service: "HVAC bid / value engineering / equipment buyout",
            consentStatus: "unknown", notes: `Company: ${row.company}\n${notes}` });
          leadId = Number((r as any)[0]?.insertId) || null;
        }
        if (leadId) await upsertExternalContact(db, { name: row.name, email: row.email, leadId });
      }
      await this.update(row.id, { contactId, leadId });
      return { contactId, leadId };
    },
    async logOutbound(row, sent, subject, body, now) {
      if (row.leadId) await db.update(leads).set({ status: "contacted", lastInteractionAt: now,
        interactionCount: sql`${leads.interactionCount} + 1` }).where(eq(leads.id, row.leadId));
      await logCommunication(db, { externalContactId: row.contactId, leadId: row.leadId, channel: "email", direction: "outbound",
        provider: "gmail", providerMessageId: sent.id, providerThreadId: sent.threadId, fromAddress: CRM_MAILBOX,
        toAddress: row.email, subject, body, status: "sent", occurredAt: now });
    },
    async logInbound(row, msg, threadId, now) {
      await logCommunication(db, { externalContactId: row.contactId, leadId: row.leadId, channel: "email", direction: "inbound",
        provider: "gmail", providerMessageId: msg.id, providerThreadId: threadId, fromAddress: msg.from.slice(0, 320),
        toAddress: CRM_MAILBOX, subject: msg.subject, body: msg.text.slice(0, 20000), status: "received", occurredAt: now });
    },
    async alertReply(row, what, snippet, threadId) {
      if (row.leadId) await db.update(leads).set({
        notes: sql`CONCAT(COALESCE(${leads.notes}, ''), ${`\n[${new Date().toISOString().slice(0, 10)}] Developer outreach: ${what}`})`,
      }).where(eq(leads.id, row.leadId));
      const owner = await resolveDefaultOwner(db);
      if (owner) await db.insert(notifications).values({ teamMemberId: owner, type: "prospect_followup",
        title: `Developer ${what}: ${row.name} — ${row.company}`.slice(0, 250),
        body: snippet.slice(0, 500), entityType: "lead", entityId: row.leadId, link: "/growth" });
      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      await sendEmail({ to: REPORT_TO(), subject: `🏗️ Developer ${what}: ${row.name} — ${row.company}`.slice(0, 150),
        html: `<p><b>${esc(row.name)}</b> (${esc(row.title)}, ${esc(row.company)}) — ${esc(what)}.</p>`
          + `<blockquote style="border-left:3px solid #c2501b;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(snippet.slice(0, 1500))}</blockquote>`
          + `<p><a href="https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}">Open the thread in sales@</a> · The automatic sequence has stopped for this contact.</p>`,
      }).catch(e => console.warn("[developer-outreach] alert email failed", (e as Error).message.slice(0, 120)));
    },
    async moveContact(row, newEmail, note) {
      const old = row.email.toLowerCase();
      const stamp = `[${new Date().toISOString().slice(0, 10)}] ${note}`;
      await db.update(customers).set({ email: newEmail, notes: sql`CONCAT(COALESCE(${customers.notes}, ''), ${`\n${stamp}`})` })
        .where(sql`LOWER(${customers.email}) = ${old}`);
      await upsertExternalContact(db, { name: row.name, company: row.company, title: row.title || null, email: newEmail,
        source: "developer-outreach", notes: stamp });
      if (row.leadId) await db.update(leads).set({ contact: newEmail,
        notes: sql`CONCAT(COALESCE(${leads.notes}, ''), ${`\n${stamp}`})` }).where(eq(leads.id, row.leadId));
    },
    async dayEvents(from) {
      const rows = await all(sql`SELECT kind, COUNT(*) AS n FROM developerOutreachEvents
        WHERE createdAt >= ${from} GROUP BY kind`);
      return Object.fromEntries(rows.map(r => [String(r.kind), Number(r.n)]));
    },
    async counts() {
      const rows = await all(sql`SELECT state, COUNT(*) AS n FROM developerOutreach GROUP BY state`);
      return Object.fromEntries(rows.map(r => [String(r.state), Number(r.n)]));
    },
    async sendReport(subject, html) { return sendEmail({ to: REPORT_TO(), subject, html }); },
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
export type DevHourResult = {
  hour: string | null; skipped?: string; gmail?: string;
  threadsFound: number; checked: number; replies: number; bounces: number; optOuts: number; ooo: number; moved: number;
  followUps: number; intros: number; held: string[]; errors: string[];
};

/** Start of the current Eastern calendar day (DST-safe for any hour after 3 AM). */
export function easternDayStart(now: Date): Date {
  const p = easternParts(now);
  return new Date(now.getTime() - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - now.getMilliseconds());
}

const contactOf = (r: DevRow) => ({ name: r.name, company: r.company, greeting: r.greeting, kind: r.kind, project: r.project });

/** Check one thread; returns true when the sequence must not continue right now. */
async function checkThread(store: DevStore, mb: ProspectMailbox, row: DevRow, now: Date, res: DevHourResult): Promise<boolean> {
  const msgs = await mb.threadMessages(row.threadId!);
  res.checked++;
  const contact = row.email.toLowerCase();
  const since = row.lastInboundAt?.getTime() ?? 0;
  let stop = row.state !== "active";
  let lastInbound = row.lastInboundAt;
  for (const m of msgs) {
    if (m.sent || m.internalDate <= since) continue;
    lastInbound = new Date(m.internalDate);
    if (isBounceSender(m.from)) {
      if (!m.text.toLowerCase().includes(contact) && !/delivery|undeliver|failure|rejected|blocked/i.test(m.subject + m.text.slice(0, 500))) continue;
      await store.suppress(contact, "hard_bounce", m.id);
      await store.update(row.id, { state: "bounced", nextDueAt: null, lastInboundAt: lastInbound, lastCheckedAt: now });
      await store.event(row, "bounce", m.subject.slice(0, 200));
      res.bounces++;
      return true;
    }
    const sentAt = m.internalDate ? new Date(m.internalDate) : now;
    const cls = classifyReply({ subject: m.subject, body: m.text, from: m.from, contactEmail: contact, autoSubmitted: m.autoSubmitted, now: sentAt });
    await store.logInbound(row, m, row.threadId!, now).catch(() => undefined);
    if (cls.kind === "out_of_office" && cls.resumeAt <= now) {
      continue; // an old away notice whose return date has passed doesn't pause anything
    }
    if (cls.kind === "out_of_office") {
      await store.update(row.id, { state: "paused", pausedUntil: cls.resumeAt, lastInboundAt: lastInbound, lastCheckedAt: now });
      await store.event(row, "out_of_office", `until ${cls.resumeAt.toISOString().slice(0, 10)}`);
      res.ooo++;
      row.state = "paused"; row.pausedUntil = cls.resumeAt;
      stop = true;
      continue; // a later real reply in the same thread still counts
    }
    if (cls.kind === "opt_out") {
      await store.suppress(contact, "opt_out", m.id);
      await store.update(row.id, { state: "opted_out", nextDueAt: null, lastInboundAt: lastInbound, lastCheckedAt: now });
      await store.event(row, "opt_out", m.text.slice(0, 300));
      await store.alertReply(row, "opted out (removed from the list)", m.text.slice(0, 600), row.threadId!);
      res.optOuts++;
      return true;
    }
    if (cls.kind === "new_email") {
      const target = cls.email;
      await store.update(row.id, { state: "moved", nextDueAt: null, lastInboundAt: lastInbound, lastCheckedAt: now,
        note: `${row.note ? `${row.note}\n` : ""}Moved to ${target}` });
      if (!(await store.isSuppressed(target)) && !(await store.byEmail(target))) {
        await store.moveContact(row, target, `Reply said to use ${target} (was ${contact}). Outreach re-sent to the new address.`);
        await store.insert({ email: target, name: row.name, title: row.title, company: row.company, county: row.county,
          priority: "urgent", kind: row.kind, project: row.project, greeting: row.greeting, state: "queued",
          note: `New address from ${contact}'s reply` });
      }
      await store.event(row, "new_email", target);
      await store.alertReply(row, `gave a new email address (${target}) — CRM updated, intro queued to the new address`, m.text.slice(0, 600), row.threadId!);
      res.moved++;
      return true;
    }
    await store.update(row.id, { state: "replied", nextDueAt: null, lastInboundAt: lastInbound, lastCheckedAt: now });
    await store.event(row, "reply", `${m.from.slice(0, 120)}: ${m.text.slice(0, 300)}`);
    await store.alertReply(row, "replied", m.text.slice(0, 1200), row.threadId!);
    res.replies++;
    return true;
  }
  const patch: Record<string, unknown> = { lastCheckedAt: now };
  if (lastInbound !== row.lastInboundAt) patch.lastInboundAt = lastInbound;
  if (row.state === "paused" && row.pausedUntil && row.pausedUntil <= now) {
    patch.state = "active"; patch.pausedUntil = null; row.state = "active"; stop = false;
  }
  await store.update(row.id, patch);
  return stop;
}

export async function runDeveloperHour(store: DevStore, openMailbox: () => Promise<ProspectMailbox>, now: Date,
  env: Record<string, string | undefined> = process.env): Promise<DevHourResult> {
  const hour = devSendingHour(now);
  const res: DevHourResult = { hour, threadsFound: 0, checked: 0, replies: 0, bounces: 0, optOuts: 0, ooo: 0, moved: 0,
    followUps: 0, intros: 0, held: [], errors: [] };
  if (!hour) return { ...res, skipped: "outside_hours" };
  if (!developerOutreachEnabled(env)) return { ...res, skipped: "disabled" };
  if (await store.safetyPaused()) return { ...res, skipped: "safety_pause" };
  if (!(await store.claim(`hour-${hour}`))) return { ...res, skipped: "already_ran" };

  let mb: ProspectMailbox;
  try {
    mb = await openMailbox();
    await mb.verifyIdentity();
  } catch (e) {
    res.gmail = e instanceof GmailStopError ? e.kind : "unavailable";
    res.errors.push((e as Error).message.slice(0, 200));
    if (e instanceof GmailStopError && e.kind !== "rate_limited") await store.tellOwnerBlocked(e.message.slice(0, 200)).catch(() => undefined);
    await store.saveRun(`hour-${hour}`, JSON.stringify(res));
    return res;
  }
  res.gmail = "ok";
  try {
    // 1. Threads for contacts imported as already emailed (sent by hand from Chrome before Dec 23).
    for (const row of await store.needThread(30)) {
      const found = await mb.findSentThread(row.email, row.introSubject || "HVAC");
      if (found) {
        await store.update(row.id, { threadId: found.threadId, introSubject: found.subject });
        res.threadsFound++;
      } else {
        await store.update(row.id, { state: "skipped", nextDueAt: null, lastError: "Original thread not found in sales@ Sent" });
        await store.event(row, "skipped", "original thread not found");
      }
    }
    // No double streams: anyone the service campaign is emailing gets only that campaign (fails closed).
    const service = await store.serviceCampaign(now);
    // 2. Replies / bounces / opt-outs / out-of-office / new addresses. Due rows are always checked first.
    const swept = await store.sweepRows(now, 60);
    const clear = new Set<number>();
    for (const row of swept) {
      try {
        if (!(await checkThread(store, mb, row, now, res))) clear.add(row.id);
      } catch (e) {
        if (e instanceof GmailStopError) throw e;
        res.errors.push(`${row.email}: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    // 3. Allowance this hour: sales@ never passes 20 sent in one Eastern hour (shared with the service campaign).
    const sentThisHour = await mb.outreachSentSince(easternHourStartEpochSec(now));
    let allowance = Math.max(0, DEV_HOURLY_SENT_CEILING - sentThisHour);
    const address = mailingAddress();

    // 4. Due follow-ups in the original thread, only rows checked clean just now.
    for (const row of swept) {
      if (!allowance) break;
      if (!clear.has(row.id) || row.state !== "active" || !row.nextDueAt || row.nextDueAt > now || !row.introAt) continue;
      if (await store.isSuppressed(row.email)) { await store.update(row.id, { state: "opted_out", nextDueAt: null }); continue; }
      if (service.emails.has(row.email.toLowerCase())) {
        await store.update(row.id, { state: "skipped", nextDueAt: null, lastError: "In the HVAC service partnership campaign — no second stream" });
        await store.event(row, "skipped", "in service campaign");
        continue;
      }
      const step = (row.step + 1) as 2 | 3;
      if (step > DEV_SEQUENCE_LENGTH) { await store.update(row.id, { state: "done", nextDueAt: null }); continue; }
      const msgs = await mb.threadMessages(row.threadId!);
      // Never repeat a step: count what sales@ already sent in this thread (by hand, or a send whose save failed).
      const ours = msgs.filter(m => m.sent);
      if (ours.length > row.step) {
        const synced = Math.min(ours.length, DEV_SEQUENCE_LENGTH);
        const next = row.introAt ? stepDueAt(row.introAt, synced + 1) : null;
        await store.update(row.id, { step: synced, nextDueAt: next, state: next ? "active" : "done" });
        res.held.push(`${row.email}: step ${row.step + 1} already in thread`);
        continue;
      }
      // Spacing: never two of our emails in the same thread less than 3 days apart.
      const lastOurs = ours.reduce((t, m) => Math.max(t, m.internalDate), 0);
      if (lastOurs && now.getTime() - lastOurs < 3 * 86_400_000) { res.held.push(`${row.email}: sent within 3 days`); continue; }
      const last = [...msgs].reverse().find(m => m.messageIdHeader);
      if (!last?.messageIdHeader) { res.held.push(`${row.email}: cannot thread`); continue; }
      const subject = replySubject(row.introSubject || msgs[0]?.subject || "");
      const body = followUpBody(contactOf(row), step, address);
      const sent = await mb.send({ to: row.email, subject, body, threadId: row.threadId, inReplyTo: last.messageIdHeader });
      allowance--;
      const next = stepDueAt(row.introAt, step + 1);
      await store.update(row.id, { step, lastSentAt: now, nextDueAt: next, state: next ? "active" : "done" });
      await store.event(row, "follow_up", `step ${step}`);
      await store.ensureCrm(row).then(ids => store.logOutbound({ ...row, ...ids }, sent, subject, body, now))
        .catch(e => res.errors.push(`crm ${row.email}: ${(e as Error).message.slice(0, 100)}`));
      res.followUps++;
    }

    // 5. New intros.
    const dayStart = easternDayStart(now);
    const limit = dailyIntroLimit(now, await store.startedAt(), env);
    let want = Math.min(allowance, introsThisHour(limit, await store.introsSentOn(dayStart), now));
    if (want > 0) {
      const touched = await store.companiesTouchedOn(dayStart);
      const engaged = await store.engagedCompanies();
      for (const row of await store.queued(want * 4 + 10)) {
        if (!want) break;
        const co = normalizeCompany(row.company);
        if (touched.has(co)) continue; // one per company per day; stays queued for another day
        const skip = async (why: string) => {
          await store.update(row.id, { state: "skipped", lastError: why });
          await store.event(row, "skipped", why);
        };
        if (!validEmail(row.email)) { await skip("invalid email"); continue; }
        if (engaged.has(co)) { await skip("company already replied or opted out"); continue; }
        if (service.emails.has(row.email.toLowerCase())) { await skip("in the HVAC service partnership campaign"); continue; }
        if (service.companies.has(co)) { await skip("company is in the HVAC service partnership campaign"); continue; }
        if (await store.isSuppressed(row.email)) { await skip("suppressed (opt-out or bounce)"); continue; }
        if (await mb.hasSent(row.email)) { await skip("already emailed from sales@"); continue; }
        if (await mb.hasInboundFrom(row.email)) { await skip("already in conversation with sales@"); continue; }
        const subject = introSubject(contactOf(row));
        const body = introBody(contactOf(row), address);
        const sent = await mb.send({ to: row.email, subject, body });
        want--; allowance--;
        touched.add(co);
        await store.update(row.id, { state: "active", step: 1, threadId: sent.threadId, introSubject: subject,
          introAt: now, lastSentAt: now, nextDueAt: stepDueAt(now, 2) });
        await store.event(row, "intro", subject);
        await store.ensureCrm(row).then(ids => store.logOutbound({ ...row, ...ids }, sent, subject, body, now))
          .catch(e => res.errors.push(`crm ${row.email}: ${(e as Error).message.slice(0, 100)}`));
        res.intros++;
      }
    }
  } catch (e) {
    res.gmail = e instanceof GmailStopError ? e.kind : res.gmail;
    res.errors.push((e as Error).message.slice(0, 200));
  }
  await store.saveRun(`hour-${hour}`, JSON.stringify(res));
  return res;
}

/** Weekdays at 5 PM ET: one summary email to sales@. */
export async function runDeveloperReport(store: DevStore, now: Date, env: Record<string, string | undefined> = process.env) {
  const p = easternParts(now);
  if (!developerOutreachEnabled(env) || !isWeekday(now) || p.hour < 17 || p.hour > 20) return null;
  const day = easternDay(now);
  if (!(await store.claim(`report-${day}`))) return null;
  const ev = await store.dayEvents(easternDayStart(now));
  const counts = await store.counts();
  const n = (k: string) => ev[k] ?? 0;
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const limit = dailyIntroLimit(tomorrow, await store.startedAt(), env);
  const rows: Array<[string, number | string]> = [
    ["New intros sent", n("intro")], ["Follow-ups sent", n("follow_up")], ["Replies", n("reply")],
    ["New email addresses (CRM updated + re-sent)", n("new_email")], ["Opt-outs", n("opt_out")],
    ["Bounces", n("bounce")], ["Out of office (paused)", n("out_of_office")], ["Skipped", n("skipped")],
    ["Still queued", counts.queued ?? 0], ["In sequence", (counts.active ?? 0) + (counts.paused ?? 0)],
    ["Replied all-time", counts.replied ?? 0], ["Next weekday's intro limit", limit],
  ];
  const html = `<h3 style="margin:0 0 8px">Developer outreach — ${day}</h3><table cellpadding="6" style="border-collapse:collapse;font:14px sans-serif">`
    + rows.map(([k, v]) => `<tr><td style="border-bottom:1px solid #eee">${k}</td><td style="border-bottom:1px solid #eee;text-align:right"><b>${v}</b></td></tr>`).join("")
    + `</table><p style="font:12px sans-serif;color:#777">Sent automatically by the CRM from sales@. Replies stop the sequence and alert you by email. Turn off with Railway DEVELOPER_OUTREACH_ENABLED=false.</p>`;
  const ok = await store.sendReport(`${DEV_REPORT_SUBJECT_PREFIX} ${day}`, html);
  await store.saveRun(`report-${day}`, JSON.stringify({ ev, counts, ok }));
  return { ok, ev, counts };
}

// ---------------------------------------------------------------------------
// Import (team-hub route) — carry-over rows and new contacts
// ---------------------------------------------------------------------------
export type DevImportRow = {
  email: string; name: string; company: string; title?: string; county?: string; priority?: string;
  kind?: DevKind; project?: string; greeting?: string;
  /** Carry-over: already got intro (+ bumps) by hand. `step` = emails already sent (1 or 2), introAt = intro date. */
  step?: number; introAt?: string; introSubject?: string;
};
export async function importDeveloperContacts(store: DevStore, rows: DevImportRow[], dryRun = false) {
  const out = { received: rows.length, added: 0, carryOver: 0, duplicate: 0, invalid: 0, suppressed: 0 };
  for (const r of rows) {
    const email = String(r.email ?? "").trim().toLowerCase();
    const name = String(r.name ?? "").trim().slice(0, 255), company = String(r.company ?? "").trim().slice(0, 255);
    if (!validEmail(email) || !name || !company) { out.invalid++; continue; }
    if (await store.isSuppressed(email)) { out.suppressed++; continue; }
    const step = Number(r.step ?? 0);
    const introAt = r.introAt ? new Date(r.introAt) : null;
    const carry = step >= 1 && introAt && !Number.isNaN(introAt.getTime());
    const kind: DevKind = r.kind === "project" ? "project" : "dev";
    const base = { email, name, company, title: String(r.title ?? "").slice(0, 255), county: r.county ? String(r.county).slice(0, 64) : null,
      priority: ["urgent", "4-county", "nearby"].includes(String(r.priority)) ? String(r.priority) : "nearby",
      kind, project: r.project ? String(r.project).slice(0, 500) : null, greeting: r.greeting ? String(r.greeting).slice(0, 120) : null };
    if (dryRun) { if (await store.byEmail(email)) out.duplicate++; else carry ? out.carryOver++ : out.added++; continue; }
    const ok = carry
      ? await store.insert({ ...base, state: "active", step: Math.min(step, DEV_SEQUENCE_LENGTH), introAt: introAt!,
          lastSentAt: introAt!, introSubject: r.introSubject ? String(r.introSubject).slice(0, 255) : null,
          nextDueAt: stepDueAt(introAt!, Math.min(step, DEV_SEQUENCE_LENGTH) + 1), note: "carry-over from Chrome sends" })
      : await store.insert({ ...base, state: "queued" });
    if (!ok) out.duplicate++;
    else if (carry) out.carryOver++;
    else out.added++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------
export function startDeveloperOutreach() {
  let running = false;
  const tick = async () => {
    if (running || !developerOutreachEnabled()) return;
    running = true;
    try {
      const db = await getDb();
      if (!db) return;
      await ensureDeveloperTables(db);
      const store = createDevStore(db);
      const now = new Date();
      const r = await runDeveloperHour(store, prospectMailbox, now);
      if (!r.skipped || r.skipped === "disabled") { if (!r.skipped) console.info("[developer-outreach]", JSON.stringify(r)); }
      const rep = await runDeveloperReport(store, now);
      if (rep) console.info("[developer-outreach] report", JSON.stringify({ ok: rep.ok }));
    } catch (e) {
      console.warn("[developer-outreach]", (e as Error).message.slice(0, 200));
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 90_000).unref?.();
  setInterval(() => void tick(), 120_000).unref?.();
}
