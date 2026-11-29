/**
 * Tests of the `createViewerRefresh` contract (see `types.ts`). They are written from the
 * contract only: a fake clock, deferred promises, no real timer.
 */
import { assert, assertEquals, assertFalse, assertStrictEquals, assertThrows } from "@std/assert";
import { MCPViewError } from "../errors.ts";
import { createViewerRefresh } from "./engine.ts";
import type {
  RefreshClock,
  RefreshOutcome,
  RefreshRead,
  RefreshState,
  RefreshTrigger,
  ViewerRefreshOptions,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Clock = Pick<RefreshClock, "now" | "setTimeout" | "clearTimeout">;

/** Deterministic clock: time only moves through `advance()`. */
class FakeClock implements Clock {
  time: number;
  #seq = 0;
  #timers = new Map<number, { at: number; callback: () => void }>();

  constructor(start = 0) {
    this.time = start;
  }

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

  get pendingTimers(): number {
    return this.#timers.size;
  }

  /** Moves time forward and runs due timers in order. Continuations need `flush()`. */
  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      let next: [number, { at: number; callback: () => void }] | undefined;
      for (const entry of this.#timers) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      this.#timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].callback();
    }
    this.time = target;
  }
}

/** Lets every pending microtask continuation run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 25; i++) await Promise.resolve();
}

/** One macrotask turn without a timer, so unhandled rejections get reported. */
function macrotask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });
}

async function tick(clock: FakeClock, ms: number): Promise<void> {
  clock.advance(ms);
  await flush();
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ReadCall<T> {
  readonly signal: AbortSignal;
  readonly deferred: Deferred<T>;
}

/** A read the test settles by hand. It records each call and its signal. */
function controlledRead<T = string>() {
  const calls: ReadCall<T>[] = [];
  const read: RefreshRead<T> = (signal) => {
    const d = deferred<T>();
    calls.push({ signal, deferred: d });
    return d.promise;
  };
  return { read, calls };
}

/** A read that ignores its signal and never settles. */
function neverSettlingRead<T = string>() {
  const signals: AbortSignal[] = [];
  const read: RefreshRead<T> = (signal) => {
    signals.push(signal);
    return new Promise<T>(() => {});
  };
  return { read, signals };
}

interface Tracked<T> {
  readonly settled: boolean;
  readonly value: T | undefined;
}

function track<T>(promise: Promise<T>): Tracked<T> {
  const box = { settled: false, value: undefined as T | undefined };
  promise.then((value) => {
    box.settled = true;
    box.value = value;
  });
  return box;
}

function harness<T = string>(
  options: Partial<ViewerRefreshOptions<T>> = {},
  clock: FakeClock = new FakeClock(),
) {
  const results: T[] = [];
  const states: RefreshState[] = [];
  const engine = createViewerRefresh<T>({
    onResult: (result) => {
      results.push(result);
    },
    onState: (state) => {
      states.push(state);
    },
    clock,
    ...options,
  });
  return {
    clock,
    engine,
    results,
    states,
    last: () => states.at(-1),
    names: () => states.map((s) => s.state),
  };
}

function assertInvalid(fn: () => unknown): void {
  const error = assertThrows(fn, MCPViewError);
  assertEquals(error.code as string, "INVALID_REFRESH_OPTIONS");
}

function create(options: Record<string, unknown>) {
  return createViewerRefresh<string>(options as unknown as ViewerRefreshOptions<string>);
}

/** Silences the console while the body runs: the contract says errors are logged. */
async function withQuietConsole(body: () => Promise<void>): Promise<void> {
  const saved = { error: console.error, warn: console.warn, log: console.log };
  console.error = () => {};
  console.warn = () => {};
  console.log = () => {};
  try {
    await body();
  } finally {
    console.error = saved.error;
    console.warn = saved.warn;
    console.log = saved.log;
  }
}

// ---------------------------------------------------------------------------
// Option validation (fast fail at creation)
// ---------------------------------------------------------------------------

Deno.test("options: onResult must be a function", () => {
  assertInvalid(() => create({}));
  assertInvalid(() => create({ onResult: undefined }));
  assertInvalid(() => create({ onResult: "nope" }));
  assertInvalid(() => create({ onResult: {} }));
});

Deno.test("options: timeoutMs must be a finite number above zero", () => {
  for (const timeoutMs of [0, -1, Number.NaN, Infinity, -Infinity, "100", null]) {
    assertInvalid(() => create({ onResult: () => {}, timeoutMs }));
  }
  create({ onResult: () => {}, timeoutMs: 1 });
  create({ onResult: () => {}, timeoutMs: 0.5 });
  create({ onResult: () => {}, timeoutMs: undefined });
});

Deno.test("options: floorMs must be a finite number of at least zero", () => {
  for (const floorMs of [-1, Number.NaN, Infinity, -Infinity, "100", null]) {
    assertInvalid(() => create({ onResult: () => {}, floorMs }));
  }
  create({ onResult: () => {}, floorMs: 0 });
  create({ onResult: () => {}, floorMs: 5 });
  create({ onResult: () => {}, floorMs: undefined });
});

Deno.test("options: invalid options throw at creation, never later", async () => {
  assertInvalid(() => create({ onResult: () => {}, timeoutMs: 0 }));
  // A valid instance does not throw from refresh(), whatever happens inside.
  const h = harness();
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "no-read" });
});

// ---------------------------------------------------------------------------
// Checks in order: disposed, no read, unsupported, then the trigger's own rule
// ---------------------------------------------------------------------------

Deno.test("refresh: without a read it is skipped no-read, for every trigger", async () => {
  const h = harness();
  for (const trigger of ["manual", "passive", "after-write"] as RefreshTrigger[]) {
    assertEquals(await h.engine.refresh(trigger), { status: "skipped", reason: "no-read" });
  }
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "no-read" });
  assertEquals(h.states, []);
});

Deno.test("refresh: isSupported false is skipped unsupported and never reads", async () => {
  const { read, calls } = controlledRead();
  let supported = false;
  const h = harness({ isSupported: () => supported });
  h.engine.setRead(read);
  for (const trigger of ["manual", "passive", "after-write"] as RefreshTrigger[]) {
    assertEquals(await h.engine.refresh(trigger), { status: "skipped", reason: "unsupported" });
  }
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);

  // The check runs on every call: the host may gain `serverTools` later.
  supported = true;
  const pending = h.engine.refresh("manual");
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("ok");
  assertEquals(await pending, { status: "applied" });
});

Deno.test("refresh: order of checks is no-read before unsupported, disposed before both", async () => {
  const h = harness({ isSupported: () => false });
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "no-read" });
  h.engine.setRead(controlledRead().read);
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "unsupported" });
  h.engine.dispose();
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "disposed" });
});

// ---------------------------------------------------------------------------
// Happy path, default trigger, states
// ---------------------------------------------------------------------------

Deno.test("refresh: a read that answers is applied once, state goes refreshing then idle", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  assertEquals(calls.length, 1);
  assertFalse(calls[0].signal.aborted);
  assertEquals(h.states, [{ state: "refreshing" }]);
  assertFalse(outcome.settled);
  calls[0].deferred.resolve("fresh");
  await flush();
  assertEquals(outcome.value, { status: "applied" });
  assertEquals(h.results, ["fresh"]);
  assertEquals(h.states, [{ state: "refreshing" }, { state: "idle" }]);
  assertFalse(calls[0].signal.aborted, "a finished read is not aborted");
});

Deno.test("refresh: the default trigger is manual (ignores the floor, joins a pending read)", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 10_000 });
  h.engine.setRead(read);
  const first = h.engine.refresh();
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  const second = h.engine.refresh();
  await flush();
  assertEquals(calls.length, 2, "manual is not held back by the floor");
  calls[1].deferred.resolve("b");
  assertEquals(await second, { status: "applied" });
  assertEquals(h.results, ["a", "b"]);
});

Deno.test("refresh: null and primitive answers are applied, only isError === true is refused", async () => {
  for (const answer of [null, 0, "text", false, { isError: false }, { isError: "true" }]) {
    const { read, calls } = controlledRead<unknown>();
    const results: unknown[] = [];
    const engine = createViewerRefresh<unknown>({
      onResult: (r) => {
        results.push(r);
      },
      clock: new FakeClock(),
    });
    engine.setRead(read);
    const pending = engine.refresh();
    await flush();
    calls[0].deferred.resolve(answer);
    assertEquals(await pending, { status: "applied" }, `answer ${JSON.stringify(answer)}`);
    assertEquals(results, [answer]);
  }
});

