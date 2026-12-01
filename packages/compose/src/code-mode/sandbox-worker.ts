/**
 * The worker side of the Code Mode sandbox. A worker that calls
 * {@link serveSandboxWorker} owns one QuickJS VM, runs one program, and asks
 * the host for each operation; the host terminates it afterwards. It runs
 * under Deno (Web Worker) and Node (`node:worker_threads`). Keep this module
 * free of top-level await, which the CommonJS npm build rejects.
 *
 * Compose's own worker entry is the two lines below. A host bundled into one
 * file writes the same entry, bundles it next to its main file and names it in
 * the `worker` option of the sandbox:
 *
 * @example
 * ```ts
 * import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";
 *
 * serveSandboxWorker();
 * ```
 *
 * @module code-mode/sandbox-worker
 */

import { newEngine } from "./engine.ts";
import { CodeModeError, codeModeErrorFromFields } from "./errors.ts";
import { HostErrorCarrier, operationFailed, runVm, sandboxFailure } from "./sandbox-core.ts";
import type { GuestMessage, HostMessage } from "./worker-protocol.ts";

interface HostPort {
  post(message: GuestMessage): void;
  listen(handler: (message: HostMessage) => void): void;
}

/** The host port, or undefined when this module is loaded outside a worker. */
function connect(): Promise<HostPort | undefined> {
  const deno = (globalThis as { Deno?: { version?: { deno?: unknown } } }).Deno;
  if (typeof deno?.version?.deno === "string") {
    const workerScope = (globalThis as { WorkerGlobalScope?: abstract new () => unknown })
      .WorkerGlobalScope;
    if (typeof workerScope !== "function" || !(globalThis instanceof workerScope)) {
      return Promise.resolve(undefined);
    }
    const scope = globalThis as unknown as {
      postMessage(message: unknown): void;
      addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
    };
    return Promise.resolve({
      post: (message) => scope.postMessage(message),
      listen: (handler) => scope.addEventListener("message", (event) => handler(event.data)),
    });
  }
  return import("node:worker_threads").then(({ parentPort }) => {
    if (!parentPort) return undefined;
    return {
      post: (message) => parentPort.postMessage(message),
      listen: (handler) => parentPort.on("message", handler),
    };
  });
}

/** Run the one program the host sends on this port. */
function serve(port: HostPort): void {
  const waiting = new Map<
    number,
    { operation: string; resolve(json: string): void; reject(error: unknown): void }
  >();
  let started = false;
  let namespace = "";
  /** Calls the host completed and cannot undo: their result must reach the program. */
  const irreversible = new Set<number>();
  /** The run waiting for the host's decision about the calls it did not send. */
  let decision: { resolve(): void; reject(error: unknown): void } | undefined;

  port.listen((message) => {
    if (message.type === "unsent-reply") {
      const waiting = decision;
      decision = undefined;
      if (message.ok) waiting?.resolve();
      else waiting?.reject(codeModeErrorFromFields(message.error) ?? sandboxFailure());
      return;
    }
    if (message.type === "reply") {
      const waiter = waiting.get(message.id);
      if (!waiter) return;
      waiting.delete(message.id);
      if ("irreversible" in message && message.irreversible) irreversible.add(message.id);
      if (message.ok) waiter.resolve(message.json);
      else if ("host" in message) {
        // A host's own error: the carrier of the call this reply answers.
        waiter.reject(new HostErrorCarrier(namespace, waiter.operation, message.id, message.host));
      } else {
        waiter.reject(
          codeModeErrorFromFields(message.error) ?? operationFailed(namespace, waiter.operation),
        );
      }
      return;
    }
    if (message.type !== "run" || started) return;
    started = true;
    namespace = message.surface.namespace;
    const cancel = new Int32Array(message.cancel);
    newEngine(message.limits.memoryBytes).then((quickjs) =>
      runVm({
        quickjs,
        code: message.code,
        surface: message.surface,
        limits: message.limits,
        referenceKey: message.referenceKey,
        isCancelled: () => Atomics.load(cancel, 0) === 1,
        mustDeliver: (id) => irreversible.has(id),
        ...(message.asksAboutUnsent && {
          unsent: (calls) =>
            new Promise<void>((resolve, reject) => {
              decision = { resolve, reject };
              port.post({ type: "unsent", calls });
            }),
        }),
        // The call's own identifier pairs the reply with it.
        call: (operation, args, id) =>
          new Promise((resolve, reject) => {
            waiting.set(id, { operation, resolve, reject });
            port.post({ type: "call", id, operation, args });
          }),
      })
    ).then(
      (json) => port.post({ type: "done", ...(json !== undefined && { json }) }),
      (error) =>
        port.post({
          type: "fail",
          error: (error instanceof CodeModeError ? error : sandboxFailure()).toJSON(),
        }),
    );
  });
  port.post({ type: "ready" });
}

let serving: Promise<boolean> | undefined;

/**
 * Serve the sandbox host from the worker this is called in, and tell whether
 * it does: `true` in a worker, `false` anywhere else, where it does nothing.
 *
 * It takes the worker's message port for itself. Call it at the top of a
 * worker module that does nothing else: the one a host names in the `worker`
 * option of the sandbox. Calling it again changes nothing and gives the same
 * answer.
 *
 * @example
 * ```ts
 * serveSandboxWorker();
 * ```
 */
export function serveSandboxWorker(): Promise<boolean> {
  return serving ??= connect().then((port) => {
    if (!port) return false;
    serve(port);
    return true;
  });
}
