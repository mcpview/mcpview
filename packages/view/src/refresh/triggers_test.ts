/**
 * Tests of the `bindRefreshTriggers` contract (see `types.ts`). Fake window, fake document and a
 * fake interval clock: nothing here touches a real listener or timer.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { MCPViewError } from "../errors.ts";
import { createViewerRefresh } from "./engine.ts";
import { bindRefreshTriggers } from "./triggers.ts";
import type {
  RefreshClock,
  RefreshOutcome,
  RefreshRead,
  RefreshTrigger,
  RefreshTriggerOptions,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class FakeTarget {
  #listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  adds = 0;
  removes = 0;

  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null): void {
    if (!callback) return;
    this.adds++;
    let set = this.#listeners.get(type);
    if (!set) this.#listeners.set(type, set = new Set());
    set.add(callback);
  }

  removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null): void {
    if (!callback) return;
    this.removes++;
    this.#listeners.get(type)?.delete(callback);
  }

  count(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
  }

  get total(): number {
    let n = 0;
    for (const set of this.#listeners.values()) n += set.size;
    return n;
  }

  /** Runs the listeners synchronously. A listener that throws propagates, like a bug would. */
  dispatch(type: string): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) {
      const event = new Event(type);
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }
}

class FakeDocument extends FakeTarget {
  visibilityState = "visible";
}

type TimerEntry = { at: number; callback: () => void; every?: number };

/** All members of `RefreshClock`; time only moves through `advance()`. */
class FakeClock implements RefreshClock {
  time = 0;
  #seq = 0;
  #timers = new Map<number, TimerEntry>();
  intervalPeriods: number[] = [];

  now(): number {
    return this.time;
  }
  setTimeout(callback: () => void, ms: number): unknown {
    const id = ++this.#seq;
    this.#timers.set(id, { at: this.time + ms, callback });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }
  setInterval(callback: () => void, ms: number): unknown {
    const id = ++this.#seq;
    this.intervalPeriods.push(ms);
    this.#timers.set(id, { at: this.time + ms, callback, every: ms });
    return id;
  }
  clearInterval(handle: unknown): void {
    this.#timers.delete(handle as number);
  }
  get active(): number {
    return this.#timers.size;
  }
  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      let next: [number, TimerEntry] | undefined;
      for (const entry of this.#timers) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      const [id, timer] = next;
      this.time = Math.max(this.time, timer.at);
      if (timer.every === undefined) this.#timers.delete(id);
      else timer.at += timer.every;
      timer.callback();
    }
    this.time = target;
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 25; i++) await Promise.resolve();
}

/** A refresher that records how it is called. */
function fakeRefresher() {
  const calls: unknown[][] = [];
  return {
    calls,
    refresh: (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve<RefreshOutcome>({ status: "applied" });
    },
  };
}

function setup(options: Partial<RefreshTriggerOptions> = {}) {
  const window = new FakeTarget();
  const document = new FakeDocument();
  const clock = new FakeClock();
  const refresher = fakeRefresher();
  const unbind = bindRefreshTriggers(refresher, { window, document, clock, ...options });
  return { window, document, clock, refresher, unbind };
}

function assertInvalid(fn: () => unknown): void {
  const error = assertThrows(fn, MCPViewError);
  assertEquals(error.code as string, "INVALID_REFRESH_OPTIONS");
}

const PASSIVE = [["passive"]];

// ---------------------------------------------------------------------------
// Which events trigger a passive refresh
// ---------------------------------------------------------------------------

Deno.test("triggers: window focus calls refresh('passive') exactly once with that one argument", () => {
  const t = setup();
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, PASSIVE);
});

Deno.test("triggers: visibilitychange on the document calls refresh('passive') when visible", () => {
  const t = setup();
  t.document.dispatch("visibilitychange");
  assertEquals(t.refresher.calls, PASSIVE);
});

Deno.test("triggers: the listeners are bound on the right targets", () => {
  const t = setup();
  assertEquals(t.window.count("focus"), 1);
  assertEquals(t.document.count("visibilitychange"), 1);
  assertEquals(t.document.count("focus"), 0);
  assertEquals(t.window.count("visibilitychange"), 0);
});

Deno.test("triggers: nothing is called at bind time", () => {
  const t = setup({ intervalMs: 1000 });
  assertEquals(t.refresher.calls, []);
});

