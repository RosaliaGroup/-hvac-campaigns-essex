import { describe, expect, it } from "vitest";
import { needsReply, parseMessageDecision } from "./messageReplier";

const now = Date.parse("2026-11-30T20:00:00Z");
const m = (id: string, fromUs: boolean, minsAgo: number) => ({ id, fromUs, text: "x", at: now - minsAgo * 60_000 });

describe("message auto-replies", () => {
  it("answers when the customer wrote last, inside 24 h", () => {
    expect(needsReply([m("a", false, 5)], new Set(), now)).toBe(true);
    expect(needsReply([m("a", false, 5), m("b", true, 1)], new Set(["b"]), now)).toBe(false);
    expect(needsReply([m("a", false, 60 * 25)], new Set(), now)).toBe(false);
  });

  it("stays out when a person from our side is handling the thread", () => {
    expect(needsReply([m("h", true, 30), m("a", false, 5)], new Set(), now)).toBe(false);
    expect(needsReply([m("bot", true, 30), m("a", false, 5)], new Set(["bot"]), now)).toBe(true);
  });

  it("parses the decision and lead fields", () => {
    const d = parseMessageDecision('{"action":"reply","reply":"Hi!","escalate":false,"lead":{"name":"Pat Doe","phone":"973 555 0100","town":"Montclair","need":"new furnace"}}');
    expect(d).toMatchObject({ action: "reply", reply: "Hi!", lead: { name: "Pat Doe", town: "Montclair" } });
    expect(parseMessageDecision('{"action":"reply","reply":""}')?.action).toBe("skip");
  });
});
