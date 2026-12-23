/**
 * Developer / filed-project HVAC bid outreach — pure rules (no I/O).
 *
 * Owner (Ana, Dec 17 + Dec 23, 2026): run the developer campaign from the CRM
 * server through the CRM's Gmail connection to sales@, so it never depends on
 * Chrome or on anyone being signed in.
 *
 * Sequence: intro (day 0) → short bump in the same thread (day 5) → last touch
 * (day 12, offers the capability statement, says it's the last email). Any
 * reply, bounce or opt-out stops it. Every email carries the postal address and an
 * opt-out line. M/WBE: certified (owner, Dec 23, 2026: "we have the MWBE performance 5 years").
 */
import { addBusinessDays, easternParts } from "./prospectCadence";

export const DEV_INTRO_SUBJECT = "HVAC partner for your upcoming New Jersey projects";
export const DEV_REPORT_SUBJECT_PREFIX = "Developer outreach — daily summary";
export const DEV_MAILING_ADDRESS_DEFAULT = "61 1/2 Merchant St, Newark, NJ 07105";
/** Calendar days after the intro for step 2 (bump) and step 3 (last touch). */
export const DEV_STEP_DAYS = [5, 12] as const;
/** Total emails in the sequence (intro + 2 follow-ups). */
export const DEV_SEQUENCE_LENGTH = 3;
/** First week 20 new intros per weekday, then 40 (owner plan, Dec 23). */
export const DEV_RAMP_DAILY = 20;
export const DEV_FULL_DAILY = 40;
export const DEV_RAMP_BUSINESS_DAYS = 5;
/** Never push sales@ past this many sent messages in one Eastern hour (shared with the service campaign). */
export const DEV_HOURLY_SENT_CEILING = 20;
/** Sending hours: 9:00–16:59 ET weekdays. The service campaign runs at the top of the hour; we run from :20. */
export const DEV_FIRST_HOUR = 9;
export const DEV_LAST_HOUR = 16;
export const DEV_START_MINUTE = 20;

export type DevKind = "dev" | "project";
export type DevContact = {
  name: string;
  company: string;
  greeting?: string | null;
  kind: DevKind;
  /** Project wording for project-specific emails, e.g. "Iberia (450-466 Market St, Newark)". */
  project?: string | null;
};

export function signature(address = DEV_MAILING_ADDRESS_DEFAULT): string {
  return [
    "Ana Haynes",
    "President | Mechanical Enterprise LLC",
    "sales@mechanicalenterprise.com | (862) 419-1763",
    `Mechanical Enterprise LLC · ${address}`,
    "If you prefer no further emails, just reply and I'll remove you from our list.",
  ].join("\n");
}

export function greetingLine(c: Pick<DevContact, "name" | "greeting">): string {
  const g = (c.greeting ?? "").trim() || c.name.trim().split(/\s+/)[0] || "";
  return g && g.toLowerCase() !== "there" ? `Hi ${g},` : "Hello,";
}

export function introSubject(c: Pick<DevContact, "kind" | "project">): string {
  return c.kind === "project" && c.project?.trim() ? `HVAC for ${c.project.trim()}`.slice(0, 180) : DEV_INTRO_SUBJECT;
}

export function introBody(c: DevContact, address?: string): string {
  const hi = greetingLine(c);
  const scope = c.kind === "project" && c.project?.trim()
    ? `I saw ${c.project.trim()} is moving forward, and I'd like to put Mechanical Enterprise on the bid list for the mechanical scope.`
    : `We work with developers across Essex, Hudson, Union and Passaic counties, and I'd like to be on the bid list for your upcoming projects.`;
  return [
    hi, "",
    `I'm Ana Haynes, President of Mechanical Enterprise, a Newark-based, certified minority- and woman-owned (M/WBE) HVAC contractor (NJ Master HVACR license #19HC00400700).`,
    "",
    scope, "",
    "Where we can help:",
    "• HVAC bid – competitive pricing on the mechanical scope",
    "• Value engineering – we review the design early and suggest equipment/system options that lower cost without hurting performance",
    "• Equipment buyout – we can price and buy major equipment directly so you lock in cost and lead times",
    "",
    "If you're not the right person, could you pass this to whoever handles mechanical bidding?",
    "",
    "Could we set up a short call, or should I send our capability statement?",
    "",
    "Thank you,",
    signature(address),
  ].join("\n");
}

