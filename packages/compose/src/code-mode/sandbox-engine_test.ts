import { assert, assertEquals, assertRejects } from "@std/assert";
import type { QuickJSWASMModule } from "quickjs-emscripten";
import { acquireEngine, discardable, discardEngine, newEngine } from "./engine.ts";
import { CodeModeError } from "./errors.ts";
import { runVm, SANDBOX_RESOURCE_LIMITS } from "./sandbox-core.ts";
import { runProgram, type SandboxInvoke, type SandboxIsolation } from "./sandbox.ts";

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
    // The sandbox reads `name`, `message` and `ref` of what a program throws: guest code runs there.
    await limitOf(run(
      `${DEEP} throw { get name() { JSON.stringify(deep); return 'Error'; }, message: 'boom' };`,
    ));
    await limitOf(run(
      `${DEEP} throw { name: 'Error', get message() { JSON.stringify(deep); return 'boom'; } };`,
    ));
    await limitOf(run(
      `${DEEP} throw { get ref() { JSON.stringify(deep); return 0; }, message: 'boom' };`,
    ));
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
    const before = isolation === "inline" ? await acquireEngine() : undefined;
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
    if (before) assertEquals(await acquireEngine(), before, "a healthy engine was thrown away");
  });

  Deno.test(`${isolation}: the next program runs normally after the engine ran out of stack`, async () => {
    for (let i = 0; i < 3; i++) await limitOf(run(`${DEEP} return deep;`));
    assertEquals(await run("return 2 + 2;"), 4);
  });
}

Deno.test("inline: an engine a program left in an unknown state is not handed out again", async () => {
  const before = await acquireEngine();
  assertEquals(await acquireEngine(), before);
  await limitOf(runProgram(`${DEEP} return deep;`, {}, echo, undefined, { isolation: "inline" }));
  const after = await acquireEngine();
  assert(after !== before, "the faulted engine is still the shared one");
  // A program that ends normally keeps the engine.
  assertEquals(await runProgram("return 1;", {}, echo, undefined, { isolation: "inline" }), 1);
  assertEquals(await acquireEngine(), after);
});

Deno.test("a program waiting for the engine never starts on one discarded meanwhile", async () => {
  const engine = await acquireEngine();
  // Suspended on an engine that is already loaded: it resumes after the discard below.
  const acquiring = acquireEngine();
  discardEngine(engine);
  const acquired = await acquiring;
  assert(acquired !== engine, "the discarded engine was handed out");
  assertEquals(await acquireEngine(), acquired);
});

Deno.test("a handle the sandbox leaks still fails the run, and the engine is reported", async () => {
  // QuickJS refuses to free a runtime that still holds an object: the suite
  // relies on that to catch a leaked handle. Its own module, because the
  // refusal is an abort (it prints a line on stderr).
  const engine = await newEngine();
  const leaking = {
    newContext: () => {
      const vm = engine.newContext();
      vm.newObject();
      return vm;
    },
  } as unknown as QuickJSWASMModule;
  let faults = 0;
  const failure = await assertRejects(() =>
    runVm({
      quickjs: leaking,
      code: "return 1;",
      surface: { namespace: "api", operations: {}, budgets: {} },
      limits: SANDBOX_RESOURCE_LIMITS,
      call: () => Promise.resolve(null),
      isCancelled: () => false,
      onEngineFault: () => {
        faults++;
      },
    })
  );
  assert(!(failure instanceof CodeModeError), "a leak must not look like an ordinary failure");
  assertEquals(faults, 1);
});

Deno.test("a shared instance is created once and handed to every user", async () => {
  let created = 0;
  const shared = discardable(() => Promise.resolve({ id: ++created }));
  const [first, second] = await Promise.all([shared.acquire(), shared.acquire()]);
  assert(first === second);
  assert(await shared.acquire() === first);
  assertEquals(created, 1);
});

Deno.test("a creation that fails is not kept: the next user tries again", async () => {
  let attempts = 0;
  const shared = discardable(() =>
    ++attempts === 1 ? Promise.reject(new Error("not this time")) : Promise.resolve({ attempts })
  );
  // Everyone who waited for the failed creation is told.
  const waiting = [shared.acquire(), shared.acquire()];
  for (const acquiring of waiting) await assertRejects(() => acquiring, Error, "not this time");
  assertEquals(await shared.acquire(), { attempts: 2 });
  assertEquals(attempts, 2);
});

Deno.test("a discarded instance is replaced, and discarding an old one changes nothing", async () => {
  let created = 0;
  const shared = discardable(() => Promise.resolve({ id: ++created }));
  const first = await shared.acquire();
  // Suspended on an instance that already exists: it resumes after the discard below.
  const waiting = shared.acquire();
  shared.discard(first);
  const second = await waiting;
  assertEquals([first.id, second.id], [1, 2]);
  // The first one is gone already: discarding it again leaves the second in place.
  shared.discard(first);
  assert(await shared.acquire() === second);
  assertEquals(created, 2);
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
