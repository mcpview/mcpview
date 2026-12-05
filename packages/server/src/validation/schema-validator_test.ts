/**
 * Unit tests for SchemaValidator
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  isToolError,
  RESERVED_TOOL_ERRORS,
  type ToolError,
  toolErrorPayload,
  toolErrorResult,
} from "@mcpview/contracts";
import { SchemaValidator } from "./schema-validator.ts";

/** Run `fn` and return the error it throws, which must be a ToolError. */
function thrownToolError(fn: () => void): ToolError {
  const error = assertThrows(fn);
  assert(isToolError(error), `expected a ToolError, got ${String(error)}`);
  return error;
}

Deno.test("SchemaValidator - validates correct arguments", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      count: { type: "number" },
      name: { type: "string" },
    },
    required: ["count"],
  });

  const result = validator.validate("test_tool", { count: 5, name: "test" });

  assertEquals(result.valid, true);
  assertEquals(result.errors.length, 0);
});

Deno.test("SchemaValidator - detects missing required property", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      count: { type: "number" },
    },
    required: ["count"],
  });

  const result = validator.validate("test_tool", {});

  assertEquals(result.valid, false);
  assertEquals(result.errors.length, 1);
  assertEquals(result.errors[0].message, "Missing required property: count");
});

Deno.test("SchemaValidator - detects wrong type", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      count: { type: "number" },
    },
  });

  const result = validator.validate("test_tool", { count: "not a number" });

  assertEquals(result.valid, false);
  assertEquals(result.errors.length, 1);
  assertEquals(result.errors[0].path, "/count");
  assertEquals(result.errors[0].expected, "number");
});

Deno.test("SchemaValidator - validates enum values", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "inactive", "pending"] },
    },
  });

  // Valid enum value
  const r1 = validator.validate("test_tool", { status: "active" });
  assertEquals(r1.valid, true);

  // Invalid enum value
  const r2 = validator.validate("test_tool", { status: "unknown" });
  assertEquals(r2.valid, false);
  assertEquals(r2.errors[0].message.includes("must be one of"), true);
});

Deno.test("SchemaValidator - validateOrThrow throws INVALID_INPUT on invalid", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      count: { type: "number" },
    },
    required: ["count"],
  });

  // Should not throw for valid args
  validator.validateOrThrow("test_tool", { count: 5 });

  const error = thrownToolError(() =>
    validator.validateOrThrow("test_tool", {})
  );
  assertEquals(error.code, "INVALID_INPUT");
  assertEquals(error.message, "Argument /count is required.");
  assertEquals(error.recovery, "Add the required argument /count.");
  assertEquals(error.retryable, false);
  assertEquals(error.effects, "none");
});

Deno.test("SchemaValidator - passes through unknown tools", () => {
  const validator = new SchemaValidator();

  // No schema registered for this tool
  const result = validator.validate("unknown_tool", { anything: "goes" });

  assertEquals(result.valid, true);
  assertEquals(result.errors.length, 0);
});

Deno.test("SchemaValidator - hasSchema and removeSchema", () => {
  const validator = new SchemaValidator();

  assertEquals(validator.hasSchema("test_tool"), false);

  validator.addSchema("test_tool", { type: "object" });
  assertEquals(validator.hasSchema("test_tool"), true);
  assertEquals(validator.count, 1);

  validator.removeSchema("test_tool");
  assertEquals(validator.hasSchema("test_tool"), false);
  assertEquals(validator.count, 0);
});

Deno.test("SchemaValidator - compiled snapshot survives replacement and removal", () => {
  const validator = new SchemaValidator();
  const original = validator.addSchema("live_tool", {
    type: "object",
    properties: { safe: { type: "string" } },
    additionalProperties: false,
  });

  validator.addSchema("live_tool", { type: "object" });
  assertEquals(
    validator.validate("live_tool", { privileged: true }).valid,
    true,
  );
  assertEquals(original.validate({ privileged: true }).valid, false);

  validator.removeSchema("live_tool");
  assertEquals(original.validate({ privileged: true }).valid, false);
  const error = thrownToolError(() =>
    original.validateOrThrow("live_tool", { privileged: true })
  );
  assertEquals(error.code, "INVALID_INPUT");
  assertEquals(error.context.field, "/privileged");
  assertEquals(error.context.keyword, "additionalProperties");
});

