import { describe, expect, it, vi } from "vitest";
vi.mock("../../db", () => ({ getDb: vi.fn(async () => null) }));
import { estimateDayName, followupText, quietFollowupAction, type ThreadMsg } from "./quietLeadFollowup";

const H = 3600_000;
const t0 = Date.parse("2026-12-04T14:05:43Z"); // Kareem's last text
const kareem: ThreadMsg[] = [
  { direction: "outbound", message: "Hi Kareem, this is Jessica…", sentByName: "Jessica (Growth)", isOptOut: false, createdAt: new Date(t0 - 30 * H) },
  { direction: "inbound", message: "What is this about", sentByName: null, isOptOut: false, createdAt: new Date(t0 - H) },
  { direction: "outbound", message: "Hey Kareem…", sentByName: "Auto-reply (Claude)", isOptOut: false, createdAt: new Date(t0 - H + 30_000) },
  { direction: "inbound", message: "Jersey city", sentByName: null, isOptOut: false, createdAt: new Date(t0) },
  { direction: "outbound", message: "Want to grab a free in-home estimate…", sentByName: "Auto-reply (Claude)", isOptOut: false, createdAt: new Date(t0 + 30_000) },
];

describe("quiet lead follow-up", () => {
  it("waits a day, then texts, then calls on day 3", () => {
    expect(quietFollowupAction(kareem, 0, t0 + 20 * H).action).toBe("none");
    expect(quietFollowupAction(kareem, 0, t0 + 25 * H).action).toBe("text");
    expect(quietFollowupAction(kareem, 1, t0 + 30 * H).action).toBe("none");
    expect(quietFollowupAction(kareem, 1, t0 + 73 * H).action).toBe("call");
    expect(quietFollowupAction(kareem, 2, t0 + 100 * H).action).toBe("none");
  });
  it("stays out when a person on the team texted after them", () => {
    const rows = [...kareem, { direction: "outbound" as const, message: "Hi it's Ana", sentByName: "Ana Haynes", isOptOut: false, createdAt: new Date(t0 + H) }];
    expect(quietFollowupAction(rows, 0, t0 + 30 * H).reason).toBe("team member is handling it");
  });
  it("never texts opted-out, never-replied, or waiting threads", () => {
    expect(quietFollowupAction([{ ...kareem[1], isOptOut: true }, kareem[2]], 0, t0 + 30 * H).action).toBe("none");
    expect(quietFollowupAction([kareem[0]], 0, t0 + 30 * H).action).toBe("none");
    expect(quietFollowupAction(kareem.slice(0, 4), 0, t0 + 30 * H).reason).toBe("waiting on our reply");
    expect(quietFollowupAction(kareem, 0, t0 + 11 * 24 * H).action).toBe("none");
  });
  it("offers a weekday 3 days out", () => {
    expect(estimateDayName(new Date("2026-12-05T14:00:00Z"))).toBe("Tuesday"); // Sat → Tue
    expect(estimateDayName(new Date("2026-12-03T14:00:00Z"))).toBe("Monday"); // Thu → Sun → Mon
    expect(followupText("Kareem Smith", new Date("2026-12-05T14:00:00Z"))).toContain("Hi Kareem, it's Mechanical Enterprise");
  });
});
