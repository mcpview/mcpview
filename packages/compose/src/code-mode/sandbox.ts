/**
 * Run a Code Mode program: QuickJS isolation, resource limits, cancellation and
 * machine-readable errors. By default the guest runs in a worker, so a
 * CPU-bound program cannot block the host's event loop.
 *
 * @module code-mode/sandbox
 */

import { newEngine } from "./engine.ts";
import { CodeModeError } from "./errors.ts";
import {
  type EncodedSurface,
  encodeHostValue,
  encodeValue,
  HostErrorCarrier,
  maxCodeLength,
  operationFailed,
  runVm,
  SANDBOX_RESOURCE_LIMITS,
  sandboxFailure,
  type SandboxResourceLimits,
  unawaitedOperation,
  type UnsentCall,
} from "./sandbox-core.ts";
import {
  resolveSandboxSurface,
  SandboxHostError,
  SandboxResultReference,
  type SandboxSurface,
  surfaceUsesReferences,
} from "./surface.ts";
import { runInWorker, workerIsolationUnavailable, workerNotStarted } from "./worker-host.ts";

export {
  encodeValue,
  maxCodeLength,
  SANDBOX_RESOURCE_LIMITS,
  type SandboxResourceLimits,
} from "./sandbox-core.ts";

/**
 * Where the guest runs. `worker` (default) keeps the host responsive during a
 * CPU-bound program. `inline` runs it on the calling thread, for runtimes or
 * bundles without workers; a guest can then block that thread for up to
 * `cpuMs`.
 */
export type SandboxIsolation = "worker" | "inline";

/** Options of {@link runSandboxProgram}. */
export interface SandboxOptions {
  readonly isolation?: SandboxIsolation;
  /**
   * Override some of {@link SANDBOX_RESOURCE_LIMITS}. Each value must be a
   * positive integer; `memoryBytes` must be at least 64 KiB and `stackBytes` at
   * least 16 KiB. How many calls a program may make is not set here: those are
   * the budgets of the surface.
   */
  readonly limits?: Partial<SandboxResourceLimits>;
  /**
   * Marks a call whose effect cannot be undone, such as a write the user
   * already approved. Decided on the host just before the call is sent, from
   * the arguments the host receives. Two things follow.
   *
   * The wall limit does not cut such a call: the wall clock stops while it
   * runs. A caller abort still ends the run.
   *
   * Once the host has completed it, a result that cannot be handed to the
   * program (too large, not JSON, no memory left for it) ends the run with
   * that failure. The program is not given an error it could catch and answer
   * by calling again. A call the host itself rejects stays an error the
   * program can catch: nothing was done.
   */
  readonly irreversible?: (operation: string, args: unknown[]) => boolean;
  /**
   * Decides about the calls a program made and did not wait for, when it
   * finished normally. They were not sent, and never will be: once a program
   * has finished, nothing more of it reaches the host. Return to let the
   * program's value stand; throw to fail the run with what you throw. A
   * promise is waited for, and its rejection counts as a throw. Without this
   * option the run fails with `UNAWAITED_OPERATION`.
   *
   * The calls come in the order the program made them, each with the
   * arguments the host would have received.
   */
  readonly onUnsentCalls?: (calls: readonly SandboxUnsentCall[]) => void | Promise<void>;
  /**
   * The worker module `worker` isolation starts, instead of Compose's own. For
   * a host that bundles its worker: its entry calls `serveSandboxWorker` from
   * `@mcpview/compose/code-mode/sandbox-worker`. A module that is missing fails
   * the run; nothing falls back to `inline`. Naming one together with
   * `isolation: "inline"` is refused with a RangeError.
   */
  readonly worker?: URL;
}

/** A call a program made that never reached the host, as {@link SandboxOptions.onUnsentCalls} sees it. */
export interface SandboxUnsentCall {
  readonly operation: string;
  readonly args: unknown[];
}

function assertPositiveIntegers(limits: Readonly<Record<string, unknown>>): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || (value as number) <= 0) {
      throw new RangeError(`Code Mode limit ${name} must be a positive integer.`);
    }
  }
}

