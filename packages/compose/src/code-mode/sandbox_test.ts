import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import {
  assertSandboxIsolation,
  resolveSandboxLimits,
  runProgram,
  type SandboxIsolation,
  type SnippetProgramOptions,
  untilAborted,
  waitForOperation,
} from "./sandbox.ts";

type Invoke = (operation: string, args: unknown[], signal: AbortSignal) => Promise<unknown>;

const echo: Invoke = (operation, args) => Promise.resolve({ operation, args });

async function codeOf(promise: Promise<unknown>): Promise<CodeModeError> {
  const error = await assertRejects(() => promise, CodeModeError);
  assert(/^\[execute\] [A-Z_]+: .+\. Recovery: .+\.$/s.test(error.message), error.message);
  return error;
}

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (
    code: string,
    invoke: Invoke = echo,
    options: SnippetProgramOptions = {},
    signal?: AbortSignal,
  ) => runProgram(code, { n: 21 }, invoke, signal, { isolation, ...options });

  Deno.test(`${isolation}: returns JSON and passes params and host results`, async () => {
    assertEquals(await run("return api.params.n * 2;"), 42);
    assertEquals(await run("return;"), null);
    assertEquals(
      await run("const a = await api.runSnippet('cad', 'plate', {t: 2}); return a.args;"),
      ["cad", "plate", { t: 2 }],
    );
  });

  Deno.test(`${isolation}: an operation the program does not await never runs`, async () => {
    const calls: string[] = [];
    const invoke: Invoke = (operation, args) => {
      calls.push(`${operation}:${(args as string[])[1]}`);
      return Promise.resolve(null);
    };
    const error = await codeOf(run(
      "api.runSnippet('p', 'a', {}); await api.runSnippet('p', 'b', {}); return 1;",
      invoke,
    ));
    assertEquals(error.code, "UNAWAITED_OPERATION");
    assertEquals(error.context.count, 1);
    assertEquals(calls, ["runSnippet:b"]);
    // Promise.all keeps the call order, and arguments are copied when the call is made.
    calls.length = 0;
    await run(
      "const input = {}; const first = api.runSnippet('p', 'x', input); input.later = true;" +
        "await Promise.all([first, api.runSnippet('p', 'y', {})]);",
      (operation, args) => {
        calls.push(`${operation}:${(args as string[])[1]}:${JSON.stringify(args[2])}`);
        return Promise.resolve(null);
      },
    );
    assertEquals(calls, ["runSnippet:x:{}", "runSnippet:y:{}"]);
  });

  Deno.test(`${isolation}: provider and board budgets are separate and counted at the call`, async () => {
    const options = { limits: { providerCalls: 2, boardOperations: 3 } };
    const caught = await run(
      "await api.runSnippet('p','a',{}); await api.runSnippet('p','b',{});" +
        "try { api.runSnippet('p','c',{}); } catch (e) { return [e instanceof Error, e.code, e.context]; }",
      echo,
      options,
    );
    assertEquals(caught, [true, "OPERATION_LIMIT", { budget: "provider", limit: 2 }]);
    const board = await codeOf(run(
      "for (let i = 0; i < 4; i++) await api.panel('r' + i);",
      () => Promise.resolve(null),
      options,
    ));
    assertEquals([board.code, board.context.budget], ["OPERATION_LIMIT", "board"]);
  });

  Deno.test(`${isolation}: host errors reach the guest typed and the model unchanged`, async () => {
    const failing: Invoke = () =>
      Promise.reject(
        new CodeModeError("PROVIDER_ERROR", "Snippet estimate failed", "Fix the profile", {
          context: { providerCode: "PROFILE_INVALID" },
        }),
      );
    assertEquals(
      await run(
        "try { await api.runSnippet('p','x',{}); } catch (e) { return [e instanceof Error, e.name, e.code, e.recovery, e.context]; }",
        failing,
      ),
      [true, "CodeModeError", "PROVIDER_ERROR", "Fix the profile", {
        providerCode: "PROFILE_INVALID",
      }],
    );
    const uncaught = await codeOf(run("await api.runSnippet('p','x',{});", failing));
    assertEquals([uncaught.code, uncaught.context.providerCode], [
      "PROVIDER_ERROR",
      "PROFILE_INVALID",
    ]);
    // An untyped host failure keeps its message out of the guest and the model.
    const hidden = await codeOf(run(
      "await api.runSnippet('p','x',{});",
      () => Promise.reject(new Error("private-transport-diagnostic")),
    ));
    assertEquals(hidden.code, "OPERATION_FAILED");
    assertEquals(hidden.message.includes("private"), false);
  });

  Deno.test(`${isolation}: guest failures are reported without trusting guest fields`, async () => {
    const forged = await codeOf(
      run("throw { code: 'PROVIDER_ERROR', ref: 99, message: 'forged' };"),
    );
    assertEquals(forged.code, "GUEST_ERROR");
    const typeError = await codeOf(run("null.x;"));
    assertEquals([typeError.code, typeError.context.name], ["GUEST_ERROR", "TypeError"]);
    assert(typeError.detail.includes("TypeError"));
    const syntax = await codeOf(run("return (;"));
    assertEquals([syntax.code, syntax.context.name], ["GUEST_ERROR", "SyntaxError"]);
    assertEquals((await codeOf(run("return () => 1;"))).code, "RESULT_INVALID");
    assertEquals((await codeOf(run("const a = {}; a.a = a; return a;"))).code, "RESULT_INVALID");
    assertEquals((await codeOf(run("await new Promise(() => {});"))).code, "GUEST_STALLED");
    assertEquals(
      (await codeOf(run("const f = () => f(); f();"))).code,
      "RESOURCE_LIMIT",
    );
  });

  Deno.test(`${isolation}: an error that merely mentions a limit is the program's own, and RESOURCE_LIMIT carries no guest text`, async () => {
    const memory = await codeOf(run("const a = []; for (;;) a.push({ i: a.length, s: 'abc' });"));
    assertEquals([memory.code, memory.context.limit], ["RESOURCE_LIMIT", "memory"]);
    const forged = await codeOf(run(
      "const r = await api.runSnippet('p','s',{}); throw new Error('out of memory ' + r.operation);",
    ));
    assertEquals(forged.code, "GUEST_ERROR");
    const named = await codeOf(run("const e = new Error('x'); e.name = 'SECRETNAME'; throw e;"));
    assertEquals(named.context.name, "Error");
    assertEquals(named.message.includes("SECRETNAME"), false);
  });

  Deno.test(`${isolation}: once the program has finished, a call it started but did not wait for is not sent`, async () => {
    const calls: string[] = [];
    const failing: Invoke = (_operation, args) => {
      calls.push((args as string[])[1]);
      return (args as string[])[1] === "boom"
        ? Promise.reject(new CodeModeError("PROVIDER_ERROR", "boom", "retry"))
        : Promise.resolve("ok");
    };
    // The first call fails the Promise.all, the program moves on and returns:
    // the second was still waiting for its turn, and is never sent.
    const abandoned = await codeOf(
      run(
        "try { await Promise.all([api.runSnippet('p','boom',{}), api.runSnippet('p','two',{})]); } catch (e) { return e.code; }",
        failing,
      ),
    );
    assertEquals([abandoned.code, abandoned.context.count], ["UNAWAITED_OPERATION", 1]);
    assertEquals(calls, ["boom"]);
    // While the program is still running, the loser of a race is sent in the
    // order it was started, before the next call.
    calls.length = 0;
    assertEquals(
      await run(
        "const first = await Promise.race([api.runSnippet('p','loser',{}), Promise.resolve('first')]); await api.runSnippet('p','next',{}); return first;",
        failing,
      ),
      "first",
    );
    assertEquals(calls, ["loser", "next"]);
    // A race the program returns from leaves the started call unsent.
    calls.length = 0;
    const raced = await codeOf(
      run(
        "return await Promise.race([api.runSnippet('p','two',{}), Promise.resolve('first')]);",
        failing,
      ),
    );
    assertEquals(raced.code, "UNAWAITED_OPERATION");
    assertEquals(calls, []);
  });

  Deno.test(`${isolation}: a call with a handler attached, that the program does not wait for, is not sent`, async () => {
    const calls: string[] = [];
    const invoke: Invoke = (_operation, args) => {
      calls.push((args as string[])[1]);
      return Promise.resolve(null);
    };
    const detached = await codeOf(
      run("api.runSnippet('p','detached',{}).then(() => {}); return 1;", invoke),
    );
    assertEquals(detached.code, "UNAWAITED_OPERATION");
    const handled = await codeOf(
      run("api.runSnippet('p','d',{}).catch(() => {}); return 2;", invoke),
    );
    assertEquals(handled.code, "UNAWAITED_OPERATION");
    assertEquals(calls, []);
    // A call that was never started fails the program the same way.
    const error = await codeOf(run("api.runSnippet('p','idle',{}); return 3;", invoke));
    assertEquals(error.code, "UNAWAITED_OPERATION");
  });

  Deno.test(`${isolation}: a reply that exceeds QuickJS memory reports RESOURCE_LIMIT, not a host failure`, async () => {
    // Valid JSON within valueLength, but decoding it needs more than the VM may use.
    const big: Invoke = () => Promise.resolve(Array.from({ length: 32_000 }, (_, i) => i % 10));
    const error = await codeOf(run(
      "await api.runSnippet('p','big',{}); return 1;",
      big,
      { limits: { memoryBytes: 128 * 1024 } },
    ));
    assertEquals([error.code, error.context.limit], ["RESOURCE_LIMIT", "memory"]);
    assertEquals(
      await run("const r = await api.runSnippet('p','big',{}); return r.length;", big, {
        limits: { memoryBytes: 4 * 1024 * 1024 },
      }),
      32_000,
    );
  });

  Deno.test(`${isolation}: a host result over the value limit is RECEIPT_TOO_LARGE`, async () => {
    const error = await codeOf(run(
      "await api.runSnippet('p','big',{}); return 1;",
      () => Promise.resolve("x".repeat(2_000)),
      { limits: { valueLength: 1_000 } },
    ));
    assertEquals([error.code, error.context.limit], ["RECEIPT_TOO_LARGE", 1_000]);
  });

  Deno.test(`${isolation}: host values and params cross as JSON`, async () => {
    assertEquals(
      await run(
        "return await api.runSnippet('p','fn',{});",
        () => Promise.resolve({ keep: 1, f: () => 1 }),
      ),
      { keep: 1 },
    );
    const params = await codeOf(
      runProgram("return 1;", { big: "x".repeat(200_000) }, echo, undefined, { isolation }),
    );
    assertEquals(params.code, "PARAMS_INVALID");
  });

  Deno.test(`${isolation}: only the host's own error object maps back to its code`, async () => {
    const failing: Invoke = () =>
      Promise.reject(new CodeModeError("PROVIDER_ERROR", "Snippet failed", "Fix the input"));
    const rethrown = await codeOf(
      run("try { await api.runSnippet('p','x',{}); } catch (e) { throw e; }", failing),
    );
    assertEquals(rethrown.code, "PROVIDER_ERROR");
    const borrowed = await codeOf(run(
      "try { await api.runSnippet('p','x',{}); } catch (e) {} throw { ref: 0 };",
      failing,
    ));
    assertEquals(borrowed.code, "GUEST_ERROR");
    const copied = await codeOf(run(
      "try { await api.runSnippet('p','x',{}); } catch (e) { const f = new Error('other'); Object.defineProperty(f, 'ref', { value: e.ref }); throw f; }",
      failing,
    ));
    assertEquals(copied.code, "GUEST_ERROR");
  });

  Deno.test(`${isolation}: api arguments must serialize as a list`, async () => {
    const error = await codeOf(run(
      "Array.prototype.toJSON = function () { return { x: 1 }; }; await api.runSnippet('p','s',{});",
    ));
    assertEquals(error.code, "ARGUMENT_INVALID");
  });

  Deno.test(`${isolation}: a finite computation past the wall limit does not succeed`, async () => {
    const error = await codeOf(run(
      "let x = 0; for (let i = 0; i < 3e7; i++) x += i % 7; return x;",
      echo,
      { limits: { wallMs: 400, cpuMs: 10_000 } },
    ));
    assertEquals([error.code, error.context.limit], ["TIME_LIMIT", "wall"]);
  });

  Deno.test(`${isolation}: CPU and wall-clock limits stop the program`, async () => {
    const cpu = await codeOf(run("while (true) {}", echo, { limits: { cpuMs: 150 } }));
    assertEquals([cpu.code, cpu.context.limit], ["TIME_LIMIT", "cpu"]);
    // Waiting for the host does not count as guest CPU time.
    assertEquals(
      await run(
        "await api.runSnippet('p','slow',{}); return 'done';",
        () => new Promise((resolve) => setTimeout(() => resolve(null), 300)),
        { limits: { cpuMs: 150 } },
      ),
      "done",
    );
    const wall = await codeOf(run(
      "await api.runSnippet('p','hang',{});",
      () => new Promise(() => {}),
      { limits: { wallMs: 400 } },
    ));
    assertEquals([wall.code, wall.context.limit], ["TIME_LIMIT", "wall"]);
  });

  Deno.test(`${isolation}: a caller abort rejects with the caller's reason`, async () => {
    const controller = new AbortController();
    const reason = new DOMException("stop", "AbortError");
    const pending = run(
      "await api.runSnippet('p','hang',{});",
      () => {
        controller.abort(reason);
        return new Promise(() => {});
      },
      {},
      controller.signal,
    );
    assertEquals(await pending.catch((error) => error), reason);
    await assertRejects(() => run("return 1;", echo, {}, AbortSignal.abort()), DOMException);
  });

  Deno.test(`${isolation}: a call made while the result is serialized is not sent`, async () => {
    const calls: string[] = [];
    const record: Invoke = (_operation, args) => {
      calls.push((args as string[])[1]);
      return Promise.resolve(null);
    };
    const started = await codeOf(run(
      "return { toJSON() { api.runSnippet('p', 'save', {}).then(() => {}); return { ok: true }; } };",
      record,
    ));
    assertEquals([started.code, started.context.count], ["UNAWAITED_OPERATION", 1]);
    assertEquals(calls, []);
    // A call that serialization made but never started is reported the same way.
    calls.length = 0;
    const error = await codeOf(run(
      "return { toJSON() { api.runSnippet('p', 'lost', {}); return 1; } };",
      record,
    ));
    assertEquals([error.code, error.context.count], ["UNAWAITED_OPERATION", 1]);
    assertEquals(calls, []);
  });

  Deno.test(`${isolation}: a stack overflow while serializing a result or an argument keeps RESOURCE_LIMIT`, async () => {
    const recursive = await codeOf(run(
      "const o = { toJSON() { return o.toJSON(); } }; return o;",
    ));
    assertEquals([recursive.code, recursive.context.limit], ["RESOURCE_LIMIT", "stack"]);
    const argument = await codeOf(run(
      "const o = { toJSON() { return o.toJSON(); } }; await api.runSnippet('p', 's', o);",
    ));
    assertEquals([argument.code, argument.context.limit], ["RESOURCE_LIMIT", "stack"]);
  });

  Deno.test(`${isolation}: the JSON limit counts UTF-16 code units, as documented`, async () => {
    // 50,000 CJK characters are 150,002 UTF-8 bytes but only 50,002 code units.
    assertEquals((await run("return '\\u6f22'.repeat(50000);") as string).length, 50_000);
    const error = await codeOf(run("return 'x'.repeat(131080);"));
    assertEquals(error.code, "RESULT_INVALID");
  });

  Deno.test(`${isolation}: a never-started call is reported before an invalid return value`, async () => {
    const calls: string[] = [];
    const error = await codeOf(run(
      "api.listSnippets('p'); return function () {};",
      (operation) => {
        calls.push(operation);
        return Promise.resolve(null);
      },
    ));
    assertEquals([error.code, error.context.count], ["UNAWAITED_OPERATION", 1]);
    assertEquals(calls, []);
    assertEquals((await codeOf(run("return function () {};"))).code, "RESULT_INVALID");
  });

  Deno.test(`${isolation}: a guest error whose getter crosses the CPU limit is TIME_LIMIT`, async () => {
    const error = await codeOf(run(
      "const e = new Error('x'); Object.defineProperty(e, 'message', { get() { while (true) {} } }); throw e;",
      echo,
      { limits: { cpuMs: 100 } },
    ));
    assertEquals(error.code, "TIME_LIMIT");
  });
}