Deno.test("refresh: never rejects, whatever the read and onResult do", async () => {
  const boom = new Error("boom");
  const h1 = harness({
    onResult: () => {
      throw boom;
    },
  });
  h1.engine.setRead(() => Promise.resolve("x"));
  assertEquals((await h1.engine.refresh()).status, "failed");

  const h2 = harness();
  h2.engine.setRead(() => {
    throw boom;
  });
  assertEquals((await h2.engine.refresh()).status, "failed");

  const h3 = harness();
  h3.engine.setRead(() => Promise.reject(boom));
  assertEquals((await h3.engine.refresh()).status, "failed");
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

Deno.test("failure: a rejecting read is failed with the error and leaves the screen alone", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const pending = h.engine.refresh();
  await flush();
  const error = new Error("network down");
  calls[0].deferred.reject(error);
  const outcome = await pending;
  assertEquals(outcome.status, "failed");
  assert(outcome.status === "failed");
  assertEquals(outcome.code, "failed");
  assertStrictEquals(outcome.error, error);
  assertEquals(h.results, []);
  const state = h.last();
  assert(state?.state === "failed");
  assertEquals(state.code, "failed");
  assertStrictEquals(state.error, error);
});

Deno.test("failure: a read that throws synchronously is failed", async () => {
  const h = harness();
  const error = new Error("sync");
  h.engine.setRead(() => {
    throw error;
  });
  const outcome = await h.engine.refresh();
  assert(outcome.status === "failed");
  assertEquals(outcome.code, "failed");
  assertStrictEquals(outcome.error, error);
  assertEquals(h.results, []);
  assertEquals(h.last()?.state, "failed");
});

Deno.test("failure: an isError answer is tool-error and never reaches onResult", async () => {
  const { read, calls } = controlledRead<unknown>();
  const results: unknown[] = [];
  const states: RefreshState[] = [];
  const engine = createViewerRefresh<unknown>({
    onResult: (r) => {
      results.push(r);
    },
    onState: (s) => states.push(s),
    clock: new FakeClock(),
  });
  engine.setRead(read);
  const pending = engine.refresh();
  await flush();
  calls[0].deferred.resolve({ isError: true, content: [{ type: "text", text: "denied" }] });
  const outcome = await pending;
  assert(outcome.status === "failed");
  assertEquals(outcome.code, "tool-error");
  assertEquals(results, []);
  const last = states.at(-1);
  assert(last?.state === "failed");
  assertEquals(last.code, "tool-error");
});

Deno.test("failure: onResult throwing or rejecting is apply-failed", async () => {
  for (const mode of ["throw", "reject"] as const) {
    const error = new Error(`apply ${mode}`);
    const h = harness({
      onResult: () => {
        if (mode === "throw") throw error;
        return Promise.reject(error);
      },
    });
    h.engine.setRead(() => Promise.resolve("x"));
    const outcome = await h.engine.refresh();
    assert(outcome.status === "failed", mode);
    assertEquals(outcome.code, "apply-failed");
    assertStrictEquals(outcome.error, error);
    const state = h.last();
    assert(state?.state === "failed");
    assertEquals(state.code, "apply-failed");
  }
});

Deno.test("failure: a later successful refresh clears the failed state", async () => {
  const h = harness();
  let fail = true;
  h.engine.setRead(() => fail ? Promise.reject(new Error("x")) : Promise.resolve("ok"));
  assertEquals((await h.engine.refresh()).status, "failed");
  assertEquals(h.last()?.state, "failed");
  fail = false;
  assertEquals(await h.engine.refresh(), { status: "applied" });
  assertEquals(h.last(), { state: "idle" });
  assertEquals(h.results, ["ok"]);
});

Deno.test("onState: a throwing observer is ignored and does not change the outcome", async () => {
  await withQuietConsole(async () => {
    const h = harness({
      onState: () => {
        throw new Error("observer bug");
      },
    });
    h.engine.setRead(() => Promise.resolve("ok"));
    assertEquals(await h.engine.refresh(), { status: "applied" });
    assertEquals(h.results, ["ok"]);
    h.engine.setRead(() => Promise.reject(new Error("x")));
    assertEquals((await h.engine.refresh()).status, "failed");
  });
});

// ---------------------------------------------------------------------------
// Timeout
// ---------------------------------------------------------------------------

Deno.test("timeout: a read that ignores its signal and never settles ends failed timeout", async () => {
  const { read } = neverSettlingRead();
  const h = harness({ timeoutMs: 1000 });
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  await tick(h.clock, 999);
  assertFalse(outcome.settled, "one millisecond early");
  await tick(h.clock, 1);
  assert(outcome.settled, "exactly timeoutMs");
  const value = outcome.value as RefreshOutcome;
  assert(value.status === "failed");
  assertEquals(value.code, "timeout");
  assertEquals(h.results, []);
  const state = h.last();
  assert(state?.state === "failed");
  assertEquals(state.code, "timeout");
});

Deno.test("timeout: the default is 15000 ms", async () => {
  const { read } = neverSettlingRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  await tick(h.clock, 14_999);
  assertFalse(outcome.settled);
  await tick(h.clock, 1);
  assert(outcome.settled);
  assertEquals((outcome.value as RefreshOutcome).status, "failed");
});

Deno.test("timeout: an answer arriving after the timeout is ignored, the next refresh reads again", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ timeoutMs: 500 });
  h.engine.setRead(read);
  const first = h.engine.refresh();
  await flush();
  await tick(h.clock, 500);
  assertEquals((await first).status, "failed");
  calls[0].deferred.resolve("too late");
  await flush();
  assertEquals(h.results, []);
  assertEquals(h.last()?.state, "failed");

  const second = h.engine.refresh();
  await flush();
  assertEquals(calls.length, 2, "a timed-out read is not joined");
  calls[1].deferred.resolve("fresh");
  assertEquals(await second, { status: "applied" });
  assertEquals(h.results, ["fresh"]);
});

Deno.test("timeout: a read that settled in time never turns into a failure later", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ timeoutMs: 1000 });
  h.engine.setRead(read);
  const pending = h.engine.refresh();
  await flush();
  calls[0].deferred.resolve("ok");
  assertEquals(await pending, { status: "applied" });
  const before = h.states.length;
  await tick(h.clock, 60_000);
  assertEquals(h.states.length, before, "no state change from a stale timer");
  assertEquals(h.last(), { state: "idle" });
});

Deno.test("timeout: supersession resolves a never-settling read at once and its timer is moot", async () => {
  const { read } = neverSettlingRead();
  const h = harness({ timeoutMs: 1000 });
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  h.engine.invalidate();
  await flush();
  assert(outcome.settled, "resolved without waiting for the read or the timeout");
  assertEquals(outcome.value, { status: "superseded" });
  const before = h.states.length;
  await tick(h.clock, 60_000);
  assertEquals(h.states.length, before, "the timeout of an invalidated read stays silent");
  assertEquals(h.last(), { state: "idle" });
  assertEquals(h.results, []);
});

// ---------------------------------------------------------------------------
// Supersession and invalidation
// ---------------------------------------------------------------------------

Deno.test("setRead: a slow read does not overwrite a newer host result", async () => {
  const slow = controlledRead();
  const fresh = controlledRead();
  const h = harness();
  h.engine.setRead(slow.read);
  const outcome = track(h.engine.refresh());
  await flush();
  assertEquals(slow.calls.length, 1);

  // The host pushes a new result while the slow read is in flight.
  h.engine.setRead(fresh.read);
  assert(slow.calls[0].signal.aborted, "the old read is aborted");
  assertEquals(h.last(), { state: "idle" });
  await flush();
  assertEquals(outcome.value, { status: "superseded" });

  // The slow read answers anyway.
  slow.calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, [], "the stale answer is never applied");
  assertEquals(h.last(), { state: "idle" });

  // The next refresh uses the new read.
  const next = h.engine.refresh();
  await flush();
  assertEquals(slow.calls.length, 1);
  assertEquals(fresh.calls.length, 1);
  fresh.calls[0].deferred.resolve("current");
  assertEquals(await next, { status: "applied" });
  assertEquals(h.results, ["current"]);
});

