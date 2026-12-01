/**
 * Growth-system lead cadence plan (docs/growth-system-spec.md §1/§2) — the
 * generalized version of shared/followupLoop.ts's opportunity close-loop pattern,
 * applied to a NEW LEAD rather than an open opportunity.
 *
 * Pure, DB-free plan builder: given a lead's need + first name + `now`, returns the
 * ordered list of cadence steps (day offset, channel, due date, message body). All
 * message bodies are built ONLY from shared/verifiedFacts.ts (the fact firewall) —
 * no price, warranty term, or program figure is invented here. See
 * shared/growthCadencePlan.test.ts for the required snapshot coverage.
 *
 * Steps (spec §1.2/§2):
 *   Day 0:  SMS (speed-to-lead) + call attempt #1
 *   Day 1:  SMS — one value line chosen by need (warranty / membership / financing)
 *   Day 3:  call attempt #2 (+ voicemail script)
 *   Day 7:  email with the relevant page
 *   Day 14: SMS — "still want me to hold a spot?"
 *   Day 30: -> nurture (terminal; no message — see growth cadence engine)
 */
import { VERIFIED_FACTS } from "./verifiedFacts";
import { PHONE_DISPLAY } from "./business";

export type CadenceChannel = "sms" | "call" | "email";

/** Coarse need bucket used to pick the day-1 value line. Anything unrecognized falls
 *  back to "general" (a neutral line — never guesses at a specific offer). */
export type LeadNeed =
  | "repair" | "install" | "assessment" | "commercial" | "bid" | "coverage" | "membership" | "general";

export function normalizeLeadNeed(raw: string | null | undefined): LeadNeed {
  const v = (raw ?? "").toLowerCase();
  if (v.includes("commercial") || v.includes("portfolio") || v.includes("multifamily")) return "commercial";
  if (v.includes("bid")) return "bid";
  if (v.includes("member")) return "membership";
  if (v.includes("warrant") || v.includes("coverage")) return "coverage";
  if (v.includes("install") || v.includes("replace")) return "install";
  if (v.includes("assess") || v.includes("estimate") || v.includes("quote")) return "assessment";
  if (v.includes("repair") || v.includes("service") || v.includes("maintenance")) return "repair";
  return "general";
}

/** True for a need that must route to the OWNER for a call-back instead of the
 *  standard residential cadence (spec §1.3/§1.5). */
export function isB2bNeed(need: LeadNeed): boolean {
  return need === "commercial" || need === "bid";
}

export const CADENCE_STEP_DAYS = [0, 1, 3, 7, 14, 30] as const;
export type CadenceStepDay = (typeof CADENCE_STEP_DAYS)[number];

/** Day-1 value line by need (spec §2: "warranty / membership / financing — chosen by need").
 *  Every figure comes from VERIFIED_FACTS; nothing here is invented. */
function valueLine(need: LeadNeed): string {
  const w = VERIFIED_FACTS.warranty;
  const m = VERIFIED_FACTS.membership;
  switch (need) {
    case "install":
    case "coverage":
      return `Quick note — new installs from us come with ${w.headline} (${w.covers}). Happy to walk you through it.`;
    case "membership":
      return `Quick note — our ${m.name} plan includes ${m.includes[0]} plus priority scheduling. Want the details?`;
    case "commercial":
      return `Quick note — we handle portfolio-wide HVAC service with a dedicated point of contact. Want me to send over how it works?`;
    case "bid":
      return `Quick note — happy to walk through our bid process whenever works for you.`;
    case "repair":
    case "assessment":
    default:
      return `Just checking in from Mechanical Enterprise. The in-home estimate is free: we look at your home and current system and give you a written quote. What day works best for you?`;
  }
}

/** The relevant page to link in the day-7 email, by need (spec §2). */
function relevantPage(need: LeadNeed): string {
  switch (need) {
    case "commercial":
    case "bid":
      return "/commercial";
    case "membership":
    case "coverage":
    case "install":
      return "/warranty";
    default:
      return "/warranty";
  }
}

