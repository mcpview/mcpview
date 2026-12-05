/**
 * Widget size on the view side: which preset a widget renders at, a lookup by size, and the
 * inline style that bounds the widget on its preset.
 *
 * The presets, layouts and host size key come from `@mcpview/contracts`. Nothing here imports
 * Preact or the MCP Apps runtime: the host context is passed as a value.
 *
 * @module
 */

import {
  parseWidgetLayout,
  readWidgetSizeContext,
  WIDGET_SIZE_PRESETS,
  WIDGET_SIZES,
  type WidgetLayout,
  widgetLayoutPresets,
  type WidgetSize,
  type WidgetSizePreset,
} from "@mcpview/contracts";
import { describeObserved, isPlainRecord, ViewComponentError } from "../errors.ts";

/**
 * Where a resolved size comes from.
 *
 * - `host`: the host size key (`io.mcpview.widget-size/v1`) named the size.
 * - `width`: the container width matched one preset of the layout.
 * - `width-ambiguous`: the container width matched several presets of the same width (stat medium
 *   and stat large at 640 px); the smallest of them was taken.
 * - `default`: neither the host key nor a width was known; the largest size of the layout was taken.
 */
export type WidgetSizeSource = "host" | "width" | "width-ambiguous" | "default";

/** Every {@linkcode WidgetSizeSource}, in resolution order. */
export const WIDGET_SIZE_SOURCES: readonly ["host", "width", "width-ambiguous", "default"] = Object
  .freeze(["host", "width", "width-ambiguous", "default"] as const);

/** The size a widget renders at, its preset and where the decision comes from. */
export interface ResolvedWidgetSize {
  /** Size taken, always one of the layout sizes. */
  readonly size: WidgetSize;
  /** Preset of the layout kind at that size. */
  readonly preset: WidgetSizePreset;
  /** Where the size comes from. */
  readonly source: WidgetSizeSource;
}

/** Input of {@linkcode resolveWidgetSize}. Every field is required. */
export interface ResolveWidgetSizeInput {
  /** Layout the widget declares, from `defineWidgetLayout`. */
  readonly layout: WidgetLayout;
  /** MCP Apps host context, read only for the host size key. Any value is accepted. */
  readonly hostContext: unknown;
  /** Width of the widget container in CSS pixels, or `null` when unknown. 0 or less counts as null. */
  readonly containerWidth: number | null;
}

/**
 * The size a widget renders at.
 *
 * Resolution order:
 *
 * 1. The host size key wins whenever it is present. Its kind must be the layout kind and its size
 *    one of the layout sizes, otherwise `WIDGET_SIZE_UNSUPPORTED` is thrown with `context.allowed`
 *    listing the layout sizes and `context.reason` set to `size` or `kind`.
 * 2. Otherwise the preset whose width is nearest the container width, the wider one on a tie
 *    (510 px between 380 and 640 gives 640).
 * 3. When several presets share that width (stat medium and stat large at 640), the smallest size,
 *    with source `width-ambiguous`.
 * 4. With neither the key nor a width, the largest size of the layout, with source `default`.
 *
 * The layout is checked with `parseWidgetLayout` and the host key with `readWidgetSizeContext`;
 * their `WidgetLayoutError` is thrown as is.
 */