Deno.test("triggers: the default window is globalThis", () => {
  const document = new FakeDocument();
  const refresher = fakeRefresher();
  const unbind = bindRefreshTriggers(refresher, { document });
  try {
    globalThis.dispatchEvent(new Event("focus"));
    assertEquals(refresher.calls, PASSIVE);
  } finally {
    unbind();
  }
  globalThis.dispatchEvent(new Event("focus"));
  assertEquals(refresher.calls, PASSIVE, "unbind also removes the default-window listener");
});

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

Deno.test("visibility: a hidden document runs nothing, on any trigger", () => {
  const t = setup({ intervalMs: 1000 });
  t.document.visibilityState = "hidden";
  t.window.dispatch("focus");
  t.document.dispatch("visibilitychange");
  t.clock.advance(5000);
  assertEquals(t.refresher.calls, []);
});

Deno.test("visibility: only 'visible' counts, anything else is not visible", () => {
  const t = setup();
  t.document.visibilityState = "prerender";
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, []);
});

Deno.test("visibility: it is read at event time, not at bind time", () => {
  const document = new FakeDocument();
  document.visibilityState = "hidden";
  const t = setup({ document });
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, []);
  document.visibilityState = "visible";
  document.dispatch("visibilitychange");
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, [["passive"], ["passive"]]);
  document.visibilityState = "hidden";
  document.dispatch("visibilitychange");
  assertEquals(t.refresher.calls.length, 2, "going hidden refreshes nothing");
});

// ---------------------------------------------------------------------------
// isHeld is gone: hold() on the engine replaces it
// ---------------------------------------------------------------------------

Deno.test("isHeld: the binding does not keep the option, every trigger is forwarded", () => {
  let asked = 0;
  const t = setup({
    intervalMs: 1000,
    isHeld: () => {
      asked++;
      return true;
    },
  } as unknown as RefreshTriggerOptions);
  t.window.dispatch("focus");
  t.document.dispatch("visibilitychange");
  t.clock.advance(1000);
  assertEquals(t.refresher.calls, [["passive"], ["passive"], ["passive"]]);
  assertEquals(asked, 0, "an isHeld option is never consulted");
});

// ---------------------------------------------------------------------------
// Opt-in timer
// ---------------------------------------------------------------------------

Deno.test("timer: no timer when intervalMs is omitted", () => {
  const t = setup();
  assertEquals(t.clock.active, 0);
  assertEquals(t.clock.intervalPeriods, []);
  t.clock.advance(1_000_000);
  assertEquals(t.refresher.calls, []);
});

Deno.test("timer: intervalMs starts one interval of that period, each tick is a passive refresh", () => {
  const t = setup({ intervalMs: 1000 });
  assertEquals(t.clock.intervalPeriods, [1000]);
  assertEquals(t.clock.active, 1);
  t.clock.advance(999);
  assertEquals(t.refresher.calls, []);
  t.clock.advance(1);
  assertEquals(t.refresher.calls, PASSIVE);
  t.clock.advance(2000);
  assertEquals(t.refresher.calls.length, 3);
});

Deno.test("timer: ticks while hidden are dropped, later ticks still run", () => {
  const t = setup({ intervalMs: 1000 });
  t.document.visibilityState = "hidden";
  t.clock.advance(1000);
  assertEquals(t.refresher.calls, []);
  t.document.visibilityState = "visible";
  t.clock.advance(1000);
  assertEquals(t.refresher.calls, PASSIVE);
});

// ---------------------------------------------------------------------------
// intervalMs validation: fast fail, no side effect
// ---------------------------------------------------------------------------

Deno.test("intervalMs: not a finite number above zero throws INVALID_REFRESH_OPTIONS and binds nothing", () => {
  for (const intervalMs of [0, -1, Number.NaN, Infinity, -Infinity, "1000", null]) {
    const window = new FakeTarget();
    const document = new FakeDocument();
    const clock = new FakeClock();
    assertInvalid(() =>
      bindRefreshTriggers(fakeRefresher(), {
        window,
        document,
        clock,
        intervalMs,
      } as unknown as RefreshTriggerOptions)
    );
    assertEquals(window.total, 0, `no listener left behind for ${String(intervalMs)}`);
    assertEquals(document.total, 0);
    assertEquals(clock.active, 0);
  }
});

Deno.test("intervalMs: undefined is the same as omitted", () => {
  const t = setup({ intervalMs: undefined });
  assertEquals(t.clock.active, 0);
  t.unbind();
});

// ---------------------------------------------------------------------------
// unbind
// ---------------------------------------------------------------------------

