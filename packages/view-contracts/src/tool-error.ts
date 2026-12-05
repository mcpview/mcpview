/**
 * Tool error contract `mcpview.tool-error/1`.
 *
 * A planned failure of an MCP tool is a completed `tools/call` result with `isError: true`. Its
 * `structuredContent.error` is a {@linkcode ToolErrorPayload}: a closed UPPER_SNAKE `code`, a short
 * `message`, a flat and bounded `context`, one `recovery` sentence, `retryable` and `effects`.
 * A successful result reports what it adjusted or skipped with {@linkcode ToolWarning} entries and
 * one {@linkcode AnalysisStatus} per optional analysis.
 *
 * Producers build errors with {@linkcode ToolError} or a catalog from
 * {@linkcode defineToolErrorCatalog}. The constructor normalizes sizes and throws a
 * {@linkcode ToolErrorContractError} (a `TypeError`) on a type fault, so a produced payload always
 * passes {@linkcode readToolError}. Readers accept only the documented shape and return `undefined`
 * for anything else.
 *
 * The module has no import, no DOM access, no clock and no randomness. Lengths are JavaScript
 * string lengths (UTF-16 code units); truncation never splits a surrogate pair.
 *
 * @module
 */

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** Schema identity of the payload. Readers refuse any other value. */
export const TOOL_ERROR_SCHEMA = "mcpview.tool-error/1" as const;

/** Error and warning codes: an upper-case letter, then up to 63 upper-case letters, digits, `_`. */
export const TOOL_CODE_PATTERN: RegExp = Object.freeze(/^[A-Z][A-Z0-9_]{0,63}$/);

/** Context keys: camelCase, a lower-case letter, then up to 63 letters or digits. */
export const TOOL_CONTEXT_KEY_PATTERN: RegExp = Object.freeze(/^[a-z][A-Za-z0-9]{0,63}$/);

/**
 * Bounds of the contract. Producers normalize to them; readers refuse values beyond them.
 *
 * - `contextKeys`: keys in `context`, `truncated` included (so at most 15 fact keys).
 * - `contextString`: characters in a context string or in one item of a context array.
 * - `contextArray`: items in a context array.
 * - `message`, `recovery`: characters in these fields.
 * - `interpolated`: characters of a caller value quoted in `message` or `recovery`.
 * - `tool`: characters in the tool name. A tool name has 1 to 128 characters, the bound of the
 *   MCP tool name rule (SEP-986).
 */
export const TOOL_ERROR_LIMITS: Readonly<{
  contextKeys: 16;
  contextString: 1024;
  contextArray: 32;
  message: 300;
  recovery: 500;
  interpolated: 64;
  tool: 128;
}> = Object.freeze({
  contextKeys: 16,
  contextString: 1024,
  contextArray: 32,
  message: 300,
  recovery: 500,
  interpolated: 64,
  tool: 128,
});

/** Most fact keys a context may hold. `truncated` is the sixteenth key. */
const MAX_FACT_KEYS = TOOL_ERROR_LIMITS.contextKeys - 1;

/**
 * ajv options shared by `@mcpview/server` and `@mcpview/compose`, so that both build the same
 * `INVALID_INPUT`. `verbose` gives `observed`; `allErrors` gives `fields` and `violationCount`.
 */
export const TOOL_INPUT_AJV_OPTIONS: Readonly<{
  allErrors: true;
  verbose: true;
  strict: false;
  useDefaults: true;
  coerceTypes: false;
}> = Object.freeze({
  allErrors: true,
  verbose: true,
  strict: false,
  useDefaults: true,
  coerceTypes: false,
});

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/**
 * Facts about a failure: a flat object of strings, finite numbers, booleans and string arrays.
 * A missing key means unknown or not applicable; `null` is not a value. Same type as
 * `CodeModeErrorContext` in `@mcpview/compose`.
 */
export type ToolErrorContext = Readonly<
  Record<string, string | number | boolean | readonly string[]>
>;

/** `possible` when something may persist after the failure, such as a partly written file. */
export type ToolErrorEffects = "none" | "possible";

/** Value of `structuredContent.error` in a failed tool result. */
export interface ToolErrorPayload<Code extends string = string> {
  /** Always {@linkcode TOOL_ERROR_SCHEMA}. */
  readonly schemaVersion: typeof TOOL_ERROR_SCHEMA;
  /** Domain operation whose handler failed. */
  readonly tool: string;
  /** Stable code. Match on it, not on the message. */
  readonly code: Code;
  /** One sentence stating the fact, at most 300 characters. */
  readonly message: string;
  /** Bounded facts. */
  readonly context: ToolErrorContext;
  /** One imperative sentence for the calling agent, at most 500 characters. */
  readonly recovery: string;
  /** `true` only when the identical request can succeed later with no change. */
  readonly retryable: boolean;
  /** Whether something may persist after the failure. */
  readonly effects: ToolErrorEffects;
}

/** A complete failed tool result. It is a JSON-RPC result, not a JSON-RPC error. */
export interface ToolErrorResult<Code extends string = string> {
  /** Always `true`. */
  readonly isError: true;
  /** One text item with {@linkcode toolErrorText} of the payload, for text-only hosts. */
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
  /** The payload under `error`. */
  readonly structuredContent: { readonly error: ToolErrorPayload<Code> };
}

/** An adjustment or an omission reported in a successful result. Same bounds as an error. */
export interface ToolWarning<Code extends string = string> {
  /** Stable code. */
  readonly code: Code;
  /** One sentence, at most 300 characters. */
  readonly message: string;
  /** Bounded facts. */
  readonly context: ToolErrorContext;
}

/**
 * Status of one optional analysis. `complete` has no warning, `partial` has at least one and
 * keeps its data, `skipped` has exactly one that says why the data is absent.
 */
export type AnalysisStatus<Code extends string = string> =
  | { readonly status: "complete"; readonly warnings: readonly [] }
  | {
    readonly status: "partial";
    readonly warnings: readonly [ToolWarning<Code>, ...ToolWarning<Code>[]];
  }
  | { readonly status: "skipped"; readonly warnings: readonly [ToolWarning<Code>] };

/** Input of the {@linkcode ToolError} constructor. */
export interface ToolErrorFields<Code extends string = string> {
  /** Stable code matching {@linkcode TOOL_CODE_PATTERN}. */
  readonly code: Code;
  /** One sentence. Longer text is cut to 299 characters plus `…`. */
  readonly message: string;
  /** Facts. Longer strings and arrays are normalized (see {@linkcode ToolError}). */
  readonly context: ToolErrorContext;
  /** One sentence. Longer text is cut to 499 characters plus `…`. */
  readonly recovery: string;
  /** `true` only when the identical request can succeed later with no change. */
  readonly retryable: boolean;
  /** Whether something may persist after the failure. */
  readonly effects: ToolErrorEffects;
}

/** Plain fields of a {@linkcode ToolError}, as returned by `toJSON()`. */
export interface ToolErrorJSON<Code extends string = string> extends ToolErrorFields<Code> {
  /** `ToolError`, or the name of a subclass. */
  readonly name: string;
}

/** One catalog entry: the only source of `recovery`, `retryable` and `effects` for a code. */
export interface ToolErrorSpec {
  /** `true` only when the identical request can succeed later with no change. */
  readonly retryable: boolean;
  /** Fixed effects, or a function of the normalized context. */
  readonly effects: ToolErrorEffects | ((context: ToolErrorContext) => ToolErrorEffects);
  /** Recovery sentence, a function of the normalized context only. */
  readonly recovery: (context: ToolErrorContext) => string;
}

/** Codes shared by every server. A catalog includes their specs by identity, never by copy. */
export type ReservedToolErrorCode =
  | "INVALID_INPUT"
  | "UNAVAILABLE"
  | "CANCELLED"
  | "BUSY"
  | "RATE_LIMITED";

/** A closed set of error codes with their specs, built by {@linkcode defineToolErrorCatalog}. */
export interface ToolErrorCatalog<Code extends string = string> {
  /** Codes in declaration order. */
  readonly codes: readonly Code[];
  /** Build normalized constructor fields, for subclasses of {@linkcode ToolError}. */
  fields(code: Code, message: string, context: ToolErrorContext): ToolErrorFields<Code>;
  /** Build a {@linkcode ToolError} whose recovery, retryable and effects come from the spec. */
  create(code: Code, message: string, context: ToolErrorContext): ToolError<Code>;
}

/** A closed set of warning codes, built by {@linkcode defineToolWarningCatalog}. */
export interface ToolWarningCatalog<Codes extends readonly string[]> {
  /** Codes in declaration order. */
  readonly codes: Codes;
  /** Build a normalized, frozen warning. */
  create(
    code: Codes[number],
    message: string,
    context: ToolErrorContext,
  ): ToolWarning<Codes[number]>;
}

/** One ajv error object, typed structurally so that this package does not depend on ajv. */
export interface SchemaIssue {
  /** JSON Pointer of the failing value. */
  readonly instancePath: string;
  /** Schema location of the failing keyword, such as `#/properties/width/maximum`. */
  readonly schemaPath: string;
  /** Failing JSON Schema keyword. */
  readonly keyword: string;
  /** Keyword parameters, such as `limit`, `missingProperty` or `allowedValues`. */
  readonly params: Readonly<Record<string, unknown>>;
  /** Failing value. Present when ajv runs with `verbose: true`. */
  readonly data?: unknown;
  /** Value of the failing keyword in the schema. Present with `verbose: true`. */
  readonly schema?: unknown;
}

// ---------------------------------------------------------------------------------------------
// Contract errors: faults of the calling code
// ---------------------------------------------------------------------------------------------

