import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import type { DailyTotals, HourlyTotals } from "@t3tools/shared/usageMerge";
import { usageSeriesKey, usageSeriesValue, type UsageSeries } from "@t3tools/shared/usageSeries";
import {
  formatDayShort,
  formatHourShort,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import { formatRelativeHourShort } from "@t3tools/shared/usageFormatCopy";
import { cn } from "~/lib/utils";
import { PROVIDER_ORDER, usagePresentation } from "./usageProviders";
import { observeResize } from "~/lib/observeResize";

const VIEW_WIDTH = 960;
const VIEW_HEIGHT = 260;
const TICK_COUNT = 4;
const PLOT_TOP = 8;
const NONE_LOADING: ReadonlySet<UsageProviderKind> = new Set();

export type UsageChartMetric = "tokens" | "cost";

interface UsageProviderChartProps {
  readonly providers: readonly UsageProviderKind[];
  readonly series?: readonly UsageSeries[];
  readonly loadingProviders?: ReadonlySet<UsageProviderKind>;
  readonly days: readonly string[];
  readonly daily: readonly DailyTotals[];
  readonly hours: readonly string[];
  readonly hourly: readonly HourlyTotals[];
  readonly metric: UsageChartMetric;
  readonly referenceTime: string | undefined;
  readonly resolution: "day" | "hour";
  readonly timeZone: string;
  readonly hour12: boolean;
  /** Called with the inclusive period indexes a pointer drag covered. */
  readonly onSelectRange?: ((start: number, end: number) => void) | undefined;
}

// Below this many pixels a press is a click, which keeps the hover tooltip usable.
const DRAG_THRESHOLD_PX = 4;

export interface DayColumn {
  readonly bands: readonly {
    readonly provider: UsageProviderKind;
    readonly upstreamProvider?: string | undefined;
    readonly value: number;
  }[];
  readonly total: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

function valueFor(
  totals: DailyTotals | HourlyTotals | undefined,
  series: UsageSeries,
  metric: UsageChartMetric,
): number {
  const entry = usageSeriesValue(totals, series);
  if (entry === undefined) return 0;
  return metric === "tokens" ? entry.totalTokens : entry.costUsd;
}

export function buildPeriodColumns(
  periods: readonly string[],
  byPeriod: ReadonlyMap<string, DailyTotals | HourlyTotals>,
  metric: UsageChartMetric,
  series: readonly UsageSeries[] = PROVIDER_ORDER.map((provider) => ({ provider })),
): readonly DayColumn[] {
  return periods.map((period) => {
    const entry = byPeriod.get(period);
    const bands = series.map((series) => ({
      ...series,
      value: valueFor(entry, series, metric),
    }));
    return { bands, total: bands.reduce((sum, band) => sum + band.value, 0) };
  });
}

function monotoneTangents(points: readonly Point[]): readonly number[] {
  const count = points.length;
  if (count < 2) return [0];

  const slopes: number[] = [];
  for (let index = 0; index < count - 1; index += 1) {
    const dx = (points[index + 1]?.x ?? 0) - (points[index]?.x ?? 0);
    const dy = (points[index + 1]?.y ?? 0) - (points[index]?.y ?? 0);
    slopes.push(dx === 0 ? 0 : dy / dx);
  }

  const tangents: number[] = Array.from({ length: count }, () => 0);
  tangents[0] = slopes[0] ?? 0;
  tangents[count - 1] = slopes[count - 2] ?? 0;
  for (let index = 1; index < count - 1; index += 1) {
    const previous = slopes[index - 1] ?? 0;
    const next = slopes[index] ?? 0;
    tangents[index] = previous * next <= 0 ? 0 : (previous + next) / 2;
  }

  for (let index = 0; index < count - 1; index += 1) {
    const slope = slopes[index] ?? 0;
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const a = (tangents[index] ?? 0) / slope;
    const b = (tangents[index + 1] ?? 0) / slope;
    const magnitude = a * a + b * b;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      tangents[index] = scale * a * slope;
      tangents[index + 1] = scale * b * slope;
    }
  }

  return tangents;
}

interface CurveSegment {
  readonly from: Point;
  readonly c1: Point;
  readonly c2: Point;
  readonly to: Point;
}

function smoothCurve(points: readonly Point[]): readonly CurveSegment[] {
  if (points.length < 2) return [];
  const tangents = monotoneTangents(points);
  const segments: CurveSegment[] = [];

  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (from === undefined || to === undefined) continue;
    const dx = to.x - from.x;
    segments.push({
      from,
      c1: { x: from.x + dx / 3, y: from.y + ((tangents[index] ?? 0) * dx) / 3 },
      c2: { x: to.x - dx / 3, y: to.y - ((tangents[index + 1] ?? 0) * dx) / 3 },
      to,
    });
  }
  return segments;
}

