/**
 * Tests for viewer size declarations: `isSupportedWidths`, `resolveSupportedWidths` and the
 * `WIDGET_LAYOUT_WIDTHS_MISMATCH` and `INVALID_SUPPORTED_WIDTHS` errors.
 *
 * @module types/resources_test
 */

import {
  assert,
  assertEquals,
  assertInstanceOf,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import { defineWidgetLayout, WidgetLayoutError } from "@mcpview/contracts";
import { ComposeError, ErrorCode } from "./errors.ts";
import { isSupportedWidths, resolveSupportedWidths } from "./resources.ts";

const chart = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });

Deno.test("isSupportedWidths - accepts only positive whole CSS pixel lists (unchanged)", () => {
  for (const widths of [[], [380], [380, 680], [360, 540, 780]]) {
    assertEquals(isSupportedWidths(widths), true, JSON.stringify(widths));
  }
  // deno-lint-ignore no-sparse-arrays
  const sparse = [380, , 640];
  for (
    const widths of [null, undefined, "380,680", 380, [0], [-1], [1.5], ["680"], [2 ** 53], [
      NaN,
    ], sparse]
  ) {
    assertEquals(isSupportedWidths(widths), false, String(widths));
  }
});

Deno.test("resolveSupportedWidths - supportedWidths alone keeps today's behavior", () => {
  const render = [380, 580, 820];
  assertStrictEquals(resolveSupportedWidths({ supportedWidths: render }), render);
  assertEquals(resolveSupportedWidths({ supportedWidths: [] }), []);
  assertEquals(resolveSupportedWidths({}), undefined);
  assertEquals(resolveSupportedWidths({ supportedWidths: [0] }), undefined);
});

Deno.test("resolveSupportedWidths - a layout gives the distinct widths of its presets", () => {
  assertEquals(resolveSupportedWidths({ layout: chart }), [380, 640, 960]);
  assertEquals(
    resolveSupportedWidths({
      layout: defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] }),
    }),
    [380, 640],
  );
  assertEquals(
    resolveSupportedWidths({ layout: defineWidgetLayout({ kind: "table", sizes: ["small"] }) }),
    [380],
  );
  assertEquals(
    resolveSupportedWidths({ layout: chart, supportedWidths: [380, 640, 960] }),
    [380, 640, 960],
  );
});

/** Context keys reserved for coded errors: field, observed/expected, limit/unit, allowed, reason. */
const RESERVED_CONTEXT_KEYS = ["field", "expected", "observed", "reason"];

Deno.test("resolveSupportedWidths - diverging widths throw WIDGET_LAYOUT_WIDTHS_MISMATCH", () => {
  const error = assertThrows(
    () => resolveSupportedWidths({ layout: chart, supportedWidths: [380, 580, 820] }),
    ComposeError,
  );
  assertInstanceOf(error, TypeError);
  assertEquals(ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH, "WIDGET_LAYOUT_WIDTHS_MISMATCH");
  assertEquals(error.code, ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH);
  assertEquals(error.context, {
    field: "/supportedWidths",
    expected: [380, 640, 960],
    observed: [380, 580, 820],
  });
  assert(Object.isFrozen(error.context));
  assert(Object.isFrozen(error.context.expected));
  // One corrective action.
  const recovery = "Remove supportedWidths; the widget layout already gives [380, 640, 960]";
  assertEquals(error.recovery, recovery);
  assertEquals(
    error.message,
    "WIDGET_LAYOUT_WIDTHS_MISMATCH: supportedWidths differs from the widths of the widget " +
      `layout. Recovery: ${recovery}.`,
  );
  assertEquals(JSON.parse(JSON.stringify(error)), {
    name: "ComposeError",
    code: "WIDGET_LAYOUT_WIDTHS_MISMATCH",
    message: error.message,
    detail: "supportedWidths differs from the widths of the widget layout",
    context: { field: "/supportedWidths", expected: [380, 640, 960], observed: [380, 580, 820] },
    recovery,
  });
  // Order matters: widths are compared in ascending order, as widgetLayoutWidths returns them.
  assertThrows(
    () => resolveSupportedWidths({ layout: chart, supportedWidths: [960, 640, 380] }),
    ComposeError,
  );
  // An empty list cannot stand next to a layout.
  assertThrows(() => resolveSupportedWidths({ layout: chart, supportedWidths: [] }), ComposeError);
});