Deno.test("setRead(undefined) invalidates the pending read and clears the read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  h.engine.setRead(undefined);
  assert(calls[0].signal.aborted);
  await flush();
  assertEquals(outcome.value, { status: "superseded" });
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "no-read" });
  calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, []);
  assertEquals(h.last(), { state: "idle" });
});

Deno.test("setRead: with nothing pending it only replaces the read and does not read", async () => {
  const a = controlledRead();
  const b = controlledRead();
  const h = harness();
  h.engine.setRead(a.read);
  h.engine.setRead(b.read);
  await flush();
  assertEquals(a.calls.length + b.calls.length, 0);
  const pending = h.engine.refresh();
  await flush();
  assertEquals([a.calls.length, b.calls.length], [0, 1]);
  b.calls[0].deferred.resolve("b");
  await pending;
});

Deno.test("invalidate: aborts the pending read, state idle, the call is superseded, no new read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  assertEquals(h.last(), { state: "refreshing" });
  h.engine.invalidate();
  assert(calls[0].signal.aborted);
  assertEquals(h.last(), { state: "idle" });
  await flush();
  assertEquals(outcome.value, { status: "superseded" });
  assertEquals(calls.length, 1, "invalidate does not start another read");
  calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, []);
});

Deno.test("invalidate: with nothing pending it is a harmless no-op", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.invalidate();
  h.engine.setRead(read);
  h.engine.invalidate();
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.results, []);
});

Deno.test("late rejection: an invalidated read that rejects makes no failed state and no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    const { read, calls } = controlledRead();
    const h = harness();
    h.engine.setRead(read);
    const outcome = track(h.engine.refresh());
    await flush();
    h.engine.invalidate();
    await flush();
    assertEquals(outcome.value, { status: "superseded" });
    const before = h.states.length;
    calls[0].deferred.reject(new Error("late failure"));
    await flush();
    await macrotask();
    assertEquals(unhandled, []);
    assertEquals(h.states.length, before, "no state change from the late error");
    assertEquals(h.last(), { state: "idle" });
    assertEquals(h.results, []);
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});

Deno.test("late rejection: a read superseded by setRead and rejecting later stays silent too", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    const { read, calls } = controlledRead();
    const h = harness();
    h.engine.setRead(read);
    const outcome = track(h.engine.refresh());
    await flush();
    h.engine.setRead(undefined);
    calls[0].deferred.reject(new Error("late"));
    await flush();
    await macrotask();
    assertEquals(unhandled, []);
    assertEquals(outcome.value, { status: "superseded" });
    assertEquals(h.last(), { state: "idle" });
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});

Deno.test("late answer: an invalidated read that resolves later is never applied, even with the same value", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const first = h.engine.refresh();
  await flush();
  h.engine.invalidate();
  assertEquals(await first, { status: "superseded" });
  const second = h.engine.refresh();
  await flush();
  assertEquals(calls.length, 2);
  calls[0].deferred.resolve("old");
  await flush();
  assertEquals(h.results, []);
  calls[1].deferred.resolve("new");
  assertEquals(await second, { status: "applied" });
  assertEquals(h.results, ["new"], "at most one answer accepted");
});

// ---------------------------------------------------------------------------
// Triggers: manual, passive
// ---------------------------------------------------------------------------

Deno.test("manual: joins a read already pending, one read and one answer for both calls", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = h.engine.refresh("manual");
  await flush();
  const b = h.engine.refresh("manual");
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("once");
  assertEquals(await a, { status: "applied" });
  assertEquals(await b, { status: "applied" });
  assertEquals(h.results, ["once"]);
});

Deno.test("manual: joined callers share a failure and a supersession", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = h.engine.refresh("manual");
  await flush();
  const b = h.engine.refresh("manual");
  calls[0].deferred.reject(new Error("x"));
  assertEquals((await a).status, "failed");
  assertEquals((await b).status, "failed");

  const c = h.engine.refresh("manual");
  await flush();
  const d = h.engine.refresh("manual");
  h.engine.invalidate();
  assertEquals(await c, { status: "superseded" });
  assertEquals(await d, { status: "superseded" });
});

Deno.test("manual: a pending passive read is joined, not duplicated", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const passive = h.engine.refresh("passive");
  await flush();
  const manual = h.engine.refresh("manual");
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("x");
  assertEquals(await passive, { status: "applied" });
  assertEquals(await manual, { status: "applied" });
  assertEquals(h.results, ["x"]);
});

Deno.test("manual: ignores the floor", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 2000 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  await tick(h.clock, 1);
  const second = h.engine.refresh("manual");
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  assertEquals(await second, { status: "applied" });
});

Deno.test("passive: skipped busy while a read is pending, and the pending read is untouched", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "busy" });
  await tick(h.clock, 15_000 - 1);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "busy" });
  assertEquals(calls.length, 1);
  assertFalse(calls[0].signal.aborted);
  calls[0].deferred.resolve("x");
  assertEquals(await first, { status: "applied" });
});

Deno.test("floor: a passive refresh just under floorMs is skipped, exactly floorMs reads", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 2000 }, new FakeClock(10_000));
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;

  await tick(h.clock, 1999);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "floor" });
  assertEquals(calls.length, 1);

  await tick(h.clock, 1);
  const third = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 2, "exactly floorMs after the last read started");
  calls[1].deferred.resolve("b");
  assertEquals(await third, { status: "applied" });
  assertEquals(h.results, ["a", "b"]);
});

Deno.test("floor: it counts from the start of the last read, not from its end", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 2000 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  await tick(h.clock, 1500);
  calls[0].deferred.resolve("a");
  await first;
  await tick(h.clock, 499);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "floor" });
  await tick(h.clock, 1);
  const next = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 2, "2000 ms after the start, only 500 ms after the end");
  calls[1].deferred.resolve("b");
  await next;
});

Deno.test("floor: a skipped passive call does not move the floor", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 2000 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  await tick(h.clock, 1500);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "floor" });
  await tick(h.clock, 500);
  const next = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  await next;
});

Deno.test("floor: the very first passive refresh is not held back, even at clock time zero", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 2000 }, new FakeClock(0));
  h.engine.setRead(read);
  const first = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("a");
  assertEquals(await first, { status: "applied" });
});

Deno.test("floor: the default is 2000 ms", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  await tick(h.clock, 1999);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "floor" });
  await tick(h.clock, 1);
  const next = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  await next;
});

Deno.test("floor: floorMs 0 lets a passive refresh read right after the last one", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 0 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  const next = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  assertEquals(await next, { status: "applied" });
});

Deno.test("floor: a failed read also starts the floor window", async () => {
  const h = harness({ floorMs: 2000 });
  let reads = 0;
  h.engine.setRead(() => {
    reads++;
    return Promise.reject(new Error("x"));
  });
  assertEquals((await h.engine.refresh("manual")).status, "failed");
  await tick(h.clock, 1999);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "floor" });
  assertEquals(reads, 1);
});

// ---------------------------------------------------------------------------
// after-write
// ---------------------------------------------------------------------------

Deno.test("after-write: reads once on the next microtask, not synchronously", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh("after-write"));
  assertEquals(calls.length, 0, "no read in the same synchronous run");
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("x");
  await flush();
  assertEquals(outcome.value, { status: "applied" });
  assertEquals(h.results, ["x"]);
});

Deno.test("after-write: several calls in the same tick share one read and one outcome", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcomes = [
    h.engine.refresh("after-write"),
    h.engine.refresh("after-write"),
    h.engine.refresh("after-write"),
  ];
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("batch");
  for (const outcome of outcomes) assertEquals(await outcome, { status: "applied" });
  assertEquals(h.results, ["batch"]);
});

Deno.test("after-write: a pending read is invalidated at once and its manual caller follows the new read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const older = track(h.engine.refresh("manual"));
  await flush();
  assertEquals(calls.length, 1);

  const write = track(h.engine.refresh("after-write"));
  assert(calls[0].signal.aborted, "invalidated at once, synchronously");
  assertEquals(h.last(), { state: "idle" });
  await flush();
  assertFalse(older.settled, "the manual caller waits for the read that replaces its own");
  assertFalse(write.settled, "the new read is still pending");
  assertEquals(calls.length, 2);

  calls[0].deferred.resolve("before the write");
  await flush();
  assertEquals(h.results, [], "the pre-write answer is dropped");
  assertFalse(older.settled);
  calls[1].deferred.resolve("after the write");
  await flush();
  assertEquals(write.value, { status: "applied" });
  assertEquals(older.value, { status: "applied" }, "applied means a read after its write is shown");
  assertEquals(h.results, ["after the write"]);
});

