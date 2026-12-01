/**
 * Host side of worker isolation: one short-lived worker per program, so a
 * CPU-bound guest cannot block the server's event loop.
 *
 * Stopping relies on a SharedArrayBuffer flag read by the QuickJS interrupt
 * handler. `terminate()` is only a backstop: under Deno it does not stop a
 * thread that is still spinning.
 *
 * @module code-mode/worker-host
 */

import { CodeModeError, codeModeErrorFromFields } from "./errors.ts";
import {
  type EncodedSurface,
  encodeHostValue,
  HostErrorCarrier,
  operationFailed,
  type SandboxResourceLimits,
  type UnsentCall,
} from "./sandbox-core.ts";
import type { GuestMessage, HostMessage } from "./worker-protocol.ts";

/** Time a stopped guest has to report before the host gives up on it. */
const STOP_GRACE_MS = 250;

type WorkerRuntime = "deno" | "node" | "browser";

function workerRuntime(scope: object = globalThis): WorkerRuntime | undefined {
  const { Deno: deno, process, Worker } = scope as {
    Deno?: { version?: { deno?: unknown } };
    process?: { versions?: { node?: unknown } };
    Worker?: unknown;
  };
  if (typeof deno?.version?.deno === "string") {
    return typeof Worker === "function" ? "deno" : undefined;
  }
  if (typeof process?.versions?.node === "string") return "node";
  return typeof Worker === "function" ? "browser" : undefined;
}

/**
 * Why worker isolation cannot run here, or undefined when it can. `scope` is the
 * global object to inspect.
 */
export function workerIsolationUnavailable(
  scope: object = globalThis,
  worker: URL = guestUrl(),
): string | undefined {
  if (typeof SharedArrayBuffer !== "function") return "SharedArrayBuffer is not available";
  const runtime = workerRuntime(scope);
  if (!runtime) return "Workers are not available in this runtime";
  // The guest entry connects through Deno's Web Worker port or node:worker_threads.
  if (runtime === "browser") return "Browser workers are not supported by the Code Mode guest";
  if (runtime === "node") {
    return nodeWorkerPermission((scope as { process?: NodeProcessLike }).process);
  }
  return denoWorkerPermission(worker);
}

