import { assert, assertEquals, assertRejects } from "@std/assert";
import type { QuickJSWASMModule } from "quickjs-emscripten";
import { newEngine } from "./engine.ts";
import { CodeModeError } from "./errors.ts";
import { runVm, SANDBOX_RESOURCE_LIMITS } from "./sandbox-core.ts";
import {
  runProgram,
  runSandboxProgram,
  type SandboxInvoke,
  type SandboxIsolation,
} from "./sandbox.ts";

const echo: SandboxInvoke = () => Promise.resolve(null);

/**
 * Data nested this deep makes the engine's native JSON functions recurse past
 * the host's stack. The engine cannot report that itself: the host's own
 * RangeError unwinds through it and leaves it in an unknown state.
 */
const DEEP = "let deep = 1; for (let i = 0; i < 20000; i++) deep = [deep];";

async function limitOf(promise: Promise<unknown>): Promise<CodeModeError> {
  const error = await assertRejects(() => promise, CodeModeError);
  assertEquals([error.code, error.context.limit], ["RESOURCE_LIMIT", "stack"], error.message);
  return error;
}

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (code: string, invoke: SandboxInvoke = echo) =>
    runProgram(code, {}, invoke, undefined, { isolation });

  Deno.test(`${isolation}: arguments nested deeper than the engine can follow are a resource limit`, async () => {
    let sent = 0;
    const error = await limitOf(run(
      `${DEEP} await api.runSnippet('p', 'x', deep); return 1;`,
      () => {
        sent++;
        return Promise.resolve(null);
      },
    ));
    assertEquals(sent, 0);
    assert(error.recovery.length > 0);
  });

  Deno.test(`${isolation}: a returned value nested too deep is a resource limit`, async () => {
    await limitOf(run(`${DEEP} return deep;`));
  });

  Deno.test(`${isolation}: the program cannot catch the engine running out of native stack`, async () => {
    let sent = 0;
    await limitOf(run(
      `${DEEP} try { JSON.stringify(deep); } catch { /* not reached */ }
       await api.runSnippet('p', 'still running', {}); return 'continued';`,
      () => {
        sent++;
        return Promise.resolve(null);
      },
    ));
    assertEquals(sent, 0);
  });

  Deno.test(`${isolation}: a host result nested too deep is a resource limit`, async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = [deep];
    const error = await assertRejects(
      () =>
        runProgram(
          "await api.runSnippet('p', 'x', {}); return 1;",
          {},
          () => Promise.resolve(deep),
          undefined,
          { isolation, limits: { valueLength: 1_000_000 } },
        ),
      CodeModeError,
    );
    // The host can serialize 100,000 levels; the engine cannot parse them.
    assertEquals([error.code, error.context.limit], ["RESOURCE_LIMIT", "stack"], error.message);
  });

  Deno.test(`${isolation}: a fault inside a getter the sandbox itself reads is still a resource limit`, async () => {
    // The sandbox reads the `name` and the `message` of what a program throws: guest code runs there.
    await limitOf(run(
      `${DEEP} throw { get name() { JSON.stringify(deep); return 'Error'; }, message: 'boom' };`,
    ));
    await limitOf(run(
      `${DEEP} throw { name: 'Error', get message() { JSON.stringify(deep); return 'boom'; } };`,
    ));
  });

  Deno.test(`${isolation}: the sandbox reads nothing else of what a program throws`, async () => {
    // It recognises its own errors without reading a mark on the object.
    const error = await assertRejects(
      () =>
        run(
          `throw new Proxy({}, { get(_target, key) {
             if (key !== "name" && key !== "message") throw new Error("read " + String(key));
             return key === "name" ? "Error" : "boom";
           } });`,
        ),
      CodeModeError,
    );
    assertEquals(error.detail, "The program threw Error: boom");
  });

  Deno.test(`${isolation}: no host call is sent once the engine faulted, even if the program carries on`, async () => {
    const sent: unknown[] = [];
    await limitOf(run(
      `${DEEP}
       const args = { toJSON() {
         throw { get name() { JSON.stringify(deep); return 'InternalError'; }, message: 'x' };
       } };
       try { await api.runSnippet('p', 'first', args); } catch { /* the program carries on */ }
       await api.runSnippet('p', 'second', {}); return 1;`,
      (_operation, args) => {
        sent.push(args[1]);
        return Promise.resolve(null);
      },
    ));
    assertEquals(sent, []);
  });

  Deno.test(`${isolation}: a result the host itself cannot serialize fails the operation, not the engine`, async () => {
    // The host's own stack overflows while it serializes this, outside the engine.
    const unserializable = {
      get x(): number {
        const again = (): number => again() + 1;
        return again();
      },
    };
    assertEquals(
      await run(
        "try { await api.runSnippet('p', 'x', {}); return 'returned'; } catch (error) { return ['caught', error.code]; }",
        () => Promise.resolve(unserializable),
      ),
      ["caught", "OPERATION_FAILED"],
    );
  });

  Deno.test(`${isolation}: a program that allocates many objects after an await still gets its outcome`, async () => {
    // QuickJS leaks what an async function allocates after an await, then
    // refuses to free the runtime. The program is not to blame for that.
    const fill = (count: number) =>
      `await 1; const x = []; for (let i = 0; i < ${count}; i++) x.push({ i });`;
    assertEquals(await run(`${fill(100_000)} return x.length;`), 100_000);
    const thrown = await assertRejects(
      () => run(`${fill(100_000)} throw new TypeError("mine");`),
      CodeModeError,
    );
    assertEquals(thrown.code, "GUEST_ERROR");
    assert(thrown.message.includes("mine"), thrown.message);
    // Running out of memory there is the memory limit, as anywhere else.
    const memory = await assertRejects(
      () => run("await 1; const x = []; for (;;) x.push({ i: x.length });"),
      CodeModeError,
    );
    assertEquals([memory.code, memory.context.limit], ["RESOURCE_LIMIT", "memory"]);
  });

  Deno.test(`${isolation}: memoryBytes caps ArrayBuffers, strings and single huge allocations`, async () => {
    for (
      const code of [
        `new ArrayBuffer(100 * 1024 * 1024); return 1;`,
        `"a".repeat(100 * 1024 * 1024); return 1;`,
        `const kept = []; for (;;) kept.push(new ArrayBuffer(1024 * 1024));`,
        `const kept = []; for (let i = 0; ; i++) kept.push(String.fromCharCode(65 + (i % 26)).repeat(1024 * 1024));`,
      ]
    ) {
      const error = await assertRejects(() => run(code), CodeModeError);
      assertEquals([error.code, error.context.limit], ["RESOURCE_LIMIT", "memory"], code);
    }
    // Constants are bounded by memoryBytes too, even below the 16 MiB WASM floor.
    const constantError = await assertRejects(
      () =>
        runSandboxProgram(
          "return 1;",
          {
            namespace: "shop",
            constants: { big: "x".repeat(90_000) },
            operations: {},
            budgets: {},
          },
          echo,
          undefined,
          { isolation, limits: { memoryBytes: 64 * 1024 } },
        ),
      CodeModeError,
    );
    assertEquals([constantError.code, constantError.context.limit], ["RESOURCE_LIMIT", "memory"]);
  });

  Deno.test(`${isolation}: the next program runs normally after the engine ran out of stack`, async () => {
    for (let i = 0; i < 3; i++) await limitOf(run(`${DEEP} return deep;`));
    assertEquals(await run("return 2 + 2;"), 4);
  });
}

