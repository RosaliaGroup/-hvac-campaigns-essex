/**
 * Growth-system calling-hours gate (docs/growth-system-spec.md §0/§11).
 *
 * Enforced INSIDE the outbound send path itself (server/services/growth/compliance.ts),
 * not left to individual callers — see that module for the wiring. This file is the
 * pure, DB-free time math so it can be unit tested without a database or a live clock.
 *
 * Owner, Dec 8 2026: "system is supposed to call, email and text lead as soon as it
 * comes in". Most Facebook leads arrive in the evening or on Sunday, and the old
 * Mon–Sat 9–7 window held their call to the next morning (or, through a UTC-date
 * bug, to the day after next). Calls now use the same window as texts: 8:00–21:00
 * America/New_York, every day — the federal (TCPA) and NJ quiet-hours limits.
 * Outside the window, callers HOLD the send until nextCallingWindowStart()
 * rather than dropping it (spec §1.1: "hold/queue until the next valid window").
 */

const TIME_ZONE = "America/New_York";
const WINDOW_START_HOUR = 8;
const WINDOW_END_HOUR = 21; // exclusive — 9:00 PM is already outside the window

const EASTERN_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  weekday: "short",
  hour: "numeric",
  minute: "numeric",
  hour12: false,
});

/** Weekday/hour/minute of `date` as observed in America/New_York, DST-safe. */
function easternParts(date: Date): { weekday: number; hour: number; minute: number } {
  const parts = EASTERN_FMT.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hourRaw = get("hour");
  // Intl can render midnight as "24" with hour12:false in some environments.
  const hour = hourRaw === "24" ? 0 : Number(hourRaw);
  return { weekday: weekdayMap[get("weekday")] ?? 0, hour, minute: Number(get("minute")) };
}

/** True 8:00–21:00 America/New_York, any day of the week. */
export function isWithinCallingHours(date: Date = new Date()): boolean {
  const { hour } = easternParts(date);
  return hour >= WINDOW_START_HOUR && hour < WINDOW_END_HOUR;
}

/**
 * The next moment at or after `date` inside the calling window. If already inside,
 * returns `date` unchanged. Steps forward in 5-minute increments and asks Intl for
 * the Eastern wall-clock time at each step, so it never mixes up the UTC and
 * Eastern calendar dates (the Dec 7 bug) and DST is handled by Intl.
 */
export function nextCallingWindowStart(date: Date = new Date()): Date {
  return nextWindowStart(date, isWithinCallingHours);
}

/** Shared stepper: first 5-minute boundary at/after `date` where `inWindow` is true (≤ 8 days). */
export function nextWindowStart(date: Date, inWindow: (d: Date) => boolean): Date {
  if (inWindow(date)) return date;
  const step = 300_000;
  const start = new Date(Math.ceil(date.getTime() / step) * step);
  for (let i = 0; i <= 8 * 24 * 12; i++) {
    const candidate = new Date(start.getTime() + i * step);
    if (inWindow(candidate)) return candidate;
  }
  return date;
}

/**
 * Texting window for replies to a lead's own inquiry (owner, Dec 1 2026: "send a
 * text as soon as the lead comes in"): 8:00–21:00 America/New_York, every day —
 * the TCPA quiet-hours window. Calls use the same window (see above).
 */
const TEXT_START_HOUR = 8;
const TEXT_END_HOUR = 21; // exclusive

export function isWithinTextingHours(date: Date = new Date()): boolean {
  const { hour } = easternParts(date);
  return hour >= TEXT_START_HOUR && hour < TEXT_END_HOUR;
}

/** Next moment at or after `date` inside the texting window (5-minute steps, ≤ 14 h). */
export function nextTextingWindowStart(date: Date = new Date()): Date {
  return nextWindowStart(date, isWithinTextingHours);
}