Deno.test("after-write: a pending passive read is taken over and its caller is superseded", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const passive = track(h.engine.refresh("passive"));
  await flush();
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(passive.value, { status: "superseded" });
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("after the write");
  await flush();
  assertEquals(write.value, { status: "applied" });
  assertEquals(h.results, ["after the write"]);
});

Deno.test("after-write: ignores the floor and a pending read does not make it busy", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 5000 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;
  await tick(h.clock, 1);
  const write = h.engine.refresh("after-write");
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  assertEquals(await write, { status: "applied" });
});

Deno.test("after-write: a call after the read started begins a new read, the earlier caller follows it", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const first = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 1);
  const second = track(h.engine.refresh("after-write"));
  await flush();
  assertFalse(first.settled, "the earlier caller is not resolved superseded");
  assertEquals(calls.length, 2);
  assert(calls[0].signal.aborted);
  calls[1].deferred.resolve("latest");
  await flush();
  assertEquals(second.value, { status: "applied" });
  assertEquals(first.value, { status: "applied" });
  assertEquals(h.results, ["latest"]);
});

Deno.test("after-write: writes A then B, A's caller resolves with B's applied outcome", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = track(h.engine.refresh("after-write"));
  await flush();
  calls[0].deferred.resolve("after A");
  const b = track(h.engine.refresh("after-write"));
  await flush();
  // B came before A's answer was accepted: A's answer is dropped, B's read decides for both.
  assertEquals(calls.length, 2);
  assertFalse(a.settled);
  calls[1].deferred.resolve("after B");
  await flush();
  assertEquals(b.value, { status: "applied" });
  assertEquals(a.value, { status: "applied" });
  assertEquals(h.results, ["after B"]);
});

Deno.test("after-write: writes A then B, A's caller resolves with B's failure", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = h.engine.refresh("after-write");
  await flush();
  const b = h.engine.refresh("after-write");
  await flush();
  const error = new Error("down");
  calls[1].deferred.reject(error);
  const [oa, ob] = [await a, await b];
  assert(oa.status === "failed" && ob.status === "failed");
  assertEquals([oa.code, ob.code], ["failed", "failed"]);
  assertStrictEquals(oa.error, error);
  assertStrictEquals(ob.error, error);
  assertEquals(h.results, []);
});

Deno.test("after-write: writes A, B and C chain, every caller resolves with the last read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcomes = [track(h.engine.refresh("after-write"))];
  await flush();
  outcomes.push(track(h.engine.refresh("after-write")));
  await flush();
  outcomes.push(track(h.engine.refresh("after-write")));
  await flush();
  assertEquals(calls.length, 3);
  assert(calls[0].signal.aborted && calls[1].signal.aborted);
  for (const outcome of outcomes) assertFalse(outcome.settled);
  calls[2].deferred.resolve("after C");
  await flush();
  for (const outcome of outcomes) assertEquals(outcome.value, { status: "applied" });
  assertEquals(h.results, ["after C"]);
});

Deno.test("after-write: when the replacing read is dropped, the earlier caller is superseded too", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = track(h.engine.refresh("after-write"));
  await flush();
  const b = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 2);
  h.engine.invalidate();
  await flush();
  assertEquals(b.value, { status: "superseded" });
  assertEquals(a.value, { status: "superseded" });
  assertEquals(h.results, []);
});

Deno.test("after-write: a failed shared read fails every caller with the same code", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = h.engine.refresh("after-write");
  const b = h.engine.refresh("after-write");
  await flush();
  calls[0].deferred.reject(new Error("x"));
  const [oa, ob] = [await a, await b];
  assert(oa.status === "failed" && ob.status === "failed");
  assertEquals([oa.code, ob.code], ["failed", "failed"]);
});

Deno.test("after-write: without a read or when unsupported it is skipped", async () => {
  const h = harness({ isSupported: () => false });
  assertEquals(await h.engine.refresh("after-write"), { status: "skipped", reason: "no-read" });
  h.engine.setRead(controlledRead().read);
  assertEquals(await h.engine.refresh("after-write"), { status: "skipped", reason: "unsupported" });
});

// ---------------------------------------------------------------------------
// Board scenario at engine level: invalidate during a drag, one read after the queue drains
// ---------------------------------------------------------------------------

Deno.test("board: invalidate at drag start, one read when the queue drains", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);

  const early = track(h.engine.refresh("passive"));
  await flush();
  assertEquals(calls.length, 1);

  // Drag starts: any answer in flight is now stale.
  h.engine.invalidate();
  assert(calls[0].signal.aborted);
  await flush();
  assertEquals(early.value, { status: "superseded" });

  // Writes are queued, then confirmed one after the other in the same tick.
  const confirmations = [
    h.engine.refresh("after-write"),
    h.engine.refresh("after-write"),
  ];
  await flush();
  assertEquals(calls.length, 2, "exactly one read for the queue");
  calls[0].deferred.resolve("stale");
  calls[1].deferred.resolve("board");
  for (const confirmation of confirmations) assertEquals(await confirmation, { status: "applied" });
  assertEquals(h.results, ["board"]);
});

// ---------------------------------------------------------------------------
// onResult may call setRead
// ---------------------------------------------------------------------------

Deno.test("onResult: calling setRead from a sync onResult keeps the answer applied", async () => {
  const first = controlledRead();
  const second = controlledRead();
  const states: RefreshState[] = [];
  const applied: string[] = [];
  const clock = new FakeClock();
  const engine = createViewerRefresh<string>({
    onResult: (result) => {
      applied.push(result);
      engine.setRead(second.read);
    },
    onState: (s) => states.push(s),
    clock,
  });
  engine.setRead(first.read);
  const pending = engine.refresh();
  await flush();
  first.calls[0].deferred.resolve("a");
  assertEquals(await pending, { status: "applied" });
  assertEquals(applied, ["a"], "onResult is called once");
  assertEquals(states.at(-1), { state: "idle" });

  const next = engine.refresh();
  await flush();
  assertEquals(first.calls.length, 1);
  assertEquals(second.calls.length, 1, "the read installed from onResult is the current one");
  second.calls[0].deferred.resolve("b");
  assertEquals(await next, { status: "applied" });
  assertEquals(applied, ["a", "b"]);
});

Deno.test("onResult: calling setRead after an await in an async onResult keeps the answer applied", async () => {
  const first = controlledRead();
  const second = controlledRead();
  const gate = deferred<void>();
  const applied: string[] = [];
  const engine = createViewerRefresh<string>({
    onResult: async (result) => {
      applied.push(result);
      await gate.promise;
      engine.setRead(second.read);
    },
    clock: new FakeClock(),
  });
  engine.setRead(first.read);
  const outcome = track(engine.refresh());
  await flush();
  first.calls[0].deferred.resolve("a");
  await flush();
  assertFalse(outcome.settled, "the call settles when onResult settles");
  gate.resolve();
  await flush();
  assertEquals(outcome.value, { status: "applied" });
  assertEquals(applied, ["a"]);
});

Deno.test("onResult: an invalidation while an async onResult runs does not undo the applied answer", async () => {
  const { read, calls } = controlledRead();
  const gate = deferred<void>();
  const engine = createViewerRefresh<string>({
    onResult: async () => {
      await gate.promise;
    },
    clock: new FakeClock(),
  });
  engine.setRead(read);
  const outcome = track(engine.refresh());
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  engine.invalidate();
  gate.resolve();
  await flush();
  assertEquals(outcome.value, { status: "applied" });
});

Deno.test("onResult: a refresh asked from inside onResult does not break the pipeline", async () => {
  const { read, calls } = controlledRead();
  let inner: Promise<RefreshOutcome> | undefined;
  const engine = createViewerRefresh<string>({
    onResult: () => {
      inner = engine.refresh("manual");
    },
    clock: new FakeClock(),
  });
  engine.setRead(read);
  const outer = engine.refresh();
  await flush();
  calls[0].deferred.resolve("a");
  assertEquals(await outer, { status: "applied" });
  await flush();
  assert(inner !== undefined);
  // Whatever it decided, it settles without rejecting.
  if (calls.length > 1) calls[1].deferred.resolve("b");
  assert((await inner).status.length > 0);
});

