import { describe, it, expect } from "vitest";
import { validateInviteInput } from "./teamHubInvite";

describe("validateInviteInput", () => {
  it("accepts a complete sales invite and formats the phone", () => {
    const r = validateInviteInput({ firstName: "Eugene", lastName: "Obi", email: "A@B.com", mobilePhone: "862-555-0107" });
    expect("ok" in r && r.ok).toEqual({ firstName: "Eugene", lastName: "Obi", email: "a@b.com", mobilePhone: "(862) 555-0107" });
  });
  it("rejects missing names, bad email and bad phone", () => {
    expect(validateInviteInput({ lastName: "X", email: "a@b.com", mobilePhone: "8625550107" })).toHaveProperty("error");
    expect(validateInviteInput({ firstName: "A", lastName: "X", email: "nope", mobilePhone: "8625550107" })).toHaveProperty("error");
    expect(validateInviteInput({ firstName: "A", lastName: "X", email: "a@b.com", mobilePhone: "12" })).toHaveProperty("error");
  });
});
