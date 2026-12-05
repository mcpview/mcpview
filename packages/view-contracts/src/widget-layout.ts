/**
 * Widget size presets, declarative widget layouts, and the host size context.
 *
 * A widget view declares its kind and the sizes it supports. Each kind and size pair maps to one
 * preset: a width in CSS pixels and a maximum height. The height is a ceiling, not a fixed height:
 * elastic content such as a plot fills it, and content with a natural height may use less.
 *
 * A host tells a view which preset it was given under {@linkcode WIDGET_SIZE_CONTEXT_KEY} in the
 * MCP Apps host context. The key carries the size explicitly because two presets can share a
 * width (stat medium and stat large are both 640 px wide).
 *
 * Every function validates its input and throws a {@linkcode WidgetLayoutError} with a stable
 * `code`, a `context` object, and a `recovery` string. Every returned value is frozen.
 *
 * @module
 */

/** Widget kinds, in canonical order. */
export const WIDGET_KINDS: readonly ["stat", "table", "chart", "diagram"] = Object.freeze(
  ["stat", "table", "chart", "diagram"] as const,
);
/** One of {@linkcode WIDGET_KINDS}. */
export type WidgetKind = typeof WIDGET_KINDS[number];

/** Widget sizes, in canonical order. Layouts list their sizes in this order. */
export const WIDGET_SIZES: readonly ["small", "medium", "large"] = Object.freeze(
  ["small", "medium", "large"] as const,
);
/** One of {@linkcode WIDGET_SIZES}. */
export type WidgetSize = typeof WIDGET_SIZES[number];

/** Space between two widgets on a board, in CSS pixels. */
export const WIDGET_GUTTER_PX = 10;

/** One preset: the width a widget is given and the maximum height it may use, in CSS pixels. */
export interface WidgetSizePreset {
  /** Size this preset belongs to. */
  readonly size: WidgetSize;
  /** Width given to the widget. */
  readonly width: 380 | 640 | 960;
  /** Maximum height the widget may use. Content with a natural height may use less. */
  readonly maxHeight: number;
}

function preset(size: WidgetSize, width: 380 | 640 | 960, maxHeight: number): WidgetSizePreset {
  return Object.freeze({ size, width, maxHeight });
}

function triple(
  small: WidgetSizePreset,
  medium: WidgetSizePreset,
  large: WidgetSizePreset,
): readonly [WidgetSizePreset, WidgetSizePreset, WidgetSizePreset] {
  return Object.freeze([small, medium, large] as const);
}

/**
 * Presets per kind, in canonical size order.
 *
 * | Kind                        | small     | medium    | large     |
 * | --------------------------- | --------- | --------- | --------- |
 * | `stat`                      | 380 × 160 | 640 × 160 | 640 × 330 |
 * | `table`, `chart`, `diagram` | 380 × 330 | 640 × 330 | 960 × 500 |
 */
export const WIDGET_SIZE_PRESETS: Readonly<
  Record<WidgetKind, readonly [WidgetSizePreset, WidgetSizePreset, WidgetSizePreset]>
> = Object.freeze({
  stat: triple(preset("small", 380, 160), preset("medium", 640, 160), preset("large", 640, 330)),
  table: triple(preset("small", 380, 330), preset("medium", 640, 330), preset("large", 960, 500)),
  chart: triple(preset("small", 380, 330), preset("medium", 640, 330), preset("large", 960, 500)),
  diagram: triple(
    preset("small", 380, 330),
    preset("medium", 640, 330),
    preset("large", 960, 500),
  ),
});

