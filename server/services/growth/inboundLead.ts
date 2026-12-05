/**
 * One place for leads that come in from outside the website forms — social comments,
 * Messenger/Instagram DMs, Thumbtack, and missed calls on the Telnyx text line.
 *
 * Saves the lead to CRM Leads (leadCaptures), skips a duplicate (same dedupeKey, or the
 * same phone from the same channel in the last 24 h), and enrolls it in speed-to-lead
 * (text right away + Jessica call + day 1/3/7/14) whenever there is a phone or email.
 * A lead with no contact info yet (a public comment, a Thumbtack lead before Ana replies)
 * is saved without a cadence; adding a phone later in the Lead Inbox enrolls it
 * (see enrollOnContactAdded).
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { leadCaptures } from "../../../drizzle/schema";
import type { CadenceKind } from "../../../shared/growthCadencePlan";
import { enrollSpeedToLead } from "./speedToLead";

type Channel = "social" | "referral" | "direct" | "paid";

export type InboundLeadInput = {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  message: string;
  pageUrl?: string | null;
  /** e.g. "facebook", "instagram", "thumbtack", "phone" */
  utmSource: string;
  /** e.g. "social_comment", "social_message", "thumbtack_direct", "missed_call" */
  utmMedium: string;
  channel: Channel;
  /** Stable id of the source item (comment id, Gmail message id…) — stored in utmContent. */
  dedupeKey?: string | null;
  kind?: CadenceKind;
  /** false = save only (e.g. a text conversation the SMS auto-reply is already handling). */
  enroll?: boolean;
};

/** Sources whose leads may be enrolled later, when a phone/email is added by hand. */
export const LATE_ENROLL_MEDIUMS = new Set(["social_comment", "thumbtack_direct"]);
const LATE_ENROLL_WINDOW_DAYS = 14;

export function splitName(name: string | null | undefined) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] ?? null, lastName: parts.slice(1).join(" ") || null };
}

/** +1XXXXXXXXXX for a US number, else null. */
export function toUsE164(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return null;
}

/** Returns the new lead id, or 0 when it was a duplicate / the DB is unavailable. */
export async function saveInboundLead(input: InboundLeadInput): Promise<{ id: number; duplicate: boolean; enrolled: boolean }> {
  const db = await getDb();
  if (!db) return { id: 0, duplicate: false, enrolled: false };
  const phone = toUsE164(input.phone) ?? (input.phone?.trim() || null);
  const email = input.email?.trim().toLowerCase() || null;

  if (input.dedupeKey) {
    const [dup] = await db.select({ id: leadCaptures.id }).from(leadCaptures)
      .where(and(eq(leadCaptures.utmMedium, input.utmMedium), eq(leadCaptures.utmContent, input.dedupeKey.slice(0, 255))))
      .limit(1);
    if (dup) return { id: dup.id, duplicate: true, enrolled: false };
  }
  if (phone) {
    const last10 = phone.replace(/\D/g, "").slice(-10);
    const [dup] = await db.select({ id: leadCaptures.id }).from(leadCaptures)
      .where(and(
        eq(leadCaptures.utmMedium, input.utmMedium),
        sql`RIGHT(${leadCaptures.phone}, 10) = ${last10}`,
        gte(leadCaptures.createdAt, new Date(Date.now() - 24 * 3600_000)),
      ))
      .limit(1);
    if (dup) return { id: dup.id, duplicate: true, enrolled: false };
  }

  const { firstName, lastName } = splitName(input.name);
  const inserted = await db.insert(leadCaptures).values({
    name: input.name?.trim() || null,
    firstName,
    lastName,
    phone,
    email,
    captureType: "quick_quote",
    pageUrl: input.pageUrl?.slice(0, 500) ?? null,
    message: input.message.slice(0, 4000),
    utmSource: input.utmSource,
    utmMedium: input.utmMedium,
    utmContent: input.dedupeKey?.slice(0, 255) ?? null,
    channel: input.channel,
    status: "new",
    // They reached out to us themselves about their own heating/cooling need.
    consentStatus: "opt_in",
  });
  const id = Number((inserted as unknown as [{ insertId: number }])[0]?.insertId ?? 0);
  const enrolled = id > 0 && input.enroll !== false && !!(phone || email);
  if (enrolled) await enrollSpeedToLead({ table: "leadCaptures", id, kind: input.kind });
  return { id, duplicate: false, enrolled };
}

/**
 * Called after a lead is edited in the Lead Inbox. A recent comment/Thumbtack lead that
 * just got a phone or email joins speed-to-lead (enrollment is a no-op if it already has
 * a cadence). Older leads and other sources are never auto-enrolled by an edit.
 */
export async function enrollOnContactAdded(id: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [lead] = await db.select({
    phone: leadCaptures.phone, email: leadCaptures.email, utmMedium: leadCaptures.utmMedium, createdAt: leadCaptures.createdAt,
  }).from(leadCaptures).where(eq(leadCaptures.id, id)).limit(1);
  if (!lead || !(lead.phone || lead.email)) return false;
  if (!LATE_ENROLL_MEDIUMS.has(lead.utmMedium ?? "")) return false;
  if (lead.createdAt.getTime() < Date.now() - LATE_ENROLL_WINDOW_DAYS * 86400_000) return false;
  await enrollSpeedToLead({ table: "leadCaptures", id });
  return true;
}