export function resolveWidgetSize(input: ResolveWidgetSizeInput): ResolvedWidgetSize {
  if (!isPlainRecord(input)) {
    throw invalidArgument(
      "/input",
      "an object with layout, hostContext and containerWidth",
      input,
    );
  }
  const layout = parseWidgetLayout(input.layout);
  const host = readWidgetSizeContext(input.hostContext);
  const width = readContainerWidth(input.containerWidth);
  const presets = widgetLayoutPresets(layout);

  if (host !== null) {
    if (host.kind !== layout.kind) {
      throw new ViewComponentError(
        "WIDGET_KIND_MISMATCH",
        "The host size key names another widget kind than the layout.",
        { observed: host.kind, expected: layout.kind },
      );
    }
    if (!layout.sizes.includes(host.size)) {
      throw new ViewComponentError(
        "WIDGET_SIZE_UNSUPPORTED",
        "The host size key names a size the layout does not declare.",
        { kind: layout.kind, observed: host.size, allowed: layout.sizes },
      );
    }
    return resolved(layout, host.size, "host");
  }

  if (width === null) return resolved(layout, presets[presets.length - 1].size, "default");

  let nearest = presets[0].width as number;
  for (const preset of presets) {
    const distance = Math.abs(preset.width - width);
    const best = Math.abs(nearest - width);
    if (distance < best || (distance === best && preset.width > nearest)) nearest = preset.width;
  }
  const matches = presets.filter((preset) => preset.width === nearest);
  return resolved(layout, matches[0].size, matches.length > 1 ? "width-ambiguous" : "width");
}

/**
 * The value for one size. The type requires a value for every size.
 *
 * @example
 * ```ts
 * const rows = bySize(widget.size, { small: 3, medium: 6, large: 12 });
 * ```
 */
export function bySize<T>(size: WidgetSize, values: Readonly<Record<WidgetSize, T>>): T {
  if (!(WIDGET_SIZES as readonly unknown[]).includes(size)) {
    throw invalidArgument("/size", "one of: small, medium, large", size, {
      allowed: WIDGET_SIZES,
    });
  }
  if (!isPlainRecord(values)) {
    throw invalidArgument("/values", "an object with small, medium and large", values);
  }
  for (const key of WIDGET_SIZES) {
    if (!Object.hasOwn(values, key)) {
      throw invalidArgument(`/values/${key}`, "a value for every size", undefined);
    }
  }
  return values[size];
}

/** How a widget uses the maximum height of its preset. */
export type WidgetFill = "elastic" | "intrinsic";

/** Every {@linkcode WidgetFill}. */
export const WIDGET_FILLS: readonly ["elastic", "intrinsic"] = Object.freeze(
  ["elastic", "intrinsic"] as const,
);

/**
 * Inline style bounding a widget root on its preset. `elastic` content (a plot) takes the whole
 * maximum height: `{ height: "330px" }`. `intrinsic` content (a short table, a stat) stops where it
 * ends: `{ maxHeight: "330px" }`. The width is left to the container.
 */
export function widgetBoundsStyle(
  preset: WidgetSizePreset,
  fill: WidgetFill,
): Readonly<Record<string, string>> {
  if (
    !isPlainRecord(preset) || typeof preset.maxHeight !== "number" ||
    !Number.isFinite(preset.maxHeight) || preset.maxHeight <= 0
  ) {
    throw invalidArgument(
      "/preset",
      "a widget size preset with a positive maxHeight",
      isPlainRecord(preset) ? preset.maxHeight : preset,
    );
  }
  if (!(WIDGET_FILLS as readonly unknown[]).includes(fill)) {
    throw invalidArgument("/fill", "one of: elastic, intrinsic", fill, { allowed: WIDGET_FILLS });
  }
  const value = `${preset.maxHeight}px`;
  const style: Record<string, string> = fill === "elastic"
    ? { height: value }
    : { maxHeight: value };
  return Object.freeze(style);
}

function resolved(
  layout: WidgetLayout,
  size: WidgetSize,
  source: WidgetSizeSource,
): ResolvedWidgetSize {
  const preset = WIDGET_SIZE_PRESETS[layout.kind][WIDGET_SIZES.indexOf(size)];
  return Object.freeze({ size, preset, source });
}

function readContainerWidth(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidArgument("/input/containerWidth", "a finite number or null", value);
  }
  return value > 0 ? value : null;
}

function invalidArgument(
  field: string,
  expected: string,
  value: unknown,
  extra: Record<string, readonly string[]> = {},
): ViewComponentError {
  return new ViewComponentError(
    "WIDGET_SIZE_INVALID_ARGUMENT",
    `The argument ${field} is not ${expected}.`,
    { field, expected, ...describeObserved(value), ...extra },
  );
}
