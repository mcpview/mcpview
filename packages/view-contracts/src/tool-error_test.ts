import {
  assert,
  assertEquals,
  assertFalse,
  assertInstanceOf,
  assertNotStrictEquals,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
// Test-only import. The specifier matches the one locked by @mcpview/server, so the workspace
// lock file does not change and @mcpview/contracts gains no runtime dependency.
import Ajv2020Module from "npm:ajv@^8.17.1/dist/2020.js";
// Test-only parity oracle: the text template must equal the Compose Code Mode template.
import { type CodeModeErrorCode, formatCodeModeError } from "../../compose/src/code-mode/errors.ts";
import {
  ANALYSIS_STATUS_JSON_SCHEMA,
  type AnalysisStatus,
  boundedTail,
  CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT,
  clipValue,
  defineToolErrorCatalog,
  defineToolWarningCatalog,
  invalidInputError,
  isToolError,
  readAnalysisStatus,
  readToolError,
  readToolWarnings,
  redactPrivatePaths,
  RESERVED_TOOL_ERRORS,
  type SchemaIssue,
  TOOL_CODE_PATTERN,
  TOOL_CONTEXT_KEY_PATTERN,
  TOOL_ERROR_CONTRACT_ERROR_CODES,
  TOOL_ERROR_ENVELOPE_JSON_SCHEMA,
  TOOL_ERROR_LIMITS,
  TOOL_ERROR_SCHEMA,
  TOOL_INPUT_AJV_OPTIONS,
  TOOL_WARNING_JSON_SCHEMA,
  ToolError,
  type ToolErrorContext,
  ToolErrorContractError,
  type ToolErrorContractErrorCode,
  type ToolErrorFields,
  type ToolErrorPayload,
  toolErrorPayload,
  toolErrorResult,
  toolErrorText,
  type ToolWarning,
  withToolErrorEnvelope,
} from "./tool-error.ts";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface AjvValidate {
  (data: unknown): boolean;
  errors?: SchemaIssue[] | null;
}
interface AjvInstance {
  compile(schema: unknown): AjvValidate;
}
type AjvConstructor = new (options: Readonly<Record<string, unknown>>) => AjvInstance;

const Ajv = ((Ajv2020Module as unknown as { default?: AjvConstructor }).default ??
  Ajv2020Module) as unknown as AjvConstructor;
const ajv = new Ajv(TOOL_INPUT_AJV_OPTIONS);
/** Output schemas are compiled by clients with their own options: check them in strict mode. */
const strictAjv = new Ajv({ strict: true });

/** Warnings that ajv logs when it compiles `schema` with its default options. */
function defaultModeWarnings(schema: unknown): string[] {
  const warnings: string[] = [];
  const record = (...parts: unknown[]) => warnings.push(parts.map(String).join(" "));
  new Ajv({ logger: { log: () => {}, warn: record, error: record } }).compile(schema);
  return warnings;
}

function issuesOf(schema: Record<string, unknown>, data: unknown): SchemaIssue[] {
  const validate = ajv.compile(schema);
  assertFalse(validate(data), "the fixture must violate the schema");
  return [...(validate.errors ?? [])];
}

function expectFault(fn: () => unknown, code: ToolErrorContractErrorCode): ToolErrorContractError {
  const error = assertThrows(fn, ToolErrorContractError);
  assertEquals(error.code, code);
  return error;
}

function fields(overrides: Partial<ToolErrorFields> = {}): ToolErrorFields {
  return {
    code: "SLICER_TIMEOUT",
    message: "PrusaSlicer did not finish within 120000 ms.",
    context: { field: "/timeout_ms", limit: 120000, maxAllowed: 1800000, unit: "ms" },
    recovery: "Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
    retryable: false,
    effects: "none",
    ...overrides,
  };
}

function resultWith(error: unknown, extra: Record<string, unknown> = {}): unknown {
  return {
    isError: true,
    content: [{ type: "text", text: "x" }],
    structuredContent: { error, ...extra },
  };
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(isDeepFrozen);
}

/** Mulberry32: a fixed-seed generator, so the property test is reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = ["a", "Z", "0", "/", "~", " ", "é", "€", "😀", "_"];

function makeString(next: () => number, length: number): string {
  let block = "";
  const blockLength = Math.min(length, 4096);
  while (block.length < blockLength) {
    const piece = PIECES[Math.floor(next() * PIECES.length)];
    block += block.length + piece.length > blockLength ? "a" : piece;
  }
  if (length <= block.length) return block;
  return block.repeat(Math.ceil(length / block.length)).slice(0, length);
}

function pick<T>(next: () => number, values: readonly T[]): T {
  return values[Math.floor(next() * values.length)];
}

/** Checks every bound of the README section Normalization on a context. */
function assertContextBounds(context: ToolErrorContext): void {
  const keys = Object.keys(context);
  assert(keys.length <= TOOL_ERROR_LIMITS.contextKeys, `${keys.length} keys`);
  for (const [key, value] of Object.entries(context)) {
    if (typeof value === "string") {
      assert(value.length <= TOOL_ERROR_LIMITS.contextString, `${key} is too long`);
    } else if (Array.isArray(value)) {
      assert(value.length <= TOOL_ERROR_LIMITS.contextArray, `${key} has too many items`);
      for (const item of value) assert(item.length <= TOOL_ERROR_LIMITS.contextString);
    }
  }
}

/** Keys an input context would have shortened, in key order, computed without the module. */
function expectedTruncated(input: Record<string, unknown>): string[] {
  return Object.entries(input).filter(([, value]) => {
    if (typeof value === "string") return value.length > TOOL_ERROR_LIMITS.contextString;
    if (Array.isArray(value)) {
      return value.length > TOOL_ERROR_LIMITS.contextArray ||
        value.some((item) => item.length > TOOL_ERROR_LIMITS.contextString);
    }
    return false;
  }).map(([key]) => key);
}

const MODULE_PATH = `${import.meta.dirname}/tool-error.ts`;

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

Deno.test("constants have the documented values and are deeply frozen", () => {
  assertEquals(TOOL_ERROR_SCHEMA, "mcpview.tool-error/1");
  assertEquals(TOOL_CODE_PATTERN.source, "^[A-Z][A-Z0-9_]{0,63}$");
  assertEquals(TOOL_CODE_PATTERN.flags, "");
  assertEquals(TOOL_CONTEXT_KEY_PATTERN.source, "^[a-z][A-Za-z0-9]{0,63}$");
  assertEquals(TOOL_CONTEXT_KEY_PATTERN.flags, "");
  assertEquals(TOOL_ERROR_LIMITS, {
    contextKeys: 16,
    contextString: 1024,
    contextArray: 32,
    message: 300,
    recovery: 500,
    interpolated: 64,
    tool: 128,
  });
  assertEquals(TOOL_INPUT_AJV_OPTIONS, {
    allErrors: true,
    verbose: true,
    strict: false,
    useDefaults: true,
    coerceTypes: false,
  });
  assertEquals(Object.keys(RESERVED_TOOL_ERRORS), [
    "INVALID_INPUT",
    "UNAVAILABLE",
    "CANCELLED",
    "BUSY",
    "RATE_LIMITED",
  ]);
  for (
    const value of [
      TOOL_CODE_PATTERN,
      TOOL_CONTEXT_KEY_PATTERN,
      TOOL_ERROR_LIMITS,
      TOOL_INPUT_AJV_OPTIONS,
      RESERVED_TOOL_ERRORS,
      TOOL_ERROR_CONTRACT_ERROR_CODES,
      TOOL_ERROR_ENVELOPE_JSON_SCHEMA,
      TOOL_WARNING_JSON_SCHEMA,
      ANALYSIS_STATUS_JSON_SCHEMA,
      CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT,
    ]
  ) {
    assert(isDeepFrozen(value));
  }
  for (const spec of Object.values(RESERVED_TOOL_ERRORS)) {
    assert(Object.isFrozen(spec.recovery));
  }
});

Deno.test("frozen patterns still match, with no lastIndex state", () => {
  for (const code of ["A", "INVALID_INPUT", "E2E_FAILED", "A".repeat(64)]) {
    assert(TOOL_CODE_PATTERN.test(code), code);
    assert(TOOL_CODE_PATTERN.test(code), `${code} twice`);
  }
  for (const code of ["", "a", "Slicer", "slicer_timeout", "SLICER.TIMEOUT", "a.b", "1A", "_A"]) {
    assertFalse(TOOL_CODE_PATTERN.test(code), code);
  }
  assertFalse(TOOL_CODE_PATTERN.test("A".repeat(65)));
  for (const key of ["field", "maxAllowed", "stderrTail", "a", "a".repeat(64)]) {
    assert(TOOL_CONTEXT_KEY_PATTERN.test(key), key);
  }
  for (const key of ["", "Field", "exit_code", "max-allowed", "1a", "a".repeat(65)]) {
    assertFalse(TOOL_CONTEXT_KEY_PATTERN.test(key), key);
  }
});

Deno.test("reserved specs carry the documented recovery, retryable and effects", () => {
  const { INVALID_INPUT, UNAVAILABLE, CANCELLED, BUSY, RATE_LIMITED } = RESERVED_TOOL_ERRORS;
  assertEquals(
    [INVALID_INPUT, UNAVAILABLE, CANCELLED, BUSY, RATE_LIMITED].map((spec) => spec.retryable),
    [false, false, true, true, true],
  );
  assertEquals(INVALID_INPUT.effects, "none");
  assertEquals(UNAVAILABLE.effects, "none");
  assertEquals(BUSY.effects, "none");
  assertEquals(RATE_LIMITED.effects, "none");
  assertEquals(typeof CANCELLED.effects, "function");
  const cancelledEffects = CANCELLED.effects as (context: ToolErrorContext) => string;
  assertEquals(cancelledEffects({ phase: "output_write" }), "possible");
  assertEquals(cancelledEffects({ phase: "engine" }), "none");
  assertEquals(cancelledEffects({}), "none");
  assertEquals(UNAVAILABLE.recovery({ snippet: "x" }), "Call list_snippets and use a listed name.");
  assertEquals(CANCELLED.recovery({}), "Call again if the result is still needed.");
  assertEquals(
    BUSY.recovery({ reason: "at_capacity", limit: 4, unit: "requests" }),
    "Call again later; the server is at its concurrency limit.",
  );
  // retryAfterMs is the context key; the recovery stays deterministic.
  assertEquals(
    RATE_LIMITED.recovery({ reason: "limit_exceeded", retryAfterMs: 1234 }),
    "Call again after retryAfterMs milliseconds.",
  );
  assertEquals(
    INVALID_INPUT.recovery({ field: "/width", keyword: "maximum", limit: 3840 }),
    "Set /width to a value <= 3840 and call again.",
  );
});

// ---------------------------------------------------------------------------------------------
// ToolError
// ---------------------------------------------------------------------------------------------

Deno.test("ToolError keeps the fields, freezes the context and serializes with toJSON", () => {
  const error = new ToolError(fields());
  assertInstanceOf(error, Error);
  assertFalse(error instanceof TypeError);
  assertEquals(error.name, "ToolError");
  assertEquals(error.code, "SLICER_TIMEOUT");
  assertEquals(error.message, "PrusaSlicer did not finish within 120000 ms.");
  assertEquals(error.context, {
    field: "/timeout_ms",
    limit: 120000,
    maxAllowed: 1800000,
    unit: "ms",
  });
  assert(isDeepFrozen(error.context));
  assertEquals(error.retryable, false);
  assertEquals(error.effects, "none");
  assertEquals(error.toJSON(), {
    name: "ToolError",
    code: "SLICER_TIMEOUT",
    message: "PrusaSlicer did not finish within 120000 ms.",
    context: error.context,
    recovery: "Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
    retryable: false,
    effects: "none",
  });
  assertEquals(JSON.parse(JSON.stringify(error)), error.toJSON());
});

Deno.test("ToolError copies its input: later mutation of the caller's objects has no effect", () => {
  const context: Record<string, string | readonly string[]> = { field: "/a", fields: ["/a"] };
  const tags = ["/a"];
  context.fields = tags;
  const error = new ToolError(fields({ context }));
  context.field = "/b";
  tags.push("/c");
  assertEquals(error.context, { field: "/a", fields: ["/a"] });
  assertNotStrictEquals(error.context.fields, tags);
});

Deno.test("ToolError keeps the cause out of the payload and out of toJSON", () => {
  const cause = new Error("SENTINEL /tmp/private");
  const error = new ToolError(fields(), { cause });
  assertStrictEquals(error.cause, cause);
  assertFalse(JSON.stringify(error).includes("SENTINEL"));
  assertFalse(JSON.stringify(toolErrorResult("tool", error)).includes("SENTINEL"));
});

Deno.test("normalization: context strings keep their last 1024 characters", () => {
  const atLimit = "a".repeat(1023) + "Z";
  const over = "b" + "c".repeat(1023) + "Z";
  const error = new ToolError(fields({ context: { atLimit, over } }));
  assertEquals(error.context.atLimit, atLimit);
  assertEquals(error.context.over, "c".repeat(1023) + "Z");
  assertEquals(error.context.truncated, ["over"]);
});

Deno.test("normalization: arrays keep their first 32 items and each item keeps its end", () => {
  const items = Array.from({ length: 40 }, (_, index) => `/item/${index}`);
  const longItem = "x".repeat(2000) + "END";
  const error = new ToolError(fields({
    context: { exact: items.slice(0, 32), many: items, long: ["/ok", longItem] },
  }));
  assertEquals(error.context.exact, items.slice(0, 32));
  assertEquals(error.context.many, items.slice(0, 32));
  assertEquals(error.context.long, ["/ok", longItem.slice(-1024)]);
  assertEquals(error.context.truncated, ["many", "long"]);
});

Deno.test("normalization: message and recovery keep their head and end with an ellipsis", () => {
  const exactMessage = "m".repeat(300);
  const exactRecovery = "r".repeat(500);
  const exact = new ToolError(fields({ message: exactMessage, recovery: exactRecovery }));
  assertEquals(exact.message, exactMessage);
  assertEquals(exact.recovery, exactRecovery);
  const long = new ToolError(fields({ message: "M".repeat(301), recovery: "R".repeat(10_000) }));
  assertEquals(long.message, "M".repeat(299) + "…");
  assertEquals(long.recovery, "R".repeat(499) + "…");
  assertEquals(long.message.length, 300);
  assertEquals(long.recovery.length, 500);
  assertEquals(long.context.truncated, undefined);
});

Deno.test("normalization never splits a surrogate pair", () => {
  const emoji = "😀";
  // 1025 code units: the cut at 1024 from the end falls inside the first pair.
  const tail = emoji + "a".repeat(1023);
  const head = "a".repeat(298) + emoji + "b".repeat(10);
  const error = new ToolError(fields({ message: head, context: { tail } }));
  assertEquals(error.context.tail, "a".repeat(1023));
  assertEquals(error.message, "a".repeat(298) + "…");
  assertEquals(clipValue("x" + emoji + "a".repeat(62)), "…" + "a".repeat(62));
});

Deno.test("normalization is idempotent: a payload rebuilt with new ToolError is unchanged", () => {
  const first = new ToolError(fields({
    message: "M".repeat(400),
    context: { path: "p".repeat(5000), parts: Array.from({ length: 40 }, (_, i) => `part${i}`) },
  }));
  const again = new ToolError({
    code: first.code,
    message: first.message,
    context: first.context,
    recovery: first.recovery,
    retryable: first.retryable,
    effects: first.effects,
  });
  assertEquals(again.toJSON(), first.toJSON());
  assertEquals(first.context.truncated, ["path", "parts"]);
});

Deno.test("an incoming truncated list is merged in context key order", () => {
  const error = new ToolError(fields({
    context: { truncated: ["later"], early: "e".repeat(2000), later: "short" },
  }));
  assertEquals(Object.keys(error.context), ["early", "later", "truncated"]);
  assertEquals(error.context.truncated, ["early", "later"]);
});

Deno.test("15 facts are accepted, alone or with truncated; 16 facts are a fault", () => {
  const facts = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`fact${i}`, i]));
  assertEquals(Object.keys(new ToolError(fields({ context: facts })).context).length, 15);
  const withTruncated = new ToolError(fields({ context: { ...facts, fact0: "x".repeat(1025) } }));
  assertEquals(Object.keys(withTruncated.context).length, 16);
  assertEquals(withTruncated.context.truncated, ["fact0"]);
  const error = expectFault(
    () => new ToolError(fields({ context: { ...facts, fact15: 15 } })),
    "TOOL_ERROR_CONTEXT_TOO_MANY_KEYS",
  );
  assertEquals(error.context, {
    field: "/fields/context",
    limit: 15,
    observed: 16,
    unit: "keys",
  });
});

