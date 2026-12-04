/**
 * Report the view's intrinsic size to the host without `requestAnimationFrame`.
 *
 * ext-apps' `autoResize` measures inside `requestAnimationFrame`, triggered by
 * a `ResizeObserver`. Chromium suspends both in render-throttled frames: a
 * sandboxed cross-origin MCP App iframe that is off screen (a tile below the
 * fold of a Compose board, a collapsed panel) never reports its rendered size,
 * so the host keeps a default height until the frame becomes visible.
 *
 * This reporter is driven by a `MutationObserver` (microtask-based, not
 * throttled), `document.fonts.ready`, and window resizes, coalesced on a
 * timer. It measures like ext-apps (`<html>` at `max-content`, a forced
 * synchronous layout that also works in throttled frames) and sends only
 * changes, so it complements ext-apps instead of competing with it.
 *
 * @module
 */

/** Size sent with `ui/notifications/size-changed`. */
export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

/** Browser surface the reporter needs; injectable for tests. */
export interface SizeReporterEnvironment {
  readonly document: {
    readonly documentElement: {
      readonly style: { height: string };
      getBoundingClientRect(): { readonly height: number };
    };
    readonly fonts?: { readonly ready: Promise<unknown> };
  };
  readonly window: {
    readonly innerWidth: number;
    addEventListener(type: "resize", listener: () => void): void;
    removeEventListener(type: "resize", listener: () => void): void;
  };
  observeMutations(target: unknown, callback: () => void): { disconnect(): void };
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Measure the document's intrinsic size the way ext-apps does. */
export function measureViewSize(env: SizeReporterEnvironment): ViewSize {
  const root = env.document.documentElement;
  const previous = root.style.height;
  root.style.height = "max-content";
  const height = Math.ceil(root.getBoundingClientRect().height);
  root.style.height = previous;
  return { width: Math.ceil(env.window.innerWidth), height };
}

/**
 * Start reporting `target`'s document size through `send`. Returns a stop
 * function. `send` failures are logged, never thrown.
 */
export function installSizeReporter(
  target: unknown,
  send: (size: ViewSize) => unknown,
  env: SizeReporterEnvironment,
): () => void {
  let last: ViewSize | undefined;
  let timer: unknown;
  let stopped = false;

  const report = () => {
    timer = undefined;
    if (stopped) return;
    const size = measureViewSize(env);
    if (size.width <= 0 || size.height <= 0) return;
    if (last && last.width === size.width && last.height === size.height) return;
    last = size;
    try {
      const sent = send(size);
      if (sent instanceof Promise) {
        sent.catch((error) => console.warn("[mcp-view] size report failed:", error));
      }
    } catch (error) {
      console.warn("[mcp-view] size report failed:", error);
    }
  };
  const schedule = () => {
    if (stopped || timer !== undefined) return;
    timer = env.setTimeout(report, 0);
  };

  const observer = env.observeMutations(target, schedule);
  env.window.addEventListener("resize", schedule);
  env.document.fonts?.ready.then(schedule, () => {});
  schedule();

  return () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    env.window.removeEventListener("resize", schedule);
    if (timer !== undefined) env.clearTimeout(timer);
    timer = undefined;
  };
}

/** The real browser environment, or `undefined` outside a DOM. */
export function browserSizeReporterEnvironment(): SizeReporterEnvironment | undefined {
  const g = globalThis as unknown as {
    document?: SizeReporterEnvironment["document"];
    window?: SizeReporterEnvironment["window"];
    MutationObserver?: new (cb: () => void) => {
      observe(target: unknown, options: Record<string, boolean>): void;
      disconnect(): void;
    };
  };
  const { document, window, MutationObserver } = g;
  if (!document?.documentElement || !window || typeof MutationObserver !== "function") {
    return undefined;
  }
  return {
    document,
    window,
    observeMutations(target, callback) {
      const observer = new MutationObserver(callback);
      observer.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      return observer;
    },
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  };
}