// ---------------------------------------------------------------------------
// hold
// ---------------------------------------------------------------------------

Deno.test("hold: a pending passive read is invalidated and superseded, nothing reads on release", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const passive = track(h.engine.refresh("passive"));
  await flush();
  assertEquals(calls.length, 1);

  const release = h.engine.hold();
  assert(calls[0].signal.aborted);
  assertEquals(h.last(), { state: "idle" });
  await flush();
  assertEquals(passive.value, { status: "superseded" });
  calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, [], "the answer of the invalidated read is dropped");

  release();
  await flush();
  assertEquals(calls.length, 1, "nobody waited, so nothing reads");
  assertEquals(h.results, []);
  assertEquals(h.last(), { state: "idle" });
});

Deno.test("hold: a pending manual read is taken over, its callers wait and share the read after release", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const a = track(h.engine.refresh("manual"));
  await flush();
  const b = track(h.engine.refresh("manual"));
  assertEquals(calls.length, 1, "the second call joined the pending read");

  const release = h.engine.hold();
  assert(calls[0].signal.aborted);
  assertEquals(h.last(), { state: "idle" });
  await flush();
  assertFalse(a.settled, "the caller is not resolved superseded");
  assertFalse(b.settled);
  calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, []);
  assertFalse(a.settled);
  assertEquals(calls.length, 1, "nothing reads while held");

  release();
  assertEquals(calls.length, 1, "the read starts on the next microtask, not synchronously");
  await flush();
  assertEquals(calls.length, 2, "one read for both callers");
  assertEquals(h.last(), { state: "refreshing" });
  assertFalse(a.settled);
  calls[1].deferred.resolve("fresh");
  await flush();
  assertEquals(a.value, { status: "applied" });
  assertEquals(b.value, { status: "applied" });
  assertEquals(h.results, ["fresh"]);
  assertEquals(h.last(), { state: "idle" });
});

Deno.test("hold: a pending after-write read is taken over and its caller follows the read after release", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 1);

  const release = h.engine.hold();
  assert(calls[0].signal.aborted);
  await flush();
  assertFalse(write.settled);
  release();
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("after drag");
  await flush();
  assertEquals(write.value, { status: "applied" });
  assertEquals(h.results, ["after drag"]);
});

Deno.test("hold: a drag over a pending passive read and a later manual read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const passive = track(h.engine.refresh("passive"));
  await flush();
  const release = h.engine.hold();
  await flush();
  assertEquals(passive.value, { status: "superseded" });

  const manual = track(h.engine.refresh("manual"));
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });
  await flush();
  assertFalse(manual.settled);
  assertEquals(calls.length, 1);

  release();
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("board");
  await flush();
  assertEquals(manual.value, { status: "applied" });
  assertEquals(h.results, ["board"]);
});

Deno.test("hold: passive calls are skipped held, the pending state stays idle", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);
  release();
  await flush();
  assertEquals(calls.length, 0, "a skipped passive call is not replayed on release");
  const passive = h.engine.refresh("passive");
  await flush();
  assertEquals(calls.length, 1, "passive works again once released");
  calls[0].deferred.resolve("ok");
  assertEquals(await passive, { status: "applied" });
});

Deno.test("hold: manual and after-write calls wait for the release, then share one read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  const write = track(h.engine.refresh("after-write"));
  const writeAgain = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.states, [], "waiting is not refreshing");
  assertFalse(manual.settled);
  assertFalse(write.settled);
  assertFalse(writeAgain.settled);

  release();
  await flush();
  assertEquals(calls.length, 1, "exactly one read for every waiting call");
  calls[0].deferred.resolve("shared");
  await flush();
  for (const call of [manual, write, writeAgain]) assertEquals(call.value, { status: "applied" });
  assertEquals(h.results, ["shared"]);
});

Deno.test("hold: waiting calls ignore the floor on release", async () => {
  const { read, calls } = controlledRead();
  const h = harness({ floorMs: 5000 });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await first;

  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  await tick(h.clock, 1);
  release();
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  await flush();
  assertEquals(manual.value, { status: "applied" });
});

Deno.test("hold: after-write during a hold, then release", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const pending = track(h.engine.refresh("passive"));
  await flush();
  const release = h.engine.hold();
  await flush();
  assertEquals(pending.value, { status: "superseded" });

  // Writes confirmed while the drag is still held: they invalidate but cannot read yet.
  const first = track(h.engine.refresh("after-write"));
  const second = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 1);
  assertFalse(first.settled);
  assertFalse(second.settled);

  release();
  await flush();
  assertEquals(calls.length, 2, "one read after the last release");
  calls[0].deferred.resolve("stale");
  calls[1].deferred.resolve("board");
  await flush();
  assertEquals(first.value, { status: "applied" });
  assertEquals(second.value, { status: "applied" });
  assertEquals(h.results, ["board"]);
});

Deno.test("hold: a failure of the read after release reaches every waiting call", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  const a = h.engine.refresh("manual");
  const b = h.engine.refresh("after-write");
  release();
  await flush();
  calls[0].deferred.reject(new Error("x"));
  const [oa, ob] = [await a, await b];
  assert(oa.status === "failed" && ob.status === "failed");
  assertEquals([oa.code, ob.code], ["failed", "failed"]);
});

Deno.test("hold: nested holds wait for the last release", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const releaseOne = h.engine.hold();
  const releaseTwo = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  await flush();

  releaseOne();
  await flush();
  assertEquals(calls.length, 0, "one hold is still active");
  assertFalse(manual.settled);
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });

  releaseTwo();
  await flush();
  assertEquals(calls.length, 1);
  calls[0].deferred.resolve("done");
  await flush();
  assertEquals(manual.value, { status: "applied" });
});

Deno.test("hold: releasing twice is safe and never releases another hold", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const releaseOne = h.engine.hold();
  const releaseTwo = h.engine.hold();
  releaseOne();
  releaseOne();
  releaseOne();
  const manual = track(h.engine.refresh("manual"));
  await flush();
  assertEquals(calls.length, 0, "the second hold is untouched by the repeated release");
  assertFalse(manual.settled);

  releaseTwo();
  releaseTwo();
  await flush();
  assertEquals(calls.length, 1, "one read, not one per release call");

  calls[0].deferred.resolve("ok");
  await flush();
  assertEquals(manual.value, { status: "applied" });

  // A stale release function cannot release a hold taken later.
  const releaseThree = h.engine.hold();
  releaseOne();
  releaseTwo();
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });
  const waiting = track(h.engine.refresh("manual"));
  await flush();
  assertEquals(calls.length, 1, "the third hold is still active");
  releaseThree();
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("again");
  await flush();
  assertEquals(waiting.value, { status: "applied" });
});

Deno.test("hold: a release with nothing waiting reads nothing", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  release();
  release();
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);
  assertEquals(h.results, []);

  // Nested: still nothing, whatever the order of the releases.
  const one = h.engine.hold();
  const two = h.engine.hold();
  two();
  one();
  await flush();
  assertEquals(calls.length, 0);
});

Deno.test("hold: the order of checks is disposed, unknown trigger, no read, unsupported, held", async () => {
  let supported = true;
  const h = harness({ isSupported: () => supported });
  const release = h.engine.hold();
  for (const trigger of ["manual", "passive", "after-write"] as RefreshTrigger[]) {
    assertEquals(await h.engine.refresh(trigger), { status: "skipped", reason: "no-read" });
  }
  h.engine.setRead(controlledRead().read);
  supported = false;
  for (const trigger of ["manual", "passive", "after-write"] as RefreshTrigger[]) {
    assertEquals(await h.engine.refresh(trigger), { status: "skipped", reason: "unsupported" });
  }
  supported = true;
  const refused = await h.engine.refresh("force" as RefreshTrigger);
  assert(refused.status === "failed" && refused.error instanceof MCPViewError);
  assertEquals(refused.error.code, "INVALID_REFRESH_OPTIONS");
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });
  release();
  h.engine.dispose();
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "disposed" });
});