/** Step 2 = bump, step 3 = last touch. */
export function followUpBody(c: DevContact, step: 2 | 3, address?: string): string {
  const hi = greetingLine(c);
  const proj = c.kind === "project" && c.project?.trim() ? c.project.trim() : null;
  const text = step === 2
    ? (proj
      ? `Following up on my note below about ${proj}.\n\nWhen the mechanical scope goes out to bid, we'd like to be on the bid list. We're also glad to review the drawings early and suggest value-engineering and equipment buyout options that can lower cost before pricing is locked in.\n\nWho on the project team is the best person to talk to about HVAC?`
      : `Following up on my note below. Do you have a project with a mechanical/HVAC bid package coming up in the next few months that we could price?\n\nWe can also review drawings early and suggest value-engineering options before the bid goes out.\n\nIf someone else handles mechanical bidding, I'd appreciate a pointer.`)
    : `This will be my last email so I don't crowd your inbox.\n\n${proj ? `If ${proj} still needs` : "If any of your projects need"} a mechanical bidder, we'd be glad to price it, review drawings for value engineering, or handle the equipment buyout. We're a certified M/WBE, so we can also help with minority and women-owned participation goals.\n\nWould it help if I sent our capability statement? A one-word reply is enough.`;
  return [hi, "", text, "", "Thank you,", signature(address)].join("\n");
}