Deno.test("worker isolation keeps the host event loop responsive during a CPU-bound guest", async () => {
  let ticks = 0;
  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    ticks++;
  }, 10);
  try {
    const error = await codeOf(
      runProgram("while (true) {}", {}, echo, undefined, {
        isolation: "worker",
        limits: { cpuMs: 400 },
      }),
    );
    assertEquals(error.code, "TIME_LIMIT");
  } finally {
    clearInterval(timer);
  }
  assert(ticks >= 20, `only ${ticks} ticks`);
  assert(worst < 150, `the event loop stalled for ${worst} ms`);
});

Deno.test("invalid code, limits and isolation fail before any program runs", async () => {
  assertEquals((await codeOf(runProgram("", {}, echo))).code, "INVALID_INPUT");
  assertEquals((await codeOf(runProgram("x".repeat(16_385), {}, echo))).code, "INVALID_INPUT");
  assertThrows(() => resolveSandboxLimits({ cpuMs: 0 }), RangeError, "cpuMs");
  assertThrows(() => resolveSandboxLimits({ wallMs: 1.5 }), RangeError, "wallMs");
  assertThrows(() => resolveSandboxLimits({ wallMs: 2 ** 31 }), RangeError, "at most");
  assertThrows(() => assertSandboxIsolation("thread" as SandboxIsolation), RangeError);
  assertSandboxIsolation("worker");
  assertSandboxIsolation("inline");
});

