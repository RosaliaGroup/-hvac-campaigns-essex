/**
 * Daily lead summary (owner, Dec 23, 2026): every evening at 6:30 PM ET, one email to sales@
 * listing today's new leads by source (Facebook, Google, Thumbtack, website, missed calls,
 * social comments/DMs…) and whether Jessica reached each one.
 *
 * "Reached" = a Vapi call log to the same phone after the lead came in where the caller spoke
 * (transcript has a "Caller:" line); "tried" = a call with no conversation; "not called" = none.
 *
 * On by default; Railway DAILY_LEAD_SUMMARY_ENABLED=false turns it off.
 * DAILY_LEAD_SUMMARY_EMAIL overrides the address. One runtime table for the once-a-day claim.
 */
import { and, gte, lt, sql } from "drizzle-orm";
import { callLogs, leadCaptures, leads } from "../../drizzle/schema";
import { getDb } from "../db";
import { sendEmail } from "./emailService";
import { easternParts } from "../../shared/prospectCadence";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const affected = (r: unknown) => Number((r as any)?.[0]?.affectedRows ?? 0);

export function leadSummaryEnabled(env: Record<string, string | undefined> = process.env) {
  return env.DAILY_LEAD_SUMMARY_ENABLED?.trim().toLowerCase() !== "false";
}

/** Human source label from a lead capture's fields. */
export function sourceLabel(c: { captureType?: string | null; utmSource?: string | null; utmMedium?: string | null; channel?: string | null; gclid?: string | null }): string {
  const src = (c.utmSource ?? "").toLowerCase(), med = (c.utmMedium ?? "").toLowerCase(), type = c.captureType ?? "";
  if (src.includes("thumbtack")) return "Thumbtack";
  if (med.includes("missed") || src.includes("missed")) return "Missed call";
  if (med.startsWith("social_comment") || med.includes("dm") || med.includes("messenger")) return "Facebook/Instagram message";
  if (type === "meta_lead_ad" || src.includes("facebook") || src.includes("fb") || src.includes("instagram") || src.includes("meta") || type.startsWith("lp_fb")) return "Facebook/Instagram";
  if (c.gclid || src.includes("google") || c.channel === "paid") return "Google";
  if (src.includes("nextdoor")) return "Nextdoor";
  if (src.includes("bing")) return "Bing";
  if (c.channel === "organic") return "Website (search)";
  return "Website";
}

const last10 = (p: string | null | undefined) => (p ?? "").replace(/\D/g, "").slice(-10);
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type SummaryLead = { at: Date; name: string; phone: string; email: string; source: string; detail: string; jessica: "reached" | "tried" | "not called" | "no phone" };