Deno.test("SchemaValidator - clear removes all schemas", () => {
  const validator = new SchemaValidator();

  validator.addSchema("tool1", { type: "object" });
  validator.addSchema("tool2", { type: "object" });
  validator.addSchema("tool3", { type: "object" });

  assertEquals(validator.count, 3);

  validator.clear();

  assertEquals(validator.count, 0);
});

Deno.test("SchemaValidator - reports all errors when multiple issues", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      count: { type: "number" },
      name: { type: "string" },
    },
    required: ["count", "name"],
  });

  const result = validator.validate("test_tool", {});

  assertEquals(result.valid, false);
  assertEquals(result.errors.length, 2); // Both required fields missing
});

Deno.test("SchemaValidator - validates nested objects", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      config: {
        type: "object",
        properties: {
          timeout: { type: "number" },
        },
        required: ["timeout"],
      },
    },
    required: ["config"],
  });

  // Valid nested object
  const r1 = validator.validate("test_tool", { config: { timeout: 5000 } });
  assertEquals(r1.valid, true);

  // Missing nested required
  const r2 = validator.validate("test_tool", { config: {} });
  assertEquals(r2.valid, false);
});

Deno.test("SchemaValidator - validates arrays", () => {
  const validator = new SchemaValidator();

  validator.addSchema("test_tool", {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "string" },
      },
    },
  });

  // Valid array
  const r1 = validator.validate("test_tool", { items: ["a", "b", "c"] });
  assertEquals(r1.valid, true);

  // Invalid array item type
  const r2 = validator.validate("test_tool", { items: ["a", 123, "c"] });
  assertEquals(r2.valid, false);
});

Deno.test("SchemaValidator - collection bounds report a message and a structured expected", () => {
  // These keywords were always enforced — ajv validates the whole schema. What
  // was missing is the formatted output: they fell through to `default` and
  // surfaced ajv's bare prose with no `expected`, unlike every other keyword.
  // A caller building a recovery hint reads `expected`, not the sentence.
  const validator = new SchemaValidator();

  validator.addSchema("bounded", {
    type: "object",
    properties: {
      tags: {
        type: "array",
        items: { type: "string" },
        minItems: 2,
        maxItems: 4,
      },
    },
  });

  const tooFew = validator.validate("bounded", { tags: ["a"] });
  assertEquals(tooFew.valid, false);
  assertEquals(
    tooFew.errors[0].message,
    "Property /tags must have at least 2 items",
  );
  assertEquals(tooFew.errors[0].expected, "items >= 2");
  assertEquals(tooFew.errors[0].path, "/tags");

  const tooMany = validator.validate("bounded", {
    tags: ["a", "b", "c", "d", "e"],
  });
  assertEquals(tooMany.valid, false);
  assertEquals(
    tooMany.errors[0].message,
    "Property /tags must have at most 4 items",
  );
  assertEquals(tooMany.errors[0].expected, "items <= 4");

  // The boundaries themselves are inside the contract.
  assertEquals(validator.validate("bounded", { tags: ["a", "b"] }).valid, true);
  assertEquals(
    validator.validate("bounded", { tags: ["a", "b", "c", "d"] }).valid,
    true,
  );
});

Deno.test("SchemaValidator - a bound of one reads as singular", () => {
  // `minItems: 1` is an ordinary schema, and "must have at least 1 items" reads
  // as a defect in the server rather than a problem with the caller's input.
  const validator = new SchemaValidator();

  validator.addSchema("single", {
    type: "object",
    properties: {
      tags: { type: "array", items: { type: "string" }, minItems: 1 },
      one: { type: "array", items: { type: "string" }, maxItems: 1 },
      opts: { type: "object", minProperties: 1 },
    },
  });

  assertEquals(
    validator.validate("single", { tags: [] }).errors[0].message,
    "Property /tags must have at least 1 item",
  );
  assertEquals(
    validator.validate("single", { one: ["a", "b"] }).errors[0].message,
    "Property /one must have at most 1 item",
  );
  assertEquals(
    validator.validate("single", { opts: {} }).errors[0].message,
    "Property /opts must have at least 1 property",
  );

  // …and plurals still agree above one.
  assertEquals(
    validator.validate("single", { one: ["a", "b"] }).errors[0].expected,
    "items <= 1",
  );
});

