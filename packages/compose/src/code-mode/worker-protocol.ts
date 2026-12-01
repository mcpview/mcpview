/**
 * Messages between the host and the Code Mode guest worker. Only JSON values
 * and one SharedArrayBuffer (the cancel flag) cross the boundary.
 *
 * @module code-mode/worker-protocol
 */

import type { CodeModeErrorFields } from "./errors.ts";
import type { HostErrorShown, SandboxResourceLimits, UnsentCall } from "./sandbox-core.ts";
import type { SandboxSurface } from "./surface.ts";

/** Host to worker. */
export type HostMessage =
  | {
    readonly type: "run";
    readonly code: string;
    /** Plain data: a name, JSON constants and the table of operations. */
    readonly surface: SandboxSurface;
    readonly limits: SandboxResourceLimits;
    /** The key of the record that stands for an earlier result, when the surface uses references. */
    readonly referenceKey?: string;
    /** True when the host decides about unsent calls: the guest then asks before it completes. */
    readonly asksAboutUnsent: boolean;
    /** Int32Array flag: 1 asks the guest to stop at its next interrupt check. */
    readonly cancel: SharedArrayBuffer;
  }
  | {
    /** The host lets the program's value stand although calls were not sent. */
    readonly type: "unsent-reply";
    readonly ok: true;
  }
  | {
    /** The host refuses: the run fails with this error. */
    readonly type: "unsent-reply";
    readonly ok: false;
    readonly error: CodeModeErrorFields;
  }
  | {
    readonly type: "reply";
    readonly id: number;
    readonly ok: true;
    /** The JSON text of the result, already within `limits.valueLength`. */
    readonly json: string;
    /** The host completed this call and its effect cannot be undone. */
    readonly irreversible?: true;
  }
  | {
    readonly type: "reply";
    readonly id: number;
    readonly ok: false;
    readonly error: CodeModeErrorFields;
    /**
     * The host completed this call, its effect cannot be undone, and this error
     * is about its result, which could not be sent.
     */
    readonly irreversible?: true;
  }
  | {
    readonly type: "reply";
    readonly id: number;
    readonly ok: false;
    /** The host rejected with its own error: what the program is shown. */
    readonly host: HostErrorShown;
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
  /** The program finished normally with calls it did not wait for: the host decides. */
  | { readonly type: "unsent"; readonly calls: UnsentCall[] }
  | { readonly type: "done"; readonly value: unknown }
  | { readonly type: "fail"; readonly error: CodeModeErrorFields };