export function summaryHtml(day: string, rows: SummaryLead[]): string {
  const bySource = new Map<string, number>();
  for (const r of rows) bySource.set(r.source, (bySource.get(r.source) ?? 0) + 1);
  const reached = rows.filter(r => r.jessica === "reached").length;
  const missed = rows.filter(r => r.jessica === "not called" || r.jessica === "tried");
  const t = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(d);
  const badge = (j: SummaryLead["jessica"]) => ({ reached: "✅ reached", tried: "📵 tried, no answer", "not called": "⚠️ not called", "no phone": "— no phone" }[j]);
  return `<div style="font:14px sans-serif;max-width:720px"><h2 style="margin:0 0 4px">New leads — ${esc(day)}</h2>`
    + `<p style="margin:0 0 10px"><b>${rows.length}</b> new leads · Jessica reached <b>${reached}</b>`
    + (rows.length ? ` · ${Array.from(bySource.entries()).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${esc(s)} ${n}`).join(" · ")}` : "") + `</p>`
    + (missed.length ? `<p style="background:#fff5f5;padding:8px;border-radius:6px"><b>Not reached yet (${missed.length}):</b> ${missed.map(m => `${esc(m.name)} ${esc(m.phone)}`).join(", ")}</p>` : "")
    + (rows.length ? `<table cellpadding="6" style="border-collapse:collapse;width:100%">${rows.map(r =>
      `<tr><td style="border-bottom:1px solid #eee;white-space:nowrap">${esc(t(r.at))}</td><td style="border-bottom:1px solid #eee"><b>${esc(r.name)}</b><br><span style="color:#555;font-size:12px">${esc([r.phone, r.email].filter(Boolean).join(" · "))}</span>${r.detail ? `<br><span style="font-size:12px">${esc(r.detail)}</span>` : ""}</td><td style="border-bottom:1px solid #eee">${esc(r.source)}</td><td style="border-bottom:1px solid #eee;white-space:nowrap">${badge(r.jessica)}</td></tr>`).join("")}</table>`
      : `<p>No new leads today.</p>`)
    + `<p style="font-size:12px;color:#777;margin-top:14px">Automatic summary from the CRM. Turn off with Railway DAILY_LEAD_SUMMARY_ENABLED=false.</p></div>`;
}

function dayStart(now: Date) {
  const p = easternParts(now);
  return new Date(now.getTime() - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - now.getMilliseconds());
}

export async function collectLeads(db: Db, from: Date, to: Date): Promise<SummaryLead[]> {
  const caps = await db.select().from(leadCaptures).where(and(gte(leadCaptures.createdAt, from), lt(leadCaptures.createdAt, to))).limit(500);
  const other = await db.select().from(leads).where(and(gte(leads.createdAt, from), lt(leads.createdAt, to),
    sql`${leads.source} NOT IN ('verified-hvac-prospect','developer-outreach')`)).limit(500);
  const calls = await db.select({ phone: callLogs.phoneNumber, at: callLogs.createdAt, transcript: callLogs.transcript })
    .from(callLogs).where(gte(callLogs.createdAt, from)).limit(2000);
  const jessicaFor = (phone: string, at: Date): SummaryLead["jessica"] => {
    const p = last10(phone);
    if (p.length !== 10) return "no phone";
    const mine = calls.filter(c => last10(c.phone) === p && c.at >= new Date(at.getTime() - 60_000));
    if (!mine.length) return "not called";
    return mine.some(c => (c.transcript ?? "").includes("Caller:")) ? "reached" : "tried";
  };
  const rows: SummaryLead[] = caps
    .filter(c => c.captureType !== "career_application" && c.captureType !== "newsletter")
    .map(c => ({
      at: c.createdAt, name: c.name || [c.firstName, c.lastName].filter(Boolean).join(" ") || "(no name)",
      phone: c.phone ?? "", email: c.email ?? "", source: sourceLabel(c),
      detail: (c.message ?? "").replace(/\s+/g, " ").slice(0, 140), jessica: jessicaFor(c.phone ?? "", c.createdAt),
    }));
  const seen = new Set(rows.map(r => last10(r.phone) || r.email.toLowerCase()).filter(Boolean));
  for (const l of other) {
    const phone = l.contactType === "phone" ? l.contact : "";
    const email = l.contactType === "email" ? l.contact : "";
    const key = last10(phone) || email.toLowerCase();
    if (key && seen.has(key)) continue;
    seen.add(key);
    rows.push({ at: l.createdAt, name: l.name || "(no name)", phone, email, source: sourceLabel({ utmSource: l.source }),
      detail: (l.service ?? "").slice(0, 140), jessica: jessicaFor(phone, l.createdAt) });
  }
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Once per day from 6:30 PM ET. */
export async function runDailyLeadSummary(db: Db, now = new Date()) {
  const p = easternParts(now);
  if (p.hour < 18 || (p.hour === 18 && p.minute < 30) || p.hour > 22) return null;
  const day = `${p.year}-${p.month}-${p.day}`;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS dailyLeadSummaryRuns (day VARCHAR(10) PRIMARY KEY, sentAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const claim = await db.execute(sql`INSERT IGNORE INTO dailyLeadSummaryRuns (day) VALUES (${day})`);
  if (affected(claim) !== 1) return null;
  const rows = await collectLeads(db, dayStart(now), now);
  const reached = rows.filter(r => r.jessica === "reached").length;
  const ok = await sendEmail({ to: process.env.DAILY_LEAD_SUMMARY_EMAIL?.trim() || "sales@mechanicalenterprise.com",
    subject: `📥 New leads ${p.month}/${p.day}: ${rows.length} (Jessica reached ${reached})`, html: summaryHtml(day, rows) });
  if (!ok) await db.execute(sql`DELETE FROM dailyLeadSummaryRuns WHERE day = ${day}`);
  return { ok, leads: rows.length, reached };
}

export function startDailyLeadSummary() {
  let running = false;
  const tick = async () => {
    if (running || !leadSummaryEnabled()) return;
    running = true;
    try {
      const db = await getDb();
      if (!db) return;
      const r = await runDailyLeadSummary(db);
      if (r) console.info("[lead-summary]", JSON.stringify(r));
    } catch (e) {
      console.warn("[lead-summary]", (e as Error).message.slice(0, 200));
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 200_000).unref?.();
  setInterval(() => void tick(), 10 * 60_000).unref?.();
}
