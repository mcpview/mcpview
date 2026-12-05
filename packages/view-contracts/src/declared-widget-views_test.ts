import { assert, assertEquals, assertNotStrictEquals, assertThrows } from "@std/assert";
import {
  DECLARED_WIDGET_VIEWS_META_KEY,
  type DeclaredWidgetView,
  defineDeclaredWidgetViews,
  MAX_DECLARED_WIDGET_VIEWS,
  readDeclaredWidgetViews,
  withDeclaredWidgetViews,
} from "./declared-widget-views.ts";
import { DECLARED_VIEW_META_KEY } from "./declared-view.ts";
import {
  defineWidgetLayout,
  WIDGET_SIZES,
  WidgetLayoutError,
  type WidgetLayoutErrorCode,
} from "./widget-layout.ts";

function expectError(fn: () => unknown, code: WidgetLayoutErrorCode): WidgetLayoutError {
  const error = assertThrows(fn, WidgetLayoutError);
  assertEquals(error.code, code);
  return error;
}

const chart = defineWidgetLayout({ kind: "chart", sizes: [...WIDGET_SIZES] });

const STILL: DeclaredWidgetView = {
  name: "studio-still",
  resourceUri: "ui://mcp-render/studio-still",
  title: "Studio render",
  layout: chart,
};

function view(index: number): DeclaredWidgetView {
  return { name: `view-${index}`, resourceUri: `ui://app/view-${index}` };
}

Deno.test("the meta key value is frozen and distinct from the declared-view key", () => {
  assertEquals(DECLARED_WIDGET_VIEWS_META_KEY, "io.mcpview/views");
  assertEquals(MAX_DECLARED_WIDGET_VIEWS, 16);
  assert((DECLARED_WIDGET_VIEWS_META_KEY as string) !== DECLARED_VIEW_META_KEY);
});

Deno.test("views round-trip through define, withDeclaredWidgetViews and readDeclaredWidgetViews", () => {
  const views = defineDeclaredWidgetViews([STILL, view(1)]);
  const tool = { name: "render_still", _meta: { ui: { resourceUri: STILL.resourceUri } } };
  const declared = withDeclaredWidgetViews(tool, views);
  const wire = JSON.parse(JSON.stringify(declared));
  assertEquals(readDeclaredWidgetViews(wire._meta), views);
  assertEquals(wire._meta.ui, tool._meta.ui);
  assertEquals(wire.name, "render_still");
  // The input tool is not modified.
  assertEquals(Object.keys(tool._meta), ["ui"]);
  assertNotStrictEquals(declared._meta, tool._meta);
});

Deno.test("withDeclaredWidgetViews adds _meta when the tool has none", () => {
  const declared = withDeclaredWidgetViews({ name: "list" }, [view(0)]);
  assertEquals(readDeclaredWidgetViews(declared._meta), [view(0)]);
});

Deno.test("defined views are frozen copies with only the known fields, in input order", () => {
  const views = defineDeclaredWidgetViews([view(2), STILL, view(1)]);
  assertEquals(views.map((item) => item.name), ["view-2", "studio-still", "view-1"]);
  assert(Object.isFrozen(views));
  for (const item of views) assert(Object.isFrozen(item));
  assert(Object.isFrozen(views[1].layout));
  assertEquals(Object.keys(views[1]), ["name", "resourceUri", "title", "layout"]);
});

Deno.test("a layout with matching supportedWidths is accepted", () => {
  const [item] = defineDeclaredWidgetViews([{ ...STILL, supportedWidths: [380, 640, 960] }]);
  assertEquals(item.supportedWidths, [380, 640, 960]);
  assert(Object.isFrozen(item.supportedWidths));
  const stat = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] });
  const [kpi] = defineDeclaredWidgetViews([
    { name: "kpi", resourceUri: "ui://app/kpi", layout: stat, supportedWidths: [380, 640] },
  ]);
  assertEquals(kpi.layout, stat);
});

Deno.test("supportedWidths alone is accepted for declarations written before layout", () => {
  const [item] = defineDeclaredWidgetViews([
    { name: "legacy", resourceUri: "ui://app/legacy", supportedWidths: [380, 580, 820] },
  ]);
  assertEquals(item, {
    name: "legacy",
    resourceUri: "ui://app/legacy",
    supportedWidths: [380, 580, 820],
  });
});

Deno.test("fields the contract does not define are dropped, not refused", () => {
  const views = readDeclaredWidgetViews({
    [DECLARED_WIDGET_VIEWS_META_KEY]: [{
      name: "studio-still",
      resourceUri: "ui://mcp-render/studio-still",
      title: "Studio render",
      description: "Studio still with part selection.",
      supportedWidths: [380, 580, 820],
      events: { emits: ["part.selected"], accepts: ["part.focus"] },
    }],
  });
  assertEquals(views, [{
    name: "studio-still",
    resourceUri: "ui://mcp-render/studio-still",
    title: "Studio render",
    supportedWidths: [380, 580, 820],
  }]);
});

Deno.test("an untrusted layout is parsed and normalized", () => {
  const views = readDeclaredWidgetViews({
    [DECLARED_WIDGET_VIEWS_META_KEY]: [{
      name: "parts",
      resourceUri: "ui://app/parts",
      layout: { version: 1, kind: "table", sizes: ["large", "small"] },
    }],
  });
  assertEquals(views[0].layout, defineWidgetLayout({ kind: "table", sizes: ["small", "large"] }));
});

