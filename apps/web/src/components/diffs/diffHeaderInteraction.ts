import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { getDiffHeaderFileKey } from "./diffHeaderClick";

export function diffHeaderToggleFileKey(event: Event): string | null {
  // Pierre's headers live in a shadow root; event.target only identifies the host.
  const path = event.composedPath();
  for (const node of path) {
    if (!isElementOfAnyWindow(node)) continue;
    if (
      node.matches("button, a") ||
      node.hasAttribute("data-title") ||
      node.hasAttribute("data-prev-name") ||
      node.hasAttribute("data-viewed-toggle")
    ) {
      return null;
    }
    if (node.hasAttribute("data-diffs-header")) {
      return getDiffHeaderFileKey(node);
    }
  }
  return null;
}
