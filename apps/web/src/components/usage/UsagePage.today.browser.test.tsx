// oxlint-disable t3code/no-mock-soup-in-tests -- Renders the custom UI against stubbed usage state; browser tests have no in-memory app runtime.
import { render } from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { USAGE_CONTRACT_VERSION, type UsageSummaryInput } from "@t3tools/contracts/usage";
import { mergeUsage } from "@t3tools/shared/usageMerge";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import type { UsageView } from "../../state/usage";

import "~/index.css";

const state = vi.hoisted(() => ({
  usageWindow: null as UsageSummaryInput | null,
  refreshUsage: vi.fn<(input?: UsageSummaryInput) => Promise<void>>(),
}));

vi.mock(import("../../state/usage"), async (original) => {
  const environment = {
    environmentId: EnvironmentId.make("test"),
    label: "Test",
    isPending: false,
    isConnected: true,
    pinned: false,
    canReadDiagnostics: true,
    error: null,
    summary: null,
    accessRequests: [],
  } satisfies EnvironmentUsageStatus;
  return {
    ...(await original()),
    useUsage: (window: UsageSummaryInput) => {
      state.usageWindow = window;
      return {
        merged: mergeUsage([], USAGE_CONTRACT_VERSION),
        environments: [environment],
        selectedEnvironments: [environment],
        isPending: false,
        shown: null,
        isPartial: false,
        refresh: state.refreshUsage,
      } satisfies UsageView;
    },
  };
});

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { UsagePage } from "./UsagePage";

const PREFERENCES_KEY = "t3code:usage-page-preferences:v1";

const renderPage = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsagePage />
    </RegistryContext.Provider>,
  );

async function setup() {
  await page.viewport(1440, 900);
  const previous = localStorage.getItem(PREFERENCES_KEY);
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ metric: "tokens", windowDays: 30 }));
  state.refreshUsage.mockReset().mockResolvedValue(undefined);
  state.usageWindow = null;
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(PREFERENCES_KEY);
      else localStorage.setItem(PREFERENCES_KEY, previous);
    },
  };
}

function mockDate(date: Date) {
  vi.setSystemTime(date);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

it.each([
  ["wide", 1440],
  ["compact", 800],
] as const)("selects Today from the %s period control", async (layout, width) => {
  using _state = await setup();
  await page.viewport(width, 900);
  using _date = mockDate(new Date(2026, 7, 11, 12, 37));
  await using _screen = await renderPage();
  if (layout === "wide") {
    await userEvent.click(page.getByRole("button", { name: "Today", exact: true }));
  } else {
    await userEvent.click(page.getByRole("combobox", { name: "Usage period" }));
    await userEvent.click(page.getByRole("option", { name: "Today", exact: true }));
  }
  await vi.waitFor(() =>
    expect(state.usageWindow).toMatchObject({
      sinceDay: "2026-08-11",
      untilDay: "2026-08-11",
      resolution: "hour",
      sinceTime: new Date(2026, 7, 11).toISOString(),
      untilTime: new Date(2026, 7, 11, 12, 37).toISOString(),
    }),
  );
});

it("restores Today and refreshes it against the new day after midnight", async () => {
  using _state = await setup();
  using _date = mockDate(new Date(2026, 7, 11, 23, 59));
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ metric: "tokens", windowDays: "today" }));
  await using _screen = await renderPage();
  expect(state.usageWindow).toMatchObject({
    sinceDay: "2026-08-11",
    untilDay: "2026-08-11",
    resolution: "hour",
    sinceTime: new Date(2026, 7, 11).toISOString(),
    untilTime: new Date(2026, 7, 11, 23, 59).toISOString(),
  });
  vi.setSystemTime(new Date(2026, 7, 12, 0, 1));
  await userEvent.click(page.getByRole("button", { name: "Refresh usage" }));
  expect(state.refreshUsage).toHaveBeenCalledWith(
    expect.objectContaining({
      sinceDay: "2026-08-12",
      untilDay: "2026-08-12",
      resolution: "hour",
      sinceTime: new Date(2026, 7, 12).toISOString(),
      untilTime: new Date(2026, 7, 12, 0, 1).toISOString(),
    }),
  );
  await vi.waitFor(() => expect(state.usageWindow?.sinceDay).toBe("2026-08-12"));
});