Deno.test("SchemaValidator - uniqueItems names the items, not the indices", () => {
  // ajv reports two zero-based indices, in either order depending on how it
  // optimised the scan. What is equal is the items AT those indices — saying
  // "positions 2 and 0 are equal" states something false about the positions.
  const validator = new SchemaValidator();

  validator.addSchema("uniq", {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "string" }, uniqueItems: true },
    },
  });

  const dupes = validator.validate("uniq", { ids: ["x", "y", "x"] });
  assertEquals(dupes.valid, false);

  const msg = dupes.errors[0].message;
  assertEquals(
    msg.includes("items at indices"),
    true,
    `should attribute equality to the items, got: ${msg}`,
  );
  // The duplicate pair here is index 0 and index 2, in whichever order ajv
  // reports them — both must appear.
  assertEquals(msg.includes("0"), true);
  assertEquals(msg.includes("2"), true);
});

Deno.test("SchemaValidator - uniqueItems and object-size bounds are reported too", () => {
  const validator = new SchemaValidator();

  validator.addSchema("misc", {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "string" }, uniqueItems: true },
      opts: { type: "object", minProperties: 1, maxProperties: 2 },
    },
  });

  const dupes = validator.validate("misc", { ids: ["x", "x"] });
  assertEquals(dupes.valid, false);
  assertEquals(dupes.errors[0].expected, "unique items");

  const empty = validator.validate("misc", { opts: {} });
  assertEquals(empty.valid, false);
  assertEquals(empty.errors[0].expected, "properties >= 1");

  const crowded = validator.validate("misc", { opts: { a: 1, b: 2, c: 3 } });
  assertEquals(crowded.valid, false);
  assertEquals(crowded.errors[0].expected, "properties <= 2");
});

// ── JSON Schema 2020-12 (spec 2026-07-28, SEP-2106) ─────────────────────────
//
// These assert on the draft, not on a feature. Against ajv's default export —
// draft-07 — every one of them passed as `valid: true`: the keyword was
// unknown, `strict: false` swallowed it, and the constraint silently never ran.
// A validator that accepts what it was told to reject is worse than none,
// because callers stop checking themselves. These fail loudly if the import
// ever falls back to the draft-07 build.

Deno.test("SchemaValidator - 2020-12 prefixItems constrains tuple positions", () => {
  const validator = new SchemaValidator();

  validator.addSchema("tuple", {
    type: "object",
    properties: {
      pair: {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "number" }],
      },
    },
  });

  assertEquals(validator.validate("tuple", { pair: ["a", 1] }).valid, true);

  const swapped = validator.validate("tuple", { pair: [1, "a"] });
  assertEquals(swapped.valid, false);
  assertEquals(swapped.errors[0].path, "/pair/0");
  assertEquals(swapped.errors[0].expected, "string");
});

Deno.test("SchemaValidator - 2020-12 unevaluatedProperties seals an object", () => {
  const validator = new SchemaValidator();

  validator.addSchema("sealed", {
    type: "object",
    properties: { a: { type: "string" } },
    unevaluatedProperties: false,
  });

  assertEquals(validator.validate("sealed", { a: "x" }).valid, true);
  assertEquals(
    validator.validate("sealed", { a: "x", smuggled: "in" }).valid,
    false,
  );
});

Deno.test("SchemaValidator - 2020-12 unevaluatedItems bounds an array", () => {
  const validator = new SchemaValidator();

  validator.addSchema("bounded_items", {
    type: "object",
    properties: {
      only_two: {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "string" }],
        unevaluatedItems: false,
      },
    },
  });

  assertEquals(
    validator.validate("bounded_items", { only_two: ["a", "b"] }).valid,
    true,
  );
  assertEquals(
    validator.validate("bounded_items", { only_two: ["a", "b", "c"] }).valid,
    false,
  );
});

