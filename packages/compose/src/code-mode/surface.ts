/**
 * What a host exposes to a Code Mode program: the object the program receives,
 * the constants set on it and its closed table of operations. The sandbox
 * builds that object from this declaration and nothing else (ADR 0007).
 *
 * @module code-mode/surface
 */

/**
 * One operation a program can call on the surface object.
 *
 * @example
 * ```ts
 * // Awaited by the program, arguments copied: the defaults.
 * const getOrder: SandboxOperation = { budget: "reads" };
 * // Runs as soon as it is called, and designates earlier results themselves.
 * const show: SandboxOperation = {
 *   budget: "displays",
 *   start: "on-call",
 *   resultArguments: "reference",
 * };
 * ```
 */
export interface SandboxOperation {
  /** The budget this operation counts against: a key of {@link SandboxSurface.budgets}. */
  readonly budget: string;
  /**
   * When a call reaches the host. `"on-await"` (default): when the program
   * awaits it or attaches a handler, and a call it never awaits never runs.
   * `"on-call"`: as soon as the program calls it; if it fails, the program
   * ends before any later call is sent.
   */
  readonly start?: "on-await" | "on-call";
  /**
   * How an earlier result passed as an argument crosses. `"copy"` (default):
   * as a copy of its data, like any JSON value. `"reference"`: as a reference
   * to the call that produced it, so the host finds the native result it kept.
   */
  readonly resultArguments?: "copy" | "reference";
}

/**
 * The surface of a sandbox: only JSON crosses it, and an operation the table
 * does not declare does not exist in the program.
 *
 * @example
 * ```ts
 * const surface: SandboxSurface = {
 *   namespace: "shop",
 *   constants: { params: { month: "2026-11" } },
 *   operations: {
 *     listOrders: { budget: "reads" },
 *     getOrder: { budget: "reads" },
 *   },
 *   budgets: { reads: 16 },
 * };
 * ```
 */
export interface SandboxSurface {
  /** Name of the object the program receives, such as `shop`. */
  readonly namespace: string;
  /**
   * JSON values set on that object, such as `params` or a catalog. Each run
   * gives the program its own copy: the object is frozen, so a constant cannot
   * be replaced, but the program may change what is inside its copy.
   */
  readonly constants?: Readonly<Record<string, unknown>>;
  /** The closed table of host operations, keyed by the name the program calls. */
  readonly operations: Readonly<Record<string, SandboxOperation>>;
  /** Calls a program may make per budget; every budget an operation names must be listed. */
  readonly budgets: Readonly<Record<string, number>>;
  /**
   * What the run yields when the program returns an earlier result itself.
   * `"copy"` (default): a copy of its data, like any returned value.
   * `"reference"`: a {@link SandboxResultReference} to the call that produced
   * it. A value that merely contains a result is always data.
   */
  readonly returnedResult?: "copy" | "reference";
}

/**
 * Stands for an earlier result of the same run, where an operation or the
 * surface asked for references. `call` is the identifier the host received
 * with the call that produced the result, so the host finds what it kept.
 *
 * @example
 * ```ts
 * const kept = new Map<number, unknown>();
 * function designated(argument: unknown): unknown {
 *   return argument instanceof SandboxResultReference ? kept.get(argument.call) : undefined;
 * }
 * ```
 */
export class SandboxResultReference {
  /** The identifier of the call that produced the result. */
  readonly call: number;

  constructor(call: number) {
    this.call = call;
  }
}

const HOST_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * The codes the sandbox itself throws into a program. A host error never takes
 * one of them, so a `catch` can tell the host's refusal from the sandbox's.
 * Codes a program never catches from the sandbox (a time limit ends the run)
 * stay free for the host, and so do the codes of Compose's own chain.
 */
const PROGRAM_VISIBLE_SANDBOX_CODES: ReadonlySet<string> = new Set([
  "ARGUMENT_INVALID",
  "OPERATION_LIMIT",
  "OPERATION_FAILED",
  "RECEIPT_TOO_LARGE",
  // A result the program has no memory left to hold fails the call it awaited.
  "RESOURCE_LIMIT",
  "INTERRUPTED",
]);

