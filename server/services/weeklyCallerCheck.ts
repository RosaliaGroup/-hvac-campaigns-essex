/**
 * Friday caller check (owner, Dec 23, 2026), replacing the weekly manual spot-check.
 * Fridays from 4 PM ET: one email to sales@ comparing each caller's end-of-day reports with
 * what they actually logged on their contacts this week (Mon–Fri), plus hours, rushed saves,
 * missing notes and the contacts that showed interest (to call and verify).
 *
 * Data comes from the Team Hub's read-only `team-week-check` function (Supabase), authorised
 * with TEAM_HUB_SECRET like the other hub calls. On by default; Railway
 * WEEKLY_CALLER_CHECK_ENABLED=false turns it off.
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { sendEmail } from "./emailService";
import { easternParts } from "../../shared/prospectCadence";

const FN = "https://luznebxgkqglxtkpyksb.supabase.co/functions/v1/team-week-check";
const affected = (r: unknown) => Number((r as any)?.[0]?.affectedRows ?? 0);
const esc = (t: string) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type WeekPerson = {
  id: string; name: string; role: string | null; reported: { days: number; calls: number; conversations: number; visits: number; followups: number; hours: number };
  worked: number; byResult: Record<string, number>; byDay: Record<string, number>; fastSaves: number; missingNotes: number;
  interest: Array<{ label: string; company: string | null; phone: string | null; result: string; note: string; at: string }>;
};

/** Plain-language flags for one person. Pure, for tests. */
export function flagsFor(p: WeekPerson): string[] {
  const f: string[] = [];
  const logged = (p.byResult.conversation ?? 0) + (p.byResult.follow_up ?? 0) + (p.byResult.visit_booked ?? 0);
  const visits = p.byResult.visit_booked ?? 0;
  if (p.reported.conversations > Math.max(5, logged * 2)) f.push(`Reports claim ${p.reported.conversations} conversations, but only ${logged} contacts are logged as conversation/follow-up/visit.`);
  if (p.reported.visits > visits) f.push(`Reports claim ${p.reported.visits} visits booked; ${visits} logged on contacts. Ask where the other ${p.reported.visits - visits} are.`);
  if (p.reported.calls > Math.max(10, p.worked * 1.5)) f.push(`Reports claim ${p.reported.calls} calls; ${p.worked} contacts have a result saved.`);
  if (p.fastSaves >= 5) f.push(`${p.fastSaves} results saved less than 45 seconds apart (possible bulk-marking).`);
  if (p.missingNotes > 0) f.push(`${p.missingNotes} conversation/follow-up/visit results have no note.`);
  const dead = (p.byResult.not_interested ?? 0) + (p.byResult.dnc ?? 0);
  if (p.worked >= 20 && dead / p.worked > 0.35) f.push(`${Math.round((dead / p.worked) * 100)}% marked not interested / do not call — check those leads weren't burned.`);
  if (p.worked === 0 && p.reported.days === 0) f.push("No contacts worked and no reports this week.");
  return f;
}

export function weekHtml(from: string, to: string, people: WeekPerson[]): string {
  const callers = people.filter(p => p.worked > 0 || p.reported.days > 0 || /call|setter|sales/i.test(p.role ?? ""));
  const block = (p: WeekPerson) => {
    const flags = flagsFor(p);
    const res = Object.entries(p.byResult).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ") || "none";
    const days = Object.entries(p.byDay).sort().map(([d, n]) => `${d.slice(5)}: ${n}`).join(" · ");
    const verify = p.interest.slice(0, 5).map(i => `<li>${esc(i.label)}${i.company ? ` (${esc(i.company)})` : ""} ${esc(i.phone ?? "")} — ${esc(i.result.replace(/_/g, " "))}: “${esc(i.note)}”</li>`).join("");
    return `<h3 style="margin:16px 0 4px">${esc(p.name)}${flags.length ? ' <span style="color:#c53030">⚑</span>' : ' <span style="color:#1b7f3b">✓</span>'}</h3>`
      + (flags.length ? `<ul style="margin:0 0 6px 18px;padding:0;color:#c53030">${flags.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : "")
      + `<p style="margin:2px 0">Reported (${p.reported.days} days): ${p.reported.calls} calls, ${p.reported.conversations} conversations, ${p.reported.visits} visits, ${p.reported.hours} hours.</p>`
      + `<p style="margin:2px 0">Logged on contacts: <b>${p.worked}</b> — ${esc(res)}.</p>`
      + (days ? `<p style="margin:2px 0;color:#555;font-size:12px">Per day: ${esc(days)}</p>` : "")
      + (verify ? `<p style="margin:6px 0 2px">Call to verify:</p><ul style="margin:0 0 0 18px;padding:0">${verify}</ul>` : "");
  };
  return `<div style="font:14px sans-serif;max-width:720px"><h2 style="margin:0">Caller check — ${esc(from)} to ${esc(to)}</h2>`
    + `<p style="color:#555;margin:4px 0 0">Read-only. Compares end-of-day reports with the results saved on contacts in the Team Hub.</p>`
    + (callers.length ? callers.map(block).join("") : "<p>No callers active this week.</p>")
    + `<p style="font-size:12px;color:#777;margin-top:16px">Suggested question for every verification call: “Did someone from our team reach you this week, and what did they say?”<br>Turn off with Railway WEEKLY_CALLER_CHECK_ENABLED=false.</p></div>`;
}

export async function runWeeklyCallerCheck(now = new Date()) {
  if (process.env.WEEKLY_CALLER_CHECK_ENABLED?.trim().toLowerCase() === "false") return null;
  const p = easternParts(now);
  if (p.weekday !== "Fri" || p.hour < 16 || p.hour > 21) return null;
  const secret = process.env.TEAM_HUB_SECRET?.trim();
  const db = await getDb();
  if (!secret || !db) return null;
  const to = `${p.year}-${p.month}-${p.day}`;
  const fromD = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) - 4 * 86_400_000);
  const from = fromD.toISOString().slice(0, 10);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS weeklyCallerCheckRuns (week VARCHAR(10) PRIMARY KEY, sentAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const claim = await db.execute(sql`INSERT IGNORE INTO weeklyCallerCheckRuns (week) VALUES (${to})`);
  if (affected(claim) !== 1) return null;
  try {
    const r = await fetch(FN, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret, from, to }), signal: AbortSignal.timeout(30000) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`hub ${r.status}: ${j?.error ?? ""}`);
    const people: WeekPerson[] = j.people ?? [];
    const flagged = people.filter(x => flagsFor(x).length).map(x => x.name);
    const ok = await sendEmail({ to: process.env.WEEKLY_CALLER_CHECK_EMAIL?.trim() || "sales@mechanicalenterprise.com",
      subject: `👥 Caller check ${from.slice(5)}–${to.slice(5)}${flagged.length ? `: look at ${flagged.join(", ")}` : ": no red flags"}`,
      html: weekHtml(from, to, people) });
    if (!ok) throw new Error("email not sent");
    return { ok, people: people.length, flagged };
  } catch (e) {
    await db.execute(sql`DELETE FROM weeklyCallerCheckRuns WHERE week = ${to}`); // retry on the next tick
    throw e;
  }
}

export function startWeeklyCallerCheck() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runWeeklyCallerCheck();
      if (r) console.info("[caller-check]", JSON.stringify(r));
    } catch (e) {
      console.warn("[caller-check]", (e as Error).message.slice(0, 200));
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 240_000).unref?.();
  setInterval(() => void tick(), 15 * 60_000).unref?.();
}
