// team-hub: tasks, live status, EOD/EOW reports and feedback for the Mechanical Enterprise team.
// Auth: each person has a private key ("<id>.<secret>"); only its SHA-256 is stored.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// Answer keys stay on the server (index of the right option per question).
const QUIZ_KEYS: Record<string, number[]> = {
  hvac1: [1, 2, 0, 1, 1, 1, 1, 2, 1, 1, 1, 1, 0, 1, 2, 1, 0, 1],
};

// Follow-list statuses (marketing). followed/liked stamp the time once.
const FOLLOW_STATUSES = ["todo", "followed", "liked", "no_profile", "lead", "skip"];

// Contacts are released in small batches: the next batch opens only when the
// current one is nearly worked, so nobody holds the whole list at once.
const BATCH = 50, REFILL_AT = 10;
async function topUp(person: string) {
  const { count: open } = await db.from("team_assignments").select("id", { count: "exact", head: true })
    .eq("person", person).not("released_at", "is", null).or("result.is.null,result.eq.todo,result.eq.researched");
  if ((open ?? 0) >= REFILL_AT) return;
  const { data: next } = await db.from("team_assignments").select("id").eq("person", person).is("released_at", null)
    .or("result.is.null,result.not.in.(out_of_area,owner_followup)")
    .order("priority").order("id").limit(BATCH);
  if (!next?.length) return;
  await db.from("team_assignments").update({ released_at: new Date().toISOString() }).in("id", next.map((r) => r.id));
  await db.from("team_events").insert({ person, kind: "note", body: `New batch of ${next.length} contacts released` });
}

// First answer to a team question, from the tutorials and tasks that person
// sees (via the CRM server, which holds the AI key). Unclear -> waits for the team.
async function autoAnswer(question: string, guide: string, escalate?: { name: string; source: string }, escalateOnly = false): Promise<{ ans: string | null; clarify: string }> {
  const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch("https://mechanicalenterprise.com/api/team-hub/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
      body: JSON.stringify({ question, guide, escalate, escalate_only: escalateOnly }),
      signal: ctl.signal,
    });
    if (!r.ok) return { ans: null, clarify: "" };
    const j = await r.json();
    const clarify = typeof j?.clarify === "string" ? j.clarify.trim().slice(0, 800) : "";
    return { ans: j?.confident && typeof j.answer === "string" && j.answer.trim() ? j.answer.trim().slice(0, 1500) : null, clarify };
  } catch {
    return { ans: null, clarify: "" };
  } finally {
    clearTimeout(t);
  }
}

async function escalateQuestion(person: string, text: string, source: string) {
  const { data: who } = await db.from("team_people").select("name").eq("id", person).maybeSingle();
  await autoAnswer(`Still needs help after the automatic answer: ${text}`, "", { name: who?.name ?? person, source }, true);
}

async function askQuestion(person: string, text: string, guide: string, source: string): Promise<boolean> {
  const { data: q, error } = await db.from("team_questions").insert({ person, body: text, source }).select("id").single();
  if (error || !q) throw new Error(error?.message ?? "could not save");
  await db.from("team_events").insert({ person, kind: "note", body: `Asked${source !== "hub" ? ` (${source})` : ""}: ${text}`.slice(0, 1000) });
  const { data: who } = await db.from("team_people").select("name").eq("id", person).maybeSingle();
  // Not answerable from the tutorials -> the CRM emails the owner right away.
  const { ans, clarify } = await autoAnswer(text, guide, { name: who?.name ?? person, source });
  if (ans) {
    await db.from("team_questions").update({ answer: ans, answered_by: "Automatic answer from your tutorials", status: "auto", answered_at: new Date().toISOString() }).eq("id", q.id);
  } else if (clarify) {
    // Too vague to act on: ask for the missing details right away. Stays open for the owner.
    await db.from("team_questions").update({ answer: `${clarify}\n\n(Send the details as a new question. The team has been notified too.)`, answered_by: "Automatic reply" }).eq("id", q.id);
  }
  return !!ans;
}

// ── Callers' lists (owner rules, Dec 11): NJ only within 20 straight-line miles of 07105;
// anyone with an open estimate/job is Ana's follow-up (result owner_followup), not a new lead. ──
// Distances live in service_area_zips; the team_assignments trigger sets zip/miles/service_area
// and moves unworked out-of-area rows to result "out_of_area".
const SERVICE_RADIUS = 20;
async function zipMiles(zipRaw: unknown): Promise<{ zip: string; miles: number | null; inArea: boolean } | null> {
  const zip = String(zipRaw ?? "").match(/\d{5}/)?.[0];
  if (!zip) return null;
  const { data } = await db.from("service_area_zips").select("miles").eq("zip", zip).maybeSingle();
  const miles = data ? Number(data.miles) : null;
  return { zip, miles, inArea: miles !== null && miles <= SERVICE_RADIUS };
}
const outOfAreaMsg = (z: { zip: string; miles: number | null }) =>
  `ZIP ${z.zip} is ${z.miles !== null ? `${z.miles} miles from our shop` : "outside New Jersey or too far"}: outside our ${SERVICE_RADIUS}-mile service area.`;

// ── Ask Jhon (owner, Dec 11): confirm every visit with the team before the client ──
// Residential installs → Jhon; service/repair → Ana. No same-day, Mon–Fri 9 AM–6 PM starts.
const REVIEWERS: Record<string, string> = { jhon: "Jhon", ana: "Ana" };
const REVIEW_PAGE = "https://me-team-hub-4q8z2w.netlify.app/visit.html#t=";
const VISIT_HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17];
const hourLabel = (h: number) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? "AM" : "PM"}`;
function visitLabel(date: string, hour: number) {
  const d = new Date(date + "T12:00:00Z");
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}, ${hourLabel(hour)}`;
}
function checkTimes(raw: unknown): { times?: { date: string; hour: number; label: string }[]; error?: string } {
  const arr = Array.isArray(raw) ? raw.slice(0, 3) : [];
  if (arr.length !== 3) return { error: "Give 3 different times that work for the client." };
  const t = today(), out: { date: string; hour: number; label: string }[] = [];
  for (const [i, x] of (arr as any[]).entries()) {
    const date = str(x?.date, 10), hour = Number(x?.hour);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: `Time ${i + 1} has no date.` };
    if (date <= t) return { error: `Time ${i + 1} is today or earlier. We don't do same-day visits.` };
    const wd = new Date(date + "T12:00:00Z").getUTCDay();
    if (wd === 0 || wd === 6) return { error: `Time ${i + 1} is on a weekend. Visits are Monday to Friday.` };
    if (!VISIT_HOURS.includes(hour)) return { error: `Time ${i + 1} must start between 9 AM and 5 PM.` };
    out.push({ date, hour, label: visitLabel(date, hour) });
  }
  if (new Set(out.map((x) => `${x.date} ${x.hour}`)).size < 3) return { error: "Pick 3 different times." };
  return { times: out };
}
async function emailReviewer(to: string, subject: string, html: string) {
  const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
  try {
    const r = await fetch("https://mechanicalenterprise.com/api/team-hub/visit-email", {
      method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
      body: JSON.stringify({ to, subject, html }),
    });
    return r.ok;
  } catch { return false; }
}
function requestCardHtml(r: Record<string, any>, link: string, lead: string) {
  const row = (k: string, v: unknown) => (v ? `<tr><td style="padding:3px 12px 3px 0;color:#555;vertical-align:top">${k}</td><td style="padding:3px 0">${escH(v)}</td></tr>` : "");
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<p>${lead}</p>
<table style="border-collapse:collapse">
${row("Client", r.label)}${row("Phone", r.phone)}${row("Address", r.address)}${row("Distance", r.miles != null ? `${r.miles} mi from the shop` : "")}
${row("Type", r.kind === "service" ? "Service / repair call" : "Install / replacement estimate")}${row("System", [r.system, r.system_age].filter(Boolean).join(" · "))}
${row("Scope", r.scope)}${row("Times", (r.times ?? []).map((x: any) => x.label).join(" · "))}${row("Note", r.caller_note)}
</table>
<p><a href="${link}" style="display:inline-block;background:#1240e0;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Open the request: confirm a time or reply</a></p>
<p style="color:#666;font-size:12px">This link is private to you. Don't confirm with the client yourself: the caller does that once you confirm here.</p></div>`;
}
async function visitRequestsFor(person: string) {
  const since = new Date(Date.now() - 60 * 86400_000).toISOString();
  const { data: reqs } = await db.from("visit_requests").select("id,assignment_id,route_to,kind,label,zip,miles,scope,address,times,status,confirmed_label,crm_appointment_id,created_at,updated_at")
    .eq("person", person).gte("created_at", since).order("created_at", { ascending: false }).limit(100);
  const ids = (reqs ?? []).map((r) => r.id);
  const { data: msgs } = ids.length ? await db.from("visit_request_messages").select("request_id,who,name,body,at").in("request_id", ids).order("at") : { data: [] };
  return (reqs ?? []).map((r) => ({ ...r, reviewer: REVIEWERS[r.route_to] ?? r.route_to, messages: (msgs ?? []).filter((m) => m.request_id === r.id) }));
}

