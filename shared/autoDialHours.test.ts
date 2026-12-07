import { describe, expect, it } from "vitest";
import { autoDialEasternParts, isWithinAutoDialHours, nextAutoDialWindowStart } from "./autoDialHours";

describe("isWithinAutoDialHours", () => {
  it("is open at 10:00 ET on a Wednesday", () => {
    expect(isWithinAutoDialHours(new Date("2026-01-14T15:00:00Z"))).toBe(true);
  });

  it("is closed at 8:00 ET and at 6:00 ET exactly on a weekday", () => {
    expect(isWithinAutoDialHours(new Date("2026-01-14T13:00:00Z"))).toBe(false);
    // Friday 2026-01-16 18:00 EST = 23:00 UTC. 6:00pm is already outside.
    expect(isWithinAutoDialHours(new Date("2026-01-16T23:00:00Z"))).toBe(false);
    expect(isWithinAutoDialHours(new Date("2026-01-16T22:59:00Z"))).toBe(true);
  });

  it("is open Saturday morning and closed Saturday at 2:00 ET", () => {
    expect(isWithinAutoDialHours(new Date("2026-01-17T14:00:00Z"))).toBe(true); // 9:00 EST
    expect(isWithinAutoDialHours(new Date("2026-01-17T18:00:00Z"))).toBe(true); // 13:00 EST
    expect(isWithinAutoDialHours(new Date("2026-01-17T19:00:00Z"))).toBe(false); // 14:00 EST
  });

  it("is closed all day Sunday", () => {
    expect(isWithinAutoDialHours(new Date("2026-01-18T17:00:00Z"))).toBe(false);
  });

  it("uses Eastern time during daylight saving", () => {
    // Monday 2026-07-06 09:00 EDT = 13:00 UTC. 18:00 EDT = 22:00 UTC.
    expect(isWithinAutoDialHours(new Date("2026-07-06T13:00:00Z"))).toBe(true);
    expect(isWithinAutoDialHours(new Date("2026-07-06T22:00:00Z"))).toBe(false);
  });
});

describe("nextAutoDialWindowStart", () => {
  it("returns the same instant when the window is open", () => {
    const now = new Date("2026-01-14T15:00:00Z");
    expect(nextAutoDialWindowStart(now).getTime()).toBe(now.getTime());
  });

  it("holds until 9:00 ET the same weekday morning", () => {
    const now = new Date("2026-01-14T13:00:00Z");
    const next = nextAutoDialWindowStart(now);
    expect(isWithinAutoDialHours(next)).toBe(true);
    expect(next.getTime()).toBeGreaterThan(now.getTime());
    expect(next.getTime() - now.getTime()).toBeLessThan(2 * 60 * 60 * 1000);
    expect(autoDialEasternParts(next).hour).toBe(9);
  });

  it("holds a Friday after 6:00 ET until Saturday 9:00 ET", () => {
    const now = new Date("2026-01-16T23:30:00Z");
    const next = nextAutoDialWindowStart(now);
    expect(isWithinAutoDialHours(next)).toBe(true);
    expect(autoDialEasternParts(next).weekday).toBe(6);
    expect(autoDialEasternParts(next).hour).toBe(9);
    expect(next.getTime() - now.getTime()).toBeLessThan(20 * 60 * 60 * 1000);
  });

  it("holds a Saturday after 2:00 ET until Monday 9:00 ET", () => {
    const now = new Date("2026-01-17T20:00:00Z");
    const next = nextAutoDialWindowStart(now);
    expect(autoDialEasternParts(next).weekday).toBe(1);
    expect(autoDialEasternParts(next).hour).toBe(9);
    expect(isWithinAutoDialHours(next)).toBe(true);
    expect(next.getTime() - now.getTime()).toBeGreaterThan(24 * 60 * 60 * 1000);
    expect(next.getTime() - now.getTime()).toBeLessThan(72 * 60 * 60 * 1000);
  });

  it("holds Sunday until Monday 9:00 ET", () => {
    const now = new Date("2026-01-18T17:00:00Z");
    const next = nextAutoDialWindowStart(now);
    expect(autoDialEasternParts(next).weekday).toBe(1);
    expect(autoDialEasternParts(next).hour).toBe(9);
    expect(isWithinAutoDialHours(next)).toBe(true);
  });
});