/** Every code a {@linkcode ToolErrorContractError} can carry. Codes are API: never rename one. */
export const TOOL_ERROR_CONTRACT_ERROR_CODES: readonly [
  "TOOL_ERROR_FIELD_INVALID",
  "TOOL_ERROR_CODE_INVALID",
  "TOOL_ERROR_CONTEXT_INVALID",
  "TOOL_ERROR_CONTEXT_TOO_MANY_KEYS",
  "TOOL_ERROR_CODE_UNKNOWN",
  "TOOL_ERROR_CODE_DUPLICATE",
  "TOOL_ERROR_RESERVED_REDEFINED",
  "TOOL_ERROR_SPEC_INVALID",
  "TOOL_ERROR_ARGUMENT_INVALID",
] = Object.freeze(
  [
    "TOOL_ERROR_FIELD_INVALID",
    "TOOL_ERROR_CODE_INVALID",
    "TOOL_ERROR_CONTEXT_INVALID",
    "TOOL_ERROR_CONTEXT_TOO_MANY_KEYS",
    "TOOL_ERROR_CODE_UNKNOWN",
    "TOOL_ERROR_CODE_DUPLICATE",
    "TOOL_ERROR_RESERVED_REDEFINED",
    "TOOL_ERROR_SPEC_INVALID",
    "TOOL_ERROR_ARGUMENT_INVALID",
  ] as const,
);
/** One of {@linkcode TOOL_ERROR_CONTRACT_ERROR_CODES}. */
export type ToolErrorContractErrorCode = typeof TOOL_ERROR_CONTRACT_ERROR_CODES[number];

/** Plain fields of a {@linkcode ToolErrorContractError}, as returned by `toJSON()`. */
export interface ToolErrorContractErrorFields {
  /** Always `ToolErrorContractError`. */
  readonly name: "ToolErrorContractError";
  /** Stable error code. */
  readonly code: ToolErrorContractErrorCode;
  /** Code, detail and recovery in one line, for logs. */
  readonly message: string;
  /** Facts such as `field` (a JSON Pointer that starts with the parameter name) and `reason`. */
  readonly context: ToolErrorContext;
  /** One corrective action. */
  readonly recovery: string;
}

/**
 * A fault of the calling code: a value of the wrong type, a malformed code, a catalog that
 * redefines a reserved code. It is a defect to fix in the code, not a tool result. Match on
 * `code`, read `context.field` (a JSON Pointer that starts with the parameter name) and
 * `context.reason`, and apply `recovery`.
 */
export class ToolErrorContractError extends TypeError {
  /** Always `ToolErrorContractError`. */
  override readonly name: "ToolErrorContractError" = "ToolErrorContractError";
  /** Stable error code. Match on it, not on the message. */
  readonly code: ToolErrorContractErrorCode;
  /** Frozen facts about the fault. */
  readonly context: ToolErrorContext;
  /** One corrective action. */
  readonly recovery: string;

