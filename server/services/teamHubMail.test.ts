import { describe, it, expect } from "vitest";
import { validate, buildMime } from "./teamHubMail";

describe("teamHubMail", () => {
  it("validates addresses and owner cells", () => {
    expect(validate({ to: "a@b.com", subject: "Hi", body: "x" }).error).toBeUndefined();
    expect(validate({ to: "bad", subject: "Hi", body: "x" }).error).toBeTruthy();
    expect(validate({ to: "a@b.com", subject: "Hi", body: "call (201) 449-6850" }).error).toMatch(/owner cell/);
    expect(validate({ to: ["a@b.com", "c@d.com"], cc: "e@f.com", subject: "s", body: "b" }).cc).toEqual(["e@f.com"]);
  });
  it("builds a From sales@ message with cc", () => {
    const raw = buildMime({ from: "Mechanical Enterprise <sales@mechanicalenterprise.com>", to: ["a@b.com"], cc: ["c@d.com"], subject: "Hello", body: "Body" });
    const txt = Buffer.from(raw, "base64url").toString();
    expect(txt).toContain("From: Mechanical Enterprise <sales@mechanicalenterprise.com>");
    expect(txt).toContain("Cc: c@d.com");
  });
  it("rejects header injection", () => {
    expect(() => buildMime({ from: "x", to: ["a@b.com\r\nBcc: z@z.com"], cc: [], subject: "s", body: "b" })).toThrow();
  });
});