/** The part of `process` that tells whether Node's permission model allows workers. */
export interface NodeProcessLike {
  readonly permission?: { has?(scope: string): boolean };
  readonly execArgv?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Why Node's enforced permission model forbids workers, or undefined. Audit mode
 * (`--permission-audit`) reports a missing grant but still creates the worker, so it
 * does not count.
 */
export function nodeWorkerPermission(process: NodeProcessLike | undefined): string | undefined {
  const has = process?.permission?.has;
  if (typeof has !== "function") return undefined;
  const audit = [...(process?.execArgv ?? []), process?.env?.NODE_OPTIONS ?? ""].some((option) =>
    option.includes("--permission-audit")
  );
  if (audit) return undefined;
  try {
    return has.call(process?.permission, "worker") === false
      ? "Node's permission model does not allow worker threads (--allow-worker)"
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The permission Deno needs to load the guest module, or undefined for schemes it does
 * not gate. An import query must name the port: a bare `jsr.io` asks about every port
 * and reads "prompt", although Deno grants `jsr.io:443` by default.
 */
export function guestModulePermission(
  url: URL,
): { name: "read"; path: URL } | { name: "import"; host: string } | undefined {
  if (url.protocol === "file:") return { name: "read", path: url };
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { name: "import", host: `${url.hostname}:${port}` };
}

/**
 * A Deno worker inherits the host's permissions and must be able to load its module.
 * Only the module itself is checked: the modules it imports are not.
 */
function denoWorkerPermission(url: URL): string | undefined {
  const deno = (globalThis as {
    Deno?: {
      permissions?: {
        querySync?(descriptor: { name: string; path?: URL; host?: string }): { state: string };
      };
    };
  }).Deno;
  const query = deno?.permissions?.querySync;
  if (!query) return undefined;
  const descriptor = guestModulePermission(url);
  if (!descriptor) return undefined;
  try {
    const { state } = query.call(deno.permissions, descriptor);
    return state === "granted"
      ? undefined
      : `Deno has no ${descriptor.name} permission for the worker module ${url.href}`;
  } catch {
    // Older runtimes may not know the descriptor; the worker reports its own failure.
    return undefined;
  }
}

/**
 * Node options a file worker may repeat. Node rejects process-wide options such
 * as `--max-old-space-size` in a worker's `execArgv` (`ERR_WORKER_INVALID_EXEC_ARGV`),
 * and entry-point options such as `--input-type` or `-e` break it. Inheriting
 * the parent's list is no better: it carries the same flags. So only these
 * resolution and diagnostics options are forwarded.
 */
const WORKER_FLAGS_WITH_VALUE = new Set(["--conditions", "-C"]);
const WORKER_SWITCHES = new Set(["--enable-source-maps"]);

/** The part of the host's Node options that a Code Mode worker can start with. */
export function nodeWorkerExecArgv(execArgv: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < execArgv.length; index++) {
    const arg = execArgv[index];
    const name = arg.split("=", 1)[0];
    if (WORKER_SWITCHES.has(arg)) kept.push(arg);
    else if (WORKER_FLAGS_WITH_VALUE.has(name)) {
      kept.push(arg);
      if (!arg.includes("=") && index + 1 < execArgv.length) kept.push(execArgv[++index]);
    }
  }
  return kept;
}

/**
 * The host's `NODE_OPTIONS` reduced to what a Code Mode worker can start with. A
 * worker inherits the environment by default, so `--input-type` or
 * `--max-old-space-size` there would break it just like in `execArgv`.
 */
export function nodeWorkerNodeOptions(options: string | undefined): string {
  return nodeWorkerExecArgv(parseNodeOptions(options ?? "")).map(quoteNodeOption).join(" ");
}

/**
 * Split `NODE_OPTIONS` the way Node does: whitespace separates options, double
 * quotes group (and are dropped), and inside quotes a backslash escapes the next
 * character.
 */
export function parseNodeOptions(options: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quoted = false;
  for (let index = 0; index < options.length; index++) {
    const char = options[index];
    if (quoted && char === "\\" && index + 1 < options.length) {
      current += options[++index];
    } else if (char === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(char)) {
      if (started) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) tokens.push(current);
  return tokens.filter(Boolean);
}

/** One option in `NODE_OPTIONS` syntax: quoted when it holds whitespace, a quote or a backslash. */
function quoteNodeOption(option: string): string {
  return /[\s"\\]/.test(option) ? `"${option.replace(/["\\]/g, "\\$&")}"` : option;
}

/** The host's environment with `NODE_OPTIONS` reduced for a worker. */
export function nodeWorkerEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const { NODE_OPTIONS: options, ...rest } = env;
  const kept = nodeWorkerNodeOptions(options);
  return kept ? { ...rest, NODE_OPTIONS: kept } : rest;
}

interface GuestPort {
  post(message: HostMessage): void;
  terminate(): void;
}

function guestUrl(): URL {
  // dnt keeps this URL as written, so derive the extension from this module:
  // `.ts` from source or JSR, `.js` from the npm build.
  const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  return new URL(`./guest-worker${extension}`, import.meta.url);
}

/**
 * Load a Node builtin. The specifier is built at run time so that a bundler
 * targeting the browser or another runtime does not resolve it: `inline`
 * isolation must stay usable there.
 */
function importNodeBuiltin<T>(name: string): Promise<T> {
  return import(`node:${name}`);
}

async function spawn(
  onMessage: (message: GuestMessage) => void,
  /** `ended` is true when the worker's module ran to its end and the thread exited by itself. */
  onFailure: (ended?: boolean) => void,
  url: URL,
): Promise<GuestPort> {
  if (workerRuntime() === "node") {
    const { Worker } = await importNodeBuiltin<typeof import("node:worker_threads")>(
      "worker_threads",
    );
    const process = (globalThis as { process?: NodeProcessLike }).process;
    const worker = new Worker(url, {
      execArgv: nodeWorkerExecArgv(process?.execArgv ?? []),
      env: nodeWorkerEnv(process?.env ?? {}),
    });
    // A thread with nothing left to do exits with code 0: under Node that is
    // how a module that never served the sandbox ends. Deno keeps it alive.
    const onExit = (code: number) => onFailure(code === 0);
    worker.on("message", onMessage);
    worker.on("error", () => onFailure());
    worker.on("exit", onExit);
    return {
      post: (message) => worker.postMessage(message),
      terminate: () => {
        worker.off("exit", onExit);
        void worker.terminate();
      },
    };
  }
  const worker = new Worker(url, { type: "module" });
  worker.onmessage = (event: MessageEvent<GuestMessage>) => onMessage(event.data);
  worker.onerror = (event) => {
    event.preventDefault();
    onFailure();
  };
  worker.onmessageerror = () => onFailure();
  return { post: (message) => worker.postMessage(message), terminate: () => worker.terminate() };
}

/**
 * The reply for one host operation. The JSON text is bounded here, before it is
 * posted, so an oversized result never crosses the worker boundary (no parse and
 * no structured clone). The guest decodes the text.
 */
export function encodeReply(
  id: number,
  operation: string,
  value: unknown,
  valueLength: number,
  namespace: string,
  /** True when the host completed the call and its effect cannot be undone. */
  irreversible = false,
): HostMessage {
  const done = irreversible ? { irreversible: true as const } : {};
  try {
    // The same rule as the inline path: one function decides what crosses.
    const json = encodeHostValue(namespace, operation, value, valueLength);
    return { type: "reply", id, ok: true, json, ...done };
  } catch (error) {
    return { type: "reply", id, ok: false, error: (error as CodeModeError).toJSON(), ...done };
  }
}

/** Inputs of {@link runInWorker}. */
export interface WorkerRunInput {
  readonly code: string;
  /** What the program receives. Resolved by the caller, each constant as the JSON text of its value. */
  readonly surface: EncodedSurface;
  readonly limits: SandboxResourceLimits;
  /**
   * Host operation for the guest. `args` is the JSON text of the list of
   * arguments and `id` identifies the call. Rejections should be {@link CodeModeError}s.
   */
  call(operation: string, args: string, id: number): Promise<unknown>;
  /** The key of the record that stands for an earlier result, when the surface uses references. */
  readonly referenceKey?: string;
  /** The worker module to start instead of Compose's own, for a host that bundles its worker. */
  readonly worker?: URL;
  /** Called once the worker reported: from then on there is a guest to run the program. */
  started?(): void;
  /** True when the host completed call `id` and its effect cannot be undone. */
  mustDeliver?(id: number): boolean;
  /**
   * Decide about the calls a program that finished normally did not wait for.
   * Reject with a {@link CodeModeError} to fail the run.
   */
  unsent?(calls: UnsentCall[]): Promise<void>;
  /** Aborting stops the guest at its next interrupt check. */
  readonly signal: AbortSignal;
}

/** The error for a worker that could not be created at all. */
export function workerSpawnFailure(error: unknown): CodeModeError {
  if ((error as { code?: unknown } | null)?.code === "ERR_ACCESS_DENIED") {
    // Node refused the Worker constructor under its permission model.
    return new CodeModeError(
      "SANDBOX_UNAVAILABLE",
      "Worker isolation is unavailable: Node's permission model does not allow worker threads",
      'Start Node with --allow-worker, or configure isolation: "inline"',
      { context: { isolation: "worker" } },
    );
  }
  return sandboxFailed();
}

/**
 * The error for a worker that loaded but never reported: it stayed silent for
 * the wall time of the program (`wallMs`), or its module ran to its end and
 * the thread exited. No program ran, so this is no time limit of the program.
 */
export function workerNotStarted(wallMs?: number): CodeModeError {
  return new CodeModeError(
    "SANDBOX_FAILED",
    wallMs === undefined
      ? "The Code Mode worker ended without serving the sandbox"
      : `The Code Mode worker did not start within ${wallMs} ms`,
    'Check that the worker module loads and that its entry calls serveSandboxWorker, or configure isolation: "inline"',
    { context: { worker: "not-started", ...(wallMs !== undefined && { ms: wallMs }) } },
  );
}

function sandboxFailed(): CodeModeError {
  return new CodeModeError(
    "SANDBOX_FAILED",
    "The Code Mode worker stopped unexpectedly",
    'Run the program again. If the worker module cannot be loaded (a bundle without it, or a missing read or import permission), grant access to it or configure isolation: "inline"',
  );
}

/**
 * Run one program in a fresh worker and settle once: with the JSON text of
 * what the program returned (undefined when it returned nothing), or with a
 * {@link CodeModeError}. The worker is always terminated afterwards.
 *
 * @example
 * ```ts
 * const json = await runInWorker({
 *   code: "return 1 + 1;",
 *   surface: { namespace: "api", operations: {}, budgets: {} },
 *   limits: SANDBOX_RESOURCE_LIMITS,
 *   call: () => Promise.reject(new Error("unused")), signal: new AbortController().signal,
 * });
 * ```
 */
export function runInWorker(input: WorkerRunInput): Promise<string | undefined> {
  const cancel = new Int32Array(new SharedArrayBuffer(4));
  return new Promise((resolve, reject) => {
    let port: GuestPort | undefined;
    let settled = false;
    /** True once the worker reported: there is a guest that may need time to stop. */
    let ready = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      input.signal.removeEventListener("abort", stop);
      outcome();
      port?.terminate();
    };
    function stop() {
      if (!ready) {
        // No guest to wait for: the worker never reported.
        finish(() => reject(input.signal.reason));
        return;
      }
      Atomics.store(cancel, 0, 1);
      // A guest blocked in a host call is released by that call's own abort;
      // one stuck in a native operation gets a grace period, then is dropped.
      grace = setTimeout(
        () =>
          finish(() =>
            reject(
              new CodeModeError(
                "INTERRUPTED",
                "The program did not stop in time and was abandoned",
                "Run it again if the result is still needed",
              ),
            )
          ),
        STOP_GRACE_MS,
      );
    }
    if (input.signal.aborted) {
      reject(input.signal.reason);
      return;
    }
    input.signal.addEventListener("abort", stop, { once: true });

    const early: GuestMessage[] = [];
    const send = (message: HostMessage) => {
      try {
        port?.post(message);
      } catch {
        finish(() => reject(sandboxFailed()));
      }
    };
    const onMessage = (message: GuestMessage) => {
      if (settled) return;
      if (!port) {
        early.push(message);
        return;
      }
      switch (message.type) {
        case "ready":
          // A worker reports once: a second report starts nothing.
          if (ready) return;
          ready = true;
          input.started?.();
          send({
            type: "run",
            code: input.code,
            surface: input.surface,
            limits: input.limits,
            referenceKey: input.referenceKey,
            asksAboutUnsent: input.unsent !== undefined,
            cancel: cancel.buffer as SharedArrayBuffer,
          });
          return;
        case "unsent": {
          // The guest asks only when the host said it decides.
          const decide = input.unsent;
          if (!decide) {
            finish(() => reject(sandboxFailed()));
            return;
          }
          decide(message.calls).then(
            () => {
              if (!settled) send({ type: "unsent-reply", ok: true });
            },
            (error) => {
              if (settled) return;
              if (error instanceof CodeModeError) {
                send({
                  type: "unsent-reply",
                  ok: false,
                  error: CodeModeError.prototype.toJSON.call(error),
                });
              } else finish(() => reject(sandboxFailed()));
            },
          );
          return;
        }
        case "call": {
          const { id } = message;
          // Building a reply runs host-controlled code (a provider error's own
          // methods): any failure settles the run instead of escaping as a rejection.
          const reply = (build: () => HostMessage) => {
            if (settled) return;
            try {
              send(build());
            } catch {
              finish(() => reject(sandboxFailed()));
            }
          };
          input.call(message.operation, message.args, id).then(
            (value) =>
              reply(() =>
                encodeReply(
                  id,
                  message.operation,
                  value,
                  input.limits.valueLength,
                  input.surface.namespace,
                  input.mustDeliver?.(id) === true,
                )
              ),
            (error) =>
              reply(() => {
                // The worker rebuilds the carrier from the call it is waiting on.
                if (error instanceof HostErrorCarrier) {
                  return { type: "reply", id, ok: false, host: error.shown };
                }
                const failure = error instanceof CodeModeError
                  ? error
                  : operationFailed(input.surface.namespace, message.operation);
                return {
                  type: "reply",
                  id,
                  ok: false,
                  // The base serializer reads plain fields: a subclass cannot override it.
                  error: CodeModeError.prototype.toJSON.call(failure),
                };
              }),
          );
          return;
        }
        case "done":
          // A guest can finish during the stop grace period: an abort still wins.
          finish(() => input.signal.aborted ? reject(input.signal.reason) : resolve(message.json));
          return;
        case "fail":
          finish(() => reject(codeModeErrorFromFields(message.error) ?? sandboxFailed()));
          return;
      }
    };
    const onFailure = (ended = false) =>
      finish(() => reject(ended && !ready ? workerNotStarted() : sandboxFailed()));
    spawn(onMessage, onFailure, input.worker ?? guestUrl()).then(
      (spawned) => {
        if (settled) {
          spawned.terminate();
          return;
        }
        port = spawned;
        for (const message of early.splice(0)) onMessage(message);
      },
      (error) => finish(() => reject(workerSpawnFailure(error))),
    );
  });
}
