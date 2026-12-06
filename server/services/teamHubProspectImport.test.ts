import { describe, expect, it } from "vitest";
import { cleanProspect, constructionIntroduction, companyKey } from "./teamHubProspectImport";

const base = {
  name: "Jane Builder", title: "VP Construction", company: "Acme Development",
  email: "jane@acmedev.com", verificationUrl: "https://www.linkedin.com/in/jane",
  evidence: "Apollo.io verified work email for Jane Builder (Newark, New Jersey): jane@acmedev.com",
  audience: "construction",
};

describe("cleanProspect", () => {
  it("accepts a complete NJ construction prospect", () => {
    const r = cleanProspect(base);
    expect("ok" in r && r.ok.audience).toBe("construction");
  });
  it("rejects generic inboxes, public bodies, NY-only rows and bad audience", () => {
    expect(cleanProspect({ ...base, email: "info@acmedev.com", evidence: "x info@acmedev.com" })).toEqual({ reason: "no direct business email" });
    expect("reason" in cleanProspect({ ...base, company: "Newark Board of Education" })).toBe(true);
    expect(cleanProspect({ ...base, evidence: "Apollo verified Jane Builder (New York, New York): jane@acmedev.com" })).toEqual({ reason: "outside NJ" });
    expect(cleanProspect({ ...base, audience: "x" })).toEqual({ reason: "audience must be construction or property" });
    expect(cleanProspect({ ...base, evidence: "no email here" })).toEqual({ reason: "evidence must contain the email" });
  });
  it("normalizes phones", () => {
    const r = cleanProspect({ ...base, phone: "+1 973-555-0100" });
    expect("ok" in r && r.ok.phone).toBe("(973) 555-0100");
  });
});

describe("constructionIntroduction", () => {
  it("uses the first name, never a license number, and keeps the opt-out line", () => {
    const body = constructionIntroduction({ name: "Jane Builder", company: "Acme Development" });
    expect(body.startsWith("Hi Jane,")).toBe(true);
    expect(body).not.toMatch(/19HC|license #/i);
    expect(body).toContain("remove you from our list");
    expect(body).not.toMatch(/New York/);
  });
});

it("companyKey strips suffixes", () => {
  expect(companyKey("The Acme Group, LLC")).toBe(companyKey("acme"));
});