Deno.test("unbind: removes the listeners and the timer, nothing triggers afterwards", () => {
  const t = setup({ intervalMs: 1000 });
  t.unbind();
  assertEquals(t.window.total, 0);
  assertEquals(t.document.total, 0);
  assertEquals(t.clock.active, 0);
  t.window.dispatch("focus");
  t.document.dispatch("visibilitychange");
  t.clock.advance(10_000);
  assertEquals(t.refresher.calls, []);
});

Deno.test("unbind: without a timer it still removes the listeners", () => {
  const t = setup();
  t.unbind();
  assertEquals(t.window.total, 0);
  assertEquals(t.document.total, 0);
});

Deno.test("unbind: calling it twice is safe and leaves a second binding alone", () => {
  const window = new FakeTarget();
  const document = new FakeDocument();
  const clock = new FakeClock();
  const first = fakeRefresher();
  const second = fakeRefresher();
  const unbindFirst = bindRefreshTriggers(first, { window, document, clock, intervalMs: 1000 });
  bindRefreshTriggers(second, { window, document, clock, intervalMs: 1000 });
  assertEquals(clock.active, 2);

  unbindFirst();
  unbindFirst();
  assertEquals(window.count("focus"), 1);
  assertEquals(document.count("visibilitychange"), 1);
  assertEquals(clock.active, 1, "the second binding keeps its timer");

  window.dispatch("focus");
  clock.advance(1000);
  assertEquals(first.calls, []);
  assertEquals(second.calls, [["passive"], ["passive"]]);
});

Deno.test("unbind: it returns a function", () => {
  const t = setup();
  assertEquals(typeof t.unbind, "function");
  assertEquals(t.unbind() as unknown, undefined);
});

// ---------------------------------------------------------------------------
// Board scenario with the real engine (drag, queued writes, one read after the drain)
// ---------------------------------------------------------------------------

/** Wraps a refresher and keeps the outcome promise of every call. */
function recording(engine: { refresh(trigger?: RefreshTrigger): Promise<RefreshOutcome> }) {
  const outcomes: Promise<RefreshOutcome>[] = [];
  return {
    outcomes,
    refresh: (trigger?: RefreshTrigger) => {
      const outcome = engine.refresh(trigger);
      outcomes.push(outcome);
      return outcome;
    },
  };
}

function controlledEngine() {
  const calls: { signal: AbortSignal; resolve: (value: string) => void }[] = [];
  const read: RefreshRead<string> = (signal) =>
    new Promise<string>((resolve) => calls.push({ signal, resolve }));
  const window = new FakeTarget();
  const document = new FakeDocument();
  const clock = new FakeClock();
  const results: string[] = [];
  const engine = createViewerRefresh<string>({
    onResult: (result) => {
      results.push(result);
    },
    clock,
  });
  engine.setRead(read);
  return { calls, window, document, clock, results, engine };
}

Deno.test("board: hold at drag start, triggers skipped held, one read after the queue drains", async () => {
  const { calls, window, document, clock, results, engine } = controlledEngine();
  const unbind = bindRefreshTriggers(engine, { window, document, clock, intervalMs: 1000 });

  // A passive read starts on focus.
  window.dispatch("focus");
  await flush();
  assertEquals(calls.length, 1);

  // The drag starts: the board holds the engine, which invalidates what is in flight.
  const release = engine.hold();
  assert(calls[0].signal.aborted);

  // Focus, visibility and the timer fire during the drag and the queued writes.
  window.dispatch("focus");
  document.dispatch("visibilitychange");
  clock.advance(10_000);
  await flush();
  assertEquals(calls.length, 1, "no read while the engine is held");

  // The stale read answers anyway.
  calls[0].resolve("stale");
  await flush();
  assertEquals(results, []);

  // Writes confirmed, queue drained: the board releases, the waiting call reads once.
  const outcome = engine.refresh("after-write");
  await flush();
  assertEquals(calls.length, 1, "the write waits for the release");
  release();
  await flush();
  assertEquals(calls.length, 2, "exactly one read after the drain");
  calls[1].resolve("board");
  assertEquals(await outcome, { status: "applied" });
  assertEquals(results, ["board"]);

  unbind();
  assertEquals(window.total + document.total + clock.active, 0);
});

Deno.test("held: focus, visibilitychange and the timer are forwarded and resolve skipped held", async () => {
  const { calls, window, document, clock, engine } = controlledEngine();
  const spy = recording(engine);
  const unbind = bindRefreshTriggers(spy, { window, document, clock, intervalMs: 1000 });
  const release = engine.hold();

  window.dispatch("focus");
  document.dispatch("visibilitychange");
  clock.advance(3000);
  await flush();
  assertEquals(spy.outcomes.length, 5, "the binder forwards, the engine decides");
  for (const outcome of spy.outcomes) {
    assertEquals(await outcome, { status: "skipped", reason: "held" });
  }
  assertEquals(calls.length, 0);

  // Nothing was waiting: the release reads nothing and skipped triggers are not replayed.
  release();
  await flush();
  assertEquals(calls.length, 0);
  unbind();
});

