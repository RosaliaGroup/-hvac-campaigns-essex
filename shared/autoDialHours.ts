/**
 * Calling window for Mechanical Outbound web-lead dials.
 *
 * Mon–Fri 9:00–18:00 and Sat 9:00–14:00 America/New_York. Sunday is closed.
 * The end hour is exclusive (6:00pm and 2:00pm are already outside).
 * This is narrower than shared/callingHours.ts (8 AM–9 PM daily), which
 * governs the cadence calls, missed-call callbacks and quiet follow-ups.
 *
 * Outside the window, callers hold until nextAutoDialWindowStart().
 */

import { nextWindowStart } from "./callingHours";

const TIME_ZONE = "America/New_York";

export function autoDialEasternParts(date: Date): { weekday: number; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hourRaw = get("hour");
  const hour = hourRaw === "24" ? 0 : Number(hourRaw);
  return { weekday: weekdayMap[get("weekday")] ?? 0, hour, minute: Number(get("minute")) };
}

/** Exclusive end hour for that weekday, or null when the day is closed (Sunday). */
export function autoDialEndHour(weekday: number): number | null {
  if (weekday === 0) return null;
  if (weekday === 6) return 14;
  return 18;
}

/** True Mon–Fri 9:00–18:00 and Sat 9:00–14:00 America/New_York. */
export function isWithinAutoDialHours(date: Date = new Date()): boolean {
  const { weekday, hour } = autoDialEasternParts(date);
  const end = autoDialEndHour(weekday);
  if (end == null) return false;
  return hour >= 9 && hour < end;
}

/**
 * The next moment `date` (or later) falls inside the auto-dial window.
 * If already inside, returns `date` unchanged.
 */
export function nextAutoDialWindowStart(date: Date = new Date()): Date {
  return nextWindowStart(date, isWithinAutoDialHours);
}
