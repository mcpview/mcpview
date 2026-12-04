import { assertEquals } from "@std/assert";
import {
  installSizeReporter,
  measureViewSize,
  type SizeReporterEnvironment,
  type ViewSize,
} from "./size-reporter.ts";

/** Fake browser: a manual timer queue and a document whose height the test sets. */
function fakeEnvironment(initial: { width: number; height: number }) {
  const state = { ...initial, styleHeightDuringMeasure: [] as string[] };
  const style = { height: "" };
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  let mutate: (() => void) | undefined;
  let resize: (() => void) | undefined;
  let fontsReady!: () => void;
  const env: SizeReporterEnvironment = {
    document: {
      documentElement: {
        style,
        getBoundingClientRect() {
          state.styleHeightDuringMeasure.push(style.height);
          return { height: state.height };
        },
      },
      fonts: { ready: new Promise((resolve) => fontsReady = () => resolve(undefined)) },
    },
    window: {
      get innerWidth() {
        return state.width;
      },
      addEventListener: (_type, listener) => resize = listener,
      removeEventListener: (_type, listener) => {
        if (resize === listener) resize = undefined;
      },
    },
    observeMutations(_target, callback) {
      mutate = callback;
      return { disconnect: () => mutate = undefined };
    },
    setTimeout(callback) {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (handle) => timers.delete(handle as number),
  };
  const flush = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const run of pending) run();
  };
  return {
    env,
    state,
    style,
    flush,
    pendingTimers: () => timers.size,
    mutate: () => mutate?.(),
    resize: () => resize?.(),
    fontsReady: () => fontsReady(),
    observing: () => mutate !== undefined && resize !== undefined,
  };
}

Deno.test("measures <html> at max-content and restores its inline height", () => {
  const fake = fakeEnvironment({ width: 480.4, height: 276.2 });
  fake.style.height = "100%";
  assertEquals(measureViewSize(fake.env), { width: 481, height: 277 });
  assertEquals(fake.state.styleHeightDuringMeasure, ["max-content"]);
  assertEquals(fake.style.height, "100%");
});

Deno.test("reports the rendered size without requestAnimationFrame", () => {
  const fake = fakeEnvironment({ width: 480, height: 40 });
  const sent: ViewSize[] = [];
  installSizeReporter({}, (size) => sent.push(size), fake.env);
  fake.flush();
  assertEquals(sent, [{ width: 480, height: 40 }]);

  // The tool result renders after the handshake: a DOM mutation, no resize, no frame.
  fake.state.height = 277;
  fake.mutate();
  fake.flush();
  assertEquals(sent.at(-1), { width: 480, height: 277 });
});

Deno.test("coalesces bursts and sends only changes", () => {
  const fake = fakeEnvironment({ width: 480, height: 200 });
  const sent: ViewSize[] = [];
  installSizeReporter({}, (size) => sent.push(size), fake.env);
  fake.flush();
  for (let i = 0; i < 20; i++) fake.mutate();
  assertEquals(fake.pendingTimers(), 1);
  fake.flush();
  assertEquals(sent.length, 1, "unchanged size is not sent again");
  fake.state.width = 360;
  fake.resize();
  fake.flush();
  assertEquals(sent.at(-1), { width: 360, height: 200 });
});

Deno.test("re-measures once fonts load", async () => {
  const fake = fakeEnvironment({ width: 480, height: 200 });
  const sent: ViewSize[] = [];
  installSizeReporter({}, (size) => sent.push(size), fake.env);
  fake.flush();
  fake.state.height = 214;
  fake.fontsReady();
  await Promise.resolve();
  await Promise.resolve();
  fake.flush();
  assertEquals(sent.at(-1), { width: 480, height: 214 });
});

Deno.test("skips empty sizes and survives a failing send", () => {
  const fake = fakeEnvironment({ width: 0, height: 0 });
  let calls = 0;
  installSizeReporter({}, () => {
    calls++;
    throw new Error("transport closed");
  }, fake.env);
  fake.flush();
  assertEquals(calls, 0, "a zero-size frame is not reported");
  fake.state.width = 300;
  fake.state.height = 120;
  fake.mutate();
  fake.flush();
  assertEquals(calls, 1);
});

Deno.test("stop disconnects observers and cancels the pending report", () => {
  const fake = fakeEnvironment({ width: 480, height: 200 });
  const sent: ViewSize[] = [];
  const stop = installSizeReporter({}, (size) => sent.push(size), fake.env);
  assertEquals(fake.observing(), true);
  stop();
  assertEquals(fake.observing(), false);
  assertEquals(fake.pendingTimers(), 0);
  fake.flush();
  assertEquals(sent, []);
  stop();
});