Deno.test("held: triggers do not read while a manual call waits, only the release does", async () => {
  const { calls, window, document, clock, results, engine } = controlledEngine();
  const unbind = bindRefreshTriggers(engine, { window, document, clock, intervalMs: 1000 });
  const release = engine.hold();
  const manual = engine.refresh("manual");

  window.dispatch("focus");
  document.dispatch("visibilitychange");
  clock.advance(5000);
  await flush();
  assertEquals(calls.length, 0, "triggers never start the waiting read");

  release();
  await flush();
  assertEquals(calls.length, 1, "one read for the waiting call");
  calls[0].resolve("fresh");
  assertEquals(await manual, { status: "applied" });
  assertEquals(results, ["fresh"]);
  unbind();
});

Deno.test("held: once released, triggers read again", async () => {
  const { calls, window, document, clock, engine } = controlledEngine();
  const unbind = bindRefreshTriggers(engine, { window, document, clock });
  const release = engine.hold();
  window.dispatch("focus");
  await flush();
  assertEquals(calls.length, 0);
  release();
  window.dispatch("focus");
  await flush();
  assertEquals(calls.length, 1);
  unbind();
});

Deno.test("held: a hidden document makes no call at all, held or not", async () => {
  const { window, document, clock, engine } = controlledEngine();
  const spy = recording(engine);
  const unbind = bindRefreshTriggers(spy, { window, document, clock, intervalMs: 1000 });
  document.visibilityState = "hidden";
  const release = engine.hold();
  window.dispatch("focus");
  clock.advance(3000);
  await flush();
  assertEquals(spy.outcomes.length, 0);
  release();
  unbind();
});

Deno.test("held: nested holds keep skipping until the last release", async () => {
  const { calls, window, document, clock, engine } = controlledEngine();
  const spy = recording(engine);
  const unbind = bindRefreshTriggers(spy, { window, document, clock });
  const one = engine.hold();
  const two = engine.hold();
  one();
  window.dispatch("focus");
  assertEquals(await spy.outcomes[0], { status: "skipped", reason: "held" });
  two();
  window.dispatch("focus");
  await flush();
  assertEquals(calls.length, 1);
  unbind();
});

Deno.test("board: triggers drive the real engine through the trigger type 'passive'", async () => {
  const seen: (RefreshTrigger | undefined)[] = [];
  const engine = createViewerRefresh<string>({ onResult: () => {}, clock: new FakeClock() });
  engine.setRead(() => Promise.resolve("x"));
  const original = engine.refresh.bind(engine);
  const spy = {
    refresh: (trigger?: RefreshTrigger) => {
      seen.push(trigger);
      return original(trigger);
    },
  };
  const window = new FakeTarget();
  const unbind = bindRefreshTriggers(spy, { window, document: new FakeDocument() });
  window.dispatch("focus");
  await flush();
  assertEquals(seen, ["passive"]);
  unbind();
});

Deno.test("intervalMs: above the platform timer limit throws INVALID_REFRESH_OPTIONS and binds nothing", () => {
  for (const intervalMs of [2 ** 31, 3e9]) {
    const window = new FakeTarget();
    const document = new FakeDocument();
    const clock = new FakeClock();
    assertInvalid(() =>
      bindRefreshTriggers(fakeRefresher(), { window, document, clock, intervalMs })
    );
    assertEquals(window.total, 0);
    assertEquals(document.total, 0);
    assertEquals(clock.active, 0);
  }
  const t = setup({ intervalMs: 2 ** 31 - 1 });
  assertEquals(t.clock.intervalPeriods, [2 ** 31 - 1]);
});

Deno.test("review 6: a timer that cannot start leaves no listener behind", () => {
  const target = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  let reads = 0;
  try {
    bindRefreshTriggers(
      {
        refresh: () => {
          reads += 1;
          return Promise.resolve({ status: "applied" as const });
        },
      },
      {
        window: target,
        document,
        intervalMs: 1000,
        clock: {
          setInterval: () => {
            throw new Error("no timer");
          },
          clearInterval: () => {},
        },
      },
    );
  } catch {
    // expected
  }
  target.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  assertEquals(reads, 0);
});
