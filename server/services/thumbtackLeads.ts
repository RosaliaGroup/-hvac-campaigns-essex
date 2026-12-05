/**
 * Thumbtack direct leads → CRM Leads (Dec 5, 2026).
 *
 * Thumbtack has no open API for pros, so we read the "🎉 New direct lead! <Name>"
 * emails that the Gmail→CRM sync already stores (crmCommunications). Each one becomes
 * a CRM lead (source Thumbtack) with the service, town/ZIP, dates and job details,
 * plus a bell for Ana and a "🔥 New Thumbtack lead" email to sales@.
 *
 * Thumbtack only shows the customer's phone after we reply inside Thumbtack, so the
 * lead starts without one. When Ana adds the phone in the Lead Inbox, the lead joins
 * speed-to-lead automatically (text + Jessica call; see growth/inboundLead.ts).
 *
 * "Customer X. needs …" opportunity emails are NOT leads (unpaid, no contact) and
 * are ignored.
 */
import { and, eq, gte, like, sql } from "drizzle-orm";
import { crmCommunications, teamMembers } from "../../drizzle/schema";
import { getDb } from "../db";
import { addresses, CRM_MAILBOX } from "./gmailCrm";
import { saveInboundLead } from "./growth/inboundLead";
import { sendEmail } from "./emailService";
import { notify } from "../routers/notifications";
import { startJob } from "./asyncLaneJob";

export type ThumbtackLead = {
  name: string;
  service: string | null;
  location: string | null;
  zip: string | null;
  dates: string | null;
  details: string[];
};

const DIRECT_LEAD_SUBJECT = /new direct lead!?\s*(.+)$/i;

export function isThumbtackDirectLead(fromAddress: string | null | undefined, subject: string | null | undefined) {
  const sender = addresses(fromAddress ?? "")[0] ?? "";
  return /(^|\.)thumbtack\.com$/.test(sender.split("@")[1] ?? "") && DIRECT_LEAD_SUBJECT.test(subject ?? "");
}

/** Reads the plain-text body of a "New direct lead!" email. Unknown layouts still give the name. */
export function parseThumbtackDirectLead(subject: string, body: string): ThumbtackLead | null {
  const m = subject.match(DIRECT_LEAD_SUBJECT);
  const name = (m?.[1] ?? "").replace(/[^A-Za-zÀ-ÿ0-9 .'-]/g, "").trim();
  if (!name) return null;
  const lines = body.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const locIdx = lines.findIndex((l) => /,\s*[A-Z]{2}\s+\d{5}\b/.test(l));
  const location = locIdx >= 0 ? lines[locIdx] : null;
  const zip = location?.match(/\b(\d{5})\b/)?.[1] ?? null;
  const directIdx = lines.findIndex((l) => /^direct lead$/i.test(l));
  let service: string | null = null;
  if (directIdx >= 0 && lines[directIdx + 1] && lines[directIdx + 1] !== location) service = lines[directIdx + 1];
  else if (locIdx > 0) service = lines[locIdx - 1];
  const dates = lines.find((l) => /^dates?:/i.test(l))?.replace(/^dates?:\s*/i, "") ?? null;
  const details = lines
    .filter((l) => /^[A-Z][A-Za-z /()&-]{2,60}:\s+\S/.test(l) && !/^dates?:/i.test(l))
    .filter((l) => !/^(view|learn|unsubscribe|©)/i.test(l))
    .slice(0, 15);
  return { name, service, location, zip, dates, details };
}

export function leadMessage(t: ThumbtackLead) {
  return [
    "Thumbtack direct lead",
    t.service && `Needs: ${t.service}`,
    t.location && `Where: ${t.location}`,
    t.dates && `Dates: ${t.dates}`,
    ...t.details,
    "",
    "Reply in Thumbtack first (that unlocks their phone). Then add the phone here: they get the text + Jessica call automatically.",
  ].filter(Boolean).join("\n");
}

export async function runThumbtackLeadImport(): Promise<{ saved: number; duplicates: number }> {
  const db = await getDb();
  if (!db) return { saved: 0, duplicates: 0 };
  const rows = await db.select({
    id: crmCommunications.id, providerMessageId: crmCommunications.providerMessageId, fromAddress: crmCommunications.fromAddress,
    subject: crmCommunications.subject, body: crmCommunications.body, occurredAt: crmCommunications.occurredAt,
  }).from(crmCommunications).where(and(
    eq(crmCommunications.provider, "gmail"),
    eq(crmCommunications.direction, "inbound"),
    like(crmCommunications.fromAddress, "%thumbtack.com%"),
    like(crmCommunications.subject, "%direct lead%"),
    gte(crmCommunications.occurredAt, new Date(Date.now() - 7 * 86400_000)),
  )).limit(50);

  let saved = 0;
  let duplicates = 0;
  for (const r of rows) {
    if (!isThumbtackDirectLead(r.fromAddress, r.subject)) continue;
    const lead = parseThumbtackDirectLead(r.subject ?? "", r.body ?? "");
    if (!lead) continue;
    const result = await saveInboundLead({
      name: lead.name,
      message: leadMessage(lead),
      pageUrl: "https://www.thumbtack.com/pro-inbox/",
      utmSource: "thumbtack",
      utmMedium: "thumbtack_direct",
      channel: "paid",
      dedupeKey: `tt:${r.providerMessageId ?? r.id}`,
    });
    if (result.duplicate || !result.id) { duplicates++; continue; }
    saved++;
    const title = `🔥 New Thumbtack lead — ${lead.name}${lead.service ? ` — ${lead.service}` : ""}${lead.location ? ` — ${lead.location}` : ""}`;
    const owner = await db.select({ id: teamMembers.id }).from(teamMembers)
      .where(sql`LOWER(${teamMembers.email}) = ${CRM_MAILBOX}`).limit(1);
    if (owner[0]) {
      // Bell/push only — not an emailed notification type.
      await notify(db, { teamMemberIds: [owner[0].id], type: "thumbtack_lead", title: title.slice(0, 255), body: "Reply in Thumbtack, then add their phone in the Lead Inbox to start the text + Jessica call.", link: "/leads" } as never).catch(() => 0);
    }
    void sendEmail({
      to: CRM_MAILBOX,
      subject: title.slice(0, 150),
      html: `<p><b>${esc(lead.name)}</b>${lead.location ? ` · ${esc(lead.location)}` : ""}</p>${lead.service ? `<p>Needs: ${esc(lead.service)}</p>` : ""}${lead.dates ? `<p>Dates: ${esc(lead.dates)}</p>` : ""}<p>Saved in CRM Leads. <b>Reply in Thumbtack first</b> (that unlocks their phone number), then add the phone to the lead in the CRM: they get the text right away and a Jessica call.</p>`,
    }).catch(() => {});
    console.log(`[Thumbtack] direct lead ${lead.name} (${lead.zip ?? "?"}) → CRM lead #${result.id}`);
  }
  return { saved, duplicates };
}

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function startThumbtackLeadScheduler() {
  if (process.env.NODE_ENV !== "production" || process.env.THUMBTACK_LEADS_ENABLED === "false") return;
  const run = () => startJob({
    kind: "thumbtack-leads",
    key: "thumbtack-leads",
    fn: async () => {
      const r = await runThumbtackLeadImport();
      if (r.saved) console.info("[Thumbtack] import:", JSON.stringify(r));
      return r;
    },
  });
  // Runs after the Gmail sync (every 5 min) has stored new mail.
  const first = setTimeout(run, 120_000);
  first.unref();
  const timer = setInterval(run, 5 * 60 * 1000);
  timer.unref();
}