function curvePath(segments: readonly CurveSegment[]): string {
  const first = segments[0];
  if (first === undefined) return "";
  let path = `M${first.from.x.toFixed(2)},${first.from.y.toFixed(2)}`;
  for (const segment of segments) {
    path += ` C${segment.c1.x.toFixed(2)},${segment.c1.y.toFixed(2)} ${segment.c2.x.toFixed(2)},${segment.c2.y.toFixed(2)} ${segment.to.x.toFixed(2)},${segment.to.y.toFixed(2)}`;
  }
  return path;
}

function areaPath(line: string) {
  return line === "" ? "" : `${line} L${VIEW_WIDTH},${VIEW_HEIGHT} L0,${VIEW_HEIGHT} Z`;
}

function niceScale(
  peak: number,
  count: number,
  minStep: number,
): { max: number; ticks: readonly number[] } {
  if (peak <= 0) return { max: 0, ticks: [0] };

  const rawStep = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = Math.max(
    (normalized > 5 ? 10 : normalized > 2 ? 5 : normalized > 1 ? 2 : 1) * magnitude,
    minStep,
  );

  const max = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= max + step * 1e-6; value += step) ticks.push(value);
  return { max, ticks };
}

const PLACEHOLDER_TICKS = Array.from({ length: TICK_COUNT + 1 }, (_, index) => index);

function chartScale(
  columns: readonly DayColumn[],
  loadingProviders: ReadonlySet<UsageProviderKind>,
  minStep: number,
) {
  // Layered series each start at zero; summing peaks would waste plot height.
  const peak = columns.reduce(
    (max, column) => column.bands.reduce((inner, band) => Math.max(inner, band.value), max),
    0,
  );
  return peak === 0 && loadingProviders.size > 0
    ? { max: TICK_COUNT, ticks: PLACEHOLDER_TICKS, labeled: false }
    : { ...niceScale(peak, TICK_COUNT, minStep), labeled: true };
}

function valueToY(value: number, max: number) {
  return max === 0 ? VIEW_HEIGHT : VIEW_HEIGHT - (value / max) * (VIEW_HEIGHT - PLOT_TOP);
}

export function buildChart(
  periods: readonly string[],
  byPeriod: ReadonlyMap<string, DailyTotals | HourlyTotals>,
  metric: UsageChartMetric,
  providers: readonly UsageProviderKind[],
  loadingProviders: ReadonlySet<UsageProviderKind>,
  series: readonly UsageSeries[] = providers.map((provider) => ({ provider })),
) {
  const columns = buildPeriodColumns(periods, byPeriod, metric, series);
  // Labels show whole tokens or whole cents, so finer steps would repeat a label.
  const scale = chartScale(columns, loadingProviders, metric === "tokens" ? 1 : 0.01);
  const stepX = periods.length < 2 ? 0 : VIEW_WIDTH / (periods.length - 1);
  const paths = series.map((series, slot) => {
    const points = columns.map((column, periodIndex) => ({
      x: periodIndex * stepX,
      y: valueToY(column.bands[slot]?.value ?? 0, scale.max),
    }));
    const first = points[0];
    // A single bucket has no curve segments; extend its value without duplicating its totals.
    if (points.length === 1 && first !== undefined) points.push({ x: VIEW_WIDTH, y: first.y });
    const line = curvePath(smoothCurve(points));
    return {
      ...series,
      loading: loadingProviders.has(series.provider),
      total: columns.reduce((sum, column) => sum + (column.bands[slot]?.value ?? 0), 0),
      line,
      area: areaPath(line),
    };
  });

  return { columns, scale, stepX, paths: paths.toSorted((a, b) => b.total - a.total) };
}

