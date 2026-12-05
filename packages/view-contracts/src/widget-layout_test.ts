import {
  assert,
  assertEquals,
  assertInstanceOf,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import {
  defineWidgetLayout,
  defineWidgetSizeContext,
  parseWidgetLayout,
  readWidgetSizeContext,
  WIDGET_GUTTER_PX,
  WIDGET_KINDS,
  WIDGET_LAYOUT_ERROR_CODES,
  WIDGET_SIZE_CONTEXT_KEY,
  WIDGET_SIZE_PRESETS,
  WIDGET_SIZES,
  type WidgetKind,
  WidgetLayoutError,
  type WidgetLayoutErrorCode,
  widgetLayoutPresets,
  widgetLayoutWidths,
  type WidgetSize,
  widgetSizePreset,
} from "./widget-layout.ts";

function expectError(fn: () => unknown, code: WidgetLayoutErrorCode): WidgetLayoutError {
  const error = assertThrows(fn, WidgetLayoutError);
  assertEquals(error.code, code);
  return error;
}

Deno.test("the preset grid is frozen at 380/640/960 with stat ceilings 160/160/330", () => {
  assertEquals(WIDGET_KINDS, ["stat", "table", "chart", "diagram"]);
  assertEquals(WIDGET_SIZES, ["small", "medium", "large"]);
  assertEquals(WIDGET_GUTTER_PX, 10);
  const grid = Object.fromEntries(
    WIDGET_KINDS.map((kind) => [
      kind,
      WIDGET_SIZE_PRESETS[kind].map(({ size, width, maxHeight }) =>
        `${size} ${width}x${maxHeight}`
      ),
    ]),
  );
  assertEquals(grid, {
    stat: ["small 380x160", "medium 640x160", "large 640x330"],
    table: ["small 380x330", "medium 640x330", "large 960x500"],
    chart: ["small 380x330", "medium 640x330", "large 960x500"],
    diagram: ["small 380x330", "medium 640x330", "large 960x500"],
  });
});

Deno.test("every kind has three presets in canonical order with non-decreasing widths and heights", () => {
  for (const kind of WIDGET_KINDS) {
    const presets = WIDGET_SIZE_PRESETS[kind];
    assertEquals(presets.length, 3);
    assertEquals(presets.map((preset) => preset.size), [...WIDGET_SIZES]);
    for (const preset of presets) assert([380, 640, 960].includes(preset.width));
    for (let index = 1; index < presets.length; index++) {
      assert(presets[index].width >= presets[index - 1].width, `${kind} widths decrease`);
      assert(presets[index].maxHeight >= presets[index - 1].maxHeight, `${kind} heights decrease`);
    }
  }
});

Deno.test("constants, presets and preset lists are frozen", () => {
  for (
    const value of [WIDGET_KINDS, WIDGET_SIZES, WIDGET_SIZE_PRESETS, WIDGET_LAYOUT_ERROR_CODES]
  ) {
    assert(Object.isFrozen(value));
  }
  for (const kind of WIDGET_KINDS) {
    assert(Object.isFrozen(WIDGET_SIZE_PRESETS[kind]));
    for (const preset of WIDGET_SIZE_PRESETS[kind]) assert(Object.isFrozen(preset));
  }
});

Deno.test("widgetSizePreset returns the preset object of the grid", () => {
  for (const kind of WIDGET_KINDS) {
    for (const [index, size] of WIDGET_SIZES.entries()) {
      assertStrictEquals(widgetSizePreset(kind, size), WIDGET_SIZE_PRESETS[kind][index]);
    }
  }
  expectError(() => widgetSizePreset("map" as WidgetKind, "small"), "WIDGET_LAYOUT_UNKNOWN_KIND");
  expectError(() => widgetSizePreset("stat", "huge" as WidgetSize), "WIDGET_LAYOUT_UNKNOWN_SIZE");
});

Deno.test("defineWidgetLayout normalizes sizes to canonical order and freezes the layout", () => {
  const layout = defineWidgetLayout({ kind: "chart", sizes: ["large", "small"] });
  assertEquals(layout, { version: 1, kind: "chart", sizes: ["small", "large"] });
  assert(Object.isFrozen(layout));
  assert(Object.isFrozen(layout.sizes));
});

Deno.test("input order does not change the layout", () => {
  const orders: WidgetSize[][] = [
    ["small", "medium", "large"],
    ["large", "medium", "small"],
    ["medium", "large", "small"],
    ["large", "small", "medium"],
  ];
  const layouts = orders.map((sizes) => defineWidgetLayout({ kind: "table", sizes }));
  for (const layout of layouts) assertEquals(layout, layouts[0]);
  assertEquals(
    widgetLayoutPresets(layouts[1]).map((preset) => preset.size),
    ["small", "medium", "large"],
  );
});

Deno.test("parseWidgetLayout(JSON round-trip of defineWidgetLayout(x)) equals defineWidgetLayout(x)", () => {
  for (const kind of WIDGET_KINDS) {
    for (
      const sizes of [["medium"], ["large", "small"], [
        "small",
        "medium",
        "large",
      ]] as WidgetSize[][]
    ) {
      const defined = defineWidgetLayout({ kind, sizes });
      const parsed = parseWidgetLayout(JSON.parse(JSON.stringify(defined)));
      assertEquals(parsed, defined);
      assert(Object.isFrozen(parsed) && Object.isFrozen(parsed.sizes));
      assertEquals(defineWidgetLayout(parsed), defined);
      assertEquals(parseWidgetLayout(parsed), defined);
    }
  }
});

Deno.test("parseWidgetLayout normalizes the order of untrusted sizes", () => {
  assertEquals(
    parseWidgetLayout({ version: 1, kind: "stat", sizes: ["large", "small"] }),
    defineWidgetLayout({ kind: "stat", sizes: ["small", "large"] }),
  );
});

Deno.test("widgetLayoutWidths returns distinct ascending widths", () => {
  const all = [...WIDGET_SIZES];
  assertEquals(widgetLayoutWidths(defineWidgetLayout({ kind: "stat", sizes: all })), [380, 640]);
  assertEquals(
    widgetLayoutWidths(defineWidgetLayout({ kind: "chart", sizes: all })),
    [380, 640, 960],
  );
  assertEquals(
    widgetLayoutWidths(defineWidgetLayout({ kind: "stat", sizes: ["large", "medium"] })),
    [640],
  );
  assertEquals(
    widgetLayoutWidths(defineWidgetLayout({ kind: "diagram", sizes: ["large", "small"] })),
    [380, 960],
  );
  const widths = widgetLayoutWidths(defineWidgetLayout({ kind: "table", sizes: all }));
  assert(Object.isFrozen(widths));
});

Deno.test("widgetLayoutPresets returns frozen grid presets in canonical order", () => {
  const presets = widgetLayoutPresets(
    defineWidgetLayout({ kind: "stat", sizes: ["large", "small"] }),
  );
  assert(Object.isFrozen(presets));
  assertStrictEquals(presets[0], WIDGET_SIZE_PRESETS.stat[0]);
  assertStrictEquals(presets[1], WIDGET_SIZE_PRESETS.stat[2]);
  expectError(
    () => widgetLayoutPresets({ version: 1, kind: "stat", sizes: [] }),
    "WIDGET_LAYOUT_EMPTY_SIZES",
  );
});

Deno.test("sizes is required and cannot be empty", () => {
  const empty = expectError(
    () => defineWidgetLayout({ kind: "chart", sizes: [] }),
    "WIDGET_LAYOUT_EMPTY_SIZES",
  );
  assertEquals(empty.context, { kind: "chart" });
  const missing = expectError(
    () => defineWidgetLayout({ kind: "chart" } as never),
    "WIDGET_LAYOUT_INVALID_SHAPE",
  );
  assertEquals(missing.context, {
    field: "sizes",
    expected: "array",
    receivedType: "undefined",
  });
});

Deno.test("a duplicate size names the size in its context", () => {
  const error = expectError(
    () => defineWidgetLayout({ kind: "table", sizes: ["small", "large", "small"] }),
    "WIDGET_LAYOUT_DUPLICATE_SIZE",
  );
  assertEquals(error.context, { kind: "table", size: "small", index: 2 });
});

Deno.test("an unknown kind lists the allowed kinds", () => {
  const error = expectError(
    () => defineWidgetLayout({ kind: "media" as WidgetKind, sizes: ["small"] }),
    "WIDGET_LAYOUT_UNKNOWN_KIND",
  );
  assertEquals(error.context, {
    received: "media",
    allowed: ["stat", "table", "chart", "diagram"],
  });
  const nonString = expectError(
    () => parseWidgetLayout({ version: 1, kind: { name: "chart" }, sizes: ["small"] }),
    "WIDGET_LAYOUT_UNKNOWN_KIND",
  );
  assertEquals(nonString.context.receivedType, "object");
});

Deno.test("an unknown size names its index and lists the allowed sizes", () => {
  const error = expectError(
    () => defineWidgetLayout({ kind: "stat", sizes: ["small", "xl" as WidgetSize] }),
    "WIDGET_LAYOUT_UNKNOWN_SIZE",
  );
  assertEquals(error.context, {
    index: 1,
    received: "xl",
    allowed: ["small", "medium", "large"],
  });
  // A hole in a sparse array is read as undefined, not skipped.
  const sparse = new Array<WidgetSize>(2);
  sparse[1] = "small";
  const hole = expectError(
    () => defineWidgetLayout({ kind: "stat", sizes: sparse }),
    "WIDGET_LAYOUT_UNKNOWN_SIZE",
  );
  assertEquals(hole.context.index, 0);
  assertEquals(hole.context.receivedType, "undefined");
});

Deno.test("only version 1 is accepted", () => {
  const error = expectError(
    () => parseWidgetLayout({ version: 2, kind: "chart", sizes: ["small"] }),
    "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
  );
  assertEquals(error.context, { received: 2, supported: [1] });
  const missing = expectError(
    () => parseWidgetLayout({ kind: "chart", sizes: ["small"] }),
    "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
  );
  assertEquals(missing.context, { receivedType: "undefined", supported: [1] });
  expectError(
    () => parseWidgetLayout({ version: "1", kind: "chart", sizes: ["small"] }),
    "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
  );
});

Deno.test("a non-object input or an unknown field is an invalid shape", () => {
  for (const value of [null, undefined, 42, "chart", [], true]) {
    const error = expectError(() => parseWidgetLayout(value), "WIDGET_LAYOUT_INVALID_SHAPE");
    assertEquals(error.context.field, "layout");
    assertEquals(error.context.expected, "object");
    const defined = expectError(
      () => defineWidgetLayout(value as never),
      "WIDGET_LAYOUT_INVALID_SHAPE",
    );
    assertEquals(defined.context.field, "input");
  }
  const extra = expectError(
    () => parseWidgetLayout({ version: 1, kind: "chart", sizes: ["small"], widths: [380] }),
    "WIDGET_LAYOUT_INVALID_SHAPE",
  );
  assertEquals(extra.context, { field: "widths", allowed: ["version", "kind", "sizes"] });
  const sizes = expectError(
    () => parseWidgetLayout({ version: 1, kind: "chart", sizes: "small" }),
    "WIDGET_LAYOUT_INVALID_SHAPE",
  );
  assertEquals(sizes.context, { field: "sizes", expected: "array", received: "small" });
});

Deno.test("WidgetLayoutError is a TypeError whose JSON exposes code, context and recovery", () => {
  const error = expectError(
    () => defineWidgetLayout({ kind: "chart", sizes: [] }),
    "WIDGET_LAYOUT_EMPTY_SIZES",
  );
  assertInstanceOf(error, TypeError);
  assertEquals(error.name, "WidgetLayoutError");
  assert(error.message.startsWith("WIDGET_LAYOUT_EMPTY_SIZES: "));
  assert(error.message.includes(`Recovery: ${error.recovery}`));
  assert(error.recovery.length > 0);
  assert(Object.isFrozen(error.context));
  const json = JSON.parse(JSON.stringify(error));
  assertEquals(json, {
    name: "WidgetLayoutError",
    code: "WIDGET_LAYOUT_EMPTY_SIZES",
    message: error.message,
    context: { kind: "chart" },
    recovery: error.recovery,
  });
});

Deno.test("error contexts are deeply frozen", () => {
  const error = expectError(
    () =>
      readWidgetSizeContext({
        [WIDGET_SIZE_CONTEXT_KEY]: {
          version: 1,
          kind: "chart",
          size: "small",
          width: 640,
          maxHeight: 330,
        },
      }),
    "WIDGET_SIZE_CONTEXT_INVALID",
  );
  assert(Object.isFrozen(error.context));
  assert(Object.isFrozen(error.context.expected));
});

Deno.test("the size context is derived from the preset and round-trips through the host context", () => {
  for (const kind of WIDGET_KINDS) {
    for (const size of WIDGET_SIZES) {
      const context = defineWidgetSizeContext(kind, size);
      const preset = widgetSizePreset(kind, size);
      assertEquals(context, {
        version: 1,
        kind,
        size,
        width: preset.width,
        maxHeight: preset.maxHeight,
      });
      assert(Object.isFrozen(context));
      const hostContext = JSON.parse(
        JSON.stringify({ theme: "dark", [WIDGET_SIZE_CONTEXT_KEY]: context }),
      );
      assertEquals(readWidgetSizeContext(hostContext), context);
    }
  }
  assertEquals(WIDGET_SIZE_CONTEXT_KEY, "io.mcpview.widget-size/v1");
});

Deno.test("stat medium and stat large are distinguished at the same 640 px width", () => {
  const medium = defineWidgetSizeContext("stat", "medium");
  const large = defineWidgetSizeContext("stat", "large");
  assertEquals(medium.width, 640);
  assertEquals(large.width, 640);
  assertEquals(readWidgetSizeContext({ [WIDGET_SIZE_CONTEXT_KEY]: medium })?.size, "medium");
  assertEquals(readWidgetSizeContext({ [WIDGET_SIZE_CONTEXT_KEY]: large })?.size, "large");
  assertEquals(medium.maxHeight, 160);
  assertEquals(large.maxHeight, 330);
});

Deno.test("an absent key, a null or a primitive host context reads as null", () => {
  for (const hostContext of [null, undefined, 0, "", "ctx", true, [], {}, { theme: "light" }]) {
    assertStrictEquals(readWidgetSizeContext(hostContext), null);
  }
  assertStrictEquals(readWidgetSizeContext({ [WIDGET_SIZE_CONTEXT_KEY]: undefined }), null);
});

Deno.test("a width that differs from the preset reports the expected width and height", () => {
  const short = expectError(
    () =>
      readWidgetSizeContext({
        [WIDGET_SIZE_CONTEXT_KEY]: { kind: "chart", size: "small", width: 640 },
      }),
    "WIDGET_SIZE_CONTEXT_INVALID",
  );
  assertEquals(short.context.expected, { width: 380, maxHeight: 330 });
  const full = expectError(
    () =>
      readWidgetSizeContext({
        [WIDGET_SIZE_CONTEXT_KEY]: {
          version: 1,
          kind: "chart",
          size: "small",
          width: 640,
          maxHeight: 330,
        },
      }),
    "WIDGET_SIZE_CONTEXT_INVALID",
  );
  assertEquals(full.context, {
    key: WIDGET_SIZE_CONTEXT_KEY,
    field: "width",
    received: 640,
    expected: { width: 380, maxHeight: 330 },
  });
  const height = expectError(
    () =>
      readWidgetSizeContext({
        [WIDGET_SIZE_CONTEXT_KEY]: {
          version: 1,
          kind: "stat",
          size: "large",
          width: 640,
          maxHeight: 160,
        },
      }),
    "WIDGET_SIZE_CONTEXT_INVALID",
  );
  assertEquals(height.context.field, "maxHeight");
  assertEquals(height.context.expected, { width: 640, maxHeight: 330 });
});

Deno.test("an unknown version, kind, size, field or a non-object value is invalid", () => {
  const valid = defineWidgetSizeContext("table", "medium");
  const cases: [unknown, string][] = [
    [{ ...valid, version: 2 }, "version"],
    [{ ...valid, kind: "media" }, "kind"],
    [{ ...valid, size: "xl" }, "size"],
    [{ ...valid, zoom: 2 }, "zoom"],
    [null, "value"],
    ["medium", "value"],
    [[valid], "value"],
  ];
  for (const [value, field] of cases) {
    const error = expectError(
      () => readWidgetSizeContext({ [WIDGET_SIZE_CONTEXT_KEY]: value }),
      "WIDGET_SIZE_CONTEXT_INVALID",
    );
    assertEquals(error.context.key, WIDGET_SIZE_CONTEXT_KEY);
    assertEquals(error.context.field, field);
  }
  const version = expectError(
    () => readWidgetSizeContext({ [WIDGET_SIZE_CONTEXT_KEY]: { ...valid, version: 2 } }),
    "WIDGET_SIZE_CONTEXT_INVALID",
  );
  assertEquals(version.context.received, 2);
  assertEquals(version.context.supported, [1]);
});

Deno.test("defineWidgetSizeContext rejects an unknown kind or size", () => {
  expectError(
    () => defineWidgetSizeContext("map" as WidgetKind, "small"),
    "WIDGET_LAYOUT_UNKNOWN_KIND",
  );
  expectError(
    () => defineWidgetSizeContext("chart", "tiny" as WidgetSize),
    "WIDGET_LAYOUT_UNKNOWN_SIZE",
  );
});

Deno.test("error codes are listed once each", () => {
  assertEquals(new Set(WIDGET_LAYOUT_ERROR_CODES).size, WIDGET_LAYOUT_ERROR_CODES.length);
  for (const code of WIDGET_LAYOUT_ERROR_CODES) assert(/^WIDGET_[A-Z_]+$/.test(code));
});
