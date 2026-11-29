/**
 * Run a Code Mode program: QuickJS isolation, resource limits, cancellation and
 * machine-readable errors. By default the guest runs in a worker, so a
 * CPU-bound program cannot block the host's event loop.
 *
 * @module code-mode/sandbox
 */

import { getQuickJS } from "quickjs-emscripten";
import { CodeModeError } from "./errors.ts";
import {
  CODE_MODE_LIMITS,
  encodeValue,
  maxCodeLength,
  runVm,
  type SandboxLimits,
} from "./sandbox-core.ts";
import { runInWorker, workerIsolationUnavailable } from "./worker-host.ts";

export {
  CODE_MODE_LIMITS,
  encodeValue,
  maxCodeLength,
  type SandboxLimits,
} from "./sandbox-core.ts";

/**
 * Where the guest runs. `worker` (default) keeps the host responsive during a
 * CPU-bound program. `inline` runs it on the calling thread, for runtimes or
 * bundles without workers; a guest can then block that thread for up to
 * `cpuMs`.
 */
export type SandboxIsolation = "worker" | "inline";

/** Options of {@link runProgram}. */
export interface SandboxOptions {
  readonly isolation?: SandboxIsolation;
  /** Override some of {@link CODE_MODE_LIMITS}. Each value must be a positive integer; `memoryBytes` must be at least 64 KiB and `stackBytes` at least 16 KiB. */
  readonly limits?: Partial<SandboxLimits>;
}

/**
 * Resolve and validate limits. Throws a RangeError for a value that is not a
 * positive integer.
 */
export function resolveSandboxLimits(overrides: Partial<SandboxLimits> = {}): SandboxLimits {
  const limits = { ...CODE_MODE_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`Code Mode limit ${name} must be a positive integer.`);
    }
  }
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
 * worker module itself; the worker also needs read access to the `code-mode`
 * directory and to the QuickJS WASM file, which surface as `SANDBOX_FAILED` on
 * the first run.
 *
 * @example
 * ```ts
 * assertSandboxIsolation("worker");
 * ```
 */
export function assertSandboxIsolation(isolation: SandboxIsolation): void {
  if (isolation !== "worker" && isolation !== "inline") {
    throw new RangeError('Code Mode isolation must be "worker" or "inline".');
  }
  if (isolation === "inline") return;
  const reason = workerIsolationUnavailable();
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
 * Run a function body in an isolated QuickJS context. Only JSON and explicit
 * snippet operations cross into the host. Host operations run one at a time,
 * when the guest awaits them; their time does not count as guest CPU.
 *
 * Failures are {@link CodeModeError}s, except that a caller abort rejects with
 * the caller signal's reason. `invoke` should reject with a CodeModeError;
 * any other rejection reaches the guest as `OPERATION_FAILED`, without its
 * message.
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
  invoke: (
    operation: string,
    args: unknown[],
    signal: AbortSignal,
    /** True once the caller aborted or the wall deadline passed: check it right before any effect. */
    stopped: () => boolean,
  ) => Promise<unknown>,
  callerSignal?: AbortSignal,
  options: SandboxOptions = {},
): Promise<unknown> {
  if (typeof code !== "string" || !code.trim() || code.length > maxCodeLength) {
    throw new CodeModeError(
      "INVALID_INPUT",
      `Supply a JavaScript function body of 1 to ${maxCodeLength} characters`,
      "Send a shorter function body",
      { context: { limit: maxCodeLength } },
    );
  }
  const isolation = options.isolation ?? "worker";
  assertSandboxIsolation(isolation);
  const limits = resolveSandboxLimits(options.limits);
  const input = jsonParams(params, limits.valueLength);
  callerSignal?.throwIfAborted();
  const controller = new AbortController();
  const signal = controller.signal;
  const abort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", abort, { once: true });
  const wallDeadline = performance.now() + limits.wallMs;
  const expire = () =>
    controller.abort(
      new CodeModeError(
        "TIME_LIMIT",
        `The program ran for more than ${limits.wallMs} ms`,
        "Split the work into several execute calls",
        { context: { limit: "wall", ms: limits.wallMs } },
      ),
    );
  const timer = setTimeout(expire, limits.wallMs);
  /** True once the caller aborted or the wall deadline passed, even if the timer could not run. */
  const stopped = () => {
    if (!signal.aborted && performance.now() >= wallDeadline) expire();
    return signal.aborted;
  };
  const call = async (operation: string, args: unknown[]) => {
    try {
      return await waitForOperation(
        () => invoke(operation, args, signal, stopped),
        signal,
        stopped,
      );
    } catch (error) {
      if (error instanceof CodeModeError) throw error;
      if (signal.aborted) {
        throw new CodeModeError(
          "INTERRUPTED",
          `api.${operation} was interrupted`,
          "Run the program again if the result is still needed",
        );
      }
      throw new CodeModeError(
        "OPERATION_FAILED",
        `api.${operation} failed`,
        "Check the arguments, then retry once",
        { context: { operation } },
      );
    }
  };
  try {
    if (isolation === "inline") {
      const quickjs = await untilAborted(getQuickJS(), signal);
      signal.throwIfAborted();
      const value = await runVm({
        quickjs,
        code,
        params: input,
        limits,
        call,
        // An inline guest holds the event loop, so the wall timer cannot fire: poll it.
        isCancelled: stopped,
      });
      if (stopped()) throw signal.reason;
      return value;
    }
    const value = await runInWorker({ code, params: input, limits, call, signal });
    if (stopped()) throw signal.reason;
    return value;
  } catch (error) {
    if (stopped()) throw signal.reason;
    const failure = error instanceof CodeModeError ? error : new CodeModeError(
      "SANDBOX_FAILED",
      "The sandbox failed while running the program",
      "Run the program again",
    );
    // A worker that died leaves provider calls in flight: cancel them, but keep this outcome.
    if (failure.code === "SANDBOX_FAILED") controller.abort(failure);
    throw failure;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abort);
  }
}