const chan = (v: unknown) => (v === "rosalia" ? "rosalia" : "mechanical");

// ── Proof of work ──
// team_activity holds one row per minute a person was really using the CRM,
// this hub or the Abrevo dashboard. Active time bridges gaps up to 10 minutes
// (research in another tab); longer gaps inside a shift count as idle.
const TZ = "America/New_York";
const hhmm = (d: string | number | Date) => new Date(d).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const escH = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const hrs = (min: number) => (min / 60).toFixed(1);
function nyDayStart(): Date {
  const now = new Date();
  const ymd = now.toLocaleDateString("en-CA", { timeZone: TZ });
  const off = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "shortOffset" }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const h = Number(off.replace("GMT", "") || "0");
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - h * 3600_000);
}
async function recordActivity(person: string, source: string, page: string) {
  const minute = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  await db.from("team_activity").upsert({ person, minute, source, page: page.slice(0, 80) || null }, { onConflict: "person,minute,source", ignoreDuplicates: true });
}
async function personByEmail(emailRaw: unknown) {
  const email = str(emailRaw, 320).trim().toLowerCase();
  if (!email) return null;
  const { data: people } = await db.from("team_people").select("*").eq("active", true);
  return (people ?? []).find((p) => (p.crm_email ?? "").toLowerCase() === email || (p.alt_emails ?? []).map((e: string) => e.toLowerCase()).includes(email)) ?? null;
}
type Ev = { kind: string; at: string };
async function workSummary(person: string, sources: string[], events: Ev[]) {
  const periods: [number, number][] = [];
  let on: number | null = null;
  for (const e of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    const t = new Date(e.at).getTime();
    if (e.kind === "clock_in" || e.kind === "back") { if (on === null) on = t; }
    else if ((e.kind === "break" || e.kind === "clock_out") && on !== null) { periods.push([on, t]); on = null; }
  }
  if (on !== null) periods.push([on, Date.now()]);
  const clocked = periods.reduce((a, [x, y]) => a + (y - x), 0) / 60000;
  const { data: acts } = await db.from("team_activity").select("minute,page,source").eq("person", person).in("source", sources)
    .gte("minute", nyDayStart().toISOString()).order("minute").limit(2000);
  const pts = (acts ?? []).map((a) => new Date(a.minute).getTime());
  const pages: Record<string, number> = {};
  const BRIDGE = 10 * 60000, MIN = 60000;
  let active = 0; const gaps: [number, number][] = [];
  for (const [ps, pe] of periods) {
    const inP = pts.filter((t) => t >= ps - MIN && t <= pe);
    if (!inP.length) { if (pe - ps > BRIDGE) gaps.push([ps, pe]); continue; }
    if (inP[0] - ps > BRIDGE) gaps.push([ps, inP[0]]);
    let start = inP[0], prev = inP[0];
    for (const t of inP.slice(1)) {
      if (t - prev > BRIDGE) { active += prev + MIN - start; gaps.push([prev + MIN, t]); start = t; }
      prev = t;
    }
    active += Math.min(prev + MIN, pe) - start;
    if (pe - (prev + MIN) > BRIDGE) gaps.push([prev + MIN, pe]);
  }
  const inShift = (t: number) => periods.some(([ps, pe]) => t >= ps - MIN && t <= pe);
  const sites: Record<string, number> = {};
  let browser = 0;
  for (const a of acts ?? []) {
    if (!inShift(new Date(a.minute).getTime())) continue;
    if (a.source === "browser") { browser++; const k = String(a.page ?? "other"); sites[k] = (sites[k] ?? 0) + 1; }
    else { const k = String(a.page ?? "other").split("?")[0]; pages[k] = (pages[k] ?? 0) + 1; }
  }
  const top = Object.entries(pages).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const topSites = Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { clocked, active: Math.max(0, active / 60000), gaps: gaps.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, 3), minutes: pts.length, top, topSites, browser, periods };
}
async function notifyOwner(subject: string, html: string) {
  const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
  try {
    await fetch("https://mechanicalenterprise.com/api/team-hub/notify", {
      method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
      body: JSON.stringify({ subject, html }),
    });
  } catch { /* best effort */ }
}
function verdict(clocked: number, active: number) {
  if (clocked < 5) return { label: "Too short to judge", color: "#6b7280" };
  const pct = active / clocked;
  if (pct >= 0.75) return { label: "Working most of the time", color: "#15803d" };
  if (pct >= 0.5) return { label: "Partly active, check the idle gaps", color: "#b45309" };
  return { label: "Mostly idle, check with them", color: "#b91c1c" };
}
function summaryHtml(name: string, where: string, w: Awaited<ReturnType<typeof workSummary>>, rows: [string, string][], note = "") {
  const v = verdict(w.clocked, w.active);
  const pct = w.clocked ? Math.round((w.active / w.clocked) * 100) : 0;
  const gaps = w.gaps.length ? w.gaps.map(([a, b]) => `${hhmm(a)}–${hhmm(b)} (${Math.round((b - a) / 60000)} min)`).join("<br>") : "None over 10 minutes";
  const shift = w.periods.map(([a, b]) => `${hhmm(a)}–${hhmm(b)}`).join(", ");
  const tr = (k: string, val: string) => `<tr><td style="padding:6px 12px 6px 0;color:#555;vertical-align:top">${k}</td><td style="padding:6px 0">${val}</td></tr>`;
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<p><b>${escH(name)}</b> clocked out (${escH(where)}).</p>
<p style="font-size:16px"><b style="color:${v.color}">${v.label}</b>: ${hrs(w.active)} h active of ${hrs(w.clocked)} h clocked (${pct}%).</p>
<table style="border-collapse:collapse">
${tr("Shift", escH(shift) || "–")}
${tr("Longest idle gaps", gaps)}
${tr("Websites (tracker)", w.browser ? w.topSites.map(([k, n]) => `${escH(k)} ${n} min`).join("<br>") : "<b>Tracker not running</b> during this shift (extension not installed, turned off, or another browser used)")}
${tr("CRM / hub pages", w.top.map(([k, n]) => `${escH(k)} (${n} min)`).join(", ") || "No activity recorded")}
${rows.map(([k, val]) => tr(escH(k), val)).join("\n")}
</table>
<p style="color:#666;font-size:12px">Active time = minutes they were actually at the computer (mouse, keyboard or scrolling) on the CRM, the Daily Hub, the Abrevo dashboard, or any website seen by the tracker extension, with gaps up to 10 minutes counted as work. Websites are recorded by name only, never full links or content. If the tracker isn't running, work on other sites shows as idle.${note ? " " + escH(note) : ""}</p>
</div>`;
}
async function mechanicalClockEmail(me: Record<string, any>, kind: string) {
  const dayStart = nyDayStart().toISOString();
  if (kind === "clock_in") {
    await notifyOwner(`${me.name} clocked in · ${hhmm(Date.now())}`, `<p style="font-family:Arial,sans-serif"><b>${escH(me.name)}</b> clocked in at ${hhmm(Date.now())} (Daily Hub · Mechanical Enterprise). You'll get a work summary when they clock out.</p>`);
    return;
  }
  const { data: evs } = await db.from("team_events").select("kind,at,body").eq("person", me.id).gte("at", dayStart).order("at");
  const w = await workSummary(me.id, ["crm", "hub", "browser"], (evs ?? []).filter((e) => ["clock_in", "clock_out", "break", "back"].includes(e.kind)));
  const done = (evs ?? []).filter((e) => e.kind === "task" && String(e.body ?? "").startsWith("done:")).map((e) => String(e.body).slice(6).split(" — ")[0]);
  const uniqDone = [...new Set(done)];
  const { data: worked } = await db.from("team_assignments").select("result").eq("person", me.id).gte("worked_at", dayStart);
  const byResult: Record<string, number> = {};
  for (const a of worked ?? []) byResult[a.result] = (byResult[a.result] ?? 0) + 1;
  const { count: follows } = await db.from("team_follows").select("id", { count: "exact", head: true }).eq("person", me.id).gte("updated_at", dayStart).neq("status", "todo");
  const { data: rep } = await db.from("team_reports").select("data").eq("person", me.id).eq("kind", "eod").eq("day", today()).maybeSingle();
  let crm = "–";
  if (me.crm_email) {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
    try {
      const r = await fetch(`https://mechanicalenterprise.com/api/team-hub/stats?email=${encodeURIComponent(me.crm_email)}&date=${today()}`, { headers: { "x-hub-secret": cfg?.v ?? "" } });
      const j = await r.json();
      if (j?.found) crm = `${j.calls} calls (${j.conversations} conversations, ${j.talkMinutes} min talk) · ${j.texts} texts · ${j.visits} visits booked`;
    } catch { /* ignore */ }
  }
  const rows: [string, string][] = [
    ["Tasks finished", uniqDone.length ? `${uniqDone.length}: ${uniqDone.map(escH).join("; ")}` : "None"],
    ["Contacts worked", Object.keys(byResult).length ? Object.entries(byResult).map(([k, n]) => `${n} ${escH(k.replace("_", " "))}`).join(", ") : "None"],
    ["Social follows", String(follows ?? 0)],
    ["CRM calls and texts", crm],
    ["End-of-day report", rep ? `Sent (they reported ${escH((rep.data as any)?.hours ?? "?")} h)` : "<b>Not sent</b>"],
  ];
  const v = verdict(w.clocked, w.active);
  await notifyOwner(`${me.name} clocked out · ${hrs(w.clocked)} h clocked · ${hrs(w.active)} h active · ${v.label}`, summaryHtml(me.name, "Daily Hub · Mechanical Enterprise", w, rows));
}