Deno.test("inline: concurrent runs each own a WebAssembly instance and never poison each other", async () => {
  const delayed: SandboxInvoke = (_operation, args) =>
    new Promise((resolve) => setTimeout(() => resolve({ ok: args[0] }), 15));
  const [healthy1, oom, stack, healthy2] = await Promise.all([
    runProgram(
      "const r = await api.runSnippet('p', 'a', {}); return r.ok;",
      {},
      delayed,
      undefined,
      { isolation: "inline" },
    ),
    runProgram(
      `const kept = [];
       for (const size of [1048576, 65536, 4096, 512, 64, 8]) {
         try { for (;;) kept.push(new ArrayBuffer(size)); } catch {}
       }
       return await api.runSnippet('p', 'oom', {});`,
      {},
      delayed,
      undefined,
      { isolation: "inline" },
    ).then((value) => ({ value }), (error) => ({ error })),
    runProgram(`${DEEP} return deep;`, {}, delayed, undefined, { isolation: "inline" }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    ),
    runProgram(
      "const r = await api.runSnippet('p', 'b', {}); return r.ok;",
      {},
      delayed,
      undefined,
      { isolation: "inline" },
    ),
  ]);
  assertEquals([healthy1, healthy2], ["p", "p"]);
  assert("error" in oom && oom.error instanceof CodeModeError);
  assertEquals([oom.error.code, oom.error.context.limit], ["RESOURCE_LIMIT", "memory"]);
  assert("error" in stack && stack.error instanceof CodeModeError);
  assertEquals([stack.error.code, stack.error.context.limit], ["RESOURCE_LIMIT", "stack"]);
  assertEquals(
    await runProgram("return 2 + 2;", {}, echo, undefined, { isolation: "inline" }),
    4,
  );
});

