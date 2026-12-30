import { UsageDay, type UsageSummaryInput } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { narrowUsageWindow } from "./usageRange";

const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
const dayWindow: UsageSummaryInput = {
  sinceDay: UsageDay.make(days[0]!),
  untilDay: UsageDay.make(days[3]!),
  timeZone: "Europe/Berlin",
  resolution: "day",
};
const now = Date.parse("2026-12-10T09:30:00Z");

describe("narrowUsageWindow", () => {
  it("narrows days to days and ignores a selection of every day", () => {
    expect(narrowUsageWindow(dayWindow, days, 1, 2, now)).toEqual({
      sinceDay: "2026-12-08",
      untilDay: "2026-12-09",
      timeZone: "Europe/Berlin",
      resolution: "day",
    });
    expect(narrowUsageWindow(dayWindow, days, 0, 3, now)).toBeNull();
  });

  it("drills one day into its hours from local midnight, capped at now", () => {
    expect(narrowUsageWindow(dayWindow, days, 1, 1, now)).toMatchObject({
      sinceDay: "2026-12-08",
      untilDay: "2026-12-08",
      resolution: "hour",
      sinceTime: "2026-12-07T23:00:00.000Z",
      untilTime: "2026-12-08T23:00:00.000Z",
    });
    expect(narrowUsageWindow(dayWindow, days, 3, 3, now)).toMatchObject({
      sinceTime: "2026-12-09T23:00:00.000Z",
      untilTime: "2026-12-10T09:30:00.000Z",
    });
  });

  it("narrows hours to whole hours down to one hour", () => {
    const hourWindow: UsageSummaryInput = {
      sinceDay: UsageDay.make("2026-12-10"),
      untilDay: UsageDay.make("2026-12-10"),
      timeZone: "Europe/Berlin",
      resolution: "hour",
      sinceTime: "2026-12-09T23:00:00.000Z",
      untilTime: "2026-12-10T01:30:00.000Z",
    };
    const hours = [
      "2026-12-09T23:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      "2026-12-10T01:00:00.000Z",
    ];
    expect(narrowUsageWindow(hourWindow, hours, 2, 1, now)).toMatchObject({
      sinceTime: "2026-12-10T00:00:00.000Z",
      untilTime: "2026-12-10T01:30:00.000Z",
    });
    expect(narrowUsageWindow(hourWindow, hours, 0, 0, now)).toMatchObject({
      sinceTime: "2026-12-09T23:00:00.000Z",
      untilTime: "2026-12-10T00:00:00.000Z",
    });
    expect(narrowUsageWindow(hourWindow, hours.slice(0, 1), 0, 0, now)).toBeNull();
  });
});
