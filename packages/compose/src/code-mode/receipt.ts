import type { UiSyncRule } from "../core/types/sync-rules.ts";
import type { SnippetViewDeclaration } from "./views.ts";

/**
 * Execution receipts of Code Mode chains: what ran, what it was given, what it
 * returned, and SHA-256 digests a verifier can recompute.
 *
 * Digests are over canonical JSON ({@link canonicalJson}) encoded as UTF-8, except
 * `codeSha256`, which is over the program text itself.
 *
 * @module code-mode/receipt
 */

/** How a chain was invoked: inline `code`, `code` with `saveAs`, or `replay`. */
export type SnippetChainMode = "code" | "saveAs" | "replay";

/** One `api.runSnippet` call of an execution, recorded by digest. */
export interface SnippetCallReceipt {
  /** 1-based position among the execution's `runSnippet` calls. */
  readonly seq: number;
  /** The receipt id the program was given for this call. */
  readonly receiptId: string;
  readonly provider: string;
  readonly name: string;
  /** SHA-256 of the canonical JSON of the snippet input. */
  readonly inputSha256: string;
  /** SHA-256 of the canonical JSON of `structuredContent.value`. */
  readonly outputValueSha256: string;
  /** SHA-256 of the canonical JSON of the whole native result. */
  readonly nativeResultSha256: string;
  /** UTF-8 size of that canonical JSON. */
  readonly nativeBytes: number;
  /** Wall time of the provider call, rounded to milliseconds. Not covered by any digest. */
  readonly durationMs: number;
}

/** A panel the program selected, without its native result. */
export interface SnippetExecutionPanel {
  readonly id: string;
  readonly receiptId: string;
  readonly provider: string;
  readonly name: string;
  readonly title: string;
  readonly view?: SnippetViewDeclaration;
}

/**
 * Receipt of one completed execution, passed to
 * {@link SnippetChainOptions.onComplete}. Deeply frozen. Only completed runs have
 * one: a run that failed, was aborted or timed out never reaches the hook.
 */
export interface SnippetChainExecutionReceipt {
  /** Unique per execution (a random UUID). */
  readonly executionId: string;
  readonly mode: SnippetChainMode;
  /** The name the chain was saved as; set only when `mode` is `"saveAs"`. */
  readonly savedAs?: string;
  /** The name of the saved chain that ran; set only when `mode` is `"replay"`. */
  readonly replayedName?: string;
  /** ISO 8601 UTC, when the program started. */
  readonly startedAt: string;
  /** ISO 8601 UTC, when the program returned. */
  readonly completedAt: string;
  readonly code: string;
  /** SHA-256 of the UTF-8 program text. */
  readonly codeSha256: string;
  /** The params with keys in canonical order. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly paramsSha256: string;
  /** What the program returned (`null` for nothing), with keys in canonical order. */
  readonly returnValue: unknown;
  readonly returnValueSha256: string;
  readonly calls: readonly SnippetCallReceipt[];
  /** Panels selected with `api.panel`, in selection order. */
  readonly panels: readonly SnippetExecutionPanel[];
  /** Sync rules declared with `api.sync`, in declaration order. */
  readonly sync: readonly UiSyncRule[];
}

/**
 * What `onComplete` may return to enrich the result. `receiptRef` is shown to the
 * model as `receiptRef`; `meta` is merged into the result `_meta`, except the keys
 * Code Mode owns (`io.mcpview/snippet-panels`, `io.mcpview/snippet-sync`), which
 * are rejected.
 */
export interface SnippetChainCompletion {
  readonly receiptRef?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

/**
 * JSON text with object keys sorted (by UTF-16 code unit) at every depth, so equal
 * values give equal text whatever their key order. Follows `JSON.stringify` for
 * everything else (`undefined` members are dropped, non-finite numbers become
 * `null`). Throws a `TypeError` for a value that is not JSON.
 *
 * @example
 * ```ts
 * canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }); // '{"a":[2,{"c":4,"d":3}],"b":1}'
 * ```
 */
export function canonicalJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) throw new TypeError("Expected a JSON value.");
  return stringifySorted(JSON.parse(text));
}

function stringifySorted(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stringifySorted).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${
      Object.keys(record).sort().map((key) =>
        `${JSON.stringify(key)}:${stringifySorted(record[key])}`
      )
        .join(",")
    }}`;
  }
  return JSON.stringify(value);
}

/** Lowercase hex SHA-256 of the UTF-8 text. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Freeze a JSON-like value and everything reachable from it. */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
