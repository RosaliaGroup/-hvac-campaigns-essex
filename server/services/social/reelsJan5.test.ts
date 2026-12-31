import { describe, it, expect } from "vitest";
import { REEL_CALENDAR, socialRuleViolation, reelUrl } from "./instagram";

describe("week of Jan 4 Reels (Tue/Thu/Sat 6:30 PM ET)", () => {
  const due: Record<string, string> = {
    "rtu-plan-january": "2027-01-05T23:30:00Z",
    "walls-open-ducts": "2027-01-07T23:30:00Z",
    "dual-fuel": "2027-01-09T23:30:00Z",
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