export interface CadenceStepPlan {
  day: CadenceStepDay;
  channel: CadenceChannel;
  dueAt: Date;
  body: string | null; // null for day 0's call attempt (voice, no script text stored here)
  /** Day-3's call is attempt #2 and carries a voicemail script (spec §2/§9). */
  voicemail?: string;
  /** Email subject (email steps only). */
  subject?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** "form" = a lead form / web / ads lead; "missed_call" = someone called and nobody picked up. */
export type CadenceKind = "form" | "missed_call";

export const BOOKING_URL = "mechanicalenterprise.com/qualify";

/**
 * Build every scheduled touch for one lead's cadence (day 0 through day 14; day 30
 * is the terminal "move to nurture" marker and carries no message).
 *
 * Owner, Dec 1 2026: "for any missed call or lead send a text msg, email as soon as
 * lead comes in and have ai call back within calling hours". So day 0 = text now,
 * email now (when we have one), AI call 2 minutes later (held to calling hours).
 * `callNow` says whether that call will go out right away (inside calling hours),
 * so the first text doesn't promise "in a few minutes" at 10 PM.
 */
export function buildCadenceSteps(args: {
  firstName: string;
  need: LeadNeed;
  now: Date;
  kind?: CadenceKind;
  hasEmail?: boolean;
  callNow?: boolean;
}): CadenceStepPlan[] {
  const { firstName, need, now } = args;
  const kind = args.kind ?? "form";
  const first = firstName?.trim() || "there";
  const hi = first === "there" ? "Hi" : `Hi ${first}`;
  const needLabel = needDisplayLabel(need);
  const callLine = args.callNow
    ? "I'll give you a quick call in a few minutes"
    : "We'll give you a call during business hours";

  const day0Sms =
    kind === "missed_call"
      ? `Hi, this is Jessica from Mechanical Enterprise. Sorry we missed your call! How can we help? ` +
        `${callLine}, or you can reply here or book a free in-home estimate at ${BOOKING_URL}. Reply STOP to opt out.`
      : `${hi}, this is Jessica from Mechanical Enterprise. Thanks for reaching out about ${needLabel}! ` +
        `${callLine}. If it's easier, pick a time for your free in-home estimate at ${BOOKING_URL}. Reply STOP to opt out.`;
  const day0Voicemail =
    kind === "missed_call"
      ? `Hi, this is Jessica from Mechanical Enterprise returning your call. Sorry we missed you! ` +
        `Call us back at ${PHONE_DISPLAY} or just reply to our text, and we'll get you taken care of.`
      : `${hi}, this is Jessica from Mechanical Enterprise calling about your request for ${needLabel}. ` +
        `Give us a call back at ${PHONE_DISPLAY} whenever works, or reply to my text. Happy to help.`;
  const day1Sms = `${kind === "missed_call" ? "Hi, just following up on your call to Mechanical Enterprise. The in-home estimate is free and you get a written quote. What day works best for you?" : valueLine(need)} Reply STOP to opt out.`;
  const day3Voicemail =
    `${hi}, following up again from Mechanical Enterprise. ` +
    `Still happy to help whenever you're ready. Call us at ${PHONE_DISPLAY}.`;
  const day0EmailSubject = `Thanks for contacting Mechanical Enterprise`;
  const day0EmailBody =
    `${hi},<br><br>Thanks for reaching out to Mechanical Enterprise about ${needLabel}. ` +
    `${args.callNow ? "We'll give you a call in the next few minutes" : "We'll give you a call during business hours"} from ${PHONE_DISPLAY}.` +
    `<br><br>Prefer to pick a time yourself? Book your free in-home estimate here: ` +
    `<a href="https://${BOOKING_URL}">${BOOKING_URL}</a>. We look at your home and current system, size the new one properly, and give you a written quote.` +
    `<br><br>Questions? Just reply to this email or call ${PHONE_DISPLAY}.<br><br>Mechanical Enterprise`;
  const day7EmailBody =
    `${hi},<br><br>Following up on your request for ${needLabel}. Here's more detail: ` +
    `<a href="https://mechanicalenterprise.com${relevantPage(need)}">mechanicalenterprise.com${relevantPage(need)}</a>.` +
    `<br><br>Reply any time or call ${PHONE_DISPLAY}. Happy to help.`;
  const day14Sms = `${hi}, still want to set up your free in-home estimate? Just reply here with a day that works. Reply STOP to opt out.`;

  const steps: CadenceStepPlan[] = [
    { day: 0, channel: "sms", dueAt: new Date(now.getTime()), body: day0Sms },
  ];
  if (args.hasEmail && kind === "form") {
    steps.push({ day: 0, channel: "email", dueAt: new Date(now.getTime()), body: day0EmailBody, subject: day0EmailSubject });
  }
  steps.push(
    { day: 0, channel: "call", dueAt: new Date(now.getTime() + 2 * 60_000), body: null, voicemail: day0Voicemail },
    { day: 1, channel: "sms", dueAt: new Date(now.getTime() + 1 * DAY_MS), body: day1Sms },
    { day: 3, channel: "call", dueAt: new Date(now.getTime() + 3 * DAY_MS), body: null, voicemail: day3Voicemail },
  );
  if (kind === "form") {
    steps.push({ day: 7, channel: "email", dueAt: new Date(now.getTime() + 7 * DAY_MS), body: day7EmailBody });
  }
  steps.push({ day: 14, channel: "sms", dueAt: new Date(now.getTime() + 14 * DAY_MS), body: day14Sms });
  return steps;
}

export function needDisplayLabel(need: LeadNeed): string {
  switch (need) {
    case "repair": return "your heating and cooling system";
    case "install": return "a new system";
    case "assessment": return "a free estimate";
    case "commercial": return "your commercial property";
    case "bid": return "your bid";
    case "coverage": return "system coverage";
    case "membership": return "a membership plan";
    default: return "your heating and cooling project";
  }
}

/** Day the cadence moves to the terminal "nurture" state (spec §2). */
export const NURTURE_DAY = 30;
