import { describe, expect, it, vi, beforeEach } from "vitest";
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));
import { carrierSaysJunk, isTollFree, parseBlockCommand, screenCall, vapiScreenAssistant, GREETING, isScreeningAdmin } from "./callScreening";
import { screenTexml } from "../integrations/telnyxVoiceRoute";
import { screenedCallReachedAna } from "../integrations/vapiForwardRoute";

describe("call screening", () => {
  beforeEach(() => { delete process.env.CALL_SCREENING; delete process.env.CALL_SCREEN_VIP_NUMBERS; });
  it("blocks toll-free callers", async () => {
    expect(isTollFree("+18889445827")).toBe(true);
    expect(isTollFree("+18624629348")).toBe(false);
    expect((await screenCall({ from: "+18889445827", line: "x" })).decision).toBe("block");
  });
  it("blocks attestation C and spam labels", async () => {
    expect(carrierSaysJunk("C")).toBe(true);
    expect(carrierSaysJunk("TN-Validation-Failed-C")).toBe(true);
    expect(carrierSaysJunk("A")).toBe(false);
    expect(carrierSaysJunk("", "Spam Likely")).toBe(true);
    expect((await screenCall({ from: "+12015551234", line: "x", attestation: "C" })).decision).toBe("block");
  });
  it("screens unknown callers and rings the allowlist", async () => {
    expect((await screenCall({ from: "+12015551234", line: "x" })).decision).toBe("screen");
    process.env.CALL_SCREEN_VIP_NUMBERS = "201-555-1234";
    expect((await screenCall({ from: "+12015551234", line: "x" })).decision).toBe("ring");
  });
  it("kill switch rings everyone", async () => {
    process.env.CALL_SCREENING = "off";
    expect((await screenCall({ from: "+18889445827", line: "x" })).decision).toBe("ring");
  });
  it("parses Ana's BLOCK texts only from her phones", () => {
    expect(parseBlockCommand("BLOCK (862) 462-9348")).toEqual({ action: "block", phone10: "8624629348" });
    expect(parseBlockCommand("unblock +1 862 462 9348")).toEqual({ action: "unblock", phone10: "8624629348" });
    expect(parseBlockCommand("please block me")).toBeNull();
    expect(isScreeningAdmin("+18624239396")).toBe(true);
    expect(isScreeningAdmin("+12015551234")).toBe(false);
  });
  it("speaks the exact greeting and only connects on 1", () => {
    expect(GREETING).toBe("Thanks for calling Mechanical Enterprise. Press 1 to be connected.");
    const x = screenTexml("k");
    expect(x).toContain('numDigits="1"');
    expect(x).toContain(GREETING);
    expect(x).toContain("<Hangup/>");
    const a = vapiScreenAssistant("+18624239396").assistant;
    expect(a.firstMessage).toBe(GREETING);
    expect(a.model.tools[0]).toMatchObject({ type: "transferCall" });
  });
  it("screened calls that never reached Ana are not missed customers", () => {
    expect(screenedCallReachedAna("customer-ended-call")).toBe(false);
    expect(screenedCallReachedAna("silence-timed-out")).toBe(false);
    expect(screenedCallReachedAna("assistant-forwarded-call")).toBe(true);
  });
});