Deno.test("SchemaValidator - the draft-07 keywords shared with 2020-12 still validate", () => {
  // Scoped to the shared subset on purpose — this does NOT claim draft-07
  // compatibility in general. `items` as a single subschema means the same
  // thing in both drafts, and that is the spelling in use across this repo.
  // The tuple form is the one that changed; see the test below.
  const validator = new SchemaValidator();

  validator.addSchema("legacy", {
    type: "object",
    properties: {
      tags: { type: "array", items: { type: "string" }, minItems: 1 },
      code: { type: "string", pattern: "^[a-z]+$" },
    },
    required: ["code"],
    additionalProperties: false,
  });

  assertEquals(
    validator.validate("legacy", { code: "abc", tags: ["x"] }).valid,
    true,
  );
  assertEquals(validator.validate("legacy", { code: "ABC" }).valid, false);
  assertEquals(validator.validate("legacy", { tags: ["x"] }).valid, false);
  assertEquals(
    validator.validate("legacy", { code: "abc", extra: 1 }).valid,
    false,
  );
});

Deno.test("SchemaValidator - a draft-07 tuple schema is rejected at registration", () => {
  // The sharp edge of the 2020-12 move, pinned so nobody has to rediscover it
  // from a bug report. `items: [...]` was the draft-07 tuple form; 2020-12
  // replaced it with `prefixItems` and requires `items` to be a single
  // subschema.
  //
  // The failure is louder than "the constraint stops applying": ajv rejects the
  // schema at compile time, so `addSchema` throws and the tool never
  // registers. That is the right failure — a tool whose declared boundary
  // cannot be enforced should not come up pretending it can — but it is a
  // breaking change for any consumer shipping a tuple, and it surfaces at
  // startup rather than on the first call.
  const validator = new SchemaValidator();

  assertThrows(
    () =>
      validator.addSchema("legacy_tuple", {
        type: "object",
        properties: {
          pair: {
            type: "array",
            items: [{ type: "string" }, { type: "number" }],
          },
        },
      }),
    Error,
    "schema is invalid",
  );
});

// ── INVALID_INPUT (contract mcpview.tool-error/1) ───────────────────────────
//
// validateOrThrow builds the error with invalidInputError from
// @mcpview/contracts, so the message, recovery and context follow the
// INVALID_INPUT templates of the contracts README. One case per JSON Schema
// keyword used by tool input schemas.

interface InvalidInputCase {
  readonly keyword: string;
  readonly schema: Record<string, unknown>;
  readonly args: Record<string, unknown>;
  readonly message: string;
  readonly recovery: string;
  readonly context: Record<string, unknown>;
}

