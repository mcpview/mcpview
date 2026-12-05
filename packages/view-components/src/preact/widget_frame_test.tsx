/** @jsxImportSource preact */

import { assertEquals, assertThrows } from "@std/assert";
import { render } from "preact";
import { act } from "preact/test-utils";
import {
  defineWidgetLayout,
  defineWidgetSizeContext,
  WIDGET_SIZE_CONTEXT_KEY,
} from "@mcpview/contracts";
import { ViewComponentError } from "../errors.ts";
import { bySize, type WidgetFill } from "../layout/widget-size.ts";
import { WidgetFrame } from "./widget-frame.tsx";

const CHART = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });

Deno.test({
  name: "WidgetFrame bounds an elastic widget on the preset the host names",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      act(() =>
        render(
          <WidgetFrame
            layout={CHART}
            hostContext={{ [WIDGET_SIZE_CONTEXT_KEY]: defineWidgetSizeContext("chart", "medium") }}
            fill="elastic"
            header={<h2>Peak temperature</h2>}
            footer={<p>Provenance</p>}
          >
            {(widget) => bySize(widget.size, { small: "peak", medium: "chart", large: "detail" })}
          </WidgetFrame>,
          root,
        )
      );
      const frame = root.firstElementChild as HTMLElement;
      assertEquals(frame.className, "mcp-view-widget");
      assertEquals(frame.dataset.widgetKind, "chart");
      assertEquals(frame.dataset.widgetSize, "medium");
      assertEquals(frame.dataset.widgetSource, "host");
      assertEquals(frame.dataset.widgetFill, "elastic");
      assertEquals(frame.style.height, "330px");
      assertEquals(frame.style.maxHeight || "", "");
      assertEquals(
        [...frame.children].map((child) => child.className),
        ["mcp-view-widget-header", "mcp-view-widget-body", "mcp-view-widget-footer"],
      );
      assertEquals(frame.querySelector(".mcp-view-widget-body")?.textContent, "chart");
    });
  },
});

Deno.test({
  name: "WidgetFrame caps an intrinsic widget and renders no empty slot",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      act(() =>
        render(
          <WidgetFrame
            layout={defineWidgetLayout({ kind: "stat", sizes: ["small", "large"] })}
            hostContext={{ containerDimensions: { width: 380 } }}
            fill="intrinsic"
          >
            <span>42 °C</span>
          </WidgetFrame>,
          root,
        )
      );
      const frame = root.firstElementChild as HTMLElement;
      assertEquals(frame.dataset.widgetKind, "stat");
      assertEquals(frame.dataset.widgetSize, "small");
      assertEquals(frame.dataset.widgetSource, "width");
      assertEquals(frame.style.maxHeight, "160px");
      assertEquals(frame.style.height || "", "");
      assertEquals(frame.children.length, 1);
      assertEquals(frame.textContent, "42 °C");
    });
  },
});

Deno.test({
  name: "WidgetFrame without a host key or width renders the largest size of the layout",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      act(() =>
        render(<WidgetFrame layout={CHART} hostContext={{}} fill="elastic">x</WidgetFrame>, root)
      );
      const frame = root.firstElementChild as HTMLElement;
      assertEquals([frame.dataset.widgetSize, frame.dataset.widgetSource], ["large", "default"]);
      assertEquals(frame.style.height, "500px");
    });
  },
});

Deno.test({
  name: "WidgetFrame refuses an unknown fill with a coded error",
  permissions: { read: true, env: true, run: true },
  async fn() {
    await withDom((root) => {
      const error = assertThrows(
        () =>
          render(
            <WidgetFrame layout={CHART} hostContext={{}} fill={"auto" as WidgetFill}>
              x
            </WidgetFrame>,
            root,
          ),
        ViewComponentError,
      );
      assertEquals(error.code, "WIDGET_SIZE_INVALID_ARGUMENT");
      assertEquals(error.context.field, "/fill");
    });
  },
});

async function withDom(run: (root: HTMLElement) => void): Promise<void> {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML("<html><body><div id=root></div></body></html>");
  const previous = globalThis.document;
  const root = dom.document.getElementById("root") as unknown as HTMLElement;
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.document });
  try {
    run(root);
  } finally {
    act(() => render(null, root));
    Object.defineProperty(globalThis, "document", { configurable: true, value: previous });
  }
}
