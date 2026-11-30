import { describe, expect, it } from "vitest";
import { isOwnNumber, smsNeedsReply, SMS_BOT_NAME } from "./smsAutoReply";

const now = Date.parse("2026-11-30T20:00:00Z");
const row = (direction: "inbound" | "outbound", minsAgo: number, sentByName: string | null = null, isOptOut = false) => ({
  direction, message: "x", sentByName, isOptOut, createdAt: new Date(now - minsAgo * 60_000),
});

describe("text auto-replies", () => {
  it("answers when the customer texted last", () => {
    expect(smsNeedsReply([row("inbound", 1)], now)).toBe(true);
    expect(smsNeedsReply([row("inbound", 5), row("outbound", 1, SMS_BOT_NAME)], now)).toBe(false);
  });
  it("stays out when a person texted recently or the number opted out", () => {
    expect(smsNeedsReply([row("outbound", 60, "Ana"), row("inbound", 1)], now)).toBe(false);
    expect(smsNeedsReply([row("outbound", 60 * 13, "Ana"), row("inbound", 1)], now)).toBe(true);
    expect(smsNeedsReply([row("inbound", 10, null, true), row("inbound", 1)], now)).toBe(false);
  });
  it("never answers our own numbers", () => {
    expect(isOwnNumber("+18624239396")).toBe(true);
    expect(isOwnNumber("+19735550100")).toBe(false);
  });
});
