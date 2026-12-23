import { describe, expect, it } from "vitest";
import {
  classifyReply, dailyIntroLimit, devSendingHour, followUpBody, introBody, introSubject, introsThisHour, stepDueAt,
} from "../../shared/developerOutreach";
import { importDeveloperContacts, runDeveloperHour, type DevRow, type DevStore } from "./developerOutreach";

// Mon Jan 4, 2027 10:30 AM ET = 15:30 UTC
const MON_1030 = new Date("2027-01-04T15:30:00Z");

describe("developer outreach rules", () => {
  it("sends only weekdays 9–16 ET from :20", () => {
    expect(devSendingHour(MON_1030)).toBe("2027-01-04T10");
    expect(devSendingHour(new Date("2027-01-04T15:10:00Z"))).toBeNull(); // 10:10 — service campaign's slot
    expect(devSendingHour(new Date("2027-01-04T22:30:00Z"))).toBeNull(); // 5:30 PM
    expect(devSendingHour(new Date("2027-01-02T15:30:00Z"))).toBeNull(); // Saturday
  });

  it("ramps 20/day for the first week, then 40", () => {
    expect(dailyIntroLimit(MON_1030, null, {})).toBe(20);
    expect(dailyIntroLimit(MON_1030, new Date("2027-01-04T14:00:00Z"), {})).toBe(20);
    expect(dailyIntroLimit(new Date("2027-01-12T15:30:00Z"), new Date("2027-01-04T14:00:00Z"), {})).toBe(40);
    expect(dailyIntroLimit(MON_1030, null, { DEVELOPER_OUTREACH_DAILY_LIMIT: "5" })).toBe(5);
  });

  it("spreads intros over the remaining hours", () => {
    expect(introsThisHour(20, 0, new Date("2027-01-04T14:30:00Z"))).toBe(3); // 9 AM, 8 hours left
    expect(introsThisHour(20, 18, new Date("2027-01-04T21:30:00Z"))).toBe(2); // 4 PM, last hour
    expect(introsThisHour(20, 20, MON_1030)).toBe(0);
  });

  it("schedules day 5 and day 12", () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    expect(stepDueAt(intro, 2)?.toISOString()).toBe("2026-12-13T15:00:00.000Z");
    expect(stepDueAt(intro, 3)?.toISOString()).toBe("2026-12-20T15:00:00.000Z");
    expect(stepDueAt(intro, 4)).toBeNull();
  });

  it("emails carry the address, opt-out and the M/WBE certification", () => {
    const c = { name: "Jason Bogart", company: "Accordia", kind: "dev" as const };
    for (const body of [introBody(c), followUpBody(c, 2), followUpBody(c, 3)]) {
      expect(body).toContain("61 1/2 Merchant St, Newark, NJ 07105");
      expect(body).toMatch(/no further emails/);
      expect(body.startsWith("Hi Jason,")).toBe(true);
    }
    expect(followUpBody(c, 3)).toMatch(/last email/);
    expect(introBody(c)).toMatch(/certified minority- and woman-owned \(M\/WBE\)/);
    expect(followUpBody(c, 3)).toMatch(/certified M\/WBE/);
    expect(introSubject({ kind: "project", project: "Iberia (450-466 Market St, Newark)" })).toBe("HVAC for Iberia (450-466 Market St, Newark)");
    expect(introBody({ ...c, kind: "project", project: "Iberia" })).toMatch(/Iberia is moving forward/);
  });
});

describe("reply classification", () => {
  const base = { from: "Jose Cordova <jose.cordova@casarealproperty.com>", contactEmail: "jose.cordova@casarealproperty.com", now: MON_1030 };
  it("finds a new address (Jose Cordova, Dec 11)", () => {
    const r = classifyReply({ ...base, subject: "Re: HVAC partner", body: "Hi Ana,\nPlease use my new email address jose.cordova@ecpropertiesholdings.com going forward.\nThanks\n\nOn Tue, Dec 8, 2026 Ana wrote:\n> Hello" });
    expect(r).toEqual({ kind: "new_email", email: "jose.cordova@ecpropertiesholdings.com" });
  });
  it("someone left the firm and names a colleague", () => {
    const r = classifyReply({ ...base, subject: "Re: HVAC", body: "Marsha is no longer with Post Polak. She can be reached at marshamoore@tisslaw.com." });
    expect(r).toEqual({ kind: "new_email", email: "marshamoore@tisslaw.com" });
  });
  it("out-of-office naming a colleague is NOT a new address", () => {
    const r = classifyReply({ ...base, subject: "Automatic reply: HVAC partner", autoSubmitted: true,
      body: "I am out of the office until January 6. For urgent matters please contact bob@casarealproperty.com." });
    expect(r.kind).toBe("out_of_office");
    if (r.kind === "out_of_office") expect(r.resumeAt.toISOString().slice(0, 10)).toBe("2027-01-06");
  });
  it("opt-out", () => {
    expect(classifyReply({ ...base, subject: "Re: HVAC", body: "Please remove me from your list." }).kind).toBe("opt_out");
  });
  it("a normal reply stops the sequence", () => {
    expect(classifyReply({ ...base, subject: "Re: HVAC", body: "Sure, send the capability statement. We have a project in Kearny." }).kind).toBe("reply");
  });
  it("ignores addresses only found in the quoted original", () => {
    const r = classifyReply({ ...base, subject: "Re: HVAC", body: "Please contact our PM.\n\nOn Mon, Dec 7 wrote:\n> sales@mechanicalenterprise.com" });
    expect(r.kind).toBe("reply");
  });
});