  /** Build an error. `context` is copied and frozen. */
  constructor(
    code: ToolErrorContractErrorCode,
    detail: string,
    recovery: string,
    context: ToolErrorContext,
  ) {
    super(`${code}: ${detail} Recovery: ${recovery}`);
    this.code = code;
    this.recovery = recovery;
    this.context = freezeContext({ ...context });
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps the code, context and recovery. */
  toJSON(): ToolErrorContractErrorFields {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------------------------

type Facts = Record<string, string | number | boolean | readonly string[]>;

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.prototype.toString.call(value) === "[object Object]";
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Own-property check. The ES2022 helper would make dnt add a global polyfill to the npm build. */
function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** `observed` for a refused scalar (a string through `clipValue`), otherwise `observedType`. */
function observedFacts(value: unknown): Facts {
  if (typeof value === "string") return { observed: clipValue(value) };
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return { observed: value };
  }
  return { observedType: typeName(value) };
}

function freezeContext(context: Facts): ToolErrorContext {
  for (const value of Object.values(context)) {
    if (Array.isArray(value)) Object.freeze(value);
  }
  return Object.freeze(context);
}

function freezeDeep<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeDeep(item);
    Object.freeze(value);
  }
  return value;
}

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** At most `max` leading code units, without cutting a surrogate pair. */
function takeHead(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  if (
    end > 0 && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** At most `max` trailing code units, without cutting a surrogate pair. */
function takeTail(text: string, max: number): string {
  if (text.length <= max) return text;
  let start = text.length - max;
  if (isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) {
    start += 1;
  }
  return text.slice(start);
}

/** Head kept, `…` appended, total at most `max`. */
function clipHead(text: string, max: number): string {
  return text.length <= max ? text : `${takeHead(text, max - 1)}…`;
}

/** Number of Unicode code points, as JSON Schema counts `minLength` and `maxLength`. */
function codePointLength(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    if (
      isHighSurrogate(text.charCodeAt(index)) && index + 1 < text.length &&
      isLowSurrogate(text.charCodeAt(index + 1))
    ) {
      index += 1;
    }
    count += 1;
  }
  return count;
}

/** RFC 6901 escaping of one reference token. */
function escapePointer(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function argumentFault(
  field: string,
  detail: string,
  recovery: string,
  facts: Facts = {},
): ToolErrorContractError {
  return new ToolErrorContractError("TOOL_ERROR_ARGUMENT_INVALID", detail, recovery, {
    field,
    ...facts,
  });
}

function assertPositiveInteger(value: unknown, field: string): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw argumentFault(
      field,
      "The bound is not an integer of at least 1.",
      "Pass an integer >= 1.",
      {
        expected: "integer >= 1",
        observedType: typeName(value),
      },
    );
  }
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string") {
    throw argumentFault(field, "The value is not a string.", "Pass a string.", {
      expected: "string",
      observedType: typeName(value),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Context normalization and reserved keys (README, sections Normalization and Field rules)
// ---------------------------------------------------------------------------------------------

type ReservedType = "string" | "number" | "scalar" | "string[]";

/** Types of the reserved context keys. A reserved key with another type is a fault. */
const RESERVED_CONTEXT_KEYS: Readonly<Record<string, ReservedType>> = Object.freeze({
  field: "string",
  fields: "string[]",
  keyword: "string",
  path: "string",
  observed: "scalar",
  expected: "scalar",
  limit: "number",
  unit: "string",
  maxAllowed: "number",
  allowed: "string[]",
  requested: "scalar",
  applied: "scalar",
  reason: "string",
  engineMessage: "string",
  cdpMethod: "string",
  osCode: "string",
  exitCode: "number",
  signal: "string",
  stderrTail: "string",
  stdoutTail: "string",
  phase: "string",
  snippet: "string",
  resourceUri: "string",
  retryAfterMs: "number",
  truncated: "string[]",
});

const REASON_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function matchesReserved(value: unknown, type: ReservedType): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "scalar":
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    case "string[]":
      return Array.isArray(value);
  }
}

const CONTEXT_RECOVERY: Readonly<Record<string, string>> = Object.freeze({
  not_an_object:
    "Pass context as a flat object of strings, finite numbers, booleans and string arrays.",
  key_format:
    "Name context keys in camelCase: a lower-case letter, then letters or digits, 64 at most.",
  null_value: "Omit the key when the fact is unknown; null is not a context value.",
  undefined_value: "Omit the key when the fact is unknown; undefined is not a context value.",
  nested_object: "Flatten the object into separate keys, or pass a string array.",
  non_finite_number: "Pass a finite number, or omit the key.",
  unsupported_type: "Pass a string, a finite number, a boolean or a string array.",
  array_item_not_string: "Pass an array whose items are all strings.",
  reserved_key_type: "Pass this reserved key with the type in context.expected, or omit it.",
  reason_format: "Pass reason as a snake_case value from the closed list documented for the code.",
  truncated_invalid:
    "Omit truncated: the constructor adds it. When passed back, it lists other keys once each.",
});

function contextFault(field: string, reason: string, facts: Facts = {}): ToolErrorContractError {
  return new ToolErrorContractError(
    "TOOL_ERROR_CONTEXT_INVALID",
    `The context value at ${clipValue(field)} is not allowed (${reason}).`,
    CONTEXT_RECOVERY[reason],
    { field, reason, ...facts },
  );
}

interface NormalizedContext {
  readonly context: ToolErrorContext;
  /** `true` when a value was shortened by this call. */
  readonly shortened: boolean;
}

/**
 * Validate and normalize a context. Throws a {@linkcode ToolErrorContractError} on a type fault.
 * `base` is the JSON Pointer of the context in the caller's input.
 */
function normalizeContext(value: unknown, base: string): NormalizedContext {
  if (!isRecordLike(value)) {
    throw contextFault(base, "not_an_object", { observedType: typeName(value) });
  }
  const keys = Object.keys(value);
  const factKeys = keys.filter((key) => key !== "truncated");
  if (factKeys.length > MAX_FACT_KEYS) {
    throw new ToolErrorContractError(
      "TOOL_ERROR_CONTEXT_TOO_MANY_KEYS",
      `The context has ${factKeys.length} fact keys; at most ${MAX_FACT_KEYS} are allowed.`,
      `Keep at most ${MAX_FACT_KEYS} fact keys in the context.`,
      { field: base, limit: MAX_FACT_KEYS, observed: factKeys.length, unit: "keys" },
    );
  }
  const facts: Facts = {};
  const shortenedKeys = new Set<string>();
  for (const key of keys) {
    const field = `${base}/${clipValue(escapePointer(key))}`;
    if (!TOOL_CONTEXT_KEY_PATTERN.test(key)) throw contextFault(field, "key_format");
    // truncated is checked once every fact key is known (readIncomingTruncated).
    if (key === "truncated") continue;
    const item: unknown = value[key];
    if (hasOwn(RESERVED_CONTEXT_KEYS, key)) {
      const reserved = RESERVED_CONTEXT_KEYS[key];
      if (item !== null && item !== undefined && !matchesReserved(item, reserved)) {
        throw contextFault(field, "reserved_key_type", {
          expected: reserved,
          observedType: typeName(item),
        });
      }
    }
    if (typeof item === "string") {
      const kept = takeTail(item, TOOL_ERROR_LIMITS.contextString);
      if (kept.length !== item.length) shortenedKeys.add(key);
      if (key === "reason" && !REASON_PATTERN.test(item)) {
        throw contextFault(field, "reason_format");
      }
      facts[key] = kept;
    } else if (typeof item === "number") {
      if (!Number.isFinite(item)) throw contextFault(field, "non_finite_number");
      facts[key] = item;
    } else if (typeof item === "boolean") {
      facts[key] = item;
    } else if (Array.isArray(item)) {
      const list: string[] = [];
      let shortened = item.length > TOOL_ERROR_LIMITS.contextArray;
      // A for loop, not map: holes in a sparse array must be read as undefined and rejected.
      for (let index = 0; index < item.length; index++) {
        const entry: unknown = item[index];
        if (typeof entry !== "string") {
          throw contextFault(`${field}/${index}`, "array_item_not_string", {
            observedType: typeName(entry),
          });
        }
        if (index < TOOL_ERROR_LIMITS.contextArray) {
          const kept = takeTail(entry, TOOL_ERROR_LIMITS.contextString);
          if (kept.length !== entry.length) shortened = true;
          list.push(kept);
        }
      }
      if (shortened) shortenedKeys.add(key);
      facts[key] = list;
    } else if (item === null) {
      throw contextFault(field, "null_value");
    } else if (item === undefined) {
      throw contextFault(field, "undefined_value");
    } else if (typeof item === "object") {
      throw contextFault(field, "nested_object");
    } else {
      throw contextFault(field, "unsupported_type", { observedType: typeName(item) });
    }
  }
  const incoming = readIncomingTruncated(value, factKeys, `${base}/truncated`);
  const truncated = factKeys.filter((key) => incoming.has(key) || shortenedKeys.has(key));
  if (truncated.length > 0) facts.truncated = truncated;
  return { context: freezeContext(facts), shortened: shortenedKeys.size > 0 };
}

function readIncomingTruncated(
  value: Record<string, unknown>,
  factKeys: readonly string[],
  field: string,
): ReadonlySet<string> {
  if (!hasOwn(value, "truncated")) return new Set();
  const list: unknown = value.truncated;
  if (!Array.isArray(list) || list.length === 0) throw contextFault(field, "truncated_invalid");
  const names = new Set<string>();
  for (let index = 0; index < list.length; index++) {
    const name: unknown = list[index];
    if (typeof name !== "string" || !factKeys.includes(name) || names.has(name)) {
      throw contextFault(field, "truncated_invalid");
    }
    names.add(name);
  }
  return names;
}

/** Read a context without changing it: `undefined` for a fault or for a value beyond a bound. */
function readContext(value: unknown): ToolErrorContext | undefined {
  try {
    const normalized = normalizeContext(value, "/context");
    return normalized.shortened ? undefined : normalized.context;
  } catch (error) {
    if (error instanceof ToolErrorContractError) return undefined;
    // defect: an unexpected exception in the reader must stay visible.
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// ToolError
// ---------------------------------------------------------------------------------------------

const TOOL_ERROR_BRAND: unique symbol = Symbol.for(TOOL_ERROR_SCHEMA);
const EFFECTS: readonly ToolErrorEffects[] = Object.freeze(["none", "possible"] as const);

function isEffects(value: unknown): value is ToolErrorEffects {
  return value === "none" || value === "possible";
}

function isSentence(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function fieldFault(field: string, expected: string, value: unknown): ToolErrorContractError {
  return new ToolErrorContractError(
    "TOOL_ERROR_FIELD_INVALID",
    `The field ${field} is not ${expected}.`,
    `Pass ${expected} as ${field}.`,
    { field, expected, ...observedFacts(value) },
  );
}

function assertCode(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !TOOL_CODE_PATTERN.test(value)) {
    throw new ToolErrorContractError(
      "TOOL_ERROR_CODE_INVALID",
      `The code at ${field} does not match ${TOOL_CODE_PATTERN.source}.`,
      "Use an UPPER_SNAKE code of at most 64 characters that starts with a letter.",
      {
        field,
        expected: TOOL_CODE_PATTERN.source,
        ...(typeof value === "string"
          ? { observed: clipValue(value) }
          : { observedType: typeName(value) }),
      },
    );
  }
}

function normalizeMessage(value: unknown, field: string): string {
  if (!isSentence(value)) throw fieldFault(field, "a non-empty string", value);
  return clipHead(value, TOOL_ERROR_LIMITS.message);
}

function normalizeRecovery(value: unknown, field: string): string {
  if (!isSentence(value)) throw fieldFault(field, "a non-empty string", value);
  return clipHead(value, TOOL_ERROR_LIMITS.recovery);
}

function normalizeFields<Code extends string>(
  value: unknown,
  base: string,
): ToolErrorFields<Code> {
  if (!isRecordLike(value)) throw fieldFault(base, "an object", value);
  assertCode(value.code, `${base}/code`);
  const message = normalizeMessage(value.message, `${base}/message`);
  const { context } = normalizeContext(value.context, `${base}/context`);
  const recovery = normalizeRecovery(value.recovery, `${base}/recovery`);
  if (typeof value.retryable !== "boolean") {
    throw fieldFault(`${base}/retryable`, "a boolean", value.retryable);
  }
  if (!isEffects(value.effects)) {
    throw new ToolErrorContractError(
      "TOOL_ERROR_FIELD_INVALID",
      `The field ${base}/effects is not one of the allowed values.`,
      'Pass "none", or "possible" when something may persist after the failure.',
      { field: `${base}/effects`, allowed: EFFECTS, ...observedFacts(value.effects) },
    );
  }
  return Object.freeze({
    code: value.code as Code,
    message,
    context,
    recovery,
    retryable: value.retryable,
    effects: value.effects,
  });
}

/**
 * A planned tool failure, thrown by a handler and turned into a {@linkcode ToolErrorResult}.
 *
 * The constructor copies and normalizes its input (see the README section Normalization):
 *
 * - a context string longer than 1024 characters keeps its last 1024 characters;
 * - a context array longer than 32 items keeps its first 32 items, each item keeps its last 1024
 *   characters;
 * - every shortened key is listed, in key order, in `context.truncated`, which counts as the
 *   sixteenth key;
 * - `message` longer than 300 characters and `recovery` longer than 500 keep their head and end
 *   with `…`.
 *
 * It throws a {@linkcode ToolErrorContractError} on a type fault: more than 15 fact keys, `null`
 * or `undefined`, a nested object, a non-finite number, a key that is not camelCase, a reserved
 * key of the wrong type (see the README table of reserved context keys), a `reason` that is not
 * snake_case, an empty message or recovery, a malformed code or an unknown `effects`.
 *
 * Instances carry the mark `Symbol.for("mcpview.tool-error/1")`, so {@linkcode isToolError} works
 * across two copies of this package. `cause` stays out of the payload and out of `toJSON()`.
 *
 * @example
 * ```ts
 * throw new ToolError({
 *   code: "SLICER_TIMEOUT",
 *   message: "PrusaSlicer did not finish within 120000 ms.",
 *   context: { field: "/timeout_ms", limit: 120000, maxAllowed: 1800000, unit: "ms" },
 *   recovery: "Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
 *   retryable: false,
 *   effects: "none",
 * });
 * ```
 */
export class ToolError<Code extends string = string> extends Error {
  /** `ToolError`. A subclass may set its own name. */
  override readonly name: string = "ToolError";
  /** Stable code. Match on it, not on the message. */
  readonly code: Code;
  /** Frozen, normalized facts. */
  readonly context: ToolErrorContext;
  /** One imperative sentence for the calling agent. */
  readonly recovery: string;
  /** `true` only when the identical request can succeed later with no change. */
  readonly retryable: boolean;
  /** Whether something may persist after the failure. */
  readonly effects: ToolErrorEffects;

  /** Build a normalized error. Throws {@linkcode ToolErrorContractError} on a type fault. */
  constructor(fields: ToolErrorFields<Code>, options?: ErrorOptions) {
    const normalized = normalizeFields<Code>(fields, "/fields");
    super(normalized.message, options);
    this.code = normalized.code;
    this.context = normalized.context;
    this.recovery = normalized.recovery;
    this.retryable = normalized.retryable;
    this.effects = normalized.effects;
  }

  /** Plain fields, so that `JSON.stringify(error)` keeps every contract field. */
  toJSON(): ToolErrorJSON<Code> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
      retryable: this.retryable,
      effects: this.effects,
    };
  }
}

Object.defineProperty(ToolError.prototype, TOOL_ERROR_BRAND, { value: true });

/**
 * `true` for a {@linkcode ToolError}, including one built by another copy of this package. An
 * `Error` that carries the same fields without the mark is not a tool error.
 */
export function isToolError(value: unknown): value is ToolError {
  return typeof value === "object" && value !== null &&
    (value as { readonly [TOOL_ERROR_BRAND]?: unknown })[TOOL_ERROR_BRAND] === true;
}

// ---------------------------------------------------------------------------------------------
// Payload, result and text
// ---------------------------------------------------------------------------------------------

function isToolName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= TOOL_ERROR_LIMITS.tool;
}

const TOOL_NAME_EXPECTED = `a string of 1 to ${TOOL_ERROR_LIMITS.tool} characters`;

function assertToolName(value: unknown): asserts value is string {
  if (typeof value !== "string") throw fieldFault("/tool", TOOL_NAME_EXPECTED, value);
  if (value.length > 0 && value.length <= TOOL_ERROR_LIMITS.tool) return;
  throw new ToolErrorContractError(
    "TOOL_ERROR_FIELD_INVALID",
    `The tool name has ${value.length} characters; it must have 1 to ${TOOL_ERROR_LIMITS.tool}.`,
    `Register the tool under a name of 1 to ${TOOL_ERROR_LIMITS.tool} characters (MCP tool name rule).`,
    {
      field: "/tool",
      expected: TOOL_NAME_EXPECTED,
      observed: value.length,
      limit: value.length === 0 ? 1 : TOOL_ERROR_LIMITS.tool,
      unit: "chars",
    },
  );
}

/**
 * The payload of a tool error. `tool` names the domain operation, 1 to 128 characters, the bound
 * of the MCP tool name rule (SEP-986); a server should refuse longer names when it registers the
 * tool. The fields of `error` are normalized again, so a subclass that changed them still gives a
 * bounded payload.
 */
