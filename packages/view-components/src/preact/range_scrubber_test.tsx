/** @jsxImportSource preact */

import { assertEquals, assertThrows } from "@std/assert";
import { render } from "preact";
import { RangeScrubber } from "./range-scrubber.tsx";

async function withDom(fn: (root: HTMLElement) => void): Promise<void> {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML("<html><body><div id=root></div></body></html>");
  const previousDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.document });
  try {
    fn(dom.document.getElementById("root") as unknown as HTMLElement);
  } finally {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: previousDocument,
    });
  }
}

Deno.test({
  name:
    "RangeScrubber renders native range input, step buttons, quick-jump actions, markers, and bounds",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      const changes: number[] = [];
      render(
        <RangeScrubber
          label="Layer 10 / 40 · Z = 2.00 mm"
          ariaLabel="Z-height layer selector"
          valueText="Layer 10 of 40, height 2.00 mm"
          value={2}
          min={0}
          max={10}
          minLabel="Z 0.20 mm"
          centerLabel="11 sampled layers"
          maxLabel="Z 8.00 mm"
          markers={[
            { id: "sup-1", positionPct: 20, tone: "warning" },
            { id: "brg-1", positionPct: 60, tone: "info", emphasized: true },
          ]}
          actions={[
            { id: "support", label: "Support", value: 2, pressed: true },
            { id: "bridge", label: "Bridge", value: 6, pressed: false },
          ]}
          onChange={(next) => changes.push(next)}
        />,
        root,
      );

      const input = root.querySelector('input[type="range"]') as HTMLInputElement;
      const label = root.querySelector("label.mcp-view-scrubber-heading");
      assertEquals(label?.getAttribute("for"), input.id);
      assertEquals(input.getAttribute("aria-label"), "Z-height layer selector");
      assertEquals(input.getAttribute("aria-valuetext"), "Layer 10 of 40, height 2.00 mm");
      assertEquals(input.getAttribute("min"), "0");
      assertEquals(input.getAttribute("max"), "10");

      const markers = [...root.querySelectorAll(".mcp-view-scrubber-marker")];
      assertEquals(markers.length, 2);
      assertEquals(markers[0].getAttribute("data-tone"), "warning");
      assertEquals(markers[1].getAttribute("data-emphasized"), "true");

      const buttons = [...root.querySelectorAll("button.mcp-view-button")] as HTMLButtonElement[];
      assertEquals(buttons.map((b) => b.textContent), ["Prev", "Next", "Support", "Bridge"]);

      buttons[0].click(); // Prev -> 1
      buttons[1].click(); // Next -> 3
      buttons[3].click(); // Bridge -> 6
      assertEquals(changes, [1, 3, 6]);

      const bounds = [...root.querySelectorAll(".mcp-view-scrubber-bounds span")];
      assertEquals(bounds.map((el) => el.textContent), [
        "Z 0.20 mm",
        "11 sampled layers",
        "Z 8.00 mm",
      ]);
    });
  },
});

Deno.test({
  name: "RangeScrubber compact mode hides quick-jump actions while preserving Prev/Next",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      render(
        <RangeScrubber
          label="Layer 1 / 40"
          valueText="Layer 1"
          value={0}
          min={0}
          max={5}
          compact
          actions={[{ id: "jump", label: "Support", value: 3 }]}
          onChange={() => {}}
        />,
        root,
      );

      const buttons = [...root.querySelectorAll("button.mcp-view-button")] as HTMLButtonElement[];
      assertEquals(buttons.map((b) => b.textContent), ["Prev", "Next"]);
      assertEquals(buttons[0].disabled, true);
      assertEquals(buttons[1].disabled, false);
    });
  },
});

Deno.test("RangeScrubber rejects invalid bounds, step, or marker percentages", () => {
  assertThrows(
    () =>
      RangeScrubber({
        label: "Bad",
        valueText: "0",
        value: 0,
        min: 10,
        max: 5,
        onChange: () => {},
      }),
    RangeError,
    "greater than or equal to min",
  );
  assertThrows(
    () =>
      RangeScrubber({
        label: "Bad step",
        valueText: "0",
        value: 0,
        min: 0,
        max: 10,
        step: 0,
        onChange: () => {},
      }),
    RangeError,
    "positive finite",
  );
  assertThrows(
    () =>
      RangeScrubber({
        label: "Bad marker",
        valueText: "0",
        value: 0,
        min: 0,
        max: 10,
        markers: [{ positionPct: 105 }],
        onChange: () => {},
      }),
    RangeError,
    "[0, 100]",
  );
});