/** Every code a widget contract function can throw. Codes are API: never rename one. */
export const WIDGET_LAYOUT_ERROR_CODES: readonly [
  "WIDGET_LAYOUT_INVALID_SHAPE",
  "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
  "WIDGET_LAYOUT_UNKNOWN_KIND",
  "WIDGET_LAYOUT_UNKNOWN_SIZE",
  "WIDGET_LAYOUT_EMPTY_SIZES",
  "WIDGET_LAYOUT_DUPLICATE_SIZE",
  "WIDGET_SIZE_CONTEXT_INVALID",
  "WIDGET_VIEWS_TOO_MANY",
  "WIDGET_VIEW_INVALID",
  "WIDGET_VIEW_DUPLICATE_NAME",
  "WIDGET_VIEW_WIDTHS_MISMATCH",
] = Object.freeze(
  [
    "WIDGET_LAYOUT_INVALID_SHAPE",
    "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
    "WIDGET_LAYOUT_UNKNOWN_KIND",
    "WIDGET_LAYOUT_UNKNOWN_SIZE",
    "WIDGET_LAYOUT_EMPTY_SIZES",
    "WIDGET_LAYOUT_DUPLICATE_SIZE",
    "WIDGET_SIZE_CONTEXT_INVALID",
    "WIDGET_VIEWS_TOO_MANY",
    "WIDGET_VIEW_INVALID",
    "WIDGET_VIEW_DUPLICATE_NAME",
    "WIDGET_VIEW_WIDTHS_MISMATCH",
  ] as const,
);
/** One of {@linkcode WIDGET_LAYOUT_ERROR_CODES}. */
export type WidgetLayoutErrorCode = typeof WIDGET_LAYOUT_ERROR_CODES[number];

/** Plain fields of a {@linkcode WidgetLayoutError}, as returned by `toJSON()`. */
export interface WidgetLayoutErrorFields {
  /** Always `WidgetLayoutError`. */
  readonly name: "WidgetLayoutError";
  /** Stable error code. */
  readonly code: WidgetLayoutErrorCode;
  /** Code, detail and recovery in one line, for logs. */
  readonly message: string;
  /** Facts about the refused input, such as `field`, `received`, `allowed` or `expected`. */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action. */
  readonly recovery: string;
}

/**
 * Input refused by a widget contract function. Match on `code`, read `context` for the facts, and
 * apply `recovery`. The message repeats the code and the recovery for logs.
 */
export class WidgetLayoutError extends TypeError {
  /** Always `WidgetLayoutError`. */
  override readonly name: "WidgetLayoutError" = "WidgetLayoutError";
  /** Stable error code. Match on it, not on the message. */
  readonly code: WidgetLayoutErrorCode;
  /** Frozen facts about the refused input, such as `field`, `received`, `allowed` or `expected`. */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action. */
  readonly recovery: string;

  /** Build an error. `context` is copied and frozen. */
  constructor(
    code: WidgetLayoutErrorCode,
    detail: string,
    recovery: string,
    context: Record<string, unknown>,
  ) {
    super(`${code}: ${detail} Recovery: ${recovery}`);
    this.code = code;
    this.recovery = recovery;
    this.context = deepFreeze({ ...context });
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps the code, context and recovery. */
  toJSON(): WidgetLayoutErrorFields {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/** @internal Shared with the declared widget views module. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @internal JSON-safe description of an untrusted value for an error context. */
export function received(value: unknown): Record<string, unknown> {
  if (
    value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return { received: value };
  }
  return { receivedType: Array.isArray(value) ? "array" : typeof value };
}

function isWidgetKind(value: unknown): value is WidgetKind {
  return typeof value === "string" && (WIDGET_KINDS as readonly string[]).includes(value);
}

function isWidgetSize(value: unknown): value is WidgetSize {
  return typeof value === "string" && (WIDGET_SIZES as readonly string[]).includes(value);
}

function assertKind(kind: unknown): asserts kind is WidgetKind {
  if (!isWidgetKind(kind)) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_UNKNOWN_KIND",
      "The widget kind is not one of the known kinds.",
      `Use one of: ${WIDGET_KINDS.join(", ")}.`,
      { ...received(kind), allowed: WIDGET_KINDS },
    );
  }
}

function assertSize(size: unknown, index?: number): asserts size is WidgetSize {
  if (!isWidgetSize(size)) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_UNKNOWN_SIZE",
      "The widget size is not one of the known sizes.",
      `Use one of: ${WIDGET_SIZES.join(", ")}.`,
      { ...(index === undefined ? {} : { index }), ...received(size), allowed: WIDGET_SIZES },
    );
  }
}

/** The preset of one kind and size. */
export function widgetSizePreset(kind: WidgetKind, size: WidgetSize): WidgetSizePreset {
  assertKind(kind);
  assertSize(size);
  return WIDGET_SIZE_PRESETS[kind][WIDGET_SIZES.indexOf(size)];
}