function UsageChartTooltip({
  tooltipRef,
  label,
  column,
  providers,
  loadingProviders,
  format,
}: {
  readonly tooltipRef: React.Ref<HTMLDivElement>;
  readonly label: string;
  readonly column: DayColumn | undefined;
  readonly providers: readonly UsageSeries[];
  readonly loadingProviders: ReadonlySet<UsageProviderKind>;
  readonly format: (value: number) => string;
}) {
  const partial = providers.some((series) => loadingProviders.has(series.provider));
  return (
    <div
      ref={tooltipRef}
      className="surface-glass pointer-events-none absolute z-10 min-w-36 max-w-full rounded-xl border border-border/50 px-2.5 py-2 text-xs shadow-lg"
      style={{
        left: "var(--usage-tooltip-left, 0px)",
        top: "var(--usage-tooltip-top, 0px)",
      }}
    >
      <div className="mb-1 text-muted-foreground">{label}</div>
      {providers.map((series) => {
        const { label: providerLabel, driverKind } = usagePresentation(series);
        const key = usageSeriesKey(series);
        return (
          <div key={key} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <ProviderInstanceIcon
                driverKind={driverKind}
                displayName={providerLabel}
                iconClassName="size-3"
              />
              {providerLabel}
            </span>
            <span
              className={cn(
                "tabular-nums",
                loadingProviders.has(series.provider) ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {format(column?.bands.find((band) => usageSeriesKey(band) === key)?.value ?? 0)}
            </span>
          </div>
        );
      })}
      <div className="mt-1 flex items-center justify-between gap-3 border-t border-border pt-1">
        <span className="text-muted-foreground">
          <T>Total</T>
        </span>
        <span className={cn("tabular-nums", partial ? "text-muted-foreground" : "text-foreground")}>
          {format(column?.total ?? 0)}
        </span>
      </div>
    </div>
  );
}

function UsageChartPlot({
  periods,
  columns,
  stepX,
  providers,
  loadingProviders,
  format,
  formatTooltipPeriod,
  formatRange,
  onSelectRange,
  children,
}: {
  readonly periods: readonly string[];
  readonly columns: readonly DayColumn[];
  readonly stepX: number;
  readonly providers: readonly UsageSeries[];
  readonly loadingProviders: ReadonlySet<UsageProviderKind>;
  readonly format: (value: number) => string;
  readonly formatTooltipPeriod: (period: string) => string;
  readonly formatRange: (start: number, end: number) => string;
  readonly onSelectRange: ((start: number, end: number) => void) | undefined;
  readonly children: React.ReactNode;
}) {
  // The pointer's x as a fraction of the plot, so a period change re-derives the hovered bucket.
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverPositionRef = useRef<{ x: number; y: number } | null>(null);
  const [brush, setBrush] = useState<{
    readonly startX: number;
    readonly start: number;
    readonly end: number;
    readonly dragging: boolean;
  } | null>(null);
  const selectable = onSelectRange !== undefined && periods.length > 1;
  const indexAt = (fraction: number) =>
    Math.min(periods.length - 1, Math.round(fraction * (periods.length - 1)));
  const hoverIndex =
    hoverFraction === null || periods.length === 0 || brush?.dragging === true
      ? null
      : indexAt(hoverFraction);

  const positionTooltip = () => {
    const plot = plotRef.current;
    const tooltip = tooltipRef.current;
    const hoverPosition = hoverPositionRef.current;
    if (plot === null || tooltip === null || hoverPosition === null) return;

    const gap = 12;
    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;
    const plotWidth = plot.clientWidth;
    const plotHeight = plot.clientHeight;
    const preferredLeft =
      hoverPosition.x + gap + tooltipWidth <= plotWidth
        ? hoverPosition.x + gap
        : hoverPosition.x - gap - tooltipWidth;
    const preferredTop =
      hoverPosition.y + gap + tooltipHeight <= plotHeight
        ? hoverPosition.y + gap
        : hoverPosition.y - gap - tooltipHeight;
    const left = Math.min(Math.max(0, preferredLeft), Math.max(0, plotWidth - tooltipWidth));
    const top = Math.min(Math.max(0, preferredTop), Math.max(0, plotHeight - tooltipHeight));
    plot.style.setProperty("--usage-tooltip-left", `${left}px`);
    plot.style.setProperty("--usage-tooltip-top", `${top}px`);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions the hover tooltip through plot CSS variables before paint and on ResizeObserver
  useLayoutEffect(() => {
    if (hoverIndex === null) return;
    positionTooltip();

    const plot = plotRef.current;
    const tooltip = tooltipRef.current;
    if (plot === null || tooltip === null) return;

    return observeResize([plot, tooltip], positionTooltip);
  }, [hoverIndex, positionTooltip]);

  const pointerFraction = (clientX: number) => {
    const bounds = plotRef.current?.getBoundingClientRect();
    if (bounds === undefined || bounds.width === 0) return null;
    return Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width));
  };

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const plot = plotRef.current;
    if (plot === null || periods.length === 0) return;
    const bounds = plot.getBoundingClientRect();
    if (bounds.width === 0) return;
    const localX = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
    const localY = Math.min(bounds.height, Math.max(0, event.clientY - bounds.top));
    if (brush !== null) {
      const dragging =
        brush.dragging || Math.abs(event.clientX - brush.startX) >= DRAG_THRESHOLD_PX;
      setBrush({ ...brush, end: indexAt(localX / bounds.width), dragging });
    }
    hoverPositionRef.current = { x: localX, y: localY };
    positionTooltip();
    setHoverFraction(localX / bounds.width);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!selectable || event.button !== 0) return;
    const fraction = pointerFraction(event.clientX);
    if (fraction === null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const index = indexAt(fraction);
    setBrush({ startX: event.clientX, start: index, end: index, dragging: false });
  };

  const handlePointerUp = () => {
    if (brush === null) return;
    setBrush(null);
    if (brush.dragging) {
      onSelectRange?.(Math.min(brush.start, brush.end), Math.max(brush.start, brush.end));
    }
  };

  const hoveredPeriod = hoverIndex === null ? undefined : periods[hoverIndex];
  const hoverX = periods.length === 1 ? VIEW_WIDTH / 2 : (hoverIndex ?? 0) * stepX;
  const selection =
    brush?.dragging === true
      ? (() => {
          const start = Math.min(brush.start, brush.end);
          const end = Math.max(brush.start, brush.end);
          const left = Math.max(0, (start - 0.5) * stepX);
          const right = Math.min(VIEW_WIDTH, (end + 0.5) * stepX);
          const total = columns
            .slice(start, end + 1)
            .reduce((sum, column) => sum + column.total, 0);
          return { start, end, left, right, total };
        })()
      : null;

  return (
    <div
      ref={plotRef}
      className={cn(
        "relative h-56 flex-1",
        selectable && "cursor-crosshair touch-none select-none",
      )}
      onPointerMove={handleMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setBrush(null)}
      onPointerLeave={() => {
        hoverPositionRef.current = null;
        setHoverFraction(null);
      }}
    >
      <svg
        className="h-full w-full"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden
      >
        {children}
        {selection === null ? null : (
          <g className="text-primary">
            <rect
              x={selection.left}
              y={0}
              width={selection.right - selection.left}
              height={VIEW_HEIGHT}
              fill="currentColor"
              fillOpacity={0.16}
            />
            {[selection.left, selection.right].map((x) => (
              <line
                key={x}
                x1={x}
                x2={x}
                y1={0}
                y2={VIEW_HEIGHT}
                stroke="currentColor"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        )}
        {hoverIndex === null ? null : (
          <line
            x1={hoverX}
            x2={hoverX}
            y1={PLOT_TOP}
            y2={VIEW_HEIGHT}
            stroke="currentColor"
            strokeWidth={1}
            className="text-muted-foreground"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>

      {selection === null ? null : (
        <div
          className="pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-md border border-primary/40 bg-popover px-2 py-1 text-xs shadow-md tabular-nums"
          style={
            // Anchor to the band edge nearest the plot's middle so the label stays inside the plot.
            selection.left + selection.right <= VIEW_WIDTH
              ? { left: `${(selection.left / VIEW_WIDTH) * 100}%` }
              : { right: `${100 - (selection.right / VIEW_WIDTH) * 100}%` }
          }
        >
          <span className="text-foreground">{formatRange(selection.start, selection.end)}</span>
          <span className="text-muted-foreground"> · {format(selection.total)}</span>
        </div>
      )}

      {hoverIndex === null || hoveredPeriod === undefined ? null : (
        <UsageChartTooltip
          tooltipRef={tooltipRef}
          label={formatTooltipPeriod(hoveredPeriod)}
          column={columns[hoverIndex]}
          providers={providers}
          loadingProviders={loadingProviders}
          format={format}
        />
      )}
    </div>
  );
}

export function UsageProviderChart({
  providers,
  series = providers.map((provider) => ({ provider })),
  loadingProviders = NONE_LOADING,
  days,
  daily,
  hours,
  hourly,
  metric,
  referenceTime,
  resolution,
  timeZone,
  hour12,
  onSelectRange,
}: UsageProviderChartProps) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const periods = resolution === "hour" ? hours : days;
  const totals: readonly (DailyTotals | HourlyTotals)[] = resolution === "hour" ? hourly : daily;
  const byPeriod = new Map(
    totals.map((entry) => ["hourStart" in entry ? entry.hourStart : entry.day, entry]),
  );
  const { columns, scale, paths, stepX } = buildChart(
    periods,
    byPeriod,
    metric,
    providers,
    loadingProviders,
    series,
  );

  const toY = (value: number) => valueToY(value, scale.max);
  const seriesClassName = (loading: boolean) =>
    cn("transition-opacity", loading && "opacity-40 delay-150");
  const format = (value: number) =>
    metric === "tokens" ? formatTokens(value, locale) : formatUsd(value, locale);
  const formatPeriod = (period: string) =>
    resolution === "hour"
      ? formatHourShort(period, timeZone, hour12, locale)
      : formatDayShort(period, locale);
  const formatTooltipPeriod = (period: string) =>
    resolution === "hour" && referenceTime !== undefined
      ? formatRelativeHourShort(period, referenceTime, timeZone, hour12, m, locale)
      : formatPeriod(period);
  // Matches the range the drag applies: whole days inclusive, or hours up to the last hour's end.
  const formatRange = (start: number, end: number) => {
    const first = periods[start] ?? "";
    const last = periods[end] ?? "";
    if (resolution === "hour") {
      const lastEnd = new Date(Date.parse(last) + 60 * 60 * 1000).toISOString();
      return `${formatHourShort(first, timeZone, hour12, locale)} – ${formatHourShort(lastEnd, timeZone, hour12, locale)}`;
    }
    return start === end
      ? formatDayShort(first, locale)
      : `${formatDayShort(first, locale)} – ${formatDayShort(last, locale)}`;
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <div aria-hidden className="relative h-56 w-14 shrink-0">
          {scale.labeled
            ? scale.ticks.map((tick) => (
                <span
                  key={tick}
                  className="absolute right-0 -translate-y-1/2 text-3xs text-muted-foreground tabular-nums"
                  style={{ top: `${(toY(tick) / VIEW_HEIGHT) * 100}%` }}
                >
                  {tick === 0 ? "0" : format(tick)}
                </span>
              ))
            : null}
        </div>

        <UsageChartPlot
          periods={periods}
          columns={columns}
          stepX={stepX}
          providers={series}
          loadingProviders={loadingProviders}
          format={format}
          formatTooltipPeriod={formatTooltipPeriod}
          formatRange={formatRange}
          onSelectRange={onSelectRange}
        >
          {scale.ticks.map((tick) => {
            const y = toY(tick);
            return (
              <line
                key={tick}
                x1={0}
                x2={VIEW_WIDTH}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeWidth={1}
                className="text-border"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}

          {paths.map((series) => (
            <path
              key={usageSeriesKey(series)}
              d={series.area}
              className={seriesClassName(series.loading)}
              fill={usagePresentation(series).color}
              fillOpacity={0.12}
            />
          ))}
          {paths.map((series) => (
            <path
              key={usageSeriesKey(series)}
              d={series.line}
              className={seriesClassName(series.loading)}
              fill="none"
              stroke={usagePresentation(series).color}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </UsageChartPlot>
      </div>

      <div
        aria-hidden
        className={cn(
          "flex pl-16 text-3xs text-muted-foreground uppercase",
          periods.length === 1 ? "justify-center" : "justify-between",
        )}
      >
        <span>{periods[0] === undefined ? "" : formatPeriod(periods[0])}</span>
        {periods.length === 1 ? null : (
          <>
            <span>
              {periods[Math.floor(periods.length / 2)] === undefined
                ? ""
                : formatPeriod(periods[Math.floor(periods.length / 2)] ?? "")}
            </span>
            <span>
              {periods[periods.length - 1] === undefined
                ? ""
                : formatPeriod(periods[periods.length - 1] ?? "")}
            </span>
          </>
        )}
      </div>

      {/* The plot and its axes are hover-only; this carries the same figures for screen readers.
          sr-only sits on a wrapper: Firefox does not clip a table's caption by the table's own box. */}
      <div className="sr-only">
        <table>
          <caption>
            {resolution === "hour"
              ? metric === "tokens"
                ? gt`Hourly processed tokens by provider`
                : gt`Hourly cost by provider`
              : metric === "tokens"
                ? gt`Daily processed tokens by provider`
                : gt`Daily cost by provider`}
          </caption>
          <thead>
            <tr>
              <th scope="col">{resolution === "hour" ? gt`Hour` : gt`Day`}</th>
              {series.map((entry) => (
                <th key={usageSeriesKey(entry)} scope="col">
                  {usagePresentation(entry).label}
                </th>
              ))}
              {series.length > 1 ? (
                <th scope="col">
                  <T>Total</T>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {periods.map((period, index) => {
              const column = columns[index];
              return (
                <tr key={period}>
                  <th scope="row">{formatTooltipPeriod(period)}</th>
                  {series.map((entry) => (
                    <td key={usageSeriesKey(entry)}>
                      {format(
                        column?.bands.find((band) => usageSeriesKey(band) === usageSeriesKey(entry))
                          ?.value ?? 0,
                      )}
                    </td>
                  ))}
                  {series.length > 1 ? <td>{format(column?.total ?? 0)}</td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