// ---------------------------------------------------------------------------
// Orchestration with in-memory fakes (nothing is sent anywhere)
// ---------------------------------------------------------------------------
function fakeStore(rows: DevRow[], service = { emails: new Set<string>(), companies: new Set<string>() }) {
  const events: Array<{ email: string; kind: string; detail: string }> = [];
  const claims = new Set<string>();
  const suppressed = new Set<string>();
  const alerts: string[] = [];
  const moved: string[] = [];
  let nextId = 1000;
  const store: DevStore = {
    async safetyPaused() { return false; },
    async tellOwnerBlocked() {},
    async claim(k) { if (claims.has(k)) return false; claims.add(k); return true; },
    async saveRun() {},
    async startedAt() { return null; },
    async needThread() { return rows.filter(r => ["active", "paused"].includes(r.state) && !r.threadId); },
    async sweepRows() { return rows.filter(r => r.threadId && ["active", "paused"].includes(r.state)); },
    async queued(limit) {
      const order = ["urgent", "4-county", "nearby"];
      return rows.filter(r => r.state === "queued").sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority) || a.id - b.id).slice(0, limit);
    },
    async introsSentOn() { return events.filter(e => e.kind === "intro").length; },
    async companiesTouchedOn() { return new Set(); },
    async serviceCampaign() { return service; },
    async engagedCompanies() { return new Set(rows.filter(r => ["replied", "opted_out"].includes(r.state)).map(r => r.company.toLowerCase())); },
    async byEmail(e) { return rows.find(r => r.email === e.toLowerCase()) ?? null; },
    async update(id, patch) { Object.assign(rows.find(r => r.id === id)!, patch); },
    async insert(r) {
      if (rows.some(x => x.email === r.email)) return false;
      rows.push({ id: nextId++, title: "", county: null, priority: "nearby", kind: "dev", project: null, greeting: null, introSubject: null,
        state: "queued", step: 0, threadId: null, introAt: null, lastSentAt: null, nextDueAt: null, pausedUntil: null,
        lastInboundAt: null, lastCheckedAt: null, leadId: null, contactId: null, note: null, ...r } as DevRow);
      return true;
    },
    async event(row, kind, detail, email) { events.push({ email: email ?? row?.email ?? "", kind, detail }); },
    async isSuppressed(e) { return suppressed.has(e); },
    async suppress(e) { suppressed.add(e); },
    async ensureCrm() { return { contactId: 1, leadId: 1 }; },
    async logOutbound() {},
    async logInbound() {},
    async alertReply(row, what) { alerts.push(`${row.email}: ${what}`); },
    async moveContact(row, e) { moved.push(`${row.email}->${e}`); },
    async dayEvents() { return {}; },
    async counts() { return {}; },
    async sendReport() { return true; },
  };
  return { store, events, alerts, moved, suppressed };
}

