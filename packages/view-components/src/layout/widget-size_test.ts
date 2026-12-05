import { assert, assertEquals, assertStrictEquals, assertThrows } from "@std/assert";
import {
  defineWidgetLayout,
  defineWidgetSizeContext,
  WIDGET_SIZE_CONTEXT_KEY,
  WIDGET_SIZE_PRESETS,
  WidgetLayoutError,
  type WidgetSizePreset,
} from "@mcpview/contracts";
import { ViewComponentError } from "../errors.ts";
import { bySize, resolveWidgetSize, widgetBoundsStyle, type WidgetFill } from "./widget-size.ts";

const STAT = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] });
const CHART = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });

function host(kind: "stat" | "chart" | "table", size: "small" | "medium" | "large") {
  return { [WIDGET_SIZE_CONTEXT_KEY]: defineWidgetSizeContext(kind, size) };
}

function throwsCode(fn: () => unknown, code: string): ViewComponentError {
  const error = assertThrows(fn, ViewComponentError);
  assertEquals(error.code, code);
  return error;
}

Deno.test("the host size key wins over any width", () => {
  for (const width of [null, 120, 380, 640, 960, 4000]) {
    assertEquals(
      resolveWidgetSize({
        layout: CHART,
        hostContext: host("chart", "small"),
        containerWidth: width,
      }),
      { size: "small", preset: WIDGET_SIZE_PRESETS.chart[0], source: "host" },
    );
  }
});

Deno.test("stat medium and stat large share 640 px and only the host key tells them apart", () => {
  const medium = resolveWidgetSize({
    layout: STAT,
    hostContext: host("stat", "medium"),
    containerWidth: 640,
  });
  const large = resolveWidgetSize({
    layout: STAT,
    hostContext: host("stat", "large"),
    containerWidth: 640,
  });
  assertEquals([medium.size, medium.preset.maxHeight, medium.source], ["medium", 160, "host"]);
  assertEquals([large.size, large.preset.maxHeight, large.source], ["large", 330, "host"]);
  // Without the key, 640 is ambiguous: medium, and the source says so.
  assertEquals(resolveWidgetSize({ layout: STAT, hostContext: {}, containerWidth: 640 }), {
    size: "medium",
    preset: WIDGET_SIZE_PRESETS.stat[1],
    source: "width-ambiguous",
  });
});

Deno.test("without the host key the nearest width wins, the wider one on a tie", () => {
  const size = (width: number) =>
    resolveWidgetSize({ layout: CHART, hostContext: undefined, containerWidth: width });
  assertEquals(size(510).size, "medium"); // 130 px from 380 and from 640
  assertEquals(size(510).source, "width");
  assertEquals(size(509).size, "small");
  assertEquals(size(800).size, "large"); // 160 px from 640 and from 960
  assertEquals(size(799).size, "medium");
  assertEquals(size(1).size, "small");
  assertEquals(size(5000).size, "large");
  // Only the layout's own presets compete: 640 is nearer 380 than 960.
  const twoSizes = defineWidgetLayout({ kind: "chart", sizes: ["small", "large"] });
  assertEquals(
    resolveWidgetSize({ layout: twoSizes, hostContext: null, containerWidth: 640 }).size,
    "small",
  );
  assertEquals(
    resolveWidgetSize({ layout: twoSizes, hostContext: null, containerWidth: 670 }).size,
    "large",
  );
  // Stat small and large only: 640 matches one preset, no ambiguity.
  const statEnds = defineWidgetLayout({ kind: "stat", sizes: ["small", "large"] });
  assertEquals(
    resolveWidgetSize({ layout: statEnds, hostContext: null, containerWidth: 640 }),
    { size: "large", preset: WIDGET_SIZE_PRESETS.stat[2], source: "width" },
  );
});

Deno.test("with neither host key nor width the largest size of the layout is the default", () => {
  assertEquals(resolveWidgetSize({ layout: CHART, hostContext: {}, containerWidth: null }), {
    size: "large",
    preset: WIDGET_SIZE_PRESETS.chart[2],
    source: "default",
  });
  const small = defineWidgetLayout({ kind: "table", sizes: ["small", "medium"] });
  assertEquals(
    resolveWidgetSize({ layout: small, hostContext: "not a context", containerWidth: null }).size,
    "medium",
  );
  // A width of 0 or below is no width, without an exception.
  for (const width of [0, -1, -640]) {
    assertEquals(
      resolveWidgetSize({ layout: CHART, hostContext: {}, containerWidth: width }).source,
      "default",
    );
  }
});

