/**
 * QuickJS driver for Code Mode programs. Runs identically on the main thread
 * and inside a worker: it has no runtime-specific code and reaches the host only
 * through the `call` function it is given.
 *
 * @module code-mode/sandbox-core
 */

import { type QuickJSHandle, type QuickJSWASMModule, Scope } from "quickjs-emscripten";
import { CodeModeError } from "./errors.ts";

/** Resource limits of one program. */
export interface SandboxLimits {
  /** Guest CPU time. Time spent waiting for host operations is not counted. */
  readonly cpuMs: number;
  /** Wall-clock time of the whole program, host operations included. */
  readonly wallMs: number;
  readonly memoryBytes: number;
  readonly stackBytes: number;
  /** `listSnippets` and `runSnippet` calls: upstream, possibly side-effecting work. */
  readonly providerCalls: number;
  /** `panel` and `sync` calls: board choices kept in host memory. */
  readonly boardOperations: number;
  /** Maximum length, in UTF-16 code units, of the JSON text of a value crossing the sandbox boundary. */
  readonly valueLength: number;
}

/** Default limits of a Code Mode program. */
export const CODE_MODE_LIMITS: SandboxLimits = Object.freeze({
  cpuMs: 2_000,
  wallMs: 30_000,
  memoryBytes: 12 * 1024 * 1024,
  stackBytes: 192 * 1024,
  providerCalls: 16,
  boardOperations: 48,
  valueLength: 128 * 1024,
});

/** Maximum source length accepted by the code-mode execute tool. */
export const maxCodeLength = 16_384;

const PROVIDER_OPERATIONS: ReadonlySet<string> = new Set(["listSnippets", "runSnippet"]);
const BOARD_OPERATIONS: ReadonlySet<string> = new Set(["panel", "sync"]);

/** Serialize data crossing the QuickJS boundary within the supplied limit. */
export function encodeValue(value: unknown, limit = CODE_MODE_LIMITS.valueLength): string {
  const text = JSON.stringify(value);
  if (text === undefined || text.length > limit) {
    throw new RangeError("Expected a JSON value within the size limit.");
  }
  return text;
}

/** The error for a host result that exceeds the JSON limit of the boundary. */
export function receiptTooLarge(limit: number): CodeModeError {
  return new CodeModeError(
    "RECEIPT_TOO_LARGE",
    `The operation returned more than ${limit} characters of JSON`,
    "Select a smaller result",
    { context: { limit } },
  );
}

/** Constant text: the message is the engine's, but a program could forge it. */
function resourceLimitFor(limits: SandboxLimits, limit: string): CodeModeError {
  const memory = limit === "memory";
  return new CodeModeError(
    "RESOURCE_LIMIT",
    memory
      ? `The program used more than ${limits.memoryBytes} bytes of memory`
      : `The program used more than ${limits.stackBytes} bytes of stack`,
    memory ? "Process less data per run" : "Avoid deep recursion",
    { context: { limit, bytes: memory ? limits.memoryBytes : limits.stackBytes } },
  );
}

/** Inputs of {@link runVm}. */
export interface RunVmOptions {
  readonly quickjs: QuickJSWASMModule;
  readonly code: string;
  readonly params: Record<string, unknown>;
  readonly limits: SandboxLimits;
  /** Perform one host operation. Rejections should be {@link CodeModeError}s. */
  call(operation: string, args: unknown[]): Promise<unknown>;
  /** Polled by the QuickJS interrupt handler and between host operations. */
  isCancelled(): boolean;
}

const GUEST_ERROR_FACTORY = `(() => {
  "use strict";
  const define = Object.defineProperty, freeze = Object.freeze, parse = JSON.parse;
  class CodeModeError extends Error {
    constructor(record) {
      super(record.message);
      define(this, "name", { value: "CodeModeError", writable: true, configurable: true });
      this.code = record.code;
      this.recovery = record.recovery;
      this.context = freeze(record.context);
      define(this, "ref", { value: record.ref });
    }
  }
  return (json) => new CodeModeError(parse(json));
})()`;

function guestProgram(code: string): string {
  // Each api call is a lazy thenable: it reaches the host only when awaited,
  // so an operation the program forgets to await never runs.
  return `(() => {
  const declare = globalThis.__declare, start = globalThis.__start, params = globalThis.__params;
  delete globalThis.__declare;
  delete globalThis.__start;
  delete globalThis.__params;
  const freeze = Object.freeze;
  const lazy = (id) => {
    let promise;
    const run = () => (promise ??= start(id));
    return freeze({
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
      catch: (onRejected) => run().catch(onRejected),
      finally: (onFinally) => run().finally(onFinally),
    });
  };
  const operation = (name) => (...args) => lazy(declare(name, args));
  const api = freeze({
    params,
    listSnippets: operation("listSnippets"),
    runSnippet: operation("runSnippet"),
    panel: operation("panel"),
    sync: operation("sync"),
  });
  return (async function(api) { "use strict";\n${code}\n})(api);
})()`;
}

