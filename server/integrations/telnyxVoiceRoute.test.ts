import { describe, expect, it, vi } from "vitest";
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));
import { inboundTexml, isMissedDial, missedTexml, voiceSecretOk } from "./telnyxVoiceRoute";

describe("(551) 600-7027 calls", () => {
  it("needs the secret", () => {
    expect(voiceSecretOk("abc", "abc")).toBe(true);
    expect(voiceSecretOk("abd", "abc")).toBe(false);
    expect(voiceSecretOk("abc", undefined)).toBe(false);
    expect(voiceSecretOk(undefined, "abc")).toBe(false);
  });
  it("rings the owner cell with the caller's ID", () => {
    const x = inboundTexml("+12015551234", "s3cret");
    expect(x).toContain('<Dial timeout="20"');
    expect(x).toContain('callerId="+12015551234"');
    expect(x).toContain("dial-status?k=s3cret");
  });
  it("counts unanswered calls as missed", () => {
    expect(isMissedDial("no-answer", "")).toBe(true);
    expect(isMissedDial("busy", "")).toBe(true);
    expect(isMissedDial("canceled", "")).toBe(true);
    expect(isMissedDial("completed", "2")).toBe(true);
    expect(isMissedDial("completed", "45")).toBe(false);
    expect(isMissedDial("completed", "")).toBe(false);
  });
  it("offers voicemail after a missed call", () => {
    expect(missedTexml("k")).toContain("<Record");
  });
});

describe("voicemail delivery", () => {
  it("asks Telnyx for the recording callback and a transcript", () => {
    const x = missedTexml("k");
    expect(x).toContain('recordingStatusCallback="');
    expect(x).toContain('transcription="true"');
    expect(x).toContain("voicemail-text?k=k");
  });
  it("emails each recording once", async () => {
    const { firstVoicemailReport } = await import("./telnyxVoiceRoute");
    expect(firstVoicemailReport("rec-1")).toBe(true);
    expect(firstVoicemailReport("rec-1")).toBe(false);
  });
});