const INVALID_INPUT_CASES: readonly InvalidInputCase[] = [
  {
    keyword: "maximum",
    schema: { properties: { width: { type: "integer", maximum: 3840 } } },
    args: { width: 99999 },
    message: "Argument /width must be <= 3840.",
    recovery: "Set /width to a value <= 3840 and call again.",
    context: {
      field: "/width",
      keyword: "maximum",
      limit: 3840,
      observed: 99999,
      fields: ["/width"],
      violationCount: 1,
    },
  },
  {
    keyword: "exclusiveMaximum",
    schema: { properties: { ratio: { type: "number", exclusiveMaximum: 1 } } },
    args: { ratio: 1 },
    message: "Argument /ratio must be < 1.",
    recovery: "Set /ratio to a value < 1 and call again.",
    context: {
      field: "/ratio",
      keyword: "exclusiveMaximum",
      limit: 1,
      observed: 1,
      fields: ["/ratio"],
      violationCount: 1,
    },
  },
  {
    keyword: "minimum",
    schema: { properties: { fps: { type: "integer", minimum: 1 } } },
    args: { fps: 0 },
    message: "Argument /fps must be >= 1.",
    recovery: "Set /fps to a value >= 1 and call again.",
    context: {
      field: "/fps",
      keyword: "minimum",
      limit: 1,
      observed: 0,
      fields: ["/fps"],
      violationCount: 1,
    },
  },
  {
    keyword: "exclusiveMinimum",
    schema: { properties: { scale: { type: "number", exclusiveMinimum: 0 } } },
    args: { scale: 0 },
    message: "Argument /scale must be > 0.",
    recovery: "Set /scale to a value > 0 and call again.",
    context: {
      field: "/scale",
      keyword: "exclusiveMinimum",
      limit: 0,
      observed: 0,
      fields: ["/scale"],
      violationCount: 1,
    },
  },
  {
    keyword: "required (nested)",
    schema: {
      properties: {
        materials: {
          type: "object",
          properties: { x: { type: "string" } },
          required: ["x"],
        },
      },
    },
    args: { materials: {} },
    message: "Argument /materials/x is required.",
    recovery: "Add the required argument /materials/x.",
    context: {
      field: "/materials/x",
      keyword: "required",
      fields: ["/materials/x"],
      violationCount: 1,
    },
  },
  {
    keyword: "required (escaped name)",
    schema: {
      properties: { "a/b~c": { type: "string" } },
      required: ["a/b~c"],
    },
    args: {},
    message: "Argument /a~1b~0c is required.",
    recovery: "Add the required argument /a~1b~0c.",
    context: {
      field: "/a~1b~0c",
      keyword: "required",
      fields: ["/a~1b~0c"],
      violationCount: 1,
    },
  },
  {
    keyword: "additionalProperties",
    schema: {
      properties: { safe: { type: "string" } },
      additionalProperties: false,
    },
    args: { safe: "ok", privileged: true },
    message: "Argument /privileged is not accepted.",
    recovery: "Remove the unknown argument /privileged.",
    context: {
      field: "/privileged",
      keyword: "additionalProperties",
      fields: ["/privileged"],
      violationCount: 1,
    },
  },
  {
    keyword: "type",
    schema: { properties: { count: { type: "number" } } },
    args: { count: "seven" },
    message: "Argument /count must be number.",
    recovery: "Pass a value of the expected form in /count.",
    context: {
      field: "/count",
      keyword: "type",
      expected: "number",
      observed: "seven",
      fields: ["/count"],
      violationCount: 1,
    },
  },
  {
    keyword: "const",
    schema: { properties: { mode: { const: "fast" } } },
    args: { mode: "slow" },
    message: 'Argument /mode must be "fast".',
    recovery: "Pass a value of the expected form in /mode.",
    context: {
      field: "/mode",
      keyword: "const",
      expected: "fast",
      observed: "slow",
      fields: ["/mode"],
      violationCount: 1,
    },
  },
  {
    keyword: "enum",
    schema: { properties: { kind: { type: "string", enum: ["png", "jpeg"] } } },
    args: { kind: "gif" },
    message: "Argument /kind must be one of the allowed values.",
    recovery: "Pass a value of the expected form in /kind.",
    context: {
      field: "/kind",
      keyword: "enum",
      allowed: ["png", "jpeg"],
      observed: "gif",
      fields: ["/kind"],
      violationCount: 1,
    },
  },
  {
    keyword: "pattern",
    schema: { properties: { code: { type: "string", pattern: "^[a-z]+$" } } },
    args: { code: "ABC" },
    message: "Argument /code must match the pattern ^[a-z]+$.",
    recovery: "Pass a value of the expected form in /code.",
    context: {
      field: "/code",
      keyword: "pattern",
      expected: "^[a-z]+$",
      observed: "ABC",
      fields: ["/code"],
      violationCount: 1,
    },
  },
  {
    keyword: "minLength",
    schema: { properties: { name: { type: "string", minLength: 3 } } },
    args: { name: "ab" },
    message: "Argument /name must have at least 3 chars.",
    recovery: "Lengthen /name to at least 3 chars.",
    context: {
      field: "/name",
      keyword: "minLength",
      limit: 3,
      unit: "chars",
      observed: 2,
      fields: ["/name"],
      violationCount: 1,
    },
  },
  {
    keyword: "maxLength",
    schema: { properties: { glb_base64: { type: "string", maxLength: 8 } } },
    args: { glb_base64: "QUJDREVGR0hJSktMTU5PUFFS" },
    message: "Argument /glb_base64 must have at most 8 chars.",
    recovery: "Shorten /glb_base64 to at most 8 chars.",
    context: {
      field: "/glb_base64",
      keyword: "maxLength",
      limit: 8,
      unit: "chars",
      observed: 24,
      fields: ["/glb_base64"],
      violationCount: 1,
    },
  },
  {
    keyword: "minItems",
    schema: { properties: { tags: { type: "array", minItems: 2 } } },
    args: { tags: ["a"] },
    message: "Argument /tags must have at least 2 items.",
    recovery: "Lengthen /tags to at least 2 items.",
    context: {
      field: "/tags",
      keyword: "minItems",
      limit: 2,
      unit: "items",
      observed: 1,
      fields: ["/tags"],
      violationCount: 1,
    },
  },
  {
    keyword: "maxItems",
    schema: { properties: { tags: { type: "array", maxItems: 2 } } },
    args: { tags: ["a", "b", "c"] },
    message: "Argument /tags must have at most 2 items.",
    recovery: "Shorten /tags to at most 2 items.",
    context: {
      field: "/tags",
      keyword: "maxItems",
      limit: 2,
      unit: "items",
      observed: 3,
      fields: ["/tags"],
      violationCount: 1,
    },
  },
  {
    keyword: "maxProperties",
    schema: { properties: { opts: { type: "object", maxProperties: 1 } } },
    args: { opts: { a: 1, b: 2 } },
    message: "Argument /opts must have at most 1 property.",
    recovery: "Shorten /opts to at most 1 property.",
    context: {
      field: "/opts",
      keyword: "maxProperties",
      limit: 1,
      unit: "properties",
      observed: 2,
      fields: ["/opts"],
      violationCount: 1,
    },
  },
  {
    keyword: "oneOf (root, none given)",
    schema: {
      properties: {
        glb_path: { type: "string" },
        glb_base64: { type: "string" },
      },
      oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
    },
    args: {},
    message: "Exactly one of /glb_path, /glb_base64 is required.",
    recovery: "Pass exactly one of /glb_path, /glb_base64.",
    context: {
      keyword: "oneOf",
      fields: ["/glb_path", "/glb_base64"],
      violationCount: 1,
    },
  },
  {
    keyword: "oneOf (root, both given)",
    schema: {
      properties: {
        glb_path: { type: "string" },
        glb_base64: { type: "string" },
      },
      oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
    },
    args: { glb_path: "/models/a.glb", glb_base64: "Z2xURg==" },
    message: "Exactly one of /glb_path, /glb_base64 is required.",
    recovery: "Pass exactly one of /glb_path, /glb_base64.",
    context: {
      keyword: "oneOf",
      fields: ["/glb_path", "/glb_base64"],
      violationCount: 1,
    },
  },
  {
    keyword: "not",
    schema: {
      properties: {
        pair: { type: "object", not: { required: ["p", "q"] } },
      },
    },
    args: { pair: { p: 1, q: 2 } },
    message: "Argument /pair combines arguments that exclude each other.",
    recovery: "Remove one of the conflicting arguments in /pair.",
    context: {
      field: "/pair",
      keyword: "not",
      fields: ["/pair"],
      violationCount: 1,
    },
  },
];

