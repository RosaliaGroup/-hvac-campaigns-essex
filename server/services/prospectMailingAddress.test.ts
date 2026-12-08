import { describe, expect, it } from "vitest";
import { withMailingAddress } from "./prospectCycle";
import { introduction } from "../../shared/prospectWorkflow";

describe("withMailingAddress", () => {
  it("leaves the email unchanged when no address is configured", () => {
    expect(withMailingAddress("Hi Pat,\n\nBody", "")).toBe("Hi Pat,\n\nBody");
    expect(withMailingAddress("Hi Pat,\n\nBody", undefined)).toBe("Hi Pat,\n\nBody");
  });
  it("adds the postal address line once when configured", () => {
    const out = withMailingAddress("Body", "1 Main St, Newark, NJ 07105");
    expect(out).toBe("Body\nMechanical Enterprise LLC · 1 Main St, Newark, NJ 07105");
    expect(withMailingAddress(out, "1 Main St, Newark, NJ 07105")).toBe(out);
  });
});

describe("property-manager introduction", () => {
  it("is New Jersey only", () => {
    const body = introduction({ name: "Pat Doe", company: "Acme", title: "PM" });
    expect(body).not.toMatch(/New York/);
    expect(body).toMatch(/New Jersey/);
  });
});
