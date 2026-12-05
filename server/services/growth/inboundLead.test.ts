import { describe, expect, it, vi } from "vitest";
vi.mock("../../db", () => ({ getDb: vi.fn(async () => null) }));
import { splitName, toUsE164, LATE_ENROLL_MEDIUMS } from "./inboundLead";

describe("inbound lead helpers", () => {
  it("normalizes US phones", () => {
    expect(toUsE164("(201) 555-1234")).toBe("+12015551234");
    expect(toUsE164("1-201-555-1234")).toBe("+12015551234");
    expect(toUsE164("555-1234")).toBeNull();
  });
  it("splits names", () => {
    expect(splitName("Philip B.")).toEqual({ firstName: "Philip", lastName: "B." });
    expect(splitName("")).toEqual({ firstName: null, lastName: null });
  });
  it("only comment and Thumbtack leads enroll late", () => {
    expect(LATE_ENROLL_MEDIUMS.has("thumbtack_direct")).toBe(true);
    expect(LATE_ENROLL_MEDIUMS.has("social_comment")).toBe(true);
    expect(LATE_ENROLL_MEDIUMS.has("missed_call")).toBe(false);
  });
});