for (const item of INVALID_INPUT_CASES) {
  Deno.test(`SchemaValidator - INVALID_INPUT for ${item.keyword}`, () => {
    const compiled = new SchemaValidator().compileSchema({
      type: "object",
      ...item.schema,
    });

    const error = thrownToolError(() =>
      compiled.validateOrThrow("tool", item.args)
    );

    assertEquals(error.code, "INVALID_INPUT");
    assertEquals(error.message, item.message);
    assertEquals(error.recovery, item.recovery);
    assertEquals(error.context, item.context);
    assertEquals(error.retryable, RESERVED_TOOL_ERRORS.INVALID_INPUT.retryable);
    assertEquals(error.effects, "none");
    // The recovery is the reserved template applied to the context.
    assertEquals(
      error.recovery,
      RESERVED_TOOL_ERRORS.INVALID_INPUT.recovery(error.context),
    );
  });
}

Deno.test("SchemaValidator - exclusiveMinimum names a non-empty field", () => {
  // Regression: the prose error was "must be > 0", with no property at all.
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { scale: { type: "number", exclusiveMinimum: 0 } },
  });

  const error = thrownToolError(() =>
    compiled.validateOrThrow("tool", { scale: -1 })
  );
  assertEquals(error.context.field, "/scale");
  assertEquals(error.message, "Argument /scale must be > 0.");

  const result = compiled.validate({ scale: -1 });
  assertEquals(result.errors[0].path, "/scale");
  assertEquals(result.errors[0].message, "Property /scale must be > 0");
  // ajv runs with verbose: true, so the failing value is reported too.
  assertEquals(result.errors[0].value, -1);
});