export function toolErrorPayload<C extends string>(
  tool: string,
  error: ToolError<C>,
): ToolErrorPayload<C> {
  assertToolName(tool);
  if (!isToolError(error)) {
    throw argumentFault("/error", "The value is not a ToolError.", "Pass a ToolError instance.", {
      observedType: typeName(error),
    });
  }
  const fields = normalizeFields<C>({
    code: error.code,
    message: error.message,
    context: error.context,
    recovery: error.recovery,
    retryable: error.retryable,
    effects: error.effects,
  }, "/error");
  return Object.freeze({
    schemaVersion: TOOL_ERROR_SCHEMA,
    tool,
    code: fields.code,
    message: fields.message,
    context: fields.context,
    recovery: fields.recovery,
    retryable: fields.retryable,
    effects: fields.effects,
  });
}

/** The complete, frozen failed result: `isError`, the text fallback and the payload. */
export function toolErrorResult<C extends string>(
  tool: string,
  error: ToolError<C>,
): ToolErrorResult<C> {
  const payload = toolErrorPayload(tool, error);
  return Object.freeze({
    isError: true,
    content: Object.freeze(
      [Object.freeze({ type: "text", text: toolErrorText(payload) })] as const,
    ),
    structuredContent: Object.freeze({ error: payload }),
  });
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The text fallback `[tool] CODE: message. Recovery: recovery.`. It follows the template of
 * `formatCodeModeError` in `@mcpview/compose`, which writes `[execute]` where this function writes
 * the tool name: for the tool `execute`, both give the same text. A final `.`, `!` or `?` of the
 * message is replaced by `.`, and the recovery gets a final `.` when it has none. Throws
 * {@linkcode ToolErrorContractError} when the payload does not conform.
 */
export function toolErrorText(payload: ToolErrorPayload): string {
  const read = readPayload(payload);
  if (read === undefined) {
    throw argumentFault(
      "/payload",
      "The payload does not conform to mcpview.tool-error/1.",
      "Pass a payload built by toolErrorPayload.",
    );
  }
  return `[${read.tool}] ${read.code}: ${read.message.trim().replace(/[.!?]$/, "")}. Recovery: ${
    sentence(read.recovery)
  }`;
}

// ---------------------------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------------------------

function readPayload(value: unknown): ToolErrorPayload | undefined {
  if (!isRecordLike(value)) return undefined;
  if (value.schemaVersion !== TOOL_ERROR_SCHEMA) return undefined;
  if (!isToolName(value.tool)) return undefined;
  if (typeof value.code !== "string" || !TOOL_CODE_PATTERN.test(value.code)) return undefined;
  if (!isSentence(value.message) || value.message.length > TOOL_ERROR_LIMITS.message) {
    return undefined;
  }
  const context = readContext(value.context);
  if (context === undefined) return undefined;
  if (!isSentence(value.recovery) || value.recovery.length > TOOL_ERROR_LIMITS.recovery) {
    return undefined;
  }
  if (typeof value.retryable !== "boolean" || !isEffects(value.effects)) return undefined;
  return Object.freeze({
    schemaVersion: TOOL_ERROR_SCHEMA,
    tool: value.tool,
    code: value.code,
    message: value.message,
    context,
    recovery: value.recovery,
    retryable: value.retryable,
    effects: value.effects,
  });
}

/**
 * Read the payload of a failed tool result. Requires `isError: true` and
 * `structuredContent.error` with every field of the contract, bounds included. Unknown keys are
 * ignored and not copied (forward compatibility of `/1`); `content` is not read. Returns a frozen
 * copy, or `undefined` for any other shape, including the former `{ error: { code, message } }`.
 */
export function readToolError(result: unknown): ToolErrorPayload | undefined {
  if (!isRecordLike(result) || result.isError !== true) return undefined;
  const structured = result.structuredContent;
  if (!isRecordLike(structured)) return undefined;
  return readPayload(structured.error);
}

function readWarning(value: unknown): ToolWarning | undefined {
  if (!isRecordLike(value)) return undefined;
  if (typeof value.code !== "string" || !TOOL_CODE_PATTERN.test(value.code)) return undefined;
  if (!isSentence(value.message) || value.message.length > TOOL_ERROR_LIMITS.message) {
    return undefined;
  }
  const context = readContext(value.context);
  if (context === undefined) return undefined;
  return Object.freeze({ code: value.code, message: value.message, context });
}

/**
 * Read a `warnings` list. Each warning needs `code`, `message` and `context` within the bounds;
 * unknown keys are ignored. A code may appear once. Returns a frozen copy, `[]`
 * for an empty list, or `undefined` for any other shape.
 */
export function readToolWarnings(value: unknown): readonly ToolWarning[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const warnings: ToolWarning[] = [];
  const codes = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const warning = readWarning(value[index]);
    if (warning === undefined || codes.has(warning.code)) return undefined;
    codes.add(warning.code);
    warnings.push(warning);
  }
  return Object.freeze(warnings);
}

/**
 * Read an analysis status. `complete` needs no warning, `partial` at least one, `skipped` exactly
 * one. Returns a frozen copy, or `undefined` for any other shape.
 */
export function readAnalysisStatus(value: unknown): AnalysisStatus | undefined {
  if (!isRecordLike(value)) return undefined;
  const warnings = readToolWarnings(value.warnings);
  if (warnings === undefined) return undefined;
  const { status } = value;
  const valid = (status === "complete" && warnings.length === 0) ||
    (status === "partial" && warnings.length >= 1) ||
    (status === "skipped" && warnings.length === 1);
  if (!valid) return undefined;
  return Object.freeze({ status, warnings }) as AnalysisStatus;
}

// ---------------------------------------------------------------------------------------------
// Catalogs
// ---------------------------------------------------------------------------------------------

interface StoredSpec {
  readonly retryable: boolean;
  readonly effects: ToolErrorEffects | ((context: ToolErrorContext) => ToolErrorEffects);
  readonly recovery: (context: ToolErrorContext) => string;
}

function specFault(field: string, detail: string, recovery: string): ToolErrorContractError {
  return new ToolErrorContractError("TOOL_ERROR_SPEC_INVALID", detail, recovery, { field });
}

function storeSpec(code: string, spec: unknown): StoredSpec {
  const base = `/specs/${code}`;
  if (!isRecordLike(spec)) {
    throw specFault(base, "The spec is not an object.", "Pass { retryable, effects, recovery }.");
  }
  if (typeof spec.retryable !== "boolean") {
    throw specFault(`${base}/retryable`, "retryable is not a boolean.", "Pass true or false.");
  }
  if (!isEffects(spec.effects) && typeof spec.effects !== "function") {
    throw specFault(
      `${base}/effects`,
      "effects is neither an allowed value nor a function.",
      'Pass "none", "possible", or a function of the context that returns one of them.',
    );
  }
  if (typeof spec.recovery !== "function") {
    throw specFault(
      `${base}/recovery`,
      "recovery is not a function.",
      "Pass a function of the context that returns the recovery sentence.",
    );
  }
  return Object.freeze({
    retryable: spec.retryable,
    effects: spec.effects as StoredSpec["effects"],
    recovery: spec.recovery as StoredSpec["recovery"],
  });
}

function unknownCode(code: unknown, codes: readonly string[]): ToolErrorContractError {
  return new ToolErrorContractError(
    "TOOL_ERROR_CODE_UNKNOWN",
    "The code is not declared in this catalog.",
    "Use one of the codes listed in context.allowed, or declare the code in the catalog.",
    {
      field: "/code",
      allowed: codes,
      ...(typeof code === "string" ? { observed: clipValue(code) } : {
        observedType: typeName(code),
      }),
    },
  );
}

/**
 * Define the closed error catalog of a server. Each key is a code; each value is its spec. A
 * reserved code (see {@linkcode RESERVED_TOOL_ERRORS}) must use the reserved spec of that code
 * itself. A reserved spec from another copy of this package is accepted: each one carries the mark
 * `Symbol.for("mcpview.tool-error/1#reserved")`, which a copy made with `{ ...spec }` does not have.
 *
 * Throws {@linkcode ToolErrorContractError} at definition time when a code does not match
 * {@linkcode TOOL_CODE_PATTERN}, when a spec is malformed, or when a reserved code is redefined.
 * The specs are copied: later changes to the input object have no effect.
 *
 * @example
 * ```ts
 * const SLICER_ERRORS = defineToolErrorCatalog({
 *   INVALID_INPUT: RESERVED_TOOL_ERRORS.INVALID_INPUT,
 *   SLICER_TIMEOUT: {
 *     retryable: false,
 *     effects: "none",
 *     recovery: (context) => `Call again with timeout_ms at most ${context.maxAllowed}.`,
 *   },
 * });
 * throw SLICER_ERRORS.create("SLICER_TIMEOUT", "PrusaSlicer did not finish within 120000 ms.", {
 *   field: "/timeout_ms",
 *   limit: 120000,
 *   maxAllowed: 1800000,
 *   unit: "ms",
 * });
 * ```
 */
export function defineToolErrorCatalog<const S extends Record<string, ToolErrorSpec>>(
  specs: S,
): ToolErrorCatalog<keyof S & string> {
  type Code = keyof S & string;
  if (!isRecordLike(specs)) {
    throw argumentFault(
      "/specs",
      "The specs are not an object.",
      "Pass an object of specs keyed by code.",
      {
        observedType: typeName(specs),
      },
    );
  }
  const stored = new Map<string, StoredSpec>();
  for (const code of Object.keys(specs)) {
    assertCode(code, `/specs/${clipValue(escapePointer(code))}`);
    const spec: unknown = specs[code];
    if (hasOwn(RESERVED_TOOL_ERRORS, code) && reservedCodeOf(spec) !== code) {
      throw new ToolErrorContractError(
        "TOOL_ERROR_RESERVED_REDEFINED",
        `${code} is a reserved code and its spec is not the reserved spec of ${code}.`,
        `Use RESERVED_TOOL_ERRORS.${code} itself, not a copy or a new spec.`,
        { field: `/specs/${code}`, observed: code },
      );
    }
    stored.set(code, storeSpec(code, spec));
  }
  const codes = Object.freeze([...stored.keys()]) as readonly Code[];

  function fields(code: Code, message: string, context: ToolErrorContext): ToolErrorFields<Code> {
    const spec = typeof code === "string" ? stored.get(code) : undefined;
    if (spec === undefined) throw unknownCode(code, codes);
    const normalizedMessage = normalizeMessage(message, "/message");
    const normalized = normalizeContext(context, "/context").context;
    const recovery: unknown = spec.recovery(normalized);
    if (!isSentence(recovery)) {
      throw specFault(
        `/specs/${code}/recovery`,
        "The recovery function did not return a non-empty string.",
        "Return the recovery sentence from the spec's recovery function.",
      );
    }
    const effects: unknown = typeof spec.effects === "function"
      ? spec.effects(normalized)
      : spec.effects;
    if (!isEffects(effects)) {
      throw specFault(
        `/specs/${code}/effects`,
        "The effects function did not return an allowed value.",
        'Return "none" or "possible" from the spec\'s effects function.',
      );
    }
    return Object.freeze({
      code,
      message: normalizedMessage,
      context: normalized,
      recovery: clipHead(recovery, TOOL_ERROR_LIMITS.recovery),
      retryable: spec.retryable,
      effects,
    });
  }

  return Object.freeze({
    codes,
    fields,
    create(code: Code, message: string, context: ToolErrorContext): ToolError<Code> {
      return new ToolError<Code>(fields(code, message, context));
    },
  });
}

