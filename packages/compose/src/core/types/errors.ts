/**
 * Structured error types with machine-readable codes.
 *
 * @module types/errors
 */

/**
 * Error codes for mcp-compose operations.
 *
 * @example
 * ```typescript
 * import { ErrorCode } from "@mcpview/compose";
 *
 * if (issue.code === ErrorCode.ORPHAN_SYNC_REFERENCE) {
 *   console.log("Sync rule references unknown tool:", issue.message);
 * }
 * ```
 */
export enum ErrorCode {
  /** A sync rule references a tool name not present in collected resources. */
  ORPHAN_SYNC_REFERENCE = "ORPHAN_SYNC_REFERENCE",
  /** A sync rule creates a circular route (from === to). */
  CIRCULAR_SYNC_RULE = "CIRCULAR_SYNC_RULE",
  /** Invalid board layout value (`split`, `grid`, ...). Unrelated to widget layouts. */
  INVALID_LAYOUT = "INVALID_LAYOUT",
  /** Tool result does not contain valid UI metadata. */
  NO_UI_METADATA = "NO_UI_METADATA",
  /** Missing required resourceUri in UI metadata. */
  MISSING_RESOURCE_URI = "MISSING_RESOURCE_URI",
  /** No resources provided to composer. */
  EMPTY_RESOURCES = "EMPTY_RESOURCES",
  /**
   * A viewer declares both a widget layout and `supportedWidths`, and the widths differ from the
   * widths of the layout. Context: `field` (JSON Pointer to `supportedWidths`), `expected` (layout
   * widths, ascending), `observed` (declared widths).
   */
  WIDGET_LAYOUT_WIDTHS_MISMATCH = "WIDGET_LAYOUT_WIDTHS_MISMATCH",
  /**
   * `supportedWidths` is not an array of positive safe integers. Thrown by the collector, and next
   * to a widget layout by the functions that read sizes. Context: `field` (JSON Pointer to the
   * refused value), `reason` (`not_an_array` or `not_a_positive_integer`), and `observed` when the
   * refused value is a JSON string, number, boolean or `null`.
   */
  INVALID_SUPPORTED_WIDTHS = "INVALID_SUPPORTED_WIDTHS",
}

/** Plain fields of a {@linkcode ComposeError}, as returned by `toJSON()`. */
export interface ComposeErrorFields {
  /** Always `ComposeError`. */
  readonly name: "ComposeError";
  /** Stable error code. */
  readonly code: ErrorCode;
  /** Code, detail and recovery in one line, for logs. */
  readonly message: string;
  /** What went wrong, without the code prefix or the recovery. */
  readonly detail: string;
  /** Facts about the refused input, such as `field`, `expected` and `observed`. */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action. */
  readonly recovery: string;
}

/**
 * Input refused by a Compose core function. Match on `code`, read `context` for the facts, and
 * apply `recovery`. The message is `<CODE>: <detail>. Recovery: <recovery>.` for logs.
 *
 * @example
 * ```typescript
 * import { ComposeError, ErrorCode } from "@mcpview/compose";
 *
 * try {
 *   collector.collect("chart", result, undefined, { layout, supportedWidths: [380, 580] });
 * } catch (error) {
 *   if (error instanceof ComposeError && error.code === ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH) {
 *     console.log(error.context.expected, error.recovery);
 *   }
 * }
 * ```
 */
export class ComposeError extends TypeError {
  /** Always `ComposeError`. */
  override readonly name: "ComposeError" = "ComposeError";
  /** Stable error code. Match on it, not on the message. */
  readonly code: ErrorCode;
  /** What went wrong, without the code prefix or the recovery. */
  readonly detail: string;
  /** Frozen facts about the refused input. Values are JSON values. */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action. */
  readonly recovery: string;

  /** Build an error. `context` is copied and frozen. */
  constructor(
    code: ErrorCode,
    detail: string,
    recovery: string,
    context: Record<string, unknown> = {},
  ) {
    super(`${code}: ${sentence(detail)} Recovery: ${sentence(recovery)}`);
    this.code = code;
    this.detail = detail;
    this.recovery = recovery;
    this.context = deepFreeze(structuredClone(context));
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps the code, context and recovery. */
  toJSON(): ComposeErrorFields {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      detail: this.detail,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Structured validation issue.
 *
 * @example
 * ```typescript
 * const issue: ValidationIssue = {
 *   code: ErrorCode.ORPHAN_SYNC_REFERENCE,
 *   message: 'Sync rule references unknown tool "unknown:tool"',
 *   path: "sync[0].from",
 * };
 * ```
 */
export interface ValidationIssue {
  /** Machine-readable error code. */
  code: ErrorCode;

  /** Human-readable description. */
  message: string;

  /** Path to the problematic value (e.g., `"sync[0].from"`). */
  path?: string;
}

/**
 * Result of sync rule validation.
 *
 * @example
 * ```typescript
 * const result: ValidationResult = {
 *   valid: false,
 *   issues: [{ code: ErrorCode.ORPHAN_SYNC_REFERENCE, message: "..." }],
 * };
 * ```
 */
export interface ValidationResult {
  /** Whether all rules are valid. */
  valid: boolean;

  /** List of validation issues found. */
  issues: ValidationIssue[];
}
