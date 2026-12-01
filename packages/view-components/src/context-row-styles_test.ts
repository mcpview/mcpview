import { assert } from "@std/assert";
import { CONTEXT_ROW_OUTLINE, MCP_VIEW_CONTEXT_ROW_CSS } from "./context-row-styles.ts";

Deno.test("the standalone outline follows pinned items and keeps the aria-pressed arms", () => {
  const compact = MCP_VIEW_CONTEXT_ROW_CSS.replace(/\s+/g, " ");
  for (
    const arm of [
      '[data-visual-pinned="true"]',
      '[data-visual-pinned="mixed"]',
      '[aria-pressed="true"]',
      '[aria-pressed="mixed"]',
    ]
  ) {
    assert(compact.includes(arm), arm);
  }
  assert(compact.includes(`.${CONTEXT_ROW_OUTLINE}:is(`));
  assert(!compact.includes('[data-visual-pinned="false"]'));
});

Deno.test("selection mode styles visual items cleanly without violating CSS constraints", () => {
  const compact = MCP_VIEW_CONTEXT_ROW_CSS.replace(/\s+/g, " ");
  assert(
    compact.includes(
      '[data-visual-selection-mode="true"] [data-visual-item]:not([data-visual-no-toggle])',
    ),
  );
  assert(compact.includes("cursor: pointer;"));
  assert(compact.includes("user-select: none;"));
  assert(compact.includes("user-select: text;"));
  assert(!compact.includes(":root"));
  assert(!compact.includes("--color-accent"));
});
