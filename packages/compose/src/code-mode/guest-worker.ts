/**
 * Worker entry for Code Mode programs. It owns one QuickJS VM, runs one
 * program, and asks the host for each api operation. The host terminates the
 * worker afterwards. Loaded by `worker-host.ts` under Deno (Web Worker) and
 * Node (`node:worker_threads`); keep it free of top-level await, which the
 * CommonJS npm build rejects.
 *
 * @module code-mode/guest-worker
 */

import { getQuickJS } from "quickjs-emscripten";
import { CodeModeError, codeModeErrorFromFields } from "./errors.ts";
import { runVm } from "./sandbox-core.ts";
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

void connect().then((port) => {
  if (!port) return;
  const waiting = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  let nextCall = 0;
  let started = false;

  port.listen((message) => {
    if (message.type === "reply") {
      const waiter = waiting.get(message.id);
      if (!waiter) return;
      waiting.delete(message.id);
      if (message.ok) waiter.resolve(JSON.parse(message.json));
      else {
        waiter.reject(
          codeModeErrorFromFields(message.error) ??
            new CodeModeError("OPERATION_FAILED", "The operation failed", "Retry once"),
        );
      }
      return;
    }
    if (message.type !== "run" || started) return;
    started = true;
    const cancel = new Int32Array(message.cancel);
    getQuickJS().then((quickjs) =>
      runVm({
        quickjs,
        code: message.code,
        params: message.params,
        limits: message.limits,
        isCancelled: () => Atomics.load(cancel, 0) === 1,
        call: (operation, args) =>
          new Promise((resolve, reject) => {
            const id = nextCall++;
            waiting.set(id, { resolve, reject });
            port.post({ type: "call", id, operation, args });
          }),
      })
    ).then(
      (value) => port.post({ type: "done", value }),
      (error) =>
        port.post({
          type: "fail",
          error: (error instanceof CodeModeError ? error : new CodeModeError(
            "SANDBOX_FAILED",
            "The sandbox failed while running the program",
            "Run the program again",
          )).toJSON(),
        }),
    );
  });
  port.post({ type: "ready" });
});
