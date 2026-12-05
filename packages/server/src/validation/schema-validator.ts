/**
 * Schema Validator
 *
 * JSON Schema validation using ajv for MCP tool arguments.
 * Compiles schemas once for optimal performance.
 *
 * @module lib/server/schema-validator
 */

// deno-lint-ignore-file no-explicit-any
// Draft 2020-12, not ajv's default export (draft-07). Spec 2026-07-28
// (SEP-2106) allows any JSON Schema 2020-12 keyword in `inputSchema` /
// `outputSchema`, and the draft-07 build treats the keywords added in 2020-12 —
// `prefixItems`, `unevaluatedProperties`, `unevaluatedItems`, `$dynamicRef` —
// as unknown. Combined with `strict: false` that failure is silent: the schema
// compiles, the constraint is never applied, and a violating payload validates
// clean. A tool author's declared boundary has to actually hold.
//
// Spelled as the full `dist/` path, not `ajv/2020`: `build-node.sh` copies
// import specifiers verbatim into the npm distribution, and ajv 8 ships no
// `exports` map and no root-level `2020.js`, so `ajv/2020` resolves under
// Deno's import map and then fails at runtime in Node with ERR_MODULE_NOT_FOUND.
// This path resolves under both.
import AjvDefault from "ajv/dist/2020.js";
import { invalidInputError, TOOL_INPUT_AJV_OPTIONS } from "@mcpview/contracts";

// Get the Ajv constructor (handles ESM/CJS differences)
const Ajv = (AjvDefault as any).default ?? AjvDefault;

// Type definitions for ajv. With `verbose: true`, ajv also sets `data` (the
// failing value) and `schema` (the value of the failing keyword).
interface AjvErrorObject {
  keyword: string;
  instancePath: string;
  schemaPath: string;
  params: Record<string, any>;
  message?: string;
  data?: unknown;
  schema?: unknown;
}

interface AjvValidateFunction {
  (data: unknown): boolean;
  errors?: AjvErrorObject[] | null;
}

/**
 * Count with its noun, agreeing in number.
 *
 * A bound of 1 is a legitimate schema (`minItems: 1`), and "must have at least
 * 1 items" reads as a bug in the server rather than a problem with the input.
 */