Deno.test("SchemaValidator - INVALID_INPUT gives the documented result for render_still", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { width: { type: "integer", maximum: 3840 } },
  });

  const error = thrownToolError(() =>
    compiled.validateOrThrow("render_still", { width: 99999 })
  );

  assertEquals(toolErrorResult("render_still", error), {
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
  });
});

Deno.test("SchemaValidator - INVALID_INPUT lists every violation in validator order", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: {
      width: { type: "integer", maximum: 3840 },
      count: { type: "number" },
    },
    required: ["name"],
  });

  const error = thrownToolError(() =>
    compiled.validateOrThrow("tool", { width: 99999, count: "seven" })
  );
  assertEquals(error.context.field, "/name");
  assertEquals(error.context.fields, ["/name", "/width", "/count"]);
  assertEquals(error.context.violationCount, 3);
});

Deno.test("SchemaValidator - INVALID_INPUT never carries a long string value", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { glb_base64: { type: "string", maxLength: 16 } },
  });
  const payloadValue = "SENTINEL_BASE64_".repeat(4096);

  const error = thrownToolError(() =>
    compiled.validateOrThrow("tool", { glb_base64: payloadValue })
  );
  assertEquals(error.context.observed, payloadValue.length);
  const serialized = JSON.stringify(toolErrorPayload("tool", error));
  assertEquals(serialized.includes("SENTINEL_BASE64_"), false);
});

Deno.test("SchemaValidator - an invalid call leaks nothing into the next one", () => {
  // ajv keeps the errors of the last call on the compiled function, and the
  // next call overwrites them. Each call must read its own errors.
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: {
      width: { type: "integer", maximum: 3840 },
      count: { type: "number" },
    },
    additionalProperties: false,
  });

  const first = thrownToolError(() =>
    compiled.validateOrThrow("tool", {
      first_only_sentinel: true,
      width: 77777,
    })
  );
  assertEquals(first.context.fields, ["/first_only_sentinel", "/width"]);

  const second = thrownToolError(() =>
    compiled.validateOrThrow("tool", { count: "seven" })
  );
  const serialized = JSON.stringify(toolErrorPayload("tool", second));
  assertEquals(serialized.includes("first_only_sentinel"), false);
  assertEquals(serialized.includes("77777"), false);
  assertEquals(second.context.fields, ["/count"]);
  assertEquals(second.context.violationCount, 1);

  const secondResult = compiled.validate({ count: "seven" });
  assertEquals(secondResult.errors.length, 1);
  assertEquals(secondResult.errors[0].path, "/count");

  compiled.validateOrThrow("tool", { width: 10, count: 1 });
  assertEquals(compiled.validate({ width: 10, count: 1 }), {
    valid: true,
    errors: [],
  });
});

Deno.test("SchemaValidator - the same invalid call gives the same error", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { width: { type: "integer", maximum: 3840 } },
    required: ["height"],
  });
  const args = { width: 99999 };

  const once = toolErrorPayload(
    "tool",
    thrownToolError(() => compiled.validateOrThrow("tool", args)),
  );
  for (let index = 0; index < 20; index++) {
    const again = toolErrorPayload(
      "tool",
      thrownToolError(() => compiled.validateOrThrow("tool", args)),
    );
    assertEquals(again, once);
  }
});

