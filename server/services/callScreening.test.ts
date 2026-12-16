import { describe, expect, it, vi, beforeEach } from "vitest";
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));
import { carrierSaysJunk, isTollFree, parseBlockCommand, screenCall, vapiScreenAssistant, greetingFor, screenDigit, isScreeningAdmin } from "./callScreening";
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
  it("asks for a random digit 2-9 and only connects on that digit", () => {
    expect(greetingFor("4")).toBe("Thanks for calling Mechanical Enterprise. Press 4 to be connected.");
    for (let i = 0; i < 200; i++) expect(screenDigit()).toMatch(/^[2-9]$/);
    expect(screenDigit(() => 0)).toBe("2");
    expect(screenDigit(() => 0.9999)).toBe("9");
    const x = screenTexml("k", "7");
    expect(x).toContain('numDigits="1"');
    expect(x).toContain(greetingFor("7"));
    expect(x).toContain("d=7");
    expect(x).toContain("<Hangup/>");
    const v = vapiScreenAssistant("+15555550100", "5").assistant;
    expect(v.firstMessage).toBe(greetingFor("5"));
    expect(v.model.messages[0].content).toContain("keypad digit 5");
    expect(v.model.tools[0]).toMatchObject({ type: "transferCall" });
  });
  it("screened calls that never reached Ana are not missed customers", () => {
    expect(screenedCallReachedAna("customer-ended-call")).toBe(false);
    expect(screenedCallReachedAna("silence-timed-out")).toBe(false);
    expect(screenedCallReachedAna("assistant-forwarded-call")).toBe(true);
  });
});