Deno.test("an absent _meta or an absent key reads as an empty list", () => {
  for (const meta of [undefined, null, 0, "meta", [], {}, { ui: {} }]) {
    assertEquals(readDeclaredWidgetViews(meta), []);
  }
  assertEquals(readDeclaredWidgetViews({ [DECLARED_WIDGET_VIEWS_META_KEY]: undefined }), []);
  assert(Object.isFrozen(readDeclaredWidgetViews(undefined)));
});

Deno.test("17 views exceed the maximum of 16", () => {
  const views = Array.from({ length: 17 }, (_, index) => view(index));
  const error = expectError(() => defineDeclaredWidgetViews(views), "WIDGET_VIEWS_TOO_MANY");
  assertEquals(error.context, { limit: 16, observed: 17 });
  assertEquals(defineDeclaredWidgetViews(views.slice(0, 16)).length, 16);
  expectError(
    () => readDeclaredWidgetViews({ [DECLARED_WIDGET_VIEWS_META_KEY]: views }),
    "WIDGET_VIEWS_TOO_MANY",
  );
});

Deno.test("a duplicate name is refused", () => {
  const error = expectError(
    () => defineDeclaredWidgetViews([view(0), view(1), { ...view(2), name: "view-0" }]),
    "WIDGET_VIEW_DUPLICATE_NAME",
  );
  assertEquals(error.context, { index: 2, name: "view-0" });
});

Deno.test("a resourceUri without ui:// is refused with the field name", () => {
  const error = expectError(
    () =>
      defineDeclaredWidgetViews([
        { name: "web", resourceUri: "https://example.com/view" as `ui://${string}` },
      ]),
    "WIDGET_VIEW_INVALID",
  );
  assertEquals(error.context, {
    index: 0,
    field: "resourceUri",
    name: "web",
    observed: "https://example.com/view",
  });
});

Deno.test("a layout whose widths differ from supportedWidths is a mismatch", () => {
  const error = expectError(
    () => defineDeclaredWidgetViews([{ ...STILL, supportedWidths: [380, 580, 820] }]),
    "WIDGET_VIEW_WIDTHS_MISMATCH",
  );
  assertEquals(error.context, {
    index: 0,
    name: "studio-still",
    expected: [380, 640, 960],
    observed: [380, 580, 820],
  });
  assert(error.recovery.includes("[380, 640, 960]"));
  // Same values in another order are still a mismatch: the expected list is ascending.
  expectError(
    () => defineDeclaredWidgetViews([{ ...STILL, supportedWidths: [960, 640, 380] }]),
    "WIDGET_VIEW_WIDTHS_MISMATCH",
  );
});

Deno.test("invalid names, URIs, titles, widths and layouts are refused with the field name", () => {
  const cases: [unknown, string][] = [
    [{ ...view(0), name: "Studio Still" }, "name"],
    [{ ...view(0), name: "" }, "name"],
    [{ ...view(0), name: "a".repeat(65) }, "name"],
    [{ ...view(0), resourceUri: "ui://" }, "resourceUri"],
    [{ ...view(0), resourceUri: "ui://app/a b" }, "resourceUri"],
    [{ ...view(0), title: "t".repeat(121) }, "title"],
    [{ ...view(0), title: 3 }, "title"],
    [{ ...view(0), supportedWidths: [380, 0] }, "supportedWidths"],
    [{ ...view(0), supportedWidths: [380.5] }, "supportedWidths"],
    [{ ...view(0), supportedWidths: "380" }, "supportedWidths"],
    [{ ...view(0), layout: { kind: "chart", sizes: ["small"] } }, "layout"],
  ];
  for (const [value, field] of cases) {
    const error = expectError(
      () => defineDeclaredWidgetViews([value as DeclaredWidgetView]),
      "WIDGET_VIEW_INVALID",
    );
    assertEquals(error.context.index, 0);
    assertEquals(error.context.field, field);
  }
  assertEquals(
    defineDeclaredWidgetViews([{ ...view(0), name: "a".repeat(64), title: "t".repeat(120) }])
      .length,
    1,
  );
});

Deno.test("an invalid layout carries the layout error code and context", () => {
  const error = expectError(
    () =>
      defineDeclaredWidgetViews([
        { ...view(0), layout: { version: 1, kind: "chart", sizes: [] } as never },
      ]),
    "WIDGET_VIEW_INVALID",
  );
  assertEquals(error.context, {
    index: 0,
    field: "layout",
    name: "view-0",
    cause: { code: "WIDGET_LAYOUT_EMPTY_SIZES", context: { kind: "chart" } },
  });
});

Deno.test("a non-array list, a non-object view or a non-object _meta is refused", () => {
  const list = expectError(
    () => readDeclaredWidgetViews({ [DECLARED_WIDGET_VIEWS_META_KEY]: { name: "x" } }),
    "WIDGET_VIEW_INVALID",
  );
  assertEquals(list.context, {
    field: DECLARED_WIDGET_VIEWS_META_KEY,
    expected: "array",
    observedType: "object",
  });
  const item = expectError(
    () => defineDeclaredWidgetViews([null as never]),
    "WIDGET_VIEW_INVALID",
  );
  assertEquals(item.context, { index: 0, expected: "object", observed: null });
  const meta = expectError(
    () => withDeclaredWidgetViews({ _meta: "x" } as never, []),
    "WIDGET_VIEW_INVALID",
  );
  assertEquals(meta.context.field, "_meta");
});
