import { describe, it, expect } from "vitest";
import { REEL_CALENDAR, socialRuleViolation, reelUrl } from "./instagram";

describe("Dec 22-26 cartoon reels", () => {
  const slugs = ["furnace-life-support-angel", "fox-1-hope", "fox-2-sick-furnace", "fox-3-hot-cold", "fox-4-penguin"];
  it("are scheduled once each, daily, with clean captions", () => {
    for (const s of slugs) {
      const rows = REEL_CALENDAR.filter((r) => r.slug === s);
      expect(rows.length).toBe(1);
      expect(socialRuleViolation(rows[0].caption)).toBeNull();
      expect(socialRuleViolation(rows[0].facebookCaption ?? "")).toBeNull();
      expect(reelUrl(rows[0])).toBe(`https://mechanicalenterprise.com/reels/${s}.mp4`);
    }
  });
});
