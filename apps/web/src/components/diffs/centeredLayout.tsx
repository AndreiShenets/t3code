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
const MARGINS_KEY = "t3code:centered-layout-margins";
const MarginsSchema = Schema.Struct({ left: Schema.Number, right: Schema.Number });
type Margins = typeof MarginsSchema.Type;
// VS Code's centered layout default: each margin takes 19.09% of the editor width.
const DEFAULT_MARGINS: Margins = { left: 0.1909, right: 0.1909 };
const MIN_CENTER_WIDTH = 400;

/* Custom properties inherit into the viewer's shadow roots. Single-column bodies (stacked
   diffs, new and deleted files in split view, plain files) take the centered margins; split
   bodies and changed-file headers take the "changed" margins, which split view zeroes. */
export const CENTERED_LAYOUT_UNSAFE_CSS = `
[data-diffs-header],
pre {
  margin-inline: var(--t3-center-left, 0px) var(--t3-center-right, 0px) !important;
}
[data-diffs-header]:not([data-change-type="new"], [data-change-type="deleted"]),
pre[data-diff-type="split"] {
  margin-inline: var(--t3-center-changed-left, 0px) var(--t3-center-changed-right, 0px) !important;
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

function findScroller(frame: HTMLElement) {
  let element = frame.firstElementChild;
  while (element && getComputedStyle(element).display === "contents") {
    element = element.firstElementChild;
  }
  return element;
}

function resolveMargins(width: number, margins: Margins) {
  const left = Math.max(0, margins.left) * width;
  const right = Math.max(0, margins.right) * width;
  const available = width - MIN_CENTER_WIDTH;
  if (available <= 0) return { left: 0, right: 0 };
  if (left + right <= available) return { left, right };
  const scale = available / (left + right);
  return { left: left * scale, right: right * scale };
}

/**
 * Wraps a viewer whose first laid-out child is its scroll element, centering its files and drawing a
 * drag handle on each side of the column. Dragging moves one margin; double-click resets both.
 */
export function CenteredLayoutFrame({
  className,
  centerChangedFiles = true,
  children,
}: {
  className?: string;
  centerChangedFiles?: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const [enabled] = useCenteredLayoutEnabled();
  const [storedMargins, setStoredMargins] = useLocalStorage(
    MARGINS_KEY,
    DEFAULT_MARGINS,
    MarginsSchema,
  );
  const [drag, setDrag] = useState<{ side: "left" | "right"; margins: Margins } | null>(null);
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

  const margins = drag?.margins ?? storedMargins;
  const resolved = enabled && width > 0 ? resolveMargins(width, margins) : { left: 0, right: 0 };
  const changed = centerChangedFiles ? resolved : { left: 0, right: 0 };
  const style = {
    "--t3-center-left": `${resolved.left}px`,
    "--t3-center-right": `${resolved.right}px`,
    "--t3-center-changed-left": `${changed.left}px`,
    "--t3-center-changed-right": `${changed.right}px`,
  } as CSSProperties;
  const showHandles = enabled && width > MIN_CENTER_WIDTH;

  const startDrag = (side: "left" | "right") => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const frameLeft = frameRef.current?.getBoundingClientRect().left ?? 0;
    // Drag from what is painted, so a margin squeezed by the minimum width does not jump.
    const start = { left: resolved.left / width, right: resolved.right / width };
    let latest = start;
    const onMove = (moveEvent: PointerEvent) => {
      const x = moveEvent.clientX - frameLeft;
      const other = side === "left" ? start.right * width : start.left * width;
      const max = Math.max(0, width - other - MIN_CENTER_WIDTH);
      const px = Math.min(max, Math.max(0, side === "left" ? x : width - x));
      latest = { ...start, [side]: px / width };
      setDrag({ side, margins: latest });
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      if (latest !== start) setStoredMargins(latest);
      setDrag(null);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  };
  const reset = () => setStoredMargins(DEFAULT_MARGINS);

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
                drag?.side === side && "bg-primary/40",
              )}
              style={{
                left: side === "left" ? resolved.left : width - resolved.right,
              }}
              onPointerDown={startDrag(side)}
              onDoubleClick={reset}
            />
          ))
        : null}
    </div>
  );
}