Deno.test("type faults throw a TypeError at construction", () => {
  const sparse = ["/a"];
  sparse[2] = "/c";
  const cases: [string, unknown, string][] = [
    ["null value", { field: null }, "null_value"],
    ["undefined value", { field: undefined }, "undefined_value"],
    ["nested object", { size: { width: 1 } }, "nested_object"],
    ["NaN", { limit: Number.NaN }, "non_finite_number"],
    ["Infinity", { limit: Number.POSITIVE_INFINITY }, "non_finite_number"],
    ["array of numbers", { fields: [1, 2] }, "array_item_not_string"],
    ["sparse array", { fields: sparse }, "array_item_not_string"],
    ["bigint", { count: 1n }, "unsupported_type"],
    ["function", { count: () => 1 }, "unsupported_type"],
    ["snake_case key", { exit_code: 1 }, "key_format"],
    ["reserved key type", { limit: "3840" }, "reserved_key_type"],
    ["reserved key array", { allowed: "a" }, "reserved_key_type"],
    ["reserved scalar", { observed: ["a"] }, "reserved_key_type"],
    ["reason format", { reason: "Not Snake" }, "reason_format"],
    ["truncated not a list", { a: "x", truncated: "a" }, "truncated_invalid"],
    ["truncated names an absent key", { a: "x", truncated: ["b"] }, "truncated_invalid"],
    ["truncated names itself", { a: "x", truncated: ["truncated"] }, "truncated_invalid"],
    ["truncated empty", { a: "x", truncated: [] }, "truncated_invalid"],
    ["truncated duplicate", { a: "x", truncated: ["a", "a"] }, "truncated_invalid"],
  ];
  for (const [label, context, reason] of cases) {
    const error = expectFault(
      () => new ToolError(fields({ context: context as ToolErrorContext })),
      "TOOL_ERROR_CONTEXT_INVALID",
    );
    assertInstanceOf(error, TypeError, label);
    assertEquals(error.context.reason, reason, label);
    assert(String(error.context.field).startsWith("/fields/context"), label);
  }
  for (const context of [null, [], "x", new Map()]) {
    const error = expectFault(
      () => new ToolError(fields({ context: context as unknown as ToolErrorContext })),
      "TOOL_ERROR_CONTEXT_INVALID",
    );
    assertEquals(error.context.reason, "not_an_object");
  }
});

Deno.test("a context fault names the key as a JSON Pointer and the reserved type", () => {
  const error = expectFault(
    () => new ToolError(fields({ context: { limit: "3840" } as unknown as ToolErrorContext })),
    "TOOL_ERROR_CONTEXT_INVALID",
  );
  assertEquals(error.context, {
    field: "/fields/context/limit",
    reason: "reserved_key_type",
    expected: "number",
    observedType: "string",
  });
  assertEquals(
    error.recovery,
    "Pass this reserved key with the type in context.expected, or omit it.",
  );
  assert(error.message.startsWith("TOOL_ERROR_CONTEXT_INVALID: "));
  assert(error.message.endsWith(` Recovery: ${error.recovery}`));
});

Deno.test("a context with null is refused by the type checker too", () => {
  expectFault(
    () =>
      new ToolError({
        ...fields(),
        // @ts-expect-error null is not a context value.
        context: { field: null },
      }),
    "TOOL_ERROR_CONTEXT_INVALID",
  );
});

Deno.test("field faults: code, message, recovery, retryable, effects", () => {
  const cases: [Partial<ToolErrorFields>, ToolErrorContractErrorCode, string][] = [
    [{ code: "slicer_timeout" }, "TOOL_ERROR_CODE_INVALID", "/fields/code"],
    [{ code: "SLICER.TIMEOUT" }, "TOOL_ERROR_CODE_INVALID", "/fields/code"],
    [{ message: "" }, "TOOL_ERROR_FIELD_INVALID", "/fields/message"],
    [{ message: "   " }, "TOOL_ERROR_FIELD_INVALID", "/fields/message"],
    [{ recovery: "" }, "TOOL_ERROR_FIELD_INVALID", "/fields/recovery"],
    [{ retryable: "false" as unknown as boolean }, "TOOL_ERROR_FIELD_INVALID", "/fields/retryable"],
    [{ effects: "maybe" as unknown as "none" }, "TOOL_ERROR_FIELD_INVALID", "/fields/effects"],
  ];
  for (const [override, code, field] of cases) {
    const error = expectFault(() => new ToolError(fields(override)), code);
    assertEquals(error.context.field, field);
  }
  expectFault(
    () => new ToolError(null as unknown as ToolErrorFields),
    "TOOL_ERROR_FIELD_INVALID",
  );
  const effects = expectFault(
    () => new ToolError(fields({ effects: "maybe" as unknown as "none" })),
    "TOOL_ERROR_FIELD_INVALID",
  );
  assertEquals(effects.context, {
    field: "/fields/effects",
    allowed: ["none", "possible"],
    observed: "maybe",
  });
  // A refused scalar is quoted (strings through clipValue); other values give their type.
  const facts: [Partial<ToolErrorFields>, Record<string, unknown>][] = [
    [{ retryable: "false" as unknown as boolean }, { observed: "false" }],
    [{ retryable: 1 as unknown as boolean }, { observed: 1 }],
    [{ message: "   " }, { observed: "   " }],
    [{ recovery: null as unknown as string }, { observedType: "null" }],
    [{ effects: "x".repeat(100) as unknown as "none" }, { observed: clipValue("x".repeat(100)) }],
    [{ effects: ["none"] as unknown as "none" }, { observedType: "array" }],
  ];
  for (const [override, expected] of facts) {
    const error = expectFault(() => new ToolError(fields(override)), "TOOL_ERROR_FIELD_INVALID");
    const { observed, observedType } = error.context;
    assertEquals(
      observed === undefined ? { observedType } : { observed },
      expected,
      JSON.stringify(override),
    );
  }
});

// ---------------------------------------------------------------------------------------------
// isToolError
// ---------------------------------------------------------------------------------------------

Deno.test("isToolError recognizes an instance created by another copy of the module", async () => {
  const copy = await import("./tool-error.ts?copy=isolated") as typeof import("./tool-error.ts");
  assertNotStrictEquals(copy.ToolError, ToolError);
  const foreign = new copy.ToolError(fields());
  assertFalse(foreign instanceof ToolError);
  assert(isToolError(foreign));
  assert(copy.isToolError(new ToolError(fields())));
  assertEquals(
    toolErrorPayload("prusaslicer_estimate_fff", foreign),
    toolErrorPayload("prusaslicer_estimate_fff", new ToolError(fields())),
  );
});

Deno.test("isToolError is false for an Error with the same fields but no mark", () => {
  const lookalike = Object.assign(new Error("PrusaSlicer did not finish."), fields());
  assertFalse(isToolError(lookalike));
  for (const value of [null, undefined, "ToolError", 1, {}, fields()]) {
    assertFalse(isToolError(value));
  }
  class SlicerToolError extends ToolError<"SLICER_TIMEOUT"> {
    override readonly name: string = "SlicerToolError";
  }
  const sub = new SlicerToolError(fields() as ToolErrorFields<"SLICER_TIMEOUT">);
  assert(isToolError(sub));
  assertEquals(sub.toJSON().name, "SlicerToolError");
});

// ---------------------------------------------------------------------------------------------
// Payload, result and text
// ---------------------------------------------------------------------------------------------

const TIMEOUT_EXAMPLE = {
  isError: true,
  content: [{
    type: "text",
    text:
      "[prusaslicer_estimate_fff] SLICER_TIMEOUT: PrusaSlicer did not finish within 120000 ms. Recovery: Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
  }],
  structuredContent: {
    error: {
      schemaVersion: "mcpview.tool-error/1",
      tool: "prusaslicer_estimate_fff",
      code: "SLICER_TIMEOUT",
      message: "PrusaSlicer did not finish within 120000 ms.",
      context: { field: "/timeout_ms", limit: 120000, maxAllowed: 1800000, unit: "ms" },
      recovery: "Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
      retryable: false,
      effects: "none",
    },
  },
};