// ── validate(): formatted errors for the remaining keywords ─────────────────
//
// validate() keeps its prose API. These keywords used to fall through to
// ajv's default message, which does not name the property.

Deno.test("SchemaValidator - validate formats exclusiveMinimum and exclusiveMaximum", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: {
      scale: { type: "number", exclusiveMinimum: 0 },
      ratio: { type: "number", exclusiveMaximum: 1 },
    },
  });

  const result = compiled.validate({ scale: 0, ratio: 1 });
  assertEquals(result.valid, false);
  assertEquals(
    result.errors.map(({ message, path, expected }) => ({
      message,
      path,
      expected,
    })),
    [
      {
        message: "Property /scale must be > 0",
        path: "/scale",
        expected: "> 0",
      },
      {
        message: "Property /ratio must be < 1",
        path: "/ratio",
        expected: "< 1",
      },
    ],
  );
});

Deno.test("SchemaValidator - validate formats const", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { mode: { const: "fast" }, level: { const: 2 } },
  });

  const result = compiled.validate({ mode: "slow", level: 3 });
  assertEquals(
    result.errors.map(({ message, path, expected }) => ({
      message,
      path,
      expected,
    })),
    [
      {
        message: 'Property /mode must be equal to "fast"',
        path: "/mode",
        expected: '"fast"',
      },
      {
        message: "Property /level must be equal to 2",
        path: "/level",
        expected: "2",
      },
    ],
  );
});

Deno.test("SchemaValidator - validate formats oneOf at the root and below it", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: {
      glb_path: { type: "string" },
      glb_base64: { type: "string" },
      size: { oneOf: [{ type: "integer" }, { type: "number", minimum: 0 }] },
    },
    oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
  });

  const none = compiled.validate({}).errors.find((error) =>
    error.message.includes("oneOf")
  );
  assertEquals(none?.path, "/");
  assertEquals(
    none?.message,
    "Property / must match exactly one oneOf schema, but matches none",
  );
  assertEquals(none?.expected, "exactly one oneOf schema");

  const both = compiled.validate({ glb_path: "a", glb_base64: "b" });
  assertEquals(both.errors.length, 1);
  assertEquals(
    both.errors[0].message,
    "Property / must match exactly one oneOf schema, but matches schemas 0, 1",
  );

  const nested = compiled.validate({ glb_path: "a", size: 3 });
  assertEquals(nested.errors.length, 1);
  assertEquals(nested.errors[0].path, "/size");
  assertEquals(
    nested.errors[0].message,
    "Property /size must match exactly one oneOf schema, but matches schemas 0, 1",
  );
});

Deno.test("SchemaValidator - validate formats not", () => {
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: {
      pair: { type: "object", not: { required: ["p", "q"] } },
    },
    not: { required: ["a", "b"] },
  });

  // ajv checks the root `not` before `properties`.
  const result = compiled.validate({ a: 1, b: 2, pair: { p: 1, q: 2 } });
  assertEquals(
    result.errors.map(({ message, path, expected }) => ({
      message,
      path,
      expected,
    })),
    [
      {
        message: "Property / must not match the schema under not",
        path: "/",
        expected: "not the schema under not",
      },
      {
        message: "Property /pair must not match the schema under not",
        path: "/pair",
        expected: "not the schema under not",
      },
    ],
  );
});

Deno.test("SchemaValidator - validate names the property for every keyword", () => {
  // multipleOf and dependentRequired have no dedicated message. Their ajv
  // message is kept, after the property.
  const compiled = new SchemaValidator().compileSchema({
    type: "object",
    properties: { step: { type: "integer", multipleOf: 5 } },
    dependentRequired: { width: ["height"] },
  });

  const result = compiled.validate({ step: 7, width: 1 });
  assertEquals(result.errors.length, 2);
  for (const error of result.errors) {
    assert(error.path.length > 0, `empty path in ${JSON.stringify(error)}`);
    assert(
      error.message.startsWith(`Property ${error.path} `),
      `message does not name ${error.path}: ${error.message}`,
    );
  }
  assertEquals(
    result.errors[0].message,
    "Property /step must be multiple of 5",
  );
});
