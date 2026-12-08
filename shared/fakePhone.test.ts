import { describe, it, expect } from "vitest";
import { isLikelyFakePhone } from "./fakePhone";

describe("isLikelyFakePhone", () => {
  it("flags 555 numbers", () => {
    expect(isLikelyFakePhone("212-555-1212")).toBe(true);
    expect(isLikelyFakePhone("+1 (973) 555-0123")).toBe(true);
  });
  it("flags repeated and sequential digits", () => {
    expect(isLikelyFakePhone("2222222222")).toBe(true);
    expect(isLikelyFakePhone("1234567890")).toBe(true);
    expect(isLikelyFakePhone("973-999-9999")).toBe(true);
  });
  it("flags invalid NANP and wrong length", () => {
    expect(isLikelyFakePhone("123-456-7890")).toBe(true);
    expect(isLikelyFakePhone("973-123-4567")).toBe(true);
    expect(isLikelyFakePhone("97312")).toBe(true);
  });
  it("accepts real-looking numbers", () => {
    expect(isLikelyFakePhone("+18624191763")).toBe(false);
    expect(isLikelyFakePhone("(201) 449-6850")).toBe(false);
    expect(isLikelyFakePhone("551-600-7027")).toBe(false);
  });
  it("treats empty as not fake (no phone is handled elsewhere)", () => {
    expect(isLikelyFakePhone(null)).toBe(false);
    expect(isLikelyFakePhone("")).toBe(false);
  });
});