Deno.test("resolveSupportedWidths - invalid widths next to a layout throw INVALID_SUPPORTED_WIDTHS", () => {
  const cases: Array<[unknown, Record<string, unknown>]> = [
    ["380", { field: "/supportedWidths", reason: "not_an_array", observed: "380" }],
    [380, { field: "/supportedWidths", reason: "not_an_array", observed: 380 }],
    [null, { field: "/supportedWidths", reason: "not_an_array", observed: null }],
    [{ small: 380 }, { field: "/supportedWidths", reason: "not_an_array" }],
    [[380, 0], { field: "/supportedWidths/1", reason: "not_a_positive_integer", observed: 0 }],
    [[1.5], { field: "/supportedWidths/0", reason: "not_a_positive_integer", observed: 1.5 }],
    [["380"], { field: "/supportedWidths/0", reason: "not_a_positive_integer", observed: "380" }],
    // Values that JSON cannot carry are left out of the context.
    [[NaN], { field: "/supportedWidths/0", reason: "not_a_positive_integer" }],
    [[() => 380], { field: "/supportedWidths/0", reason: "not_a_positive_integer" }],
    // deno-lint-ignore no-sparse-arrays
    [[380, , 640], { field: "/supportedWidths/1", reason: "not_a_positive_integer" }],
  ];
  for (const [supportedWidths, context] of cases) {
    const error = assertThrows(
      () => resolveSupportedWidths({ layout: chart, supportedWidths: supportedWidths as never }),
      ComposeError,
    );
    assertInstanceOf(error, TypeError);
    assertEquals(error.code, ErrorCode.INVALID_SUPPORTED_WIDTHS, String(supportedWidths));
    assertEquals(error.context, context, String(supportedWidths));
    for (const key of Object.keys(error.context)) {
      assert(RESERVED_CONTEXT_KEYS.includes(key), `context key ${key} is not reserved`);
    }
    assertEquals(
      error.recovery,
      "Remove supportedWidths; the widget layout already gives [380, 640, 960]",
    );
    assertEquals(
      error.message.startsWith(
        "INVALID_SUPPORTED_WIDTHS: supportedWidths must be an array of positive safe integers. ",
      ),
      true,
    );
  }
  // Without a layout, invalid widths are still ignored, as before 0.18.0.
  assertEquals(resolveSupportedWidths({ supportedWidths: "380" as never }), undefined);
});

Deno.test("resolveSupportedWidths - every context key is reserved", () => {
  const error = assertThrows(
    () => resolveSupportedWidths({ layout: chart, supportedWidths: [380] }),
    ComposeError,
  );
  for (const key of Object.keys(error.context)) {
    assert(RESERVED_CONTEXT_KEYS.includes(key), `context key ${key} is not reserved`);
  }
});

Deno.test("resolveSupportedWidths - an invalid layout relays the contracts error", () => {
  const error = assertThrows(
    () =>
      resolveSupportedWidths({
        layout: { version: 1, kind: "map", sizes: ["small"] } as never,
      }),
    WidgetLayoutError,
  );
  assertEquals(error.code, "WIDGET_LAYOUT_UNKNOWN_KIND");
});

Deno.test("resolveSupportedWidths - same input, same output", () => {
  const first = JSON.stringify(resolveSupportedWidths({ layout: chart }));
  const second = JSON.stringify(resolveSupportedWidths({ layout: chart }));
  assertEquals(first, second);
  assert(Object.isFrozen(resolveSupportedWidths({ layout: chart })));
});
