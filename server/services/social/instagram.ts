/**
 * Instagram lane (Nov 11, 2026 — owner: "yes do it").
 *
 *  1. Cross-post: every scheduled Facebook photo post is also published to
 *     Instagram as a photo post (JPEG via Netlify image CDN, Instagram caption).
 *  2. Reels: REEL_CALENDAR below publishes branded motion-text Reels
 *     (client/public/reels/*.mp4, rendered by scripts/make-reels.py) at set times.
 *
 * Both run inside the existing due-post worker (scheduledPostWorker.ts) and go
 * through publishSocialPost, so every Instagram post is a socialPosts row.
 * Idempotent: a calendar entry or cross-post with an existing row (any status)
 * is never published again — a failed Reel stays failed for review instead of
 * retrying every 5 minutes (a slow Reel could otherwise post twice).
 *
 * Content rules (owner, Nov 1–11): no rebate/incentive/tax-credit/OBR
 * promotion, no 24/7 or same-day, no prices.
 */
import { EXCLUDED_PROGRAM_RE, REBATE_PROMO_RE, REBATE_PROMOTION_ALLOWED } from "../../../shared/excludedPrograms";
import { PHONE_DISPLAY, SMS_DISPLAY } from "../../../shared/business";

const SITE = "https://mechanicalenterprise.com";
const OTHER_RULES_RE = /\b24\s*\/\s*7\b|\b24-7\b|\bsame[-\s]day\b|\$\s?\d/i;

/** Returns the offending phrase when a post breaks the standing content rules, else null. */
export function socialRuleViolation(text: string): string | null {
  // Rebates are allowed again (owner, Dec 2 2026) but never with an amount ("remove amount");
  // tax credits and on-bill repayment stay out.
  if (/\btax credits?\b|\b25C\b|\bon[-\s]?bill\b|\bOBR\b/i.test(text)) return (text.match(/\btax credits?\b|\b25C\b|\bon[-\s]?bill\b|\bOBR\b/i) as RegExpMatchArray)[0];
  if (!REBATE_PROMOTION_ALLOWED) {
    const r = text.match(REBATE_PROMO_RE);
    if (r) return r[0];
  }
  const m = text.match(EXCLUDED_PROGRAM_RE) ?? text.match(OTHER_RULES_RE);
  return m ? m[0] : null;
}

export const IG_HASHTAGS = "#NewJersey #NJHVAC #NorthJersey #EssexCounty #HeatPump #MiniSplit #HVACInstallation #HomeComfort";

export const IG_CTA =
  `Book a free in-home assessment: call ${PHONE_DISPLAY}, text ${SMS_DISPLAY}, or tap the link in our bio.`;

/**
 * Instagram captions can't hold clickable links: drop URLs (and dangling
 * "Learn more:"-style lead-ins), then add the call/text CTA and hashtags.
 */
export function toInstagramCaption(text: string): string {
  let body = text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b(?:learn more|read more|details|book now|visit us|see more)\s*[:\-–—]?\s*$/gim, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!/link in (?:our )?bio/i.test(body)) body += `\n\n${IG_CTA}`;
  if (!/#\w/.test(body)) body += `\n\n${IG_HASHTAGS}`;
  return body.slice(0, 2200); // Instagram caption limit
}

export function isImageUrl(url: string | undefined | null): boolean {
  return !!url && /\.(png|jpe?g|webp)(\?|$)/i.test(url);
}

/* ── Reel calendar ────────────────────────────────────────────────────────── */

export interface ReelEntry {
  slug: string;
  /** ISO time (UTC). Tue/Thu 6:30 PM New York. */
  publishAt: string;
  caption: string;
  /** Video URL when it isn't /reels/<slug>.mp4. */
  videoUrl?: string;
  /** When set, the same video is also posted to the Facebook Page with this text. */
  facebookCaption?: string;
}

/**
 * Equipment photos in the Reels are licensed stock photos of real equipment
 * (scripts/reel-photos/CREDITS.json), not our jobs — the credit line is
 * required by CC BY and keeps that clear.
 */