function assertResourceRanges(limits: SandboxResourceLimits): void {
  for (const name of ["memoryBytes", "stackBytes"] as const) {
    // The QuickJS WASM setters take an i32: a larger value wraps, and 0 disables the limit.
    if (limits[name] > MAX_WASM_BYTES) {
      throw new RangeError(`Code Mode limit ${name} must be at most ${MAX_WASM_BYTES} bytes.`);
    }
  }
  for (const name of ["memoryBytes", "stackBytes"] as const) {
    // Below this the VM cannot even finish its own setup, and the failure carries no diagnosis.
    if (limits[name] < MIN_VM_BYTES[name]) {
      throw new RangeError(`Code Mode limit ${name} must be at least ${MIN_VM_BYTES[name]} bytes.`);
    }
  }
  for (const name of ["cpuMs", "wallMs"] as const) {
    // Timers clamp longer delays to about 1 ms.
    if (limits[name] > MAX_TIMER_DELAY_MS) {
      throw new RangeError(`Code Mode limit ${name} must be at most ${MAX_TIMER_DELAY_MS} ms.`);
    }
  }
}

/** The limits a host gave. One given as undefined was not given: its default stands. */
function given<T extends object>(overrides: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/**
 * Resolve and validate resource limits. Throws a RangeError for a name that is
 * not a resource limit, or for a value out of range.
 *
 * @example
 * ```ts
 * const limits = resolveSandboxResourceLimits({ wallMs: 10_000 });
 * ```
 */
export function resolveSandboxResourceLimits(
  overrides: Partial<SandboxResourceLimits> = {},
): SandboxResourceLimits {
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(SANDBOX_RESOURCE_LIMITS, name)) {
      throw new RangeError(
        `${name} is not a resource limit of the sandbox. The calls a program may make are the budgets of its surface.`,
      );
    }
  }
  const limits = { ...SANDBOX_RESOURCE_LIMITS, ...given(overrides) };
  assertPositiveIntegers(limits);
  assertResourceRanges(limits);
  return Object.freeze(limits);
}

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_WASM_BYTES = 2_147_483_647;
/** About ten times what the VM needs to start, so a small limit fails at configuration. */
const MIN_VM_BYTES = { memoryBytes: 64 * 1024, stackBytes: 16 * 1024 } as const;

/**
 * Throw `SANDBOX_UNAVAILABLE` when the isolation cannot run in this runtime.
 * Call it at configuration time to fail before the first program.
 *
 * This is a partial check. Under Deno it only verifies the permission for the
 * worker module itself; the worker also needs read access to the modules it
 * imports, and a missing grant surfaces as `SANDBOX_FAILED` on the first run.
 * `worker` is the module a host named in its options, when it did.
 *
 * @example
 * ```ts
 * assertSandboxIsolation("worker");
 * ```
 */
export function assertSandboxIsolation(isolation: SandboxIsolation, worker?: URL): void {
  if (isolation !== "worker" && isolation !== "inline") {
    throw new RangeError('Code Mode isolation must be "worker" or "inline".');
  }
  if (worker !== undefined && !(worker instanceof URL)) {
    throw new RangeError("The Code Mode worker option must be a URL.");
  }
  if (isolation === "inline") {
    // A worker module that would never be started is a contradiction in the
    // host's configuration, not something to ignore.
    if (worker) {
      throw new RangeError('The Code Mode worker option needs isolation "worker".');
    }
    return;
  }
  const reason = workerIsolationUnavailable(globalThis, worker);
  if (reason) {
    throw new CodeModeError(
      "SANDBOX_UNAVAILABLE",
      `Worker isolation is unavailable: ${reason}`,
      reason.includes("--allow-worker")
        ? 'Start Node with --allow-worker, or configure isolation: "inline"'
        : reason.startsWith("Deno has no ")
        ? 'Grant that Deno permission, or configure isolation: "inline"'
        : 'Configure isolation: "inline" explicitly for this runtime',
      { context: { isolation } },
    );
  }
}

/** Refuse a source that is not a function body within the length limit. */
function assertProgramSource(code: unknown): asserts code is string {
  if (typeof code !== "string" || !code.trim() || code.length > maxCodeLength) {
    throw new CodeModeError(
      "INVALID_INPUT",
      `Supply a JavaScript function body of 1 to ${maxCodeLength} characters`,
      "Send a shorter function body",
      { context: { limit: maxCodeLength } },
    );
  }
}

/**
 * The surface with each constant as the JSON text of its value, identical in
 * both isolations. A constant that is not JSON within the value limit is a
 * host configuration error: the host checks what an agent supplied before it
 * declares it.
 */