function plural(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * Validation error with formatted message
 */
export interface ValidationError {
  /** Error message */
  message: string;
  /** Path to invalid property */
  path: string;
  /** Invalid value */
  value?: unknown;
  /** Expected type or constraint */
  expected?: string;
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

/**
 * One immutable, compiled input-schema policy.
 *
 * McpApp stores this beside the tool handler so an in-flight call keeps the
 * schema it entered with even if live registration later replaces or removes
 * the public tool name.
 */
export interface CompiledSchemaValidator {
  /** Validate `args` and return the formatted errors. */
  validate(args: Record<string, unknown>): ValidationResult;
  /**
   * Validate `args` and throw when they do not match the schema.
   *
   * @param toolName - Name of the tool. The error does not contain it: the
   *   server adds the tool name when it turns the error into a tool result.
   * @throws {ToolError} `INVALID_INPUT`, built by `invalidInputError` from
   *   `@mcpview/contracts` (field, keyword, limit, allowed, observed, fields,
   *   violationCount).
   */
  validateOrThrow(
    toolName: string,
    args: Record<string, unknown>,
  ): void;
}

/**
 * Schema validator with compiled schema caching
 *
 * @example
 * ```typescript
 * const validator = new SchemaValidator();
 *
 * // Register tool schema
 * validator.addSchema("my_tool", {
 *   type: "object",
 *   properties: { count: { type: "number" } },
 *   required: ["count"]
 * });
 *
 * // Validate arguments
 * const result = validator.validate("my_tool", { count: 5 });
 * if (!result.valid) {
 *   console.error(result.errors);
 * }
 * ```
 */
export class SchemaValidator {
  private ajv: any;
  private validators = new Map<string, CompiledSchemaValidator>();

  /**
   * ajv runs with `TOOL_INPUT_AJV_OPTIONS` from `@mcpview/contracts`, the
   * options `@mcpview/compose` uses too: `allErrors` (every violation),
   * `verbose` (the failing value, for `observed`), `strict: false`,
   * `useDefaults: true` and `coerceTypes: false`.
   */
  constructor() {
    this.ajv = new Ajv(TOOL_INPUT_AJV_OPTIONS);
  }

  /**
   * Add a schema for a tool
   *
   * @param toolName - Name of the tool
   * @param schema - JSON Schema for tool arguments
   */
  addSchema(
    toolName: string,
    schema: Record<string, unknown>,
  ): CompiledSchemaValidator {
    // Compilation happens before the map update. A malformed replacement
    // therefore leaves the previously cached schema intact.
    const compiled = this.compileSchema(schema);
    this.validators.set(toolName, compiled);
    return compiled;
  }

  /**
   * Compile a schema into a standalone validation snapshot.
   *
   * The returned object closes over one Ajv function rather than looking up a
   * mutable tool name. This is useful for request snapshots and remains safe to
   * retain after the name is unregistered from this cache.
   */
  compileSchema(
    schema: Record<string, unknown>,
  ): CompiledSchemaValidator {
    const validate = this.ajv.compile(schema) as AjvValidateFunction;
    // ajv keeps the errors of the last call on the compiled function, and the
    // next call replaces them. Each call copies its own errors right after
    // validate() and never reads validate.errors later.
    const check = (
      args: Record<string, unknown>,
    ): { valid: boolean; errors: AjvErrorObject[] } => {
      const valid = validate(args) === true;
      return { valid, errors: valid ? [] : [...(validate.errors ?? [])] };
    };

    return Object.freeze({
      validate: (args: Record<string, unknown>): ValidationResult => {
        const { valid, errors } = check(args);
        return valid
          ? { valid: true, errors: [] }
          : { valid: false, errors: this.formatErrors(errors) };
      },
      validateOrThrow: (
        _toolName: string,
        args: Record<string, unknown>,
      ): void => {
        const { valid, errors } = check(args);
        // An invalid result without errors is a defect: invalidInputError then
        // throws a TypeError, and the call fails instead of passing.
        if (!valid) throw invalidInputError(errors);
      },
    });
  }

  /**
   * Remove a schema
   */
  removeSchema(toolName: string): void {
    this.validators.delete(toolName);
  }

  /**
   * Check if a schema exists
   */
  hasSchema(toolName: string): boolean {
    return this.validators.has(toolName);
  }

  /**
   * Validate arguments against a tool's schema
   *
   * @param toolName - Name of the tool
   * @param args - Arguments to validate
   * @returns Validation result with errors if invalid
   */
  validate(toolName: string, args: Record<string, unknown>): ValidationResult {
    const compiled = this.validators.get(toolName);

    if (!compiled) {
      // No schema registered - pass through
      return { valid: true, errors: [] };
    }
    return compiled.validate(args);
  }

  /**
   * Validate and throw if invalid. A tool without a registered schema passes.
   *
   * @throws {ToolError} `INVALID_INPUT` (see
   *   {@linkcode CompiledSchemaValidator.validateOrThrow})
   */
  validateOrThrow(toolName: string, args: Record<string, unknown>): void {
    const compiled = this.validators.get(toolName);
    if (compiled) compiled.validateOrThrow(toolName, args);
  }

  /**
   * Format ajv errors into readable messages
   */
  private formatErrors(errors: AjvErrorObject[]): ValidationError[] {
    return errors.map((error) => {
      const path = error.instancePath || "/";
      const param = error.params;

      let message: string;
      let expected: string | undefined;

      switch (error.keyword) {
        case "required":
          message = `Missing required property: ${param.missingProperty}`;
          break;

        case "type":
          message = `Property ${path} must be ${param.type}`;
          expected = param.type;
          break;

        case "enum":
          message = `Property ${path} must be one of: ${
            param.allowedValues?.join(", ")
          }`;
          expected = param.allowedValues?.join(" | ");
          break;

        case "minimum":
          message = `Property ${path} must be >= ${param.limit}`;
          expected = `>= ${param.limit}`;
          break;

        case "maximum":
          message = `Property ${path} must be <= ${param.limit}`;
          expected = `<= ${param.limit}`;
          break;

        case "exclusiveMinimum":
          message = `Property ${path} must be > ${param.limit}`;
          expected = `> ${param.limit}`;
          break;

        case "exclusiveMaximum":
          message = `Property ${path} must be < ${param.limit}`;
          expected = `< ${param.limit}`;
          break;

        case "const":
          // JSON form, so that the string "2" and the number 2 differ.
          expected = JSON.stringify(param.allowedValue);
          message = `Property ${path} must be equal to ${expected}`;
          break;

        case "oneOf": {
          // passingSchemas is null when no branch matched, or the indices of
          // the branches that matched when more than one did.
          const passing = param.passingSchemas;
          const matched = Array.isArray(passing)
            ? `schemas ${passing.join(", ")}`
            : "none";
          message =
            `Property ${path} must match exactly one oneOf schema, but matches ${matched}`;
          expected = "exactly one oneOf schema";
          break;
        }

        case "not":
          message = `Property ${path} must not match the schema under not`;
          expected = "not the schema under not";
          break;

        case "minLength":
          message =
            `Property ${path} must have at least ${param.limit} characters`;
          expected = `length >= ${param.limit}`;
          break;

        case "maxLength":
          message =
            `Property ${path} must have at most ${param.limit} characters`;
          expected = `length <= ${param.limit}`;
          break;

        case "pattern":
          message = `Property ${path} must match pattern: ${param.pattern}`;
          expected = param.pattern;
          break;

        // Collection bounds. ajv enforces these already — what was missing is a
        // message shaped like the others, with a structured `expected`. Without
        // it these fell through to `default` and surfaced ajv's bare prose
        // ("must NOT have more than 8 items"), which states the limit but names
        // neither the property nor an `expected` a caller can act on.
        //
        // `expected` says "items"/"properties" rather than "length": it is read
        // on its own as a recovery hint, where "length <= 8" is indistinguishable
        // from the character bound that minLength/maxLength above produce.
        case "minItems":
          message = `Property ${path} must have at least ${
            plural(param.limit, "item")
          }`;
          expected = `items >= ${param.limit}`;
          break;

        case "maxItems":
          message = `Property ${path} must have at most ${
            plural(param.limit, "item")
          }`;
          expected = `items <= ${param.limit}`;
          break;

        case "uniqueItems":
          // ajv reports the two colliding array indices, zero-based, and in
          // either order depending on how it optimised the comparison. The
          // indices are not what is equal — the items at them are.
          message =
            `Property ${path} must not contain duplicate items (items at indices ${param.j} and ${param.i} are equal)`;
          expected = "unique items";
          break;

        case "minProperties":
          message = `Property ${path} must have at least ${
            plural(param.limit, "property", "properties")
          }`;
          expected = `properties >= ${param.limit}`;
          break;

        case "maxProperties":
          message = `Property ${path} must have at most ${
            plural(param.limit, "property", "properties")
          }`;
          expected = `properties <= ${param.limit}`;
          break;

        case "additionalProperties":
          message = `Unknown property: ${param.additionalProperty}`;
          break;

        default:
          // ajv's own message does not name the property.
          message = `Property ${path} ${error.message || "is invalid"}`;
      }

      return {
        message,
        path,
        value: error.data,
        expected,
      };
    });
  }

  /**
   * Get number of registered schemas
   */
  get count(): number {
    return this.validators.size;
  }

  /**
   * Clear all schemas
   */
  clear(): void {
    this.validators.clear();
  }
}
