/**
 * QuickJS driver for Code Mode programs. Runs identically on the main thread
 * and inside a worker: it has no runtime-specific code and reaches the host only
 * through the `call` function it is given.
 *
 * @module code-mode/sandbox-core
 */

import { type QuickJSHandle, type QuickJSWASMModule, Scope } from "quickjs-emscripten";
import { CodeModeError } from "./errors.ts";
import { resolveSandboxSurface, type SandboxSurface, surfaceUsesReferences } from "./surface.ts";

/**
 * Resource limits of one program. How many calls it may make is not one of
 * them: call counts are the budgets of its surface.
 */
export interface SandboxResourceLimits {
  /** Guest CPU time. Time spent waiting for host operations is not counted. */
  readonly cpuMs: number;
  /** Wall-clock time of the whole program, host operations included. */
  readonly wallMs: number;
  readonly memoryBytes: number;
  readonly stackBytes: number;
  /** Maximum length, in UTF-16 code units, of the JSON text of a value crossing the sandbox boundary. */
  readonly valueLength: number;
}

/** Default resource limits of a program. */
export const SANDBOX_RESOURCE_LIMITS: SandboxResourceLimits = Object.freeze({
  cpuMs: 2_000,
  wallMs: 30_000,
  memoryBytes: 12 * 1024 * 1024,
  stackBytes: 192 * 1024,
  valueLength: 128 * 1024,
});

/** Maximum length of a program's source, in UTF-16 code units. */
export const maxCodeLength = 16_384;

