/**
 * Coded errors thrown by `@mcpview/components` functions.
 *
 * A {@linkcode ViewComponentError} has the shape of `WidgetLayoutError` in `@mcpview/contracts`: a
 * stable `code`, a frozen `context` with the facts, a `recovery` sentence and `toJSON()`. Context
 * keys follow the reserved vocabulary of the tool error contract (`field`, `observed`, `expected`,
 * `limit`, `unit`, `allowed`, `reason`). `field` is a JSON Pointer into the arguments of the
 * function that threw, named by parameter (`/options/maxTicks`).
 *
 * The recovery comes from {@linkcode VIEW_COMPONENT_ERROR_RECOVERY}, one template per code. A
 * template only interpolates context values, written `{key}`.
 *
 * This module imports nothing.
 *
 * @module
 */

/**
 * Every code a component function throws in this version, in a closed list. Codes are API: a code
 * is never renamed, and later versions only add codes.
 */
export const VIEW_COMPONENT_ERROR_CODES: readonly [
  "SCALE_INVALID_DOMAIN",
  "SCALE_DOMAIN_PRECISION",
  "SCALE_LOG_NON_POSITIVE",
  "SCALE_INVALID_ARGUMENT",
  "SCALE_LABELS_OVERFLOW",
  "WIDGET_SIZE_UNSUPPORTED",
  "WIDGET_KIND_MISMATCH",
  "WIDGET_SIZE_INVALID_ARGUMENT",
  "SURFACE_CHROME_INVALID",
] = Object.freeze(
  [
    "SCALE_INVALID_DOMAIN",
    "SCALE_DOMAIN_PRECISION",
    "SCALE_LOG_NON_POSITIVE",
    "SCALE_INVALID_ARGUMENT",
    "SCALE_LABELS_OVERFLOW",
    "WIDGET_SIZE_UNSUPPORTED",
    "WIDGET_KIND_MISMATCH",
    "WIDGET_SIZE_INVALID_ARGUMENT",
    "SURFACE_CHROME_INVALID",
  ] as const,
);

/** One of {@linkcode VIEW_COMPONENT_ERROR_CODES}. */
export type ViewComponentErrorCode = typeof VIEW_COMPONENT_ERROR_CODES[number];

/**
 * Recovery template of each code. `{key}` is replaced by the context value of `key`; an array is
 * written as its items separated by `, `.
 *
 * | Code                           | Context keys                                         |
 * | ------------------------------ | ---------------------------------------------------- |
 * | `SCALE_INVALID_DOMAIN`         | `field`, `reason`, `observed` or `observedType`, `min`, `max` |
 * | `SCALE_DOMAIN_PRECISION`       | `field`, `min`, `max`                                |
 * | `SCALE_LOG_NON_POSITIVE`       | `field`, `observed`, `expected`                      |
 * | `SCALE_INVALID_ARGUMENT`       | `field`, `expected`, `observed` or `observedType`, `allowed` |
 * | `SCALE_LABELS_OVERFLOW`        | `observed`, `limit`, `unit`                          |
 * | `WIDGET_SIZE_UNSUPPORTED`      | `kind`, `observed`, `allowed`                        |
 * | `WIDGET_KIND_MISMATCH`         | `observed`, `expected`                               |
 * | `WIDGET_SIZE_INVALID_ARGUMENT` | `field`, `expected`, `observed` or `observedType`, `allowed` |
 * | `SURFACE_CHROME_INVALID`       | `field`, `observed` or `observedType`, `allowed`     |
 */
export const VIEW_COMPONENT_ERROR_RECOVERY: Readonly<Record<ViewComponentErrorCode, string>> =
  Object.freeze({
    SCALE_INVALID_DOMAIN: "Pass the domain as [min, max]: two finite numbers with min <= max.",
    SCALE_DOMAIN_PRECISION:
      "Subtract a common offset from the values, or widen the domain, so that its span is not negligible next to its magnitude.",
    SCALE_LOG_NON_POSITIVE:
      "Pass a log domain whose min is greater than 0, or use symlog for values at or below 0.",
    SCALE_INVALID_ARGUMENT: "Pass {field} as {expected}.",
    SCALE_LABELS_OVERFLOW:
      "Drop labels or reduce their heights until their total height is at most {limit} {unit}.",
    WIDGET_SIZE_UNSUPPORTED: "Ask the host to place the {kind} widget at one of: {allowed}.",
    WIDGET_KIND_MISMATCH:
      "Give the view a layout of kind {observed}, the kind named by the host size key.",
    WIDGET_SIZE_INVALID_ARGUMENT: "Pass {field} as {expected}.",
    SURFACE_CHROME_INVALID: "Pass chrome as one of: {allowed}.",
  });

