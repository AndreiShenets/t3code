import { UsageDay, type UsageSummaryInput } from "@t3tools/contracts/usage";
import * as DateTime from "effect/DateTime";

const HOUR_MS = 60 * 60 * 1000;

function localMidnightMs(day: string, timeZone: string): number {
  const [year = 0, month = 1, dayOfMonth = 1] = day.split("-").map((part) => Number(part));
  const wallClock = new Date(Date.UTC(year, month - 1, dayOfMonth));
  return DateTime.toEpochMillis(
    DateTime.startOf(
      DateTime.makeZonedUnsafe(wallClock, { timeZone, adjustForTimeZone: true }),
      "day",
    ),
  );
}

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 24 * HOUR_MS).toISOString().slice(0, 10);
}

function hourWindow(sinceMs: number, untilMs: number, timeZone: string): UsageSummaryInput {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return {
    sinceDay: UsageDay.make(format.format(sinceMs)),
    // untilTime is exclusive, so the window's last day is the one holding its final instant.
    untilDay: UsageDay.make(format.format(untilMs - 1)),
    timeZone,
    resolution: "hour",
    sinceTime: new Date(sinceMs).toISOString(),
    untilTime: new Date(untilMs).toISOString(),
  };
}

/**
 * Narrows `window` to the chart periods `start..end` (inclusive). Days narrow to days, one day
 * drills into its hours, and hours narrow to whole hours. Returns null when nothing would change.
 */
export function narrowUsageWindow(
  window: UsageSummaryInput,
  periods: readonly string[],
  start: number,
  end: number,
  nowMs = Date.now(),
): UsageSummaryInput | null {
  const first = periods[Math.min(start, end)];
  const last = periods[Math.max(start, end)];
  if (first === undefined || last === undefined) return null;
  const isWhole = first === periods[0] && last === periods[periods.length - 1];

  if (window.resolution === "hour") {
    if (isWhole || window.untilTime === undefined) return null;
    const untilMs = Math.min(Date.parse(last) + HOUR_MS, Date.parse(window.untilTime));
    return hourWindow(Date.parse(first), untilMs, window.timeZone);
  }

  if (first === last) {
    const sinceMs = localMidnightMs(first, window.timeZone);
    const untilMs = Math.min(localMidnightMs(nextDay(first), window.timeZone), nowMs);
    if (untilMs <= sinceMs) return null;
    return hourWindow(sinceMs, untilMs, window.timeZone);
  }
  if (isWhole) return null;
  return {
    sinceDay: UsageDay.make(first),
    untilDay: UsageDay.make(last),
    timeZone: window.timeZone,
    resolution: "day",
  };
}