async function weekOf(person: string) {
  const { data: tasks } = await db.from("team_tasks").select("*").eq("person", person).order("day").order("ord");
  const { data: recent } = await db.from("team_events").select("*").eq("person", person).order("at", { ascending: false }).limit(40);
  // Clock events are fetched on their own: a busy day of logged calls used to push
  // the clock-in out of the latest 40, so the hub showed the person as clocked out.
  const { data: clocks } = await db.from("team_events").select("*").eq("person", person).in("kind", ["clock_in", "clock_out", "break", "back"])
    .gte("at", new Date(Date.now() - 8 * 86400_000).toISOString()).order("at", { ascending: false }).limit(200);
  const seen = new Set<number>();
  const events = [...(recent ?? []), ...(clocks ?? [])].filter((e) => !seen.has(e.id) && seen.add(e.id)).sort((a, b) => (a.at < b.at ? 1 : -1));
  const { data: reports } = await db.from("team_reports").select("*").eq("person", person).order("day", { ascending: false });
  const { data: ideas } = await db.from("team_ideas").select("*").eq("person", person).order("at", { ascending: false });
  const { data: ratings } = await db.from("team_ratings").select("rating,comment,at").eq("person", person).order("at", { ascending: false });
  const { data: quiz } = await db.from("team_quiz").select("quiz,score,total,at").eq("person", person).order("at", { ascending: false });
  const { data: assignments } = await db.from("team_assignments").select("*").eq("person", person).not("released_at", "is", null)
    .or("result.is.null,result.not.in.(out_of_area,owner_followup)").order("priority").order("id").limit(1000);
  const { count: locked } = await db.from("team_assignments").select("id", { count: "exact", head: true }).eq("person", person).is("released_at", null)
    .or("result.is.null,result.not.in.(out_of_area,owner_followup)");
  const { data: goals } = await db.from("team_goals").select("*").eq("person", person).order("week_start").order("id");
  const { data: follows } = await db.from("team_follows").select("*").eq("person", person).order("priority").order("id").limit(1000);
  const { data: questions } = await db.from("team_questions").select("*").eq("person", person).order("at", { ascending: false }).limit(50);
  const { data: callReviews } = await db.from("team_call_reviews").select("*").eq("person", person).order("called_at", { ascending: false }).limit(60);
  const { data: messages } = await db.from("team_messages").select("*").eq("person", person).order("at", { ascending: false }).limit(100);
  const visitRequests = await visitRequestsFor(person).catch(() => []);
  return { visitRequests, tasks: tasks ?? [], events: events ?? [], reports: reports ?? [], ideas: ideas ?? [], ratings: ratings ?? [], quiz: quiz ?? [], assignments: assignments ?? [], goals: goals ?? [], follows: follows ?? [], questions: questions ?? [], callReviews: callReviews ?? [], messages: (messages ?? []).reverse(), locked: locked ?? 0, batch: BATCH };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  const secretOk = async () => {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
    const secret = str(body.secret, 200);
    return !!cfg?.v && secret.length === cfg.v.length && secret === cfg.v;
  };
  const A = str(body.action, 40);

  // CRM server (shared secret): read/assign work on a CRM contact or lead.
  if (A === "zip_pending" || A === "set_zips") {
    if (!(await secretOk())) return json({ error: "unauthorized" }, 401);
    if (A === "zip_pending") {
      // Assigned, not worked yet, not checked in the last day (ZIP, open estimates, open jobs).
      const since = new Date(Date.now() - 86400_000).toISOString();
      const { data } = await db.from("team_assignments").select("id,crm_type,crm_id").not("person", "is", null)
        .in("crm_type", ["customer", "lead"]).or("result.is.null,result.eq.todo,result.eq.researched")
        .or(`zip_checked_at.is.null,zip_checked_at.lt.${since}`).order("priority").order("id").limit(200);
      return json({ items: data ?? [] });
    }
    const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
    const now = new Date().toISOString();
    let found = 0, out = 0, moved = 0;
    for (const it of items as any[]) {
      const id = Number(it?.id);
      if (!(id > 0)) continue;
      const zip = String(it?.zip ?? "").match(/\d{5}/)?.[0] ?? null;
      const nEst = Number(it?.open_estimates) || 0, est = Number(it?.open_estimate_total) || 0;
      const openEst = nEst > 0 ? `${nEst} open estimate${nEst > 1 ? "s" : ""}${est ? ` (up to $${Math.round(est).toLocaleString("en-US")})` : ""}` : it?.open_job === true ? "open job" : null;
      const { data: before } = await db.from("team_assignments").select("zip,result").eq("id", id).maybeSingle();
      if (!before) continue;
      const patch: Record<string, unknown> = { zip_checked_at: now, open_estimate: openEst };
      if (zip && !before.zip) patch.zip = zip;
      const open = before.result === null || ["todo", "researched"].includes(before.result);
      if (openEst && open) patch.result = "owner_followup";
      const { data: row } = await db.from("team_assignments").update(patch).eq("id", id).select("person,label,service_area,miles,result,zip").maybeSingle();
      if (zip) found++;
      if (!row?.person) continue;
      if (openEst && open && row.result === "owner_followup") {
        moved++;
        await db.from("team_events").insert({ person: row.person, kind: "note", body: `${row.label ?? "Contact"}: removed from your list. They already have ${openEst}, so Ana follows up.` });
        await notifyOwner(`Follow-up for you: ${row.label ?? "contact"} (${openEst})`, `<p style="font-family:Arial,sans-serif"><b>${escH(row.label ?? "A contact")}</b> was on a caller's list but already has ${escH(openEst)}. It's off the caller's list and back to you as a follow-up.</p>`);
      } else if (open && row.result === "out_of_area" && row.zip) {
        out++;
        await db.from("team_events").insert({ person: row.person, kind: "note", body: `${row.label ?? "Contact"}: removed from your list, outside the service area (ZIP ${row.zip}${row.miles != null ? `, ${row.miles} mi` : ""})` });
      }
    }
    return json({ ok: true, found, out_of_area: out, owner_followup: moved });
  }

  if (A === "assignment_for" || A === "assign" || A === "assign_people") {
    if (!(await secretOk())) return json({ error: "unauthorized" }, 401);
    if (A === "assign_people") {
      const { data } = await db.from("team_people").select("id,name,role").eq("active", true).eq("is_manager", false).order("name");
      return json({ people: data ?? [] });
    }
    const crm_type = str(body.crm_type, 10);
    const crm_id = Number(body.crm_id);
    if (!["customer", "lead"].includes(crm_type) || !(crm_id > 0)) return json({ error: "bad target" }, 400);
    if (A === "assignment_for") {
      const { data: a } = await db.from("team_assignments").select("*").eq("crm_type", crm_type).eq("crm_id", crm_id).maybeSingle();
      if (!a || !a.person) return json({ assignment: null });
      const { data: p } = await db.from("team_people").select("name").eq("id", a.person).maybeSingle();
      return json({ assignment: { id: a.id, person: a.person, personName: p?.name ?? a.person, action: a.action, goal: a.goal, talk: a.talk ?? null, status: a.result, result: a.result, note: a.note, updatedAt: a.updated_at, zip: a.zip ?? null, miles: a.miles ?? null, serviceArea: a.service_area ?? null } });
    }
    const person = typeof body.person === "string" && body.person ? str(body.person, 40) : null;
    const patch: Record<string, unknown> = { crm_type, crm_id, person, updated_at: new Date().toISOString(), assigned_at: new Date().toISOString() };
    if (typeof body.what === "string" && body.what.trim()) patch.action = str(body.what, 500);
    if (typeof body.label === "string" && body.label.trim()) patch.label = str(body.label, 200);
    if (typeof body.phone === "string" && body.phone.trim()) patch.phone = str(body.phone, 40);
    const z = await zipMiles(body.zip);
    if (z) {
      if (person && !z.inArea) return json({ error: `Not assigned. ${outOfAreaMsg(z)}` }, 400);
      patch.zip = z.zip;
      patch.zip_checked_at = new Date().toISOString();
    }
    const { error } = await db.from("team_assignments").upsert(patch, { onConflict: "crm_type,crm_id" });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // CRM server (shared secret): one active minute for a team member using the CRM.
  if (A === "activity") {
    if (!(await secretOk())) return json({ error: "unauthorized" }, 401);
    const p = await personByEmail(body.email);
    if (!p || p.is_manager) return json({ found: false });
    await recordActivity(p.id, "crm", str(body.page, 80));
    return json({ ok: true });
  }

  // CRM server (shared secret): AI review of a recorded call, shown in the rep's hub.
  if (A === "callreview") {
    if (!(await secretOk())) return json({ error: "unauthorized" }, 401);
    const email = str(body.email, 320).trim().toLowerCase();
    const { data: people } = await db.from("team_people").select("id,crm_email,alt_emails").eq("active", true);
    const person = (people ?? []).find((p) => (p.crm_email ?? "").toLowerCase() === email || (p.alt_emails ?? []).map((e: string) => e.toLowerCase()).includes(email));
    if (!person) return json({ found: false });
    const arr = (v: unknown) => (Array.isArray(v) ? v.slice(0, 10).map((x) => str(x, 500)) : []);
    const row = {
      person: person.id, call_log_id: Number(body.call_log_id), contact: str(body.contact, 200) || null,
      seconds: Number(body.seconds) || 0, called_at: str(body.called_at, 40) || new Date().toISOString(),
      score: typeof body.score === "number" ? Math.round(body.score) : null, verdict: str(body.verdict, 20) || null,
      outcome: str(body.outcome, 40) || null, summary: str(body.summary, 2000) || null,
      strengths: arr(body.strengths), coaching: arr(body.coaching), flags: arr(body.flags),
    };
    if (!(row.call_log_id > 0)) return json({ error: "bad call" }, 400);
    const { error } = await db.from("team_call_reviews").upsert(row, { onConflict: "call_log_id" });
    if (error) return json({ error: error.message }, 500);
    await db.from("team_events").insert({ person: person.id, kind: "note", body: `Call reviewed: ${row.contact ?? "call"} · ${row.score ?? "–"}/100` });
    return json({ ok: true });
  }

  // Other apps (Abrevo Social dashboard): questions for a team member, by login email.
  if (A === "ask_ext" || A === "questions_ext" || A === "qhelp_ext") {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "ext_secret").maybeSingle();
    const secret = str(body.secret, 200);
    if (!cfg?.v || secret.length !== cfg.v.length || secret !== cfg.v) return json({ error: "unauthorized" }, 401);
    const email = str(body.email, 320).trim().toLowerCase();
    const { data: people } = await db.from("team_people").select("id,crm_email,alt_emails").eq("active", true);
    const person = (people ?? []).find((p) => (p.crm_email ?? "").toLowerCase() === email || (p.alt_emails ?? []).map((e: string) => e.toLowerCase()).includes(email));
    if (!person) return json({ found: false, questions: [] });
    const source = str(body.source, 20) || "abrevo";
    let auto = false;
    if (A === "ask_ext") {
      const text = str(body.text, 2000).trim();
      if (!text) return json({ error: "Write your question first." }, 400);
      try { auto = await askQuestion(person.id, text, str(body.guide, 80000), source); } catch (e) { return json({ error: String((e as Error).message) }, 500); }
    }
    if (A === "qhelp_ext") {
      const id = Number(body.id);
      const helpful = body.helpful === true;
      const { data: q } = await db.from("team_questions").select("*").eq("id", id).eq("person", person.id).maybeSingle();
      if (!q) return json({ error: "not found" }, 404);
      await db.from("team_questions").update(helpful ? { helpful: true, status: "closed" } : { helpful: false, status: "open" }).eq("id", id);
      if (!helpful) { await db.from("team_events").insert({ person: person.id, kind: "note", body: `Still needs help: ${q.body}`.slice(0, 1000) }); await escalateQuestion(person.id, q.body, "abrevo"); }
    }
    const { data: questions } = await db.from("team_questions").select("id,body,answer,answered_by,status,helpful,at,source").eq("person", person.id).order("at", { ascending: false }).limit(30);
    return json({ ok: true, found: true, auto, questions: questions ?? [] });
  }

  // Abrevo Social Dashboard (ext secret): activity minutes and clock emails.
  if (A === "activity_ext" || A === "clock_ext") {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "ext_secret").maybeSingle();
    const secret = str(body.secret, 200);
    if (!cfg?.v || secret.length !== cfg.v.length || secret !== cfg.v) return json({ error: "unauthorized" }, 401);
    const p = await personByEmail(body.email);
    if (!p) return json({ found: false });
    if (A === "activity_ext") { await recordActivity(p.id, "abrevo", str(body.page, 80)); return json({ ok: true }); }
    const kind = str(body.kind, 20);
    // Mirror the Abrevo clock so the browser tracker knows they're on shift.
    if (["clock_in", "break", "back", "clock_out"].includes(kind)) await db.from("team_ext_clock").insert({ person: p.id, kind });
    if (kind === "clock_in") {
      await notifyOwner(`${p.name} clocked in · ${hhmm(Date.now())} · Rosalia & Abrevo`, `<p style="font-family:Arial,sans-serif"><b>${escH(p.name)}</b> clocked in at ${hhmm(Date.now())} (Abrevo Social Dashboard · Rosalia Group &amp; Abrevo). You'll get a work summary when they clock out.</p>`);
    } else if (kind === "clock_out") {
      const evs = (Array.isArray(body.events) ? body.events : []).slice(0, 50).map((e: any) => ({ kind: str(e?.kind, 20), at: str(e?.at, 40) })).filter((e: Ev) => e.at);
      const w = await workSummary(p.id, ["abrevo", "browser"], evs);
      const tasks = (Array.isArray(body.tasks) ? body.tasks : []).slice(0, 30).map((t: any) => `${escH(str(t?.status, 20))}: ${escH(str(t?.title, 120))}`);
      const v = verdict(w.clocked, w.active);
      await notifyOwner(`${p.name} clocked out · Rosalia & Abrevo · ${hrs(w.clocked)} h clocked · ${hrs(w.active)} h active · ${v.label}`,
        summaryHtml(p.name, "Abrevo Social Dashboard · Rosalia Group & Abrevo", w, [["Tasks updated today", tasks.length ? tasks.join("<br>") : "None"]],
          "Social work on Facebook and Instagram shows up only when the tracker extension is running."));
    }
    return json({ ok: true });
  }

  // Abrevo / Rosalia app (shared ext secret): the Rosalia & Abrevo chat channel.
  // Team side by login email; owner side (operator) sees every Rosalia thread.
  if (A.startsWith("chat_ext_")) {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "ext_secret").maybeSingle();
    const secret = str(body.secret, 200);
    if (!cfg?.v || secret.length !== cfg.v.length || secret !== cfg.v) return json({ error: "unauthorized" }, 401);
    const now = new Date().toISOString();
    if (A === "chat_ext_board" || A === "chat_ext_reply" || A === "chat_ext_seen") {
      const { data: people } = await db.from("team_people").select("id,name,role").eq("active", true).eq("is_manager", false).order("name");
      const ids = (people ?? []).map((p) => p.id);
      if (A === "chat_ext_reply") {
        const person = str(body.person, 40), text = str(body.text, 2000).trim();
        if (!ids.includes(person) || !text) return json({ error: "Write a message first." }, 400);
        await db.from("team_messages").insert({ person, from_manager: true, sender_name: str(body.sender_name, 80) || "Ana", body: text, channel: "rosalia" });
        await db.from("team_messages").update({ read_at: now }).eq("person", person).eq("from_manager", false).eq("channel", "rosalia").is("read_at", null);
      }
      if (A === "chat_ext_seen") {
        await db.from("team_messages").update({ read_at: now }).eq("person", str(body.person, 40)).eq("from_manager", false).eq("channel", "rosalia").is("read_at", null);
      }
      const { data: messages } = await db.from("team_messages").select("*").in("person", ids).eq("channel", "rosalia").order("at", { ascending: false }).limit(600);
      return json({ ok: true, people: people ?? [], messages: (messages ?? []).reverse() });
    }
    const email = str(body.email, 320).trim().toLowerCase();
    const { data: people } = await db.from("team_people").select("id,name,crm_email,alt_emails").eq("active", true);
    const person = (people ?? []).find((p) => (p.crm_email ?? "").toLowerCase() === email || (p.alt_emails ?? []).map((e: string) => e.toLowerCase()).includes(email));
    if (!person) return json({ found: false, messages: [] });
    if (A === "chat_ext_send") {
      const text = str(body.text, 2000).trim();
      if (!text) return json({ error: "Write a message first." }, 400);
      await db.from("team_messages").insert({ person: person.id, from_manager: false, sender_name: person.name, body: text, channel: "rosalia" });
    }
    if (A === "chat_ext_read") {
      await db.from("team_messages").update({ read_at: now }).eq("person", person.id).eq("from_manager", true).eq("channel", "rosalia").is("read_at", null);
    }
    const { data: messages } = await db.from("team_messages").select("*").eq("person", person.id).eq("channel", "rosalia").order("at", { ascending: false }).limit(100);
    return json({ ok: true, found: true, messages: (messages ?? []).reverse() });
  }

  // CRM single sign-on: the CRM server (shared secret) asks for a short-lived
  // session for the signed-in CRM user, so the hub opens inside the CRM.
  if (A === "sso") {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
    const secret = str(body.secret, 200);
    if (!cfg?.v || secret.length !== cfg.v.length || secret !== cfg.v) return json({ error: "unauthorized" }, 401);
    const email = str(body.email, 320).trim().toLowerCase();
    if (!email) return json({ error: "email required" }, 400);
    const { data: people } = await db.from("team_people").select("id,crm_email,alt_emails,active").eq("active", true);
    const person = (people ?? []).find((p) => (p.crm_email ?? "").toLowerCase() === email || (p.alt_emails ?? []).map((e: string) => e.toLowerCase()).includes(email));
    if (!person) return json({ found: false });
    const token = "s." + [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await db.from("team_sessions").insert({
      token_hash: await sha256(token),
      person: person.id,
      readonly: body.readonly === true,
      expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    });
    return json({ found: true, key: token });
  }

  // Ask Jhon: the reviewer's private request page (token from the email link, no login).
  if (A === "vr_get" || A === "vr_confirm" || A === "vr_comment") {
    const token = str(body.token, 200);
    if (token.length < 32) return json({ error: "This link isn't valid anymore. Each new email about a request has a new link: open the latest one." }, 401);
    const { data: r } = await db.from("visit_requests").select("*").eq("token_hash", await sha256(token)).maybeSingle();
    if (!r) return json({ error: "This link isn't valid anymore. Each new email about a request has a new link: open the latest one." }, 401);
    const reviewer = REVIEWERS[r.route_to] ?? "Team";
    const { data: caller } = await db.from("team_people").select("name").eq("id", r.person).maybeSingle();
    const callerName = String(caller?.name ?? "The caller").split(" ")[0];
    const now = new Date().toISOString();
    if (A === "vr_confirm" || A === "vr_comment") {
      if (r.status === "cancelled") return json({ error: `${callerName} cancelled this request.` }, 400);
      const text = str(body.text, 2000).trim();
      if (A === "vr_confirm") {
        if (r.status === "confirmed") return json({ error: `Already confirmed: ${r.confirmed_label}.` }, 400);
        const slot = (r.times ?? [])[Number(body.slot)];
        if (!slot) return json({ error: "Pick one of the times." }, 400);
        await db.from("visit_requests").update({ status: "confirmed", confirmed_date: slot.date, confirmed_hour: slot.hour, confirmed_label: slot.label, updated_at: now }).eq("id", r.id);
        await db.from("visit_request_messages").insert({ request_id: r.id, who: r.route_to, name: reviewer, body: `Confirmed ${slot.label}.${text ? " " + text : ""}` });
        await db.from("team_events").insert({ person: r.person, kind: "note", body: `${reviewer} confirmed ${r.label ?? "the visit"}: ${slot.label}. Call the client to confirm, then mark Visit booked.` });
      } else {
        if (!text) return json({ error: "Write your question or the times that work." }, 400);
        await db.from("visit_request_messages").insert({ request_id: r.id, who: r.route_to, name: reviewer, body: text });
        if (r.status !== "confirmed") await db.from("visit_requests").update({ status: "answered", updated_at: now }).eq("id", r.id);
        await db.from("team_events").insert({ person: r.person, kind: "note", body: `${reviewer} replied about ${r.label ?? "your visit request"}: ${text}`.slice(0, 1000) });
      }
    }
    const { data: fresh } = await db.from("visit_requests").select("id,route_to,kind,label,phone,zip,miles,system,system_age,scope,address,times,caller_note,status,confirmed_label,created_at").eq("id", r.id).single();
    const { data: msgs } = await db.from("visit_request_messages").select("who,name,body,at").eq("request_id", r.id).order("at");
    return json({ ok: true, request: { ...fresh, reviewer, caller: callerName }, messages: msgs ?? [] });
  }

  const key = str(body.key, 200);
  if (!key.includes(".")) return json({ error: "This link is missing its access key. Use the exact link the team sent you." }, 401);
  let readonly = false;
  let me: Record<string, any> | null = null;
  if (key.startsWith("s.")) {
    const { data: sess } = await db.from("team_sessions").select("*").eq("token_hash", await sha256(key)).maybeSingle();
    if (sess && new Date(sess.expires_at).getTime() > Date.now()) {
      readonly = sess.readonly;
      ({ data: me } = await db.from("team_people").select("*").eq("id", sess.person).eq("active", true).maybeSingle());
    }
    if (!me) return json({ error: "Your session ended. Reopen the Team Hub from the CRM menu." }, 401);
  } else {
    ({ data: me } = await db.from("team_people").select("*").eq("token_hash", await sha256(key)).eq("active", true).maybeSingle());
  }
  if (!me) return json({ error: "This access key isn't valid. Ask the team for your link." }, 401);

  const action = str(body.action, 40);
  if (readonly && !["me", "board", "video", "crmstats", "member_view", "chat_poll", "chat_board"].includes(action)) {
    return json({ error: "Preview is read-only." }, 403);
  }

  // ── Team member actions ──
  if (action === "me") {
    if (!readonly) await topUp(me.id);
    return json({ me: { id: me.id, name: me.name, role: me.role, manager: me.is_manager, readonly }, today: today(), ...(await weekOf(me.id)) });
  }

  if (action === "ping") {
    if (!me.is_manager) await recordActivity(me.id, "hub", str(body.page, 80));
    return json({ ok: true });
  }

  if (action === "event") {
    const kind = str(body.kind, 20);
    if (!["clock_in", "clock_out", "break", "back", "note"].includes(kind)) return json({ error: "bad kind" }, 400);
    await db.from("team_events").insert({ person: me.id, kind, body: str(body.body, 1000) || null });
    if ((kind === "clock_in" || kind === "clock_out") && !me.is_manager) {
      try { await mechanicalClockEmail(me, kind); } catch (e) { console.error("clock email", e); }
    }
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  if (action === "task") {
    const id = Number(body.id);
    const status = str(body.status, 10);
    if (!["todo", "doing", "done", "blocked"].includes(status)) return json({ error: "bad status" }, 400);
    const { data: t } = await db.from("team_tasks").select("*").eq("id", id).eq("person", me.id).maybeSingle();
    if (!t) return json({ error: "task not found" }, 404);
    const patch: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
    if (status === "doing" && !t.started_at) patch.started_at = new Date().toISOString();
    if (status === "done") patch.done_at = new Date().toISOString();
    if (status !== "done") patch.done_at = null;
    if (typeof body.note === "string") patch.note = str(body.note, 2000);
    await db.from("team_tasks").update(patch).eq("id", id);
    await db.from("team_events").insert({ person: me.id, kind: "task", task_id: id, body: `${status}: ${t.title}${patch.note ? ` — ${patch.note}` : ""}`.slice(0, 1000) });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  if (action === "report") {
    const kind = str(body.kind, 5);
    if (!["eod", "eow"].includes(kind)) return json({ error: "bad kind" }, 400);
    const data = body.data && typeof body.data === "object" ? body.data : {};
    const day = /^\d{4}-\d{2}-\d{2}$/.test(str(body.day, 10)) ? str(body.day, 10) : today();
    const { error } = await db.from("team_reports").upsert(
      { person: me.id, kind, day, data, submitted_at: new Date().toISOString() },
      { onConflict: "person,kind,day" },
    );
    if (error) return json({ error: error.message }, 500);
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `Submitted ${kind.toUpperCase()} report for ${day}` });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // Ideas to improve how we work (anyone, any time).
  if (action === "idea") {
    const text = str(body.text, 2000).trim();
    if (!text) return json({ error: "Write your idea first." }, 400);
    await db.from("team_ideas").insert({ person: me.id, body: text });
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `Shared an idea: ${text}`.slice(0, 1000) });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // A question for the team. Answered automatically when the tutorials clearly
  // cover it; otherwise (or if the person says it didn't help) it waits for the team.
  if (action === "ask") {
    const text = str(body.text, 2000).trim();
    if (!text) return json({ error: "Write your question first." }, 400);
    let auto = false;
    try { auto = await askQuestion(me.id, text, str(body.guide, 80000), "hub"); } catch (e) { return json({ error: String((e as Error).message) }, 500); }
    return json({ ok: true, auto, ...(await weekOf(me.id)) });
  }

  // Chat with the team (owner/manager).
  if (action === "chat_send") {
    const text = str(body.text, 2000).trim();
    if (!text) return json({ error: "Write a message first." }, 400);
    await db.from("team_messages").insert({ person: me.id, from_manager: false, sender_name: me.name, body: text, channel: chan(body.channel) });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }
  if (action === "chat_read") {
    await db.from("team_messages").update({ read_at: new Date().toISOString() }).eq("person", me.id).eq("from_manager", true).eq("channel", chan(body.channel)).is("read_at", null);
    return json({ ok: true });
  }
  if (action === "chat_poll") {
    const { data: messages } = await db.from("team_messages").select("*").eq("person", me.id).order("at", { ascending: false }).limit(100);
    return json({ ok: true, messages: (messages ?? []).reverse() });
  }

  if (action === "qhelp") {
    const id = Number(body.id);
    const helpful = body.helpful === true;
    const { data: q } = await db.from("team_questions").select("*").eq("id", id).eq("person", me.id).maybeSingle();
    if (!q) return json({ error: "not found" }, 404);
    await db.from("team_questions").update(helpful ? { helpful: true, status: "closed" } : { helpful: false, status: "open" }).eq("id", id);
    if (!helpful) { await db.from("team_events").insert({ person: me.id, kind: "note", body: `Still needs help: ${q.body}`.slice(0, 1000) }); await escalateQuestion(me.id, q.body, "hub"); }
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // Ask Jhon: send a visit request (lead card + scope + 3 client times) to the team.
  if (action === "visit_request") {
    const id = Number(body.assignment_id);
    const { data: a } = await db.from("team_assignments").select("*").eq("id", id).eq("person", me.id).not("released_at", "is", null).maybeSingle();
    if (!a) return json({ error: "Not your contact." }, 404);
    if (a.result === "dnc") return json({ error: "This contact is marked do not contact." }, 400);
    const { data: openReq } = await db.from("visit_requests").select("id,status").eq("assignment_id", id).in("status", ["waiting", "answered", "confirmed"]).limit(1).maybeSingle();
    if (openReq) return json({ error: openReq.status === "confirmed" ? "A time is already confirmed for this contact." : "You already asked the team about this contact. Reply in the request below." }, 400);
    const kindV = body.kind === "service" ? "service" : "install";
    const route = kindV === "service" ? "ana" : "jhon";
    const z = await zipMiles(body.zip);
    if (!z) return json({ error: "Ask the client for their 5-digit ZIP code first." }, 400);
    if (!z.inArea) return json({ error: `${outOfAreaMsg(z)} Don't book. Mark Not interested and write "out of area".` }, 400);
    const scope = str(body.scope, 2000).trim(), address = str(body.address, 300).trim();
    if (scope.length < 10) return json({ error: "Write what they need or what's wrong, so the team knows the scope." }, 400);
    if (address.length < 8) return json({ error: "Write the full address of the visit." }, 400);
    const tv = checkTimes(body.times);
    if (tv.error) return json({ error: tv.error }, 400);
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const row = {
      assignment_id: id, person: me.id, route_to: route, kind: kindV, label: a.label, phone: a.phone, email: a.email, crm_type: a.crm_type, crm_id: a.crm_id,
      zip: z.zip, miles: z.miles, system: str(body.system, 200) || null, system_age: str(body.age, 100) || null, scope, address,
      times: tv.times, caller_note: str(body.note, 500).trim() || null, token_hash: await sha256(token),
    };
    const { data: created, error } = await db.from("visit_requests").insert(row).select("id").single();
    if (error || !created) return json({ error: error?.message ?? "could not save" }, 500);
    const first = String(me.name ?? "").split(" ")[0];
    await db.from("visit_request_messages").insert({ request_id: created.id, who: "caller", name: first, body: `Sent 3 times: ${tv.times!.map((x) => x.label).join(" · ")}.${row.caller_note ? " " + row.caller_note : ""}` });
    if (!a.zip) await db.from("team_assignments").update({ zip: z.zip, zip_checked_at: new Date().toISOString() }).eq("id", id);
    const sent = await emailReviewer(route, `Visit request: ${a.label ?? "client"} · ${kindV === "service" ? "service call" : "install estimate"} · from ${first}`,
      requestCardHtml(row, REVIEW_PAGE + token, `<b>${escH(first)}</b> asks you to confirm a visit time before she confirms with the client. Pick one of the 3 times, or reply with a question or other times.`));
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `Asked ${REVIEWERS[route]} for a visit time: ${a.label ?? "contact"}${sent ? "" : " (email not sent, the team will see it on the board)"}` });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }
  if (action === "visit_reply" || action === "visit_cancel") {
    const rid = Number(body.request_id);
    const { data: r } = await db.from("visit_requests").select("*").eq("id", rid).eq("person", me.id).maybeSingle();
    if (!r) return json({ error: "not found" }, 404);
    if (r.status === "cancelled") return json({ error: "This request was cancelled." }, 400);
    const first = String(me.name ?? "").split(" ")[0];
    if (action === "visit_cancel") {
      await db.from("visit_requests").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", rid);
      await db.from("visit_request_messages").insert({ request_id: rid, who: "caller", name: first, body: `Cancelled: ${str(body.text, 500).trim() || "no longer needed"}` });
    } else {
      const text = str(body.text, 2000).trim();
      if (!text) return json({ error: "Write your reply first." }, 400);
      await db.from("visit_request_messages").insert({ request_id: rid, who: "caller", name: first, body: text });
      if (r.status !== "confirmed") await db.from("visit_requests").update({ status: "waiting", updated_at: new Date().toISOString() }).eq("id", rid);
    }
    // The reviewer gets a fresh private link with each email (only its hash is stored).
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await db.from("visit_requests").update({ token_hash: await sha256(token) }).eq("id", rid);
    await emailReviewer(r.route_to, `${action === "visit_cancel" ? "Cancelled" : "Reply"}: visit request for ${r.label ?? "client"} · from ${first}`,
      requestCardHtml(r, REVIEW_PAGE + token, action === "visit_cancel" ? `<b>${escH(first)}</b> cancelled this request.` : `<b>${escH(first)}</b> replied: ${escH(str(body.text, 2000))}`));
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // Record what happened with an assigned contact.
  if (action === "assignresult") {
    const id = Number(body.id);
    const result = str(body.result, 20);
    const ok = ["todo", "researched", "no_answer", "voicemail", "conversation", "follow_up", "visit_booked", "closed", "not_interested", "dnc", "bad_number"];
    if (!ok.includes(result)) return json({ error: "bad result" }, 400);
    const { data: a } = await db.from("team_assignments").select("*").eq("id", id).eq("person", me.id).not("released_at", "is", null).maybeSingle();
    if (!a) return json({ error: "Not your contact." }, 404);
    const patch: Record<string, unknown> = { result, updated_at: new Date().toISOString(), worked_at: result === "todo" ? null : new Date().toISOString() };
    if (typeof body.note === "string") patch.note = str(body.note, 1000) || null;
    let bookReq: Record<string, any> | null = null;
    if (result === "visit_booked" && !/rosalia/i.test(String(me.role ?? ""))) {
      const { data: ok } = await db.from("visit_requests").select("*").eq("assignment_id", id).eq("status", "confirmed").order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (!ok) return json({ error: "Not booked yet. Every visit needs the team's OK first: press \"Ask Jhon for a time\" on this contact, send the client's 3 times, and book once a time is confirmed." }, 400);
      if (!String(patch.note ?? "").includes(ok.confirmed_label)) patch.note = `Visit ${ok.confirmed_label}${patch.note ? " · " + patch.note : ""}`.slice(0, 1000);
      bookReq = ok;
    }
    if (result === "visit_booked") {
      const noteZip = String(patch.note ?? "").match(/(?:^|\D)(0[78]\d{3})(?!\d)/)?.[1];
      const z = await zipMiles(noteZip ?? a.zip);
      if (z && !z.inArea) return json({ error: `Don't book this visit. ${outOfAreaMsg(z)} Mark Not interested and write "out of area" in the note.` }, 400);
    }
    await db.from("team_assignments").update(patch).eq("id", id);
    // Booked on a team-confirmed time: put it on the CRM calendar for everyone (Jhon, sales@,
    // the client's confirmation text and invite). Once per request.
    let book_status: string | undefined;
    if (bookReq && !bookReq.crm_appointment_id) {
      const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
      try {
        const r = await fetch("https://mechanicalenterprise.com/api/team-hub/book-visit", {
          method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
          body: JSON.stringify({ ...bookReq, token_hash: undefined, request_id: bookReq.id, reviewer: REVIEWERS[bookReq.route_to], caller: String(me.name ?? "").split(" ")[0] }),
        });
        const out = await r.json().catch(() => ({}));
        if (r.ok && out.appointmentId) {
          await db.from("visit_requests").update({ crm_appointment_id: out.appointmentId, updated_at: new Date().toISOString() }).eq("id", bookReq.id);
          book_status = `On the CRM calendar for ${bookReq.confirmed_label}.${out.smsSent ? " The client got the confirmation text." : ""}`;
        } else book_status = "Saved, but the CRM calendar didn't update. The team has been told.";
      } catch { book_status = "Saved, but the CRM calendar didn't update. The team has been told."; }
      if (book_status.startsWith("Saved, but")) await notifyOwner(`Calendar not updated: ${a.label ?? "visit"} ${bookReq.confirmed_label}`, `<p style="font-family:Arial,sans-serif">${escH(me.name)} booked <b>${escH(a.label ?? "a visit")}</b> for <b>${escH(bookReq.confirmed_label)}</b> (confirmed by ${escH(REVIEWERS[bookReq.route_to])}), but the CRM calendar entry failed. Please add it by hand. Address: ${escH(bookReq.address)}. Phone: ${escH(bookReq.phone ?? "")}.</p>`);
    }
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `${a.label ?? "Contact"}: ${result.replace("_", " ")}${patch.note ? ` — ${patch.note}` : ""}`.slice(0, 1000) });
    // Optional follow-up email: written and sent by the CRM (sales@, owner's signature, logged on the contact).
    let email_status: string | undefined;
    if (body.send_email === true && ["customer", "lead"].includes(a.crm_type) && a.email) {
      const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
      try {
        const r = await fetch("https://mechanicalenterprise.com/api/team-hub/followup-email", {
          method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
          body: JSON.stringify({ crm_type: a.crm_type, crm_id: a.crm_id, result, note: patch.note ?? a.note ?? "", rep: me.name, name: a.label, company: a.company, email: a.email }),
        });
        const out = await r.json().catch(() => ({}));
        if (r.ok && out.sent) {
          email_status = "Follow-up email sent.";
          await db.from("team_events").insert({ person: me.id, kind: "note", body: `Emailed (auto) ${a.label ?? a.email}: ${out.subject ?? ""}`.slice(0, 1000) });
        } else email_status = out.skipped ?? `Email not sent: ${out.error ?? "try again later"}`;
      } catch { email_status = "Email not sent: try again later."; }
    }
    await topUp(me.id);
    if (book_status) email_status = email_status ? `${book_status} ${email_status}` : book_status;
    return json({ ok: true, email_status, ...(await weekOf(me.id)) });
  }

  // Record a social follow (marketing follow list).
  if (action === "followresult") {
    const id = Number(body.id);
    const status = str(body.status, 20);
    if (!FOLLOW_STATUSES.includes(status)) return json({ error: "bad status" }, 400);
    const { data: f } = await db.from("team_follows").select("*").eq("id", id).eq("person", me.id).maybeSingle();
    if (!f) return json({ error: "Not your contact." }, 404);
    if (f.status === "skip" && status !== "skip") return json({ error: "This contact is marked do not contact." }, 400);
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status, updated_at: now };
    if ((status === "followed" || status === "liked" || status === "lead") && !f.followed_at) patch.followed_at = now;
    if (status === "liked") patch.liked_at = now;
    if (status === "todo") { patch.followed_at = null; patch.liked_at = null; }
    if (typeof body.note === "string") patch.note = str(body.note, 1000) || null;
    await db.from("team_follows").update(patch).eq("id", id);
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `${f.organization ?? "Contact"}${f.contact ? ` (${f.contact})` : ""}: ${status.replace("_", " ")}${patch.note ? ` — ${patch.note}` : ""}`.slice(0, 1000) });
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // Knowledge checks: graded here so the key never reaches the browser.
  if (action === "quiz") {
    const id = str(body.quiz, 20);
    const key = QUIZ_KEYS[id];
    const ans = Array.isArray(body.answers) ? body.answers.map((a) => Number(a)) : [];
    if (!key || ans.length !== key.length) return json({ error: "Answer every question first." }, 400);
    const correct = key.map((k, i) => k === ans[i]);
    const score = correct.filter(Boolean).length;
    await db.from("team_quiz").insert({ person: me.id, quiz: id, score, total: key.length, answers: ans });
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `HVAC knowledge check: ${score}/${key.length}` });
    return json({ ok: true, score, total: key.length, correct, ...(await weekOf(me.id)) });
  }

  // Browser phone for Rosalia callers: token from the Abrevo app (holds the Telnyx key).
  if (action === "call_token") {
    if (me.id !== "jassenia") return json({ error: "Calling isn't set up for you yet." }, 403);
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "ext_secret").maybeSingle();
    try {
      const r = await fetch("https://app.abrevo.co/.netlify/functions/telnyx-token", {
        method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
        body: JSON.stringify({ person: me.id }),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok || !out.token) return json({ error: "The phone line isn't available right now. Try again in a minute." }, 502);
      return json({ ok: true, token: out.token, callerNumber: out.callerNumber ?? null });
    } catch { return json({ error: "The phone line isn't available right now. Try again in a minute." }, 502); }
  }

  // Email an assigned contact from inquiries@rosaliagroup.com (sent by the Abrevo app).
  if (action === "send_email") {
    if (me.id !== "jassenia") return json({ error: "Email isn't set up for you yet." }, 403);
    const id = Number(body.id);
    const subject = str(body.subject, 200).trim(), text = str(body.text, 8000).trim();
    if (!subject || !text) return json({ error: "Write a subject and a message first." }, 400);
    const { data: a } = await db.from("team_assignments").select("*").eq("id", id).eq("person", me.id).not("released_at", "is", null).maybeSingle();
    if (!a) return json({ error: "Not your contact." }, 404);
    if (!a.email) return json({ error: "This contact has no email address." }, 400);
    if (a.result === "dnc") return json({ error: "This contact is marked do not contact." }, 400);
    const { count: sent } = await db.from("team_events").select("id", { count: "exact", head: true }).eq("person", me.id).like("body", "Emailed %").gte("at", nyDayStart().toISOString());
    if ((sent ?? 0) >= 40) return json({ error: "You've reached today's limit of 40 emails. Keep calling, and send the rest tomorrow." }, 429);
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "ext_secret").maybeSingle();
    try {
      const r = await fetch("https://app.abrevo.co/.netlify/functions/hub-email", {
        method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
        body: JSON.stringify({ person: me.id, to: a.email, subject, text, senderName: String(me.name ?? "").split(" ")[0] }),
      });
      if (!r.ok) return json({ error: "The email didn't send. Try again in a minute." }, 502);
    } catch { return json({ error: "The email didn't send. Try again in a minute." }, 502); }
    await db.from("team_events").insert({ person: me.id, kind: "note", body: `Emailed ${a.label ?? a.email}: ${subject}`.slice(0, 1000) });
    const stamp = `Emailed ${today()}: ${subject}`;
    await db.from("team_assignments").update({ note: (a.note ? `${a.note} · ${stamp}` : stamp).slice(0, 1000), updated_at: new Date().toISOString() }).eq("id", id);
    return json({ ok: true, ...(await weekOf(me.id)) });
  }

  // Practice call with an AI prospect (the CRM server holds the AI key).
  if (action === "roleplay") {
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
    const finish = body.finish === true;
    try {
      const r = await fetch("https://mechanicalenterprise.com/api/team-hub/roleplay", {
        method: "POST", headers: { "Content-Type": "application/json", "x-hub-secret": cfg?.v ?? "" },
        body: JSON.stringify({ name: me.name, scenario: str(body.scenario, 10), history: Array.isArray(body.history) ? body.history.slice(-40) : [], finish }),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) return json({ error: "The practice call isn't available right now. Try again in a minute." }, 502);
      if (finish && out.scorecard) {
        await db.from("team_events").insert({ person: me.id, kind: "note", body: `Role-play finished: ${out.scorecard.total}/60${out.scorecard.booked ? " (booked)" : ""}` });
      }
      return json(out);
    } catch {
      return json({ error: "The practice call isn't available right now. Try again in a minute." }, 502);
    }
  }

  // Today's CRM activity counts (calls, conversations, texts, visits) for the EOD report.
  if (action === "crmstats") {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(str(body.day, 10)) ? str(body.day, 10) : today();
    let who = me;
    if (me.is_manager && typeof body.person === "string") {
      const { data: p } = await db.from("team_people").select("*").eq("id", str(body.person, 40)).maybeSingle();
      if (p) who = p;
    }
    if (!who.crm_email) return json({ found: false });
    const { data: cfg } = await db.from("team_config").select("v").eq("k", "crm_stats_secret").maybeSingle();
    try {
      const r = await fetch(`https://mechanicalenterprise.com/api/team-hub/stats?email=${encodeURIComponent(who.crm_email)}&date=${day}`, {
        headers: { "x-hub-secret": cfg?.v ?? "" },
      });
      if (!r.ok) return json({ found: false, status: r.status });
      return json(await r.json());
    } catch {
      return json({ found: false });
    }
  }

  // Private how-to videos: short-lived signed link, only for people with a valid key.
  if (action === "video") {
    const id = str(body.id, 40);
    if (!/^[a-z0-9-]+$/.test(id)) return json({ error: "bad id" }, 400);
    const { data, error } = await db.storage.from("team-videos").createSignedUrl(`${id}.mp4`, 60 * 60 * 4);
    if (error || !data) return json({ error: "Video not ready yet." }, 404);
    const poster = await db.storage.from("team-videos").createSignedUrl(`${id}.jpg`, 60 * 60 * 4);
    return json({ url: data.signedUrl, poster: poster.data?.signedUrl ?? null });
  }

  // ── Manager actions ──
  if (!me.is_manager) return json({ error: "not allowed" }, 403);

  if (action === "board") {
    const { data: people } = await db.from("team_people").select("id,name,role").eq("active", true).eq("is_manager", false).order("name");
    const ids = (people ?? []).map((p) => p.id);
    const { data: tasks } = await db.from("team_tasks").select("*").in("person", ids).order("day").order("ord");
    const { data: events } = await db.from("team_events").select("*").in("person", ids).order("at", { ascending: false }).limit(200);
    const { data: reports } = await db.from("team_reports").select("*").in("person", ids).order("submitted_at", { ascending: false });
    const { data: ideas } = await db.from("team_ideas").select("*").in("person", ids).order("at", { ascending: false });
    const { data: ratings } = await db.from("team_ratings").select("*").in("person", ids).order("at", { ascending: false });
    const { data: quiz } = await db.from("team_quiz").select("person,quiz,score,total,at").in("person", ids).order("at", { ascending: false });
    const { data: assignments } = await db.from("team_assignments").select("person,result,worked_at,segment").in("person", ids).limit(10000);
    const { data: goals } = await db.from("team_goals").select("*").in("person", ids);
    const { data: questions } = await db.from("team_questions").select("*").in("person", ids).order("at", { ascending: false }).limit(200);
    const { data: callReviews } = await db.from("team_call_reviews").select("*").in("person", ids).order("called_at", { ascending: false }).limit(300);
    const { data: messages } = await db.from("team_messages").select("*").in("person", ids).order("at", { ascending: false }).limit(600);
    return json({ today: today(), people: people ?? [], tasks: tasks ?? [], events: events ?? [], reports: reports ?? [], ideas: ideas ?? [], ratings: ratings ?? [], quiz: quiz ?? [], assignments: assignments ?? [], goals: goals ?? [], questions: questions ?? [], callReviews: callReviews ?? [], messages: (messages ?? []).reverse() });
  }

  if (action === "chat_reply") {
    const person = str(body.person, 40);
    const text = str(body.text, 2000).trim();
    if (!person || !text) return json({ error: "Write a message first." }, 400);
    await db.from("team_messages").insert({ person, from_manager: true, sender_name: me.name, body: text, channel: chan(body.channel) });
    await db.from("team_messages").update({ read_at: new Date().toISOString() }).eq("person", person).eq("from_manager", false).eq("channel", chan(body.channel)).is("read_at", null);
    return json({ ok: true });
  }
  if (action === "chat_board") {
    const { data: people } = await db.from("team_people").select("id").eq("active", true).eq("is_manager", false);
    const { data: messages } = await db.from("team_messages").select("*").in("person", (people ?? []).map((p) => p.id)).order("at", { ascending: false }).limit(600);
    return json({ ok: true, messages: (messages ?? []).reverse() });
  }
  if (action === "chat_seen") {
    const person = str(body.person, 40);
    await db.from("team_messages").update({ read_at: new Date().toISOString() }).eq("person", person).eq("from_manager", false).eq("channel", chan(body.channel)).is("read_at", null);
    return json({ ok: true });
  }

  if (action === "qreply") {
    const id = Number(body.id);
    const text = str(body.text, 2000).trim();
    if (!text) return json({ error: "Write an answer first." }, 400);
    await db.from("team_questions").update({ answer: text, answered_by: me.name, status: "answered", helpful: null, answered_at: new Date().toISOString() }).eq("id", id);
    return json({ ok: true });
  }

  if (action === "feedback") {
    const id = Number(body.id);
    const text = str(body.text, 4000);
    await db.from("team_reports").update({ feedback: text || null, feedback_by: me.name, feedback_at: text ? new Date().toISOString() : null }).eq("id", id);
    return json({ ok: true });
  }

  if (action === "bulkassign") {
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 2000) : [];
    const clean = rows.map((r: any) => ({
      person: str(r.person, 40) || null, crm_type: str(r.crm_type, 10), crm_id: Number(r.crm_id),
      label: str(r.label, 200) || null, company: str(r.company, 200) || null, phone: str(r.phone, 40) || null,
      email: str(r.email, 200) || null, segment: str(r.segment, 40) || null, action: str(r.action, 500) || null,
      goal: str(r.goal, 300) || null, priority: Number(r.priority) || 3, released_at: null,
      zip: String(r.zip ?? "").match(/\d{5}/)?.[0] ?? null,
    })).filter((r: any) => ["customer", "lead"].includes(r.crm_type) && r.crm_id > 0);
    const { error } = await db.from("team_assignments").upsert(clean, { onConflict: "crm_type,crm_id", ignoreDuplicates: true });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, count: clean.length });
  }

  if (action === "settalk") {
    const items = Array.isArray(body.items) ? body.items.slice(0, 1000) : [];
    let n = 0;
    for (const it of items as any[]) {
      const crm_type = str(it.crm_type, 10), crm_id = Number(it.crm_id), talk = str(it.talk, 2000);
      if (!["customer", "lead"].includes(crm_type) || !(crm_id > 0)) continue;
      await db.from("team_assignments").update({ talk }).eq("crm_type", crm_type).eq("crm_id", crm_id);
      n++;
    }
    return json({ ok: true, count: n });
  }

  // See one team member's hub exactly as they do (read-only on the page).
  if (action === "member_view") {
    const { data: p } = await db.from("team_people").select("id,name,role,is_manager").eq("id", str(body.person, 40)).eq("active", true).maybeSingle();
    if (!p) return json({ error: "not found" }, 404);
    return json({ me: { id: p.id, name: p.name, role: p.role, manager: false, readonly: true }, today: today(), ...(await weekOf(p.id)) });
  }

  if (action === "setgoal") {
    const person = str(body.person, 40);
    const week_start = str(body.week_start, 10);
    const metric = str(body.metric, 30);
    const target = Number(body.target);
    if (!person || !/^\d{4}-\d{2}-\d{2}$/.test(week_start) || !metric || !(target >= 0)) return json({ error: "bad goal" }, 400);
    await db.from("team_goals").upsert({ person, week_start, metric, label: str(body.label, 100) || metric, target }, { onConflict: "person,week_start,metric" });
    return json({ ok: true });
  }

  if (action === "rate") {
    const person = str(body.person, 40);
    const rating = Number(body.rating);
    if (!person || !(rating >= 1 && rating <= 5)) return json({ error: "Pick a rating from 1 to 5." }, 400);
    await db.from("team_ratings").insert({ person, rating: Math.round(rating), comment: str(body.comment, 2000) || null, by_name: me.name });
    return json({ ok: true });
  }

  if (action === "ideareply") {
    const id = Number(body.id);
    const text = str(body.text, 2000);
    await db.from("team_ideas").update({ reply: text || null, reply_at: text ? new Date().toISOString() : null }).eq("id", id);
    return json({ ok: true });
  }

  if (action === "addtask") {
    const person = str(body.person, 40);
    const day = str(body.day, 10);
    const title = str(body.title, 200);
    if (!person || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !title) return json({ error: "person, day and title are required" }, 400);
    await db.from("team_tasks").insert({ person, day, ord: 99, title, detail: str(body.detail, 2000) || null });
    return json({ ok: true });
  }

  if (action === "upload_video") {
    const id = str(body.id, 40);
    const ext = str(body.ext, 4) === "jpg" ? "jpg" : "mp4";
    if (!/^[a-z0-9-]+$/.test(id) || typeof body.b64 !== "string") return json({ error: "bad input" }, 400);
    const bytes = Uint8Array.from(atob(body.b64), (c) => c.charCodeAt(0));
    const { error } = await db.storage.from("team-videos").upload(`${id}.${ext}`, bytes, {
      contentType: ext === "jpg" ? "image/jpeg" : "video/mp4",
      upsert: true,
    });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, size: bytes.length });
  }

  return json({ error: "unknown action" }, 400);
});
