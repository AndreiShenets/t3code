import type { FileDiffMetadata } from "@pierre/diffs";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PanelLeftRightDashedIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle-group";

const ENABLED_KEY = "t3code:centered-layout";
const MARGIN_KEY = "t3code:centered-layout-margin";
// VS Code's centered layout default: each margin takes 19.09% of the editor width.
const DEFAULT_MARGIN = 0.1909;
const MIN_CENTER_WIDTH = 400;

/* Custom properties inherit into the viewer's shadow roots. Single-column bodies (stacked
   diffs, new and deleted files in split view, plain files) take the centered margin; headers
   and split bodies take the "split" margin, which split view zeroes so headers stay aligned. */
export const CENTERED_LAYOUT_UNSAFE_CSS = `
pre {
  margin-inline: var(--t3-center-margin, 0px) !important;
}
[data-diffs-header],
pre[data-diff-type="split"] {
  margin-inline: var(--t3-center-split-margin, 0px) !important;
}
`;

export function useCenteredLayoutEnabled() {
  return useLocalStorage(ENABLED_KEY, false, Schema.Boolean);
}

export function CenteredLayoutToggle() {
  const gt = useGT();
  const [enabled, setEnabled] = useCenteredLayoutEnabled();
  const label = enabled ? gt`Disable centered layout` : gt`Enable centered layout`;
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          aria-label={label}
          variant="ghost"
          size="sm"
          pressed={enabled}
          onPressedChange={(pressed) => setEnabled(Boolean(pressed))}
        />
      }
      label={label}
    >
      <PanelLeftRightDashedIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

/** Split view leaves changed files full width, so only expanded new and deleted files stay centered. */
export function hasCenteredDiff(
  files: ReadonlyArray<{ fileDiff: FileDiffMetadata; collapsed?: boolean | undefined }>,
  layout: "stacked" | "split",
) {
  return files.some(
    ({ fileDiff, collapsed }) =>
      collapsed !== true &&
      (layout !== "split" || fileDiff.type === "new" || fileDiff.type === "deleted"),
  );
}

function findScroller(frame: HTMLElement) {
  let element = frame.firstElementChild;
  while (element && getComputedStyle(element).display === "contents") {
    element = element.firstElementChild;
  }
  return element;
}

function resolveMargin(width: number, ratio: number) {
  return Math.min(Math.max(0, ratio) * width, Math.max(0, (width - MIN_CENTER_WIDTH) / 2));
}

/**
 * Wraps a viewer whose first laid-out child is its scroll element, centering its files and drawing a
 * drag handle on each side of the column. Dragging either handle resizes both margins, as VS Code
 * does; double-click resets them.
 */
export function CenteredLayoutFrame({
  className,
  centerChangedFiles = true,
  resizable = true,
  children,
}: {
  className?: string;
  centerChangedFiles?: boolean;
  /** False when nothing is centered right now, such as when every file is collapsed. */
  resizable?: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const [enabled] = useCenteredLayoutEnabled();
  const [storedMargin, setStoredMargin] = useLocalStorage(
    MARGIN_KEY,
    DEFAULT_MARGIN,
    Schema.Number,
  );
  const [drag, setDrag] = useState<{ side: "left" | "right"; margin: number } | null>(null);
  const [width, setWidth] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the scroll element's content width, which the browser owns
  useEffect(() => {
    const frame = frameRef.current;
    if (!enabled || !frame) return;
    // The viewer may remount its scroll element, so read whichever one is current.
    const measure = () => setWidth((findScroller(frame) ?? frame).clientWidth);
    measure();
    return observeResize(frame, measure);
  }, [enabled]);

  const margin = enabled && width > 0 ? resolveMargin(width, drag?.margin ?? storedMargin) : 0;
  const style = {
    "--t3-center-margin": `${margin}px`,
    "--t3-center-split-margin": `${centerChangedFiles ? margin : 0}px`,
  } as CSSProperties;
  const showHandles = enabled && resizable && width > MIN_CENTER_WIDTH;

  const startDrag = (side: "left" | "right") => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const frameLeft = frameRef.current?.getBoundingClientRect().left ?? 0;
    let latest: number | null = null;
    const onMove = (moveEvent: PointerEvent) => {
      const x = moveEvent.clientX - frameLeft;
      const px = resolveMargin(width, Math.max(0, side === "left" ? x : width - x) / width);
      latest = px / width;
      setDrag({ side, margin: latest });
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      if (latest !== null) setStoredMargin(latest);
      setDrag(null);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  };
  const reset = () => setStoredMargin(DEFAULT_MARGIN);

  return (
    <div ref={frameRef} className={cn("relative", className)} style={style}>
      {children}
      {showHandles
        ? (["left", "right"] as const).map((side) => (
            <div
              key={side}
              role="separator"
              aria-orientation="vertical"
              aria-label={gt`Resize centered layout`}
              className={cn(
                "absolute inset-y-0 z-20 w-1.5 -translate-x-1/2 cursor-col-resize touch-none transition-colors hover:bg-primary/40",
                drag !== null && "bg-primary/40",
              )}
              style={{
                left: side === "left" ? margin : width - margin,
              }}
              onPointerDown={startDrag(side)}
              onDoubleClick={reset}
            />
          ))
        : null}
    </div>
  );
}