/** The sizes a widget view supports. Version 1 is the only version. */
export interface WidgetLayout {
  /** Layout format version. */
  readonly version: 1;
  /** Widget kind. */
  readonly kind: WidgetKind;
  /** Distinct sizes in canonical order: `small`, `medium`, `large`. */
  readonly sizes: readonly WidgetSize[];
}

/** Input of {@linkcode defineWidgetLayout}. `sizes` is required: there is no default size set. */
export interface WidgetLayoutInput {
  /** Widget kind. */
  readonly kind: WidgetKind;
  /** Supported sizes, in any order, without duplicates. */
  readonly sizes: readonly WidgetSize[];
}

const LAYOUT_FIELDS = Object.freeze(["version", "kind", "sizes"] as const);

function buildLayout(kind: unknown, sizes: unknown): WidgetLayout {
  assertKind(kind);
  if (!Array.isArray(sizes)) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_INVALID_SHAPE",
      "The layout sizes must be an array.",
      `Pass sizes as an array of ${WIDGET_SIZES.join(", ")}.`,
      { field: "sizes", expected: "array", ...received(sizes) },
    );
  }
  if (sizes.length === 0) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_EMPTY_SIZES",
      "The layout declares no size.",
      "List at least one size the view supports.",
      { kind },
    );
  }
  const seen = new Set<WidgetSize>();
  // A for loop, not forEach: holes in a sparse array must be read as undefined and rejected.
  for (let index = 0; index < sizes.length; index++) {
    const size: unknown = sizes[index];
    assertSize(size, index);
    if (seen.has(size)) {
      throw new WidgetLayoutError(
        "WIDGET_LAYOUT_DUPLICATE_SIZE",
        "The layout lists the same size twice.",
        `Remove the second "${size}".`,
        { kind, size, index },
      );
    }
    seen.add(size);
  }
  return Object.freeze({
    version: 1,
    kind,
    sizes: Object.freeze(WIDGET_SIZES.filter((size) => seen.has(size))),
  });
}

/**
 * Define a widget layout. Reads only `kind` and `sizes`, and returns a frozen layout whose sizes
 * are in canonical order, whatever the input order.
 *
 * @example
 * ```ts
 * defineWidgetLayout({ kind: "chart", sizes: ["large", "small"] });
 * // { version: 1, kind: "chart", sizes: ["small", "large"] }
 * ```
 */
export function defineWidgetLayout(input: WidgetLayoutInput): WidgetLayout {
  if (!isRecord(input)) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_INVALID_SHAPE",
      "The layout input must be an object.",
      "Pass an object with kind and sizes.",
      { field: "input", expected: "object", ...received(input) },
    );
  }
  return buildLayout(input.kind, input.sizes);
}

/**
 * Parse an untrusted widget layout, for example from tool metadata. Accepts exactly the fields
 * `version` (1), `kind`, and `sizes`, and returns the same value as {@linkcode defineWidgetLayout}.
 */
export function parseWidgetLayout(value: unknown): WidgetLayout {
  if (!isRecord(value)) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_INVALID_SHAPE",
      "The layout must be an object.",
      "Send an object with version, kind, and sizes.",
      { field: "layout", expected: "object", ...received(value) },
    );
  }
  if (value.version !== 1) {
    throw new WidgetLayoutError(
      "WIDGET_LAYOUT_UNSUPPORTED_VERSION",
      "The layout version is not supported.",
      "Send version 1.",
      { ...received(value.version), supported: [1] },
    );
  }
  for (const field of Object.keys(value)) {
    if (!(LAYOUT_FIELDS as readonly string[]).includes(field)) {
      throw new WidgetLayoutError(
        "WIDGET_LAYOUT_INVALID_SHAPE",
        "The layout has a field that version 1 does not define.",
        `Remove the field "${field}".`,
        { field, allowed: LAYOUT_FIELDS },
      );
    }
  }
  return buildLayout(value.kind, value.sizes);
}

/** Presets of a layout, in canonical size order. */
export function widgetLayoutPresets(layout: WidgetLayout): readonly WidgetSizePreset[] {
  const { kind, sizes } = parseWidgetLayout(layout);
  return Object.freeze(sizes.map((size) => WIDGET_SIZE_PRESETS[kind][WIDGET_SIZES.indexOf(size)]));
}

/**
 * Distinct widths of a layout, in ascending order. A full stat layout gives `[380, 640]` because
 * stat medium and stat large share the 640 px width.
 */
