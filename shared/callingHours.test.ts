import { describe, it, expect } from "vitest";
import { isWithinCallingHours, nextCallingWindowStart, nextTextingWindowStart } from "./callingHours";

// Window: 8:00–21:00 America/New_York, every day (owner, Dec 8 2026).
// Fixtures are in EST (UTC-5) unless noted.
describe("isWithinCallingHours", () => {
  it("true at 10:00 AM ET on a Wednesday", () => {
    expect(isWithinCallingHours(new Date("2026-01-14T15:00:00Z"))).toBe(true);
  });
  it("true at 8:00 AM ET (window opens)", () => {
    expect(isWithinCallingHours(new Date("2026-01-14T13:00:00Z"))).toBe(true);
  });
  it("false at 7:59 AM ET", () => {
    expect(isWithinCallingHours(new Date("2026-01-14T12:59:00Z"))).toBe(false);
  });
  it("true at 8:30 PM ET", () => {
    expect(isWithinCallingHours(new Date("2026-01-15T01:30:00Z"))).toBe(true);
  });
  it("false at 9:00 PM ET exactly (end is exclusive)", () => {
    expect(isWithinCallingHours(new Date("2026-01-15T02:00:00Z"))).toBe(false);
  });
  it("true at noon on a Sunday", () => {
    expect(isWithinCallingHours(new Date("2026-01-18T17:00:00Z"))).toBe(true);
  });
  it("respects DST (EDT, UTC-4): 8:00 AM EDT is inside", () => {
    expect(isWithinCallingHours(new Date("2026-07-15T12:00:00Z"))).toBe(true);
    expect(isWithinCallingHours(new Date("2026-07-15T11:55:00Z"))).toBe(false);
  });
});

describe("nextCallingWindowStart", () => {
  it("returns the same instant when already inside the window", () => {
    const now = new Date("2026-01-14T15:00:00Z");
    expect(nextCallingWindowStart(now).getTime()).toBe(now.getTime());
  });

  it("holds a 3 AM ET lead to 8:00 AM ET the same morning", () => {
    expect(nextCallingWindowStart(new Date("2026-01-14T08:00:00Z")).toISOString()).toBe("2026-01-14T13:00:00.000Z");
  });

  // Dec 7 2026 bug: evening leads (after midnight UTC) were held to the day after next.
  it("holds a 10:34 PM Saturday lead to 8:00 AM Sunday (not Tuesday)", () => {
    expect(nextCallingWindowStart(new Date("2026-12-06T03:34:00Z")).toISOString()).toBe("2026-12-06T13:00:00.000Z");
  });
  it("holds a 11:59 PM Wednesday lead to 8:00 AM Thursday", () => {
    expect(nextCallingWindowStart(new Date("2026-01-15T04:59:00Z")).toISOString()).toBe("2026-01-15T13:00:00.000Z");
  });
  it("holds a 9:10 PM lead across the spring DST change to 8:00 AM EDT", () => {
    // Sat Mar 7 2026 9:10 PM EST → Sun Mar 8 8:00 AM EDT (12:00 UTC).
    expect(nextCallingWindowStart(new Date("2026-03-08T02:10:00Z")).toISOString()).toBe("2026-03-08T12:00:00.000Z");
  });
  it("texting window uses the same hours", () => {
    expect(nextTextingWindowStart(new Date("2026-12-06T03:34:00Z")).toISOString()).toBe("2026-12-06T13:00:00.000Z");
  });
});
