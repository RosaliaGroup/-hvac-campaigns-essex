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
    expect(unsafeReply("PSE&G offers instant rebates on qualifying systems.")).toBeNull();
    expect(unsafeReply("Instant rebates up to $1,050!")).not.toBeNull(); // no amounts (Dec 2 2026) // rebates allowed again (Dec 2 2026)
    expect(unsafeReply("You may get a tax credit!")).not.toBeNull();
    expect(unsafeReply("Rebates up to $16,000!")).not.toBeNull();
    expect(unsafeReply("see https://example.com")).toBe("external link");
  });
});
