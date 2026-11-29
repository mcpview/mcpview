import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import {
  assertSandboxIsolation,
  resolveSandboxLimits,
  runProgram,
  type SandboxIsolation,
  type SandboxOptions,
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
    options: SandboxOptions = {},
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

  Deno.test(`${isolation}: only engine limits report RESOURCE_LIMIT, without guest text`, async () => {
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

  Deno.test(`${isolation}: calls dropped by Promise.race or a failed Promise.all are not reported as unawaited`, async () => {
    const failing: Invoke = (_operation, args) =>
      (args as string[])[1] === "boom"
        ? Promise.reject(new CodeModeError("PROVIDER_ERROR", "boom", "retry"))
        : Promise.resolve("ok");
    assertEquals(
      await run(
        "try { await Promise.all([api.runSnippet('p','boom',{}), api.runSnippet('p','two',{})]); } catch (e) { return e.code; }",
        failing,
      ),
      "PROVIDER_ERROR",
    );
    assertEquals(
      await run(
        "return await Promise.race([api.runSnippet('p','two',{}), Promise.resolve('first')]);",
        failing,
      ),
      "first",
    );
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
      "let x = 0; for (let i = 0; i < 4e6; i++) x += i % 7; return x;",
      echo,
      { limits: { wallMs: 20, cpuMs: 10_000 } },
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
      { limits: { wallMs: 200 } },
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
