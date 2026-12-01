/**
 * Messages between the host and the Code Mode guest worker. Every value of a
 * program crosses as JSON text, never as a tree of objects: copying a tree
 * between threads has a nesting limit of its own, which the other isolation
 * does not have. One SharedArrayBuffer crosses too: the cancel flag.
 *
 * @module code-mode/worker-protocol
 */

import type { CodeModeErrorFields } from "./errors.ts";
import type {
  EncodedSurface,
  HostErrorShown,
  SandboxResourceLimits,
  UnsentCall,
} from "./sandbox-core.ts";

/** Host to worker. */
export type HostMessage =
  | {
    readonly type: "run";
    readonly code: string;
    /** Plain data: a name, the JSON text of each constant and the table of operations. */
    readonly surface: EncodedSurface;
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
    /** The JSON text of the list of arguments. */
    readonly args: string;
  }
  /** The program finished normally with calls it did not wait for: the host decides. */
  | { readonly type: "unsent"; readonly calls: UnsentCall[] }
  /** `json` is the JSON text of what the program returned; absent when it returned nothing. */
  | { readonly type: "done"; readonly json?: string }
  | { readonly type: "fail"; readonly error: CodeModeErrorFields };