export const REEL_PHOTO_CREDITS: Record<string, string> = {
  "warm-and-safe": "Gnomedude, Bonnie Bogle, Eric Fischer, Mike On Maui, engelcox (Flickr, CC BY 2.0); Southend-on-Sea Borough Council (public domain)",
  "signs-to-replace": "Gnomedude, Bonnie Bogle, Mike On Maui, engelcox (Flickr, CC BY 2.0)",
  "quote-checklist": "engelcox, Mike On Maui, Bonnie Bogle, Gnomedude (Flickr, CC BY 2.0); Southend-on-Sea Borough Council (public domain)",
  "premium-honestly-priced": "engelcox, Mike On Maui (Flickr, CC BY 2.0); Southend-on-Sea Borough Council (public domain)",
  "window-units": "Eric Fischer, Mike On Maui (Flickr, CC BY 2.0); Southend-on-Sea Borough Council (public domain)",
  "done-right": "Bonnie Bogle, engelcox, Mike On Maui, Gnomedude (Flickr, CC BY 2.0)",
  "oil-to-heat-pump": "Gnomedude, Bonnie Bogle, Mike On Maui (Flickr, CC BY 2.0); Southend-on-Sea Borough Council (public domain)",
};

const reelCaption = (slug: string, body: string) =>
  `${body}\n\n${IG_CTA}\n\n${IG_HASHTAGS}` +
  (REEL_PHOTO_CREDITS[slug] ? `\n\n📷 Equipment photos: ${REEL_PHOTO_CREDITS[slug]}` : "");

/** Facebook version of a Reel (Dec 2026: Reels also go to the Page as videos). Our own job photos need no credit. */
const FB_CTA = `Book a free in-home estimate: ${SITE}/qualify or call ${PHONE_DISPLAY}.`;
const fbReelCaption = (body: string) => `${body}\n\n${FB_CTA}`;

const WS_URL = `${SITE}/safe-and-warm`;
const WS_CREDITS = REEL_PHOTO_CREDITS["warm-and-safe"];
const WS_BODY =
  "Some of our senior neighbors are heading into winter without safe heat. 🔥\n\n" +
  "Warm & Safe is our new community initiative:\n" +
  "• Know a senior (65+) without safe heat? Nominate them for a free in-home heating assessment.\n" +
  "• Your installation helps: for every 20 installations we complete, we install a heating system for a nominated senior, at no cost to them. Our goal is to grow this to 1-for-1.\n\n" +
  "We need your help to make Warm & Safe a success: nominate a senior, share this post, and choose us for your installation.";

/** Warm & Safe launch video (owner, Nov 12 2026: "let's do it, post and run the campaigns"). */
export const WARM_SAFE_LAUNCH: ReelEntry = {
  slug: "warm-and-safe",
  publishAt: "2026-11-12T19:45:00Z",
  videoUrl: `${SITE}/videos/warm-and-safe.mp4`,
  caption:
    `${WS_BODY}\n\nNominate at mechanicalenterprise.com/safe-and-warm, or call (862) 419-1763. Terms on our website.\n\n` +
    `#WarmAndSafe #NewJersey #NJSeniors #EssexCounty #HeatingSafety #CommunityFirst\n\n📷 Equipment photos: ${WS_CREDITS}`,
  facebookCaption:
    `${WS_BODY}\n\nNominate a senior: ${WS_URL}\nCall (862) 419-1763. Terms: ${WS_URL}\n\n📷 Equipment photos: ${WS_CREDITS}`,
};