/**
 * An error in the host's own vocabulary, for the program to read. A host
 * operation rejects with it to say what happened in terms the program can act
 * on. The program catches an error whose `code`, `message` and `recovery` are
 * the host's, unchanged; its `name` is `CodeModeError` and its `context` is
 * empty. Any other rejection reaches the program as `OPERATION_FAILED`, without
 * its text. If the program does not handle it, the run rejects with this very
 * object.
 *
 * The code is the host's own. The few codes the sandbox itself throws into a
 * program (`ARGUMENT_INVALID`, `OPERATION_LIMIT`, `OPERATION_FAILED`,
 * `RECEIPT_TOO_LARGE`, `RESOURCE_LIMIT`, `INTERRUPTED`) are refused here, so a `catch` can tell
 * the two apart. To report one of those, an operation rejects with a
 * `CodeModeError`.
 *
 * @example
 * ```ts
 * throw new SandboxHostError(
 *   "ORDER_CHANGED",
 *   "Order 1042 changed since it was read",
 *   "Read it again, then decide",
 * );
 * ```
 */
export class SandboxHostError extends Error {
  /** Upper-case letters, digits and underscores, starting with a letter: at most 64 characters. */
  readonly code: string;
  /** What the program or the agent can do next. */
  readonly recovery: string;

  constructor(code: string, message: string, recovery: string, options?: ErrorOptions) {
    if (typeof code !== "string" || !HOST_ERROR_CODE.test(code)) {
      throw new RangeError(
        "A sandbox host error code is 1 to 64 upper-case letters, digits or underscores, starting with a letter.",
      );
    }
    if (PROGRAM_VISIBLE_SANDBOX_CODES.has(code)) {
      throw new RangeError(
        `${code} is a code the sandbox itself throws into a program: reject with a CodeModeError to report it.`,
      );
    }
    if (typeof message !== "string" || typeof recovery !== "string") {
      throw new RangeError("A sandbox host error needs a message and a recovery, both strings.");
    }
    super(message, options);
    this.name = "SandboxHostError";
    this.code = code;
    this.recovery = recovery;
  }
}

/** Names a strict async function cannot bind as a parameter. */
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  ...["arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger"],
  ...["default", "delete", "do", "else", "enum", "eval", "export", "extends", "false", "finally"],
  ...["for", "function", "if", "implements", "import", "in", "instanceof", "interface", "let"],
  ...["new", "null", "package", "private", "protected", "public", "return", "static", "super"],
  ...["switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield"],
]);

