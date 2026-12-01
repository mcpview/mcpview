/**
 * QuickJS driver for Code Mode programs. Runs identically on the main thread
 * and inside a worker: it has no runtime-specific code and reaches the host only
 * through the `call` function it is given.
 *
 * @module code-mode/sandbox-core
 */

import { type QuickJSHandle, type QuickJSWASMModule, Scope } from "quickjs-emscripten";
import { capInitialArena, didHitMemoryLimit, isWasmMemoryTrap, isWasmOom } from "./engine.ts";
import { CodeModeError, codeModeErrorFromFields } from "./errors.ts";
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
  /** The JSON text of the list of its arguments, taken when the call was made. */
  readonly args: string;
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

/**
 * A surface as the driver takes it: each constant is the JSON text of its
 * value. Only JSON text crosses a boundary of the sandbox, never a tree of
 * objects, so no boundary adds a nesting limit of its own.
 */
export interface EncodedSurface extends Omit<SandboxSurface, "constants"> {
  readonly constants?: Readonly<Record<string, string>>;
}

/** Inputs of {@link runVm}. */
export interface RunVmOptions {
  readonly quickjs: QuickJSWASMModule;
  readonly code: string;
  /** What the program receives. Validated again here. */
  readonly surface: EncodedSurface;
  readonly limits: SandboxResourceLimits;
  /**
   * Perform one host operation. `args` is the JSON text of the list of its
   * arguments, and `id` identifies this call within the run. Resolves to the
   * JSON text of the result, within `limits.valueLength`. Rejections should
   * be {@link CodeModeError}s: one crosses into the program by its fields.
   */
  call(operation: string, args: string, id: number): Promise<string>;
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

/**
 * The program, compiled on its own: it is not nested in the scope that builds
 * its surface, so it reaches nothing but the object it receives.
 */
function guestProgram(code: string, namespace: string): string {
  return `(async function(${namespace}) { "use strict";\n${code}\n})`;
}

/**
 * The sandbox's own code inside the program's realm. It runs before any
 * program text and keeps the intrinsics it needs. Afterwards it reads nothing
 * through a prototype: a program can replace `Array.prototype[1]`,
 * `Object.prototype.get` or `Promise.prototype.then` without changing what
 * this code does.
 *
 * It builds the frozen object a program receives (its constants, then its
 * operations) and the functions the host keeps: to hand a result or an error
 * to the program, and to recognise later the objects it handed over.
 * `operations` lists each name with whether it starts when called.
 */
function guestGlue(operations: ReadonlyArray<readonly [string, boolean]>): string {
  return `(() => {
  "use strict";
  const declare = globalThis.__declare, start = globalThis.__start;
  const constants = globalThis.__constants, referenceKey = globalThis.__referenceKey;
  delete globalThis.__declare;
  delete globalThis.__start;
  delete globalThis.__constants;
  delete globalThis.__referenceKey;
  const define = Object.defineProperty, freeze = Object.freeze, keys = Object.keys;
  const parse = JSON.parse, stringify = JSON.stringify, NewPromise = Promise;
  const NewTypeError = TypeError;
  const promiseThen = Function.prototype.call.bind(NewPromise.prototype.then);
  const tracked = referenceKey !== undefined;
  // Result tracking holds an object only as long as the program keeps it.
  const results = new WeakMap();
  const callOfResult = WeakMap.prototype.get.bind(results);
  const keepResult = WeakMap.prototype.set.bind(results);
  const isObject = (value) => typeof value === "object" && value !== null;
  // Defined, never assigned, and with a descriptor that has no prototype. An
  // assignment would go through the prototype of the target, and a plain
  // descriptor would inherit get, set or a flag from Object.prototype.
  const own = (target, name, value, enumerable) =>
    define(target, name, { __proto__: null, value, writable: true, enumerable, configurable: true });
  // Errors carry their host fields in a private field, not a WeakMap: QuickJS
  // frees private fields immediately on refcount zero, whereas WeakMap records
  // wait for mark-and-sweep GC. The secret stops guest code from forging one
  // through error.constructor.
  const secret = {};
  class CodeModeError extends Error {
    #fields;
    constructor(record, fields, token) {
      if (token !== secret) throw new NewTypeError("CodeModeError cannot be constructed directly");
      super();
      this.#fields = fields;
      own(this, "message", record.message, false);
      own(this, "name", "CodeModeError", false);
      own(this, "code", record.code, true);
      own(this, "recovery", record.recovery, true);
      own(this, "context", freeze(record.context), true);
    }
    static fieldsOf(value) {
      return isObject(value) && #fields in value ? value.#fields : undefined;
    }
  }
  const fieldsOf = CodeModeError.fieldsOf;
  freeze(CodeModeError.prototype);
  freeze(CodeModeError);
  // The host recognises an error it handed over by its private field, not by a
  // visible property: the program can neither read, remove nor forge it.
  const makeError = (shown, fields) => new CodeModeError(parse(shown), fields, secret);
  // A result the program can designate must stay what the host kept. The
  // reviver receives every value once, children first: each object is frozen
  // as it is built, with no loop here and no property read through a prototype.
  const frozen = (key, value) => freeze(value);
  const receive = tracked
    ? (json, call) => {
      const value = parse(json, frozen);
      if (isObject(value)) keepResult(value, call);
      return value;
    }
    : (json) => parse(json);
  // Whatever needs room in the engine is made before the host hears of the
  // call. If the engine has none, the program gets the engine's exception and
  // no call was made, or none was started. The host keeps the two functions
  // that settle the promise.
  const promised = () => {
    let resolve, reject;
    const promise = new NewPromise((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return (id) => {
      start(id, resolve, reject);
      return promise;
    };
  };
  // A call is a lazy thenable unless its operation starts when called: it
  // reaches the host only when awaited, so one the program forgets never runs.
  const operation = (name, onCall) => onCall
    ? (...args) => {
      const begin = promised();
      return begin(declare(name, args));
    }
    : (...args) => {
      let id, promise;
      const run = () => (promise ??= promised()(id));
      const thenable = freeze({
        then: (onFulfilled, onRejected) => promiseThen(run(), onFulfilled, onRejected),
        catch: (onRejected) => promiseThen(run(), undefined, onRejected),
        finally: (onFinally) =>
          typeof onFinally === "function"
            ? promiseThen(
              run(),
              (value) => promiseThen(new NewPromise((r) => r(onFinally())), () => value),
              (reason) =>
                promiseThen(new NewPromise((r) => r(onFinally())), () => {
                  throw reason;
                }),
            )
            : promiseThen(run(), onFinally, onFinally),
      });
      id = declare(name, args);
      return thenable;
    };
  const callOf = (value) => isObject(value) ? callOfResult(value) : undefined;
  const reference = (key, value) => {
    const call = callOf(value);
    return call === undefined ? value : { __proto__: null, [referenceKey]: call };
  };
  const surface = {};
  const given = parse(constants);
  for (const name of keys(given)) own(surface, name, given[name], true);
  for (const [name, onCall] of ${
    JSON.stringify(operations)
  }) own(surface, name, operation(name, onCall), true);
  return freeze({
    __proto__: null,
    surface: freeze(surface),
    stringify: (value) => stringify(value),
    encode: (value) => stringify(value, reference),
    makeError,
    fieldsOf,
    callOf,
    // The value is built before the promise settles: if the engine has no
    // room for it, the call is still open, and the host can refuse it.
    deliver: (resolve, json, id) => { resolve(receive(json, id)); },
    refuse: (reject, shown, fields) => { reject(makeError(shown, fields)); },
    readProp: (target, key) => target[key],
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

/** The JSON text of the record of constants, from the JSON text of each. */
function constantsText(constants: Readonly<Record<string, unknown>> = {}): string {
  const members = Object.entries(constants).map(([name, text]) => {
    if (typeof text !== "string") {
      throw new RangeError(`Sandbox constant ${name} must reach the driver as JSON text.`);
    }
    return `${JSON.stringify(name)}:${text}`;
  });
  return `{${members.join(",")}}`;
}

/**
 * A host error as it crosses into the program: by its fields, the same in
 * both isolations. A carrier keeps what it shows. Anything that is not a
 * sandbox error does not cross.
 */
function crossing(error: unknown): CodeModeError | undefined {
  if (error instanceof HostErrorCarrier) return error;
  if (!(error instanceof CodeModeError)) return undefined;
  return codeModeErrorFromFields(CodeModeError.prototype.toJSON.call(error));
}

/** The sandbox's own functions inside the guest. */
interface Glue {
  readonly stringify: QuickJSHandle;
  readonly encode: QuickJSHandle;
  readonly makeError: QuickJSHandle;
  readonly fieldsOf: QuickJSHandle;
  readonly callOf: QuickJSHandle;
  readonly deliver: QuickJSHandle;
  readonly refuse: QuickJSHandle;
  readonly readProp: QuickJSHandle;
}

/**
 * Run a function body in an isolated QuickJS context. Only JSON text and the
 * operations its surface declares cross into the host. Resolves to the JSON
 * text of what the program returned, or to undefined when it returned
 * nothing. Failures are {@link CodeModeError}s.
 *
 * @example
 * ```ts
 * const json = await runVm({
 *   quickjs: await newEngine(),
 *   code: "return shop.params.n * 2;",
 *   surface: { namespace: "shop", constants: { params: '{"n":21}' }, operations: {}, budgets: {} },
 *   limits: SANDBOX_RESOURCE_LIMITS,
 *   call: () => Promise.reject(new Error("unused")),
 *   isCancelled: () => false,
 * });
 * ```
 */
export async function runVm(options: RunVmOptions): Promise<string | undefined> {
  const { quickjs, code, limits, call, isCancelled } = options;
  // Checked here too, not only by the caller: an operation whose budget is
  // not listed would otherwise have no limit, and the names go into source.
  // Before the VM exists, so a configuration error is never taken for an engine fault.
  const surface = resolveSandboxSurface(options.surface);
  const constants = constantsText(surface.constants);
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
  /** Frees any C-heap padding reserved inside the initial 16 MiB WASM memory. */
  let releaseArena = () => {};
  const drive = async (): Promise<string | undefined> => {
    const namespace = surface.namespace;
    const operationNames = Object.keys(surface.operations);
    const keep = <T extends QuickJSHandle>(handle: T): T => scope.manage(handle);
    /** Release a handle the sandbox owns. After a fault the engine may not be able to release anything. */
    const drop = (handle: QuickJSHandle): void => {
      if (!faulted && handle.alive) handle.dispose();
    };
    const vm = scope.manage(quickjs.newContext());
    let cpuDeadline = performance.now() + limits.cpuMs;
    let cpuExpired = false;
    vm.runtime.setMemoryLimit(limits.memoryBytes);
    vm.runtime.setMaxStackSize(limits.stackBytes);
    let fatal: CodeModeError | undefined;
    vm.runtime.setInterruptHandler(() => {
      if (fatal || isCancelled()) return true;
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

    // Made before the program runs: reading the name or the message of what
    // it throws must not need memory the program may have used up.
    const nameKey = keep(vm.newString("name"));
    const messageKey = keep(vm.newString("message"));

    const declared = new Map<number, { operation: string; args: string; onCall: boolean }>();
    /** True once the program's own promise settled: none of its code is run for a call any more. */
    let finished = false;
    /**
     * The limit error for a host stack overflow or a WebAssembly memory trap
     * that surfaced inside one of our own calls into the engine, or undefined
     * for any other error. The run ends with it even if the program catches
     * what it is thrown.
     */
    function trapped(error: unknown): CodeModeError | undefined {
      if (isNativeStackOverflow(error)) {
        faulted = true;
        faultCause ??= nativeStackExhausted();
        return fatal ??= faultCause;
      }
      if (isWasmMemoryTrap(error)) {
        faulted = true;
        faultCause ??= resourceLimitFor(limits, "memory");
        return fatal ??= faultCause;
      }
      return undefined;
    }
    /** Convert a host stack overflow, WASM trap or clean `_malloc` refusal into its limit error. */
    function vmFailure(error: unknown): unknown {
      const trap = trapped(error);
      if (trap) return trap;
      if (isWasmOom(error)) return resourceLimitFor(limits, "memory");
      return error;
    }
    // Set once the sandbox's own script has run. That script needs the two
    // host functions below, which need it in turn: they only run after it.
    // deno-lint-ignore prefer-const
    let glue: Glue | undefined;
    /** Started calls, in the order they were started, waiting for their turn to reach the host. */
    const pending: Array<
      { id: number; operation: string; args: string; onCall: boolean; run(): Promise<void> }
    > = [];
    /** Calls of awaited operations that were still waiting when the program finished. */
    const dropped: Array<{ id: number; operation: string; args: string }> = [];
    let nextId = 0;
    /** Calls made so far, per budget. */
    const spent = new Map<string, number>();

    /** A guest string. The engine may have no room for it: that is the program's memory limit. */
    function guestString(text: string): QuickJSHandle {
      let handle: QuickJSHandle;
      try {
        handle = vm.newString(text);
      } catch (error) {
        throw vmFailure(error);
      }
      if (vm.typeof(handle) === "string") return handle;
      drop(handle);
      throw resourceLimitFor(limits, "memory");
    }

    /**
     * Call one of the sandbox's own functions inside the guest. A handle is
     * lent; a string or a number is made for the call. None of these
     * functions runs the program's code in a way that can fail the call, so
     * a failure is the engine's: a stop, or a limit the program reached (it
     * may be too far out of memory for the engine to say which: memory is
     * then the answer). The caller owns the handle it gets.
     */
    function inGuest(
      fn: QuickJSHandle,
      ...args: Array<QuickJSHandle | string | number>
    ): QuickJSHandle {
      const made: QuickJSHandle[] = [];
      const make = (handle: QuickJSHandle) => (made.push(handle), handle);
      try {
        const handles = args.map((arg) => {
          if (typeof arg === "number") {
            try {
              return make(vm.newNumber(arg));
            } catch (error) {
              throw vmFailure(error);
            }
          }
          return typeof arg === "string" ? make(guestString(arg)) : arg;
        });
        let result: ReturnType<typeof vm.callFunction>;
        try {
          result = vm.callFunction(fn, vm.undefined, ...handles);
        } catch (error) {
          throw vmFailure(error);
        }
        if (!result.error) return result.value;
        try {
          const thrown = thrownBy(result.error);
          if (thrown instanceof CodeModeError) throw thrown;
          // The engine throws null when it cannot even build its own error.
          if (thrown.name === "InternalError" || vm.sameValue(result.error, vm.null)) {
            throw resourceLimitFor(limits, "memory");
          }
          throw new Error(`The sandbox's own code failed with ${thrown.name}`);
        } finally {
          drop(result.error);
        }
      } finally {
        made.forEach(drop);
      }
    }

    /**
     * The JSON text of a guest value, within the value limit. Serializing
     * runs the program's code (`toJSON`, getters) and the engine's own. A
     * limit it reached, a stop, or an error the host had handed to the
     * program is the failure itself. What the program threw on its own is
     * not quoted: `fail` makes the error, and a host that keeps a program's
     * text out of its errors has one code to watch.
     */
    function jsonText(
      handle: QuickJSHandle,
      fail: () => CodeModeError,
      encoder: QuickJSHandle = glue!.stringify,
    ): string {
      let result: ReturnType<typeof vm.callFunction>;
      try {
        result = vm.callFunction(encoder, vm.undefined, handle);
      } catch (error) {
        throw vmFailure(error);
      }
      if (result.error) {
        let thrown: ReturnType<typeof thrownBy>;
        try {
          thrown = thrownBy(result.error);
        } finally {
          drop(result.error);
        }
        throw thrown instanceof CodeModeError ? thrown : fail();
      }
      try {
        if (vm.typeof(result.value) !== "string") throw fail();
        const text = vm.getString(result.value);
        // JSON text is never empty: the engine had no room to hand it over.
        if (!text) throw resourceLimitFor(limits, "memory");
        if (text.length > limits.valueLength) throw fail();
        return text;
      } finally {
        drop(result.value);
      }
    }

    /** What the program is shown of a host error, and the fields the host finds it by. */
    function shownAndFields(error: CodeModeError): [shown: string, fields: string] {
      // A host's own error shows the program the host's words, not the carrier's.
      const shown = error instanceof HostErrorCarrier ? error.shown : undefined;
      return [
        JSON.stringify({
          message: shown?.message ?? error.message,
          code: shown?.code ?? error.code,
          recovery: shown?.recovery ?? error.recovery,
          context: shown ? {} : error.context,
        }),
        JSON.stringify(CodeModeError.prototype.toJSON.call(error)),
      ];
    }

    /**
     * What a refused call throws into the program: the guest error built for
     * `error`. When the engine cannot build it, the program unwinds with the
     * engine's own exception (or `null` if even allocating the strings failed)
     * and the run ends with that limit, whatever the program catches. The
     * caller owns the handle.
     */
    function refusal(error: CodeModeError): QuickJSHandle {
      const handles: QuickJSHandle[] = [];
      try {
        for (const text of shownAndFields(error)) handles.push(guestString(text));
        let built: ReturnType<typeof vm.callFunction>;
        try {
          built = vm.callFunction(glue!.makeError, vm.undefined, ...handles);
        } catch (failure) {
          const mapped = vmFailure(failure);
          if (mapped instanceof CodeModeError) {
            fatal ??= mapped;
            return vm.null;
          }
          throw failure;
        }
        if (!built.error) return built.value;
        const thrown = thrownBy(built.error);
        fatal ??= thrown instanceof CodeModeError ? thrown : resourceLimitFor(limits, "memory");
        return built.error;
      } catch (failure) {
        const mapped = vmFailure(failure);
        if (mapped instanceof CodeModeError) {
          fatal ??= mapped;
          return vm.null;
        }
        throw failure;
      } finally {
        handles.forEach(drop);
      }
    }

    /** Read a plain data string property without re-entering guest glue. */
    function rawStringProp(handle: QuickJSHandle, key: QuickJSHandle): string | undefined {
      const value = vm.getProp(handle, key);
      try {
        return vm.typeof(value) === "string" ? vm.getString(value) : undefined;
      } finally {
        drop(value);
      }
    }

    /**
     * QuickJS throws `null` when it cannot even allocate `InternalError("out of memory")`.
     * Check both our out-of-band WASM signal (in case unwinding freed local variables)
     * and a live probe, so an intentional `throw null` stays `GUEST_ERROR`.
     */
    function oomFromNull(): CodeModeError | undefined {
      if (didHitMemoryLimit(quickjs)) return resourceLimitFor(limits, "memory");
      try {
        const probe = vm.newString("x".repeat(256));
        const ok = vm.typeof(probe) === "string";
        drop(probe);
        if (!ok) return resourceLimitFor(limits, "memory");
      } catch (error) {
        const mapped = vmFailure(error);
        if (mapped instanceof CodeModeError) return mapped;
        return resourceLimitFor(limits, "memory");
      }
      return undefined;
    }

    /**
     * Read `key` from a thrown guest object. Going through `glue.readProp`
     * lets QuickJS surface a stack overflow or out-of-memory inside a getter
     * instead of silently swallowing `JS_EXCEPTION`.
     */
    function readString(
      handle: QuickJSHandle,
      key: QuickJSHandle,
    ): string | CodeModeError | undefined {
      try {
        if (!glue) return rawStringProp(handle, key);
        const result = vm.callFunction(glue.readProp, vm.undefined, handle, key);
        if (result.error) {
          try {
            if (isCancelled()) return halted()!;
            if (fatal) return fatal;
            const stop = halted();
            if (stop) return stop;
            if (vm.sameValue(result.error, vm.null)) return oomFromNull();
            if (vm.typeof(result.error) === "object") {
              const name = rawStringProp(result.error, nameKey);
              const message = rawStringProp(result.error, messageKey);
              const limit = name === "InternalError" && message
                ? ENGINE_LIMITS.get(message)
                : undefined;
              if (limit) return resourceLimitFor(limits, limit);
            }
            return undefined;
          } finally {
            drop(result.error);
          }
        }
        try {
          return vm.typeof(result.value) === "string" ? vm.getString(result.value) : undefined;
        } finally {
          drop(result.value);
        }
      } catch (error) {
        // Reading a property runs guest code: a getter can overflow the host's
        // stack or trigger a WASM memory limit inside the engine.
        const mapped = vmFailure(error);
        if (mapped instanceof CodeModeError) {
          if (faulted) throw mapped;
          return mapped;
        }
        return undefined;
      }
    }

    /**
     * The host error this very object was built for. Only an object the
     * sandbox built has one; the lookup runs none of the program's code.
     */
    function issuedError(handle: QuickJSHandle): CodeModeError | undefined {
      if (!glue) return undefined;
      let found: ReturnType<typeof vm.callFunction>;
      try {
        found = vm.callFunction(glue.fieldsOf, vm.undefined, handle);
      } catch (error) {
        const mapped = vmFailure(error);
        if (mapped instanceof CodeModeError) {
          if (faulted) throw mapped;
          return mapped;
        }
        throw error;
      }
      if (found.error) {
        drop(found.error);
        return undefined;
      }
      try {
        if (vm.typeof(found.value) !== "string") return undefined;
        const text = vm.getString(found.value);
        // Serialized fields JSON is never empty: empty means QuickJS ran out of memory reading it.
        if (!text) return resourceLimitFor(limits, "memory");
        return codeModeErrorFromFields(JSON.parse(text));
      } finally {
        drop(found.value);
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
     * program's own, by its name and message. A program can imitate the
     * engine's limit errors, which are ordinary objects: it then reports a
     * limit it did not reach, in the sandbox's words, and gains nothing.
     */
    function thrownBy(handle: QuickJSHandle): CodeModeError | { name: string; message: string } {
      if (isCancelled()) return halted()!;
      if (fatal) return fatal;
      const stop = halted();
      if (stop) return stop;
      let name = "Error";
      let message = "";
      if (vm.sameValue(handle, vm.null)) {
        return oomFromNull() ?? { name, message };
      }
      if (vm.typeof(handle) === "object") {
        const issued = issuedError(handle);
        if (issued) return issued;
        const guestName = readString(handle, nameKey);
        if (guestName instanceof CodeModeError) return guestName;
        if (guestName && STANDARD_ERROR_NAMES.has(guestName)) name = guestName;
        const guestMessage = readString(handle, messageKey);
        if (guestMessage instanceof CodeModeError) return guestMessage;
        message = guestMessage ?? "";
        // Reading a property runs guest getters: they may have crossed the limits.
        if (isCancelled()) return halted()!;
        if (fatal) return fatal;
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
      if (fatal) return { error: vm.null };
      // Only the sandbox's own script calls this, with a name of the table it was built from.
      const operation = vm.getString(nameHandle);
      const declaration = surface.operations[operation];
      const budget = declaration.budget;
      const limit = surface.budgets[budget];
      const used = spent.get(budget) ?? 0;
      if (used >= limit) {
        const members = operationNames.filter((name) => surface.operations[name].budget === budget);
        return {
          error: refusal(
            new CodeModeError(
              "OPERATION_LIMIT",
              `A program can make at most ${limit} ${budget} calls (${listed(members)})`,
              "Make fewer calls per run, or split the work into several runs",
              { context: { budget, limit } },
            ),
          ),
        };
      }
      // The place is taken before the arguments are read: reading them runs
      // the program's code, which can make calls of its own. A call that is
      // refused here was not made, and gives its place back.
      spent.set(budget, used + 1);
      const release = () => spent.set(budget, spent.get(budget)! - 1);
      let args: string;
      try {
        args = jsonText(
          argsHandle,
          () =>
            new CodeModeError(
              "ARGUMENT_INVALID",
              `The arguments of ${namespace}.${operation} are not JSON within ${limits.valueLength} characters`,
              "Pass plain JSON values",
              { context: { operation, limit: limits.valueLength } },
            ),
          // An earlier result becomes a record that designates its call.
          declaration.resultArguments === "reference" ? glue!.encode : undefined,
        );
      } catch (error) {
        release();
        const mapped = vmFailure(error);
        // After a fault or clean WASM OOM inside the callback, avoid letting a
        // host error escape back into QuickJS FFI.
        if (faulted) {
          fatal ??= mapped instanceof CodeModeError ? mapped : faultCause;
          return { error: vm.null };
        }
        if (!(mapped instanceof CodeModeError)) throw error;
        return { error: refusal(mapped) };
      }
      // The text of a list opens with a bracket. Anything else means the
      // program replaced how its arguments serialize.
      if (!args.startsWith("[")) {
        release();
        return {
          error: refusal(
            new CodeModeError(
              "ARGUMENT_INVALID",
              `The arguments of ${namespace}.${operation} did not serialize as a list`,
              "Do not override Array.prototype.toJSON",
              { context: { operation } },
            ),
          ),
        };
      }
      const id = nextId++;
      let idHandle: QuickJSHandle;
      try {
        idHandle = vm.newNumber(id);
      } catch (error) {
        release();
        const mapped = vmFailure(error);
        if (mapped instanceof CodeModeError) {
          fatal ??= mapped;
          return { error: vm.null };
        }
        throw error;
      }
      // The text is taken now, so later changes by the program do not reach the host.
      declared.set(id, { operation, args, onCall: declaration.start === "on-call" });
      return idHandle;
    }));

    const start = keep(vm.newFunction("start", (idHandle, resolveHandle, rejectHandle) => {
      if (fatal) return vm.undefined;
      // Only the sandbox's own script calls this, once for each id `declare`
      // gave it, with the two functions that settle the promise of the call.
      const id = vm.getNumber(idHandle);
      const entry = declared.get(id)!;
      declared.delete(id);
      const resolve = keep(resolveHandle.dup());
      const reject = keep(rejectHandle.dup());
      const run = async () => {
        try {
          // Only the wait for the host is excluded from guest CPU time: credit it back
          // before QuickJS parses the result or runs the settlement.
          const before = performance.now();
          let json: string;
          try {
            json = await call(entry.operation, entry.args, id);
          } finally {
            cpuDeadline += performance.now() - before;
          }
          // The program has finished: none of its code runs any more, and
          // handing it a value would run some. A promise that resolves reads
          // the `then` of its value, which the program may have left on a prototype.
          if (finished) return;
          // The object the program receives is the one it can designate later.
          drop(inGuest(glue!.deliver, resolve, json, id));
        } catch (error) {
          const trap = trapped(error);
          if (trap) throw trap;
          if (faulted) throw fatal ?? error;
          const failure = crossing(isWasmOom(error) ? resourceLimitFor(limits, "memory") : error) ??
            operationFailed(namespace, entry.operation);
          // The program did not have to await this call, so it may never see a
          // rejection: the failure ends the run, before any later call is sent.
          // So does a failure to hand over the result of a call the host has
          // completed and cannot undo: the program must not be invited to repeat it.
          if (entry.onCall || finished || options.mustDeliver?.(id)) {
            fatal ??= failure;
            return;
          }
          try {
            drop(inGuest(glue!.refuse, reject, ...shownAndFields(failure)));
          } catch (unbuilt) {
            // The engine has no room for the error either: the run ends with that limit.
            const mapped = vmFailure(unbuilt);
            if (!(mapped instanceof CodeModeError)) throw unbuilt;
            fatal ??= mapped;
          }
        } finally {
          drop(resolve);
          drop(reject);
        }
      };
      pending.push({ id, ...entry, run });
      return vm.undefined;
    }));

    vm.setProp(vm.global, "__declare", declare);
    vm.setProp(vm.global, "__start", start);
    // For limits below the mandatory 16 MiB WASM floor, reserve the surplus C
    // heap now so constants, guest glue and the program all observe `memoryBytes`.
    releaseArena = capInitialArena(quickjs, limits.memoryBytes);
    // Each constant fits the value limit; together they may not, so only the VM's memory bounds them.
    vm.setProp(vm.global, "__constants", keep(guestString(constants)));
    if (tracksResults) vm.setProp(vm.global, "__referenceKey", keep(guestString(referenceKey!)));
    // The sandbox's own script runs first, with the engine's intrinsics: no
    // program text has been evaluated yet, not even one that closes its wrapper early.
    let built: ReturnType<typeof vm.evalCode>;
    try {
      built = vm.evalCode(
        guestGlue(
          operationNames.map((name) =>
            [name, surface.operations[name].start === "on-call"] as const
          ),
        ),
        "mcpview-code-mode-surface.js",
        { type: "global" },
      );
    } catch (error) {
      throw vmFailure(error);
    }
    if (built.error) throw fromGuest(keep(built.error));
    const made = keep(built.value);
    const surfaceObject = keep(vm.getProp(made, "surface"));
    glue = {
      stringify: keep(vm.getProp(made, "stringify")),
      encode: keep(vm.getProp(made, "encode")),
      makeError: keep(vm.getProp(made, "makeError")),
      fieldsOf: keep(vm.getProp(made, "fieldsOf")),
      callOf: keep(vm.getProp(made, "callOf")),
      deliver: keep(vm.getProp(made, "deliver")),
      refuse: keep(vm.getProp(made, "refuse")),
      readProp: keep(vm.getProp(made, "readProp")),
    };

    /** The call whose result this very object is, when the surface reports returned results. */
    function returnedCall(handle: QuickJSHandle): number | undefined {
      if (!tracksResults || surface.returnedResult !== "reference") return undefined;
      let found: ReturnType<typeof vm.callFunction>;
      try {
        found = vm.callFunction(glue!.callOf, vm.undefined, handle);
      } catch (error) {
        throw vmFailure(error);
      }
      if (found.error) {
        drop(found.error);
        return undefined;
      }
      try {
        return vm.typeof(found.value) === "number" ? vm.getNumber(found.value) : undefined;
      } finally {
        drop(found.value);
      }
    }

    let compiled: ReturnType<typeof vm.evalCode>;
    try {
      compiled = vm.evalCode(guestProgram(code, namespace), "mcpview-code-mode.js", {
        type: "global",
      });
    } catch (error) {
      throw vmFailure(error);
    }
    if (compiled.error) throw fromGuest(keep(compiled.error));
    const program = keep(compiled.value);
    // A program that ends the wrapper itself gains nothing: what follows is
    // evaluated at top level, where the sandbox left nothing. Whatever
    // function that leaves here is called in the program's place, with the
    // same object, and must return a promise like the wrapper does. Anything
    // else is refused with a clear error.
    const notOneBody = () =>
      new CodeModeError(
        "RESULT_INVALID",
        "The program did not run as one function body",
        "Send only the statements of the body, without closing it",
      );
    if (vm.typeof(program) !== "function") throw notOneBody();
    let started: ReturnType<typeof vm.callFunction>;
    try {
      started = vm.callFunction(program, vm.undefined, surfaceObject);
    } catch (error) {
      throw vmFailure(error);
    }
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

    /**
     * What the program returned: the JSON text of its value. One that is not
     * JSON is `invalid`, and waits for what the host says of unsent calls. A
     * limit, a stop or a host error met while the value is read is recorded as
     * `thrown` so any `"on-call"` operation queued while reading still runs
     * before the run fails (and unsent awaited calls are skipped).
     */
    function returned(
      settled: QuickJSHandle,
    ):
      | { json: string | undefined }
      | { invalid: CodeModeError }
      | { thrown: CodeModeError } {
      const call = returnedCall(settled);
      if (call !== undefined) return { json: JSON.stringify({ [referenceKey!]: call }) };
      // Nothing returned is not a returned null: the host can tell them apart.
      if (vm.typeof(settled) === "undefined") return { json: undefined };
      const invalid = new CodeModeError(
        "RESULT_INVALID",
        `The program must return JSON within ${limits.valueLength} characters`,
        "Return a small JSON summary",
        { context: { limit: limits.valueLength } },
      );
      try {
        return { json: jsonText(settled, () => invalid) };
      } catch (failure) {
        if (failure === invalid) return { invalid };
        if (failure instanceof CodeModeError && !faulted) return { thrown: failure };
        throw failure;
      }
    }

    let outcome:
      | { json: string | undefined }
      | { invalid: CodeModeError }
      | { thrown: CodeModeError }
      | undefined;
    for (;;) {
      if (isCancelled()) throw halted()!;
      if (fatal) throw fatal;
      const stop = halted();
      if (stop) throw stop;
      const state = vm.getPromiseState(promise);
      if (state.type !== "pending") {
        // The program has finished. None of its code runs any more, and no
        // call it left waiting is sent: a program cannot learn what became of
        // a call it did not wait for. A call of an operation that starts when
        // called was promised to the host when it was made: those still go,
        // in order, and a failure of one still ends the run.
        finished = true;
        const settled = state.type === "fulfilled" ? state.value : state.error;
        try {
          const promised = nextPromisedCall();
          if (promised) {
            await promised.run();
            continue;
          }
          if (!outcome) {
            // Taking what the program returned or threw reads its own objects:
            // `toJSON` or a getter is the program's code, and may make calls.
            // Loop again so those are handled like the rest.
            outcome = state.type === "rejected"
              ? { thrown: fromGuest(settled) }
              : returned(settled);
            continue;
          }
        } finally {
          drop(settled);
        }
        if ("thrown" in outcome) throw outcome.thrown;
        // What the program made and did not wait for, in the order it made them.
        const unsent = [
          ...[...declared].map(([id, { operation, args }]) => ({ id, operation, args })),
          ...dropped,
        ].sort((a, b) => a.id - b.id).map(({ operation, args }) => ({ operation, args }));
        if (unsent.length) {
          if (!options.unsent) throw unawaitedOperation(namespace, unsent.length);
          await options.unsent(unsent);
        }
        if ("invalid" in outcome) throw outcome.invalid;
        return outcome.json;
      }
      if (vm.runtime.hasPendingJob()) {
        let job: ReturnType<typeof vm.runtime.executePendingJobs>;
        try {
          job = vm.runtime.executePendingJobs(1);
        } catch (error) {
          throw vmFailure(error);
        }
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

  let value: string | undefined;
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
    else if (isWasmMemoryTrap(failure.error) || isWasmOom(failure.error)) {
      failure = { error: resourceLimitFor(limits, "memory") };
    }
  }
  if (!faulted) {
    try {
      releaseArena();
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
