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
// isHeld
// ---------------------------------------------------------------------------

Deno.test("isHeld: while true, focus, visibilitychange and the timer are dropped", () => {
  let held = true;
  const t = setup({ intervalMs: 1000, isHeld: () => held });
  t.window.dispatch("focus");
  t.document.dispatch("visibilitychange");
  t.clock.advance(3000);
  assertEquals(t.refresher.calls, []);

  held = false;
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, PASSIVE);
});

Deno.test("isHeld: a dropped trigger is not replayed when the hold ends", () => {
  let held = true;
  const t = setup({ isHeld: () => held });
  t.window.dispatch("focus");
  held = false;
  assertEquals(t.refresher.calls, [], "the binder only reacts to new events");
});

Deno.test("isHeld: an isHeld that throws counts as held and the error does not escape", () => {
  const t = setup({
    intervalMs: 1000,
    isHeld: () => {
      throw new Error("board is gone");
    },
  });
  t.window.dispatch("focus");
  t.document.dispatch("visibilitychange");
  t.clock.advance(3000);
  assertEquals(t.refresher.calls, []);
});

Deno.test("isHeld: it is asked again on every trigger", () => {
  let asked = 0;
  const t = setup({
    isHeld: () => {
      asked++;
      return false;
    },
  });
  t.window.dispatch("focus");
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls.length, 2);
  assert(asked >= 2);
});

Deno.test("isHeld: only a value of true holds", () => {
  const t = setup({ isHeld: () => false });
  t.window.dispatch("focus");
  assertEquals(t.refresher.calls, PASSIVE);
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

Deno.test("timer: ticks while hidden or held are dropped, later ticks still run", () => {
  let held = false;
  const t = setup({ intervalMs: 1000, isHeld: () => held });
  t.document.visibilityState = "hidden";
  t.clock.advance(1000);
  t.document.visibilityState = "visible";
  held = true;
  t.clock.advance(1000);
  assertEquals(t.refresher.calls, []);
  held = false;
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

Deno.test("board: invalidate at drag start, triggers dropped while held, one read after the queue drains", async () => {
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

  let held = false;
  const unbind = bindRefreshTriggers(engine, {
    window,
    document,
    clock,
    intervalMs: 1000,
    isHeld: () => held,
  });

  // A passive read starts on focus.
  window.dispatch("focus");
  await flush();
  assertEquals(calls.length, 1);

  // The drag starts: the board holds the triggers and invalidates what is in flight.
  held = true;
  engine.invalidate();
  assert(calls[0].signal.aborted);

  // Focus, visibility and the timer fire during the drag and the queued writes.
  window.dispatch("focus");
  document.dispatch("visibilitychange");
  clock.advance(10_000);
  await flush();
  assertEquals(calls.length, 1, "no read while the board is held");

  // The stale read answers anyway.
  calls[0].resolve("stale");
  await flush();
  assertEquals(results, []);

  // Writes confirmed, queue drained: the board releases and asks for one read.
  held = false;
  const outcome = engine.refresh("after-write");
  await flush();
  assertEquals(calls.length, 2, "exactly one read after the drain");
  calls[1].resolve("board");
  assertEquals(await outcome, { status: "applied" });
  assertEquals(results, ["board"]);

  unbind();
  assertEquals(window.total + document.total + clock.active, 0);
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
