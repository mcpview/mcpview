/**
 * Machine-readable failures of the Code Mode `execute` tool.
 *
 * An MCP host usually forwards only `error.message` to the model, so the message
 * itself is the contract, in the format shared with other MCPView Code Mode
 * servers:
 *
 *     [execute] <CODE>: <detail>. Recovery: <recovery>.
 *
 * Guest programs see the same errors as `Error` objects that also carry
 * `code`, `recovery` and `context`, so a program can branch on `e.code`.
 *
 * @module code-mode/errors
 */

/** Every code the Code Mode tool can report. Codes are API: never rename one. */
export const CODE_MODE_ERROR_CODES = [
  // Input checked before the program runs.
  "INVALID_INPUT",
  "PARAMS_INVALID",
  "SAVED_CHAINS_UNAVAILABLE",
  "SAVE_NAME_INVALID",
  "SAVE_NAME_CONFLICT",
  "SAVE_CATALOG_FULL",
  "SAVE_FAILED",
  "CATALOG_ERROR",
  // The guest program and its sandbox.
  "GUEST_ERROR",
  "RESOURCE_LIMIT",
  "TIME_LIMIT",
  "RESULT_INVALID",
  "GUEST_STALLED",
  "UNAWAITED_OPERATION",
  "OPERATION_LIMIT",
  "ARGUMENT_INVALID",
  "OPERATION_FAILED",
  "SANDBOX_UNAVAILABLE",
  "SANDBOX_FAILED",
  // Providers and the board.
  "PROVIDER_UNKNOWN",
  "SNIPPET_NOT_APPROVED",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_ERROR",
  "PROVIDER_RESULT_INVALID",
  "RECEIPT_TOO_LARGE",
  "PANEL_INVALID",
  "SYNC_INVALID",
  // After an upstream call was dispatched.
  "EXECUTION_FAILED",
  "INTERRUPTED",
  // The host's receipt hook, after the program completed.
  "RECEIPT_FAILED",
] as const;

/** A Code Mode error code. */
export type CodeModeErrorCode = typeof CODE_MODE_ERROR_CODES[number];

/** Small, host-authored facts about a failure. Never guest or provider text. */
export type CodeModeErrorContext = Readonly<
  Record<string, string | number | boolean | readonly string[]>
>;

/**
 * `possible` when an upstream snippet call was already dispatched, so it may
 * have changed something before the failure.
 */
export type CodeModeErrorEffects = "none" | "possible";

/** The serializable fields of a {@link CodeModeError}. */
export interface CodeModeErrorFields {
  readonly code: CodeModeErrorCode;
  readonly detail: string;
  readonly recovery: string;
  readonly context: CodeModeErrorContext;
  readonly effects: CodeModeErrorEffects;
}

/** Recovery suffix used once an upstream operation may have completed. */
export const POSSIBLE_EFFECTS_RECOVERY =
  "One or more upstream operations may have completed. Check their effects before replaying the chain";

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Render `[execute] CODE: detail. Recovery: recovery.`
 *
 * @example
 * ```ts
 * formatCodeModeError("TIME_LIMIT", "The program used its 2000 ms of CPU", "Split the work");
 * // "[execute] TIME_LIMIT: The program used its 2000 ms of CPU. Recovery: Split the work."
 * ```
 */
export function formatCodeModeError(
  code: CodeModeErrorCode,
  detail: string,
  recovery: string,
): string {
  return `[execute] ${code}: ${detail.trim().replace(/[.!?]$/, "")}. Recovery: ${
    sentence(recovery)
  }`;
}

/**
 * A Code Mode failure with a stable code, a recovery hint and context.
 *
 * @example
 * ```ts
 * throw new CodeModeError("PROVIDER_UNKNOWN", "No provider is configured as cad", "Use one of the listed aliases", {
 *   context: { available: ["slicer"] },
 * });
 * ```
 */
export class CodeModeError extends Error {
  override readonly name = "CodeModeError";
  readonly code: CodeModeErrorCode;
  /** What went wrong, without the code prefix or the recovery hint. */
  readonly detail: string;
  readonly recovery: string;
  readonly context: CodeModeErrorContext;
  readonly effects: CodeModeErrorEffects;

  constructor(
    code: CodeModeErrorCode,
    detail: string,
    recovery: string,
    options: { context?: Record<string, unknown>; effects?: CodeModeErrorEffects } = {},
  ) {
    super(formatCodeModeError(code, detail, recovery));
    this.code = code;
    this.detail = detail;
    this.recovery = recovery;
    this.context = freezeContext(options.context ?? {});
    this.effects = options.effects ?? "none";
  }

  /** Plain fields, safe to post across a worker boundary. */
  toJSON(): CodeModeErrorFields {
    return {
      code: this.code,
      detail: this.detail,
      recovery: this.recovery,
      context: this.context,
      effects: this.effects,
    };
  }
}

function freezeContext(value: Record<string, unknown>): CodeModeErrorContext {
  const entries = Object.entries(value).filter(([, item]) =>
    typeof item === "string" || typeof item === "number" || typeof item === "boolean" ||
    (Array.isArray(item) && item.every((entry) => typeof entry === "string"))
  ).map(([key, item]) => [key, Array.isArray(item) ? Object.freeze([...item]) : item]);
  return Object.freeze(Object.fromEntries(entries));
}

/** True for a {@link CodeModeError}. */
export function isCodeModeError(error: unknown): error is CodeModeError {
  return error instanceof CodeModeError;
}

const KNOWN_CODES: ReadonlySet<string> = new Set(CODE_MODE_ERROR_CODES);

/**
 * Rebuild an error from {@link CodeModeErrorFields}, for example after it
 * crossed a worker boundary. Returns undefined for any other shape.
 */
export function codeModeErrorFromFields(value: unknown): CodeModeError | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fields = value as Record<string, unknown>;
  if (
    typeof fields.code !== "string" || !KNOWN_CODES.has(fields.code) ||
    typeof fields.detail !== "string" || typeof fields.recovery !== "string" ||
    (fields.effects !== "none" && fields.effects !== "possible") ||
    !fields.context || typeof fields.context !== "object" || Array.isArray(fields.context)
  ) {
    return undefined;
  }
  return new CodeModeError(fields.code as CodeModeErrorCode, fields.detail, fields.recovery, {
    context: fields.context as Record<string, unknown>,
    effects: fields.effects,
  });
}

/** The same failure, reported once an upstream operation may have completed. */
export function withPossibleEffects(error: CodeModeError): CodeModeError {
  if (error.effects === "possible") return error;
  return new CodeModeError(
    error.code,
    error.detail,
    `${error.recovery.trim().replace(/[.!?]$/, "")}. ${POSSIBLE_EFFECTS_RECOVERY}`,
    { context: error.context, effects: "possible" },
  );
}
