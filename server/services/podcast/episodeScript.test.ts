import { describe, expect, it } from "vitest";
import { parseScript, scriptViolations } from "./episodeScript";

const lines = Array.from({ length: 12 }, (_, i) => ({ speaker: i % 2 ? "Mike" : "Jessica", text: `Line ${i}` }));

describe("podcast script", () => {
  it("parses JSON wrapped in prose", () => {
    const s = parseScript(`Here you go: ${JSON.stringify({ title: "Heat pumps in Europe", description: "d", sources: [{ title: "x", url: "https://a.com" }, { title: "bad", url: "nope" }], lines })}`);
    expect(s.lines).toHaveLength(12);
    expect(s.sources).toHaveLength(1);
  });
  it("rejects short scripts", () => expect(() => parseScript(JSON.stringify({ title: "t", lines: lines.slice(0, 3) }))).toThrow());
  it("flags forbidden claims", () => {
    expect(scriptViolations([{ speaker: "Mike", text: "We offer 24/7 service." }])).toContain("24/7 or same-day claim");
    expect(scriptViolations([{ speaker: "Mike", text: "Call eight six two, four two three, ninety-three ninety-six." }])).toContain("private phone number");
    expect(scriptViolations([{ speaker: "Mike", text: "Germany sold 300,000 heat pumps; the EU cut its incentive." }])).toEqual([]);
  });
});