/** `__proto__` would replace the object's prototype, and `then` would make it a thenable. */
const FORBIDDEN_MEMBERS: ReadonlySet<string> = new Set(["__proto__", "then"]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const START_VALUES: ReadonlySet<unknown> = new Set(["on-await", "on-call"]);
const RESULT_ARGUMENT_VALUES: ReadonlySet<unknown> = new Set(["copy", "reference"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertMember(namespace: string, name: string, kind: "operation" | "constant"): void {
  if (!IDENTIFIER.test(name) || FORBIDDEN_MEMBERS.has(name)) {
    throw new RangeError(
      `Sandbox ${kind} ${namespace}.${name} must be a plain property name other than __proto__ and then.`,
    );
  }
}

/**
 * Validate a surface and return a frozen copy of its declaration: its name,
 * its operations, its budgets and the list of its constants. Throws a
 * RangeError for a surface a program could not use as declared: this is a host
 * configuration error, raised before any program runs.
 *
 * The values of the constants are not copied here. Each run copies them to
 * JSON when it starts, and refuses one that is not JSON within the value limit.
 *
 * @example
 * ```ts
 * const surface = resolveSandboxSurface({
 *   namespace: "shop",
 *   operations: { getOrder: { budget: "reads" } },
 *   budgets: { reads: 12 },
 * });
 * ```
 */
export function resolveSandboxSurface(surface: SandboxSurface): SandboxSurface {
  if (!isRecord(surface)) throw new RangeError("A sandbox surface must be an object.");
  const { namespace } = surface;
  if (
    typeof namespace !== "string" || !IDENTIFIER.test(namespace) || RESERVED_NAMES.has(namespace)
  ) {
    throw new RangeError(
      "Sandbox surface namespace must be an identifier that is not a reserved word.",
    );
  }
  if (!isRecord(surface.budgets)) {
    throw new RangeError("Sandbox surface budgets must be an object.");
  }
  const budgets: Record<string, number> = {};
  for (const [name, limit] of Object.entries(surface.budgets)) {
    // `budgets.__proto__ = limit` would set nothing and report the budget as unlisted.
    // A budget is a key of this table, never a member of the object a program gets.
    if (!IDENTIFIER.test(name) || name === "__proto__") {
      throw new RangeError(`Sandbox budget ${name} must be a plain name other than __proto__.`);
    }
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new RangeError(`Sandbox budget ${name} must be a positive integer.`);
    }
    budgets[name] = limit;
  }
  if (!isRecord(surface.operations)) {
    throw new RangeError("Sandbox surface operations must be an object.");
  }
  const operations: Record<string, SandboxOperation> = {};
  for (const [name, operation] of Object.entries(surface.operations)) {
    assertMember(namespace, name, "operation");
    if (!isRecord(operation)) {
      throw new RangeError(`Sandbox operation ${namespace}.${name} must name its budget.`);
    }
    const { budget, start, resultArguments } = operation;
    if (typeof budget !== "string") {
      throw new RangeError(`Sandbox operation ${namespace}.${name} must name its budget.`);
    }
    if (!Object.hasOwn(budgets, budget)) {
      throw new RangeError(
        `Sandbox operation ${namespace}.${name} names the budget ${budget}, which the surface does not list.`,
      );
    }
    if (start !== undefined && !START_VALUES.has(start)) {
      throw new RangeError(
        `Sandbox operation ${namespace}.${name}: start must be "on-await" or "on-call".`,
      );
    }
    if (resultArguments !== undefined && !RESULT_ARGUMENT_VALUES.has(resultArguments)) {
      throw new RangeError(
        `Sandbox operation ${namespace}.${name}: resultArguments must be "copy" or "reference".`,
      );
    }
    operations[name] = Object.freeze({
      budget,
      ...(start !== undefined && { start: start as SandboxOperation["start"] }),
      ...(resultArguments !== undefined &&
        { resultArguments: resultArguments as SandboxOperation["resultArguments"] }),
    });
  }
  const { returnedResult } = surface;
  if (returnedResult !== undefined && !RESULT_ARGUMENT_VALUES.has(returnedResult)) {
    throw new RangeError('Sandbox surface returnedResult must be "copy" or "reference".');
  }
  const resolved: {
    namespace: string;
    constants?: Readonly<Record<string, unknown>>;
    operations: Readonly<Record<string, SandboxOperation>>;
    budgets: Readonly<Record<string, number>>;
    returnedResult?: "copy" | "reference";
  } = { namespace, operations: Object.freeze(operations), budgets: Object.freeze(budgets) };
  if (returnedResult !== undefined) resolved.returnedResult = returnedResult;
  if (surface.constants !== undefined) {
    if (!isRecord(surface.constants)) {
      throw new RangeError("Sandbox surface constants must be an object.");
    }
    for (const name of Object.keys(surface.constants)) {
      assertMember(namespace, name, "constant");
      if (Object.hasOwn(operations, name)) {
        throw new RangeError(
          `Sandbox constant ${namespace}.${name} has the name of an operation.`,
        );
      }
    }
    resolved.constants = Object.freeze({ ...surface.constants });
  }
  return Object.freeze(resolved);
}

/** True when a run of this surface has to recognise earlier results. */
export function surfaceUsesReferences(surface: SandboxSurface): boolean {
  return surface.returnedResult === "reference" ||
    Object.values(surface.operations).some((operation) =>
      operation.resultArguments === "reference"
    );
}