Deno.test("hold: setRead while calls wait keeps them, and they read the new target after release", async () => {
  const oldTarget = controlledRead();
  const newTarget = controlledRead();
  const h = harness();
  h.engine.setRead(oldTarget.read);
  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  const write = track(h.engine.refresh("after-write"));
  await flush();

  h.engine.setRead(newTarget.read);
  await flush();
  assertFalse(manual.settled, "setRead keeps the waiting calls");
  assertFalse(write.settled);
  assertEquals(newTarget.calls.length, 0, "still held, nothing reads");

  release();
  await flush();
  assertEquals(oldTarget.calls.length, 0, "the previous target is never read");
  assertEquals(newTarget.calls.length, 1);
  newTarget.calls[0].deferred.resolve("new");
  await flush();
  assertEquals(manual.value, { status: "applied" });
  assertEquals(write.value, { status: "applied" });
  assertEquals(h.results, ["new"]);
});

Deno.test("hold: setRead over a taken-over read keeps the caller and reads the new target", async () => {
  const oldTarget = controlledRead();
  const newTarget = controlledRead();
  const h = harness();
  h.engine.setRead(oldTarget.read);
  const manual = track(h.engine.refresh("manual"));
  await flush();
  const release = h.engine.hold();
  h.engine.setRead(newTarget.read);
  await flush();
  assertFalse(manual.settled);
  release();
  await flush();
  assertEquals(oldTarget.calls.length, 1);
  assertEquals(newTarget.calls.length, 1);
  newTarget.calls[0].deferred.resolve("new");
  await flush();
  assertEquals(manual.value, { status: "applied" });
  assertEquals(h.results, ["new"]);
});

Deno.test("hold: setRead(undefined) while calls wait resolves them skipped no-read", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  const write = track(h.engine.refresh("after-write"));
  await flush();

  h.engine.setRead(undefined);
  await flush();
  assertEquals(manual.value, { status: "skipped", reason: "no-read" });
  assertEquals(write.value, { status: "skipped", reason: "no-read" });

  release();
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.results, []);
  assertEquals(await h.engine.refresh("manual"), { status: "skipped", reason: "no-read" });
});

Deno.test("hold: a target cleared and replaced while held is read on release", async () => {
  const oldTarget = controlledRead();
  const newTarget = controlledRead();
  const h = harness();
  h.engine.setRead(oldTarget.read);
  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  await flush();
  h.engine.setRead(undefined);
  await flush();
  assertEquals(manual.value, { status: "skipped", reason: "no-read" });

  // A call made after the clearing finds no read; once a new target exists it waits again.
  h.engine.setRead(newTarget.read);
  const later = track(h.engine.refresh("manual"));
  await flush();
  assertFalse(later.settled);
  release();
  await flush();
  assertEquals(newTarget.calls.length, 1);
  newTarget.calls[0].deferred.resolve("new");
  await flush();
  assertEquals(later.value, { status: "applied" });
});

Deno.test("hold: dispose while held resolves the waiting calls superseded and reads nothing", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const release = h.engine.hold();
  const manual = track(h.engine.refresh("manual"));
  const write = track(h.engine.refresh("after-write"));
  await flush();
  const statesBefore = h.states.length;

  h.engine.dispose();
  await flush();
  assertEquals(manual.value, { status: "superseded" });
  assertEquals(write.value, { status: "superseded" });

  release();
  release();
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.results, []);
  assertEquals(h.states.length, statesBefore, "dispose is silent");
  assertEquals(await h.engine.refresh("manual"), { status: "skipped", reason: "disposed" });
});

Deno.test("hold: taking a hold after dispose is safe, its release too", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  h.engine.dispose();
  const release = h.engine.hold();
  assertEquals(typeof release, "function");
  release();
  release();
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);
});

Deno.test("hold: a hold taken from inside onResult keeps the answer applied and holds afterwards", async () => {
  const { read, calls } = controlledRead();
  const releases: (() => void)[] = [];
  const results: string[] = [];
  const states: RefreshState[] = [];
  const engine = createViewerRefresh<string>({
    onResult: (result) => {
      results.push(result);
      if (releases.length === 0) releases.push(engine.hold());
    },
    onState: (s) => states.push(s),
    clock: new FakeClock(),
  });
  engine.setRead(read);
  const first = engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  assertEquals(await first, { status: "applied" });
  assertEquals(results, ["a"], "onResult is called once");
  assertEquals(states.at(-1), { state: "idle" });
  assertEquals(releases.length, 1);

  assertEquals(await engine.refresh("passive"), { status: "skipped", reason: "held" });
  const manual = track(engine.refresh("manual"));
  await flush();
  assertFalse(manual.settled);
  assertEquals(calls.length, 1);

  releases[0]();
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("b");
  await flush();
  assertEquals(manual.value, { status: "applied" });
  assertEquals(results, ["a", "b"]);
});

Deno.test("hold: a hold taken from an async onResult after an await keeps the answer applied", async () => {
  const { read, calls } = controlledRead();
  const gate = deferred<void>();
  const releases: (() => void)[] = [];
  const engine = createViewerRefresh<string>({
    onResult: async () => {
      await gate.promise;
      releases.push(engine.hold());
    },
    clock: new FakeClock(),
  });
  engine.setRead(read);
  const outcome = track(engine.refresh("manual"));
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  gate.resolve();
  await flush();
  assertEquals(outcome.value, { status: "applied" });
  assertEquals(await engine.refresh("passive"), { status: "skipped", reason: "held" });
  releases[0]();
});

Deno.test("hold: the board scenario, drag with a pending read, queued writes, one read after the drain", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);

  const early = track(h.engine.refresh("passive"));
  await flush();
  assertEquals(calls.length, 1);

  const release = h.engine.hold();
  assert(calls[0].signal.aborted);
  await flush();
  assertEquals(early.value, { status: "superseded" });
  assertEquals(await h.engine.refresh("passive"), { status: "skipped", reason: "held" });

  const confirmations = [
    track(h.engine.refresh("after-write")),
    track(h.engine.refresh("after-write")),
  ];
  await flush();
  assertEquals(calls.length, 1, "no read while the drag is held");
  calls[0].deferred.resolve("stale");
  await flush();
  assertEquals(h.results, []);

  release();
  await flush();
  assertEquals(calls.length, 2, "exactly one read for the queue");
  calls[1].deferred.resolve("board");
  await flush();
  for (const confirmation of confirmations) assertEquals(confirmation.value, { status: "applied" });
  assertEquals(h.results, ["board"]);
});

// ---------------------------------------------------------------------------
// dispose
// ---------------------------------------------------------------------------

Deno.test("dispose: the pending call resolves, the signal aborts, nothing is delivered afterwards", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh());
  await flush();
  const statesBefore = h.states.length;

  h.engine.dispose();
  assert(calls[0].signal.aborted);
  await flush();
  assert(outcome.settled, "the pending call must not hang");
  const value = outcome.value as RefreshOutcome;
  assert(
    value.status === "superseded" || (value.status === "skipped" && value.reason === "disposed"),
    `unexpected outcome ${JSON.stringify(value)}`,
  );

  calls[0].deferred.resolve("late");
  await flush();
  assertEquals(h.results, []);
  assertEquals(h.states.length, statesBefore, "onState is not called after dispose");
});

Deno.test("dispose: a late rejection and a timer firing afterwards stay silent", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    const { read, calls } = controlledRead();
    const h = harness({ timeoutMs: 1000 });
    h.engine.setRead(read);
    h.engine.refresh();
    await flush();
    const statesBefore = h.states.length;
    h.engine.dispose();
    calls[0].deferred.reject(new Error("late"));
    await tick(h.clock, 5000);
    await macrotask();
    assertEquals(unhandled, []);
    assertEquals(h.states.length, statesBefore);
    assertEquals(h.results, []);
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});

Deno.test("dispose: later refresh calls are skipped disposed, whatever the trigger", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  h.engine.dispose();
  for (const trigger of ["manual", "passive", "after-write"] as RefreshTrigger[]) {
    assertEquals(await h.engine.refresh(trigger), { status: "skipped", reason: "disposed" });
  }
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "disposed" });
  await flush();
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);
});

Deno.test("dispose: setRead and invalidate after dispose are safe and start nothing", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.dispose();
  h.engine.setRead(read);
  h.engine.setRead(undefined);
  h.engine.invalidate();
  assertEquals(await h.engine.refresh(), { status: "skipped", reason: "disposed" });
  assertEquals(calls.length, 0);
  assertEquals(h.states, []);
});

Deno.test("dispose: calling it twice is safe", () => {
  const h = harness();
  h.engine.dispose();
  h.engine.dispose();
});

