import { assertEquals, assertStringIncludes } from "@std/assert";
import { WIDGET_GUTTER_PX } from "@mcpview/contracts";
import type { UiLayoutGap } from "../../../core/types/layout.ts";
import { getLayoutCss } from "./layouts.ts";

function areas(gap?: UiLayoutGap): string {
  return getLayoutCss({ areas: [["a", "b"]], ...(gap === undefined ? {} : { gap }) });
}

Deno.test("the widget gap is the 10 px widget gutter, only when a board asks for it", () => {
  assertEquals(WIDGET_GUTTER_PX, 10);
  assertStringIncludes(areas("widget"), "gap: 10px;");
  assertStringIncludes(areas("widget"), "padding: 10px;");
  // The default stays the 8 px normal gap.
  assertStringIncludes(areas(), "gap: 8px;");
  assertStringIncludes(areas("normal"), "gap: 8px;");
  assertEquals(areas().includes("10px"), false);
});

Deno.test("the existing gap tokens keep their values", () => {
  const expected: Record<Exclude<UiLayoutGap, "widget">, string> = {
    none: "gap: 0;",
    compact: "gap: 4px;",
    normal: "gap: 8px;",
    spacious: "gap: 16px;",
  };
  for (const [gap, css] of Object.entries(expected)) {
    assertStringIncludes(areas(gap as UiLayoutGap), css);
  }
});