export const REEL_CALENDAR: ReelEntry[] = [
  WARM_SAFE_LAUNCH,
  {
    slug: "signs-to-replace",
    publishAt: "2026-11-12T23:30:00Z",
    caption: reelCaption("signs-to-replace", 
      "How old is your furnace, really? 🤔\n\n" +
        "1️⃣ Older than 15 years?\n2️⃣ Repairs keep adding up?\n3️⃣ Some rooms never feel right?\n\n" +
        "If you nodded at two of these, it's time to plan a replacement — on your schedule, not in an emergency.",
    ),
  },
  {
    slug: "quote-checklist",
    publishAt: "2026-11-17T23:30:00Z",
    caption: reelCaption("quote-checklist", 
      "Comparing HVAC quotes? Check these 4 before you sign 👇\n\n" +
        "✔ Was your house actually sized — or just the old unit copied?\n✔ Is the exact equipment model listed?\n✔ Is ductwork & line set work spelled out?\n✔ Are the warranty terms in writing?\n\n" +
        "If it's not on paper, it's not in the price. Save this for your next quote.",
    ),
  },
  {
    slug: "premium-honestly-priced",
    publishAt: "2026-11-19T23:30:00Z",
    caption: reelCaption("premium-honestly-priced", 
      "What \"premium\" HVAC actually means:\n\n" +
        "✔ Sized for your house, not a guess\n✔ Clean, careful installation\n✔ Optional 10-year parts & labor coverage\n\n" +
        "Premium HVAC, honestly priced.",
    ),
  },
  {
    slug: "window-units",
    publishAt: "2026-11-24T23:30:00Z",
    caption: reelCaption("window-units", 
      "Still hauling window units up from the basement every year? 🪟\n\n" +
        "One ductless mini-split or heat pump system heats AND cools — quietly, all year, with nothing to carry.",
    ),
  },
  {
    slug: "done-right",
    publishAt: "2026-12-01T23:30:00Z",
    caption: reelCaption("done-right", 
      "Why is one HVAC quote thousands cheaper? Usually it's a smaller job:\n\n" +
        "• Undersized equipment\n• Old ductwork left as-is\n• Shortcuts you can't see\n\n" +
        "We'd rather do it right the first time.",
    ),
  },
  {
    slug: "oil-to-heat-pump",
    publishAt: "2026-12-03T23:30:00Z",
    caption: reelCaption("oil-to-heat-pump", 
      "Still paying for oil deliveries? 🛢️\n\n" +
        "A heat pump heats and cools your home with no oil tank to fill. We size the system to your house — not a guess.",
    ),
  },
  // Dec 2026 (owner, Nov 30: "daily posts ... do reels too"): Tue/Thu/Sat. window-units re-run (Nov 24 failed: Meta token).
  {
    slug: "window-units",
    publishAt: "2026-12-05T23:30:00Z",
    caption: reelCaption("window-units", `Still carrying window units up from the basement every spring? 🪟\n\nOne ductless mini-split or heat pump system heats AND cools — quietly, all year, with nothing to carry.`),
  },
  {
    slug: "right-size",
    publishAt: "2026-12-08T23:30:00Z",
    caption: reelCaption("right-size", `Bigger isn't better. Right-sized is. 📏\n\nToo big and it short-cycles. Too small and it never keeps up. We size your new system to your house, not a guess.`),
    facebookCaption: fbReelCaption(`Bigger isn't better. Right-sized is. 📏\n\nToo big and it short-cycles. Too small and it never keeps up. We size your new system to your house, not a guess.`),
  },
  {
    slug: "one-room-fix",
    publishAt: "2026-12-10T23:30:00Z",
    caption: reelCaption("one-room-fix", `One room always too hot or too cold? 🌡️\n\nA ductless mini-split can fix that one room. It's quiet, it heats and cools, and it needs no new ductwork.`),
    facebookCaption: fbReelCaption(`One room always too hot or too cold? 🌡️\n\nA ductless mini-split can fix that one room. It's quiet, it heats and cools, and it needs no new ductwork.`),
  },
  {
    slug: "winter-ready",
    publishAt: "2026-12-12T23:30:00Z",
    caption: reelCaption("winter-ready", `Will your furnace make it through this winter? ❄️\n\n• 15+ years old?\n• Strange noises or smells?\n• Heating bills creeping up?\n\nPlan the replacement now, before it quits on the coldest night.`),
    facebookCaption: fbReelCaption(`Will your furnace make it through this winter? ❄️\n\n• 15+ years old?\n• Strange noises or smells?\n• Heating bills creeping up?\n\nPlan the replacement now, before it quits on the coldest night.`),
  },
  {
    slug: "ask-before-you-hire",
    publishAt: "2026-12-15T23:30:00Z",
    caption: reelCaption("ask-before-you-hire", `Hiring an HVAC company? Ask these first 👇\n\n✔ Will you size my home?\n✔ What exact model are you installing?\n✔ Is the warranty in writing?\n\nWe put it all on paper.`),
    facebookCaption: fbReelCaption(`Hiring an HVAC company? Ask these first 👇\n\n✔ Will you size my home?\n✔ What exact model are you installing?\n✔ Is the warranty in writing?\n\nWe put it all on paper.`),
  },
  {
    slug: "heat-pump-or-furnace",
    publishAt: "2026-12-17T23:30:00Z",
    caption: reelCaption("heat-pump-or-furnace", `Heat pump or furnace? 🤔\n\nA heat pump heats AND cools in one system. A furnace is the gas heat you already know. We look at your home first, then recommend what fits.`),
    facebookCaption: fbReelCaption(`Heat pump or furnace? 🤔\n\nA heat pump heats AND cools in one system. A furnace is the gas heat you already know. We look at your home first, then recommend what fits.`),
  },
  {
    slug: "before-after-furnace",
    publishAt: "2026-12-19T23:30:00Z",
    caption: reelCaption("before-after-furnace", `Before and after: a furnace replacement by our crew. 🔧\n\nOld furnace out, new furnace in, clean lines and a neat install.`),
    facebookCaption: fbReelCaption(`Before and after: a furnace replacement by our crew. 🔧\n\nOld furnace out, new furnace in, clean lines and a neat install.`),
  },
  // Week of Dec 21 (weekly batch, Dec 17 run): Tue residential install day, Thu developers/GCs, Sat buying equipment.
  {
    slug: "install-day",
    publishAt: "2026-12-22T23:30:00Z",
    caption: reelCaption("install-day", "Replacing a 20-year-old furnace? Don't let install day surprise you.\n\nHere's how a replacement day goes when our crew shows up at a North Jersey home: step 1, the old furnace gets disconnected and hauled out to the truck. Step 2, the new one's set and connected. Then step 3. We test it, all of it, before we leave. No guessing."),
    facebookCaption: fbReelCaption("Replacing a 20-year-old furnace? Don't let install day surprise you.\n\nHere's how a replacement day goes when our crew shows up at a North Jersey home: step 1, the old furnace gets disconnected and hauled out to the truck. Step 2, the new one's set and connected. Then step 3. We test it, all of it, before we leave. No guessing."),
  },
  {
    slug: "hvac-before-drywall",
    publishAt: "2026-12-24T23:30:00Z",
    caption: reelCaption("hvac-before-drywall", "Building in NJ? Your HVAC plan should come before the drywall.\n\nOnce the walls close, moving a single duct run means opening up finished work, and that costs you. Plan early. So we run load calculations from your drawings and lay out duct routes early. Your GC won't be stuck with change orders in month 6. Developers and GCs in Essex, Morris and Bergen: send us your plans."),
    facebookCaption: fbReelCaption("Building in NJ? Your HVAC plan should come before the drywall.\n\nOnce the walls close, moving a single duct run means opening up finished work, and that costs you. Plan early. So we run load calculations from your drawings and lay out duct routes early. Your GC won't be stuck with change orders in month 6. Developers and GCs in Essex, Morris and Bergen: send us your plans."),
  },
  {
    slug: "ductless-or-ducted",
    publishAt: "2026-12-26T23:30:00Z",
    caption: reelCaption("ductless-or-ducted", "No ducts in your house? You can still have AC.\n\nLots of older North Jersey homes were built with radiators and no ducts. Fine. A ductless mini-split needs no ductwork at all. Already have ducts? A ducted system can use them. We'll look at your home first, then tell you which one fits."),
    facebookCaption: fbReelCaption("No ducts in your house? You can still have AC.\n\nLots of older North Jersey homes were built with radiators and no ducts. Fine. A ductless mini-split needs no ductwork at all. Already have ducts? A ducted system can use them. We'll look at your home first, then tell you which one fits."),
  },
  // Week of Dec 28 (weekly batch, Dec 24 run): Tue commercial, Thu developers/GCs, Sat residential (New Year hook).
  {
    slug: "commercial-bids",
    publishAt: "2026-12-29T23:30:00Z",
    caption: reelCaption("commercial-bids", "You own the building. Your two HVAC bids don't match. Here's why.\n\nScope. One bid lists the tonnage, the exact model, the crane, the curb and the electrical, while the other leaves half of it as \"if needed.\" Line them up before you compare totals.\n\nAnd ask for work hours that fit your business.\n\nOffices, retail, restaurants and warehouses in North Jersey: book a free site assessment."),
    facebookCaption: fbReelCaption("You own the building. Your two HVAC bids don't match. Here's why.\n\nScope. One bid lists the tonnage, the exact model, the crane, the curb and the electrical, while the other leaves half of it as \"if needed.\" Line them up before you compare totals.\n\nAnd ask for work hours that fit your business.\n\nOffices, retail, restaurants and warehouses in North Jersey: book a free site assessment."),
  },
  {
    slug: "building-in-2027",
    publishAt: "2026-12-31T23:30:00Z",
    caption: reelCaption("building-in-2027", "Building in 2027? Your HVAC sub needs 4 things from you before you break ground.\n\nArchitectural drawings, mechanical drawings if you have them, the unit count and square footage, and your schedule. Send them early. We run load calcs from the drawings and send the bid back in writing.\n\nDevelopers and GCs in Essex, Hudson, Union, Morris and Bergen: send us your plans."),
    facebookCaption: fbReelCaption("Building in 2027? Your HVAC sub needs 4 things from you before you break ground.\n\nArchitectural drawings, mechanical drawings if you have them, the unit count and square footage, and your schedule. Send them early. We run load calcs from the drawings and send the bid back in writing.\n\nDevelopers and GCs in Essex, Hudson, Union, Morris and Bergen: send us your plans."),
  },
  {
    slug: "furnace-resolution",
    publishAt: "2027-01-02T23:30:00Z",
    caption: reelCaption("furnace-resolution", "Nobody makes a New Year's resolution about their furnace. Maybe you should.\n\nIf yours is 15 years old or more, 2027 is the year to plan the replacement, before it picks the coldest night to quit. Start with a sizing check of your home, pick the system that fits, and put the install on your calendar instead of doing it in a panic."),
    facebookCaption: fbReelCaption("Nobody makes a New Year's resolution about their furnace. Maybe you should.\n\nIf yours is 15 years old or more, 2027 is the year to plan the replacement, before it picks the coldest night to quit. Start with a sizing check of your home, pick the system that fits, and put the install on your calendar instead of doing it in a panic."),
  },
  // Week of Jan 4, 2027 (weekly batch, Dec 31 run): Tue commercial, Thu gut renovations/GCs, Sat buying equipment (dual fuel, light hook).
  {
    slug: "rtu-plan-january",
    publishAt: "2027-01-05T23:30:00Z",
    caption: reelCaption("rtu-plan-january", "Stop replacing rooftop units in a July heat wave. Plan it in January.\n\nRight now your unit isn't working hard and the roof is quiet. We'll walk it with you: curb, gas, electrical. Then we spec the replacement, order it, and book the crane day around your business hours. You're running on the new unit before the first 90-degree week.\n\nOffices, retail, restaurants and warehouses in North Jersey: book a free site assessment."),
    facebookCaption: fbReelCaption("Stop replacing rooftop units in a July heat wave. Plan it in January.\n\nRight now your unit isn't working hard and the roof is quiet. We'll walk it with you: curb, gas, electrical. Then we spec the replacement, order it, and book the crane day around your business hours. You're running on the new unit before the first 90-degree week.\n\nOffices, retail, restaurants and warehouses in North Jersey: book a free site assessment."),
  },
  {
    slug: "walls-open-ducts",
    publishAt: "2027-01-07T23:30:00Z",
    caption: reelCaption("walls-open-ducts", "Walls open? This is the only time fixing your ductwork is cheap.\n\nYou're gutting a 1950s house. New windows, new insulation, maybe a finished attic. Your old ducts were sized for the old house, and once the drywall goes up, you're stuck with them. We'll check them against a new load calc, reroute supplies and returns while it's still framing, and plan where the equipment goes.\n\nGCs and developers in Essex, Morris and Bergen: send us your drawings."),
    facebookCaption: fbReelCaption("Walls open? This is the only time fixing your ductwork is cheap.\n\nYou're gutting a 1950s house. New windows, new insulation, maybe a finished attic. Your old ducts were sized for the old house, and once the drywall goes up, you're stuck with them. We'll check them against a new load calc, reroute supplies and returns while it's still framing, and plan where the equipment goes.\n\nGCs and developers in Essex, Morris and Bergen: send us your drawings."),
  },
  {
    slug: "dual-fuel",
    publishAt: "2027-01-09T23:30:00Z",
    caption: reelCaption("dual-fuel", "Stop arguing heat pump versus furnace. Dual fuel ends the fight.\n\nYou get both. The heat pump runs on most winter days and cools your house from June to September. On a 15-degree January night, the gas furnace takes over. One thermostat picks. Done.\n\nIt fits a lot of North Jersey homes that already have gas and ducts. Not every one of them, though, so we'll do a sizing check of your house first."),
    facebookCaption: fbReelCaption("Stop arguing heat pump versus furnace. Dual fuel ends the fight.\n\nYou get both. The heat pump runs on most winter days and cools your house from June to September. On a 15-degree January night, the gas furnace takes over. One thermostat picks. Done.\n\nIt fits a lot of North Jersey homes that already have gas and ducts. Not every one of them, though, so we'll do a sizing check of your house first."),
  },
  // Owner, Dec 20 2026: "post as usual" — the 5 furnace-replacement cartoon Reels (PR #743), one a day at 4 PM ET
  // (videoUrl set so they sit outside the Tue/Thu/Sat 6:30 PM series).
  {
    slug: "furnace-life-support-angel",
    videoUrl: `${SITE}/reels/furnace-life-support-angel.mp4`,
    publishAt: "2026-12-22T21:00:00Z",
    caption: reelCaption("furnace-life-support-angel", `Is your furnace on life support? 😇

If it's old, loud and always needs another repair, it may be time to let it go. Out with the old, in with the new: a brand-new furnace, sized for your home and installed right.

Book your free in-home estimate before the next cold snap.`),
    facebookCaption: fbReelCaption(`Is your furnace on life support? 😇

If it's old, loud and always needs another repair, it may be time to let it go. Out with the old, in with the new: a brand-new furnace, sized for your home and installed right.

Book your free in-home estimate before the next cold snap.`),
  },
  {
    slug: "fox-1-hope",
    videoUrl: `${SITE}/reels/fox-1-hope.mp4`,
    publishAt: "2026-12-23T21:00:00Z",
    caption: reelCaption("fox-1-hope", `Still heating your home with hope? 🥶

If every cold night feels like a gamble, it's time for a reliable, efficient furnace. We size it to your house and install it right, so you're not crossing your fingers all winter.`),
    facebookCaption: fbReelCaption(`Still heating your home with hope? 🥶

If every cold night feels like a gamble, it's time for a reliable, efficient furnace. We size it to your house and install it right, so you're not crossing your fingers all winter.`),
  },
  {
    slug: "fox-2-sick-furnace",
    videoUrl: `${SITE}/reels/fox-2-sick-furnace.mp4`,
    publishAt: "2026-12-24T21:00:00Z",
    caption: reelCaption("fox-2-sick-furnace", `Is your furnace sick, slow or just old? 🤒

If it's 15+ years old, noisy, or the repair bills keep coming back, it might be time for a healthy upgrade. We'll look at your home and recommend the right replacement.`),
    facebookCaption: fbReelCaption(`Is your furnace sick, slow or just old? 🤒

If it's 15+ years old, noisy, or the repair bills keep coming back, it might be time for a healthy upgrade. We'll look at your home and recommend the right replacement.`),
  },
  {
    slug: "fox-3-hot-cold",
    videoUrl: `${SITE}/reels/fox-3-hot-cold.mp4`,
    publishAt: "2026-12-25T21:00:00Z",
    caption: reelCaption("fox-3-hot-cold", `Hot in one room, freezing in the next? 🔥❄️

Uneven heat usually means the system wasn't sized or set up for your home. A properly sized new system keeps the whole house comfortable, not just the room by the thermostat.`),
    facebookCaption: fbReelCaption(`Hot in one room, freezing in the next? 🔥❄️

Uneven heat usually means the system wasn't sized or set up for your home. A properly sized new system keeps the whole house comfortable, not just the room by the thermostat.`),
  },
  {
    slug: "fox-4-penguin",
    videoUrl: `${SITE}/reels/fox-4-penguin.mp4`,
    publishAt: "2026-12-26T21:00:00Z",
    caption: reelCaption("fox-4-penguin", `Don't wait until it's THIS cold. 🐧

Plan your furnace replacement now, on your schedule, instead of on the coldest night of the year. Stay warm, safe and comfortable all season.`),
    facebookCaption: fbReelCaption(`Don't wait until it's THIS cold. 🐧

Plan your furnace replacement now, on your schedule, instead of on the coldest night of the year. Stay warm, safe and comfortable all season.`),
  },
];

export const reelVideoUrl = (slug: string) => `${SITE}/reels/${slug}.mp4`;
export const reelUrl = (r: ReelEntry) => r.videoUrl ?? reelVideoUrl(r.slug);

/** Entries due now: publishAt has passed but by less than `graceMs` (no backlog dumps after downtime). */
export function dueReels(now: Date, calendar: ReelEntry[] = REEL_CALENDAR, graceMs = 36 * 3600 * 1000): ReelEntry[] {
  const t = now.getTime();
  return calendar.filter((r) => {
    const at = Date.parse(r.publishAt);
    return at <= t && t - at < graceMs;
  });
}