const INVALID_INPUT_EXAMPLE = {
  isError: true,
  content: [{
    type: "text",
    text:
      "[render_still] INVALID_INPUT: Argument /width must be <= 3840. Recovery: Set /width to a value <= 3840 and call again.",
  }],
  structuredContent: {
    error: {
      schemaVersion: "mcpview.tool-error/1",
      tool: "render_still",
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
  },
};

Deno.test("toolErrorResult reproduces the SLICER_TIMEOUT example byte for byte, through a catalog", () => {
  const SLICER_ERRORS = defineToolErrorCatalog({
    SLICER_TIMEOUT: {
      retryable: false,
      effects: "none",
      recovery: (context) =>
        `Call again with a larger timeout_ms (at most ${context.maxAllowed}) or a simpler STL.`,
    },
  });
  const error = SLICER_ERRORS.create(
    "SLICER_TIMEOUT",
    "PrusaSlicer did not finish within 120000 ms.",
    { field: "/timeout_ms", limit: 120000, maxAllowed: 1800000, unit: "ms" },
  );
  const result = toolErrorResult("prusaslicer_estimate_fff", error);
  assertEquals(JSON.stringify(result), JSON.stringify(TIMEOUT_EXAMPLE));
  assert(isDeepFrozen(result));
});

Deno.test("toolErrorResult reproduces the INVALID_INPUT example byte for byte, from ajv issues", () => {
  const issues = issuesOf(
    { type: "object", properties: { width: { type: "integer", maximum: 3840 } } },
    { width: 99999 },
  );
  const result = toolErrorResult("render_still", invalidInputError(issues));
  assertEquals(JSON.stringify(result), JSON.stringify(INVALID_INPUT_EXAMPLE));
});

Deno.test("toolErrorPayload is frozen, carries the schema version, and validates the tool", () => {
  const payload = toolErrorPayload("render_still", new ToolError(fields()));
  assertEquals(payload.schemaVersion, TOOL_ERROR_SCHEMA);
  assertEquals(payload.tool, "render_still");
  assert(isDeepFrozen(payload));
  assertEquals(Object.keys(payload), [
    "schemaVersion",
    "tool",
    "code",
    "message",
    "context",
    "recovery",
    "retryable",
    "effects",
  ]);
  // 1 to 128 characters: the tool name rule of the MCP specification (SEP-986).
  assertEquals(
    expectFault(() => toolErrorPayload("", new ToolError(fields())), "TOOL_ERROR_FIELD_INVALID")
      .context,
    {
      field: "/tool",
      expected: "a string of 1 to 128 characters",
      observed: 0,
      limit: 1,
      unit: "chars",
    },
  );
  assertEquals(
    expectFault(
      () => toolErrorPayload("t".repeat(129), new ToolError(fields())),
      "TOOL_ERROR_FIELD_INVALID",
    ).context,
    {
      field: "/tool",
      expected: "a string of 1 to 128 characters",
      observed: 129,
      limit: 128,
      unit: "chars",
    },
  );
  assertEquals(
    expectFault(
      () => toolErrorPayload(7 as unknown as string, new ToolError(fields())),
      "TOOL_ERROR_FIELD_INVALID",
    ).context,
    { field: "/tool", expected: "a string of 1 to 128 characters", observed: 7 },
  );
  toolErrorPayload("t".repeat(128), new ToolError(fields()));
  assertEquals(
    expectFault(
      () => toolErrorPayload("tool", new Error("x") as unknown as ToolError),
      "TOOL_ERROR_ARGUMENT_INVALID",
    ).context.field,
    "/error",
  );
});

Deno.test("toolErrorPayload re-normalizes a subclass that changed its fields", () => {
  class Mutating extends ToolError {
    override readonly recovery: string = "R".repeat(900);
  }
  const payload = toolErrorPayload("tool", new Mutating(fields()));
  assertEquals(payload.recovery, "R".repeat(499) + "…");
});

Deno.test("toolErrorText follows the template [tool] CODE: message. Recovery: recovery.", () => {
  const payload = toolErrorPayload("render_still", new ToolError(fields()));
  assertEquals(
    toolErrorText(payload),
    "[render_still] SLICER_TIMEOUT: PrusaSlicer did not finish within 120000 ms. Recovery: Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
  );
  expectFault(
    () => toolErrorText({ ...payload, code: "bad" } as ToolErrorPayload),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
});

Deno.test("toolErrorText equals formatCodeModeError of Compose on the same inputs", () => {
  const inputs: [string, string, string][] = [
    ["TIME_LIMIT", "The program used its 2000 ms of CPU", "Split the work"],
    ["TIME_LIMIT", "The program used its 2000 ms of CPU.", "Split the work."],
    ["GUEST_ERROR", "  Trailing spaces.  ", "  Retry?  "],
    ["GUEST_ERROR", "Question?", "Stop!"],
    ["INVALID_INPUT", "Ends with an ellipsis…", "Ends with a colon:"],
    ["INVALID_INPUT", "Two dots..", "No dot"],
  ];
  for (const [code, message, recovery] of inputs) {
    const payload: ToolErrorPayload = {
      schemaVersion: TOOL_ERROR_SCHEMA,
      tool: "execute",
      code,
      message,
      context: {},
      recovery,
      retryable: false,
      effects: "none",
    };
    assertEquals(
      toolErrorText(payload),
      formatCodeModeError(code as CodeModeErrorCode, message, recovery),
      `${code} ${message}`,
    );
  }
});

// ---------------------------------------------------------------------------------------------
// readToolError
// ---------------------------------------------------------------------------------------------

Deno.test("readToolError round-trips toolErrorResult, also through JSON", () => {
  const error = new ToolError(fields());
  const result = toolErrorResult("prusaslicer_estimate_fff", error);
  const payload = toolErrorPayload("prusaslicer_estimate_fff", error);
  assertEquals(readToolError(result), payload);
  assertEquals(readToolError(JSON.parse(JSON.stringify(result))), payload);
  const read = readToolError(JSON.parse(JSON.stringify(result)));
  assert(isDeepFrozen(read));
});

Deno.test("readToolError returns a copy that later input mutation does not reach", () => {
  const raw = JSON.parse(JSON.stringify(toolErrorResult("tool", new ToolError(fields()))));
  const read = readToolError(raw);
  raw.structuredContent.error.context.field = "/changed";
  assertEquals(read?.context.field, "/timeout_ms");
});

Deno.test("readToolError accepts an unknown top-level key and does not copy it", () => {
  const payload = { ...toolErrorPayload("tool", new ToolError(fields())), retryWith: { a: 1 } };
  const read = readToolError(resultWith(payload, { other: true }));
  assert(read !== undefined);
  assertFalse("retryWith" in read);
  assertEquals(read, toolErrorPayload("tool", new ToolError(fields())));
});

Deno.test("readToolError rejects every malformed shape with undefined", () => {
  const valid = toolErrorPayload("tool", new ToolError(fields()));
  const facts16 = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`fact${i}`, i]));
  const malformed: [string, unknown][] = [
    ["lowercase code", resultWith({ ...valid, code: "slicer_timeout" })],
    ["dotted code", resultWith({ ...valid, code: "a.b" })],
    ["dotted upper code", resultWith({ ...valid, code: "SLICER.TIMEOUT" })],
    ["unknown schema version", resultWith({ ...valid, schemaVersion: "mcpview.tool-error/2" })],
    ["missing schema version", resultWith({ ...valid, schemaVersion: undefined })],
    ["effects outside the enum", resultWith({ ...valid, effects: "maybe" })],
    ["retryable as a string", resultWith({ ...valid, retryable: "false" })],
    ["nested context", resultWith({ ...valid, context: { size: { width: 1 } } })],
    ["null context value", resultWith({ ...valid, context: { field: null } })],
    ["null context", resultWith({ ...valid, context: null })],
    ["context string over 1024", resultWith({ ...valid, context: { path: "p".repeat(1025) } })],
    ["context array over 32", resultWith({ ...valid, context: { parts: Array(33).fill("a") } })],
    ["context item over 1024", resultWith({ ...valid, context: { parts: ["p".repeat(1025)] } })],
    ["16 facts", resultWith({ ...valid, context: facts16 })],
    ["truncated names an absent key", resultWith({ ...valid, context: { truncated: ["a"] } })],
    ["snake_case key", resultWith({ ...valid, context: { exit_code: 1 } })],
    ["reserved key type", resultWith({ ...valid, context: { limit: "3840" } })],
    ["message over 300", resultWith({ ...valid, message: "m".repeat(301) })],
    ["empty message", resultWith({ ...valid, message: "" })],
    ["recovery over 500", resultWith({ ...valid, recovery: "r".repeat(501) })],
    ["empty tool", resultWith({ ...valid, tool: "" })],
    ["tool over 128", resultWith({ ...valid, tool: "t".repeat(129) })],
    ["legacy {error:{code,message}}", resultWith({ code: "SLICER_TIMEOUT", message: "m" })],
    ["legacy body without structuredContent", { error: { code: "SLICER_TIMEOUT", message: "m" } }],
    ["isError false", { ...(resultWith(valid) as object), isError: false }],
    ["isError missing", { structuredContent: { error: valid } }],
    ["structuredContent missing", { isError: true }],
    ["error is an array", resultWith([valid])],
    ["null", null],
    ["string", "SLICER_TIMEOUT"],
    ["array", [valid]],
  ];
  for (const [label, value] of malformed) {
    assertEquals(readToolError(value), undefined, label);
  }
  // The control: the same wrapper with the valid payload is read.
  assert(readToolError(resultWith(valid)) !== undefined);
});

// ---------------------------------------------------------------------------------------------
// Property test (fixed seed, enumerated sizes)
// ---------------------------------------------------------------------------------------------

const STRING_SIZES = [0, 1, 63, 64, 65, 1023, 1024, 1025, 5000, 1_000_000] as const;
const ARRAY_SIZES = [0, 1, 31, 32, 33, 1000] as const;
const ITEM_SIZES = [0, 1, 1024, 1025, 5000] as const;
const MESSAGE_SIZES = [1, 299, 300, 301, 10_000] as const;
const RECOVERY_SIZES = [1, 499, 500, 501, 10_000] as const;
const FACT_COUNTS = [0, 1, 7, 15] as const;

function generatedContext(next: () => number): Record<string, unknown> {
  const context: Record<string, unknown> = {};
  const count = pick(next, FACT_COUNTS);
  for (let index = 0; index < count; index++) {
    const kind = pick(next, ["string", "array", "number", "boolean"] as const);
    const key = `fact${index}`;
    if (kind === "string") context[key] = makeString(next, pick(next, STRING_SIZES));
    else if (kind === "array") {
      const length = pick(next, ARRAY_SIZES);
      context[key] = Array.from({ length }, () => makeString(next, pick(next, ITEM_SIZES)));
    } else if (kind === "number") context[key] = Math.floor(next() * 1e9) / 7;
    else context[key] = next() < 0.5;
  }
  return context;
}