Deno.test("dispose: a queued after-write read does not start once disposed", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const outcome = track(h.engine.refresh("after-write"));
  h.engine.dispose();
  await flush();
  assertEquals(calls.length, 0);
  assert(outcome.settled, "the call resolves");
  assertEquals(h.results, []);
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

Deno.test("determinism: the same sequence of calls gives the same states and outcomes", async () => {
  async function run() {
    const { read, calls } = controlledRead();
    const h = harness({ timeoutMs: 100, floorMs: 50 });
    h.engine.setRead(read);
    const log: unknown[] = [];
    const a = h.engine.refresh("manual");
    await flush();
    log.push(await h.engine.refresh("passive"));
    calls[0].deferred.resolve("a");
    log.push(await a);
    await tick(h.clock, 49);
    log.push(await h.engine.refresh("passive"));
    await tick(h.clock, 1);
    const b = h.engine.refresh("passive");
    await flush();
    await tick(h.clock, 100);
    log.push(await b);
    return { log, states: h.states.map((s) => s.state), results: h.results };
  }
  assertEquals(await run(), await run());
});

// ---------------------------------------------------------------------------
// Review findings: serialized acceptance, reentrancy, timer bounds, faulty clock
// ---------------------------------------------------------------------------

Deno.test("accept: a second answer waits while the first onResult is still pending", async () => {
  const gate = deferred<void>();
  const log: string[] = [];
  const { read, calls } = controlledRead();
  const h = harness({
    onResult: async (result: string) => {
      log.push(`start ${result}`);
      if (result === "one") await gate.promise;
      log.push(`end ${result}`);
    },
  });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  calls[0].deferred.resolve("one");
  await flush();
  const second = h.engine.refresh("manual");
  await flush();
  calls[1]?.deferred.resolve("two");
  await flush();
  assertEquals(log, ["start one"], "the second answer is not handed over yet");
  gate.resolve();
  assertEquals(await first, { status: "applied" });
  assertEquals(await second, { status: "applied" });
  assertEquals(log, ["start one", "end one", "start two", "end two"]);
});

Deno.test("accept: after-write during a pending onResult does not overlap it", async () => {
  const gate = deferred<void>();
  const log: string[] = [];
  const { read, calls } = controlledRead();
  const h = harness({
    onResult: async (result: string) => {
      log.push(`start ${result}`);
      if (result === "one") await gate.promise;
      log.push(`end ${result}`);
    },
  });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  calls[0].deferred.resolve("one");
  await flush();
  const second = h.engine.refresh("after-write");
  await flush();
  calls[1]?.deferred.resolve("two");
  await flush();
  assertEquals(log, ["start one"]);
  gate.resolve();
  await first;
  assertEquals(await second, { status: "applied" });
  assertEquals(log, ["start one", "end one", "start two", "end two"]);
});

Deno.test("accept: an answer waiting behind a pending onResult is dropped when invalidated", async () => {
  const gate = deferred<void>();
  const results: string[] = [];
  const { read, calls } = controlledRead();
  const h = harness({
    onResult: async (result: string) => {
      results.push(result);
      if (result === "one") await gate.promise;
    },
  });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  calls[0].deferred.resolve("one");
  await flush();
  const second = h.engine.refresh("manual");
  await flush();
  calls[1].deferred.resolve("two");
  await flush();
  h.engine.invalidate();
  assertEquals(await second, { status: "superseded" });
  gate.resolve();
  await first;
  await flush();
  assertEquals(results, ["one"]);
  assertEquals(h.last(), { state: "idle" });
});

Deno.test("reentrancy: a refresh from an abort listener keeps the state refreshing", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  let nested: Promise<RefreshOutcome> | undefined;
  calls[0].signal.addEventListener("abort", () => {
    nested = h.engine.refresh("manual");
  });
  h.engine.invalidate();
  assertEquals(await first, { status: "superseded" });
  assertEquals(calls.length, 2, "the nested read started");
  assertEquals(h.last(), { state: "refreshing" });
  calls[1].deferred.resolve("fresh");
  assertEquals(await nested, { status: "applied" });
  assertEquals(h.results, ["fresh"]);
  assertEquals(h.last(), { state: "idle" });
});

for (const reaction of ["invalidate", "setRead", "dispose"] as const) {
  Deno.test(`reentrancy: ${reaction} from onState('refreshing') starts no read and leaks no timer`, async () => {
    const { read, calls } = controlledRead();
    const clock = new FakeClock();
    const box: { engine?: ReturnType<typeof harness>["engine"] } = {};
    let fired = false;
    const h = harness({
      onState: (state) => {
        if (state.state !== "refreshing" || fired) return;
        fired = true;
        if (reaction === "invalidate") box.engine?.invalidate();
        else if (reaction === "setRead") box.engine?.setRead(read);
        else box.engine?.dispose();
      },
    }, clock);
    const engine = box.engine = h.engine;
    engine.setRead(read);
    const outcome = await engine.refresh("manual");
    assertEquals(outcome, { status: "superseded" });
    assertEquals(calls.length, 0, "the dropped read never reaches the server");
    assertEquals(clock.pendingTimers, 0);
  });
}

Deno.test("options: timeoutMs above the platform timer limit throws INVALID_REFRESH_OPTIONS", () => {
  assertInvalid(() => create({ onResult: () => {}, timeoutMs: 2 ** 31 }));
  assertInvalid(() => create({ onResult: () => {}, timeoutMs: 3e9 }));
  create({ onResult: () => {}, timeoutMs: 2 ** 31 - 1 });
});

Deno.test("clock: a throwing setTimeout fails the call and leaves nothing stuck", async () => {
  const clock = new FakeClock();
  let broken = true;
  const faulty = {
    now: () => clock.now(),
    setTimeout: (cb: () => void, ms: number) => {
      if (broken) throw new Error("clock down");
      return clock.setTimeout(cb, ms);
    },
    clearTimeout: (handle: unknown) => clock.clearTimeout(handle),
  };
  const { read, calls } = controlledRead();
  const h = harness({ clock: faulty });
  h.engine.setRead(read);
  const outcome = await h.engine.refresh("manual");
  assertEquals(outcome.status, "failed");
  assertEquals(h.last()?.state, "failed");
  broken = false;
  const next = h.engine.refresh("manual");
  await flush();
  assertEquals(calls.length, 1, "the next refresh starts a real read");
  calls[0].deferred.resolve("ok");
  assertEquals(await next, { status: "applied" });
});

Deno.test("clock: a throwing now() fails the call and leaves nothing stuck", async () => {
  let broken = true;
  const clock = new FakeClock();
  const faulty = {
    now: () => {
      if (broken) throw new Error("clock down");
      return clock.now();
    },
    setTimeout: (cb: () => void, ms: number) => clock.setTimeout(cb, ms),
    clearTimeout: (handle: unknown) => clock.clearTimeout(handle),
  };
  const { read, calls } = controlledRead();
  const h = harness({ clock: faulty });
  h.engine.setRead(read);
  assertEquals((await h.engine.refresh("manual")).status, "failed");
  broken = false;
  const next = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("ok");
  assertEquals(await next, { status: "applied" });
});

Deno.test("setRead: an abort listener cannot restart the previous target", async () => {
  const clock = new FakeClock();
  const old = controlledRead();
  const next = controlledRead();
  const h = harness({ clock });
  let reentrant: Promise<RefreshOutcome> | undefined;
  h.engine.setRead((signal) => {
    signal.addEventListener("abort", () => {
      reentrant ??= h.engine.refresh("manual");
    });
    return old.read(signal);
  });
  h.engine.refresh("manual");
  await flush();
  h.engine.setRead(next.read);
  await flush();
  assertEquals(old.calls.length, 1, "the previous document is not read again");
  assertEquals(next.calls.length, 1, "the reentrant refresh reads the new target");
  next.calls[0].deferred.resolve("new");
  assertEquals(await reentrant, { status: "applied" });
});

Deno.test("setRead: a new host result clears the failure of the previous target", async () => {
  const h = harness();
  h.engine.setRead(() => Promise.reject(new Error("down")));
  await h.engine.refresh("manual");
  assertEquals(h.last()?.state, "failed");
  h.engine.setRead(() => Promise.resolve("ok"));
  assertEquals(h.last()?.state, "idle");
});