export function widgetLayoutWidths(layout: WidgetLayout): readonly number[] {
  const widths = new Set(widgetLayoutPresets(layout).map((item) => item.width));
  return Object.freeze([...widths].sort((a, b) => a - b));
}

/** Host context key telling a view which preset it was given. */
export const WIDGET_SIZE_CONTEXT_KEY = "io.mcpview.widget-size/v1";

/** Value of {@linkcode WIDGET_SIZE_CONTEXT_KEY}. `width` and `maxHeight` always equal the preset. */
export interface WidgetSizeContext {
  /** Context format version. */
  readonly version: 1;
  /** Kind of the widget the host placed. */
  readonly kind: WidgetKind;
  /** Size the host gave the widget. */
  readonly size: WidgetSize;
  /** Width of the preset, in CSS pixels. */
  readonly width: number;
  /** Maximum height of the preset, in CSS pixels. */
  readonly maxHeight: number;
}

const SIZE_CONTEXT_FIELDS = Object.freeze(
  ["version", "kind", "size", "width", "maxHeight"] as const,
);

/** Build the size context of one preset. Width and maximum height come from the preset. */
export function defineWidgetSizeContext(kind: WidgetKind, size: WidgetSize): WidgetSizeContext {
  const { width, maxHeight } = widgetSizePreset(kind, size);
  return Object.freeze({ version: 1, kind, size, width, maxHeight });
}

function invalidSizeContext(
  detail: string,
  recovery: string,
  context: Record<string, unknown>,
): WidgetLayoutError {
  return new WidgetLayoutError("WIDGET_SIZE_CONTEXT_INVALID", detail, recovery, {
    key: WIDGET_SIZE_CONTEXT_KEY,
    ...context,
  });
}

/**
 * Read the size context from an MCP Apps host context.
 *
 * Returns `null` when the host context is not an object or does not carry the key. Throws
 * `WIDGET_SIZE_CONTEXT_INVALID` when the key is present but malformed, or when its width or
 * maximum height differs from the preset of its kind and size. Once kind and size are known, the
 * error context carries `expected: { width, maxHeight }`.
 */
export function readWidgetSizeContext(hostContext: unknown): WidgetSizeContext | null {
  if (!isRecord(hostContext)) return null;
  const value = hostContext[WIDGET_SIZE_CONTEXT_KEY];
  if (value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidSizeContext(
      "The widget size context must be an object.",
      "Send an object built with defineWidgetSizeContext(kind, size), or omit the key.",
      { field: "value", expected: "object", ...received(value) },
    );
  }
  if (!isWidgetKind(value.kind)) {
    throw invalidSizeContext(
      "The widget size context has an unknown kind.",
      `Use one of: ${WIDGET_KINDS.join(", ")}.`,
      { field: "kind", ...received(value.kind), allowed: WIDGET_KINDS },
    );
  }
  if (!isWidgetSize(value.size)) {
    throw invalidSizeContext(
      "The widget size context has an unknown size.",
      `Use one of: ${WIDGET_SIZES.join(", ")}.`,
      { field: "size", ...received(value.size), allowed: WIDGET_SIZES },
    );
  }
  const expected = defineWidgetSizeContext(value.kind, value.size);
  const fix = `Send the value of defineWidgetSizeContext("${value.kind}", "${value.size}").`;
  const facts = { expected: { width: expected.width, maxHeight: expected.maxHeight } };
  if (value.version !== 1) {
    throw invalidSizeContext("The widget size context version is not supported.", fix, {
      field: "version",
      ...received(value.version),
      supported: [1],
      ...facts,
    });
  }
  for (const field of ["width", "maxHeight"] as const) {
    if (value[field] !== expected[field]) {
      throw invalidSizeContext(
        `The widget size context ${field} differs from the ${value.kind} ${value.size} preset.`,
        fix,
        { field, ...received(value[field]), ...facts },
      );
    }
  }
  for (const field of Object.keys(value)) {
    if (!(SIZE_CONTEXT_FIELDS as readonly string[]).includes(field)) {
      throw invalidSizeContext(
        "The widget size context has a field that version 1 does not define.",
        fix,
        { field, allowed: SIZE_CONTEXT_FIELDS, ...facts },
      );
    }
  }
  return expected;
}
