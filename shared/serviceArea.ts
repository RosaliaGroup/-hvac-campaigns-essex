/**
 * Service area: New Jersey only, within SERVICE_RADIUS_MILES of the shop (07105 Newark).
 * Owner rule (Dec 11): callers only work leads inside this area. 20 straight-line miles
 * (same as Google Local Services, Nov 3) so far towns like Mahwah (24.6 mi, ~30 by road) are out.
 *
 * The distance table lives in the Team Hub database (Supabase `service_area_zips`);
 * the hub marks each assignment in or out from its ZIP. This file only finds the
 * ZIP in the text the CRM already has (form messages, notes, addresses).
 */
export const SERVICE_RADIUS_MILES = 20;
export const SHOP_ZIP = "07105";

const LABELED = /\b(?:zip[\s_-]*(?:code)?|postal[\s_-]*code)\b["'\s]*[:#=\-?]*\s*["']?(\d{5})(?:-\d{4})?(?!\d)/i;
const STATE_TAGGED = /\b(?:NJ|N\.J\.|New Jersey|NY|N\.Y\.|New York|PA|CT)\.?,?\s+(\d{5})(?:-\d{4})?(?!\d)/i;
// A bare NJ-looking ZIP (07xxx / 08xxx) not inside a longer number or a phone number.
const BARE_NJ = /(?<![\d\-().])(0[78]\d{3})(?![\d\-])/;

/**
 * The ZIP code in a piece of text, or null. Labeled ZIPs ("ZIP: 07039",
 * "zip_code: 07039") and ZIPs after a state ("Newark, NJ 07105") can be any
 * US ZIP; an unlabeled number only counts when it looks like a NJ ZIP.
 */
export function extractZip(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const re of [LABELED, STATE_TAGGED, BARE_NJ]) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

/** First ZIP found across several fields, in order (most reliable first). */
export function firstZip(...texts: Array<string | null | undefined>): string | null {
  for (const t of texts) {
    const z = /^\s*\d{5}(?:-\d{4})?\s*$/.test(t ?? "") ? (t as string).trim().slice(0, 5) : extractZip(t);
    if (z) return z;
  }
  return null;
}