Deno.test("refresh: an unknown trigger is refused and leaves the pending read alone", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const pending = h.engine.refresh("manual");
  await flush();
  const refused = await h.engine.refresh("force" as RefreshTrigger);
  assertEquals(refused.status, "failed");
  assert(refused.status === "failed" && refused.error instanceof MCPViewError);
  assertEquals(refused.error.code, "INVALID_REFRESH_OPTIONS");
  await flush();
  assertEquals(calls.length, 1);
  assertFalse(calls[0].signal.aborted);
  calls[0].deferred.resolve("a");
  assertEquals(await pending, { status: "applied" });
});

// Findings of the second review (reentrancy and overlapping renderings).

/** A read whose first call runs `onAbort` synchronously when it is aborted. */
function reactingRead(onAbort: () => void) {
  const inner = controlledRead();
  let armed = true;
  const read: RefreshRead<string> = (signal) => {
    if (armed) {
      armed = false;
      signal.addEventListener("abort", onAbort);
    }
    return inner.read(signal);
  };
  return { read, calls: inner.calls };
}

Deno.test("review 1: after-write never strands a read started by an abort listener", async () => {
  let inner: Promise<RefreshOutcome> | undefined;
  const h = harness();
  const { read, calls } = reactingRead(() => {
    inner = h.engine.refresh("manual");
  });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  const outer = h.engine.refresh("after-write");
  await flush();
  assertEquals(calls.length, 2, "the read started after the write is the only new one");
  calls[1].deferred.resolve("after");
  await flush();
  const settled = track(inner!);
  await flush();
  assert(settled.settled, "the reentrant call settles");
  assertEquals(await outer, { status: "applied" });
  assertEquals(await first, { status: "applied" }, "the manual caller follows the write's read");
});

Deno.test("review 2: an answer in time is not timed out while an older onResult renders", async () => {
  const clock = new FakeClock();
  const render = deferred<void>();
  const applied: string[] = [];
  const { read, calls } = controlledRead();
  const h = harness({
    timeoutMs: 1000,
    onResult: (value) => {
      applied.push(value);
      return value === "a" ? render.promise : undefined;
    },
  }, clock);
  h.engine.setRead(read);
  h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  const second = h.engine.refresh("manual");
  await tick(clock, 900);
  calls[1].deferred.resolve("b");
  await flush(); // a real answer is handled before any later timer
  await tick(clock, 500); // past the read's deadline, the older rendering is still running
  render.resolve();
  await flush();
  assertEquals(await second, { status: "applied" });
  assertEquals(applied, ["a", "b"]);
});

Deno.test("review 2b: a rendering that never ends does not keep later calls pending", async () => {
  const clock = new FakeClock();
  const { read, calls } = controlledRead();
  const h = harness({ timeoutMs: 1000, onResult: () => new Promise<void>(() => {}) }, clock);
  h.engine.setRead(read);
  h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  const second = h.engine.refresh("manual");
  await flush();
  calls[1].deferred.resolve("b");
  await flush(); // a real answer is handled before any later timer
  await tick(clock, 1000);
  const outcome = await second;
  assert(outcome.status === "failed" && outcome.code === "apply-failed", JSON.stringify(outcome));
});

Deno.test("review 3: an older rendering does not erase a newer failure", async () => {
  const render = deferred<void>();
  const { read, calls } = controlledRead();
  const h = harness({ onResult: () => render.promise });
  h.engine.setRead(read);
  h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  const second = h.engine.refresh("manual");
  await flush();
  calls[1].deferred.reject(new Error("down"));
  await second;
  assertEquals(h.last()?.state, "failed");
  render.resolve();
  await flush();
  assertEquals(h.last()?.state, "failed");
});

Deno.test("review 3b: a rendering failure of a replaced target is not published", async () => {
  const render = deferred<void>();
  const { read, calls } = controlledRead();
  const h = harness({ onResult: () => render.promise });
  h.engine.setRead(read);
  const first = h.engine.refresh("manual");
  await flush();
  calls[0].deferred.resolve("a");
  await flush();
  h.engine.setRead(controlledRead().read);
  render.reject(new Error("render"));
  const outcome = await first;
  assert(outcome.status === "failed" && outcome.code === "apply-failed");
  assertEquals(h.last()?.state, "idle");
});

Deno.test("review 4: a timeout whose abort replaces the target reports nothing stale", async () => {
  const clock = new FakeClock();
  const h = harness({ timeoutMs: 1000 }, clock);
  const { read } = reactingRead(() => h.engine.setRead(controlledRead().read));
  h.engine.setRead(read);
  const call = h.engine.refresh("manual");
  await tick(clock, 1000);
  await call;
  assertEquals(h.last()?.state, "idle");
});

Deno.test("review 5: an answer whose isError getter throws fails the call", async () => {
  const h = harness<unknown>();
  h.engine.setRead(() =>
    Promise.resolve({
      get isError(): boolean {
        throw new Error("getter");
      },
    })
  );
  const call = track(h.engine.refresh("manual"));
  await flush();
  assert(call.settled, "the call settles");
  assertEquals(call.value?.status, "failed");
});

// ---------------------------------------------------------------------------
// Re-entrancy during an after-write invalidation
// ---------------------------------------------------------------------------

Deno.test("reentrancy: a manual read parked by an abort listener serves the after-write call too", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const early = track(h.engine.refresh("manual"));
  await flush();
  assertEquals(calls.length, 1);
  let listener: Tracked<RefreshOutcome> | undefined;
  calls[0].signal.addEventListener("abort", () => {
    const release = h.engine.hold();
    listener = track(h.engine.refresh("manual"));
    release();
  });
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 2, "one replacement read");
  calls[1].deferred.resolve("fresh");
  await flush();
  assertEquals(write.value, { status: "applied" });
  assertEquals(early.value, { status: "applied" });
  assertEquals(listener?.value, { status: "applied" });
  assertEquals(h.results, ["fresh"]);
});

Deno.test("reentrancy: a manual read started by onState idle serves the after-write call too", async () => {
  const { read, calls } = controlledRead();
  let listener: Tracked<RefreshOutcome> | undefined;
  const h: ReturnType<typeof harness> = harness({
    onState: (state) => {
      if (state.state === "idle" && listener === undefined && calls.length === 1) {
        const release = h.engine.hold();
        listener = track(h.engine.refresh("manual"));
        release();
      }
    },
  });
  h.engine.setRead(read);
  const early = track(h.engine.refresh("manual"));
  await flush();
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(calls.length, 2);
  calls[1].deferred.resolve("fresh");
  await flush();
  assertEquals(write.value, { status: "applied" });
  assertEquals(early.value, { status: "applied" });
  assertEquals(listener?.value, { status: "applied" });
});

Deno.test("reentrancy: dispose from an abort listener supersedes an after-write call", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const early = track(h.engine.refresh("manual"));
  await flush();
  calls[0].signal.addEventListener("abort", () => h.engine.dispose());
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assertEquals(write.value, { status: "superseded" });
  assertEquals(early.value, { status: "superseded" });
  assertEquals(calls.length, 1);
});

Deno.test("reentrancy: hold then dispose in an abort listener leaves no call pending", async () => {
  const { read, calls } = controlledRead();
  const h = harness();
  h.engine.setRead(read);
  const early = track(h.engine.refresh("manual"));
  await flush();
  calls[0].signal.addEventListener("abort", () => {
    h.engine.hold();
    h.engine.dispose();
  });
  const write = track(h.engine.refresh("after-write"));
  await flush();
  assert(write.settled, "the after-write call settles");
  assert(early.settled, "the manual call settles");
  assertEquals(write.value, { status: "superseded" });
});

Deno.test("reentrancy: setRead(undefined) does not clear a call made after a nested setRead", async () => {
  const first = controlledRead();
  const second = controlledRead();
  let nested: Tracked<RefreshOutcome> | undefined;
  let release: (() => void) | undefined;
  const h: ReturnType<typeof harness> = harness({
    onState: (state) => {
      if (state.state === "idle" && nested === undefined && first.calls.length === 1) {
        h.engine.setRead(second.read);
        release = h.engine.hold();
        nested = track(h.engine.refresh("manual"));
      }
    },
  });
  h.engine.setRead(first.read);
  void h.engine.refresh("manual");
  await flush();
  h.engine.setRead(undefined);
  await flush();
  assertFalse(nested?.settled ?? true, "the nested call waits for the release");
  release?.();
  await flush();
  assertEquals(second.calls.length, 1, "the new target is read");
  second.calls[0].deferred.resolve("new");
  await flush();
  assertEquals(nested?.value, { status: "applied" });
});