Deno.test("a run whose engine cannot be released keeps its outcome, and the engine is reported", async () => {
  // QuickJS refuses to free a runtime that still holds an object, with an
  // abort (it prints a line on stderr). The program had finished and its value
  // was read: the outcome stands, and the caller is told not to reuse the engine.
  const leaking = async (): Promise<QuickJSWASMModule> => {
    const engine = await newEngine();
    return {
      newContext: () => {
        const vm = engine.newContext();
        vm.newObject();
        return vm;
      },
    } as unknown as QuickJSWASMModule;
  };
  const attempt = async (code: string) => {
    let faults = 0;
    const outcome = await runVm({
      quickjs: await leaking(),
      code,
      surface: { namespace: "api", operations: {}, budgets: {} },
      limits: SANDBOX_RESOURCE_LIMITS,
      call: () => Promise.resolve("null"),
      isCancelled: () => false,
      onEngineFault: () => {
        faults++;
      },
    }).then((value) => ({ value }), (error) => ({ error }));
    return { outcome, faults };
  };
  // The driver hands back the JSON text of the value.
  assertEquals(await attempt("return 1;"), { outcome: { value: "1" }, faults: 1 });
  // A program that failed keeps its own failure too.
  const failed = await attempt("throw new TypeError('mine');");
  assertEquals(failed.faults, 1);
  assert("error" in failed.outcome && failed.outcome.error instanceof CodeModeError);
  assertEquals(failed.outcome.error.code, "GUEST_ERROR");
});

Deno.test("ordinary programs release their handles cleanly without engine faults", async () => {
  const answer: SandboxInvoke = (operation, args) => Promise.resolve({ operation, args });
  const runClean = async (code: string, invoke: SandboxInvoke = answer) => {
    let faults = 0;
    const outcome = await runVm({
      quickjs: await newEngine(),
      code,
      surface: {
        namespace: "api",
        constants: { params: '{"n":1}' },
        operations: {
          runSnippet: { budget: "calls" },
          listSnippets: { budget: "calls" },
          panel: { budget: "board", start: "on-call", resultArguments: "reference" },
        },
        budgets: { calls: 8, board: 8 },
        returnedResult: "reference",
      },
      referenceKey: "__ref__",
      limits: SANDBOX_RESOURCE_LIMITS,
      call: async (operation, args, id) =>
        JSON.stringify(
          await invoke(operation, JSON.parse(args), new AbortController().signal, () => false, id),
        ),
      isCancelled: () => false,
      onEngineFault: () => {
        faults++;
      },
    }).then((value) => ({ value }), (error) => ({ error }));
    assertEquals(faults, 0, `unexpected engine fault for: ${code}`);
    return outcome;
  };
  assertEquals(await runClean("return api.params.n + 1;"), { value: "2" });
  await runClean(
    "const r = await api.runSnippet('p', 's', {}); await api.panel(r.operation); return r;",
  );
  await runClean("throw new Error('x');");
  await runClean("api.listSnippets('p'); return 1;");
  await runClean(
    "try { await api.runSnippet('p', 's', {}); } catch (e) { throw e; }",
    () => Promise.reject(new CodeModeError("PROVIDER_ERROR", "no", "retry")),
  );
  await runClean("return () => 1;");
});

Deno.test("an engine that cannot be loaded is reported as unavailable, not as a failed run", async () => {
  const fixture = new URL("../../tests/fixtures/engine-load.ts", import.meta.url);
  const packageDirectory = new URL("../../", import.meta.url);
  const run = async (...permissions: string[]) => {
    const { stdout, stderr, success } = await new Deno.Command(Deno.execPath(), {
      args: ["run", "--no-prompt", ...permissions, fixture.pathname],
      cwd: packageDirectory.pathname,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assert(success, new TextDecoder().decode(stderr));
    return JSON.parse(new TextDecoder().decode(stdout).trim().split("\n").at(-1)!);
  };
  // With read access the engine loads its WebAssembly file and the program runs.
  assertEquals(await run("--allow-read"), { value: 2 });
  // Without it the file cannot be read: running again would not help.
  const denied = await run();
  assertEquals([denied.code, denied.context], ["SANDBOX_UNAVAILABLE", { unavailable: "engine" }]);
  assert(denied.recovery.includes("read access"), denied.recovery);
});
