/** @jsxImportSource preact */

import { assertEquals, assertThrows } from "@std/assert";
import { render } from "preact";
import {
  StackedDistributionBar,
  type StackedDistributionRow,
} from "./stacked-distribution-bar.tsx";

const SAMPLE_ROWS: readonly StackedDistributionRow[] = [
  {
    id: "time",
    label: "Time",
    segments: [
      {
        id: "perimeter",
        label: "Perimeter",
        sharePct: 62,
        shareLabel: "62.0%",
        valueLabel: "18m 10s",
        inlineLabel: "62%",
        tone: "accent",
      },
      {
        id: "support",
        label: "Support",
        sharePct: 28,
        shareLabel: "28.0%",
        valueLabel: "8m 12s",
        inlineLabel: "28%",
        tone: "warning",
      },
      {
        id: "infill",
        label: "Infill",
        sharePct: 10,
        shareLabel: "10.0%",
        color: "var(--custom-infill)",
      },
    ],
  },
  {
    id: "material",
    label: "Material",
    segments: [
      {
        id: "perimeter",
        label: "Perimeter",
        sharePct: 50,
        shareLabel: "50.0%",
        tone: "accent",
      },
      {
        id: "infill",
        label: "Infill",
        sharePct: 50,
        shareLabel: "50.0%",
        color: "var(--custom-infill)",
      },
    ],
  },
];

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
    "StackedDistributionBar renders interactive segments, focus states, and deduplicated legend",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      const selected: string[] = [];
      render(
        <StackedDistributionBar
          label="Print overhead"
          rows={SAMPLE_ROWS}
          focusedId="support"
          onSelect={(id) => selected.push(id)}
        />,
        root,
      );

      assertEquals(root.querySelectorAll(".mcp-view-stacked-bar-row").length, 2);
      const buttons = [...root.querySelectorAll("button.mcp-view-stacked-bar-segment")];
      assertEquals(buttons.length, 5);

      const supportBtn = buttons.find((el) => el.getAttribute("aria-pressed") === "true");
      assertEquals(supportBtn?.getAttribute("data-focused"), "true");
      assertEquals(supportBtn?.getAttribute("data-dimmed"), "false");
      assertEquals(
        supportBtn?.querySelector(".mcp-view-stacked-bar-segment-label")?.textContent,
        "28%",
      );

      const dimmed = buttons.filter((el) => el.getAttribute("data-dimmed") === "true");
      assertEquals(dimmed.length, 4);

      // Deduplicated legend across both rows: perimeter, support, infill
      const legendBtns = [...root.querySelectorAll("button.mcp-view-stacked-bar-legend-item")];
      assertEquals(legendBtns.length, 3);
      assertEquals(legendBtns.map((el) => el.textContent), ["Perimeter", "Support", "Infill"]);

      (buttons[0] as HTMLButtonElement).click();
      (legendBtns[2] as HTMLButtonElement).click();
      assertEquals(selected, ["perimeter", "infill"]);
    });
  },
});

Deno.test({
  name:
    "StackedDistributionBar degrades to static spans when onSelect is omitted and hides legend when requested",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      render(
        <StackedDistributionBar
          label="Read-only shares"
          rows={[SAMPLE_ROWS[0]]}
          showLegend={false}
        />,
        root,
      );

      assertEquals(root.querySelectorAll("button").length, 0);
      assertEquals(root.querySelectorAll("span.mcp-view-stacked-bar-segment").length, 3);
      assertEquals(root.querySelectorAll(".mcp-view-stacked-bar-legend").length, 0);
    });
  },
});

Deno.test("StackedDistributionBar rejects invalid sharePct values", () => {
  assertThrows(
    () =>
      StackedDistributionBar({
        label: "Bad",
        rows: [{
          id: "r",
          label: "R",
          segments: [{ id: "a", label: "A", sharePct: Number.NaN, shareLabel: "NaN%" }],
        }],
      }),
    TypeError,
    "finite",
  );
  assertThrows(
    () =>
      StackedDistributionBar({
        label: "Out of bounds",
        rows: [{
          id: "r",
          label: "R",
          segments: [{ id: "a", label: "A", sharePct: 120, shareLabel: "120%" }],
        }],
      }),
    RangeError,
    "[0, 100]",
  );
});
