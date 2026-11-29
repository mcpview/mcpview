/**
 * Contract of `@mcpview/view/refresh` (view ADR 0007).
 *
 * The view owns the read: it builds a function from a tool it knows and
 * arguments it has validated. The engine knows no tool name and no argument. It
 * only decides when to call the read and whether to keep the answer.
 *
 * The two functions of the subpath:
 * - `createViewerRefresh<T>(options: ViewerRefreshOptions<T>): ViewerRefresh<T>`
 *   in `engine.ts`;
 * - `bindRefreshTriggers(refresher: Pick<ViewerRefresh<unknown>, "refresh">,
 *   options?: RefreshTriggerOptions): () => void` in `triggers.ts`.
 *
 * `bindRefreshTriggers` calls `refresher.refresh("passive")` on window focus, on
 * `visibilitychange` and on the opt-in timer, each time only if the document is
 * `visible`. A held engine skips these calls itself. The returned function
 * removes the listeners and the timer; calling it twice is safe.
 *
 * @module
 */

/** Reads the data on screen again. The signal aborts when the answer is no longer wanted. */
export type RefreshRead<T> = (signal: AbortSignal) => Promise<T>;

/**
 * - `manual`: the user asked. Ignores the floor; joins a read already pending.
 * - `passive`: focus, visibility or timer. Skipped while the engine is held, while
 *   a read is pending or within the floor.
 * - `after-write`: a write the view made is confirmed. Invalidates at once, then
 *   reads once on the next microtask; calls made before that read starts share it.
 *
 * While the engine is held, `manual` and `after-write` calls wait for the last
 * release, then share one read.
 *
 * Any other value resolves `failed` with an `MCPViewError` of code
 * `INVALID_REFRESH_OPTIONS` and touches nothing.
 */
export type RefreshTrigger = "manual" | "passive" | "after-write";

export type RefreshSkipReason =
  | "no-read"
  | "held"
  | "busy"
  | "floor"
  | "unsupported"
  | "disposed";

/**
 * - `timeout`: no answer within `timeoutMs`.
 * - `failed`: the read threw or rejected.
 * - `tool-error`: the answer is an object with `isError === true`.
 * - `apply-failed`: `onResult` threw or rejected, or an earlier `onResult` was
 *   still running `timeoutMs` after this answer arrived.
 */
export type RefreshFailureCode = "timeout" | "failed" | "tool-error" | "apply-failed";

/**
 * How one `refresh()` call ended. Only `failed` is an error: `superseded` means newer data is
 * already on screen, and `skipped` (for example `unsupported`) did not read at all.
 */
export type RefreshOutcome =
  | { readonly status: "applied" }
  | { readonly status: "superseded" }
  | { readonly status: "skipped"; readonly reason: RefreshSkipReason }
  | { readonly status: "failed"; readonly code: RefreshFailureCode; readonly error?: unknown };

/** What the view may show about the current read. */
export type RefreshState =
  | { readonly state: "idle" }
  | { readonly state: "refreshing" }
  | { readonly state: "failed"; readonly code: RefreshFailureCode; readonly error?: unknown };

/** Injectable time source, so behaviour is deterministic under test. */
export interface RefreshClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/**
 * Options of `createViewerRefresh`.
 *
 * Invalid options throw an `MCPViewError` with code `INVALID_REFRESH_OPTIONS`
 * at creation: `onResult` not a function, `timeoutMs` not a finite number above
 * zero and at most 2147483647, or `floorMs` not a finite number of at least zero.
 */
export interface ViewerRefreshOptions<T> {
  /**
   * Apply a fresh answer, the way a tool result pushed by the host is applied.
   * Called only for an answer that is still wanted, never for an `isError` one.
   * It may call `setRead()`: the answer being applied stays `applied`.
   *
   * Render synchronously where possible: the engine cannot cancel an `onResult`
   * already running when a newer host result arrives. It must not await a
   * `refresh()` of the same instance, because answers wait for it to finish.
   */
  readonly onResult: (result: T) => void | Promise<void>;
  /** Reports state changes. Not called after `dispose()`. A throw here is logged and ignored. */
  readonly onState?: (state: RefreshState) => void;
  /** Return false when the host cannot run the read (no `serverTools`). Default: true. */
  readonly isSupported?: () => boolean;
  /**
   * Default 15000. A local expiry does not prove that the server stopped working. Separate from
   * any timeout of the view own tool call: align them when the view uses a shorter one.
   */
  readonly timeoutMs?: number;
  /** Default 2000. A passive refresh waits this long after the last read started. */
  readonly floorMs?: number;
  /** Default: the global timers and `Date.now`. */
  readonly clock?: Pick<RefreshClock, "now" | "setTimeout" | "clearTimeout">;
}

