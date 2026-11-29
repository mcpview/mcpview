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
import type { SandboxLimits } from "./sandbox-core.ts";
import type { GuestMessage, HostMessage } from "./worker-protocol.ts";

/** Time a stopped guest has to report before the host gives up on it. */
const STOP_GRACE_MS = 250;

type WorkerRuntime = "web" | "node";

function workerRuntime(): WorkerRuntime | undefined {
  const deno = (globalThis as { Deno?: { version?: { deno?: unknown } } }).Deno;
  if (typeof deno?.version?.deno === "string") {
    return typeof (globalThis as { Worker?: unknown }).Worker === "function" ? "web" : undefined;
  }
  const process = (globalThis as { process?: { versions?: { node?: unknown } } }).process;
  if (typeof process?.versions?.node === "string") return "node";
  return typeof (globalThis as { Worker?: unknown }).Worker === "function" ? "web" : undefined;
}

/** Why worker isolation cannot run here, or undefined when it can. */
export function workerIsolationUnavailable(): string | undefined {
  if (typeof SharedArrayBuffer !== "function") return "SharedArrayBuffer is not available";
  if (!workerRuntime()) return "Workers are not available in this runtime";
  return undefined;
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

async function spawn(
  onMessage: (message: GuestMessage) => void,
  onFailure: () => void,
): Promise<GuestPort> {
  if (workerRuntime() === "node") {
    const { Worker } = await import("node:worker_threads");
    const worker = new Worker(guestUrl());
    worker.on("message", onMessage);
    worker.on("error", onFailure);
    worker.on("exit", onFailure);
    return {
      post: (message) => worker.postMessage(message),
      terminate: () => {
        worker.off("exit", onFailure);
        void worker.terminate();
      },
    };
  }
  const worker = new Worker(guestUrl(), { type: "module" });
  worker.onmessage = (event: MessageEvent<GuestMessage>) => onMessage(event.data);
  worker.onerror = (event) => {
    event.preventDefault();
    onFailure();
  };
  worker.onmessageerror = () => onFailure();
  return { post: (message) => worker.postMessage(message), terminate: () => worker.terminate() };
}

/** Inputs of {@link runInWorker}. */
export interface WorkerRunInput {
  readonly code: string;
  readonly params: Record<string, unknown>;
  readonly limits: SandboxLimits;
  /** Host operation for the guest. Rejections should be {@link CodeModeError}s. */
  call(operation: string, args: unknown[]): Promise<unknown>;
  /** Aborting stops the guest at its next interrupt check. */
  readonly signal: AbortSignal;
}

function sandboxFailed(): CodeModeError {
  return new CodeModeError(
    "SANDBOX_FAILED",
    "The Code Mode worker stopped unexpectedly",
    'Run the program again. If the worker file cannot be loaded (for example after bundling), configure isolation: "inline"',
  );
}

/**
 * Run one program in a fresh worker and settle once with its value or a
 * {@link CodeModeError}. The worker is always terminated afterwards.
 *
 * @example
 * ```ts
 * const value = await runInWorker({
 *   code: "return 1 + 1;", params: {}, limits: CODE_MODE_LIMITS,
 *   call: () => Promise.reject(new Error("unused")), signal: new AbortController().signal,
 * });
 * ```
 */
export function runInWorker(input: WorkerRunInput): Promise<unknown> {
  const cancel = new Int32Array(new SharedArrayBuffer(4));
  return new Promise((resolve, reject) => {
    let port: GuestPort | undefined;
    let settled = false;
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
          send({
            type: "run",
            code: input.code,
            params: input.params,
            limits: input.limits,
            cancel: cancel.buffer as SharedArrayBuffer,
          });
          return;
        case "call": {
          const { id } = message;
          input.call(message.operation, message.args).then(
            (value) => {
              if (settled) return;
              let json: unknown;
              try {
                // Structured clone rejects functions; keep the inline JSON semantics.
                json = JSON.parse(JSON.stringify(value ?? null));
              } catch {
                send({
                  type: "reply",
                  id,
                  ok: false,
                  error: new CodeModeError(
                    "OPERATION_FAILED",
                    `api.${message.operation} returned a value that is not JSON`,
                    "Return plain JSON from the host operation",
                  ).toJSON(),
                });
                return;
              }
              send({ type: "reply", id, ok: true, value: json });
            },
            (error) => {
              if (settled) return;
              send({
                type: "reply",
                id,
                ok: false,
                error: (error instanceof CodeModeError ? error : new CodeModeError(
                  "OPERATION_FAILED",
                  `api.${message.operation} failed`,
                  "Check the arguments, then retry once",
                )).toJSON(),
              });
            },
          );
          return;
        }
        case "done":
          finish(() => resolve(message.value));
          return;
        case "fail":
          finish(() => reject(codeModeErrorFromFields(message.error) ?? sandboxFailed()));
          return;
      }
    };
    spawn(onMessage, () => finish(() => reject(sandboxFailed()))).then(
      (spawned) => {
        if (settled) {
          spawned.terminate();
          return;
        }
        port = spawned;
        for (const message of early.splice(0)) onMessage(message);
      },
      () => finish(() => reject(sandboxFailed())),
    );
  });
}