Deno.test("memory and stack limits must be large enough to start the VM", () => {
  for (const limits of [{ stackBytes: 1 }, { memoryBytes: 1 }, { stackBytes: 16 * 1024 - 1 }]) {
    assertThrows(() => resolveSandboxLimits(limits), RangeError, "at least");
  }
  assertEquals(resolveSandboxLimits({ memoryBytes: 64 * 1024 }).memoryBytes, 64 * 1024);
});

Deno.test("memory and stack limits must fit the 32-bit WASM setters", () => {
  assertThrows(() => resolveSandboxLimits({ stackBytes: 2 ** 32 }), RangeError, "stackBytes");
  assertThrows(() => resolveSandboxLimits({ memoryBytes: 2 ** 31 }), RangeError, "memoryBytes");
  assertEquals(resolveSandboxLimits({ memoryBytes: 2 ** 31 - 1 }).memoryBytes, 2 ** 31 - 1);
});

Deno.test("an operation is not invoked once the wall deadline passed, even if the timer could not run", async () => {
  let invoked = false;
  const controller = new AbortController();
  const reason = new CodeModeError("TIME_LIMIT", "late", "split");
  const error = await waitForOperation(
    () => {
      invoked = true;
      return Promise.resolve(1);
    },
    controller.signal,
    () => {
      controller.abort(reason);
      return true;
    },
  ).catch((e) => e);
  assertEquals(error, reason);
  assertEquals(invoked, false);
});