Deno.test("property: oversized caller values always give a readable, bounded payload", () => {
  const envelope = ajv.compile(TOOL_ERROR_ENVELOPE_JSON_SCHEMA);
  const next = seeded(0x5eed);
  const cases: { message: string; recovery: string; context: Record<string, unknown> }[] = [{
    // The sizes named in PLAN F1.
    message: "M" + "x".repeat(9999),
    recovery: "Fix it.",
    context: {
      field: "/" + "p".repeat(4999),
      path: "/home/u/" + "d".repeat(1_000_000),
      tokens: Array.from({ length: 1000 }, (_, i) => `token${i}`),
    },
  }];
  for (let index = 0; index < 40; index++) {
    cases.push({
      message: "M" + makeString(next, pick(next, MESSAGE_SIZES) - 1),
      recovery: "R" + makeString(next, pick(next, RECOVERY_SIZES) - 1),
      context: generatedContext(next),
    });
  }
  for (const [index, input] of cases.entries()) {
    const error = new ToolError({
      code: "PROPERTY_CASE",
      message: input.message,
      context: input.context as ToolErrorContext,
      recovery: input.recovery,
      retryable: false,
      effects: "none",
    });
    const result = toolErrorResult(`tool_${index}`, error);
    const payload = readToolError(result);
    assert(payload !== undefined, `case ${index} is unreadable`);
    assertEquals(readToolError(JSON.parse(JSON.stringify(result))), payload);
    assert(payload.message.length <= TOOL_ERROR_LIMITS.message);
    assert(payload.recovery.length <= TOOL_ERROR_LIMITS.recovery);
    assertContextBounds(payload.context);
    const truncated = expectedTruncated(input.context);
    assertEquals(payload.context.truncated, truncated.length === 0 ? undefined : truncated);
    for (const [key, value] of Object.entries(input.context)) {
      const kept: unknown = payload.context[key];
      if (typeof value === "string") {
        assert(typeof kept === "string" && value.endsWith(kept), `${key} keeps the end`);
        assert(kept.length >= Math.min(value.length, TOOL_ERROR_LIMITS.contextString - 1));
      } else if (Array.isArray(value)) {
        assert(Array.isArray(kept), `${key} stays an array`);
        assertEquals(kept.length, Math.min(value.length, TOOL_ERROR_LIMITS.contextArray));
        kept.forEach((item, position) => assert(String(value[position]).endsWith(item)));
      } else assertStrictEquals(kept, value);
    }
    assert(envelope(result.structuredContent), `case ${index} fails the envelope schema`);
  }
});

Deno.test("property: produced warnings are always read back, whatever the caller sizes", () => {
  const warningSchema = ajv.compile(TOOL_WARNING_JSON_SCHEMA);
  const WARNINGS = defineToolWarningCatalog(["TOKENS_IGNORED", "MATERIAL_UNRESOLVED"] as const);
  const next = seeded(0xbeef);
  const produced: ToolWarning[] = [
    WARNINGS.create("TOKENS_IGNORED", "1000 tokens were ignored.", {
      tokens: Array.from({ length: 1000 }, () => makeString(next, pick(next, ITEM_SIZES))),
      unit: "tokens",
    }),
    WARNINGS.create("MATERIAL_UNRESOLVED", "M" + "m".repeat(5000), {
      materials: makeString(next, 5000),
      requested: makeString(next, 1_000_000),
    }),
  ];
  const read = readToolWarnings(produced);
  assert(read !== undefined);
  assertEquals(read, produced);
  assertEquals(readToolWarnings(JSON.parse(JSON.stringify(produced))), produced);
  for (const warning of read) {
    assert(warning.message.length <= TOOL_ERROR_LIMITS.message);
    assertContextBounds(warning.context);
    assert(warningSchema(warning));
  }
  assertEquals(read[0].context.truncated, ["tokens"]);
  assertEquals(read[1].context.truncated, ["materials", "requested"]);
  for (let index = 0; index < 20; index++) {
    const warning = WARNINGS.create(
      "TOKENS_IGNORED",
      "M" + makeString(next, pick(next, MESSAGE_SIZES) - 1),
      generatedContext(next) as ToolErrorContext,
    );
    assert(readToolWarnings([warning]) !== undefined, `warning ${index} is unreadable`);
  }
});

// ---------------------------------------------------------------------------------------------
// clipValue, redactPrivatePaths, boundedTail
// ---------------------------------------------------------------------------------------------

Deno.test("clipValue keeps at most 64 characters, the end, after an ellipsis", () => {
  assertEquals(clipValue("/width"), "/width");
  const exact = "a".repeat(64);
  assertStrictEquals(clipValue(exact), exact);
  const long = "/" + "b".repeat(100) + "/end";
  const clipped = clipValue(long);
  assertEquals(clipped.length, 64);
  assertEquals(clipped, "…" + long.slice(-63));
  assertEquals(clipValue("abcdef", 4), "…def");
  assertEquals(clipValue("abcdef", 1), "…");
  assertEquals(clipValue("", 1), "");
  for (const max of [0, -1, 1.5, Number.NaN]) {
    assertEquals(
      expectFault(() => clipValue("abc", max), "TOOL_ERROR_ARGUMENT_INVALID").context.field,
      "/max",
    );
  }
  expectFault(() => clipValue(42 as unknown as string), "TOOL_ERROR_ARGUMENT_INVALID");
});

Deno.test("redactPrivatePaths replaces the raw and the canonical macOS form", () => {
  const raw = "/var/folders/xy/T/slicer-ini-OioxBA";
  const text = `open ${raw}/input.ini failed; realpath /private${raw}/input.ini`;
  assertEquals(
    redactPrivatePaths(text, [[raw, "<ini>"]]),
    "open <ini>/input.ini failed; realpath <ini>/input.ini",
  );
  const canonical = "/private/tmp/casys-mcp-render-chr-1";
  assertEquals(
    redactPrivatePaths(`a ${canonical} b /tmp/casys-mcp-render-chr-1 c`, [[
      canonical,
      "<profile>",
    ]]),
    "a <profile> b <profile> c",
  );
});

Deno.test("redactPrivatePaths replaces the longest path first, whatever the input order", () => {
  const text = "x /tmp/a/b/file y /tmp/a/other z";
  const expected = "x <b>/file y <a>/other z";
  assertEquals(redactPrivatePaths(text, [["/tmp/a", "<a>"], ["/tmp/a/b", "<b>"]]), expected);
  assertEquals(redactPrivatePaths(text, [["/tmp/a/b", "<b>"], ["/tmp/a", "<a>"]]), expected);
});

Deno.test("redactPrivatePaths replaces a path only where a path segment ends", () => {
  const paths: [string, string][] = [["/tmp/a", "<a>"]];
  const cases: [string, string][] = [
    ["/tmp/a", "<a>"],
    ["/tmp/a/c", "<a>/c"],
    ["/tmp/ab/c", "/tmp/ab/c"],
    ["/tmp/a.txt", "/tmp/a.txt"],
    ["/tmp/a-1 and /tmp/a_2", "/tmp/a-1 and /tmp/a_2"],
    ["open /tmp/a.", "open <a>."],
    ["open /tmp/a...", "open <a>..."],
    ['"/tmp/a": no such file', '"<a>": no such file'],
    ["(/tmp/a) /tmp/a, /tmp/a:1", "(<a>) <a>, <a>:1"],
    ["/tmp/ab /tmp/a", "/tmp/ab <a>"],
    ["/private/tmp/a/x", "<a>/x"],
    ["/private/tmp/aa/x", "/private/tmp/aa/x"],
  ];
  for (const [text, expected] of cases) {
    const once = redactPrivatePaths(text, paths);
    assertEquals(once, expected, text);
    assertEquals(redactPrivatePaths(once, paths), once, `${text} twice`);
  }
  // A path that ends with a separator matches whatever follows it.
  assertEquals(redactPrivatePaths("/tmp/a/b", [["/tmp/a/", "<a>"]]), "<a>b");
});

Deno.test("property: redactPrivatePaths is idempotent and ignores the order of paths", () => {
  const next = seeded(4242);
  const parts = ["/tmp/a", "/tmp/ab", "/var/q", "/private/var/q", "x", ".", "/", " ", "-", "é"];
  const pool: [string, string][] = [
    ["/tmp/a", "<a>"],
    ["/tmp/ab", "<ab>"],
    ["/var/q", "<q>"],
    ["/tmp/a/x", "<x>"],
    ["q.", "<qd>"],
    ["x-1", "<x1>"],
  ];
  for (let round = 0; round < 2000; round++) {
    let text = "";
    const length = 1 + Math.floor(next() * 12);
    for (let index = 0; index < length; index++) text += pick(next, parts);
    const chosen = pool.filter(() => next() < 0.5);
    const once = redactPrivatePaths(text, chosen);
    assertEquals(redactPrivatePaths(once, chosen), once, JSON.stringify([text, chosen]));
    assertEquals(redactPrivatePaths(text, [...chosen].reverse()), once, JSON.stringify(text));
  }
});

Deno.test("redactPrivatePaths is idempotent", () => {
  const paths: [string, string][] = [
    ["/var/folders/q/T", "<tmp>"],
    ["/var/folders/q/T/slicer-stl-1", "<stl>"],
    ["/var/folders/q/T/slicer-run-2", "<run>"],
  ];
  const text =
    "--load /private/var/folders/q/T/slicer-stl-1/in.stl --output /var/folders/q/T/slicer-run-2/output.gcode /var/folders/q/T/x";
  const once = redactPrivatePaths(text, paths);
  assertEquals(once, "--load <stl>/in.stl --output <run>/output.gcode <tmp>/x");
  assertEquals(redactPrivatePaths(once, paths), once);
  assertEquals(redactPrivatePaths(text, []), text);
});

