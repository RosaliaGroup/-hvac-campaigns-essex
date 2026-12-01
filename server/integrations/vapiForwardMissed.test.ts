import { describe, expect, it } from "vitest";
import { isMissedForwardedCall } from "./vapiForwardRoute";
import { callbackFirstMessage } from "../services/growth/outboundCall";

describe("isMissedForwardedCall", () => {
  it("short call = missed", () => expect(isMissedForwardedCall({ durationSeconds: 18, endedReason: "customer-ended-call" })).toBe(true));
  it("long call = answered", () => expect(isMissedForwardedCall({ durationSeconds: 240, endedReason: "assistant-forwarded-call" })).toBe(false));
  it("forward failed = missed", () => expect(isMissedForwardedCall({ durationSeconds: 90, endedReason: "call.in-progress.error-transfer-failed" })).toBe(true));
  it("uses timestamps when no duration", () =>
    expect(isMissedForwardedCall({ startedAt: "2026-12-01T15:00:00Z", endedAt: "2026-12-01T15:00:20Z" })).toBe(true));
  it("unknown length = not missed", () => expect(isMissedForwardedCall({})).toBe(false));
});

describe("callbackFirstMessage", () => {
  it("missed call", () => expect(callbackFirstMessage({ missedCall: true })).toContain("returning your call"));
  it("form lead with name", () => expect(callbackFirstMessage({ firstName: "Elena", needLabel: "a new system" })).toBe(
    "Hi, is this Elena? This is Jessica from Mechanical Enterprise. You reached out about a new system. Do you have a quick minute?"));
  it("no name", () => expect(callbackFirstMessage({ firstName: "there" })).toMatch(/^Hi there!/));
});
