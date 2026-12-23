import { describe, expect, it } from "vitest";
import { addressKey, bidDatesRequestBody, isGenericBidInvite, matchTeamMember, missingBidDates, parseTriage, replyDraftMime, sourceEmailOf } from "./emailAssistant";

const team = [
  { id: 1, name: "Ana Haynes" },
  { id: 2, name: "Daniel Perez" },
  { id: 3, name: "Jhon Rendon" },
];

describe("parseTriage", () => {
  it("reads a JSON answer wrapped in prose and normalizes it", () => {
    const t = parseTriage(`Here you go:
{"category":"new_bid","summary":"Salt & Straw bid","needs_reply":true,"reply":"Hi Gary, thanks.",
 "tasks":[{"title":"Review drawings for 255 E 77th St","details":"Sheets 49-59","assignee":"Daniel","due_in_days":3,"priority":"high"}],
 "related_opportunity_number":null,
 "new_bid":{"record_type":"commercial","job_address":"255 East 77th St, New York, NY","end_client":"Salt & Straw","bid_due_date":"2026-12-16","project_categories":["restaurant","bogus"]}}`);
    expect(t?.category).toBe("new_bid");
    expect(t?.tasks[0].assignee).toBe("Daniel");
    expect(t?.new_bid?.project_categories).toEqual(["restaurant"]);
    expect(t?.new_bid?.bid_due_date).toBe("2026-12-16");
  });
  it("falls back safely on unknown values", () => {
    const t = parseTriage(`{"category":"whatever","summary":"x","tasks":"nope","new_bid":{"job_address":""}}`);
    expect(t?.category).toBe("other");
    expect(t?.tasks).toEqual([]);
    expect(t?.new_bid).toBeNull();
    expect(t?.needs_reply).toBe(false);
  });
  it("returns null for non-JSON", () => {
    expect(parseTriage("I cannot help with that")).toBeNull();
  });
  it("caps the number of tasks", () => {
    const tasks = Array.from({ length: 9 }, (_, i) => ({ title: `T${i}` }));
    expect(parseTriage(JSON.stringify({ category: "other", tasks }))?.tasks).toEqual([]);
  });
});

describe("matchTeamMember", () => {
  it("matches full names, first names and case", () => {
    expect(matchTeamMember(team, "Daniel Perez")?.id).toBe(2);
    expect(matchTeamMember(team, "daniel")?.id).toBe(2);
    expect(matchTeamMember(team, "Jhon")?.id).toBe(3);
    expect(matchTeamMember(team, "ANA HAYNES")?.id).toBe(1);
  });
  it("returns nothing for unknown people", () => {
    expect(matchTeamMember(team, "Gary Cornyn")).toBeUndefined();
    expect(matchTeamMember(team, null)).toBeUndefined();
  });
});

describe("addressKey", () => {
  it("keys on the house number and street, ignoring direction words", () => {
    expect(addressKey("255 East 77th St, New York, NY")).toEqual({ number: "255", street: "77th" });
    expect(addressKey("42 Crystal Ave, West Orange")).toEqual({ number: "42", street: "crystal" });
  });
  it("needs a house number", () => {
    expect(addressKey("Main Street")).toBeNull();
  });
});

describe("replyDraftMime", () => {
  const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");
  it("threads the reply and includes the signature", () => {
    const mime = decode(replyDraftMime({
      to: "gary@example.com", subject: "Re: Salt & Straw", body: "Hi Gary,\n\nThanks.",
      messageId: "<abc@mail.gmail.com>", references: "<x@y>", signatureHtml: "<b>Ana</b>",
    }));
    expect(mime).toContain("In-Reply-To: <abc@mail.gmail.com>");
    expect(mime).toContain("References: <x@y> <abc@mail.gmail.com>");
    expect(mime).toContain("multipart/alternative");
  });
  it("rejects header injection", () => {
    expect(() => replyDraftMime({ to: "a@b.com", subject: "x\r\nBcc: evil@x.com", body: "", messageId: "<a@b>", references: "", signatureHtml: "" })).toThrow();
    expect(() => replyDraftMime({ to: "not an email", subject: "x", body: "", messageId: "<a@b>", references: "", signatureHtml: "" })).toThrow();
  });
});

describe("loop + routing guards (Ana, Dec 4–5)", () => {
  it("skips our own alerts", async () => {
    const { isOwnSystemEmail } = await import("./emailAssistant");
    expect(isOwnSystemEmail("noreply@mechanicalenterprise.com", "New task: Call PSEG")).toBe(true);
    expect(isOwnSystemEmail("ana@gmail.com", "Fwd: 📵 Missed call — +12015551234")).toBe(true);
    expect(isOwnSystemEmail("gary@atlanticconstruction.com", "Bid invite: 255 E 77th St")).toBe(false);
    expect(isOwnSystemEmail("no-reply@buildingconnected.com", "You're invited to bid")).toBe(false);
  });
  it("never assigns Jhon; falls back to Ana", async () => {
    const { taskAssignee } = await import("./emailAssistant");
    const ana = team[0];
    expect(taskAssignee(team, "Jhon Rendon", ana)).toBe(ana);
    expect(taskAssignee(team, "Daniel", ana)?.name).toBe("Daniel Perez");
    expect(taskAssignee(team, null, ana)).toBe(ana);
  });
  it("parks bad emails fast, outages slowly", async () => {
    const { maxAttempts } = await import("./emailAssistant");
    expect(maxAttempts("AI answer was not valid JSON")).toBe(3);
    expect(maxAttempts("AI: overloaded")).toBe(12);
  });
});

