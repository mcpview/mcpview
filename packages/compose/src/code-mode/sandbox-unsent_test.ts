import { assert, assertEquals, assertRejects, assertStrictEquals } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import {
  runSandboxProgram,
  type SandboxInvoke,
  type SandboxIsolation,
  type SandboxOptions,
  type SandboxUnsentCall,
} from "./sandbox.ts";
import { SandboxHostError, SandboxResultReference, type SandboxSurface } from "./surface.ts";

/**
 * A host with reads and writes behind one awaited operation, and a `show`
 * operation that starts when called. The rule under test: once the program
 * has finished, nothing more of it is sent, and the host is told what was not.
 */
const surface: SandboxSurface = {
  namespace: "erp",
  operations: {
    call: { budget: "calls" },
    show: { budget: "board", start: "on-call", resultArguments: "reference" },
  },
  budgets: { calls: 8, board: 8 },
};

function recorder(): { sent: string[]; invoke: SandboxInvoke } {
  const sent: string[] = [];
  return {
    sent,
    invoke: (operation, args) => {
      sent.push(`${operation}:${typeof args[0] === "string" ? args[0] : "result"}`);
      return Promise.resolve(operation === "call" ? { name: args[0] } : null);
    },
  };
}

async function failure(promise: Promise<unknown>): Promise<CodeModeError> {
  return await assertRejects(() => promise, CodeModeError);
}

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (
    code: string,
    invoke: SandboxInvoke,
    options: SandboxOptions = {},
    declared: SandboxSurface = surface,
  ) => runSandboxProgram(code, declared, invoke, undefined, { isolation, ...options });

  Deno.test(`${isolation}: a call the program started but did not wait for is never sent`, async () => {
    const { sent, invoke } = recorder();
    const error = await failure(run("erp.call('write').then(() => {}); return 'ok';", invoke));
    assertEquals([error.code, error.context], ["UNAWAITED_OPERATION", { count: 1 }]);
    assertEquals(
      [error.detail, error.recovery],
      [
        "The program finished with 1 erp call it did not wait for. They were not sent",
        "Put await before every erp call, or pass them to Promise.all; use Promise.allSettled when one of them may fail",
      ],
    );
    assertEquals(sent, []);
  });

  Deno.test(`${isolation}: the loser of a race is not sent either`, async () => {
    // Host calls run one at a time: when the first settles the race, the second
    // is still waiting for its turn.
    const { sent, invoke } = recorder();
    const error = await failure(
      run("return await Promise.race([erp.call('first'), erp.call('second')]);", invoke),
    );
    assertEquals(error.code, "UNAWAITED_OPERATION");
    assertEquals(sent, ["call:first"]);
  });

  Deno.test(`${isolation}: the host is told which calls were not sent, and decides`, async () => {
    const { sent, invoke } = recorder();
    const told: SandboxUnsentCall[][] = [];
    // Started but not sent, and never started, mixed: told in the order the program made them.
    const code = `const read = await erp.call('awaited');
      erp.call('started').then(() => {});
      erp.call('never started', { n: 1 });
      erp.call('started too').catch(() => {});
      return read.name;`;
    assertEquals(
      await run(code, invoke, { onUnsentCalls: (calls) => void told.push([...calls]) }),
      "awaited",
    );
    assertEquals(told, [[
      { operation: "call", args: ["started"] },
      { operation: "call", args: ["never started", { n: 1 }] },
      { operation: "call", args: ["started too"] },
    ]]);
    assertEquals(sent, ["call:awaited"]);
  });

  Deno.test(`${isolation}: a host that refuses the unsent calls fails the run with its own error`, async () => {
    const { sent, invoke } = recorder();
    const refusal = new SandboxHostError("WRITE_NOT_SENT", "write was not sent", "Await it");
    const thrown = await assertRejects(() =>
      run("erp.call('write').then(() => {}); return 'ok';", invoke, {
        onUnsentCalls: () => {
          throw refusal;
        },
      })
    );
    assertStrictEquals(thrown, refusal);
    assertEquals(sent, []);
  });

  Deno.test(`${isolation}: a host that decides asynchronously is waited for`, async () => {
    const { sent, invoke } = recorder();
    const refusal = new Error("the journal says this write matters");
    // Settles after a delay, as a host that looks something up would.
    const later = <T>(settle: () => T) =>
      new Promise<T>((resolve, reject) =>
        setTimeout(() => {
          try {
            resolve(settle());
          } catch (error) {
            reject(error);
          }
        }, 20)
      );
    const code = "erp.call('write').then(() => {}); return 'ok';";
    assertEquals(await run(code, invoke, { onUnsentCalls: () => later(() => undefined) }), "ok");
    const thrown = await assertRejects(() =>
      run(code, invoke, {
        onUnsentCalls: () =>
          later(() => {
            throw refusal;
          }),
      })
    );
    assertStrictEquals(thrown, refusal);
    assertEquals(sent, []);
  });

  Deno.test(`${isolation}: a host that never decides is ended by the wall limit or the caller, like any call`, async () => {
    const { invoke } = recorder();
    const code = "erp.call('write').then(() => {}); return 'ok';";
    const never = () => new Promise<void>(() => {});
    const timed = await failure(
      run(code, invoke, { onUnsentCalls: never, limits: { wallMs: 200 } }),
    );
    assertEquals([timed.code, timed.context.limit], ["TIME_LIMIT", "wall"]);
    const controller = new AbortController();
    const reason = new Error("the caller gave up");
    setTimeout(() => controller.abort(reason), 50);
    const thrown = await assertRejects(() =>
      runSandboxProgram(code, surface, invoke, controller.signal, {
        isolation,
        onUnsentCalls: never,
      })
    );
    assertStrictEquals(thrown, reason);
  });

  Deno.test(`${isolation}: the host is not asked when the program waited for everything`, async () => {
    const { sent, invoke } = recorder();
    let asked = 0;
    assertEquals(
      await run(
        "const [a, b] = await Promise.all([erp.call('a'), erp.call('b')]); return [a.name, b.name];",
        invoke,
        { onUnsentCalls: () => void asked++ },
      ),
      ["a", "b"],
    );
    assertEquals([sent, asked], [["call:a", "call:b"], 0]);
  });

  Deno.test(`${isolation}: an operation that starts when called is still delivered, in order, around a dropped call`, async () => {
    const { sent, invoke } = recorder();
    const told: SandboxUnsentCall[][] = [];
    const code = `const doc = await erp.call('read');
      erp.show(doc, 'first');
      erp.call('write').then(() => {});
      erp.show(doc, 'last');
      return 1;`;
    assertEquals(
      await run(code, invoke, { onUnsentCalls: (calls) => void told.push([...calls]) }),
      1,
    );
    assertEquals(sent, ["call:read", "show:result", "show:result"]);
    assertEquals(told, [[{ operation: "call", args: ["write"] }]]);
  });

  Deno.test(`${isolation}: none of the program's code runs after it finished`, async () => {
    const { sent, invoke } = recorder();
    // The handler would make another call that starts when called, which would be delivered.
    const code = `const doc = await erp.call('read');
      erp.show(doc, 'shown').then(() => erp.show(doc, 'from a late handler'));
      return 1;`;
    assertEquals(await run(code, invoke), 1);
    assertEquals(sent, ["call:read", "show:result"]);
  });

  Deno.test(`${isolation}: a program that throws reports its own error, sends nothing more and the host is not asked`, async () => {
    const { sent, invoke } = recorder();
    let asked = 0;
    const error = await failure(
      run("erp.call('write').then(() => {}); throw new Error('gave up');", invoke, {
        onUnsentCalls: () => void asked++,
      }),
    );
    assertEquals(error.code, "GUEST_ERROR");
    assert(error.message.includes("gave up"), error.message);
    assertEquals([sent, asked], [[], 0]);
  });

  Deno.test(`${isolation}: a late failure of an operation that starts when called still ends the run`, async () => {
    const refused = new SandboxHostError("NOT_SHOWABLE", "cannot show that", "Show a result");
    const sent: string[] = [];
    const thrown = await assertRejects(() =>
      run(
        "const doc = await erp.call('read'); erp.show(doc); erp.call('write').then(() => {}); return 1;",
        (operation, args) => {
          sent.push(`${operation}:${typeof args[0] === "string" ? args[0] : "result"}`);
          return operation === "show" ? Promise.reject(refused) : Promise.resolve({ ok: true });
        },
      )
    );
    assertStrictEquals(thrown, refused);
    assertEquals(sent, ["call:read", "show:result"]);
  });

  Deno.test(`${isolation}: unsent calls are judged before an invalid return value`, async () => {
    const { invoke } = recorder();
    const code = "erp.call('write').then(() => {}); return () => 1;";
    assertEquals((await failure(run(code, invoke))).code, "UNAWAITED_OPERATION");
    // A host that lets the unsent calls pass still gets the program's own failure.
    assertEquals(
      (await failure(run(code, invoke, { onUnsentCalls: () => {} }))).code,
      "RESULT_INVALID",
    );
  });

  Deno.test(`${isolation}: a call that was never started is judged the same way`, async () => {
    const { sent, invoke } = recorder();
    const told: SandboxUnsentCall[][] = [];
    assertEquals(
      await run("erp.call('stray read'); return 7;", invoke, {
        onUnsentCalls: (calls) => void told.push([...calls]),
      }),
      7,
    );
    assertEquals(told, [[{ operation: "call", args: ["stray read"] }]]);
    assertEquals(sent, []);
    // Without the host's say, it is the failure it always was.
    assertEquals(
      (await failure(run("erp.call('stray read'); return 7;", invoke))).code,
      "UNAWAITED_OPERATION",
    );
  });

  Deno.test(`${isolation}: while the program is still running, a started call it does not wait for is sent in its turn`, async () => {
    // The race is over at once, but the program goes on: the loser reaches the
    // host before the call the program makes next.
    const { sent, invoke } = recorder();
    assertEquals(
      await run(
        `const first = await Promise.race([erp.call('loser'), Promise.resolve('first')]);
         await erp.call('next');
         return first;`,
        invoke,
      ),
      "first",
    );
    assertEquals(sent, ["call:loser", "call:next"]);
  });

  Deno.test(`${isolation}: a call the program makes while its result is serialized is not sent`, async () => {
    const { sent, invoke } = recorder();
    const error = await failure(
      run(
        "return { toJSON() { erp.call('late write').then(() => {}); return { ok: true }; } };",
        invoke,
      ),
    );
    assertEquals([error.code, error.context], ["UNAWAITED_OPERATION", { count: 1 }]);
    assertEquals(sent, []);
  });

  Deno.test(`${isolation}: an unsent call shows its arguments as the host would have received them`, async () => {
    const referencing: SandboxSurface = {
      namespace: "erp",
      operations: {
        call: { budget: "calls" },
        keep: { budget: "calls", resultArguments: "reference" },
      },
      budgets: { calls: 8 },
    };
    const told: SandboxUnsentCall[][] = [];
    await run(
      "const doc = await erp.call('read'); erp.keep(doc, 'label'); return 1;",
      recorder().invoke,
      { onUnsentCalls: (calls) => void told.push([...calls]) },
      referencing,
    );
    assertEquals(told.length, 1);
    const [{ operation, args }] = told[0];
    assertEquals(operation, "keep");
    assert(args[0] instanceof SandboxResultReference, "the host got a copy of the result");
    assertEquals(args[1], "label");
  });
}

Deno.test("an onUnsentCalls option that is not a function is refused before anything runs", async () => {
  const { sent, invoke } = recorder();
  await assertRejects(
    () =>
      runSandboxProgram("return 1;", surface, invoke, undefined, { onUnsentCalls: true as never }),
    RangeError,
  );
  assertEquals(sent, []);
});
