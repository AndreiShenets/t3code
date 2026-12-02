// @effect-diagnostics globalDate:off -- A fixed instant keeps calendar-window assertions deterministic.
import { describe, expect, it, vi } from "vite-plus/test";
import type { UsageSource } from "@t3tools/contracts";

import {
  enumerateHourStarts,
  formatDateTimeShort,
  formatHourShort,
  formatPercent,
  formatRelativeHourShort,
  formatTokens,
  makeWindow,
  usageSourceMessages,
} from "./usageFormat.ts";
import { usageSourceMessages as localizedUsageSourceMessages } from "./usageFormatCopy.ts";

describe("formatPercent", () => {
  it("distinguishes a small positive share from zero", () => {
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatPercent(0.0004)).toBe("<0.1%");
    expect(formatPercent(0.0009)).toBe("<0.1%");
    expect(formatPercent(0.001)).toBe("0.1%");
    expect(formatPercent(0.023)).toBe("2.3%");
    expect(formatPercent(0.00004, 2)).toBe("<0.01%");
  });
});

function malformedSource(count: number, overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "demo-host",
      provider: "codex",
      resolvedHomePath: "/demo/codex",
      volumeId: "demo-volume",
    },
    status: "partial",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: count,
    distinctSessions: 1,
    message: `${count} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
    ...overrides,
  };
}

describe("usage source messages", () => {
  it("combines different skipped-record counts into one warning", () => {
    const codex = malformedSource(1);
    const claude = malformedSource(11, {
      fingerprint: { ...codex.fingerprint, provider: "claude", resolvedHomePath: "/demo/claude" },
    });

    expect(usageSourceMessages([codex, claude])).toEqual([
      "12 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });

  it.each([
    { first: 1, second: 1, total: 2 },
    { first: 1, second: 11, total: 12 },
  ])(
    "combines hosts reporting $first and $second skipped records once per source",
    ({ first, second, total }) => {
      const source = malformedSource(first);
      const otherHost = malformedSource(second, {
        fingerprint: { ...source.fingerprint, hostId: "other-demo-host" },
      });

      expect(usageSourceMessages([source, source, otherHost, otherHost])).toEqual([
        `${total} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
      ]);
      expect(usageSourceMessages([source, source])).toEqual([
        `${first} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
      ]);
      expect(usageSourceMessages([otherHost, otherHost])).toEqual([
        `${second} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
      ]);
    },
  );

  it("keeps different machines with the same hostname and home path distinct", () => {
    const source = malformedSource(1);
    const otherMachine = malformedSource(11, {
      fingerprint: { ...source.fingerprint, volumeId: "other-demo-volume" },
    });

    expect(usageSourceMessages([source, otherMachine])).toEqual([
      "12 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });

  it("uses the largest count when connected environments report the same source", () => {
    const source = malformedSource(1);

    expect(usageSourceMessages([source, malformedSource(11), source])).toEqual([
      "11 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });

  describe("shared Windows and WSL warning counts", () => {
    const windows = malformedSource(3, {
      fingerprint: {
        hostId: "MainPC",
        provider: "claude",
        resolvedHomePath: "C:\\Users\\user\\.claude\\projects",
        volumeId: "1280555009:3659174697951285",
        physicalSourceId: "physical-claude-projects",
      },
    });
    const wsl = malformedSource(3, {
      fingerprint: {
        ...windows.fingerprint,
        resolvedHomePath: "/mnt/c/Users/user/.claude/projects",
        volumeId: "112:3659174697951287",
      },
    });

    it("counts the same malformed records once across Windows and WSL", () => {
      for (const sources of [
        [windows, wsl],
        [wsl, windows],
      ]) {
        expect(usageSourceMessages(sources)).toEqual([
          "3 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
        ]);
      }
    });

    it("keeps sources distinct without a shared alias or with different providers", () => {
      const { physicalSourceId: _omitted, ...legacy } = wsl.fingerprint;
      for (const fingerprint of [
        legacy,
        { ...wsl.fingerprint, physicalSourceId: "other-directory" },
        { ...wsl.fingerprint, provider: "codex" as const },
      ]) {
        expect(usageSourceMessages([windows, { ...wsl, fingerprint }])).toEqual([
          "6 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
        ]);
      }
    });
  });

  it("retains other diagnostics beside the combined warning", () => {
    const source = malformedSource(1);
    const readFailure = "2 transcript path(s) could not be read; usage may be incomplete.";
    const cursor = malformedSource(0, {
      fingerprint: { ...source.fingerprint, provider: "cursor" },
      status: "ok",
      message: "Cursor history is limited to the last 30 days.",
    });

    expect(
      usageSourceMessages([
        { ...source, message: `${readFailure} ${source.message}` },
        { ...source, malformedRecords: 0, message: readFailure },
        cursor,
      ]),
    ).toEqual([
      readFailure,
      cursor.message,
      "1 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });

  it("includes cached diagnostics when a transcript directory is missing", () => {
    const source = malformedSource(1);
    const missing = malformedSource(2, {
      fingerprint: { ...source.fingerprint, hostId: "other-demo-host" },
      status: "missing",
      scannedFiles: 0,
      skippedFiles: 1,
      distinctSessions: 0,
      message:
        "No transcript directory on this environment. 2 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    });

    expect(usageSourceMessages([source, missing, missing])).toEqual([
      "No transcript directory on this environment.",
      "3 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });

  it("omits empty missing sources and healthy sources", () => {
    expect(
      usageSourceMessages([
        malformedSource(0, { status: "missing" }),
        malformedSource(1, { status: "ok" }),
      ]),
    ).toEqual([]);
    expect(usageSourceMessages([])).toEqual([]);
  });
});

describe("hourly usage formatting", () => {
  it("keeps requested zones separate when formatting repeated calls", () => {
    const instant = "2026-08-11T12:37:00.000Z";
    for (const zone of ["UTC", "America/New_York", "Asia/Kathmandu", "UTC"]) {
      expect(formatHourShort(instant, zone)).toBe(
        new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric" }).format(
          new Date(instant),
        ),
      );
    }
    expect(() => formatHourShort(instant, "Etc/Unknown")).toThrow(RangeError);
    expect(formatHourShort("invalid", "UTC")).toBe("invalid");
  });

  it("uses the current system zone when no zone is supplied", () => {
    try {
      vi.stubEnv("TZ", "UTC");
      expect(formatHourShort("2026-08-11T12:37:00.000Z")).toBe("12 PM");
      vi.stubEnv("TZ", "America/New_York");
      expect(formatHourShort("2026-08-11T12:37:00.000Z")).toBe("8 AM");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("enumerates 24 fixed buckets across a rolling window", () => {
    const hours = enumerateHourStarts("2026-08-10T12:37:00.000Z", "2026-08-11T12:37:00.000Z");

    expect(hours).toHaveLength(24);
    expect(hours[0]).toBe("2026-08-10T12:37:00.000Z");
    expect(hours[23]).toBe("2026-08-11T11:37:00.000Z");
  });

  it("formats rolling instants in the requested time zone", () => {
    expect(formatHourShort("2026-08-11T00:37:00.000Z", "UTC")).toBe("12 AM");
    expect(formatHourShort("2026-08-11T12:37:00.000Z", "UTC")).toBe("12 PM");
    expect(formatDateTimeShort("2026-08-11T17:37:00.000Z", "UTC")).toBe("Aug 11, 5 PM");
  });

  it("disambiguates repeated hours during a fall-back transition", () => {
    expect(formatHourShort("2026-11-01T05:37:00.000Z", "America/New_York")).toBe("1 AM EDT");
    expect(formatHourShort("2026-11-01T06:37:00.000Z", "America/New_York")).toBe("1 AM EST");
    expect(formatHourShort("2026-11-01T05:37:00.000Z", "America/New_York", false)).toBe(
      "01:00 EDT",
    );
    expect(formatHourShort("2026-11-01T06:37:00.000Z", "America/New_York", false)).toBe(
      "01:00 EST",
    );
  });

  it("uses a 12-hour clock in locales that default to 24-hour", () => {
    const instant = "2026-11-24T18:03:00.000Z";
    for (const locale of ["fr", "de", "es"]) {
      expect(formatHourShort(instant, "UTC", true, locale)).not.toContain("18");
    }
    expect(formatDateTimeShort(instant, "UTC", true, "fr")).not.toContain("18");
    expect(formatHourShort(instant, "UTC", false, "es")).toBe("18:00");
  });

  it.each([
    [true, "2 PM", "12 AM"],
    [false, "14:00", "00:00"],
  ])("formats hourly usage labels with hour12=%s", (hour12, afternoon, midnight) => {
    const instant = "2026-08-11T14:37:00.000Z";

    expect(formatHourShort(instant, "UTC", hour12)).toBe(afternoon);
    expect(formatHourShort("2026-08-11T00:37:00.000Z", "UTC", hour12)).toBe(midnight);
    expect(formatDateTimeShort(instant, "UTC", hour12)).toBe(`Aug 11, ${afternoon}`);
    expect(formatRelativeHourShort(instant, instant, "UTC", hour12)).toBe(`${afternoon} today`);
    expect(formatRelativeHourShort(instant, "2026-08-12T15:37:00.000Z", "UTC", hour12)).toBe(
      `${afternoon} yesterday`,
    );
    expect(formatRelativeHourShort(instant, "2026-08-14T15:37:00.000Z", "UTC", hour12)).toBe(
      `Aug 11, ${afternoon}`,
    );
  });

  it("makes hourly tooltip dates relative to the window in its requested time zone", () => {
    const windowEnd = "2026-08-11T14:37:00.000Z";

    expect(formatRelativeHourShort("2026-08-10T17:37:00.000Z", windowEnd, "UTC")).toBe(
      "5 PM yesterday",
    );
    expect(formatRelativeHourShort("2026-08-11T14:37:00.000Z", windowEnd, "UTC")).toBe(
      "2 PM today",
    );
    expect(
      formatRelativeHourShort(
        "2026-08-11T01:37:00.000Z",
        "2026-08-11T10:37:00.000Z",
        "America/Los_Angeles",
      ),
    ).toBe("6 PM yesterday");
  });

  it.each([undefined, "hour"] as const)(
    "builds an exact minute-aligned 24-hour request with resolution %s",
    (resolution) => {
      const window = makeWindow(1, new Date("2026-08-11T12:37:42.123Z"), resolution);

      expect(window.resolution).toBe("hour");
      expect(window.sinceTime).toBe("2026-08-10T12:37:00.000Z");
      expect(window.untilTime).toBe("2026-08-11T12:37:00.000Z");
    },
  );

  it("degrades an unknown resolved zone to UTC instead of crashing", () => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    const resolvedOptions = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ ...resolved, timeZone: "Etc/Unknown" });

    try {
      const now = new Date("2026-08-11T12:37:42.123Z");

      expect(makeWindow(1, now, "hour").timeZone).toBe("UTC");
      expect(makeWindow(30, now).timeZone).toBe("UTC");
      expect(makeWindow("today", now)).toMatchObject({
        timeZone: "UTC",
        resolution: "hour",
        sinceTime: "2026-08-11T00:00:00.000Z",
        untilTime: now.toISOString(),
      });
    } finally {
      resolvedOptions.mockRestore();
    }
  });
});

describe("Today usage window", () => {
  it.each([
    ["UTC", "2026-08-11T12:37:42.123Z", "2026-08-11T00:00:00.000Z", "2026-08-11", 13],
    [
      "America/Los_Angeles",
      "2026-08-11T02:30:00.000Z",
      "2026-08-10T07:00:00.000Z",
      "2026-08-10",
      20,
    ],
    ["Asia/Kathmandu", "2026-08-11T06:52:00.000Z", "2026-08-10T18:15:00.000Z", "2026-08-11", 13],
    ["America/New_York", "2026-03-09T03:30:00.000Z", "2026-03-08T05:00:00.000Z", "2026-03-08", 23],
    ["America/New_York", "2026-11-02T04:30:00.000Z", "2026-11-01T04:00:00.000Z", "2026-11-01", 25],
  ])(
    "requests hourly values since local midnight in %s at %s",
    (timeZone, instant, start, day, count) => {
      const resolved = new Intl.DateTimeFormat().resolvedOptions();
      const resolvedOptions = vi
        .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
        .mockReturnValue({ ...resolved, timeZone });

      try {
        const window = makeWindow("today", new Date(instant));
        expect(window).toEqual({
          sinceDay: day,
          untilDay: day,
          timeZone,
          resolution: "hour",
          sinceTime: start,
          untilTime: instant,
        });
        const hours = enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "");
        expect(hours).toHaveLength(count);
        expect(hours[0]).toBe(start);
      } finally {
        resolvedOptions.mockRestore();
      }
    },
  );

  it("keeps a valid first-hour bucket at exactly midnight", () => {
    const now = new Date(2026, 7, 11);
    const window = makeWindow("today", now);

    expect(window.resolution).toBe("hour");
    expect(window.sinceTime).toBe(now.toISOString());
    expect(Date.parse(window.untilTime ?? "") - Date.parse(window.sinceTime ?? "")).toBe(1);
    expect(enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "")).toEqual([
      now.toISOString(),
    ]);
  });

  it.each([
    ["UTC", "2026-08-11T00:00:00.000Z", "2026-08-11"],
    ["America/Los_Angeles", "2026-08-11T02:30:00.000Z", "2026-08-10"],
    ["Asia/Kathmandu", "2026-08-10T18:15:00.000Z", "2026-08-11"],
    ["America/New_York", "2026-03-09T03:30:00.000Z", "2026-03-08"],
    ["America/New_York", "2026-11-02T04:30:00.000Z", "2026-11-01"],
  ])("selects only the current calendar day in %s at %s", (timeZone, instant, day) => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    const resolvedOptions = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ ...resolved, timeZone });

    try {
      expect(makeWindow("today", new Date(instant), "day")).toEqual({
        sinceDay: day,
        untilDay: day,
        timeZone,
        resolution: "day",
      });
    } finally {
      resolvedOptions.mockRestore();
    }
  });

  it("moves to the new calendar day when rebuilt after midnight", () => {
    const beforeMidnight = makeWindow("today", new Date(2026, 7, 11, 23, 59));
    const afterMidnight = makeWindow("today", new Date(2026, 7, 12, 0, 1));

    expect(beforeMidnight.sinceDay).toBe("2026-08-11");
    expect(afterMidnight.sinceDay).toBe("2026-08-12");
    expect(afterMidnight.untilDay).toBe("2026-08-12");
  });
});

describe("multi-day usage windows", () => {
  it.each([7, 30, 90])("keeps %s-day periods at daily resolution", (days) => {
    const window = makeWindow(days, new Date(2026, 9, 17, 12, 37));

    expect(window.resolution).toBe("day");
    expect(window.untilDay).toBe("2026-10-17");
    expect(window.sinceTime).toBeUndefined();
    expect(window.untilTime).toBeUndefined();
  });
});

describe("percent formatting", () => {
  it("keeps a share short of the whole below 100%", () => {
    expect(formatPercent(0.9996)).toBe(">99.9%");
    expect(formatPercent(0.999)).toBe("99.9%");
    expect(formatPercent(1)).toBe("100.0%");
  });
});

describe("token formatting", () => {
  it("moves to the next unit when rounding reaches it", () => {
    expect(formatTokens(999_999)).toBe("1M");
    expect(formatTokens(999_999_999)).toBe("1B");
    expect(formatTokens(-999_999)).toBe("-1M");
  });
});

describe("localized usage source messages", () => {
  it("uses singular and plural copy for skipped malformed records", () => {
    expect(localizedUsageSourceMessages([malformedSource(1)])).toEqual([
      "1 malformed or inconsistent usage record was skipped; usage may be incomplete.",
    ]);
    expect(localizedUsageSourceMessages([malformedSource(2)])).toEqual([
      "2 malformed or inconsistent usage records were skipped; usage may be incomplete.",
    ]);
  });
});