Deno.test("redactPrivatePaths refuses arguments that would break idempotence", () => {
  const cases: [unknown, string][] = [
    [[["", "<tmp>"]], "/paths/0/0"],
    [[["/tmp/<x>", "<tmp>"]], "/paths/0/0"],
    [[["/tmp/a", "tmp"]], "/paths/0/1"],
    [[["/tmp/a", "<a b>"]], "/paths/0/1"],
    [[["stl", "<stl>"]], "/paths/0/0"],
    [[["/", "<root>"]], "/paths/0/0"],
    [[["/./..", "<dots>"]], "/paths/0/0"],
    [[["/tmp/a", "<a>"], ["/tmp/a", "<b>"]], "/paths/1/1"],
    [[["/tmp/a"]], "/paths/0"],
    ["not a list", "/paths"],
  ];
  for (const [paths, field] of cases) {
    const error = expectFault(
      () => redactPrivatePaths("x", paths as [string, string][]),
      "TOOL_ERROR_ARGUMENT_INVALID",
    );
    assertEquals(error.context.field, field, JSON.stringify(paths));
  }
  expectFault(
    () => redactPrivatePaths(1 as unknown as string, []),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
  // The same path twice with the same token is not a conflict.
  assertEquals(redactPrivatePaths("/tmp/a", [["/tmp/a", "<a>"], ["/tmp/a", "<a>"]]), "<a>");
});

Deno.test("boundedTail keeps the end and reports truncation exactly at the bound", () => {
  const atBound = "a".repeat(1023) + "Z";
  assertEquals(boundedTail(atBound), { tail: atBound, truncated: false });
  const over = "b" + atBound;
  assertEquals(boundedTail(over), { tail: atBound, truncated: true });
  assertEquals(boundedTail("abcdef", 3), { tail: "def", truncated: true });
  assertEquals(boundedTail("abc", 3), { tail: "abc", truncated: false });
  assertEquals(boundedTail(""), { tail: "", truncated: false });
  assert(Object.isFrozen(boundedTail("x")));
  expectFault(() => boundedTail("x", 0), "TOOL_ERROR_ARGUMENT_INVALID");
  expectFault(() => boundedTail(null as unknown as string), "TOOL_ERROR_ARGUMENT_INVALID");
});

// ---------------------------------------------------------------------------------------------
// Catalogs
// ---------------------------------------------------------------------------------------------

const RENDER_ERRORS = defineToolErrorCatalog({
  INVALID_INPUT: RESERVED_TOOL_ERRORS.INVALID_INPUT,
  CANCELLED: RESERVED_TOOL_ERRORS.CANCELLED,
  CHROMIUM_TIMEOUT: {
    retryable: false,
    effects: "none",
    recovery: (context) => `Call again with a timeout above ${context.limit} ms.`,
  },
  OUTPUT_WRITE_FAILED: {
    retryable: false,
    effects: (context) => context.osCode === "ENOSPC" ? "possible" : "none",
    recovery: (context) => `Check ${clipValue(String(context.path))} and call again.`,
  },
});

Deno.test("defineToolErrorCatalog lists the codes in declaration order and freezes itself", () => {
  assertEquals(RENDER_ERRORS.codes, [
    "INVALID_INPUT",
    "CANCELLED",
    "CHROMIUM_TIMEOUT",
    "OUTPUT_WRITE_FAILED",
  ]);
  assert(Object.isFrozen(RENDER_ERRORS));
  assert(Object.isFrozen(RENDER_ERRORS.codes));
});

Deno.test("create fills recovery, retryable and effects from the spec", () => {
  const timeout = RENDER_ERRORS.create("CHROMIUM_TIMEOUT", "Chromium did not answer.", {
    limit: 30000,
    unit: "ms",
  });
  assertInstanceOf(timeout, ToolError);
  assertEquals(timeout.recovery, "Call again with a timeout above 30000 ms.");
  assertEquals(timeout.retryable, false);
  assertEquals(timeout.effects, "none");
  const full = RENDER_ERRORS.create("OUTPUT_WRITE_FAILED", "The PNG was not written.", {
    path: "/out/a.png",
    osCode: "ENOSPC",
  });
  assertEquals(full.effects, "possible");
  const denied = RENDER_ERRORS.create("OUTPUT_WRITE_FAILED", "The PNG was not written.", {
    path: "/out/a.png",
    osCode: "EACCES",
  });
  assertEquals(denied.effects, "none");
  const cancelled = RENDER_ERRORS.create("CANCELLED", "The request was cancelled.", {
    phase: "output_write",
  });
  assertEquals([cancelled.retryable, cancelled.effects], [true, "possible"]);
  assertEquals(cancelled.recovery, "Call again if the result is still needed.");
});

Deno.test("the recovery and effects functions receive the normalized, frozen context", () => {
  const seen: ToolErrorContext[] = [];
  const catalog = defineToolErrorCatalog({
    INPUT_TOO_LARGE: {
      retryable: false,
      effects: "none",
      recovery: (context) => {
        seen.push(context);
        return `Pass a smaller file than ${clipValue(String(context.path))}.`;
      },
    },
  });
  const path = "/in/" + "x".repeat(5000) + ".stl";
  const error = catalog.create("INPUT_TOO_LARGE", "The STL is too large.", { path });
  assertEquals(seen.length, 1);
  assert(Object.isFrozen(seen[0]));
  assertEquals(seen[0].path, path.slice(-1024));
  assertEquals(seen[0].truncated, ["path"]);
  assertEquals(error.recovery, `Pass a smaller file than ${clipValue(path)}.`);
});

Deno.test("fields() returns frozen fields for subclasses, equal to what create uses", () => {
  const built = RENDER_ERRORS.fields("CHROMIUM_TIMEOUT", "Chromium did not answer.", {
    limit: 30000,
  });
  assert(isDeepFrozen(built));
  assertEquals(
    new ToolError(built).toJSON(),
    RENDER_ERRORS.create("CHROMIUM_TIMEOUT", "Chromium did not answer.", { limit: 30000 }).toJSON(),
  );
});

Deno.test("an unknown code is refused at compile time and at run time", () => {
  const error = expectFault(
    // @ts-expect-error RENDER_STILL_ERROR is not a code of this catalog.
    () => RENDER_ERRORS.create("RENDER_STILL_ERROR", "Failed.", {}),
    "TOOL_ERROR_CODE_UNKNOWN",
  );
  assertEquals(error.context.field, "/code");
  assertEquals(error.context.allowed, RENDER_ERRORS.codes);
  // A key inherited from Object.prototype is not a code either.
  expectFault(
    () => RENDER_ERRORS.create("toString" as "CANCELLED", "Failed.", {}),
    "TOOL_ERROR_CODE_UNKNOWN",
  );
});

Deno.test("a reserved code redefined by copy throws at definition time", () => {
  const error = expectFault(
    () => defineToolErrorCatalog({ BUSY: { ...RESERVED_TOOL_ERRORS.BUSY } }),
    "TOOL_ERROR_RESERVED_REDEFINED",
  );
  assertInstanceOf(error, TypeError);
  assertEquals(error.context.field, "/specs/BUSY");
  defineToolErrorCatalog({ BUSY: RESERVED_TOOL_ERRORS.BUSY });
  const swapped = expectFault(
    () => defineToolErrorCatalog({ BUSY: RESERVED_TOOL_ERRORS.RATE_LIMITED }),
    "TOOL_ERROR_RESERVED_REDEFINED",
  );
  assertEquals(swapped.context, { field: "/specs/BUSY", observed: "BUSY" });
  expectFault(
    () => defineToolErrorCatalog({ BUSY: Object.create(RESERVED_TOOL_ERRORS.BUSY) }),
    "TOOL_ERROR_RESERVED_REDEFINED",
  );
});

Deno.test("a reserved spec from another copy of the module is accepted", async () => {
  const copy = await import("./tool-error.ts?copy=reserved") as typeof import("./tool-error.ts");
  assertNotStrictEquals(copy.RESERVED_TOOL_ERRORS.BUSY, RESERVED_TOOL_ERRORS.BUSY);
  const catalog = defineToolErrorCatalog({
    BUSY: copy.RESERVED_TOOL_ERRORS.BUSY,
    CANCELLED: copy.RESERVED_TOOL_ERRORS.CANCELLED,
  });
  const busy = catalog.create("BUSY", "The server is at capacity.", {
    reason: "at_capacity",
    limit: 4,
    unit: "requests",
  });
  assertEquals([busy.retryable, busy.effects], [true, "none"]);
  assertEquals(busy.recovery, "Call again later; the server is at its concurrency limit.");
  assertEquals(
    catalog.create("CANCELLED", "Cancelled.", { phase: "output_write" }).effects,
    "possible",
  );
  copy.defineToolErrorCatalog({ INVALID_INPUT: RESERVED_TOOL_ERRORS.INVALID_INPUT });
  for (
    const spec of [
      { ...copy.RESERVED_TOOL_ERRORS.BUSY },
      copy.RESERVED_TOOL_ERRORS.RATE_LIMITED,
    ]
  ) {
    expectFault(() => defineToolErrorCatalog({ BUSY: spec }), "TOOL_ERROR_RESERVED_REDEFINED");
  }
});

Deno.test("catalog definition faults: code pattern, spec shape, spec results", () => {
  assertEquals(
    expectFault(
      () =>
        defineToolErrorCatalog({
          "render.failed": { retryable: false, effects: "none", recovery: () => "Retry." },
        }),
      "TOOL_ERROR_CODE_INVALID",
    ).context.field,
    "/specs/render.failed",
  );
  const shapes: [unknown, string][] = [
    [null, "/specs/X_FAILED"],
    [{ retryable: "no", effects: "none", recovery: () => "R." }, "/specs/X_FAILED/retryable"],
    [{ retryable: false, effects: "maybe", recovery: () => "R." }, "/specs/X_FAILED/effects"],
    [{ retryable: false, effects: "none", recovery: "R." }, "/specs/X_FAILED/recovery"],
  ];
  for (const [spec, field] of shapes) {
    const error = expectFault(
      () => defineToolErrorCatalog({ X_FAILED: spec as never }),
      "TOOL_ERROR_SPEC_INVALID",
    );
    assertEquals(error.context.field, field);
  }
  expectFault(() => defineToolErrorCatalog(null as never), "TOOL_ERROR_ARGUMENT_INVALID");
  const badResults = defineToolErrorCatalog({
    NO_RECOVERY: { retryable: false, effects: "none", recovery: () => "" },
    BAD_EFFECTS: { retryable: false, effects: () => "maybe" as "none", recovery: () => "R." },
  });
  assertEquals(
    expectFault(() => badResults.create("NO_RECOVERY", "M.", {}), "TOOL_ERROR_SPEC_INVALID")
      .context.field,
    "/specs/NO_RECOVERY/recovery",
  );
  assertEquals(
    expectFault(() => badResults.create("BAD_EFFECTS", "M.", {}), "TOOL_ERROR_SPEC_INVALID")
      .context.field,
    "/specs/BAD_EFFECTS/effects",
  );
});

Deno.test("a catalog keeps its specs even if the caller mutates them later", () => {
  const specs = {
    X_FAILED: { retryable: false, effects: "none" as const, recovery: () => "First." },
  };
  const catalog = defineToolErrorCatalog(specs);
  (specs.X_FAILED as { recovery: () => string }).recovery = () => "Second.";
  assertEquals(catalog.create("X_FAILED", "M.", {}).recovery, "First.");
});

Deno.test("defineToolWarningCatalog creates normalized warnings and refuses bad codes", () => {
  const WARNINGS = defineToolWarningCatalog(
    ["BACKDROP_COERCED", "DIMENSION_ROUNDED_EVEN"] as const,
  );
  assertEquals(WARNINGS.codes, ["BACKDROP_COERCED", "DIMENSION_ROUNDED_EVEN"]);
  assert(Object.isFrozen(WARNINGS) && Object.isFrozen(WARNINGS.codes));
  const warning = WARNINGS.create(
    "BACKDROP_COERCED",
    "backdrop transparent is not available in H.264 video; dark-studio was used.",
    {
      field: "/backdrop",
      requested: "transparent",
      applied: "dark-studio",
      reason: "h264_no_alpha",
    },
  );
  assert(isDeepFrozen(warning));
  assertEquals(Object.keys(warning), ["code", "message", "context"]);
  expectFault(
    // @ts-expect-error OUTPUT_OVERWRITTEN is not in this warning catalog.
    () => WARNINGS.create("OUTPUT_OVERWRITTEN", "M.", {}),
    "TOOL_ERROR_CODE_UNKNOWN",
  );
  expectFault(
    () => defineToolWarningCatalog(["A_WARN", "A_WARN"]),
    "TOOL_ERROR_CODE_DUPLICATE",
  );
  assertEquals(
    expectFault(() => defineToolWarningCatalog(["A_WARN", "b.warn"]), "TOOL_ERROR_CODE_INVALID")
      .context.field,
    "/codes/1",
  );
  expectFault(
    () => defineToolWarningCatalog("A_WARN" as unknown as string[]),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
  expectFault(() => WARNINGS.create("BACKDROP_COERCED", "", {}), "TOOL_ERROR_FIELD_INVALID");
  expectFault(
    () => WARNINGS.create("BACKDROP_COERCED", "M.", { a: null } as unknown as ToolErrorContext),
    "TOOL_ERROR_CONTEXT_INVALID",
  );
});

// ---------------------------------------------------------------------------------------------
// readToolWarnings and readAnalysisStatus
// ---------------------------------------------------------------------------------------------

const SKIPPED_STATUS_EXAMPLE: AnalysisStatus = {
  status: "skipped",
  warnings: [{
    code: "GCODE_ANALYSIS_NO_EXTRUSION",
    message: "The emitted G-code contains no extruding move to analyse.",
    context: { extrudingLayers: 0 },
  }],
};

const PARTIAL_WARNINGS: readonly [ToolWarning, ToolWarning] = [
  {
    code: "GCODE_ARC_MOVES_IGNORED",
    message: "1 G2/G3 arc move was not analysed; feature shares and layer paths exclude it.",
    context: { count: 1, unit: "moves" },
  },
  {
    code: "GCODE_ANALYSIS_FILAMENT_MISMATCH",
    message: "Analysed filament (0.5 mm) differs from the G-code total (10.5 mm) by more than 2%.",
    context: { observed: 0.5, expected: 10.5, unit: "mm", tolerancePct: 2 },
  },
];

Deno.test("readToolWarnings reads two example warning lists and an empty list", () => {
  assertEquals(readToolWarnings([]), []);
  assertEquals(readToolWarnings(PARTIAL_WARNINGS), PARTIAL_WARNINGS);
  const turntable: readonly ToolWarning[] = [
    {
      code: "DIMENSION_ROUNDED_EVEN",
      message: "width 257 was rounded down to 256 for yuv420p encoding.",
      context: { field: "/width", requested: 257, applied: 256 },
    },
    {
      code: "VIDEO_INLINE_OMITTED",
      message:
        "The MP4 (15728640 bytes) exceeds the 12582912-byte inline limit and is not embedded.",
      context: {
        observed: 15728640,
        limit: 12582912,
        unit: "bytes",
        resourceUri: "casys://render/artifacts/<sha256>.mp4",
      },
    },
  ];
  const read = readToolWarnings(turntable);
  assertEquals(read, turntable);
  assert(isDeepFrozen(read));
});

Deno.test("readToolWarnings rejects malformed lists with undefined", () => {
  const warning = PARTIAL_WARNINGS[0];
  const sparse: unknown[] = [warning];
  sparse[2] = PARTIAL_WARNINGS[1];
  const malformed: [string, unknown][] = [
    ["not an array", warning],
    ["null item", [null]],
    ["sparse list", sparse],
    ["lowercase code", [{ ...warning, code: "arc_ignored" }]],
    ["message over 300", [{ ...warning, message: "m".repeat(301) }]],
    ["empty message", [{ ...warning, message: "" }]],
    ["nested context", [{ ...warning, context: { count: { n: 1 } } }]],
    ["context over bounds", [{ ...warning, context: { parts: Array(33).fill("p") } }]],
    ["duplicate code", [warning, warning]],
  ];
  for (const [label, value] of malformed) assertEquals(readToolWarnings(value), undefined, label);
  const extended = readToolWarnings([{ ...warning, severity: "low" }]);
  assertEquals(extended, [warning]);
});

Deno.test("readAnalysisStatus enforces the status invariants", () => {
  assertEquals(readAnalysisStatus(SKIPPED_STATUS_EXAMPLE), SKIPPED_STATUS_EXAMPLE);
  const partial: AnalysisStatus = { status: "partial", warnings: PARTIAL_WARNINGS };
  assertEquals(readAnalysisStatus(partial), partial);
  const complete: AnalysisStatus = { status: "complete", warnings: [] };
  assertEquals(readAnalysisStatus(complete), complete);
  assert(isDeepFrozen(readAnalysisStatus(complete)));
  const rejected: [string, unknown][] = [
    ["complete with warnings", { status: "complete", warnings: [PARTIAL_WARNINGS[0]] }],
    ["skipped with no warning", { status: "skipped", warnings: [] }],
    ["skipped with two warnings", { status: "skipped", warnings: PARTIAL_WARNINGS }],
    ["partial with no warning", { status: "partial", warnings: [] }],
    ["unknown status", { status: "failed", warnings: [] }],
    ["missing warnings", { status: "complete" }],
    ["invalid warning", { status: "skipped", warnings: [{ code: "x" }] }],
    ["null", null],
  ];
  for (const [label, value] of rejected) assertEquals(readAnalysisStatus(value), undefined, label);
  const typed: AnalysisStatus | undefined = readAnalysisStatus(SKIPPED_STATUS_EXAMPLE);
  if (typed?.status === "skipped") assertEquals(typed.warnings.length, 1);
});

// ---------------------------------------------------------------------------------------------
// invalidInputError (README section INVALID_INPUT)
// ---------------------------------------------------------------------------------------------

interface InvalidInputCase {
  readonly label: string;
  readonly schema: Record<string, unknown>;
  readonly data: unknown;
  readonly context: ToolErrorContext;
  readonly message: string;
  readonly recovery: string;
}

const GLB_SOURCES = {
  type: "object",
  properties: { glb_path: { type: "string" }, glb_base64: { type: "string" } },
};

const INVALID_INPUT_CASES: readonly InvalidInputCase[] = [
  {
    label: "maximum",
    schema: { type: "object", properties: { width: { type: "integer", maximum: 3840 } } },
    data: { width: 99999 },
    context: {
      field: "/width",
      keyword: "maximum",
      limit: 3840,
      observed: 99999,
      fields: ["/width"],
      violationCount: 1,
    },
    message: "Argument /width must be <= 3840.",
    recovery: "Set /width to a value <= 3840 and call again.",
  },
  {
    label: "exclusiveMaximum",
    schema: { type: "object", properties: { ratio: { type: "number", exclusiveMaximum: 1 } } },
    data: { ratio: 1 },
    context: {
      field: "/ratio",
      keyword: "exclusiveMaximum",
      limit: 1,
      observed: 1,
      fields: ["/ratio"],
      violationCount: 1,
    },
    message: "Argument /ratio must be < 1.",
    recovery: "Set /ratio to a value < 1 and call again.",
  },
  {
    label: "minimum",
    schema: { type: "object", properties: { fps: { type: "integer", minimum: 1 } } },
    data: { fps: 0 },
    context: {
      field: "/fps",
      keyword: "minimum",
      limit: 1,
      observed: 0,
      fields: ["/fps"],
      violationCount: 1,
    },
    message: "Argument /fps must be >= 1.",
    recovery: "Set /fps to a value >= 1 and call again.",
  },
  {
    label: "exclusiveMinimum",
    schema: { type: "object", properties: { scale: { type: "number", exclusiveMinimum: 0 } } },
    data: { scale: 0 },
    context: {
      field: "/scale",
      keyword: "exclusiveMinimum",
      limit: 0,
      observed: 0,
      fields: ["/scale"],
      violationCount: 1,
    },
    message: "Argument /scale must be > 0.",
    recovery: "Set /scale to a value > 0 and call again.",
  },
  {
    label: "nested required",
    schema: {
      type: "object",
      properties: { materials: { type: "object", required: ["x"] } },
    },
    data: { materials: {} },
    context: {
      field: "/materials/x",
      keyword: "required",
      fields: ["/materials/x"],
      violationCount: 1,
    },
    message: "Argument /materials/x is required.",
    recovery: "Add the required argument /materials/x.",
  },
  {
    label: "required with / and ~ escaped",
    schema: { type: "object", required: ["a/b~c"] },
    data: {},
    context: {
      field: "/a~1b~0c",
      keyword: "required",
      fields: ["/a~1b~0c"],
      violationCount: 1,
    },
    message: "Argument /a~1b~0c is required.",
    recovery: "Add the required argument /a~1b~0c.",
  },
  {
    label: "additionalProperties",
    schema: { type: "object", properties: { a: {} }, additionalProperties: false },
    data: { a: 1, "x/y": 2 },
    context: {
      field: "/x~1y",
      keyword: "additionalProperties",
      fields: ["/x~1y"],
      violationCount: 1,
    },
    message: "Argument /x~1y is not accepted.",
    recovery: "Remove the unknown argument /x~1y.",
  },
  {
    label: "oneOf at the root, none given",
    schema: {
      ...GLB_SOURCES,
      oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
    },
    data: {},
    context: { keyword: "oneOf", fields: ["/glb_path", "/glb_base64"], violationCount: 1 },
    message: "Exactly one of /glb_path, /glb_base64 is required.",
    recovery: "Pass exactly one of /glb_path, /glb_base64.",
  },
  {
    label: "oneOf at the root, both given",
    schema: {
      ...GLB_SOURCES,
      oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
    },
    data: { glb_path: "/a.glb", glb_base64: "AAAA" },
    context: { keyword: "oneOf", fields: ["/glb_path", "/glb_base64"], violationCount: 1 },
    message: "Exactly one of /glb_path, /glb_base64 is required.",
    recovery: "Pass exactly one of /glb_path, /glb_base64.",
  },
  {
    label: "not at the root",
    schema: { ...GLB_SOURCES, not: { required: ["glb_path", "glb_base64"] } },
    data: { glb_path: "/a.glb", glb_base64: "AAAA" },
    context: { keyword: "not", fields: ["/glb_path", "/glb_base64"], violationCount: 1 },
    message: "Arguments /glb_path, /glb_base64 exclude each other.",
    recovery: "Remove one of /glb_path, /glb_base64.",
  },
  {
    label: "not under a property",
    schema: {
      type: "object",
      properties: { mode: { type: "object", not: { required: ["q"] } } },
    },
    data: { mode: { q: 1 } },
    context: { field: "/mode", keyword: "not", fields: ["/mode"], violationCount: 1 },
    message: "Argument /mode combines arguments that exclude each other.",
    recovery: "Remove one of the conflicting arguments in /mode.",
  },
  {
    label: "anyOf under a property, branch errors removed",
    schema: {
      type: "object",
      properties: { size: { anyOf: [{ type: "string" }, { type: "number" }] } },
    },
    data: { size: true },
    context: {
      field: "/size",
      keyword: "anyOf",
      observed: true,
      fields: ["/size"],
      violationCount: 1,
    },
    message: "Argument /size must match at least one of the allowed forms.",
    recovery: "Pass a value of the expected form in /size.",
  },
  {
    label: "maxLength gives the length, never the string",
    schema: { type: "object", properties: { glb_base64: { type: "string", maxLength: 16 } } },
    data: { glb_base64: "A".repeat(100_000) },
    context: {
      field: "/glb_base64",
      keyword: "maxLength",
      limit: 16,
      unit: "chars",
      observed: 100_000,
      fields: ["/glb_base64"],
      violationCount: 1,
    },
    message: "Argument /glb_base64 must have at most 16 chars.",
    recovery: "Shorten /glb_base64 to at most 16 chars.",
  },
  {
    label: "minLength counts code points like JSON Schema",
    schema: { type: "object", properties: { name: { type: "string", minLength: 4 } } },
    data: { name: "😀😀😀" },
    context: {
      field: "/name",
      keyword: "minLength",
      limit: 4,
      unit: "chars",
      observed: 3,
      fields: ["/name"],
      violationCount: 1,
    },
    message: "Argument /name must have at least 4 chars.",
    recovery: "Lengthen /name to at least 4 chars.",
  },
  {
    label: "minItems",
    schema: { type: "object", properties: { views: { type: "array", minItems: 2 } } },
    data: { views: ["front"] },
    context: {
      field: "/views",
      keyword: "minItems",
      limit: 2,
      unit: "items",
      observed: 1,
      fields: ["/views"],
      violationCount: 1,
    },
    message: "Argument /views must have at least 2 items.",
    recovery: "Lengthen /views to at least 2 items.",
  },
  {
    label: "maxItems",
    schema: { type: "object", properties: { views: { type: "array", maxItems: 1 } } },
    data: { views: ["front", "back"] },
    context: {
      field: "/views",
      keyword: "maxItems",
      limit: 1,
      unit: "items",
      observed: 2,
      fields: ["/views"],
      violationCount: 1,
    },
    message: "Argument /views must have at most 1 item.",
    recovery: "Shorten /views to at most 1 item.",
  },
  {
    label: "maxProperties",
    schema: { type: "object", properties: { materials: { type: "object", maxProperties: 1 } } },
    data: { materials: { a: "steel", b: "abs" } },
    context: {
      field: "/materials",
      keyword: "maxProperties",
      limit: 1,
      unit: "properties",
      observed: 2,
      fields: ["/materials"],
      violationCount: 1,
    },
    message: "Argument /materials must have at most 1 property.",
    recovery: "Shorten /materials to at most 1 property.",
  },
  {
    label: "type with several types",
    schema: { type: "object", properties: { seed: { type: ["integer", "null"] } } },
    data: { seed: "x" },
    context: {
      field: "/seed",
      keyword: "type",
      expected: "integer or null",
      observed: "x",
      fields: ["/seed"],
      violationCount: 1,
    },
    message: "Argument /seed must be integer or null.",
    recovery: "Pass a value of the expected form in /seed.",
  },
  {
    label: "const",
    schema: { type: "object", properties: { version: { const: "v1" } } },
    data: { version: "v2" },
    context: {
      field: "/version",
      keyword: "const",
      expected: "v1",
      observed: "v2",
      fields: ["/version"],
      violationCount: 1,
    },
    message: 'Argument /version must be "v1".',
    recovery: "Pass a value of the expected form in /version.",
  },
  {
    label: "enum of strings",
    schema: { type: "object", properties: { backdrop: { enum: ["dark-studio", "white"] } } },
    data: { backdrop: "transparent" },
    context: {
      field: "/backdrop",
      keyword: "enum",
      allowed: ["dark-studio", "white"],
      observed: "transparent",
      fields: ["/backdrop"],
      violationCount: 1,
    },
    message: "Argument /backdrop must be one of the allowed values.",
    recovery: "Pass a value of the expected form in /backdrop.",
  },
  {
    label: "enum with a number gives no allowed list",
    schema: { type: "object", properties: { level: { enum: [1, "high"] } } },
    data: { level: 3 },
    context: {
      field: "/level",
      keyword: "enum",
      observed: 3,
      fields: ["/level"],
      violationCount: 1,
    },
    message: "Argument /level must be one of the allowed values.",
    recovery: "Pass a value of the expected form in /level.",
  },
  {
    label: "pattern",
    schema: {
      type: "object",
      properties: { stl_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" } },
    },
    data: { stl_sha256: "XYZ" },
    context: {
      field: "/stl_sha256",
      keyword: "pattern",
      expected: "^[0-9a-f]{64}$",
      observed: "XYZ",
      fields: ["/stl_sha256"],
      violationCount: 1,
    },
    message: "Argument /stl_sha256 must match the pattern ^[0-9a-f]{64}$.",
    recovery: "Pass a value of the expected form in /stl_sha256.",
  },
  {
    label: "a keyword without a template",
    schema: { type: "object", properties: { tags: { type: "array", uniqueItems: true } } },
    data: { tags: ["a", "a"] },
    context: { field: "/tags", keyword: "uniqueItems", fields: ["/tags"], violationCount: 1 },
    message: "Argument /tags does not satisfy the schema keyword uniqueItems.",
    recovery: "Correct /tags and call again.",
  },
  {
    label: "minLength of 1 uses the singular unit",
    schema: { type: "object", properties: { name: { type: "string", minLength: 1 } } },
    data: { name: "" },
    context: {
      field: "/name",
      keyword: "minLength",
      limit: 1,
      unit: "chars",
      observed: 0,
      fields: ["/name"],
      violationCount: 1,
    },
    message: "Argument /name must have at least 1 char.",
    recovery: "Lengthen /name to at least 1 char.",
  },
  {
    label: "a root keyword without a template: the subject is plural",
    schema: { type: "object", minProperties: 1 },
    data: {},
    context: { keyword: "minProperties", fields: [""], violationCount: 1 },
    message: "The arguments do not satisfy the schema keyword minProperties.",
    recovery: "Correct the arguments and call again.",
  },
  {
    label: "oneOf at the root with $ref branches, none given",
    schema: {
      ...GLB_SOURCES,
      $defs: { byPath: { required: ["glb_path"] }, byData: { required: ["glb_base64"] } },
      oneOf: [{ $ref: "#/$defs/byPath" }, { $ref: "#/$defs/byData" }],
    },
    data: {},
    context: { keyword: "oneOf", fields: ["/glb_path", "/glb_base64"], violationCount: 1 },
    message: "Exactly one of /glb_path, /glb_base64 is required.",
    recovery: "Pass exactly one of /glb_path, /glb_base64.",
  },
  {
    label: "anyOf at the root with definitions branches, none given",
    schema: {
      ...GLB_SOURCES,
      definitions: { byPath: { required: ["glb_path"] }, byData: { required: ["glb_base64"] } },
      anyOf: [{ $ref: "#/definitions/byPath" }, { $ref: "#/definitions/byData" }],
    },
    data: {},
    context: { keyword: "anyOf", fields: ["/glb_path", "/glb_base64"], violationCount: 1 },
    message: "At least one of /glb_path, /glb_base64 is required.",
    recovery: "Pass at least one of /glb_path, /glb_base64.",
  },
  {
    label: "oneOf at the root with $ref branches, both given: no branch list",
    schema: {
      ...GLB_SOURCES,
      $defs: { byPath: { required: ["glb_path"] }, byData: { required: ["glb_base64"] } },
      oneOf: [{ $ref: "#/$defs/byPath" }, { $ref: "#/$defs/byData" }],
    },
    data: { glb_path: "/a.glb", glb_base64: "AAAA" },
    context: { keyword: "oneOf", fields: [""], violationCount: 1 },
    message: "The arguments must match exactly one of the allowed forms.",
    recovery: "Pass arguments of the expected form.",
  },
  {
    label: "oneOf under a property with $ref branches",
    schema: {
      type: "object",
      $defs: { byPath: { required: ["glb_path"] }, byData: { required: ["glb_base64"] } },
      properties: {
        source: { type: "object", oneOf: [{ $ref: "#/$defs/byPath" }, { $ref: "#/$defs/byData" }] },
      },
    },
    data: { source: {} },
    context: { field: "/source", keyword: "oneOf", fields: ["/source"], violationCount: 1 },
    message: "Argument /source must match exactly one of the allowed forms.",
    recovery: "Pass a value of the expected form in /source.",
  },
  {
    label: "a $ref used inside and after a combinator: only the branch error is dropped",
    schema: {
      type: "object",
      $defs: { size: { type: "number", minimum: 0 } },
      properties: { width: { $ref: "#/$defs/size" } },
      anyOf: [
        { properties: { height: { $ref: "#/$defs/size" } }, required: ["height"] },
        { required: ["depth"] },
      ],
    },
    data: { width: -1, height: -2 },
    context: { keyword: "anyOf", fields: ["/height", "/depth"], violationCount: 2 },
    message: "At least one of /height, /depth is required.",
    recovery: "Pass at least one of /height, /depth.",
  },
  {
    label: "a root oneOf whose branches share a required property gives no branch list",
    schema: {
      type: "object",
      oneOf: [
        { properties: { mode: { const: "file" } }, required: ["mode"] },
        { properties: { mode: { const: "inline" } }, required: ["mode"] },
      ],
    },
    data: { mode: "other" },
    context: { keyword: "oneOf", fields: [""], violationCount: 1 },
    message: "The arguments must match exactly one of the allowed forms.",
    recovery: "Pass arguments of the expected form.",
  },
  {
    label: "a root oneOf with one branch without required gives no branch list",
    schema: { type: "object", oneOf: [{ required: ["glb_path"] }, { minProperties: 2 }] },
    data: { a: 1 },
    context: { keyword: "oneOf", fields: [""], violationCount: 1 },
    message: "The arguments must match exactly one of the allowed forms.",
    recovery: "Pass arguments of the expected form.",
  },
  {
    label: "several violations: the first one leads, fields keep ajv order",
    schema: {
      type: "object",
      properties: {
        width: { type: "integer", maximum: 3840 },
        height: { type: "integer", minimum: 16 },
      },
      required: ["glb_path"],
    },
    data: { width: 5000, height: 1 },
    context: {
      field: "/glb_path",
      keyword: "required",
      fields: ["/glb_path", "/width", "/height"],
      violationCount: 3,
    },
    message: "Argument /glb_path is required.",
    recovery: "Add the required argument /glb_path.",
  },
];

Deno.test("invalidInputError builds INVALID_INPUT with the README templates, one case per keyword", () => {
  for (const testCase of INVALID_INPUT_CASES) {
    const error = invalidInputError(issuesOf(testCase.schema, testCase.data));
    assertInstanceOf(error, ToolError, testCase.label);
    assertEquals(error.code, "INVALID_INPUT", testCase.label);
    assertEquals(error.context, testCase.context, testCase.label);
    assertEquals(
      JSON.stringify(Object.keys(error.context)),
      JSON.stringify(Object.keys(testCase.context)),
      `${testCase.label}: key order`,
    );
    assertEquals(error.message, testCase.message, testCase.label);
    assertEquals(error.recovery, testCase.recovery, testCase.label);
    assertEquals([error.retryable, error.effects], [false, "none"], testCase.label);
    assertEquals(
      RESERVED_TOOL_ERRORS.INVALID_INPUT.recovery(error.context),
      error.recovery,
      `${testCase.label}: the reserved spec gives the same recovery`,
    );
    assert(readToolError(toolErrorResult("tool", error)) !== undefined, testCase.label);
  }
});

Deno.test("invalidInputError never puts a long string value in the payload", () => {
  const issues = issuesOf(
    { type: "object", properties: { glb_base64: { type: "string", maxLength: 16 } } },
    { glb_base64: "A".repeat(100_000) },
  );
  const text = JSON.stringify(toolErrorResult("render_still", invalidInputError(issues)));
  assertFalse(text.includes("A".repeat(17)));
});

Deno.test("invalidInputError clips a long pointer in the message and keeps it in context", () => {
  const name = "p".repeat(200);
  const error = invalidInputError([{
    instancePath: "",
    schemaPath: "#/required",
    keyword: "required",
    params: { missingProperty: name },
  }]);
  assertEquals(error.context.field, `/${name}`);
  assertEquals(error.message, `Argument ${clipValue(`/${name}`)} is required.`);
});

Deno.test("invalidInputError reads hand-built issues without verbose data", () => {
  const error = invalidInputError([{
    instancePath: "/width",
    schemaPath: "#/properties/width/maximum",
    keyword: "maximum",
    params: { comparison: "<=", limit: 3840 },
  }]);
  assertEquals(error.context, {
    field: "/width",
    keyword: "maximum",
    limit: 3840,
    fields: ["/width"],
    violationCount: 1,
  });
});

Deno.test("invalidInputError: a root oneOf without required branches lists the root", () => {
  const error = invalidInputError(issuesOf(
    { type: "object", oneOf: [{ minProperties: 2 }, { maxProperties: 0 }] },
    { a: 1 },
  ));
  assertEquals(error.context, { keyword: "oneOf", fields: [""], violationCount: 1 });
  assertEquals(error.message, "The arguments must match exactly one of the allowed forms.");
  assertEquals(error.recovery, "Pass arguments of the expected form.");
});

Deno.test("invalidInputError gives the same fields order on 100 repetitions", () => {
  const schema = {
    type: "object",
    properties: {
      width: { type: "integer", maximum: 3840 },
      height: { type: "integer", minimum: 16 },
      backdrop: { enum: ["dark-studio", "white"] },
    },
    additionalProperties: false,
    oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
  };
  const data = { width: 5000, height: 1, backdrop: "x", extra: true };
  const first = JSON.stringify(toolErrorResult("tool", invalidInputError(issuesOf(schema, data))));
  for (let index = 0; index < 100; index++) {
    const again = JSON.stringify(
      toolErrorResult("tool", invalidInputError(issuesOf(schema, { ...data }))),
    );
    assertStrictEquals(again, first);
  }
  // The root oneOf leads, so fields lists its branches (rule 4); the count keeps the rest.
  const payload = JSON.parse(first).structuredContent.error;
  assertEquals(payload.context.fields, ["/glb_path", "/glb_base64"]);
  assertEquals(payload.context.violationCount, 5);
});

Deno.test("invalidInputError refuses an empty or malformed issue list", () => {
  expectFault(() => invalidInputError([]), "TOOL_ERROR_ARGUMENT_INVALID");
  expectFault(
    () => invalidInputError(null as unknown as SchemaIssue[]),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
  const error = expectFault(
    () =>
      invalidInputError([
        { instancePath: "", schemaPath: "#", params: {} } as unknown as SchemaIssue,
      ]),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
  assertEquals(error.context.field, "/issues/0/keyword");
  // An ajv 6 error has dataPath, not instancePath: the recovery names the ajv 8 keys.
  const ajv6 = expectFault(
    () =>
      invalidInputError([
        { dataPath: ".width", schemaPath: "#/properties/width/maximum", keyword: "maximum" },
      ] as unknown as SchemaIssue[]),
    "TOOL_ERROR_ARGUMENT_INVALID",
  );
  assertEquals(ajv6.context.field, "/issues/0/instancePath");
  assertEquals(
    ajv6.recovery,
    "Pass ajv 8 error objects, which have instancePath, schemaPath, keyword and params.",
  );
});

// ---------------------------------------------------------------------------------------------
// JSON Schema fragments
// ---------------------------------------------------------------------------------------------

Deno.test("the canonical structured content is readable and equals invalidInputError output", () => {
  const read = readToolError({
    isError: true,
    content: [{ type: "text", text: "x" }],
    structuredContent: CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT,
  });
  assertEquals(read, CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT.error);
  const issues = issuesOf(
    { type: "object", properties: { width: { type: "integer", maximum: 3840 } } },
    { width: 99999 },
  );
  assertEquals(
    toolErrorPayload(CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT.error.tool, invalidInputError(issues)),
    CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT.error,
  );
});

const STRICT_SUCCESS_SCHEMA = {
  type: "object",
  required: ["print_time_s", "warnings"],
  properties: {
    print_time_s: { type: "number" },
    warnings: { type: "array", items: TOOL_WARNING_JSON_SCHEMA },
  },
  additionalProperties: false,
};

Deno.test("the JSON Schema fragments compile in ajv strict mode, with no warning by default", () => {
  const schemas: Record<string, unknown> = {
    envelope: TOOL_ERROR_ENVELOPE_JSON_SCHEMA,
    warning: TOOL_WARNING_JSON_SCHEMA,
    status: ANALYSIS_STATUS_JSON_SCHEMA,
    wrapped: withToolErrorEnvelope(STRICT_SUCCESS_SCHEMA),
  };
  for (const [label, schema] of Object.entries(schemas)) {
    new Ajv({ strict: true }).compile(schema);
    assertEquals(defaultModeWarnings(schema), [], label);
  }
});

Deno.test("withToolErrorEnvelope accepts a success and the canonical error, rejects a mix", () => {
  const wrapped = withToolErrorEnvelope(STRICT_SUCCESS_SCHEMA);
  assertEquals(wrapped, {
    type: "object",
    anyOf: [STRICT_SUCCESS_SCHEMA, TOOL_ERROR_ENVELOPE_JSON_SCHEMA],
  });
  assertStrictEquals((wrapped.anyOf as unknown[])[0], STRICT_SUCCESS_SCHEMA);
  assertFalse(Object.isFrozen(STRICT_SUCCESS_SCHEMA));
  const validate = strictAjv.compile(wrapped);
  const success = { print_time_s: 1190, warnings: [] };
  assert(validate(success));
  assert(validate(CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT));
  assertFalse(validate({ ...success, ...CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT }));
  assertFalse(validate({ error: { code: "SLICER_TIMEOUT", message: "legacy" } }));
  expectFault(() => withToolErrorEnvelope(null as never), "TOOL_ERROR_ARGUMENT_INVALID");
});

Deno.test("withToolErrorEnvelope returns a new mutable object for each call", () => {
  const wrapped = withToolErrorEnvelope(STRICT_SUCCESS_SCHEMA);
  assertFalse(Object.isFrozen(wrapped));
  assertFalse(Object.isFrozen(wrapped.anyOf));
  wrapped.$schema = "https://json-schema.org/draft/2020-12/schema";
  assertNotStrictEquals(withToolErrorEnvelope(STRICT_SUCCESS_SCHEMA), wrapped);
  assertFalse("$schema" in withToolErrorEnvelope(STRICT_SUCCESS_SCHEMA));
  new Ajv({ strict: true }).compile(wrapped);
});

Deno.test("withToolErrorEnvelope keeps $defs and definitions references resolvable", () => {
  for (const key of ["$defs", "definitions"]) {
    const shared = { size: { type: "number", minimum: 0 } };
    const outputSchema = {
      type: "object",
      [key]: shared,
      required: ["width"],
      properties: { width: { $ref: `#/${key}/size` }, height: { $ref: `#/${key}/size` } },
      additionalProperties: false,
    };
    const wrapped = withToolErrorEnvelope(outputSchema);
    assertStrictEquals(wrapped[key], shared, key);
    const success = wrapped.anyOf as Record<string, unknown>[];
    assertFalse(key in success[0], key);
    assertStrictEquals(success[0].properties, outputSchema.properties);
    assertStrictEquals(outputSchema[key], shared, "the input is not changed");
    const validate = new Ajv({ strict: true }).compile(wrapped);
    assert(validate({ width: 10, height: 2 }), key);
    assertFalse(validate({ width: -1 }), key);
    assert(validate(CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT), key);
  }
});

Deno.test("withToolErrorEnvelope leaves a schema with its own $id unchanged", () => {
  const outputSchema = {
    $id: "urn:example:render-output",
    type: "object",
    $defs: { n: { type: "number" } },
    properties: { a: { $ref: "#/$defs/n" }, b: { $ref: "#/properties/a" } },
  };
  const wrapped = withToolErrorEnvelope(outputSchema);
  assertStrictEquals((wrapped.anyOf as unknown[])[0], outputSchema);
  assertFalse("$defs" in wrapped);
  const validate = new Ajv({ strict: true }).compile(wrapped);
  assert(validate({ a: 1, b: 2 }));
  assertFalse(validate({ b: "x" }));
});

Deno.test("withToolErrorEnvelope refuses a reference that the wrapper would break", () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [
      { type: "object", properties: { a: { type: "number" }, b: { $ref: "#/properties/a" } } },
      "/outputSchema/properties/b/$ref",
      "#/properties/a",
    ],
    [
      { type: "object", properties: { child: { $ref: "#" } } },
      "/outputSchema/properties/child/$ref",
      "#",
    ],
    [
      { type: "object", prefixItems: [{ anyOf: [{ $ref: "#/prefixItems/1" }] }] },
      "/outputSchema/prefixItems/0/anyOf/0/$ref",
      "#/prefixItems/1",
    ],
  ];
  for (const [outputSchema, field, observed] of cases) {
    const error = expectFault(
      () => withToolErrorEnvelope(outputSchema),
      "TOOL_ERROR_ARGUMENT_INVALID",
    );
    assertEquals(error.context, {
      field,
      reason: "root_pointer_ref",
      observed,
      expected: "#/$defs/<name>",
    });
  }
  // A $ref inside a value (const, enum, default, examples) is data, not a reference.
  withToolErrorEnvelope({
    type: "object",
    properties: { a: { const: { $ref: "#/x" }, default: { $ref: "#" } } },
  });
  // A sub-schema with its own $id resolves its references against itself.
  withToolErrorEnvelope({
    type: "object",
    properties: { a: { $id: "urn:example:a", properties: { b: { $ref: "#/properties/c" } } } },
  });
  const cyclic: Record<string, unknown> = { type: "object" };
  cyclic.properties = { self: cyclic };
  withToolErrorEnvelope(cyclic);
});

Deno.test("the envelope schema rejects what the bounds forbid, like the reader", () => {
  const validate = strictAjv.compile(TOOL_ERROR_ENVELOPE_JSON_SCHEMA);
  const valid = CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT.error;
  assert(validate({ error: { ...valid, futureField: 1 } }), "unknown payload keys stay open");
  const facts = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));
  for (
    const context of [facts(15), { ...facts(15), truncated: ["k0"] }, {
      reason: "at_capacity",
      observed: true,
      allowed: ["a"],
    }]
  ) {
    assert(validate({ error: { ...valid, context } }), JSON.stringify(context));
    assert(readToolError(resultWith({ ...valid, context })) !== undefined);
  }
  const rejected: [string, Record<string, unknown>][] = [
    ["lowercase code", { ...valid, code: "invalid_input" }],
    ["schema version 2", { ...valid, schemaVersion: "mcpview.tool-error/2" }],
    ["effects", { ...valid, effects: "maybe" }],
    ["message over 300", { ...valid, message: "m".repeat(301) }],
    ["nested context", { ...valid, context: { a: { b: 1 } } }],
    ["null context value", { ...valid, context: { a: null } }],
    ["16 facts without truncated", { ...valid, context: facts(16) }],
    ["17 context keys", { ...valid, context: facts(17) }],
    ["snake_case key", { ...valid, context: { exit_code: 1 } }],
    ["array of numbers", { ...valid, context: { a: [1] } }],
    ["string over 1024", { ...valid, context: { a: "s".repeat(1025) } }],
    ["array over 32", { ...valid, context: { a: Array(33).fill("x") } }],
    ["field of the wrong type", { ...valid, context: { field: 1 } }],
    ["limit of the wrong type", { ...valid, context: { limit: "3840" } }],
    ["observed array", { ...valid, context: { observed: ["x"] } }],
    ["allowed string", { ...valid, context: { allowed: "x" } }],
    ["reason not snake_case", { ...valid, context: { reason: "Not Snake" } }],
    ["empty truncated", { ...valid, context: { a: "x", truncated: [] } }],
    ["truncated twice", { ...valid, context: { a: "x", truncated: ["a", "a"] } }],
  ];
  for (const [label, payload] of rejected) {
    assertFalse(validate({ error: payload }), label);
    assertEquals(readToolError(resultWith(payload)), undefined, label);
  }
  assertFalse(validate({ ...CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT, extra: 1 }));
});

Deno.test("the warning and analysis status schemas agree with the readers", () => {
  const warning = strictAjv.compile(TOOL_WARNING_JSON_SCHEMA);
  for (const value of PARTIAL_WARNINGS) assert(warning(value));
  assertFalse(warning({ ...PARTIAL_WARNINGS[0], code: "lower" }));
  assertFalse(warning({ ...PARTIAL_WARNINGS[0], context: { limit: "x" } }));
  const status = strictAjv.compile(ANALYSIS_STATUS_JSON_SCHEMA);
  assert(status(SKIPPED_STATUS_EXAMPLE));
  assert(status({ status: "partial", warnings: PARTIAL_WARNINGS }));
  assert(status({ status: "complete", warnings: [] }));
  assertFalse(status({ status: "complete", warnings: [PARTIAL_WARNINGS[0]] }));
  assertFalse(status({ status: "skipped", warnings: [] }));
  assertFalse(status({ status: "skipped", warnings: PARTIAL_WARNINGS }));
  assertFalse(status({ status: "partial", warnings: [] }));
  assertFalse(status({ status: "failed", warnings: [] }));
});

// ---------------------------------------------------------------------------------------------
// Contract errors, determinism and bundle safety
// ---------------------------------------------------------------------------------------------

Deno.test("every contract error code is produced, with the WidgetLayoutError shape", () => {
  const producers: Record<ToolErrorContractErrorCode, () => unknown> = {
    TOOL_ERROR_FIELD_INVALID: () => new ToolError(fields({ message: "" })),
    TOOL_ERROR_CODE_INVALID: () => new ToolError(fields({ code: "lower" })),
    TOOL_ERROR_CONTEXT_INVALID: () =>
      new ToolError(fields({ context: { a: null } as unknown as ToolErrorContext })),
    TOOL_ERROR_CONTEXT_TOO_MANY_KEYS: () =>
      new ToolError(fields({
        context: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, i])),
      })),
    TOOL_ERROR_CODE_UNKNOWN: () => RENDER_ERRORS.create("NOPE" as "CANCELLED", "M.", {}),
    TOOL_ERROR_CODE_DUPLICATE: () => defineToolWarningCatalog(["A_WARN", "A_WARN"]),
    TOOL_ERROR_RESERVED_REDEFINED: () =>
      defineToolErrorCatalog({ BUSY: { ...RESERVED_TOOL_ERRORS.BUSY } }),
    TOOL_ERROR_SPEC_INVALID: () => defineToolErrorCatalog({ X_FAILED: null as never }),
    TOOL_ERROR_ARGUMENT_INVALID: () => clipValue("x", 0),
  };
  assertEquals(Object.keys(producers), [...TOOL_ERROR_CONTRACT_ERROR_CODES]);
  for (const [code, produce] of Object.entries(producers)) {
    const error = expectFault(produce, code as ToolErrorContractErrorCode);
    assertInstanceOf(error, TypeError);
    assertEquals(error.name, "ToolErrorContractError");
    assert(TOOL_CODE_PATTERN.test(error.code));
    assert(isDeepFrozen(error.context), code);
    assert(error.recovery.length > 0, code);
    assert(error.message.startsWith(`${code}: `), code);
    assert(error.message.endsWith(` Recovery: ${error.recovery}`), code);
    assertEquals(error.toJSON(), {
      name: "ToolErrorContractError",
      code: error.code,
      message: error.message,
      context: error.context,
      recovery: error.recovery,
    });
    if (typeof error.context.reason === "string") {
      assert(/^[a-z][a-z0-9_]*$/.test(error.context.reason), `${code} reason is snake_case`);
    }
  }
});