function withJsonConstants(surface: SandboxSurface, limit: number): EncodedSurface {
  const { constants: declared, ...rest } = surface;
  if (!declared) return rest;
  const constants: Record<string, string> = {};
  for (const [name, value] of Object.entries(declared)) {
    try {
      constants[name] = encodeValue(value, limit);
    } catch {
      throw new RangeError(
        `Sandbox constant ${surface.namespace}.${name} must be JSON within ${limit} characters.`,
      );
    }
  }
  return { ...rest, constants };
}

/** Wait for `work`, but give up as soon as `signal` aborts. A late rejection of `work` is observed. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      work.catch(() => {});
      reject(signal.reason);
      return;
    }
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Wait for host I/O without allowing a provider that ignores cancellation to hold the VM open. */
export function waitForOperation(
  invoke: () => Promise<unknown>,
  signal: AbortSignal,
  /** True once the caller aborted or the wall deadline passed, even if its timer could not run. */
  stopped: () => boolean = () => signal.aborted,
): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      // Host work may have held the event loop since admission: check the clock
      // right before any provider work starts.
      if (stopped()) throw signal.reason;
      return invoke();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * The host side of an operation. `signal` aborts when the caller aborts or the
 * wall deadline passes; `stopped` is true from then on, even if the timer
 * could not run: check it right before any effect. `call` identifies this call
 * within the run: a {@link SandboxResultReference} to its result carries the
 * same number.
 */
export type SandboxInvoke = (
  operation: string,
  args: unknown[],
  signal: AbortSignal,
  stopped: () => boolean,
  call: number,
) => Promise<unknown>;

/** The call a record designates, if `value` is the record that stands for an earlier result. */
function designatedCall(value: unknown, referenceKey: string): number | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== referenceKey) return undefined;
  const call = (value as Record<string, unknown>)[referenceKey];
  return Number.isSafeInteger(call) ? call as number : undefined;
}

/**
 * A copy of the arguments in which each record that stands for a result is a
 * {@link SandboxResultReference}. A loop, not recursion: the program chooses
 * how deep its arguments nest.
 */