/**
 * One instance per view on screen.
 *
 * Invariants:
 * - At most one answer can be accepted at any time: an answer that arrives while an earlier
 *   `onResult` is still pending waits for it to finish, at most `timeoutMs`, and is dropped if
 *   invalidated meanwhile.
 * - Only the newest read publishes its state.
 * - An answer or error from an invalidated read is ignored: no `onResult`, no
 *   failed state.
 * - A `manual` or `after-write` call never loses track of its read: when a newer
 *   `after-write` or a `hold()` takes its read over, the call resolves with the
 *   outcome of the read that replaces it. So `applied` means that a read started
 *   after that call's write is on screen.
 * - A call resolves `superseded` at once, even if its read never settles, when
 *   `setRead()`, `invalidate()` or `dispose()` drops the read, or when a passive
 *   read is taken over.
 * - Invalidating a pending read aborts its signal and leaves the state `idle`.
 * - Once `onResult` has been called the answer counts as `applied`, unless
 *   `onResult` itself fails.
 * - A failure never calls `onResult`, so the values on screen stay.
 */
export interface ViewerRefresh<T> {
  /**
   * The host pushed a new result. In one step: invalidate the pending read and
   * replace it, or clear it with `undefined`. Clears a `failed` state, which
   * belonged to the previous target. Does not read.
   */
  setRead(read: RefreshRead<T> | undefined): void;
  /**
   * A write is confirmed: invalidate the pending read without starting another. It does not block
   * passive reads: hold the engine across a pending commit or read-back delay.
   */
  invalidate(): void;
  /**
   * The screen has local changes in progress, for example a dragged card or
   * queued writes. The pending read is invalidated, and nothing reads until every
   * hold is released. Returns the release function; calling it twice is safe.
   *
   * While held, `passive` calls are skipped `held`; `manual` and `after-write`
   * calls wait. When the last hold is released and some call waits, one read
   * runs on the next microtask and every waiting call resolves with its outcome
   * (`skipped` `no-read` if the target was cleared meanwhile). `setRead()` keeps
   * the waiting calls, which then read the new target; `setRead(undefined)`
   * resolves them `skipped` `no-read`. `dispose()` resolves them `superseded`.
   *
   * A passive read in flight is aborted for good: releasing starts nothing when no call waits.
   */
  hold(): () => void;
  /**
   * Never rejects. Default trigger: `manual`.
   *
   * Checks in order: disposed, unknown trigger, no read, unsupported, held, then
   * the trigger's own rule.
   */
  refresh(trigger?: RefreshTrigger): Promise<RefreshOutcome>;
  /**
   * Abort the pending read and ignore everything that follows. Safe to call twice.
   * Silent: `onState` is not called, and a pending `refresh()` call resolves `superseded`.
   */
  dispose(): void;
}

/**
 * Options of `bindRefreshTriggers`. An `intervalMs` that is not a finite number
 * above zero and at most 2147483647 (the platform timer limit) throws an
 * `MCPViewError` with code `INVALID_REFRESH_OPTIONS`.
 */
export interface RefreshTriggerOptions {
  /** Default: `globalThis`. Receives the `focus` listener. */
  readonly window?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Default: `globalThis.document`. Receives `visibilitychange`; nothing runs while hidden. */
  readonly document?: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    readonly visibilityState: string;
  };
  /** Opt-in timer. No timer when omitted. */
  readonly intervalMs?: number;
  /** Default: the global timers. */
  readonly clock?: Pick<RefreshClock, "setInterval" | "clearInterval">;
}