export function replySubject(original: string): string {
  const s = original.trim() || DEV_INTRO_SUBJECT;
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/** When step `nextStep` (2 or 3) is due, from the intro time. Null when the sequence is complete. */
export function stepDueAt(introAt: Date, nextStep: number): Date | null {
  if (nextStep < 2 || nextStep > DEV_SEQUENCE_LENGTH) return null;
  return new Date(introAt.getTime() + DEV_STEP_DAYS[nextStep - 2] * 86_400_000);
}

/** Key of an eligible sending hour (Mon–Fri 9–16 ET, from minute :20), else null. */
export function devSendingHour(now: Date): string | null {
  const p = easternParts(now);
  if (p.weekday === "Sat" || p.weekday === "Sun") return null;
  if (p.hour < DEV_FIRST_HOUR || p.hour > DEV_LAST_HOUR || p.minute < DEV_START_MINUTE) return null;
  return `${p.year}-${p.month}-${p.day}T${String(p.hour).padStart(2, "0")}`;
}

export function easternDay(now: Date): string {
  const p = easternParts(now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** New intros allowed per weekday: 20 for the first 5 business days after `startedAt`, then 40. Env override wins. */
export function dailyIntroLimit(now: Date, startedAt: Date | null, env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.DEVELOPER_OUTREACH_DAILY_LIMIT);
  if (Number.isInteger(n) && n >= 0) return Math.min(n, 60);
  if (!startedAt) return DEV_RAMP_DAILY;
  return now >= addBusinessDays(startedAt, DEV_RAMP_BUSINESS_DAYS) ? DEV_FULL_DAILY : DEV_RAMP_DAILY;
}

/** Spread the day's intros over the remaining sending hours so they don't go out in one burst. */
export function introsThisHour(dailyLimit: number, sentToday: number, now: Date): number {
  const left = Math.max(0, dailyLimit - sentToday);
  if (!left) return 0;
  const hour = easternParts(now).hour;
  const hoursLeft = Math.max(1, DEV_LAST_HOUR - hour + 1);
  return Math.ceil(left / hoursLeft);
}

export const PRIORITY_ORDER = ["urgent", "4-county", "nearby"] as const;

// ---------------------------------------------------------------------------
// Reply classification
// ---------------------------------------------------------------------------

export type ReplyClass =
  | { kind: "opt_out" }
  | { kind: "out_of_office"; resumeAt: Date }
  | { kind: "new_email"; email: string }
  | { kind: "reply" };

/** The author's own words: everything above the quoted earlier message. */
export function ownText(body: string): string {
  return (body ?? "")
    .split(/\r?\n(?:On .{0,200}wrote:|-{2,}\s*Original Message|From:\s|Sent from my |>)/i)[0]
    .slice(0, 4000);
}

const OPT_OUT = /\b(remove\s+me|take\s+me\s+off|unsubscribe|do\s+not\s+(?:contact|email)|don'?t\s+(?:contact|email)|stop\s+(?:emailing|contacting|sending)|not\s+interested[\s.,!]*(?:please|thank|$))/i;
const OOO_SUBJECT = /\b(automatic\s+reply|auto[-\s]?reply|out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+vacation|on\s+leave|autoreply)\b/i;
const OOO_BODY = /\b(out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+vacation|on\s+leave|limited\s+access\s+to\s+(?:my\s+)?email|will\s+return|returning\s+on|back\s+in\s+the\s+office)\b/i;
const MOVED = /\b(no\s+longer\s+(?:with|at|employed|works?)|has\s+left|have\s+left|left\s+the\s+(?:company|firm)|new\s+e-?mail(?:\s+address)?|please\s+(?:use|contact|email|reach\s+out\s+to)|(?:contact|email|reach\s+out\s+to)\s+\S+\s+(?:instead|directly)|my\s+(?:new\s+)?(?:e-?mail|address)\s+is|correct\s+(?:person|contact)\s+(?:is|would\s+be)|forward(?:ed|ing)?\s+(?:this|your\s+(?:email|note|message))\s+to)\b/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "returning January 4", "back on 1/4", "until Monday, January 4th" → that date (this or next year). */
export function returnDate(text: string, now: Date): Date | null {
  const t = text.toLowerCase();
  const m1 = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  const m2 = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  let month: number | null = null, day: number | null = null, year: number | null = null;
  if (m1) { month = MONTHS.indexOf(m1[1]); day = Number(m1[2]); }
  else if (m2) { month = Number(m2[1]) - 1; day = Number(m2[2]); year = m2[3] ? Number(m2[3].length === 2 ? `20${m2[3]}` : m2[3]) : null; }
  if (month === null || day === null || month < 0 || month > 11 || day < 1 || day > 31) return null;
  const y = year ?? now.getUTCFullYear();
  let d = new Date(Date.UTC(y, month, day, 14, 0, 0)); // 9–10 AM ET
  if (!year && d.getTime() < now.getTime() - 86_400_000) d = new Date(Date.UTC(y + 1, month, day, 14, 0, 0));
  // Ignore nonsense more than 90 days out.
  if (d.getTime() - now.getTime() > 90 * 86_400_000) return null;
  return d;
}

/**
 * Classify a reply. `ourAddress` and the contact's own address are never "new" emails.
 * Out-of-office notes that name a colleague for urgent items are NOT new emails (Ana, Dec 11).
 */
export function classifyReply(input: {
  subject: string; body: string; from: string; contactEmail: string; autoSubmitted?: boolean; now: Date;
}, ourDomain = "mechanicalenterprise.com"): ReplyClass {
  const own = ownText(input.body);
  const subject = input.subject ?? "";
  if (OPT_OUT.test(own) || /\bunsubscribe\b/i.test(subject)) return { kind: "opt_out" };
  if (input.autoSubmitted || OOO_SUBJECT.test(subject) || (OOO_BODY.test(own) && own.length < 1500 && !MOVED.test(own.replace(OOO_BODY, "")))) {
    const back = returnDate(own, input.now);
    const fallback = addBusinessDays(input.now, 5);
    return { kind: "out_of_office", resumeAt: back && back > input.now ? back : fallback };
  }
  if (MOVED.test(own)) {
    const contact = input.contactEmail.trim().toLowerCase();
    const sender = (input.from.match(EMAIL_RE)?.[0] ?? "").toLowerCase();
    const found = Array.from(new Set((own.match(EMAIL_RE) ?? []).map(e => e.toLowerCase().replace(/[.,;:]+$/, ""))))
      .filter(e => e !== contact && e !== sender && !e.endsWith(`@${ourDomain}`)
        && !/^(no-?reply|noreply|mailer-daemon|postmaster)@/.test(e));
    if (found.length === 1) return { kind: "new_email", email: found[0] };
  }
  return { kind: "reply" };
}

/** Bounce notices from mail servers. */
export function isBounceSender(from: string): boolean {
  return /mailer-daemon|postmaster|mail delivery (?:subsystem|system)/i.test(from);
}

/** Sanity check for addresses we import or learn from replies. */
export function validEmail(email: string): boolean {
  return /^[^\s"'{}()<>\\,;]+@[^\s"'{}()<>\\,;]+\.[A-Za-z]{2,}$/.test(email.trim()) && email.length <= 320;
}

/** Monday-first ordering helper for reports. */
export function isWeekday(now: Date): boolean {
  const w = easternParts(now).weekday;
  return w !== "Sat" && w !== "Sun";
}