function withReferences(args: unknown[], referenceKey: string): unknown[] {
  const root: unknown[] = [];
  const pending: Array<[source: object, copy: object]> = [[args, root]];
  while (pending.length > 0) {
    const [source, copy] = pending.pop()!;
    for (const [key, item] of Object.entries(source)) {
      let value: unknown = item;
      if (typeof item === "object" && item !== null) {
        const call = designatedCall(item, referenceKey);
        if (call !== undefined) value = new SandboxResultReference(call);
        else {
          value = Array.isArray(item) ? [] : {};
          pending.push([item, value as object]);
        }
      }
      // A plain assignment to `__proto__` would set the prototype and drop the value.
      Object.defineProperty(copy, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return root;
}

/** The list of arguments of a call, from the JSON text the guest handed over. */
function argumentsOf(json: string): unknown[] {
  const args: unknown = JSON.parse(json);
  if (!Array.isArray(args)) throw new TypeError("The arguments of a call must be a list.");
  return args;
}

/** What one run needs. Each part was checked by the function that received it from the host. */
interface Run {
  readonly code: string;
  /** Resolved, each constant as the JSON text of its value. */
  readonly surface: EncodedSurface;
  readonly limits: SandboxResourceLimits;
  readonly isolation: SandboxIsolation;
  readonly worker?: URL;
  readonly irreversible?: SandboxOptions["irreversible"];
  readonly onUnsentCalls?: SandboxOptions["onUnsentCalls"];
}

async function execute(
  run: Run,
  invoke: SandboxInvoke,
  callerSignal?: AbortSignal,
): Promise<unknown> {
  const { code, surface: declared, limits, isolation } = run;
  const namespace = declared.namespace;
  // Fresh for each run and never shown to the program, which therefore cannot
  // write a record that designates a result: only the sandbox does.
  const referenceKey = surfaceUsesReferences(declared)
    ? `mcpview-result-${crypto.randomUUID()}`
    : undefined;
  /** The value of the run: a program that returned a result itself yields its reference. */
  const outcome = (value: unknown): unknown => {
    if (referenceKey === undefined || declared.returnedResult !== "reference") return value;
    const call = designatedCall(value, referenceKey);
    return call === undefined ? value : new SandboxResultReference(call);
  };
  callerSignal?.throwIfAborted();
  const controller = new AbortController();
  const signal = controller.signal;
  const abort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", abort, { once: true });
  let wallDeadline = performance.now() + limits.wallMs;
  /** True while an irreversible call runs: the wall clock is stopped. */
  let wallPaused = false;
  /** False until there is a guest to run the program: at once inline, once it reported in a worker. */
  let guestStarted = isolation === "inline";
  /** The host's own errors, by the call that rejected with them. */
  const hostErrors = new Map<number, SandboxHostError>();
  const expire = () =>
    controller.abort(
      guestStarted
        ? new CodeModeError(
          "TIME_LIMIT",
          `The program ran for more than ${limits.wallMs} ms`,
          "Split the work into several runs",
          { context: { limit: "wall", ms: limits.wallMs } },
        )
        // No program ran: the time went into a worker that never reported.
        : workerNotStarted(limits.wallMs),
    );
  let timer = setTimeout(expire, limits.wallMs);
  /** True once the caller aborted or the wall deadline passed, even if the timer could not run. */
  const stopped = () => {
    if (!wallPaused && !signal.aborted && performance.now() >= wallDeadline) expire();
    return signal.aborted;
  };
  /** The arguments of a call as the host receives them: references where the operation asked for them. */
  const asReceived = (operation: string, args: unknown[]): unknown[] =>
    referenceKey !== undefined && declared.operations[operation]?.resultArguments === "reference"
      ? withReferences(args, referenceKey)
      : args;
  /** Irreversible calls the host completed: their result must reach the program. */
  const done = new Set<number>();
  const mustDeliver = (id: number) => done.has(id);
  /** What the host threw when it refused the calls a program left unsent. */
  let refusal: { readonly error: unknown } | undefined;
  const judge = run.onUnsentCalls;
  const unsent = judge && (async (calls: UnsentCall[]): Promise<void> => {
    try {
      // A run that was aborted asks the host nothing more.
      signal.throwIfAborted();
      const received = calls.map(({ operation, args }) => ({
        operation,
        args: asReceived(operation, argumentsOf(args)),
      }));
      // The host may take its time, but no longer than any of its calls: the
      // wall limit and the caller's abort end the wait.
      await untilAborted(Promise.resolve(received).then(judge), signal);
    } catch (error) {
      // The guest's run ends here; the caller gets what the host threw. An
      // abort is not the host's answer: the run ends with the abort's reason.
      if (!signal.aborted) refusal = { error };
      throw unawaitedOperation(namespace, calls.length);
    }
  });
  /** True once the run has settled: nothing is scheduled on its behalf any more. */
  let over = false;
  const call = async (operation: string, args: string, id: number) => {
    /** When the wall clock was stopped for this call, if it was. */
    let pausedAt: number | undefined;
    try {
      const received = asReceived(operation, argumentsOf(args));
      const irreversible = run.irreversible?.(operation, received) === true;
      // The clock is read before it is stopped: a call that arrives after the
      // wall limit is not sent, irreversible or not, and the time the host
      // took to say which it is belongs to the program.
      if (stopped()) throw signal.reason;
      if (irreversible) {
        pausedAt = performance.now();
        wallPaused = true;
        clearTimeout(timer);
      }
      const value = await waitForOperation(
        () => invoke(operation, received, signal, stopped, id),
        signal,
        stopped,
      );
      if (irreversible) done.add(id);
      return value;
    } catch (error) {
      if (error instanceof SandboxHostError) {
        // The program is shown the host's words; the host keeps its object.
        hostErrors.set(id, error);
        throw new HostErrorCarrier(namespace, operation, id, {
          code: error.code,
          message: error.message,
          recovery: error.recovery,
        });
      }
      if (error instanceof CodeModeError) throw error;
      if (signal.aborted) {
        throw new CodeModeError(
          "INTERRUPTED",
          `${namespace}.${operation} was interrupted`,
          "Run the program again if the result is still needed",
        );
      }
      throw operationFailed(namespace, operation);
    } finally {
      if (pausedAt !== undefined) {
        // The time of the call is set aside, then the clock starts again.
        wallPaused = false;
        wallDeadline += performance.now() - pausedAt;
        if (!signal.aborted && !over) {
          timer = setTimeout(expire, Math.max(0, wallDeadline - performance.now()));
        }
      }
    }
  };
  /** The value of a finished run, from the JSON text the guest handed over. */
  const valueOf = (json: string | undefined): unknown =>
    outcome(json === undefined ? undefined : JSON.parse(json));
  try {
    if (isolation === "inline") {
      const quickjs = await untilAborted(newEngine(limits.memoryBytes), signal);
      signal.throwIfAborted();
      const json = await runVm({
        quickjs,
        code,
        surface: declared,
        limits,
        // The same rule as the worker path: one function decides what crosses.
        call: async (operation, args, id) =>
          encodeHostValue(
            namespace,
            operation,
            await call(operation, args, id),
            limits.valueLength,
          ),
        referenceKey,
        unsent,
        mustDeliver,
        // An inline guest holds the event loop, so the wall timer cannot fire: poll it.
        isCancelled: stopped,
      });
      if (stopped()) throw signal.reason;
      return valueOf(json);
    }
    const json = await runInWorker({
      code,
      surface: declared,
      limits,
      call,
      referenceKey,
      worker: run.worker,
      unsent,
      mustDeliver,
      started: () => {
        guestStarted = true;
      },
      signal,
    });
    if (stopped()) throw signal.reason;
    return valueOf(json);
  } catch (error) {
    if (stopped()) throw signal.reason;
    if (refusal) throw refusal.error;
    // A host error the program did not handle is the run's own failure: the
    // context of the carrier names the call, and the host kept the object.
    const hostError = error instanceof CodeModeError &&
        typeof error.context.hostError === "number"
      ? hostErrors.get(error.context.hostError)
      : undefined;
    if (hostError) throw hostError;
    const failure = error instanceof CodeModeError ? error : sandboxFailure();
    // A worker that died leaves provider calls in flight: cancel them, but keep this outcome.
    if (failure.code === "SANDBOX_FAILED") controller.abort(failure);
    throw failure;
  } finally {
    over = true;
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abort);
  }
}

/**
 * Run a function body in an isolated QuickJS context, against the surface the
 * host declares. Only JSON and the declared operations cross into the host.
 * Host operations run one at a time, in the order the program started them: an
 * operation starts when the program awaits its call, or as soon as it is
 * called if it is declared `start: "on-call"`. Their time does not count as
 * guest CPU.
 *
 * Once the program has finished, none of its code runs and no call it left
 * waiting is sent. If it finished normally with such calls, the host decides
 * through `onUnsentCalls`; without it the run fails with `UNAWAITED_OPERATION`.
 * Only a call of an `"on-call"` operation, which the program did not have to
 * wait for, is still delivered.
 *
 * The promise rejects with:
 * - a RangeError, before anything runs, for what the host itself got wrong: an
 *   option, a limit, the surface, or a constant that is not JSON;
 * - the caller signal's reason, when the caller aborts;
 * - the host's own {@link SandboxHostError}, when an operation rejected with
 *   one and the program did not handle it;
 * - a {@link CodeModeError} in every other case.
 *
 * An operation that rejects with a `CodeModeError` or a `SandboxHostError`
 * shows it to the program. Any other rejection reaches the program as
 * `OPERATION_FAILED`, without its message.
 *
 * The promise resolves with the JSON value the program returned, and with
 * `undefined` when it returned nothing: a forgotten `return` is not a `null`.
 *
 * @example
 * ```ts
 * const total = await runSandboxProgram(
 *   "const order = await shop.getOrder(shop.params.id); return order.total;",
 *   {
 *     namespace: "shop",
 *     constants: { params: { id: 1042 } },
 *     operations: { getOrder: { budget: "reads" } },
 *     budgets: { reads: 12 },
 *   },
 *   (operation, args) => myHost(operation, args),
 * );
 * ```
 */
export async function runSandboxProgram(
  code: string,
  surface: SandboxSurface,
  invoke: SandboxInvoke,
  callerSignal?: AbortSignal,
  options: SandboxOptions = {},
): Promise<unknown> {
  assertProgramSource(code);
  const isolation = options.isolation ?? "worker";
  assertSandboxIsolation(isolation, options.worker);
  for (const name of ["irreversible", "onUnsentCalls"] as const) {
    if (options[name] !== undefined && typeof options[name] !== "function") {
      throw new RangeError(`The Code Mode ${name} option must be a function.`);
    }
  }
  const limits = resolveSandboxResourceLimits(options.limits);
  return await execute(
    {
      code,
      surface: withJsonConstants(resolveSandboxSurface(surface), limits.valueLength),
      limits,
      isolation,
      worker: options.worker,
      irreversible: options.irreversible,
      onUnsentCalls: options.onUnsentCalls,
    },
    invoke,
    callerSignal,
  );
}

// Compose's own chain: its surface, its two call budgets and its params.

/** Limits of a program of Compose's chain: the resource limits and its two call budgets. */
export interface SandboxLimits extends SandboxResourceLimits {
  /** `listSnippets` and `runSnippet` calls: upstream, possibly side-effecting work. */
  readonly providerCalls: number;
  /** `panel` and `sync` calls: board choices kept in host memory. */
  readonly boardOperations: number;
}

/** Default limits of a program of Compose's chain. */
export const CODE_MODE_LIMITS: SandboxLimits = Object.freeze({
  cpuMs: SANDBOX_RESOURCE_LIMITS.cpuMs,
  wallMs: SANDBOX_RESOURCE_LIMITS.wallMs,
  memoryBytes: SANDBOX_RESOURCE_LIMITS.memoryBytes,
  stackBytes: SANDBOX_RESOURCE_LIMITS.stackBytes,
  providerCalls: 16,
  boardOperations: 48,
  valueLength: SANDBOX_RESOURCE_LIMITS.valueLength,
});

/**
 * Resolve and validate the limits of Compose's chain. Throws a RangeError for
 * a value that is not a positive integer, or out of range.
 *
 * @example
 * ```ts
 * const limits = resolveSandboxLimits({ providerCalls: 4 });
 * ```
 */
export function resolveSandboxLimits(overrides: Partial<SandboxLimits> = {}): SandboxLimits {
  const limits = { ...CODE_MODE_LIMITS, ...given(overrides) };
  assertPositiveIntegers(limits);
  assertResourceRanges(limits);
  return Object.freeze(limits);
}

/** Options of {@link runProgram}. */
export interface SnippetProgramOptions {
  readonly isolation?: SandboxIsolation;
  /** Override some of {@link CODE_MODE_LIMITS}. */
  readonly limits?: Partial<SandboxLimits>;
}

/** What Compose's own chain exposes to a program: the four operations of ADR 0006. */
function snippetSurface(
  params: Record<string, unknown>,
  providerCalls: number,
  boardOperations: number,
): SandboxSurface {
  return {
    namespace: "api",
    constants: { params },
    operations: {
      listSnippets: { budget: "provider" },
      runSnippet: { budget: "provider" },
      panel: { budget: "board" },
      sync: { budget: "board" },
    },
    budgets: { provider: providerCalls, board: boardOperations },
  };
}

/** A JSON copy of the params, identical in both isolations. */
function jsonParams(params: unknown, limit: number): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(encodeValue(params ?? {}, limit));
  } catch {
    value = undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CodeModeError(
      "PARAMS_INVALID",
      `params must be a JSON object within ${limit} characters`,
      "Pass a smaller plain object",
      { context: { limit } },
    );
  }
  return value as Record<string, unknown>;
}

/**
 * Run a program against Compose's own surface: `api.params` and the four
 * snippet operations of ADR 0006. See {@link runSandboxProgram} for the rules.
 *
 * @example
 * ```ts
 * const value = await runProgram(
 *   "const r = await api.runSnippet('cad', 'plate-stl', {}); return r.value;",
 *   {},
 *   (operation, args) => myHost(operation, args),
 * );
 * ```
 */
export async function runProgram(
  code: string,
  params: Record<string, unknown>,
  invoke: SandboxInvoke,
  callerSignal?: AbortSignal,
  options: SnippetProgramOptions = {},
): Promise<unknown> {
  assertProgramSource(code);
  const isolation = options.isolation ?? "worker";
  assertSandboxIsolation(isolation);
  const { providerCalls, boardOperations, ...limits } = resolveSandboxLimits(options.limits);
  const input = jsonParams(params, limits.valueLength);
  const value = await execute(
    {
      code,
      surface: withJsonConstants(
        resolveSandboxSurface(snippetSurface(input, providerCalls, boardOperations)),
        limits.valueLength,
      ),
      limits,
      isolation,
    },
    invoke,
    callerSignal,
  );
  // The chain reports a program that returned nothing as null, as it always did.
  return value === undefined ? null : value;
}
