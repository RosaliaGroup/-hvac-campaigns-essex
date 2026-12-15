import { describe, expect, it } from "vitest";
import { nyWallClockToDate } from "./teamHubBooking";

describe("nyWallClockToDate", () => {
  it("handles standard time (EST, UTC-5)", () => {
    expect(nyWallClockToDate("2026-12-14", 10).toISOString()).toBe("2026-12-14T15:00:00.000Z");
  });
  it("handles daylight time (EDT, UTC-4)", () => {
    expect(nyWallClockToDate("2027-06-15", 9).toISOString()).toBe("2027-06-15T13:00:00.000Z");
  });
});
