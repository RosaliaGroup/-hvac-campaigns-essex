import { describe, it, expect } from "vitest";
import { REEL_CALENDAR, socialRuleViolation, reelUrl } from "./instagram";

describe("week of Dec 28 Reels (Tue/Thu/Sat 6:30 PM ET)", () => {
  const due: Record<string, string> = {
    "commercial-bids": "2026-12-29T23:30:00Z",
    "building-in-2027": "2026-12-31T23:30:00Z",
    "furnace-resolution": "2027-01-02T23:30:00Z",
  };
  it("are scheduled once each with clean captions and their own video", () => {
    for (const [slug, at] of Object.entries(due)) {
      const rows = REEL_CALENDAR.filter((r) => r.slug === slug);
      expect(rows.length).toBe(1);
      expect(rows[0].publishAt).toBe(at);
      expect(socialRuleViolation(rows[0].caption)).toBeNull();
      expect(socialRuleViolation(rows[0].facebookCaption ?? "")).toBeNull();
      expect(rows[0].caption).not.toMatch(/📷/); // own job photos, no stock credit
      expect(reelUrl(rows[0])).toBe(`https://mechanicalenterprise.com/reels/${slug}.mp4`);
    }
  });
});