/** Serialize data crossing the QuickJS boundary within the supplied limit. */
export function encodeValue(value: unknown, limit = SANDBOX_RESOURCE_LIMITS.valueLength): string {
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

/** The error for a host operation that rejected with nothing the program may read. */
export function operationFailed(namespace: string, operation: string): CodeModeError {
  return new CodeModeError(
    "OPERATION_FAILED",
    `${namespace}.${operation} failed`,
    "Check the arguments, then retry once",
    { context: { operation } },
  );
}

/**
 * The JSON text of a host operation's result, as it crosses into the program.
 * Throws the error the program is given instead when the value is not JSON or
 * exceeds the limit. This is the host's own serialization, outside the engine:
 * a getter that throws, a cycle or even the host's stack running out fails the
 * operation, and is no fault of the engine.
 */
export function encodeHostValue(
  namespace: string,
  operation: string,
  value: unknown,
  limit: number,
): string {
  let text: string | undefined;
  try {
    // `undefined` is what a host operation with nothing to say returns.
    text = JSON.stringify(value ?? null);
  } catch {
    text = undefined;
  }
  if (text === undefined) {
    throw new CodeModeError(
      "OPERATION_FAILED",
      `${namespace}.${operation} returned a value that is not JSON`,
      "Return plain JSON from the host operation",
      { context: { operation } },
    );
  }
  if (text.length > limit) throw receiptTooLarge(limit);
  return text;
}

/** The error for a run the sandbox itself could not carry through. */
export function sandboxFailure(): CodeModeError {
  return new CodeModeError(
    "SANDBOX_FAILED",
    "The sandbox failed while running the program",
    "Run the program again",
  );
}

/** A call a program made that never reached the host. */
export interface UnsentCall {
  readonly operation: string;
  /** Its arguments, copied when the call was made. */
  readonly args: unknown[];
}

/** The error for a program that finished with calls it did not wait for. */
export function unawaitedOperation(namespace: string, count: number): CodeModeError {
  return new CodeModeError(
    "UNAWAITED_OPERATION",
    `The program finished with ${count} ${namespace} ${
      count === 1 ? "call" : "calls"
    } it did not wait for. They were not sent`,
    `Put await before every ${namespace} call, or pass them to Promise.all; use Promise.allSettled when one of them may fail`,
    { context: { count } },
  );
}

/** Constant text: the message is the engine's, but a program could forge it. */
function resourceLimitFor(limits: SandboxResourceLimits, limit: string): CodeModeError {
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

/** What a program sees of a host's own error. */
export interface HostErrorShown {
  readonly code: string;
  readonly message: string;
  readonly recovery: string;
}

/**
 * How a host's own error travels through the sandbox. The program sees
 * `shown`. The run fails with this carrier, whose context names the call, so
 * the host finds the original error it kept: only the object the sandbox
 * handed to the program maps back to it, never one the program built.
 */
export class HostErrorCarrier extends CodeModeError {
  readonly shown: HostErrorShown;

  constructor(namespace: string, operation: string, call: number, shown: HostErrorShown) {
    const plain = operationFailed(namespace, operation);
    super(plain.code, plain.detail, plain.recovery, { context: { operation, hostError: call } });
    this.shown = shown;
  }
}

/**
 * True for the host's own stack overflow. The engine's native functions (JSON
 * serialization of deeply nested data, for one) recurse on the host's stack,
 * which QuickJS's stack limit does not measure: the host then throws through
 * the engine instead of the engine raising its own `stack overflow`.
 */
function isNativeStackOverflow(error: unknown): boolean {
  return error instanceof RangeError && /call stack|recursion/i.test(error.message);
}

function nativeStackExhausted(): CodeModeError {
  return new CodeModeError(
    "RESOURCE_LIMIT",
    "The program nested data or calls deeper than the engine can follow",
    "Avoid deep recursion and deeply nested data",
    { context: { limit: "stack" } },
  );
}

/** Inputs of {@link runVm}. */
export interface RunVmOptions {
  readonly quickjs: QuickJSWASMModule;
  readonly code: string;
  /** What the program receives. Validated again here; its constants must already be JSON. */
  readonly surface: SandboxSurface;
  readonly limits: SandboxResourceLimits;
  /**
   * Perform one host operation. `id` identifies this call within the run.
   * Rejections should be {@link CodeModeError}s.
   */
  call(operation: string, args: unknown[], id: number): Promise<unknown>;
  /**
   * The key of the record that stands for an earlier result: `{ [key]: id }`.
   * Required when the surface uses references. The program never sees it, so
   * it cannot write such a record itself.
   */
  readonly referenceKey?: string;
  /**
   * Called when the engine is left in a state nobody can vouch for (the host's
   * stack overflowed inside it, or it could not release the program). The VM
   * is then abandoned, not disposed: the caller should stop reusing the engine.
   * The run still settles with its own outcome.
   */
  onEngineFault?(): void;
  /**
   * True when the host completed call `id` and its effect cannot be undone. A
   * result of such a call that cannot be handed to the program ends the run:
   * the program is not given a failure it could answer by calling again.
   */
  mustDeliver?(id: number): boolean;
  /**
   * Decide about the calls a program that finished normally did not wait for.
   * They were not sent. Resolve to let the program's value stand; reject with
   * a {@link CodeModeError} to fail the run. Without it the run fails with
   * `UNAWAITED_OPERATION`.
   */
  unsent?(calls: UnsentCall[]): Promise<void>;
  /** Polled by the QuickJS interrupt handler and between host operations. */
  isCancelled(): boolean;
}

const GUEST_ERROR_FACTORY = `(() => {
  "use strict";
  const define = Object.defineProperty, freeze = Object.freeze, parse = JSON.parse;
  // Every property is defined on the error itself, never assigned: an
  // assignment would go through whatever the program put on Error.prototype.
  const own = (error, name, value, enumerable) =>
    define(error, name, { value, writable: true, enumerable, configurable: true });
  class CodeModeError extends Error {
    constructor(record) {
      super();
      own(this, "message", record.message, false);
      own(this, "name", "CodeModeError", false);
      own(this, "code", record.code, true);
      own(this, "recovery", record.recovery, true);
      own(this, "context", freeze(record.context), true);
      define(this, "ref", { value: record.ref });
    }
  }
  return (json) => new CodeModeError(parse(json));
})()`;

/**
 * The program, compiled on its own: it is not nested in the scope that builds
 * its surface, so it reaches nothing but the object it receives.
 */
function guestProgram(code: string, namespace: string): string {
  return `(async function(${namespace}) { "use strict";\n${code}\n})`;
}

/**
 * Builds the frozen object a program receives (its constants, then its
 * operations) and the three functions the host keeps to recognise results.
 * `operations` lists each name with whether it starts when called.
 */
function guestSurface(operations: ReadonlyArray<readonly [string, boolean]>): string {
  // A call is a lazy thenable unless its operation starts when called: it
  // reaches the host only when awaited, so one the program forgets never runs.
  return `(() => {
  const declare = globalThis.__declare, start = globalThis.__start;
  const constants = globalThis.__constants, referenceKey = globalThis.__referenceKey;
  delete globalThis.__declare;
  delete globalThis.__start;
  delete globalThis.__constants;
  delete globalThis.__referenceKey;
  const freeze = Object.freeze, values = Object.values;
  const apply = Reflect.apply, stringify = JSON.stringify;
  const results = new Map(), read = Map.prototype.get, write = Map.prototype.set;
  // A result the program can designate must stay what the host kept: freeze the
  // whole tree. A loop, not recursion, and no array method the program could replace.
  const freezeTree = (root) => {
    const pending = [root];
    let size = 1;
    while (size > 0) {
      const value = pending[--size];
      if (typeof value !== "object" || value === null) continue;
      freeze(value);
      const items = values(value);
      for (let i = 0; i < items.length; i++) pending[size++] = items[i];
    }
  };
  const lazy = (id) => {
    let promise;
    const run = () => (promise ??= start(id));
    return freeze({
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
      catch: (onRejected) => run().catch(onRejected),
      finally: (onFinally) => run().finally(onFinally),
    });
  };
  const operation = (name, onCall) => onCall
    ? (...args) => start(declare(name, args))
    : (...args) => lazy(declare(name, args));
  const callOf = (value) =>
    typeof value === "object" && value !== null ? apply(read, results, [value]) : undefined;
  const reference = (key, value) => {
    const call = callOf(value);
    return call === undefined ? value : { [referenceKey]: call };
  };
  const surface = {};
  for (const name of Object.keys(constants)) surface[name] = constants[name];
  for (const [name, onCall] of ${
    JSON.stringify(operations)
  }) surface[name] = operation(name, onCall);
  return freeze({
    surface: freeze(surface),
    register: (value, call) => { freezeTree(value); apply(write, results, [value, call]); },
    callOf,
    encode: (value) => stringify(value, reference),
  });
})()`;
}

/** `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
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
 * Run a function body in an isolated QuickJS context. Only JSON and the
 * operations its surface declares cross into the host. Failures are
 * {@link CodeModeError}s.
 *
 * @example
 * ```ts
 * const value = await runVm({
 *   quickjs: await newEngine(),
 *   code: "return shop.params.n * 2;",
 *   surface: { namespace: "shop", constants: { params: { n: 21 } }, operations: {}, budgets: {} },
 *   limits: SANDBOX_RESOURCE_LIMITS,
 *   call: () => Promise.reject(new Error("unused")),
 *   isCancelled: () => false,
 * });
 * ```
 */
export async function runVm(options: RunVmOptions): Promise<unknown> {
  const { quickjs, code, limits, call, isCancelled } = options;
  // Checked here too, not only by the caller: an operation whose budget is
  // not listed would otherwise have no limit, and the names go into source.
  // Before the VM exists, so a configuration error is never taken for an engine fault.
  const surface = resolveSandboxSurface(options.surface);
  const tracksResults = surfaceUsesReferences(surface);
  const referenceKey = options.referenceKey;
  if (tracksResults && (typeof referenceKey !== "string" || !referenceKey)) {
    throw new RangeError("A sandbox surface that uses references needs a reference key.");
  }
  const scope = new Scope();
  /** True once the engine may hold state it cannot release: its handles are abandoned, not disposed. */
  let faulted = false;
  /** The first fault the sandbox recognised: the run ends with it, whatever follows. */
  let faultCause: CodeModeError | undefined;
  const drive = async (): Promise<unknown> => {
    const namespace = surface.namespace;
    const operationNames = Object.keys(surface.operations);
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
          "Do less work per run, or split it into several runs",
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
    const declared = new Map<number, { operation: string; args: unknown[]; onCall: boolean }>();
    /** The failure of an operation that starts when called: it ends the program. */
    let fatal: CodeModeError | undefined;
    /**
     * The limit error for a host stack overflow that surfaced inside one of our
     * own calls into the engine, or undefined for any other error. The run ends
     * with it even if the program catches what it is thrown.
     */
    function trapped(error: unknown): CodeModeError | undefined {
      if (!isNativeStackOverflow(error)) return undefined;
      faulted = true;
      faultCause ??= nativeStackExhausted();
      return fatal ??= faultCause;
    }
    /** Guest functions of the surface script, set once it has run. */
    let register: QuickJSHandle | undefined;
    let callOf: QuickJSHandle | undefined;
    let encodeReferences: QuickJSHandle | undefined;
    /** Started calls, in the order they were started, waiting for their turn to reach the host. */
    const pending: Array<
      { id: number; operation: string; args: unknown[]; onCall: boolean; run(): Promise<void> }
    > = [];
    /** Calls of awaited operations that were still waiting when the program finished. */
    const dropped: Array<{ id: number; operation: string; args: unknown[] }> = [];
    let nextId = 0;
    /** Calls made so far, per budget. */
    const spent = new Map<string, number>();

    function readJson(
      handle: QuickJSHandle,
      fail: () => CodeModeError,
      encoder: QuickJSHandle = stringify,
    ): unknown {
      let result: ReturnType<typeof vm.callFunction>;
      try {
        result = vm.callFunction(encoder, vm.undefined, handle);
      } catch (error) {
        throw trapped(error) ?? error;
      }
      if (result.error) {
        // Serializing runs the program's code (`toJSON`, getters) and the
        // engine's own. A limit it reached, a stop, or an error the host had
        // handed to the program is the failure itself. What the program threw
        // on its own is not quoted: the value is refused, and a host that
        // keeps a program's text out of its errors has one code to watch.
        const thrown = thrownBy(keep(result.error));
        throw thrown instanceof CodeModeError ? thrown : fail();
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

    function toGuest(value: unknown, operation: string): QuickJSHandle {
      return decode(encodeHostValue(namespace, operation, value, limits.valueLength));
    }

    /** Parse JSON text inside the guest. The caller has already checked its size. */
    function decode(text: string): QuickJSHandle {
      const encoded = vm.newString(text);
      let result: ReturnType<typeof vm.callFunction>;
      try {
        result = vm.callFunction(parse, vm.undefined, encoded);
      } catch (error) {
        throw trapped(error) ?? error;
      } finally {
        // After a fault the engine may not be able to release anything.
        if (!faulted) encoded.dispose();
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
      // A host's own error shows the program the host's words, not the carrier's.
      const shown = error instanceof HostErrorCarrier ? error.shown : undefined;
      const json = vm.newString(JSON.stringify({
        message: shown?.message ?? error.message,
        code: shown?.code ?? error.code,
        recovery: shown?.recovery ?? error.recovery,
        context: shown ? {} : error.context,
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
      } catch (error) {
        // Reading a property runs guest code: a getter can overflow the host's
        // stack inside the engine, which is a fault like any other.
        const trap = trapped(error);
        if (trap) throw trap;
        return undefined;
      }
    }

    /** Map a value thrown inside the guest to a host error. */
    function fromGuest(handle: QuickJSHandle): CodeModeError {
      const thrown = thrownBy(handle);
      if (thrown instanceof CodeModeError) return thrown;
      const { name, message } = thrown;
      // The guest can only see values the model may also see (it can return
      // them), so its own error text is safe to report, capped.
      return new CodeModeError(
        "GUEST_ERROR",
        message ? `The program threw ${name}: ${cap(message, 300)}` : `The program threw ${name}`,
        "Fix the program and run it again",
        { context: { name } },
      );
    }

    /**
     * What a value thrown inside the guest is: an error of the sandbox (a
     * stop, a limit, an error the host had handed to the program), or the
     * program's own, by its name and message.
     */
    function thrownBy(handle: QuickJSHandle): CodeModeError | { name: string; message: string } {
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
        } catch (error) {
          const trap = trapped(error);
          if (trap) return trap;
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
      return { name, message };
    }

    const declare = keep(vm.newFunction("declare", (nameHandle, argsHandle) => {
      // Only the surface script calls this, with a name of the table it was built from.
      const operation = vm.getString(nameHandle);
      const declaration = surface.operations[operation];
      const budget = declaration.budget;
      const limit = surface.budgets[budget];
      const used = spent.get(budget) ?? 0;
      if (used >= limit) {
        const members = operationNames.filter((name) => surface.operations[name].budget === budget);
        return {
          error: guestError(
            new CodeModeError(
              "OPERATION_LIMIT",
              `A program can make at most ${limit} ${budget} calls (${listed(members)})`,
              "Make fewer calls per run, or split the work into several runs",
              { context: { budget, limit } },
            ),
          ).dup(),
        };
      }
      // The place is taken before the arguments are read: reading them runs
      // the program's code, which can make calls of its own. A call that is
      // refused here was not made, and gives its place back.
      spent.set(budget, used + 1);
      const release = () => spent.set(budget, spent.get(budget)! - 1);
      let args: unknown;
      try {
        args = readJson(
          argsHandle,
          () =>
            new CodeModeError(
              "ARGUMENT_INVALID",
              `The arguments of ${namespace}.${operation} are not JSON within ${limits.valueLength} characters`,
              "Pass plain JSON values",
              { context: { operation, limit: limits.valueLength } },
            ),
          // An earlier result becomes a record that designates its call.
          declaration.resultArguments === "reference" ? encodeReferences : undefined,
        );
      } catch (error) {
        release();
        // After a fault the engine cannot be asked to build an error object:
        // the program gets a plain exception, and the run ends with `fatal`.
        if (faulted) throw error;
        return { error: guestError(error as CodeModeError).dup() };
      }
      if (!Array.isArray(args)) {
        release();
        return {
          error: guestError(
            new CodeModeError(
              "ARGUMENT_INVALID",
              `The arguments of ${namespace}.${operation} did not serialize as a list`,
              "Do not override Array.prototype.toJSON",
              { context: { operation } },
            ),
          ).dup(),
        };
      }
      const id = nextId++;
      // Arguments are copied now, so later changes by the program do not reach the host.
      declared.set(id, {
        operation,
        args: args as unknown[],
        onCall: declaration.start === "on-call",
      });
      return vm.newNumber(id);
    }));

    const start = keep(vm.newFunction("start", (idHandle) => {
      // Only the surface script calls this, once for each id `declare` gave it.
      const id = vm.getNumber(idHandle);
      const entry = declared.get(id)!;
      declared.delete(id);
      const deferred = scope.manage(vm.newPromise());
      const run = async () => {
        try {
          // Only the wait for the host is excluded from guest CPU time: credit it back
          // before QuickJS parses the result or runs the settlement.
          const before = performance.now();
          let value: unknown;
          try {
            value = await call(entry.operation, entry.args, id);
          } finally {
            cpuDeadline += performance.now() - before;
          }
          const result = toGuest(value, entry.operation);
          if (register && value !== null && typeof value === "object") {
            // The object the program is about to receive is the one it can designate later.
            const registered = vm.callFunction(
              register,
              vm.undefined,
              result,
              keep(vm.newNumber(id)),
            );
            if (registered.error) {
              // Freezing a large result can exhaust the engine's memory or stack:
              // that is the program's resource limit, not a failure of the operation.
              const failure = fromGuest(keep(registered.error));
              if (failure.code !== "GUEST_ERROR") throw failure;
              throw new Error("The host value could not be registered");
            }
            registered.value.dispose();
          }
          deferred.resolve(result);
        } catch (error) {
          const trap = trapped(error);
          if (trap) throw trap;
          if (faulted) throw fatal ?? error;
          const failure = error instanceof CodeModeError
            ? error
            : operationFailed(namespace, entry.operation);
          // The program did not have to await this call, so it may never see a
          // rejection: the failure ends the run, before any later call is sent.
          // So does a failure to hand over the result of a call the host has
          // completed and cannot undo: the program must not be invited to repeat it.
          if (entry.onCall || options.mustDeliver?.(id)) fatal = failure;
          else deferred.reject(guestError(failure));
        }
      };
      pending.push({ id, ...entry, run });
      return deferred.handle.dup();
    }));

    vm.setProp(vm.global, "__declare", declare);
    vm.setProp(vm.global, "__start", start);
    // Each constant fits the value limit; together they may not, so only the VM's memory bounds them.
    vm.setProp(vm.global, "__constants", decode(JSON.stringify(surface.constants ?? {})));
    if (tracksResults) vm.setProp(vm.global, "__referenceKey", keep(vm.newString(referenceKey!)));
    // The surface is built first, with the engine's own intrinsics: no program
    // text has been evaluated yet, not even one that closes its wrapper early.
    const built = vm.evalCode(
      guestSurface(
        operationNames.map((name) => [name, surface.operations[name].start === "on-call"] as const),
      ),
      "mcpview-code-mode-surface.js",
      { type: "global" },
    );
    if (built.error) throw fromGuest(keep(built.error));
    const glue = keep(built.value);
    const surfaceObject = keep(vm.getProp(glue, "surface"));
    if (tracksResults) {
      register = keep(vm.getProp(glue, "register"));
      callOf = keep(vm.getProp(glue, "callOf"));
      encodeReferences = keep(vm.getProp(glue, "encode"));
    }

    /** The call whose result this very object is, when the surface reports returned results. */
    function returnedCall(handle: QuickJSHandle): number | undefined {
      if (!callOf || surface.returnedResult !== "reference") return undefined;
      const found = vm.callFunction(callOf, vm.undefined, handle);
      if (found.error) {
        found.error.dispose();
        return undefined;
      }
      try {
        return vm.typeof(found.value) === "number" ? vm.getNumber(found.value) : undefined;
      } finally {
        found.value.dispose();
      }
    }

    const compiled = vm.evalCode(guestProgram(code, namespace), "mcpview-code-mode.js", {
      type: "global",
    });
    if (compiled.error) throw fromGuest(keep(compiled.error));
    const program = keep(compiled.value);
    // A program that ends the wrapper itself gains nothing: what follows is
    // evaluated at top level, where the sandbox left nothing. If that leaves
    // something else than an async function here, the program is refused with
    // a clear error. If it leaves another async function, that function runs
    // in the program's place, with the same object or without it.
    const notOneBody = () =>
      new CodeModeError(
        "RESULT_INVALID",
        "The program did not run as one function body",
        "Send only the statements of the body, without closing it",
      );
    if (vm.typeof(program) !== "function") throw notOneBody();
    const started = vm.callFunction(program, vm.undefined, surfaceObject);
    if (started.error) throw fromGuest(keep(started.error));
    const promise = keep(started.value);
    const first = vm.getPromiseState(promise);
    if (first.type === "fulfilled") {
      // For a value that is no promise, the state hands back the handle itself.
      if (first.notAPromise) throw notOneBody();
      first.value.dispose();
    } else if (first.type === "rejected") first.error.dispose();

    /** The next started call that goes to the host although the program has finished. */
    function nextPromisedCall() {
      for (;;) {
        const call = pending.shift();
        if (!call || call.onCall) return call;
        dropped.push(call);
      }
    }

    let result: { value: unknown } | { failure: unknown } | undefined;
    for (;;) {
      const stop = halted();
      if (stop) throw stop;
      if (fatal) throw fatal;
      const state = vm.getPromiseState(promise);
      if (state.type !== "pending") {
        const settled = state.type === "fulfilled" ? state.value : state.error;
        // The program has finished. None of its code runs any more, and no
        // call it left waiting is sent: a program cannot learn what became of
        // a call it did not wait for. A call of an operation that starts when
        // called was promised to the host when it was made: those still go,
        // in order, and a failure of one still ends the run.
        const promised = nextPromisedCall();
        if (promised) {
          settled.dispose();
          await promised.run();
          continue;
        }
        keep(settled);
        if (state.type === "rejected") throw fromGuest(settled);
        // Serialize once, before the final checks: `toJSON` is the program's
        // code and may make calls. Loop again so those are handled like the rest.
        if (!result) {
          // A failed serialization is kept, not thrown: what the program left
          // unsent is judged first, then the failure is reported.
          try {
            const returned = returnedCall(settled);
            result = {
              value: returned !== undefined
                ? { [referenceKey!]: returned }
                // Nothing returned is not a returned null: the host can tell them apart.
                : vm.typeof(settled) === "undefined"
                ? undefined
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
        // What the program made and did not wait for, in the order it made them.
        const unsent = [
          ...[...declared].map(([id, { operation, args }]) => ({ id, operation, args })),
          ...dropped,
        ].sort((a, b) => a.id - b.id).map(({ operation, args }) => ({ operation, args }));
        if (unsent.length) {
          if (!options.unsent) throw unawaitedOperation(namespace, unsent.length);
          await options.unsent(unsent);
        }
        if ("failure" in result) throw result.failure;
        return result.value;
      }
      if (vm.runtime.hasPendingJob()) {
        const job = vm.runtime.executePendingJobs(1);
        if (job.error) throw fromGuest(keep(job.error));
      } else if (pending.length) {
        await pending.shift()!.run();
      } else {
        throw new CodeModeError(
          "GUEST_STALLED",
          "The program is waiting on a promise that nothing will resolve",
          `Only await ${namespace} calls and promises the program resolves itself`,
        );
      }
    }
  };

  let value: unknown;
  let failure: { readonly error: unknown } | undefined;
  try {
    value = await drive();
  } catch (error) {
    failure = { error };
  }
  if (faultCause) {
    // After a fault the program may carry on for a moment, and the engine may
    // fail in any other way: the run still ends with the fault itself.
    failure = { error: faultCause };
  } else if (failure && !(failure.error instanceof CodeModeError)) {
    // An exception that is not ours came out of the engine: its state is unknown.
    faulted = true;
    if (isNativeStackOverflow(failure.error)) failure = { error: nativeStackExhausted() };
  }
  if (!faulted) {
    try {
      scope.dispose();
    } catch {
      // The engine could not release the program: QuickJS aborts when a
      // runtime it frees still holds an object, and it leaks some itself
      // (what an async function allocated after an await). The program had
      // finished and its outcome was read, so the outcome stands. The engine
      // is not to be used again.
      faulted = true;
    }
  }
  if (faulted) options.onEngineFault?.();
  if (failure) throw failure.error;
  return value;
}
