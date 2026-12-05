import { type WidgetLayout, widgetLayoutWidths } from "@mcpview/contracts";
import type { ComponentSurface } from "./components.ts";
import { ComposeError, ErrorCode } from "./errors.ts";

/**
 * Collected UI resource types.
 *
 * @module types/resources
 */

/**
 * UI resource collected from an MCP tool response.
 *
 * When a tool call returns `_meta.ui.resourceUri`, the collector
 * captures it for later composition into a composite UI.
 *
 * @example
 * ```typescript
 * const resource: CollectedUiResource = {
 *   source: "postgres:query",
 *   resourceUri: "ui://postgres/table/abc123",
 *   context: { query: "SELECT * FROM sales" },
 *   slot: 0,
 * };
 * ```
 */
export interface CollectedUiResource {
  /** Stable instance identity. Unlike `source`, this distinguishes repeated tool calls. */
  componentId?: string;

  /** Tool that produced this UI resource (e.g., `"postgres:query"`). */
  source: string;

  /** URI of the UI resource (from `_meta.ui.resourceUri`). */
  resourceUri: string;

  /** Optional context data for the UI. */
  context?: Record<string, unknown>;

  /** Optional inner surface assembled from components advertised by this App. */
  surface?: ComponentSurface;

  /** Widths offered by this viewer in CSS pixels. An empty list disables resizing. */
  supportedWidths?: readonly number[];

  /**
   * Widget kind and sizes this viewer supports, from `@mcpview/contracts`. Unrelated to the board
   * layout (`split`, `grid`, ...). When both are set, `supportedWidths` equals
   * `widgetLayoutWidths(layout)`. Read the effective widths with {@linkcode resolveSupportedWidths}.
   */
  layout?: WidgetLayout;

  /** Slot index (0-based execution order). */
  slot: number;
}

/** Whether a Compose width declaration contains only positive whole CSS pixel values. */
export function isSupportedWidths(value: unknown): value is readonly number[] {
  if (!Array.isArray(value)) return false;
  for (const width of value) {
    if (!Number.isSafeInteger(width) || width <= 0) return false;
  }
  return true;
}

/** The two ways a viewer declares its sizes. */
export interface ViewerSizeDeclaration {
  /** Widget kind and sizes. */
  readonly layout?: WidgetLayout;
  /** Widths in CSS pixels, for viewers declared before widget layouts existed. */
  readonly supportedWidths?: readonly number[];
}

/**
 * Widths a viewer offers, in CSS pixels.
 *
 * - With a `layout`: the distinct widths of its presets, in ascending order
 *   (`widgetLayoutWidths(layout)`). A `supportedWidths` declared next to it must be equal, or the
 *   call throws a {@linkcode ComposeError}: `INVALID_SUPPORTED_WIDTHS` when it is not a list of
 *   positive whole pixel values, `WIDGET_LAYOUT_WIDTHS_MISMATCH` when the widths differ. An invalid
 *   layout throws the `WidgetLayoutError` of `@mcpview/contracts`.
 * - Without a `layout`: `supportedWidths` when it holds only positive whole pixel values, otherwise
 *   `undefined`. An empty list means the viewer keeps its template size.
 *
 * Error pointers (`field`) are relative to `declaration`, such as `/supportedWidths`.
 *
 * @example
 * ```typescript
 * import { defineWidgetLayout, resolveSupportedWidths } from "@mcpview/compose";
 *
 * resolveSupportedWidths({ layout: defineWidgetLayout({ kind: "chart", sizes: ["small", "large"] }) });
 * // [380, 960]
 * resolveSupportedWidths({ supportedWidths: [380, 580, 820] });
 * // [380, 580, 820]
 * ```
 */
export function resolveSupportedWidths(
  declaration: ViewerSizeDeclaration,
): readonly number[] | undefined {
  return resolveSupportedWidthsAt(declaration, "");
}

/** Recovery for invalid widths declared without a widget layout. */
const WIDTHS_RECOVERY = "List positive whole CSS pixel widths, such as [380, 640]";

/**
 * @internal {@linkcode resolveSupportedWidths} for a declaration inside a larger input. `base` is
 * the JSON Pointer of the declaration in that input, such as `/children/1`, or `""`.
 */
export function resolveSupportedWidthsAt(
  declaration: ViewerSizeDeclaration,
  base: string,
): readonly number[] | undefined {
  const { layout, supportedWidths } = declaration;
  if (layout === undefined) {
    return isSupportedWidths(supportedWidths) ? supportedWidths : undefined;
  }
  const expected = widgetLayoutWidths(layout);
  if (supportedWidths === undefined) return expected;
  const recovery = `Remove supportedWidths; the widget layout already gives [${
    expected.join(", ")
  }]`;
  assertWidths(supportedWidths, base, recovery);
  if (!sameWidths(supportedWidths, expected)) {
    throw new ComposeError(
      ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH,
      "supportedWidths differs from the widths of the widget layout",
      recovery,
      { field: `${base}/supportedWidths`, expected: [...expected], observed: [...supportedWidths] },
    );
  }
  return expected;
}

/**
 * @internal Strict form of {@linkcode resolveSupportedWidthsAt} for callers that refuse invalid
 * widths even without a layout, such as the collector.
 */
export function readViewerSizes(
  declaration: ViewerSizeDeclaration,
  base: string,
): readonly number[] | undefined {
  if (declaration.layout === undefined && declaration.supportedWidths !== undefined) {
    assertWidths(declaration.supportedWidths, base, WIDTHS_RECOVERY);
  }
  return resolveSupportedWidthsAt(declaration, base);
}

function assertWidths(
  value: unknown,
  base: string,
  recovery: string,
): asserts value is readonly number[] {
  const field = `${base}/supportedWidths`;
  if (!Array.isArray(value)) {
    throw invalidWidths(recovery, { field, reason: "not_an_array", ...jsonScalar(value) });
  }
  for (let index = 0; index < value.length; index++) {
    const width: unknown = value[index];
    if (!Number.isSafeInteger(width) || (width as number) <= 0) {
      throw invalidWidths(recovery, {
        field: `${field}/${index}`,
        reason: "not_a_positive_integer",
        ...jsonScalar(width),
      });
    }
  }
}

function invalidWidths(recovery: string, context: Record<string, unknown>): ComposeError {
  return new ComposeError(
    ErrorCode.INVALID_SUPPORTED_WIDTHS,
    "supportedWidths must be an array of positive safe integers",
    recovery,
    context,
  );
}

/** `{ observed }` for a value JSON can carry as is, otherwise nothing. */
function jsonScalar(value: unknown): { observed?: unknown } {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ? { observed: value }
    : {};
}

function sameWidths(declared: readonly number[], expected: readonly number[]): boolean {
  return declared.length === expected.length &&
    declared.every((width, index) => width === expected[index]);
}
