import { assert, assertEquals, assertRejects } from "@std/assert";
import { newEngine } from "./engine.ts";
import { CodeModeError } from "./errors.ts";
import { type EncodedSurface, runVm, SANDBOX_RESOURCE_LIMITS } from "./sandbox-core.ts";
import {
  runProgram,
  runSandboxProgram,
  type SandboxIsolation,
  type SandboxOptions,
  type SnippetProgramOptions,
} from "./sandbox.ts";
import type { SandboxSurface } from "./surface.ts";

type Invoke = (operation: string, args: unknown[], signal: AbortSignal) => Promise<unknown>;

const echo: Invoke = (operation, args) => Promise.resolve({ operation, args });

/** A surface that is not Compose's own: another object name, other operations, other budgets. */
const surface: SandboxSurface = {
  namespace: "erp",
  constants: { params: { n: 2 }, catalog: [{ name: "doc_get" }, { name: "doc_list" }] },
  operations: { call: { budget: "calls" }, panel: { budget: "board" } },
  budgets: { calls: 2, board: 1 },
};

async function codeOf(promise: Promise<unknown>): Promise<CodeModeError> {
  return await assertRejects(() => promise, CodeModeError);
}

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (
    code: string,
    invoke: Invoke = echo,
    options: SandboxOptions = {},
    declared: SandboxSurface = surface,
  ) => runSandboxProgram(code, declared, invoke, undefined, { isolation, ...options });

  Deno.test(`${isolation}: the program receives the declared object and its constants`, async () => {
    assertEquals(
      await run(
        "return [erp.params.n + erp.catalog.length, typeof api, Object.isFrozen(erp), Object.keys(erp)];",
      ),
      [4, "undefined", true, ["params", "catalog", "call", "panel"]],
    );
  });

  Deno.test(`${isolation}: a declared operation reaches the host under its own name`, async () => {
    assertEquals(
      await run("return await erp.call('doc_get', { name: 'SINV-1' });"),
      { operation: "call", args: ["doc_get", { name: "SINV-1" }] },
    );
  });

  Deno.test(`${isolation}: an operation the surface does not declare does not exist`, async () => {
    assertEquals(await run("return typeof erp.runSnippet;"), "undefined");
    const error = await codeOf(run("await erp.runSnippet('p', 'a', {}); return 1;"));
    assertEquals(error.code, "GUEST_ERROR");
  });

  Deno.test(`${isolation}: each budget is counted under its own name`, async () => {
    const calls: string[] = [];
    const invoke: Invoke = (operation, args) => {
      calls.push(`${operation}:${String(args[0])}`);
      return Promise.resolve(null);
    };
    assertEquals(
      await run(
        `await erp.call('a', {}); await erp.panel('p'); await erp.call('b', {});
         try { erp.call('c', {}); return 'no limit'; }
         catch (error) { return [error.code, error.context]; }`,
        invoke,
      ),
      ["OPERATION_LIMIT", { budget: "calls", limit: 2 }],
    );
    assertEquals(calls, ["call:a", "panel:p", "call:b"]);
    const board = await codeOf(run("await erp.panel('p'); await erp.panel('q'); return 1;"));
    assertEquals([board.code, board.context], ["OPERATION_LIMIT", { budget: "board", limit: 1 }]);
    assert(board.message.includes("1 board calls (panel)"), board.message);
  });

  Deno.test(`${isolation}: errors name the declared object`, async () => {
    const unawaited = await codeOf(run("erp.call('a', {}); return 1;"));
    assertEquals(unawaited.code, "UNAWAITED_OPERATION");
    assert(unawaited.message.includes("erp call"), unawaited.message);
    assert(!unawaited.message.includes("api"), unawaited.message);

    const failing: Invoke = () => Promise.reject(new Error("upstream detail"));
    assertEquals(
      await run(
        "try { await erp.call('a', {}); } catch (error) { return [error.code, error.message.includes('erp.call failed'), error.message.includes('upstream')]; }",
        failing,
      ),
      ["OPERATION_FAILED", true, false],
    );
  });

  Deno.test(`${isolation}: a surface is validated before anything runs`, async () => {
    let invoked = false;
    const invoke: Invoke = () => {
      invoked = true;
      return Promise.resolve(null);
    };
    await assertRejects(
      () => run("return 1;", invoke, {}, { ...surface, namespace: "class" }),
      RangeError,
    );
    const error = await assertRejects(
      () => run("return 1;", invoke, {}, { ...surface, constants: { big: "x".repeat(200_000) } }),
      RangeError,
    );
    assert(error.message.includes("erp.big"), error.message);
    await assertRejects(
      () => run("return 1;", invoke, {}, { ...surface, constants: { fn: () => 1 } }),
      RangeError,
    );
    assertEquals(invoked, false);
  });

  Deno.test(`${isolation}: the sandbox leaves nothing on the program's global object`, async () => {
    // What a context of this engine has before the sandbox touches it.
    const quickjs = await newEngine();
    const vm = quickjs.newContext();
    const listed = vm.unwrapResult(vm.evalCode("Reflect.ownKeys(globalThis).map(String).sort()"));
    const pristine = vm.dump(listed) as string[];
    listed.dispose();
    vm.dispose();
    assert(pristine.includes("JSON") && pristine.length > 20, pristine.join());

    const names = "return Reflect.ownKeys(globalThis).map(String).sort();";
    const referencing: SandboxSurface = {
      ...surface,
      operations: {
        ...surface.operations,
        keep: { budget: "board", resultArguments: "reference" },
      },
      returnedResult: "reference",
    };
    assertEquals(await run(names), pristine);
    assertEquals(await run(names, echo, {}, referencing), pristine);
    assertEquals(await runProgram(names, { n: 21 }, echo, undefined, { isolation }), pristine);
    // Text placed after an early end of the wrapper runs at top level: same view.
    const added = `}); throw new Error("added:" + JSON.stringify(
      Reflect.ownKeys(globalThis).map(String).filter((name) => !${
      JSON.stringify(pristine)
    }.includes(name)))); (function () {`;
    const error = await codeOf(run(added, echo, {}, referencing));
    assert(error.message.includes("added:[]"), error.message);
  });

  Deno.test(`${isolation}: the names the sandbox builds the surface with are not in the program's scope`, async () => {
    // Bindings of the surface script would not show on the global object: probe them by name.
    const probe = `return [typeof declare, typeof start, typeof lazy, typeof operation,
      typeof freeze, typeof constants, typeof surface, typeof params,
      typeof globalThis.__declare, typeof globalThis.__start, typeof globalThis.__constants];`;
    const hidden = Array.from({ length: 11 }, () => "undefined");
    assertEquals(await run(probe), hidden);
    assertEquals(await runProgram(probe, { n: 21 }, echo, undefined, { isolation }), hidden);
    // Text placed after an early end of the wrapper is evaluated at top level.
    // It must find nothing there either: up to 0.14 it sat inside the scope
    // that built \`api\`. It reports through an exception, since such a program
    // is refused before it can return anything.
    const escaped = `}); throw new Error([typeof declare, typeof start, typeof lazy,
      typeof operation, typeof freeze, typeof constants, typeof surface, typeof params,
      typeof globalThis.__declare, typeof globalThis.__start, typeof globalThis.__constants,
    ].join()); (function () {`;
    // One at a time: a rejection must never wait for its turn without a handler.
    for (
      const start of [
        () => run(escaped),
        () => runProgram(escaped, { n: 21 }, echo, undefined, { isolation }),
      ]
    ) {
      const error = await codeOf(start());
      assertEquals(error.code, "GUEST_ERROR");
      assert(error.message.includes(hidden.join()), error.message);
    }
  });

  Deno.test(`${isolation}: a program that ends its own wrapper and leaves no promise-returning function is refused`, async () => {
    for (
      const code of [
        "}); globalThis.leak = 1; (function () {",
        "return 1; }); (function () {",
        "}); 5; (true ? 5 : function () {",
        "}); (function probe() { return 'ran as a plain function';",
      ]
    ) {
      const error = await codeOf(run(code));
      assertEquals(error.code, "RESULT_INVALID", code);
    }
  });

  Deno.test(`${isolation}: a program that ends its wrapper and opens another async function gains nothing`, async () => {
    // The engine cannot tell such a text from one function body. It runs as the
    // function it wrote: with the same object if it names a parameter, without
    // it otherwise, and with nothing else in reach either way.
    assertEquals(await run("}); (async function () { return typeof erp;"), "undefined");
    assertEquals(
      await run("}); (async function (given) { return [Object.keys(given), arguments.length];"),
      [["params", "catalog", "call", "panel"], 1],
    );
  });

  Deno.test(`${isolation}: a program changes its own copy of a constant, never the host's value or the next run's`, async () => {
    const params = { n: 2, nested: { list: [1] } };
    const own: SandboxSurface = { ...surface, constants: { params } };
    assertEquals(
      await run(
        `erp.params.nested.list.push(2);
         erp.params.n = 5;
         let replaced = true;
         try { erp.params = {}; } catch { replaced = false; }
         return [erp.params, replaced];`,
        echo,
        {},
        own,
      ),
      [{ n: 5, nested: { list: [1, 2] } }, false],
    );
    assertEquals(params, { n: 2, nested: { list: [1] } });
    assertEquals(await run("return erp.params;", echo, {}, own), { n: 2, nested: { list: [1] } });
  });

  Deno.test(`${isolation}: a constant reaches the program as its JSON, whatever the host object was`, async () => {
    // What JSON makes of the value, not what a worker message would: the same
    // program sees the same constant in both isolations.
    const own: SandboxSurface = {
      ...surface,
      constants: {
        params: {
          when: { toJSON: () => "2026-11-01" },
          kept: 1,
          dropped: () => 1,
          missing: undefined,
        },
      },
    };
    assertEquals(await run("return erp.params;", echo, {}, own), { when: "2026-11-01", kept: 1 });
  });

  Deno.test(`${isolation}: a program that returns nothing yields undefined, which is not null`, async () => {
    // A host can then tell a forgotten \`return\` from a returned null.
    assertEquals(await run("const unused = 1;"), undefined);
    assertEquals(await run("return undefined;"), undefined);
    assertEquals(await run("return null;"), null);
    assertEquals(await run("return [undefined, null];"), [null, null]);
    // Compose's own chain keeps reporting null, as it always did.
    assertEquals(await runProgram("const unused = 1;", {}, echo, undefined, { isolation }), null);
  });

  Deno.test(`${isolation}: a call refused where it is written does not count against the budget`, async () => {
    // \`call\` has a budget of 2. A call whose arguments cannot be read was not made.
    assertEquals(
      await run(
        `const loop = {}; loop.self = loop;
         let refused = 0;
         for (let i = 0; i < 5; i++) { try { erp.call(loop); } catch { refused++; } }
         const kept = [await erp.call('a'), await erp.call('b')].length;
         let third = 'allowed';
         try { erp.call('c'); } catch (error) { third = error.code; }
         return [refused, kept, third];`,
      ),
      [5, 2, "OPERATION_LIMIT"],
    );
    // The place is held while the arguments are read: a call their toJSON makes
    // cannot take it, and is the one refused. The outer call then gives its place back.
    assertEquals(
      await run(
        `await erp.call('a');
         let outer = 'allowed';
         try { erp.call({ toJSON() { erp.call('inner'); return {}; } }); }
         catch (error) { outer = error.code; }
         const last = await erp.call('b');
         return [outer, last.args[0]];`,
      ),
      ["OPERATION_LIMIT", "b"],
    );
  });

  Deno.test(`${isolation}: an error of the sandbox raised while a value is serialized is the failure itself`, async () => {
    // The call a toJSON makes over the budget is refused: that refusal, not a
    // complaint about the value, is what ends the run.
    const limit = await codeOf(
      run(
        `await erp.call('a'); await erp.call('b');
         return { toJSON() { erp.call('one too many'); return 1; } };`,
      ),
    );
    assertEquals(limit.code, "OPERATION_LIMIT");
    // What the program itself threw is not quoted: the value is refused, with
    // the same text whatever the program wrote.
    const result = await codeOf(
      run("return { toJSON() { throw new Error('text the program wrote'); } };"),
    );
    assertEquals(
      [result.code, result.detail],
      ["RESULT_INVALID", "The program must return JSON within 131072 characters"],
    );
    const argument = await run(
      `try { erp.call({ toJSON() { throw new Error('text the program wrote'); } }); return 'made'; }
       catch (error) { return [error.code, error.message.includes('text the program wrote')]; }`,
    );
    assertEquals(argument, ["ARGUMENT_INVALID", false]);
  });

  Deno.test(`${isolation}: call counts are the surface's budgets, not limits of the sandbox`, async () => {
    // A host that passes Compose's own two counts here is told, not ignored.
    for (const name of ["providerCalls", "boardOperations", "calls"]) {
      const refusal = await assertRejects(
        () => run("return 1;", echo, { limits: { [name]: 1 } as never }),
        RangeError,
      );
      assert(refusal.message.includes(name), refusal.message);
    }
    // The texts a host's agent reads name no tool or feature of another host.
    const limit = await codeOf(
      run("await erp.panel('a'); await erp.panel('b'); return 1;"),
    );
    assertEquals(
      [limit.code, limit.detail, limit.recovery],
      [
        "OPERATION_LIMIT",
        "A program can make at most 1 board calls (panel)",
        "Make fewer calls per run, or split the work into several runs",
      ],
    );
    const time = await codeOf(run("for (;;) {}", echo, { limits: { cpuMs: 50 } }));
    assertEquals(
      [time.code, time.recovery],
      ["TIME_LIMIT", "Do less work per run, or split it into several runs"],
    );
    const wall = await codeOf(
      run("return await erp.call('slow');", () => new Promise(() => {}), {
        limits: { wallMs: 100 },
      }),
    );
    assertEquals([wall.code, wall.recovery], ["TIME_LIMIT", "Split the work into several runs"]);
  });

  Deno.test(`${isolation}: a host value that is not JSON fails the operation the same way`, async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assertEquals(
      await run(
        "try { await erp.call('x'); return 'returned'; } catch (error) { return [error.code, error.context]; }",
        () => Promise.resolve(cyclic),
      ),
      ["OPERATION_FAILED", { operation: "call" }],
    );
  });

  Deno.test(`${isolation}: Compose's own object keeps its members, their order and its texts`, async () => {
    const compose = (code: string, options: SnippetProgramOptions = {}) =>
      runProgram(code, { n: 21 }, echo, undefined, { isolation, ...options });
    assertEquals(
      await compose("return [Object.keys(api), Object.isFrozen(api), api.params];"),
      [["params", "listSnippets", "runSnippet", "panel", "sync"], true, { n: 21 }],
    );
    const provider = await codeOf(
      compose("await api.listSnippets('p'); await api.runSnippet('p', 'a', {}); return 1;", {
        limits: { providerCalls: 1 },
      }),
    );
    assertEquals(
      [provider.detail, provider.context],
      ["A program can make at most 1 provider calls (listSnippets and runSnippet)", {
        budget: "provider",
        limit: 1,
      }],
    );
    // The one text that changed with the declared surface: it said "board operations".
    const board = await codeOf(
      compose("await api.panel('a'); await api.sync({}); return 1;", {
        limits: { boardOperations: 1 },
      }),
    );
    assertEquals(
      [board.detail, board.context],
      ["A program can make at most 1 board calls (panel and sync)", { budget: "board", limit: 1 }],
    );
    const unawaited = await codeOf(compose("api.runSnippet('p', 'a', {}); return 1;"));
    assertEquals(
      [unawaited.detail, unawaited.recovery],
      [
        "The program finished with 1 api call it did not wait for. They were not sent",
        "Put await before every api call, or pass them to Promise.all; use Promise.allSettled when one of them may fail",
      ],
    );
  });
}

Deno.test("the driver refuses a surface it was handed unvalidated", async () => {
  const quickjs = await newEngine();
  let calls = 0;
  const drive = (surface: EncodedSurface) =>
    runVm({
      quickjs,
      code: "for (let i = 0; i < 40; i++) await x.call(i); return 1;",
      surface,
      limits: SANDBOX_RESOURCE_LIMITS,
      call: () => Promise.resolve(String(++calls)),
      isCancelled: () => false,
    });
  // A budget that is not listed must not mean "no limit".
  await assertRejects(
    () => drive({ namespace: "x", operations: { call: { budget: "calls" } }, budgets: {} }),
    RangeError,
  );
  // A namespace goes into the program's source: it must be a name and nothing more.
  await assertRejects(
    () =>
      drive({
        namespace: "x){ globalThis.injected = 1 }); (function(y",
        operations: {},
        budgets: {},
      }),
    RangeError,
  );
  assertEquals(calls, 0);
});
