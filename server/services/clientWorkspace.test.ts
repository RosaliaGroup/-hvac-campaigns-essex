import { describe, expect, it } from "vitest";
import { cleanBody, propertyMatcher } from "./clientWorkspace";

describe("client workspace matching", () => {
  it("matches a property's emails by its words, case-insensitive", () => {
    const m = propertyMatcher({ matchTerms: ["Waldo", "159 2nd"], name: "Waldo Lofts", address: null });
    expect(m("Re: WALDO Lofts proposal")).toBe(true);
    expect(m("Site visit at 159 2nd St")).toBe(true);
    expect(m("715 N 8th St boiler")).toBe(false);
  });
  it("a property with no words matches nothing (never the whole mailbox)", () => {
    expect(propertyMatcher({ matchTerms: [], name: "X", address: null })("anything")).toBe(false);
  });
  it("drops quoted replies", () => {
    const b = "Spencer will give access at 10.\n\nOn Tue, Dec 1, 2026 at 9:00 AM Ana <sales@x.com> wrote:\n> old text";
    expect(cleanBody(b)).toBe("Spencer will give access at 10.");
  });
});
