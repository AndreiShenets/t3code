import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { RiderIcon } from "../JetBrainsIcons";
import { DiffFileHeaderActions } from "./DiffFileHeaderActions";
import { diffHeaderToggleFileKey } from "./diffHeaderInteraction";

describe("diff file header interactions across the shadow boundary", () => {
  async function setup() {
    await using stack = new AsyncDisposableStack();
    const toggle = vi.fn();
    const open = vi.fn();
    const openEditor = vi.fn();
    const container = document.createElement("div");
    stack.defer(() => container.remove());
    document.body.append(container);
    const shadow = container.attachShadow({ mode: "open" });
    const fileKey = "file-1";
    const prefix = document.createElement("span");
    prefix.slot = "header-prefix";
    prefix.dataset.diffFileKey = fileKey;
    container.append(prefix);
    container.addEventListener(
      "click",
      (event) => {
        const key = diffHeaderToggleFileKey(event);
        if (key !== null) toggle(key);
      },
      true,
    );
    const host = document.createElement("div");
    shadow.append(host);
    stack.use(
      await render(
        <TooltipProvider>
          <div data-diffs-header>
            <slot name="header-prefix" />
            <button aria-label="Collapse diff" onClick={() => toggle(fileKey)}>
              Chevron
            </button>
            <span data-prev-name>
              <span>src/old.ts</span>
            </span>
            <span data-title>
              <span>src/new.ts</span>
            </span>
            <DiffFileHeaderActions
              filePath="src/new.ts"
              onOpenFile={open}
              editorAction={{
                Icon: RiderIcon,
                label: "Open in Rider",
                iconClassName: "",
                disabled: false,
                onOpen: openEditor,
              }}
            />
            <label data-viewed-toggle>
              <input type="checkbox" />
              Viewed
            </label>
            <span data-stat>+1 -1</span>
          </div>
          <div data-body>Code</div>
        </TooltipProvider>,
        { container: host },
      ),
    );
    async function click(selector: string) {
      const target = shadow.querySelector<HTMLElement>(selector);
      expect(target).not.toBeNull();
      await act(async () => target!.click());
    }
    const environment = stack.move();
    return {
      shadow,
      toggle,
      open,
      openEditor,
      click,
      [Symbol.asyncDispose]: () => environment.disposeAsync(),
    };
  }

  it("leaves both names inert, including their nested text", async () => {
    await using screen = await setup();
    const { click, toggle, open } = screen;
    await click("[data-title] span");
    await click("[data-prev-name] span");
    expect(toggle).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("toggles the header outside the name and toggles the chevron only once", async () => {
    await using screen = await setup();
    const { click, toggle } = screen;
    await click("[data-stat]");
    expect(toggle.mock.calls).toEqual([["file-1"]]);
    await click('[aria-label="Collapse diff"]');
    expect(toggle.mock.calls).toEqual([["file-1"], ["file-1"]]);
  });

  it("opens the file without collapsing its diff", async () => {
    await using screen = await setup();
    const { click, toggle, open } = screen;
    await click('[aria-label="Open file"]');
    expect(open).toHaveBeenCalledExactlyOnceWith("src/new.ts");
    expect(toggle).not.toHaveBeenCalled();
  });

  it("copies the path without opening or collapsing the file", async () => {
    await using screen = await setup();
    const { click, toggle, open } = screen;
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click('[aria-label="Copy file path"]');
    expect(write).toHaveBeenCalledExactlyOnceWith("src/new.ts");
    expect(toggle).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the external editor without opening the integrated editor or collapsing the diff", async () => {
    await using screen = await setup();
    await screen.click('[aria-label="Open in Rider"]');
    expect(screen.openEditor).toHaveBeenCalledExactlyOnceWith();
    expect(screen.open).not.toHaveBeenCalled();
    expect(screen.toggle).not.toHaveBeenCalled();
  });

  it("leaves viewed toggles and the code body alone", async () => {
    await using screen = await setup();
    const { click, toggle, open, shadow } = screen;
    await click("[data-viewed-toggle] input");
    await click("[data-body]");
    expect(shadow.querySelector<HTMLInputElement>("input")?.checked).toBe(true);
    expect(toggle).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