/** Error names a program may report. Any other name is reported as `Error`. */
const STANDARD_ERROR_NAMES: ReadonlySet<string> = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "InternalError",
  "AggregateError",
  "CodeModeError",
]);

/** Messages QuickJS itself uses when a program reaches its memory or stack limit. */
const ENGINE_LIMITS = new Map([["out of memory", "memory"], ["stack overflow", "stack"]]);

function cap(text: string, length: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

/**
 * Run a function body in an isolated QuickJS context. Only JSON and the four
 * `api` operations cross into the host. Failures are {@link CodeModeError}s.
 *
 * @example
 * ```ts
 * const value = await runVm({
 *   quickjs: await getQuickJS(),
 *   code: "return api.params.n * 2;",
 *   params: { n: 21 },
 *   limits: CODE_MODE_LIMITS,
 *   call: () => Promise.reject(new Error("unused")),
 *   isCancelled: () => false,
 * });
 * ```
 */
export function runVm(options: RunVmOptions): Promise<unknown> {
  const { quickjs, code, params, limits, call, isCancelled } = options;
  return Scope.withScopeAsync(async (scope) => {
    const keep = <T extends QuickJSHandle>(handle: T): T => scope.manage(handle);
    const vm = scope.manage(quickjs.newContext());
    let cpuDeadline = performance.now() + limits.cpuMs;
    let cpuExpired = false;
    vm.runtime.setMemoryLimit(limits.memoryBytes);
    vm.runtime.setMaxStackSize(limits.stackBytes);
    vm.runtime.setInterruptHandler(() => {
      if (isCancelled()) return true;
      if (performance.now() >= cpuDeadline) cpuExpired = true;
      return cpuExpired;
    });

    function halted(): CodeModeError | undefined {
      if (isCancelled()) {
        return new CodeModeError(
          "INTERRUPTED",
          "The program was stopped before it finished",
          "Run it again if the result is still needed",
        );
      }
      if (cpuExpired || performance.now() >= cpuDeadline) {
        return new CodeModeError(
          "TIME_LIMIT",
          `The program used its ${limits.cpuMs} ms of CPU time`,
          "Do less work per run, or split it into several execute calls",
          { context: { limit: "cpu", ms: limits.cpuMs } },
        );
      }
      return undefined;
    }

    const stringify = keep(vm.unwrapResult(vm.evalCode("JSON.stringify.bind(JSON)")));
    const parse = keep(vm.unwrapResult(vm.evalCode("JSON.parse.bind(JSON)")));
    const makeError = keep(vm.unwrapResult(vm.evalCode(GUEST_ERROR_FACTORY)));

    /** Errors handed to the guest, so an uncaught one maps back to the host record. */
    const records: Array<{ error: CodeModeError; handle: QuickJSHandle }> = [];
    const declared = new Map<number, { operation: string; args: unknown[] }>();
    const pending: Array<() => Promise<void>> = [];
    let nextId = 0;
    let providerCalls = 0;
    let boardOperations = 0;

    function readJson(handle: QuickJSHandle, fail: () => CodeModeError): unknown {
      const result = vm.callFunction(stringify, vm.undefined, handle);
      if (result.error) {
        // Serializing can exhaust the engine's own stack or memory (a recursive
        // `toJSON`): that is the program's resource limit, not an invalid value.
        const limit = engineLimit(result.error);
        result.error.dispose();
        throw halted() ?? limit ?? fail();
      }
      const encoded = result.value;
      try {
        if (vm.typeof(encoded) !== "string") throw fail();
        const text = vm.getString(encoded);
        if (text.length > limits.valueLength) throw fail();
        return JSON.parse(text);
      } finally {
        encoded.dispose();
      }
    }

    function toGuest(value: unknown): QuickJSHandle {
      const text = JSON.stringify(value ?? null);
      if (text.length > limits.valueLength) throw receiptTooLarge(limits.valueLength);
      const encoded = vm.newString(text);
      let result: ReturnType<typeof vm.callFunction>;
      try {
        result = vm.callFunction(parse, vm.undefined, encoded);
      } finally {
        encoded.dispose();
      }
      if (result.error) {
        // Decoding can exhaust the engine's own memory or stack: that is the
        // program's resource limit, not a failure of the host operation.
        const failure = fromGuest(keep(result.error));
        if (failure.code !== "GUEST_ERROR") throw failure;
        throw new Error("The host value could not be decoded");
      }
      return keep(result.value);
    }

    /**
     * A guest error object for this host error. The host keeps the handle to
     * recognise the object later; pass `.dup()` where QuickJS takes ownership.
     */
    function guestError(error: CodeModeError): QuickJSHandle {
      const json = vm.newString(JSON.stringify({
        message: error.message,
        code: error.code,
        recovery: error.recovery,
        context: error.context,
        ref: records.length,
      }));
      try {
        const handle = keep(vm.unwrapResult(vm.callFunction(makeError, vm.undefined, json)));
        records.push({ error, handle });
        return handle;
      } finally {
        json.dispose();
      }
    }

    function readString(handle: QuickJSHandle, key: string): string | undefined {
      try {
        const value = vm.getProp(handle, key);
        try {
          return vm.typeof(value) === "string" ? vm.getString(value) : undefined;
        } finally {
          value.dispose();
        }
      } catch {
        return undefined;
      }
    }

    /** The resource-limit error for an engine failure such as `stack overflow`, if it is one. */
    function engineLimit(handle: QuickJSHandle): CodeModeError | undefined {
      if (vm.typeof(handle) !== "object" || readString(handle, "name") !== "InternalError") {
        return undefined;
      }
      const limit = ENGINE_LIMITS.get(readString(handle, "message") ?? "");
      return limit ? resourceLimitFor(limits, limit) : undefined;
    }

    /** Map a value thrown inside the guest to a host error. */
    function fromGuest(handle: QuickJSHandle): CodeModeError {
      const stop = halted();
      if (stop) return stop;
      let name = "Error";
      let message = "";
      if (vm.typeof(handle) === "object") {
        try {
          const refHandle = vm.getProp(handle, "ref");
          try {
            if (vm.typeof(refHandle) === "number") {
              // Only the very object the host created maps back to its record.
              const record = records[vm.getNumber(refHandle)];
              if (record && vm.sameValue(record.handle, handle)) return record.error;
            }
          } finally {
            refHandle.dispose();
          }
        } catch {
          // A hostile getter: fall through to an untyped guest error.
        }
        const guestName = readString(handle, "name");
        if (guestName && STANDARD_ERROR_NAMES.has(guestName)) name = guestName;
        message = readString(handle, "message") ?? "";
        // Reading a property runs guest getters: they may have crossed the limits.
        const late = halted();
        if (late) return late;
      } else if (vm.typeof(handle) === "string") {
        message = vm.getString(handle);
      }
      const limit = name === "InternalError" ? ENGINE_LIMITS.get(message) : undefined;
      if (limit) return resourceLimitFor(limits, limit);
      // The guest can only see values the model may also see (it can return
      // them), so its own error text is safe to report, capped.
      return new CodeModeError(
        "GUEST_ERROR",
        message ? `The program threw ${name}: ${cap(message, 300)}` : `The program threw ${name}`,
        "Fix the program and run it again",
        { context: { name } },
      );
    }

    const declare = keep(vm.newFunction("declare", (nameHandle, argsHandle) => {
      const operation = vm.typeof(nameHandle) === "string" ? vm.getString(nameHandle) : "";
      const provider = PROVIDER_OPERATIONS.has(operation);
      if (!provider && !BOARD_OPERATIONS.has(operation)) {
        return {
          error: guestError(
            new CodeModeError(
              "ARGUMENT_INVALID",
              "Unknown api operation",
              "Use api.listSnippets, api.runSnippet, api.panel or api.sync",
            ),
          ).dup(),
        };
      }
      const used = provider ? ++providerCalls : ++boardOperations;
      const limit = provider ? limits.providerCalls : limits.boardOperations;
      if (used > limit) {
        return {
          error: guestError(
            new CodeModeError(
              "OPERATION_LIMIT",
              provider
                ? `A program can make at most ${limit} provider calls (listSnippets and runSnippet)`
                : `A program can make at most ${limit} board operations (panel and sync)`,
              "Split the work into several execute calls, or save the chain and replay it",
              { context: { budget: provider ? "provider" : "board", limit } },
            ),
          ).dup(),
        };
      }
      let args: unknown;
      try {
        args = readJson(argsHandle, () =>
          new CodeModeError(
            "ARGUMENT_INVALID",
            `The arguments of api.${operation} are not JSON within ${limits.valueLength} characters`,
            "Pass plain JSON values",
            { context: { operation, limit: limits.valueLength } },
          ));
      } catch (error) {
        return { error: guestError(error as CodeModeError).dup() };
      }
      if (!Array.isArray(args)) {
        return {
          error: guestError(
            new CodeModeError(
              "ARGUMENT_INVALID",
              `The arguments of api.${operation} did not serialize as a list`,
              "Do not override Array.prototype.toJSON",
              { context: { operation } },
            ),
          ).dup(),
        };
      }
      const id = nextId++;
      // Arguments are copied now, so later changes by the program do not reach the host.
      declared.set(id, { operation, args: args as unknown[] });
      return vm.newNumber(id);
    }));

    const start = keep(vm.newFunction("start", (idHandle) => {
      const id = vm.typeof(idHandle) === "number" ? vm.getNumber(idHandle) : -1;
      const entry = declared.get(id);
      if (!entry) {
        return {
          error: guestError(
            new CodeModeError("ARGUMENT_INVALID", "Unknown operation", "Await each api call once"),
          ).dup(),
        };
      }
      declared.delete(id);
      const deferred = scope.manage(vm.newPromise());
      pending.push(async () => {
        try {
          // Only the wait for the host is excluded from guest CPU time: credit it back
          // before QuickJS parses the result or runs the settlement.
          const before = performance.now();
          let value: unknown;
          try {
            value = await call(entry.operation, entry.args);
          } finally {
            cpuDeadline += performance.now() - before;
          }
          deferred.resolve(toGuest(value));
        } catch (error) {
          deferred.reject(guestError(
            error instanceof CodeModeError ? error : new CodeModeError(
              "OPERATION_FAILED",
              `api.${entry.operation} failed`,
              "Check the arguments, then retry once",
              { context: { operation: entry.operation } },
            ),
          ));
        }
      });
      return deferred.handle.dup();
    }));

    vm.setProp(vm.global, "__declare", declare);
    vm.setProp(vm.global, "__start", start);
    vm.setProp(vm.global, "__params", toGuest(params));

    const evaluated = vm.evalCode(guestProgram(code), "mcpview-code-mode.js", { type: "global" });
    if (evaluated.error) throw fromGuest(keep(evaluated.error));
    const promise = keep(evaluated.value);

    let result: { value: unknown } | { failure: unknown } | undefined;
    for (;;) {
      const stop = halted();
      if (stop) throw stop;
      const state = vm.getPromiseState(promise);
      if (state.type !== "pending") {
        const settled = state.type === "fulfilled" ? state.value : state.error;
        // A call the program started (its `then` ran) is committed, like an
        // in-flight promise: it runs before the program completes, even when
        // Promise.race or a failed Promise.all moved on, or the program returned
        // without awaiting it. Their handlers run too.
        if (vm.runtime.hasPendingJob() || pending.length) {
          settled.dispose();
          if (vm.runtime.hasPendingJob()) {
            const job = vm.runtime.executePendingJobs(1);
            if (job.error) job.error.dispose();
          } else await pending.shift()!();
          continue;
        }
        keep(settled);
        if (state.type === "rejected") throw fromGuest(settled);
        // Serialize once, before the final checks: `toJSON` is guest code and may start
        // or declare calls. Loop again so those are drained and counted like the rest.
        if (!result) {
          // A failed serialization is kept, not thrown: calls `toJSON` started still
          // run before the program completes, then the failure is reported.
          try {
            result = {
              value: vm.typeof(settled) === "undefined"
                ? null
                : readJson(settled, () =>
                  new CodeModeError(
                    "RESULT_INVALID",
                    `The program must return JSON within ${limits.valueLength} characters`,
                    "Return a small JSON summary",
                    { context: { limit: limits.valueLength } },
                  )),
            };
          } catch (failure) {
            result = { failure };
          }
          continue;
        }
        if ("failure" in result) throw result.failure;
        // Only calls that were never started are left: nothing triggered them.
        const unawaited = declared.size;
        if (unawaited) {
          throw new CodeModeError(
            "UNAWAITED_OPERATION",
            `The program finished with ${unawaited} api ${
              unawaited === 1 ? "call" : "calls"
            } it never awaited. They did not run`,
            "Put await before every api call, or pass them to Promise.all",
            { context: { count: unawaited } },
          );
        }
        return result.value;
      }
      if (vm.runtime.hasPendingJob()) {
        const job = vm.runtime.executePendingJobs(1);
        if (job.error) throw fromGuest(keep(job.error));
      } else if (pending.length) {
        await pending.shift()!();
      } else {
        throw new CodeModeError(
          "GUEST_STALLED",
          "The program is waiting on a promise that nothing will resolve",
          "Only await api calls and promises the program resolves itself",
        );
      }
    }
  });
}