Deno.test("a host size the layout does not declare throws WIDGET_SIZE_UNSUPPORTED", () => {
  const layout = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium"] });
  const error = throwsCode(
    () => resolveWidgetSize({ layout, hostContext: host("chart", "large"), containerWidth: 960 }),
    "WIDGET_SIZE_UNSUPPORTED",
  );
  assertEquals(error.context, { kind: "chart", observed: "large", allowed: ["small", "medium"] });
  assertEquals(error.recovery, "Ask the host to place the chart widget at one of: small, medium.");
});

Deno.test("a host size key of another kind throws WIDGET_KIND_MISMATCH", () => {
  const layout = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium"] });
  const error = throwsCode(
    () => resolveWidgetSize({ layout, hostContext: host("table", "small"), containerWidth: 380 }),
    "WIDGET_KIND_MISMATCH",
  );
  assertEquals(error.context, { observed: "table", expected: "chart" });
  assertEquals(
    error.recovery,
    "Give the view a layout of kind table, the kind named by the host size key.",
  );
});

Deno.test("an invalid layout, host key or width fails before any decision", () => {
  assertThrows(
    () =>
      resolveWidgetSize({
        layout: { version: 1, kind: "chart", sizes: [] } as never,
        hostContext: {},
        containerWidth: 640,
      }),
    WidgetLayoutError,
  );
  assertThrows(
    () =>
      resolveWidgetSize({
        layout: CHART,
        hostContext: { [WIDGET_SIZE_CONTEXT_KEY]: { version: 1, kind: "chart", size: "huge" } },
        containerWidth: 640,
      }),
    WidgetLayoutError,
  );
  for (const width of [Number.NaN, Infinity, "640", undefined]) {
    const error = throwsCode(
      () =>
        resolveWidgetSize({
          layout: CHART,
          hostContext: {},
          containerWidth: width as unknown as number,
        }),
      "WIDGET_SIZE_INVALID_ARGUMENT",
    );
    assertEquals(error.context.field, "/input/containerWidth");
  }
  throwsCode(() => resolveWidgetSize(null as never), "WIDGET_SIZE_INVALID_ARGUMENT");
});

Deno.test("the resolved size is frozen and carries the contracts preset itself", () => {
  const resolved = resolveWidgetSize({ layout: CHART, hostContext: {}, containerWidth: 960 });
  assert(Object.isFrozen(resolved));
  assertStrictEquals(resolved.preset, WIDGET_SIZE_PRESETS.chart[2]);
});

Deno.test("bySize reads one entry of a complete table", () => {
  const rows = { small: 3, medium: 6, large: 12 };
  assertEquals(bySize("small", rows), 3);
  assertEquals(bySize("large", rows), 12);
  assertEquals(bySize("medium", { small: "a", medium: undefined, large: "c" }), undefined);
  let error = throwsCode(
    () => bySize("large", { small: 1, medium: 2 } as never),
    "WIDGET_SIZE_INVALID_ARGUMENT",
  );
  assertEquals(error.context.field, "/values/large");
  error = throwsCode(() => bySize("huge" as never, rows), "WIDGET_SIZE_INVALID_ARGUMENT");
  assertEquals(error.context.allowed, ["small", "medium", "large"]);
});

Deno.test("widgetBoundsStyle: elastic fills the maximum height, intrinsic only caps it", () => {
  const preset = WIDGET_SIZE_PRESETS.chart[1];
  assertEquals(widgetBoundsStyle(preset, "elastic"), { height: "330px" });
  assertEquals(widgetBoundsStyle(preset, "intrinsic"), { maxHeight: "330px" });
  assert(Object.isFrozen(widgetBoundsStyle(preset, "elastic")));
  let error = throwsCode(
    () => widgetBoundsStyle(preset, "auto" as WidgetFill),
    "WIDGET_SIZE_INVALID_ARGUMENT",
  );
  assertEquals(error.context.allowed, ["elastic", "intrinsic"]);
  error = throwsCode(
    () =>
      widgetBoundsStyle({ size: "small", width: 380, maxHeight: 0 } as WidgetSizePreset, "elastic"),
    "WIDGET_SIZE_INVALID_ARGUMENT",
  );
  assertEquals(error.context.field, "/preset");
});
