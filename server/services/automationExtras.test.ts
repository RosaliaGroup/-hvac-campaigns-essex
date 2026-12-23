import { describe, expect, it } from "vitest";
import { shouldPause } from "./outreachSafety";
import { sourceLabel, summaryHtml } from "./dailyLeadSummary";
import { flagsFor, weekHtml, type WeekPerson } from "./weeklyCallerCheck";
import { keepProject, projectKey } from "./filedProjects";
import { promptBody, withSystemPrompt } from "../integrations/vapiPromptSync";

describe("email safety switch", () => {
  const lim = { minBounces: 5, maxRate: 0.05 };
  it("pauses only when failures are many and a high share", () => {
    expect(shouldPause(4, 10, lim)).toBe(false);
    expect(shouldPause(5, 200, lim)).toBe(false); // 2.5%
    expect(shouldPause(12, 110, lim)).toBe(true); // ~11% — like the Dec 11–17 Mimecast blocks
    expect(shouldPause(6, 0, lim)).toBe(true);
  });
});

describe("daily lead summary", () => {
  it("labels sources", () => {
    expect(sourceLabel({ captureType: "meta_lead_ad" })).toBe("Facebook/Instagram");
    expect(sourceLabel({ captureType: "quick_quote", utmSource: "thumbtack" })).toBe("Thumbtack");
    expect(sourceLabel({ captureType: "quick_quote", gclid: "x" })).toBe("Google");
    expect(sourceLabel({ captureType: "quick_quote", utmMedium: "missed_call" })).toBe("Missed call");
    expect(sourceLabel({ captureType: "qualify_form", channel: "organic" })).toBe("Website (search)");
  });
  it("lists leads Jessica hasn't reached", () => {
    const at = new Date("2026-12-22T15:00:00Z");
    const html = summaryHtml("2026-12-22", [
      { at, name: "Elena G", phone: "201-723-2297", email: "", source: "Facebook/Instagram", detail: "central AC", jessica: "reached" },
      { at, name: "Sam K", phone: "973-555-0101", email: "", source: "Google", detail: "", jessica: "not called" },
    ]);
    expect(html).toMatch(/Not reached yet \(1\)/);
    expect(html).toMatch(/Sam K/);
  });
});

describe("Friday caller check", () => {
  const christine: WeekPerson = { id: "christine", name: "Christine", role: "caller",
    reported: { days: 5, calls: 75, conversations: 39, visits: 3, followups: 0, hours: 6 },
    worked: 41, byResult: { voicemail: 30, no_answer: 2, conversation: 2, follow_up: 2, not_interested: 5 }, byDay: {},
    fastSaves: 0, missingNotes: 0, interest: [] };
  it("flags the Dec 18 pattern (39 reported vs 4 logged, 3 visits vs 0)", () => {
    const f = flagsFor(christine);
    expect(f.some(x => /39 conversations/.test(x))).toBe(true);
    expect(f.some(x => /3 visits/.test(x))).toBe(true);
    expect(f.some(x => /75 calls/.test(x))).toBe(true);
  });
  it("no flags for honest reports", () => {
    expect(flagsFor({ ...christine, reported: { ...christine.reported, calls: 41, conversations: 4, visits: 0 } })).toEqual([]);
  });
  it("renders", () => expect(weekHtml("2026-12-14", "2026-12-18", [christine])).toMatch(/Christine/));
});

describe("filed-project feed", () => {
  const cites = new Set(["https://example.gov/agenda.pdf"]);
  const base = { town: "East Orange", board: "Planning Board", applicant: "390 Prospect LLC", developer: "McCaar Realty LLC",
    address: "390 Prospect St", project: "Four-story mixed-use building, 24 units and ground-floor retail", units: 24, hearingDate: "2026-12-15",
    sourceUrl: "https://example.gov/agenda.pdf" };
  it("keeps 3+ unit and commercial projects with a cited source", () => {
    expect(keepProject(base, cites)?.developer).toBe("McCaar Realty LLC");
  });
  it("drops uncited, attorneys, and 1–2 family homes", () => {
    expect(keepProject({ ...base, sourceUrl: "https://other.com" }, cites)).toBeNull();
    expect(keepProject({ ...base, developer: "Post Polak, Esq." }, cites)).toBeNull();
    expect(keepProject({ ...base, units: 2, project: "Two-family dwelling" }, cites)).toBeNull();
  });
  it("dedupes by town + address", () => {
    expect(projectKey({ town: "East Orange", address: "390 Prospect St." })).toBe(projectKey({ town: "east orange", address: "390 Prospect Street" }));
  });
});

describe("Vapi prompt sync", () => {
  it("takes the prompt after the --- line and swaps only the system message", () => {
    expect(promptBody("# Title\n> notes\n\n---\n\nYou are Jessica.\nMore.")).toBe("You are Jessica.\nMore.");
    const m = withSystemPrompt({ provider: "openai", model: "gpt", messages: [{ role: "system", content: "old" }, { role: "assistant", content: "hi" }], tools: [1] }, "new");
    expect(m).toEqual({ provider: "openai", model: "gpt", messages: [{ role: "system", content: "new" }, { role: "assistant", content: "hi" }], tools: [1] });
    expect(() => withSystemPrompt({ messages: [] }, "x")).toThrow();
  });
});