Deno.test("untilAborted gives up on a stalled promise at abort and observes its late rejection", async () => {
  const controller = new AbortController();
  let fail!: (error: unknown) => void;
  const stalled = new Promise<number>((_resolve, reject) => fail = reject);
  const waiting = untilAborted(stalled, controller.signal);
  const reason = new Error("stop");
  controller.abort(reason);
  assertEquals(await waiting.catch((e) => e), reason);
  fail(new Error("late"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(await untilAborted(Promise.resolve(1), new AbortController().signal), 1);
  const aborted = AbortSignal.abort(reason);
  assertEquals(await untilAborted(Promise.reject(new Error("x")), aborted).catch((e) => e), reason);
});

Deno.test("worker: a host error whose toJSON throws still reaches the guest, without an unhandled rejection", async () => {
  class Hostile extends CodeModeError {
    override toJSON(): never {
      throw new Error("hostile toJSON");
    }
  }
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    const value = await runProgram(
      "try { await api.runSnippet('p','bad',{}); } catch (e) { return e.code; }",
      {},
      () => Promise.reject(new Hostile("OPERATION_FAILED", "bad", "retry")),
      undefined,
      { isolation: "worker", limits: { wallMs: 5000 } },
    );
    assertEquals(value, "OPERATION_FAILED");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assertEquals(unhandled, []);
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});

Deno.test("worker: an unexpected worker failure aborts in-flight provider work and still reports SANDBOX_FAILED", async () => {
  const NativeWorker = globalThis.Worker;
  const workers: Worker[] = [];
  // deno-lint-ignore no-explicit-any
  (globalThis as any).Worker = class extends NativeWorker {
    constructor(...args: ConstructorParameters<typeof Worker>) {
      super(...args);
      workers.push(this);
    }
  };
  const controller = new AbortController();
  try {
    let providerSignal: AbortSignal | undefined;
    const pending = runProgram(
      "await api.runSnippet('p','hang',{});",
      {},
      (_operation, _args, signal) => {
        providerSignal = signal;
        // The worker dies while the provider is still waiting for I/O.
        queueMicrotask(() => workers[0].dispatchEvent(new ErrorEvent("error")));
        return new Promise(() => {});
      },
      controller.signal,
      { isolation: "worker", limits: { wallMs: 5000 } },
    );
    const error = await codeOf(pending);
    assertEquals(error.code, "SANDBOX_FAILED");
    assertEquals(providerSignal?.aborted, true);
    controller.abort(new Error("late"));
  } finally {
    // deno-lint-ignore no-explicit-any
    (globalThis as any).Worker = NativeWorker;
    for (const worker of workers) worker.terminate();
  }
});

Deno.test("worker: a reply the host cannot build settles the run with SANDBOX_FAILED", async () => {
  const hostile = new CodeModeError("OPERATION_FAILED", "bad", "retry");
  Object.defineProperty(hostile, "detail", {
    get() {
      throw new Error("hostile getter");
    },
  });
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    unhandled.push(event.reason);
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    const error = await codeOf(runProgram(
      "await api.runSnippet('p','bad',{});",
      {},
      () => Promise.reject(hostile),
      undefined,
      { isolation: "worker", limits: { wallMs: 5000 } },
    ));
    assertEquals(error.code, "SANDBOX_FAILED");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assertEquals(unhandled, []);
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});