describe("isGenericBidInvite (Ana, Dec 8)", () => {
  it("flags a SmartBidNet bid date reminder", () => {
    expect(isGenericBidInvite({
      sender: "ppac@mdsbuilders.com",
      subject: "BID DATE REMINDER - Dyson - Paramus, NJ",
      body: "View Project | View On Digital Bid Board. If this link does not work, please go to https://securecc.smartbidnet.com/LAXC and enter the access key: e6108c47. Yes, I'll Bid All Codes | No, I Won't Bid this Job. Trade Codes: 15500 15700. We have noticed that you have yet to update your intentions to bid this project. Unsubscribe",
    })).toBe(true);
  });
  it("flags platform senders", () => {
    expect(isGenericBidInvite({ sender: "noreply@buildingconnected.com", subject: "Bid invite", body: "" })).toBe(true);
  });
  it("keeps a personal email from a GC with a Dropbox link", () => {
    expect(isGenericBidInvite({
      sender: "asaf@tayinvestments.com",
      subject: "HVAC for 212-230 Culver Ave – Jersey City",
      body: "Click the link below for your use in constructing your proposal: https://www.dropbox.com/scl/fo/abc Please send us your proposal Best, Asaf",
    })).toBe(false);
  });
});

describe("bid dates request", () => {
  it("lists only the missing dates", () => {
    expect(missingBidDates({ bid_due_date: "2026-12-16", bid_award_date: null }).map(m => m.key))
      .toEqual(["bid_award_date", "project_start_date"]);
    expect(missingBidDates({ bid_due_date: "12/16", bid_award_date: "2027-01-05", project_start_date: "2027-02-01" }).map(m => m.key))
      .toEqual(["bid_due_date"]);
  });
  it("writes a short request naming the job", () => {
    const body = bidDatesRequestBody({ firstName: "Asaf", jobAddress: "212-230 Culver Ave, Jersey City, NJ", missing: missingBidDates({}) });
    expect(body).toContain("Hi Asaf,");
    expect(body).toContain("212-230 Culver Ave");
    expect(body).toContain("- Bid due date\n- Expected bid award date\n- Anticipated project start date");
  });
  it("reads the personal flag and new date fields", () => {
    const t = parseTriage(`{"category":"new_bid","personal":false,"new_bid":{"job_address":"66 Route 17, Paramus, NJ","bid_award_date":"2027-01-10","project_start_date":"bad"}}`);
    expect(t?.personal).toBe(false);
    expect(t?.new_bid?.bid_award_date).toBe("2027-01-10");
    expect(t?.new_bid?.project_start_date).toBe("bad");
    expect(parseTriage(`{"category":"other"}`)?.personal).toBe(true);
  });
});

describe("sourceEmailOf", () => {
  it("reads the source email line the assistant writes", () => {
    expect(sourceEmailOf('Scope...\n\nSource email: "BID DATE REMINDER - Dyson" from ppac@mdsbuilders.com (sales@ inbox).'))
      .toEqual({ subject: "BID DATE REMINDER - Dyson", from: "ppac@mdsbuilders.com" });
    expect(sourceEmailOf("manual bid")).toBeNull();
  });
});

describe("new bid chips", () => {
  it("reads project type, priority and strategic flags, dropping bad values", () => {
    const t = parseTriage(`{"category":"new_bid","new_bid":{"job_address":"212-230 Culver Ave, Jersey City, NJ","opportunity_type":"new_construction","priority_score":7,"strategic_lead":true,"strategic_project":true}}`);
    expect(t?.new_bid?.opportunity_type).toBe("new_construction");
    expect(t?.new_bid?.priority_score).toBe(7);
    expect(t?.new_bid?.strategic_lead).toBe(true);
    const bad = parseTriage(`{"category":"new_bid","new_bid":{"job_address":"1 Main St, Newark","opportunity_type":"mansion","priority_score":8}}`);
    expect(bad?.new_bid?.opportunity_type).toBeNull();
    expect(bad?.new_bid?.priority_score).toBeNull();
  });
});

describe("pending emails (re-read loop, Dec 14-23)", () => {
  it("never forgets a handled email because of its age", async () => {
    const { drizzle } = await import("drizzle-orm/mysql2");
    const { pendingEmailsQuery } = await import("./emailAssistant");
    const { sql: q } = pendingEmailsQuery(drizzle.mock() as never, new Date("2026-12-03T14:00:00Z")).toSQL();
    expect(q).toContain("NOT EXISTS (SELECT 1 FROM emailAssistantItems handled");
    expect(q).toContain("handled.communicationId = `crmCommunications`.`id`");
    expect(q).not.toMatch(/INTERVAL|DATE_SUB/i);
  });
  it("tells an account outage from a bad email", async () => {
    const { isOutOfCredits } = await import("./emailAssistant");
    expect(isOutOfCredits("AI: The AI service is out of credits. Please contact support to top up the account.")).toBe(true);
    expect(isOutOfCredits("AI answer was not valid JSON")).toBe(false);
  });
});