Deno.test("the same fault twice gives byte-identical results", () => {
  const build = () =>
    JSON.stringify(toolErrorResult(
      "render_still",
      RENDER_ERRORS.create("OUTPUT_WRITE_FAILED", "The PNG was not written.", {
        path: "/out/" + "a".repeat(3000) + ".png",
        osCode: "ENOSPC",
        parts: Array.from({ length: 50 }, (_, i) => `Part_${i}`),
      }),
    ));
  assertStrictEquals(build(), build());
});

Deno.test("the module is safe for view bundles: no import, no DOM, no SDK, no clock", async () => {
  const source = await Deno.readTextFile(MODULE_PATH);
  for (
    const forbidden of [
      "@modelcontextprotocol/ext-apps",
      "@modelcontextprotocol/sdk",
      "window.",
      "document.",
      "npm:",
      "jsr:",
    ]
  ) {
    assertFalse(source.includes(forbidden), forbidden);
  }
  for (
    const pattern of [
      /^\s*import\s/m,
      /\bimport\(/,
      /^\s*export\s[^;]*\sfrom\s/m,
      /\bDate\b/,
      /\bMath\.random\b/,
      /\bIntl\b/,
      /\btoLocale\w*\(/,
      /\blocaleCompare\b/,
      /\bperformance\./,
      /\bcrypto\./,
      /\bDeno\./,
      /\bprocess\./,
      // Object.hasOwn makes dnt add a global polyfill to the npm entry point.
      /\bObject\.hasOwn\b/,
      // The published JSDoc refers to the README, not to working documents.
      /CONTRAT/,
    ]
  ) {
    assertFalse(pattern.test(source), String(pattern));
  }
});
