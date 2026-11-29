/**
 * Messages between the host and the Code Mode guest worker. Only JSON values
 * and one SharedArrayBuffer (the cancel flag) cross the boundary.
 *
 * @module code-mode/worker-protocol
 */

import type { CodeModeErrorFields } from "./errors.ts";
import type { SandboxLimits } from "./sandbox-core.ts";

/** Host to worker. */
export type HostMessage =
  | {
    readonly type: "run";
    readonly code: string;
    readonly params: Record<string, unknown>;
    readonly limits: SandboxLimits;
    /** Int32Array flag: 1 asks the guest to stop at its next interrupt check. */
    readonly cancel: SharedArrayBuffer;
  }
  | {
    readonly type: "reply";
    readonly id: number;
    readonly ok: true;
    /** The JSON text of the result, already within `limits.valueLength`. */
    readonly json: string;
  }
  | {
    readonly type: "reply";
    readonly id: number;
    readonly ok: false;
    readonly error: CodeModeErrorFields;
  };

/** Worker to host. */
export type GuestMessage =
  | { readonly type: "ready" }
  | {
    readonly type: "call";
    readonly id: number;
    readonly operation: string;
    readonly args: unknown[];
  }
  | { readonly type: "done"; readonly value: unknown }
  | { readonly type: "fail"; readonly error: CodeModeErrorFields };
