import { describe, expect, it } from "vitest";
import { parseCallLogBlock, parseJessicaReview, topMistakes, unscorableReason } from "./jessicaReview";
import { reportHtml } from "../server/services/jessicaReview";

const BLOCK = `── Call recap (2026-12-22T15:00:00Z) ──
Caller: Denise Williams

── AI summary ──
Denise asked about replacing her furnace and booked Tuesday.

Duration: 3m 10s
Ended: customer-ended-call
Recording: https://storage.vapi.ai/abc.wav

── Full transcript ──
Jessica: Hi, is this Denise? This is Jessica with Mechanical Enterprise.
Caller: Yes.`;

describe("jessica review", () => {
  it("parses the stored call-log block", () => {
    const b = parseCallLogBlock(BLOCK);
    expect(b.recordingUrl).toBe("https://storage.vapi.ai/abc.wav");
    expect(b.ended).toBe("customer-ended-call");
    expect(b.summary).toMatch(/Denise asked/);
    expect(b.transcript.startsWith("Jessica: Hi")).toBe(true);
  });

  it("skips voicemail, silent and very short calls", () => {
    expect(unscorableReason(120, "Jessica: hi", null)).toBe("no_conversation");
    expect(unscorableReason(120, "Caller: hi", "voicemail")).toBe("voicemail");
    expect(unscorableReason(20, "Caller: hi", "customer-ended-call")).toBe("under_35s");
    expect(unscorableReason(90, "Caller: hi", "customer-ended-call")).toBeNull();
  });

  it("parses and sanitizes the model's JSON", () => {
    const r = parseJessicaReview('Here: {"score": 140, "outcome": "booked", "summary": "ok", "misses": [{"check":"dates","note":"said Thursday the 6th"},{"check":"bogus","note":"x"}], "flags": ["wrong_date","made_up"], "worstMoment": null}');
    expect(r).toMatchObject({ score: 100, outcome: "booked", flags: ["wrong_date"] });
    expect(r!.misses).toHaveLength(1);
    expect(parseJessicaReview("no json")).toBeNull();
  });

  it("lists the most common mistakes", () => {
    const rv = (checks: string[]) => ({ score: 50, outcome: "other" as const, summary: "", flags: [], worstMoment: null,
      misses: checks.map(c => ({ check: c as any, note: "" })) });
    expect(topMistakes([rv(["dates"]), rv(["dates", "names"]), rv(["names"]), rv(["dates"])])[0]).toEqual({ item: "Dates correct", count: 3 });
  });

  it("report puts the worst call first and lists callbacks", () => {
    const at = new Date("2026-12-22T16:00:00Z");
    const html = reportHtml(at, [
      { id: 1, direction: "outbound", phone: "+19735551234", at, duration: 120, recordingUrl: "https://r/1", status: "", reason: null,
        review: { score: 90, outcome: "booked", summary: "Good call", misses: [], flags: [], worstMoment: null } },
      { id: 2, direction: "inbound", phone: "+12015550000", at, duration: 80, recordingUrl: null, status: "", reason: null,
        review: { score: 40, outcome: "callback", summary: "Asked for Ana", misses: [{ check: "names", note: "called him Ana Haynes" }], flags: ["wrong_name", "callback_requested"], worstMoment: "Thanks, Ana Haynes" } },
      { id: 3, direction: "outbound", phone: "+19730000000", at, duration: 10, recordingUrl: null, status: "voicemail", reason: "voicemail", review: null },
    ], null);
    expect(html.indexOf("Asked for Ana")).toBeLessThan(html.indexOf("Good call"));
    expect(html).toMatch(/1 asked for a callback/);
    expect(html).toMatch(/\(201\) 555-0000/);
    expect(html).toMatch(/Not scored/);
  });
});
