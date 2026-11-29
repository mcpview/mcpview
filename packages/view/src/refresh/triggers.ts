/**
 * Passive refresh triggers for a view: window focus, visibility change and an opt-in timer.
 *
 * @module
 */

import { MCPViewError } from "../errors.ts";
import type { RefreshTriggerOptions, ViewerRefresh } from "./types.ts";

/** Largest delay a platform timer honours; above it the interval fires about every 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Call `refresher.refresh("passive")` on window focus, on `visibilitychange` and on the opt-in
 * timer. Each time, nothing runs unless the document is `visible`, and a held engine skips the
 * call itself. Returns a function that removes the listeners and the timer; calling it twice is
 * safe.
 *
 * Throws an `MCPViewError` with code `INVALID_REFRESH_OPTIONS` when `intervalMs` is not a finite
 * number above zero and at most 2147483647.
 *
 * @example
 * ```ts
 * import { bindRefreshTriggers, createViewerRefresh } from "@mcpview/view/refresh";
 *
 * const refresher = createViewerRefresh<unknown>({ onResult: () => {} });
 * const unbind = bindRefreshTriggers(refresher, { intervalMs: 60_000 });
 * // later, when the view goes away:
 * unbind();
 * refresher.dispose();
 * ```
 */
export function bindRefreshTriggers(
  refresher: Pick<ViewerRefresh<unknown>, "refresh">,
  options: RefreshTriggerOptions = {},
): () => void {
  const { intervalMs } = options;
  if (
    intervalMs !== undefined &&
    (!Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > MAX_TIMER_MS)
  ) {
    throw new MCPViewError(
      "INVALID_REFRESH_OPTIONS",
      `Invalid refresh option "intervalMs": expected a finite number above zero and at most ${MAX_TIMER_MS}.`,
      {
        option: "intervalMs",
        expected: `a finite number above zero and at most ${MAX_TIMER_MS}`,
        received: String(intervalMs),
      },
    );
  }
  // Read `window` off the global object: the npm build wraps a bare `globalThis` in a proxy, and a
  // browser refuses `addEventListener` called through it ("Illegal invocation").
  const win = options.window ??
    (globalThis as { window?: RefreshTriggerOptions["window"] }).window ?? globalThis;
  const doc = options.document ??
    (globalThis as { document?: RefreshTriggerOptions["document"] }).document;
  const clock = options.clock ?? {
    setInterval: (callback: () => void, ms: number) => globalThis.setInterval(callback, ms),
    clearInterval: (handle: unknown) => globalThis.clearInterval(handle as number),
  };

  const fire = (): void => {
    if (doc && doc.visibilityState !== "visible") return;
    try {
      Promise.resolve(refresher.refresh("passive")).catch(() => {});
    } catch {
      // refresh() never rejects by contract; a faulty stand-in must not break the listener.
    }
  };

  // The timer first: if it cannot start, nothing stays bound.
  const timer = intervalMs === undefined ? undefined : clock.setInterval(fire, intervalMs);
  win.addEventListener("focus", fire);
  doc?.addEventListener("visibilitychange", fire);

  let bound = true;
  return (): void => {
    if (!bound) return;
    bound = false;
    win.removeEventListener("focus", fire);
    doc?.removeEventListener("visibilitychange", fire);
    if (intervalMs !== undefined) clock.clearInterval(timer);
  };
}
