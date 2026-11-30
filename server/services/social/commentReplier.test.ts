import { describe, expect, it } from "vitest";
import { parseDecision, unsafeReply } from "./commentReplier";

describe("comment auto-replies", () => {
  it("parses the AI decision", () => {
    expect(parseDecision('{"action":"reply","reply":"Thanks! 😄","lead":false}')).toMatchObject({ action: "reply", reply: "Thanks! 😄", lead: false });
    expect(parseDecision('{"action":"reply","reply":"","lead":true}')?.action).toBe("skip");
    expect(parseDecision("not json")).toBeNull();
  });

  it("blocks replies that break the rules", () => {
    expect(unsafeReply("Book your free estimate at mechanicalenterprise.com/qualify or call (862) 419-1763.")).toBeNull();
    expect(unsafeReply("Call Ana at (862) 423-9396")).toBe("(862) 423-9396");
    expect(unsafeReply("You may qualify for PSE&G rebates!")).not.toBeNull();
    expect(unsafeReply("see https://example.com")).toBe("external link");
  });
});
