/**
 * Refresh engine for a view that shows data read from a server tool (view ADR 0007).
 *
 * The engine knows no tool name and no argument: the view hands it a read function and the engine
 * decides when to call it and whether to keep the answer. It never loads the App lifecycle.
 *
 * @module
 */

import { MCPViewError } from "../errors.ts";
import type {
  RefreshClock,
  RefreshFailureCode,
  RefreshOutcome,
  RefreshRead,
  RefreshState,
  RefreshTrigger,
  ViewerRefresh,
  ViewerRefreshOptions,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_FLOOR_MS = 2000;
/** Largest delay a platform timer honours; above it the timer fires after about 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** One read, from the moment it is requested until it is settled or invalidated. */
interface Run<T> {
  readonly promise: Promise<RefreshOutcome>;
  readonly resolve: (outcome: RefreshOutcome) => void;
  controller?: AbortController;
  timer?: unknown;
  started: boolean;
  /**
   * A `manual` or `after-write` caller waits on this run. When a newer read or a hold takes the run
   * over, that caller gets the outcome of the replacement, not `superseded`.
   */
  tracked: boolean;
  /** An answer was handed to `onResult`: it can no longer be superseded. */
  accepted: boolean;
}

function invalidOption(option: string, expected: string, received: unknown): MCPViewError {
  return new MCPViewError(
    "INVALID_REFRESH_OPTIONS",
    `Invalid refresh option "${option}": expected ${expected}.`,
    { option, expected, received: typeof received === "number" ? received : typeof received },
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isToolError(result: unknown): boolean {
  return typeof result === "object" && result !== null &&
    (result as { isError?: unknown }).isError === true;
}

/**
 * Create the refresh engine of one view.
 *
 * Throws an `MCPViewError` with code `INVALID_REFRESH_OPTIONS` when `onResult` is not a function,
 * `timeoutMs` is not a finite number above zero and at most 2147483647, or `floorMs` is not a finite number of at least
 * zero.
 *
 * @example
 * ```ts
 * import { createViewerRefresh } from "@mcpview/view/refresh";
 *
 * const refresher = createViewerRefresh<{ rows: number[] }>({
 *   onResult: (result) => console.log(result.rows),
 * });
 * refresher.setRead((signal) => Promise.resolve({ rows: [signal.aborted ? 0 : 1] }));
 * const outcome = await refresher.refresh("manual");
 * console.log(outcome.status); // "applied"
 * ```
 */
export function createViewerRefresh<T>(options: ViewerRefreshOptions<T>): ViewerRefresh<T> {
  if (typeof options?.onResult !== "function") {
    throw invalidOption("onResult", "a function", options?.onResult);
  }
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
  if (!isFiniteNumber(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS) {
    throw invalidOption(
      "timeoutMs",
      `a finite number above zero and at most ${MAX_TIMER_MS}`,
      timeoutMs,
    );
  }
  const floorMs = options.floorMs === undefined ? DEFAULT_FLOOR_MS : options.floorMs;
  if (!isFiniteNumber(floorMs) || floorMs < 0) {
    throw invalidOption("floorMs", "a finite number of at least zero", floorMs);
  }
  const { onResult, onState, isSupported } = options;
  const clock: Pick<RefreshClock, "now" | "setTimeout" | "clearTimeout"> = options.clock ?? {
    now: () => Date.now(),
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  };

  let read: RefreshRead<T> | undefined;
  let disposed = false;
  let current: Run<T> | undefined;
  let lastStartedAt: number | undefined;
  let state: RefreshState = { state: "idle" };
  /** The run allowed to publish state: a newer read or an invalidation takes the right away. */
  let latest: Run<T> | undefined;
  /** An `onResult` call is running. Answers wait behind it. */
  let applying = false;
  /** The answer waiting behind that call. Only the current run can wait. */
  let waiting: { readonly run: Run<T>; readonly result: T } | undefined;
  /** Number of holds not yet released. Nothing reads while it is above zero. */
  let holds = 0;
  /** The read that `manual` and `after-write` calls share until the last hold is released. */
  let parked: Run<T> | undefined;

  function setState(next: RefreshState): void {
    if (disposed) return;
    const same = state.state === next.state &&
      (state.state !== "failed" || next.state !== "failed" ||
        (state.code === next.code && state.error === next.error));
    if (same) return;
    state = next;
    try {
      onState?.(next);
    } catch (error) {
      console.error("[mcpview/view/refresh] onState threw; ignored.", error);
    }
  }

  function createRun(): Run<T> {
    let resolve!: (outcome: RefreshOutcome) => void;
    const promise = new Promise<RefreshOutcome>((r) => {
      resolve = r;
    });
    return { promise, resolve, started: false, tracked: false, accepted: false };
  }

  function clearRunTimer(run: Run<T>): void {
    const timer = run.timer;
    run.timer = undefined;
    if (timer === undefined) return;
    try {
      clock.clearTimeout(timer);
    } catch (error) {
      console.error("[mcpview/view/refresh] clock.clearTimeout threw; ignored.", error);
    }
  }

  function release(run: Run<T>): void {
    if (current === run) current = undefined;
    if (waiting?.run === run) waiting = undefined;
    clearRunTimer(run);
  }

  /** The caller of `run` gets the outcome of `target`, which replaces its read. */
  function forward(run: Run<T>, target: Run<T>): void {
    target.tracked = true;
    void target.promise.then(run.resolve);
  }

  /** The run that `manual` and `after-write` calls share while the engine is held. */
  function park(): Run<T> {
    parked ??= createRun();
    parked.tracked = true;
    return parked;
  }

  /**
   * Drop the pending read: abort it and ignore its answer. Its caller resolves `superseded`, unless
   * the call is tracked and `handover` names the read that replaces it.
   */
  function invalidatePending(handover?: () => Run<T>): void {
    const run = current;
    if (!run) return;
    latest = undefined;
    if (run.accepted) {
      // The answer is already being applied; it stays `applied`.
      current = undefined;
      if (state.state === "refreshing") setState({ state: "idle" });
      return;
    }
    const target = run.tracked ? handover?.() : undefined;
    release(run);
    // Idle first: an abort listener may start a new read, whose "refreshing" must not be erased.
    if (run.started) setState({ state: "idle" });
    run.controller?.abort();
    if (target) forward(run, target);
    else run.resolve({ status: "superseded" });
  }

  function fail(
    run: Run<T>,
    code: RefreshFailureCode,
    error?: unknown,
  ): void {
    const mayReport = latest === run;
    release(run);
    const outcome: RefreshOutcome = error === undefined
      ? { status: "failed", code }
      : { status: "failed", code, error };
    if (mayReport) {
      setState(
        error === undefined ? { state: "failed", code } : { state: "failed", code, error },
      );
    }
    run.resolve(outcome);
  }

  async function apply(run: Run<T>, result: T): Promise<void> {
    run.accepted = true;
    applying = true;
    const finish = (): void => {
      applying = false;
      const next = waiting;
      waiting = undefined;
      if (next) queueMicrotask(() => accept(next.run, next.result));
    };
    try {
      await onResult(result);
    } catch (error) {
      finish();
      fail(run, "apply-failed", error);
      return;
    }
    finish();
    release(run);
    if (latest === run) setState({ state: "idle" });
    run.resolve({ status: "applied" });
  }

  function accept(run: Run<T>, result: T): void {
    if (current !== run || run.accepted) return;
    clearRunTimer(run); // The read answered in time.
    if (applying) {
      // One answer is applied at a time: keep this one, but never wait forever.
      waiting = { run, result };
      try {
        run.timer = clock.setTimeout(() => {
          if (current !== run || run.accepted) return;
          run.timer = undefined;
          fail(run, "apply-failed", new Error("An earlier onResult is still running."));
        }, timeoutMs);
      } catch (error) {
        fail(run, "failed", error);
      }
      return;
    }
    let toolError: boolean;
    try {
      toolError = isToolError(result);
    } catch (error) {
      fail(run, "failed", error);
      return;
    }
    if (toolError) {
      fail(run, "tool-error", result);
      return;
    }
    void apply(run, result);
  }

  function start(run: Run<T>): void {
    const readFn = read;
    if (!readFn) {
      run.resolve({ status: "skipped", reason: "no-read" });
      release(run);
      return;
    }
    run.started = true;
    current = run;
    latest = run;
    const controller = new AbortController();
    run.controller = controller;
    try {
      lastStartedAt = clock.now();
      run.timer = clock.setTimeout(() => {
        if (current !== run || run.accepted) return;
        run.timer = undefined;
        // Settle first: an abort listener may replace the target or start a read.
        fail(run, "timeout");
        controller.abort();
      }, timeoutMs);
    } catch (error) {
      // A faulty clock must not leave the run half started.
      fail(run, "failed", error);
      return;
    }
    setState({ state: "refreshing" });
    // onState may have invalidated, replaced or disposed this run: do not read for nothing.
    if (current !== run) return;

    let pending: Promise<T>;
    try {
      pending = Promise.resolve(readFn(controller.signal));
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
      (result) => {
        if (current !== run || run.accepted) return;
        accept(run, result);
      },
      (error) => {
        if (current !== run || run.accepted) return;
        fail(run, "failed", error);
      },
    );
  }

  function trigger(kind: RefreshTrigger): Promise<RefreshOutcome> {
    if (disposed) return Promise.resolve({ status: "skipped", reason: "disposed" });
    // A misspelt trigger must not fall into "after-write", which drops the pending read.
    if (kind !== "manual" && kind !== "passive" && kind !== "after-write") {
      const error = invalidOption("trigger", '"manual", "passive" or "after-write"', kind);
      return Promise.resolve({ status: "failed", code: "failed", error });
    }
    if (!read) return Promise.resolve({ status: "skipped", reason: "no-read" });
    let supported = true;
    try {
      supported = isSupported ? isSupported() !== false : true;
    } catch {
      supported = false;
    }
    if (!supported) return Promise.resolve({ status: "skipped", reason: "unsupported" });

    if (holds > 0) {
      if (kind === "passive") return Promise.resolve({ status: "skipped", reason: "held" });
      return park().promise;
    }

    // A parked read that waits for its microtask is pending too.
    const pending = current && !current.accepted ? current : parked;
    if (kind === "manual") {
      if (pending) {
        pending.tracked = true;
        return pending.promise;
      }
    } else if (kind === "passive") {
      if (pending) return Promise.resolve({ status: "skipped", reason: "busy" });
      if (lastStartedAt !== undefined && clock.now() - lastStartedAt < floorMs) {
        return Promise.resolve({ status: "skipped", reason: "floor" });
      }
    } else {
      // after-write: calls made before the scheduled read starts share it.
      if (pending && !pending.started) {
        pending.tracked = true;
        return pending.promise;
      }
      const run = createRun();
      run.tracked = true;
      invalidatePending(() => run);
      // dispose() from an abort listener or `onState`: nothing may start or park any more.
      if (disposed) {
        run.resolve({ status: "superseded" });
        return run.promise;
      }
      // An abort listener or `onState` may have held the engine or started a read just now: it is
      // newer than the write. A read parked by that code, with its hold already released, waits
      // for its microtask and counts too.
      const newer = holds > 0 ? park() : current && !current.accepted ? current : parked;
      if (newer) {
        forward(run, newer);
        return newer.promise;
      }
      current = run;
      queueMicrotask(() => {
        if (current !== run || run.started) return;
        start(run);
      });
      return run.promise;
    }
    const run = createRun();
    run.tracked = kind === "manual";
    start(run);
    return run.promise;
  }

  return {
    setRead(next: RefreshRead<T> | undefined): void {
      if (disposed) return;
      // Replace first: an abort listener or `onState` that refreshes must meet the new target.
      read = next;
      invalidatePending();
      // Waiting calls read the new target, or have nothing to read. The target is tested now: an
      // abort listener or `onState` may have set a newer one meanwhile.
      if (read === undefined && parked) {
        const run = parked;
        parked = undefined;
        run.resolve({ status: "skipped", reason: "no-read" });
      }
      // A failure belonged to the previous target.
      if (state.state === "failed") setState({ state: "idle" });
    },
    invalidate(): void {
      if (disposed) return;
      invalidatePending();
    },
    hold(): () => void {
      if (disposed) return () => {};
      holds++;
      // Held before invalidating: an abort listener that refreshes must meet the hold.
      invalidatePending(park);
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        holds--;
        const run = parked;
        if (holds > 0 || !run) return;
        queueMicrotask(() => {
          if (disposed || holds > 0 || parked !== run) return;
          parked = undefined;
          start(run);
        });
      };
    },
    refresh(kind: RefreshTrigger = "manual"): Promise<RefreshOutcome> {
      try {
        return trigger(kind);
      } catch (error) {
        return Promise.resolve({ status: "failed", code: "failed", error });
      }
    },
    dispose(): void {
      if (disposed) return;
      // Silent: `onState` is not called after dispose(), so flag first, then drop the pending read.
      disposed = true;
      invalidatePending();
      read = undefined;
      const run = parked;
      parked = undefined;
      run?.resolve({ status: "superseded" });
    },
  };
}
