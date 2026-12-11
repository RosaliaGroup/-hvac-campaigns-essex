import { describe, expect, it } from "vitest";
import { extractReplyText, isTrustedTeamReply, phoneFromReplyAddress, textReplyAddress } from "./emailToSms";

describe("email reply → text", () => {
  it("builds and reads the reply address", () => {
    expect(textReplyAddress("+1 (646) 598-7004")).toBe("sales+text-6465987004@mechanicalenterprise.com");
    expect(textReplyAddress("123")).toBeNull();
    expect(phoneFromReplyAddress('Mechanical <sales+text-6465987004@mechanicalenterprise.com>')).toBe("6465987004");
    expect(phoneFromReplyAddress("sales@mechanicalenterprise.com")).toBeNull();
  });

  it("keeps only what was typed", () => {
    const body = [
      "Hi Pat, Monday at 4 works. See you then!",
      "",
      "Ana Rosalia",
      "Mechanical Enterprise",
      "",
      "On Fri, Dec 11, 2026 at 8:21 AM Mechanical Enterprise <noreply@mechanicalenterprise.com>",
      "wrote:",
      "> Needs: Mitsubishi Hyper Heat",
    ].join("\n");
    expect(extractReplyText(body, "Ana Rosalia")).toBe("Hi Pat, Monday at 4 works. See you then!");
    expect(extractReplyText("Got it\n\nOn Fri, Dec 11 X wrote:\n> old")).toBe("Got it");
    expect(extractReplyText("Sounds good\n--\nsig")).toBe("Sounds good");
    expect(extractReplyText("\n> only quote")).toBe("");
  });

  it("only trusts our team", () => {
    expect(isTrustedTeamReply("Ana <sales@mechanicalenterprise.com>", ["SENT"], "")).toBe(true);
    expect(isTrustedTeamReply("Ana <ana@mechanicalenterprise.com>", ["INBOX"], "mx.google.com; dmarc=pass")).toBe(true);
    expect(isTrustedTeamReply("Ana <ana@mechanicalenterprise.com>", ["INBOX"], "dmarc=fail")).toBe(false);
    expect(isTrustedTeamReply("x@gmail.com", ["INBOX"], "dmarc=pass")).toBe(false);
    expect(isTrustedTeamReply("Mechanical Enterprise <noreply@mechanicalenterprise.com>", ["SENT"], "")).toBe(false);
  });
});