/**
 * Define the closed warning catalog of a server. `create` normalizes like {@linkcode ToolError}
 * (same bounds, `truncated`, same type faults), so a produced warning always passes
 * {@linkcode readToolWarnings}.
 *
 * Throws {@linkcode ToolErrorContractError} at definition time when a code does not match
 * {@linkcode TOOL_CODE_PATTERN} or appears twice.
 */
export function defineToolWarningCatalog<const C extends readonly string[]>(
  codes: C,
): ToolWarningCatalog<C> {
  if (!Array.isArray(codes)) {
    throw argumentFault("/codes", "The codes are not an array.", "Pass an array of codes.", {
      observedType: typeName(codes),
    });
  }
  const known = new Set<string>();
  for (let index = 0; index < codes.length; index++) {
    const code: unknown = codes[index];
    assertCode(code, `/codes/${index}`);
    if (known.has(code)) {
      throw new ToolErrorContractError(
        "TOOL_ERROR_CODE_DUPLICATE",
        `The warning code ${code} appears twice.`,
        "List each warning code once.",
        { field: `/codes/${index}`, observed: code },
      );
    }
    known.add(code);
  }
  const frozen = Object.freeze([...known]) as unknown as C;
  return Object.freeze({
    codes: frozen,
    create(code: C[number], message: string, context: ToolErrorContext): ToolWarning<C[number]> {
      if (typeof code !== "string" || !known.has(code)) throw unknownCode(code, frozen);
      return Object.freeze({
        code,
        message: normalizeMessage(message, "/message"),
        context: normalizeContext(context, "/context").context,
      });
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/**
 * A caller value quoted in a message or a recovery: unchanged when it has at most `max`
 * characters, otherwise `…` followed by its last `max - 1` characters. `max` defaults to
 * {@linkcode TOOL_ERROR_LIMITS}`.interpolated` (64).
 */
export function clipValue(value: string, max: number = TOOL_ERROR_LIMITS.interpolated): string {
  assertString(value, "/value");
  assertPositiveInteger(max, "/max");
  return value.length <= max ? value : `…${takeTail(value, max - 1)}`;
}

const TOKEN_PATTERN = /^<[A-Za-z0-9_.-]{1,32}>$/;
const PRIVATE_ROOTS = Object.freeze(["/var", "/tmp", "/etc"] as const);
/** Characters that continue a file name. A `.` continues it only when one of these follows. */
const NAME_CHAR = /[\p{L}\p{N}\p{M}_~+@%=#$-]/u;
/** The path ends inside a name: a name character, maybe followed by dots. */
const ENDS_IN_NAME = /[\p{L}\p{N}\p{M}_~+@%=#$-]\.*$/u;
/** The path starts inside a name: dots, maybe, then a name character. */
const STARTS_IN_NAME = /^\.*[\p{L}\p{N}\p{M}_~+@%=#$-]/u;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** `true` when the text from `index` on continues a name: dots, maybe, then a name character. */
function nameFollows(text: string, index: number): boolean {
  let at = index;
  while (text.charCodeAt(at) === 0x2e) at++;
  if (at >= text.length) return false;
  const pair = isHighSurrogate(text.charCodeAt(at)) && isLowSurrogate(text.charCodeAt(at + 1));
  return NAME_CHAR.test(text.slice(at, at + (pair ? 2 : 1)));
}

/** `true` when the text before `index` ends a name: a name character, maybe followed by dots. */
function namePrecedes(text: string, index: number): boolean {
  let at = index;
  while (at > 0 && text.charCodeAt(at - 1) === 0x2e) at--;
  if (at === 0) return false;
  const pair = at >= 2 && isLowSurrogate(text.charCodeAt(at - 1)) &&
    isHighSurrogate(text.charCodeAt(at - 2));
  return NAME_CHAR.test(text.slice(at - (pair ? 2 : 1), at));
}

/**
 * Replace each occurrence of `form` that does not continue a name before or after it. A
 * replacement never sits between two name characters, so it cannot change what another occurrence
 * sees, and a second pass finds nothing new.
 */
function replaceAtBoundaries(text: string, form: string, token: string): string {
  const checkEnd = ENDS_IN_NAME.test(form);
  const checkStart = STARTS_IN_NAME.test(form);
  let result = "";
  let from = 0;
  let at = text.indexOf(form);
  while (at !== -1) {
    const end = at + form.length;
    if ((checkEnd && nameFollows(text, end)) || (checkStart && namePrecedes(text, at))) {
      at = text.indexOf(form, at + 1);
      continue;
    }
    result += text.slice(from, at) + token;
    from = end;
    at = text.indexOf(form, end);
  }
  return result + text.slice(from);
}

/** The other spelling of a macOS path: `/var/x` and `/private/var/x` name the same file. */
function aliasOf(path: string): string | undefined {
  for (const root of PRIVATE_ROOTS) {
    if (path === root || path.startsWith(`${root}/`)) return `/private${path}`;
    const canonical = `/private${root}`;
    if (path === canonical || path.startsWith(`${canonical}/`)) {
      return path.slice("/private".length);
    }
  }
  return undefined;
}

/**
 * Replace each private path by its fixed token, for process output and engine text. Each path is
 * replaced in its raw form and in its other macOS spelling (`/var`, `/tmp` and `/etc` against
 * `/private/var`, `/private/tmp` and `/private/etc`). The longest path is replaced first, so
 * `/tmp/a/b` wins over `/tmp/a`. The result does not depend on the order of `paths`, and a second
 * call changes nothing.
 *
 * A path is replaced only where its name ends: `/tmp/a` matches in `/tmp/a`, `/tmp/a/x`, `/tmp/a.`
 * or `"/tmp/a"`, not in `/tmp/ab` or `/tmp/a.txt`. Name characters are letters, digits, marks and
 * `_ - ~ + @ % = # $`; a `.` belongs to the name when a name character follows it. A path that
 * ends with `/` matches whatever follows it. The same rule applies to the start of a path that
 * starts with a name character.
 *
 * A token matches `<name>` (1 to 32 letters, digits, `_`, `.` or `-`). A path has a letter or a
 * digit, has no `<` or `>`, and is not part of a token. The same path with two tokens is refused.
 *
 * @example
 * ```ts
 * redactPrivatePaths("open /private/var/folders/x/T/slicer-ini-Oiox/input.ini", [
 *   ["/var/folders/x/T/slicer-ini-Oiox", "<ini>"],
 * ]);
 * // "open <ini>/input.ini"
 * ```
 */
export function redactPrivatePaths(
  text: string,
  paths: readonly (readonly [path: string, token: string])[],
): string {
  assertString(text, "/text");
  if (!Array.isArray(paths)) {
    throw argumentFault(
      "/paths",
      "The paths are not an array.",
      "Pass an array of [path, token] pairs.",
      {
        observedType: typeName(paths),
      },
    );
  }
  const replacements = new Map<string, string>();
  const tokens: string[] = [];
  for (let index = 0; index < paths.length; index++) {
    const pair: unknown = paths[index];
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw argumentFault(
        `/paths/${index}`,
        "The entry is not a [path, token] pair.",
        "Pass [path, token].",
      );
    }
    const [path, token] = pair as unknown[];
    if (typeof path !== "string" || !HAS_LETTER_OR_DIGIT.test(path) || /[<>]/.test(path)) {
      throw argumentFault(
        `/paths/${index}/0`,
        "The path is not a string, has no letter or digit, or contains < or >.",
        "Pass the absolute path of a private directory.",
      );
    }
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
      throw argumentFault(
        `/paths/${index}/1`,
        "The token does not match <name>.",
        "Pass a token such as <stl>, <ini>, <run>, <profile>, <mp4> or <tmp>.",
        { expected: TOKEN_PATTERN.source },
      );
    }
    tokens.push(token);
    const alias = aliasOf(path);
    for (const form of alias === undefined ? [path] : [path, alias]) {
      const previous = replacements.get(form);
      if (previous !== undefined && previous !== token) {
        throw argumentFault(
          `/paths/${index}/1`,
          "The same path is mapped to two different tokens.",
          "Map each private path to one token.",
        );
      }
      replacements.set(form, token);
    }
  }
  for (const [index, pair] of paths.entries()) {
    for (const form of [pair[0], aliasOf(pair[0])]) {
      if (form !== undefined && tokens.some((token) => token.includes(form))) {
        throw argumentFault(
          `/paths/${index}/0`,
          "The path is part of a token, so a second call would replace it again.",
          "Pass the absolute path of a private directory.",
        );
      }
    }
  }
  const ordered = [...replacements.entries()].sort(([a], [b]) =>
    b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)
  );
  let redacted = text;
  for (const [form, token] of ordered) redacted = replaceAtBoundaries(redacted, form, token);
  return redacted;
}

/**
 * The end of a process output, at most `max` characters, and whether text was dropped. `max`
 * defaults to {@linkcode TOOL_ERROR_LIMITS}`.contextString` (1024). Text of exactly `max`
 * characters is not truncated.
 */
export function boundedTail(
  text: string,
  max: number = TOOL_ERROR_LIMITS.contextString,
): { readonly tail: string; readonly truncated: boolean } {
  assertString(text, "/text");
  assertPositiveInteger(max, "/max");
  const tail = takeTail(text, max);
  return Object.freeze({ tail, truncated: tail.length !== text.length });
}

// ---------------------------------------------------------------------------------------------
// INVALID_INPUT (README section INVALID_INPUT)
// ---------------------------------------------------------------------------------------------

const COMPARISONS: Readonly<Record<string, string>> = Object.freeze({
  maximum: "<=",
  exclusiveMaximum: "<",
  minimum: ">=",
  exclusiveMinimum: ">",
});
const SIZE_UNITS: Readonly<Record<string, string>> = Object.freeze({
  minLength: "chars",
  maxLength: "chars",
  minItems: "items",
  maxItems: "items",
  maxProperties: "properties",
});
/** Unit words for a limit of 1: `1 char`, `1 item`, `1 property`. */
const SINGULAR_UNITS: Readonly<Record<string, string>> = Object.freeze({
  chars: "char",
  items: "item",
  properties: "property",
});
const AT_LEAST = new Set(["minLength", "minItems"]);
const COMBINATORS = new Set(["oneOf", "anyOf", "not"]);

function scalarOf(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

/** The message and recovery of INVALID_INPUT, from the context only. */
function invalidInputText(context: ToolErrorContext): { message: string; recovery: string } {
  const keyword = typeof context.keyword === "string" ? context.keyword : undefined;
  const field = typeof context.field === "string" ? clipValue(context.field) : undefined;
  const subject = field === undefined ? "The arguments" : `Argument ${field}`;
  const target = field ?? "the arguments";
  const limit = typeof context.limit === "number" ? String(context.limit) : undefined;
  const unit = typeof context.unit !== "string"
    ? undefined
    : context.limit === 1 && hasOwn(SINGULAR_UNITS, context.unit)
    ? SINGULAR_UNITS[context.unit]
    : context.unit;
  const fields = Array.isArray(context.fields) ? context.fields : [];
  // Branch pointers of a root combinator never include the root itself (rule 4).
  const branches = field === undefined && fields.length > 0 && !fields.includes("")
    ? fields.map((item) => clipValue(item)).join(", ")
    : undefined;
  const expectedForm = field === undefined
    ? "Pass arguments of the expected form."
    : `Pass a value of the expected form in ${field}.`;
  switch (keyword) {
    case "maximum":
    case "exclusiveMaximum":
    case "minimum":
    case "exclusiveMinimum": {
      if (limit === undefined) break;
      const comparison = COMPARISONS[keyword];
      return {
        message: `${subject} must be ${comparison} ${limit}.`,
        recovery: `Set ${target} to a value ${comparison} ${limit} and call again.`,
      };
    }
    case "required":
      if (field === undefined) break;
      return {
        message: `Argument ${field} is required.`,
        recovery: `Add the required argument ${field}.`,
      };
    case "additionalProperties":
      if (field === undefined) break;
      return {
        message: `Argument ${field} is not accepted.`,
        recovery: `Remove the unknown argument ${field}.`,
      };
    case "type":
    case "const":
    case "enum":
    case "pattern": {
      const expected = context.expected;
      let message = `${subject} must be one of the allowed values.`;
      if (keyword === "type" && typeof expected === "string") {
        message = `${subject} must be ${expected}.`;
      } else if (keyword === "const" && expected !== undefined && !Array.isArray(expected)) {
        const shown = typeof expected === "string"
          ? JSON.stringify(clipValue(expected))
          : String(expected);
        message = `${subject} must be ${shown}.`;
      } else if (keyword === "pattern" && typeof expected === "string") {
        message = `${subject} must match the pattern ${clipValue(expected)}.`;
      }
      return { message, recovery: expectedForm };
    }
    case "minLength":
    case "maxLength":
    case "minItems":
    case "maxItems":
    case "maxProperties": {
      if (limit === undefined || unit === undefined) break;
      return AT_LEAST.has(keyword)
        ? {
          message: `${subject} must have at least ${limit} ${unit}.`,
          recovery: `Lengthen ${target} to at least ${limit} ${unit}.`,
        }
        : {
          message: `${subject} must have at most ${limit} ${unit}.`,
          recovery: `Shorten ${target} to at most ${limit} ${unit}.`,
        };
    }
    case "oneOf":
      return branches === undefined
        ? {
          message: `${subject} must match exactly one of the allowed forms.`,
          recovery: expectedForm,
        }
        : {
          message: `Exactly one of ${branches} is required.`,
          recovery: `Pass exactly one of ${branches}.`,
        };
    case "anyOf":
      return branches === undefined
        ? {
          message: `${subject} must match at least one of the allowed forms.`,
          recovery: expectedForm,
        }
        : {
          message: `At least one of ${branches} is required.`,
          recovery: `Pass at least one of ${branches}.`,
        };
    case "not":
      if (field !== undefined) {
        return {
          message: `Argument ${field} combines arguments that exclude each other.`,
          recovery: `Remove one of the conflicting arguments in ${field}.`,
        };
      }
      return branches === undefined
        ? {
          message: "The arguments combine values that exclude each other.",
          recovery: "Remove one of the conflicting arguments.",
        }
        : {
          message: `Arguments ${branches} exclude each other.`,
          recovery: `Remove one of ${branches}.`,
        };
  }
  const fails = field === undefined
    ? "The arguments do not satisfy"
    : `Argument ${field} does not satisfy`;
  return {
    message: keyword === undefined
      ? `${fails} the input schema.`
      : `${fails} the schema keyword ${clipValue(keyword)}.`,
    recovery: field === undefined
      ? "Correct the arguments and call again."
      : `Correct ${field} and call again.`,
  };
}

const AJV_ISSUE_RECOVERY =
  "Pass ajv 8 error objects, which have instancePath, schemaPath, keyword and params.";

function readIssues(issues: unknown): readonly SchemaIssue[] {
  if (!Array.isArray(issues) || issues.length === 0) {
    throw argumentFault(
      "/issues",
      "The issue list is empty or not an array.",
      "Pass the errors ajv reported, read right after the validate call.",
      { observedType: typeName(issues) },
    );
  }
  for (let index = 0; index < issues.length; index++) {
    const issue: unknown = issues[index];
    if (!isRecordLike(issue)) {
      throw argumentFault(
        `/issues/${index}`,
        "The issue is not an object.",
        AJV_ISSUE_RECOVERY,
      );
    }
    for (const key of ["instancePath", "schemaPath", "keyword"] as const) {
      if (typeof issue[key] !== "string") {
        throw argumentFault(
          `/issues/${index}/${key}`,
          `The issue has no string ${key}.`,
          AJV_ISSUE_RECOVERY,
          { expected: "string", observedType: typeName(issue[key]) },
        );
      }
    }
    if (!isRecordLike(issue.params)) {
      throw argumentFault(
        `/issues/${index}/params`,
        "The issue has no params object.",
        AJV_ISSUE_RECOVERY,
        { expected: "object", observedType: typeName(issue.params) },
      );
    }
  }
  return issues as readonly SchemaIssue[];
}

function pointerOf(issue: SchemaIssue): string {
  const { keyword, params, instancePath } = issue;
  if (keyword === "required" && typeof params.missingProperty === "string") {
    return `${instancePath}/${escapePointer(params.missingProperty)}`;
  }
  if (keyword === "additionalProperties" && typeof params.additionalProperty === "string") {
    return `${instancePath}/${escapePointer(params.additionalProperty)}`;
  }
  return instancePath;
}

/** `true` when `pointer` is `base` or a pointer below it. */
function isWithin(pointer: string, base: string): boolean {
  return pointer === base || pointer.startsWith(`${base}/`);
}

/** Keywords whose value is data, not a schema: a `$ref` inside them is not a reference. */
const DATA_KEYWORDS = new Set(["const", "enum", "default", "examples"]);
/** Keywords whose value maps names to schemas: their keys are names, not keywords. */
const SCHEMA_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

/**
 * Call `visit` with each `$ref` string of a schema and the path of reference tokens to it. With
 * `skipIdentified`, a sub-schema with its own `$id` is not entered: its references resolve against
 * itself. Each object is visited once, so a cyclic value terminates.
 */
function eachRef(
  schema: unknown,
  visit: (ref: string, path: readonly string[]) => void,
  skipIdentified: boolean,
): void {
  const seen = new Set<object>();
  const walk = (value: unknown, path: readonly string[], isMap: boolean): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        walk(value[index], [...path, String(index)], false);
      }
      return;
    }
    const record = value as Record<string, unknown>;
    if (!isMap && skipIdentified && path.length > 0 && typeof record.$id === "string") return;
    for (const key of Object.keys(record)) {
      const item = record[key];
      if (isMap) {
        walk(item, [...path, key], false);
      } else if (key === "$ref") {
        if (typeof item === "string") visit(item, [...path, key]);
      } else if (!DATA_KEYWORDS.has(key)) {
        walk(item, [...path, key], SCHEMA_MAPS.has(key));
      }
    }
  };
  walk(schema, [], false);
}

/**
 * Indexes of the errors reported under the combinator at `index`: errors whose schema path is
 * below the combinator, and errors before it, at or below its instance path, whose schema path is
 * below a local `$ref` written in its branches (ajv reports those at the `$ref` target).
 */
function subIssueIndexes(all: readonly SchemaIssue[], index: number): number[] {
  const combinator = all[index];
  const own = `${combinator.schemaPath}/`;
  const reached: string[] = [];
  eachRef(combinator.schema, (ref) => {
    if (ref.startsWith("#/") && !reached.includes(`${ref}/`)) reached.push(`${ref}/`);
  }, false);
  const found: number[] = [];
  for (let other = 0; other < all.length; other++) {
    if (other === index) continue;
    const issue = all[other];
    if (
      issue.schemaPath.startsWith(own) ||
      (other < index && isWithin(issue.instancePath, combinator.instancePath) &&
        reached.some((prefix) => issue.schemaPath.startsWith(prefix)))
    ) {
      found.push(other);
    }
  }
  return found;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Required properties of one branch: its `required` list, or for a `$ref` branch, the properties
 * named by the `required` errors that ajv reported at the `$ref` target.
 */
function branchRequired(
  branch: unknown,
  combinator: SchemaIssue,
  subIssues: readonly SchemaIssue[],
): string[] {
  if (!isRecordLike(branch)) return [];
  if (Array.isArray(branch.required)) {
    return branch.required.filter((name) => typeof name === "string");
  }
  if (typeof branch.$ref !== "string" || !branch.$ref.startsWith("#/")) return [];
  const path = `${branch.$ref}/required`;
  const names: string[] = [];
  for (const issue of subIssues) {
    if (
      issue.keyword !== "required" || issue.schemaPath !== path ||
      issue.instancePath !== combinator.instancePath
    ) {
      continue;
    }
    const listed = isStringList(issue.schema)
      ? issue.schema
      : typeof issue.params.missingProperty === "string"
      ? [issue.params.missingProperty]
      : [];
    for (const name of listed) if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Pointers of the required properties of each branch of a root combinator, in branch order. Empty
 * when a branch names no required property or when two branches share one: the branches then do
 * not describe an exclusive choice of arguments.
 */
function branchPointers(combinator: SchemaIssue, subIssues: readonly SchemaIssue[]): string[] {
  const branches = combinator.keyword === "not"
    ? [combinator.schema]
    : Array.isArray(combinator.schema)
    ? combinator.schema
    : [];
  const pointers: string[] = [];
  for (const branch of branches) {
    const names = [...new Set(branchRequired(branch, combinator, subIssues))];
    if (names.length === 0) return [];
    for (const name of names) {
      const pointer = `/${escapePointer(name)}`;
      if (pointers.includes(pointer)) return [];
      pointers.push(pointer);
    }
  }
  return pointers;
}

function observedOf(issue: SchemaIssue): string | number | boolean | undefined {
  const { keyword, data } = issue;
  if (keyword === "minLength" || keyword === "maxLength") {
    return typeof data === "string" ? codePointLength(data) : undefined;
  }
  if (keyword === "minItems" || keyword === "maxItems") {
    return Array.isArray(data) ? data.length : undefined;
  }
  if (keyword === "maxProperties") {
    return isRecordLike(data) ? Object.keys(data).length : undefined;
  }
  return scalarOf(data);
}

function expectedOf(issue: SchemaIssue): string | number | boolean | undefined {
  const { keyword, params } = issue;
  if (keyword === "type") {
    if (typeof params.type === "string") return params.type;
    if (Array.isArray(params.type) && params.type.every((item) => typeof item === "string")) {
      return params.type.join(" or ");
    }
    return undefined;
  }
  if (keyword === "const") return scalarOf(params.allowedValue);
  if (keyword === "pattern") return typeof params.pattern === "string" ? params.pattern : undefined;
  return undefined;
}

/**
 * Build `INVALID_INPUT` from ajv errors, the same way for `@mcpview/server` and
 * `@mcpview/compose`. Run ajv with {@linkcode TOOL_INPUT_AJV_OPTIONS} and pass `validate.errors`
 * right after the `validate` call.
 *
 * 1. Errors under a failing `oneOf`, `anyOf` or `not` are dropped; the combinator error stays.
 *    An error is under the combinator when its schema path is below the combinator's, or when it
 *    comes before the combinator, at or below its instance path, with a schema path below a local
 *    `$ref` written in its branches (ajv reports those errors at the `$ref` target). An error
 *    reached through a recursive `$ref`, which ajv reports from the root of the referenced schema,
 *    is not recognized.
 * 2. The first remaining error leads.
 * 3. `field` is its JSON Pointer (RFC 6901), with the missing or extra property appended for
 *    `required` and `additionalProperties`. It is omitted at the root.
 * 4. `fields` lists the pointers of the remaining errors, without duplicates, `""` for the root.
 *    For a combinator at the root whose branches each require their own properties, it lists
 *    those properties instead. A `$ref` branch contributes the properties named by its `required`
 *    errors.
 * 5. Facts: `limit`, `unit` (`chars`, `items`, `properties`), `expected`, `allowed` (string enums
 *    only), `observed` (a scalar value, or a length or a count; never an object or an array) and
 *    `violationCount`.
 *
 * The message and the recovery follow the templates of the README section INVALID_INPUT, with
 * pointers passed through {@linkcode clipValue}. Throws {@linkcode ToolErrorContractError} when
 * `issues` is empty or malformed.
 */
export function invalidInputError(issues: readonly SchemaIssue[]): ToolError<"INVALID_INPUT"> {
  const all = readIssues(issues);
  const below = all.map((issue, index) =>
    COMBINATORS.has(issue.keyword) ? subIssueIndexes(all, index) : []
  );
  const dropped = new Set(below.flat());
  let kept = all.map((_, index) => index).filter((index) => !dropped.has(index));
  // Hand-built issues can drop each other; then every issue stays, so one always leads.
  if (kept.length === 0) kept = all.map((_, index) => index);
  const remaining = kept.map((index) => all[index]);
  const main = remaining[0];
  const pointer = pointerOf(main);
  let fields: string[] = [];
  if (pointer === "" && COMBINATORS.has(main.keyword)) {
    fields = branchPointers(main, below[kept[0]].map((index) => all[index]));
  }
  if (fields.length === 0) {
    for (const issue of remaining) {
      const item = pointerOf(issue);
      if (!fields.includes(item)) fields.push(item);
    }
  }
  const facts: Facts = {};
  if (pointer !== "") facts.field = pointer;
  facts.keyword = main.keyword;
  const limit = main.params.limit;
  if (
    (hasOwn(COMPARISONS, main.keyword) || hasOwn(SIZE_UNITS, main.keyword)) &&
    typeof limit === "number" && Number.isFinite(limit)
  ) {
    facts.limit = limit;
    if (hasOwn(SIZE_UNITS, main.keyword)) facts.unit = SIZE_UNITS[main.keyword];
  }
  const expected = expectedOf(main);
  if (expected !== undefined) facts.expected = expected;
  const allowed = main.params.allowedValues;
  if (
    main.keyword === "enum" && Array.isArray(allowed) &&
    allowed.every((item) => typeof item === "string")
  ) {
    facts.allowed = allowed as string[];
  }
  const observed = observedOf(main);
  if (observed !== undefined) facts.observed = observed;
  facts.fields = fields;
  facts.violationCount = remaining.length;
  const { context } = normalizeContext(facts, "/issues");
  const { message, recovery } = invalidInputText(context);
  return new ToolError<"INVALID_INPUT">({
    code: "INVALID_INPUT",
    message,
    context,
    recovery,
    retryable: false,
    effects: "none",
  });
}

// ---------------------------------------------------------------------------------------------
// Reserved codes (README section Reserved codes)
// ---------------------------------------------------------------------------------------------

/** Mark of a reserved spec. Its value is the code, so a spec of one code cannot serve another. */
const RESERVED_SPEC_MARK: unique symbol = Symbol.for(`${TOOL_ERROR_SCHEMA}#reserved`);

function reservedSpec(
  code: ReservedToolErrorCode,
  retryable: boolean,
  effects: ToolErrorSpec["effects"],
  recovery: (context: ToolErrorContext) => string,
): ToolErrorSpec {
  if (typeof effects === "function") Object.freeze(effects);
  const spec = { retryable, effects, recovery: Object.freeze(recovery) };
  // Not enumerable, so that a copy made with { ...spec } does not carry it.
  Object.defineProperty(spec, RESERVED_SPEC_MARK, { value: code });
  return Object.freeze(spec);
}

/** The code a reserved spec stands for, read from its own mark; `undefined` for another value. */
function reservedCodeOf(spec: unknown): unknown {
  if (typeof spec !== "object" || spec === null) return undefined;
  return Object.getOwnPropertyDescriptor(spec, RESERVED_SPEC_MARK)?.value;
}

/**
 * Specs of the codes shared by every server. A server that emits one puts the spec of that code in
 * its catalog: `defineToolErrorCatalog` refuses a copy or a new spec.
 *
 * | Code            | Emitted by                                                  | retryable | effects                               |
 * | --------------- | ----------------------------------------------------------- | --------- | ------------------------------------- |
 * | `INVALID_INPUT` | input validation of `@mcpview/server` and `@mcpview/compose` | false     | none                                  |
 * | `UNAVAILABLE`   | `run_snippet` of `@mcpview/compose`, for an unknown snippet  | false     | none                                  |
 * | `CANCELLED`     | a server whose request signal was aborted                   | true      | possible if `phase` is `output_write` |
 * | `BUSY`          | `@mcpview/server`, at its concurrency limit                  | true      | none                                  |
 * | `RATE_LIMITED`  | `@mcpview/server`, over a rate limit                         | true      | none                                  |
 *
 * Recovery: `INVALID_INPUT` uses the template of its JSON Schema keyword (see
 * {@linkcode invalidInputError}). The others are fixed: "Call list_snippets and use a listed
 * name.", "Call again if the result is still needed.", "Call again later; the server is at its
 * concurrency limit." and "Call again after retryAfterMs milliseconds." (`retryAfterMs` names the
 * context key, so the text stays deterministic).
 *
 * `UNAVAILABLE` covers an unknown or unauthorized snippet only, and its recovery names
 * `list_snippets`. A server whose engine or backend cannot be reached defines its own code, such
 * as `SLICER_UNAVAILABLE`.
 */
export const RESERVED_TOOL_ERRORS: Readonly<Record<ReservedToolErrorCode, ToolErrorSpec>> = Object
  .freeze({
    INVALID_INPUT: reservedSpec(
      "INVALID_INPUT",
      false,
      "none",
      (context) => invalidInputText(context).recovery,
    ),
    UNAVAILABLE: reservedSpec(
      "UNAVAILABLE",
      false,
      "none",
      () => "Call list_snippets and use a listed name.",
    ),
    CANCELLED: reservedSpec(
      "CANCELLED",
      true,
      (context) => context.phase === "output_write" ? "possible" : "none",
      () => "Call again if the result is still needed.",
    ),
    BUSY: reservedSpec(
      "BUSY",
      true,
      "none",
      () => "Call again later; the server is at its concurrency limit.",
    ),
    RATE_LIMITED: reservedSpec(
      "RATE_LIMITED",
      true,
      "none",
      () => "Call again after retryAfterMs milliseconds.",
    ),
  });

// ---------------------------------------------------------------------------------------------
// JSON Schema 2020-12 fragments (README section Output schemas)
// ---------------------------------------------------------------------------------------------

const CODE_JSON_SCHEMA = { type: "string", pattern: TOOL_CODE_PATTERN.source };
/** A sentence: at least one character that is not white space, as the readers require. */
const SENTENCE_PATTERN = "\\S";
const CONTEXT_STRING_JSON_SCHEMA = { type: "string", maxLength: TOOL_ERROR_LIMITS.contextString };
const CONTEXT_NUMBER_JSON_SCHEMA = { type: "number" };
const CONTEXT_BOOLEAN_JSON_SCHEMA = { type: "boolean" };
const CONTEXT_ARRAY_JSON_SCHEMA = {
  type: "array",
  maxItems: TOOL_ERROR_LIMITS.contextArray,
  items: CONTEXT_STRING_JSON_SCHEMA,
};
const CONTEXT_SCALAR_JSON_SCHEMA = {
  anyOf: [CONTEXT_STRING_JSON_SCHEMA, CONTEXT_NUMBER_JSON_SCHEMA, CONTEXT_BOOLEAN_JSON_SCHEMA],
};
const RESERVED_TYPE_JSON_SCHEMAS: Readonly<Record<ReservedType, unknown>> = {
  string: CONTEXT_STRING_JSON_SCHEMA,
  number: CONTEXT_NUMBER_JSON_SCHEMA,
  scalar: CONTEXT_SCALAR_JSON_SCHEMA,
  "string[]": CONTEXT_ARRAY_JSON_SCHEMA,
};
const RESERVED_KEY_JSON_SCHEMAS: Record<string, unknown> = {};
for (const [key, type] of Object.entries(RESERVED_CONTEXT_KEYS)) {
  RESERVED_KEY_JSON_SCHEMAS[key] = RESERVED_TYPE_JSON_SCHEMAS[type];
}
RESERVED_KEY_JSON_SCHEMAS.reason = { type: "string", pattern: REASON_PATTERN.source };
const TRUNCATED_JSON_SCHEMA = {
  type: "array",
  minItems: 1,
  maxItems: MAX_FACT_KEYS,
  uniqueItems: true,
  items: { type: "string", pattern: TOOL_CONTEXT_KEY_PATTERN.source },
};
RESERVED_KEY_JSON_SCHEMAS.truncated = TRUNCATED_JSON_SCHEMA;
const CONTEXT_JSON_SCHEMA = {
  type: "object",
  maxProperties: TOOL_ERROR_LIMITS.contextKeys,
  // The sixteenth key is truncated: at most 15 facts.
  anyOf: [
    { maxProperties: MAX_FACT_KEYS },
    { required: ["truncated"], properties: { truncated: TRUNCATED_JSON_SCHEMA } },
  ],
  propertyNames: { pattern: TOOL_CONTEXT_KEY_PATTERN.source },
  properties: RESERVED_KEY_JSON_SCHEMAS,
  additionalProperties: {
    anyOf: [
      CONTEXT_STRING_JSON_SCHEMA,
      CONTEXT_NUMBER_JSON_SCHEMA,
      CONTEXT_BOOLEAN_JSON_SCHEMA,
      CONTEXT_ARRAY_JSON_SCHEMA,
    ],
  },
};
const MESSAGE_JSON_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: TOOL_ERROR_LIMITS.message,
  pattern: SENTENCE_PATTERN,
};

/**
 * Error branch of a wrapped `outputSchema`: an object with exactly the key `error`, whose value
 * has every payload field. Unknown payload keys stay allowed (forward compatibility of `/1`).
 *
 * The schema checks the shape, the bounds, the number of facts (15, plus `truncated`), the types
 * of the reserved context keys, the form of `reason` and of `truncated`, and that `message` and
 * `recovery` are not blank. Only {@linkcode readToolError} checks that `truncated` names keys of
 * the context.
 */
export const TOOL_ERROR_ENVELOPE_JSON_SCHEMA: Readonly<Record<string, unknown>> = freezeDeep({
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: [
        "schemaVersion",
        "tool",
        "code",
        "message",
        "context",
        "recovery",
        "retryable",
        "effects",
      ],
      properties: {
        schemaVersion: { const: TOOL_ERROR_SCHEMA },
        tool: { type: "string", minLength: 1, maxLength: TOOL_ERROR_LIMITS.tool },
        code: CODE_JSON_SCHEMA,
        message: MESSAGE_JSON_SCHEMA,
        context: CONTEXT_JSON_SCHEMA,
        recovery: {
          type: "string",
          minLength: 1,
          maxLength: TOOL_ERROR_LIMITS.recovery,
          pattern: SENTENCE_PATTERN,
        },
        retryable: { type: "boolean" },
        effects: { enum: ["none", "possible"] },
      },
    },
  },
  additionalProperties: false,
});

/** One {@linkcode ToolWarning}. Use it as `items` of a `warnings` array. */
export const TOOL_WARNING_JSON_SCHEMA: Readonly<Record<string, unknown>> = freezeDeep({
  type: "object",
  required: ["code", "message", "context"],
  properties: {
    code: CODE_JSON_SCHEMA,
    message: MESSAGE_JSON_SCHEMA,
    context: CONTEXT_JSON_SCHEMA,
  },
});

/** One {@linkcode AnalysisStatus}, with the warning count of each status. */
export const ANALYSIS_STATUS_JSON_SCHEMA: Readonly<Record<string, unknown>> = freezeDeep({
  type: "object",
  required: ["status", "warnings"],
  properties: {
    status: { enum: ["complete", "partial", "skipped"] },
    warnings: { type: "array", items: TOOL_WARNING_JSON_SCHEMA },
  },
  anyOf: [
    { properties: { status: { const: "complete" }, warnings: { type: "array", maxItems: 0 } } },
    { properties: { status: { const: "partial" }, warnings: { type: "array", minItems: 1 } } },
    {
      properties: {
        status: { const: "skipped" },
        warnings: { type: "array", minItems: 1, maxItems: 1 },
      },
    },
  ],
});

/**
 * A conforming error `structuredContent`. `@mcpview/server` validates it against every declared
 * `outputSchema` when it registers the tool. It equals the output of
 * {@linkcode invalidInputError} for `width: 99999` against `maximum: 3840`.
 */
export const CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT: Readonly<{ error: ToolErrorPayload }> =
  freezeDeep({
    error: {
      schemaVersion: TOOL_ERROR_SCHEMA,
      tool: "example_tool",
      code: "INVALID_INPUT",
      message: "Argument /width must be <= 3840.",
      context: {
        field: "/width",
        keyword: "maximum",
        limit: 3840,
        observed: 99999,
        fields: ["/width"],
        violationCount: 1,
      },
      recovery: "Set /width to a value <= 3840 and call again.",
      retryable: false,
      effects: "none",
    },
  });

/** Keywords that hold the shared schemas of an output schema, moved to the wrapper's root. */
const DEFINITION_KEYS = Object.freeze(["$defs", "definitions"] as const);

/**
 * Wrap an `outputSchema` so that MCP clients that validate `structuredContent` on errors (SDK
 * 1.x) accept a tool error: `{ type: "object", anyOf: [outputSchema, envelope] }`. Each call
 * returns a new, mutable object; the input is not changed. A result that mixes success keys and
 * `error` is rejected only when `outputSchema` is closed (`additionalProperties: false`).
 *
 * References: the output schema becomes a branch of the wrapper, so a reference to its root
 * (`#/...`) would resolve against the wrapper. `$defs` and `definitions` are therefore moved to the
 * wrapper's root, and the branch is a shallow copy without them, so `#/$defs/<name>` and
 * `#/definitions/<name>` still resolve. Any other reference to the root, such as `#` or
 * `#/properties/a`, throws a {@linkcode ToolErrorContractError} with `reason: "root_pointer_ref"`.
 * An output schema with its own `$id` resolves its references against itself and is used as is.
 */
export function withToolErrorEnvelope(
  outputSchema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!isRecordLike(outputSchema)) {
    throw argumentFault(
      "/outputSchema",
      "The output schema is not an object.",
      "Pass a JSON Schema object.",
      {
        observedType: typeName(outputSchema),
      },
    );
  }
  if (typeof outputSchema.$id === "string") {
    return { type: "object", anyOf: [outputSchema, TOOL_ERROR_ENVELOPE_JSON_SCHEMA] };
  }
  eachRef(outputSchema, (ref, path) => {
    const rootPointer = ref === "#" || ref.startsWith("#/");
    if (!rootPointer || DEFINITION_KEYS.some((key) => ref.startsWith(`#/${key}/`))) return;
    throw argumentFault(
      clipValue(
        `/outputSchema/${path.map(escapePointer).join("/")}`,
        TOOL_ERROR_LIMITS.contextString,
      ),
      "The output schema refers to a location of its root that the wrapper moves.",
      "Move the shared schema under $defs and refer to it as #/$defs/<name>, or give the output " +
        "schema an $id.",
      { reason: "root_pointer_ref", observed: clipValue(ref), expected: "#/$defs/<name>" },
    );
  }, true);
  const wrapper: Record<string, unknown> = { type: "object" };
  const moved = DEFINITION_KEYS.filter((key) => hasOwn(outputSchema, key));
  if (moved.length === 0) {
    wrapper.anyOf = [outputSchema, TOOL_ERROR_ENVELOPE_JSON_SCHEMA];
    return wrapper;
  }
  const success: Record<string, unknown> = {};
  for (const key of Object.keys(outputSchema)) {
    if ((moved as readonly string[]).includes(key)) wrapper[key] = outputSchema[key];
    else success[key] = outputSchema[key];
  }
  wrapper.anyOf = [success, TOOL_ERROR_ENVELOPE_JSON_SCHEMA];
  return wrapper;
}