type Msg = { id: string; from: string; subject: string; sent: boolean; autoSubmitted: boolean; messageIdHeader: string | null; internalDate: number; text: string };
function fakeMailbox(threads: Record<string, Msg[]>, opts: { sentThisHour?: number; alreadySent?: string[] } = {}) {
  const sends: Array<{ to: string; subject: string; body: string; threadId?: string | null }> = [];
  let n = 0;
  const mb: any = {
    async verifyIdentity() { return "sales@mechanicalenterprise.com"; },
    async outreachSentSince() { return (opts.sentThisHour ?? 0) + sends.length; },
    async hasSent(e: string) { return (opts.alreadySent ?? []).includes(e); },
    async hasInboundFrom() { return false; },
    async threadMessages(id: string) { return threads[id] ?? []; },
    async findSentThread(email: string) { return threads[`t-${email}`] ? { threadId: `t-${email}`, subject: "HVAC partner for your upcoming New Jersey projects" } : null; },
    async send(i: any) { sends.push(i); n++; return { id: `m${n}`, threadId: i.threadId ?? `new-${n}` }; },
  };
  return { mb, sends };
}
const row = (over: Partial<DevRow>): DevRow => ({
  id: 1, email: "a@x.com", name: "Pat Lee", title: "Principal", company: "X Dev", county: "Essex", priority: "4-county",
  kind: "dev", project: null, greeting: null, introSubject: null, state: "queued", step: 0, threadId: null, introAt: null,
  lastSentAt: null, nextDueAt: null, pausedUntil: null, lastInboundAt: null, lastCheckedAt: null, leadId: null, contactId: null, note: null,
  ...over,
});
const ours = (id: string, t: number): Msg => ({ id, from: "sales@mechanicalenterprise.com", subject: "HVAC partner for your upcoming New Jersey projects", sent: true, autoSubmitted: false, messageIdHeader: `<${id}@mail>`, internalDate: t, text: "Hello" });
const ON = { DEVELOPER_OUTREACH_ENABLED: "true" };

describe("runDeveloperHour", () => {
  it("does nothing unless enabled", async () => {
    const { store } = fakeStore([row({})]);
    const { mb, sends } = fakeMailbox({});
    const r = await runDeveloperHour(store, async () => mb, MON_1030, {});
    expect(r.skipped).toBe("disabled");
    expect(sends).toHaveLength(0);
  });

  it("carry-over contact: finds the Chrome thread and sends the last touch in it", async () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    const rows = [row({ email: "jb@accordia.com", state: "active", step: 2, introAt: intro, lastSentAt: intro,
      introSubject: "HVAC partner for your upcoming", nextDueAt: stepDueAt(intro, 3) })];
    const { store, events } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ "t-jb@accordia.com": [ours("i1", intro.getTime()), ours("f1", intro.getTime() + 9 * 86_400_000)] });
    const r = await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(r.threadsFound).toBe(1);
    expect(r.followUps).toBe(1);
    expect(sends[0]).toMatchObject({ to: "jb@accordia.com", threadId: "t-jb@accordia.com", subject: "Re: HVAC partner for your upcoming New Jersey projects" });
    expect(sends[0].body).toMatch(/last email/);
    expect(rows[0].state).toBe("done");
    expect(events.some(e => e.kind === "follow_up")).toBe(true);
  });

  it("a reply stops the sequence and alerts; nothing is sent to that person", async () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    const rows = [row({ email: "bb@tay.com", state: "active", step: 2, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 3) })];
    const { store, alerts } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime()),
      { id: "r1", from: "Bert <bb@tay.com>", subject: "Re: HVAC", sent: false, autoSubmitted: false, messageIdHeader: "<r1@x>", internalDate: intro.getTime() + 86_400_000, text: "Send me your numbers for Culver Ave." }] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(rows[0].state).toBe("replied");
    expect(alerts[0]).toMatch(/replied/);
    expect(sends).toHaveLength(0);
  });

  it("new address: CRM moved, intro queued and sent to the new email", async () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    const rows = [row({ email: "jose@old.com", name: "Jose Cordova", company: "Casa Real", state: "active", step: 2, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 3) })];
    const { store, moved } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime()),
      { id: "r1", from: "jose@old.com", subject: "Re: HVAC", sent: false, autoSubmitted: false, messageIdHeader: "<r1@x>", internalDate: intro.getTime() + 86_400_000, text: "Please use my new email address jose@new.com" }] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(rows[0].state).toBe("moved");
    expect(moved).toEqual(["jose@old.com->jose@new.com"]);
    expect(sends.map(s => s.to)).toContain("jose@new.com");
  });

  it("bounce suppresses the address", async () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    const rows = [row({ email: "aria@gc.com", state: "active", step: 1, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 2) })];
    const { store, suppressed } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime()),
      { id: "b1", from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification (Failure)", sent: false, autoSubmitted: true, messageIdHeader: null, internalDate: intro.getTime() + 60_000, text: "Address not found aria@gc.com 550 blocked" }] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(rows[0].state).toBe("bounced");
    expect(suppressed.has("aria@gc.com")).toBe(true);
    expect(sends).toHaveLength(0);
  });

  it("old out-of-office with a past return date does not pause the follow-up", async () => {
    const intro = new Date("2026-12-08T15:00:00Z");
    const rows = [row({ email: "p@q.com", state: "active", step: 2, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 3) })];
    const { store } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime()),
      { id: "o1", from: "p@q.com", subject: "Automatic reply: HVAC", sent: false, autoSubmitted: true, messageIdHeader: "<o1@x>", internalDate: intro.getTime() + 60_000, text: "I'm out of the office until December 10." }] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(sends).toHaveLength(1);
    expect(rows[0].state).toBe("done");
  });

  it("intros: four-county first, one per company, skip anyone already emailed, respect the hourly ceiling", async () => {
    const rows = [
      row({ id: 1, email: "n1@far.com", company: "Far Co", priority: "nearby" }),
      row({ id: 2, email: "e1@acme.com", company: "Acme LLC", priority: "4-county" }),
      row({ id: 3, email: "e2@acme.com", company: "Acme", priority: "4-county" }),
      row({ id: 4, email: "e3@done.com", company: "Done Co", priority: "4-county" }),
    ];
    const { store } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({}, { alreadySent: ["e3@done.com"] });
    await runDeveloperHour(store, async () => mb, new Date("2027-01-04T14:30:00Z"), ON); // 9:30, 3 intros this hour
    expect(sends.map(s => s.to)).toEqual(["e1@acme.com", "n1@far.com"]);
    expect(rows.find(r => r.id === 3)!.state).toBe("queued"); // same company: waits for another day
    expect(rows.find(r => r.id === 4)!.state).toBe("skipped");
    expect(rows.find(r => r.id === 2)!).toMatchObject({ state: "active", step: 1 });
  });

  it("sends nothing when sales@ already sent 20 this hour", async () => {
    const { store } = fakeStore([row({})]);
    const { mb, sends } = fakeMailbox({}, { sentThisHour: 20 });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(sends).toHaveLength(0);
  });

  it("runs once per hour", async () => {
    const { store } = fakeStore([row({})]);
    const { mb } = fakeMailbox({});
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    const again = await runDeveloperHour(store, async () => mb, new Date(MON_1030.getTime() + 600_000), ON);
    expect(again.skipped).toBe("already_ran");
  });
});