/** A value of an error context: flat, JSON-safe, never `null`. */
export type ViewComponentErrorContextValue = string | number | boolean | readonly string[];

/** Facts about the refused input. */
export type ViewComponentErrorContext = Readonly<Record<string, ViewComponentErrorContextValue>>;

/** Plain fields of a {@linkcode ViewComponentError}, as returned by `toJSON()`. */
export interface ViewComponentErrorFields {
  /** Always `ViewComponentError`. */
  readonly name: "ViewComponentError";
  /** Stable error code. */
  readonly code: ViewComponentErrorCode;
  /** Code, detail and recovery in one line, for logs. */
  readonly message: string;
  /** Facts about the refused input. */
  readonly context: ViewComponentErrorContext;
  /** One corrective action. */
  readonly recovery: string;
}

/**
 * Input refused by a component function. Match on `code`, read `context` for the facts, and apply
 * `recovery`. The message repeats the code and the recovery for logs.
 */
export class ViewComponentError extends TypeError {
  /** Always `ViewComponentError`. */
  override readonly name: "ViewComponentError" = "ViewComponentError";
  /** Stable error code. Match on it, not on the message. */
  readonly code: ViewComponentErrorCode;
  /** Frozen facts about the refused input. */
  readonly context: ViewComponentErrorContext;
  /** One corrective action, built from the template of the code. */
  readonly recovery: string;

  /** Build an error. `context` is copied and frozen; the recovery comes from the code. */
  constructor(
    code: ViewComponentErrorCode,
    detail: string,
    context: Record<string, ViewComponentErrorContextValue>,
  ) {
    const frozen = freezeContext(context);
    const recovery = fillTemplate(VIEW_COMPONENT_ERROR_RECOVERY[code], frozen);
    super(`${code}: ${detail} Recovery: ${recovery}`);
    this.code = code;
    this.context = frozen;
    this.recovery = recovery;
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps the code, context and recovery. */
  toJSON(): ViewComponentErrorFields {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

/**
 * True for a {@linkcode ViewComponentError}. Also true for an error built by another copy of this
 * module (two installed versions of the package): it then checks the name, a known code, a string
 * recovery and an object context.
 */
export function isViewComponentError(error: unknown): error is ViewComponentError {
  if (error instanceof ViewComponentError) return true;
  if (!(error instanceof Error) || error.name !== "ViewComponentError") return false;
  const candidate = error as unknown as Record<string, unknown>;
  return (VIEW_COMPONENT_ERROR_CODES as readonly unknown[]).includes(candidate.code) &&
    typeof candidate.recovery === "string" &&
    typeof candidate.context === "object" && candidate.context !== null;
}

function freezeContext(
  context: Record<string, ViewComponentErrorContextValue>,
): ViewComponentErrorContext {
  const copy: Record<string, ViewComponentErrorContextValue> = {};
  for (const [key, value] of Object.entries(context)) {
    copy[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
  }
  return Object.freeze(copy);
}

function fillTemplate(template: string, context: ViewComponentErrorContext): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (placeholder, key: string) => {
    if (!Object.hasOwn(context, key)) return placeholder;
    const value = context[key];
    return Array.isArray(value) ? value.join(", ") : String(value);
  });
}

/**
 * @internal JSON-safe description of an untrusted value for an error context: `observed` for a
 * string, a boolean or a finite number, `observed` as text for a non-finite number, and
 * `observedType` for anything else.
 */
export function describeObserved(value: unknown): Record<string, string | number | boolean> {
  if (typeof value === "string" || typeof value === "boolean") return { observed: value };
  if (typeof value === "number") {
    return Number.isFinite(value) ? { observed: value } : { observed: String(value) };
  }
  if (value === null) return { observedType: "null" };
  return { observedType: Array.isArray(value) ? "array" : typeof value };
}

/** @internal Plain object check shared by the validators. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