describe("no duplicate emails", () => {
  const intro = new Date("2026-12-08T15:00:00Z");
  it("does not resend a step that is already in the thread", async () => {
    const rows = [row({ email: "x@y.com", state: "active", step: 1, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 2) })];
    const { store } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime()), ours("f1", intro.getTime() + 9 * 86_400_000)] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(sends).toHaveLength(0);
    expect(rows[0]).toMatchObject({ step: 2, state: "active" });
  });
  it("never two emails in one thread within 3 days", async () => {
    const rows = [row({ email: "x@y.com", state: "active", step: 1, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 2) })];
    const { store } = fakeStore(rows);
    const { mb, sends } = fakeMailbox({ t1: [{ ...ours("i1", MON_1030.getTime() - 86_400_000) }] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(sends).toHaveLength(0);
  });
  it("people and companies in the service campaign get nothing from this one", async () => {
    const rows = [
      row({ id: 1, email: "marc@eastman.com", company: "Eastman Companies", state: "active", step: 2, threadId: "t1", introAt: intro, nextDueAt: stepDueAt(intro, 3) }),
      row({ id: 2, email: "new@hanini.com", company: "Hanini Group" }),
      row({ id: 3, email: "ok@fresh.com", company: "Fresh Dev" }),
    ];
    const { store } = fakeStore(rows, { emails: new Set(["marc@eastman.com"]), companies: new Set(["hanini"]) });
    const { mb, sends } = fakeMailbox({ t1: [ours("i1", intro.getTime())] });
    await runDeveloperHour(store, async () => mb, MON_1030, ON);
    expect(sends.map(s => s.to)).toEqual(["ok@fresh.com"]);
    expect(rows[0].state).toBe("skipped");
    expect(rows[1].state).toBe("skipped");
  });
});

describe("import", () => {
  it("adds new contacts and carry-overs, skips invalid and duplicate", async () => {
    const rows: DevRow[] = [];
    const { store } = fakeStore(rows);
    const out = await importDeveloperContacts(store, [
      { email: "A@B.com", name: "A B", company: "B" },
      { email: "a@b.com", name: "A B", company: "B" },
      { email: "bad", name: "X", company: "Y" },
      { email: "c@d.com", name: "C D", company: "D", step: 2, introAt: "2026-12-08T15:00:00Z", introSubject: "HVAC partner for your upcoming New Jersey projects" },
    ]);
    expect(out).toMatchObject({ added: 1, duplicate: 1, invalid: 1, carryOver: 1 });
    expect(rows.find(r => r.email === "c@d.com")).toMatchObject({ state: "active", step: 2 });
  });
});
