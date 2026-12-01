import { assert, assertEquals, assertRejects, assertStrictEquals } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import {
  resolveSandboxResourceLimits,
  runSandboxProgram,
  type SandboxInvoke,
  type SandboxIsolation,
  type SandboxOptions,
} from "./sandbox.ts";
import { runInWorker } from "./worker-host.ts";
import { SANDBOX_RESOURCE_LIMITS } from "./sandbox-core.ts";
import {
  resolveSandboxSurface,
  SandboxHostError,
  SandboxResultReference,
  type SandboxSurface,
} from "./surface.ts";

/**
 * What a hostile program can do to the sandbox's own code. The sandbox builds
 * its surface, its errors and its results inside the program's realm: none of
 * that may go through an object the program can change, and none of the
 * program's code may run once it has finished.
 */
const surface: SandboxSurface = {
  namespace: "erp",
  operations: {
    call: { budget: "calls" },
    show: { budget: "board", start: "on-call", resultArguments: "reference" },
  },
  budgets: { calls: 8, board: 8 },
  returnedResult: "reference",
};

type Host = (operation: string, args: unknown[], sent: string[]) => unknown;

function recorder(host: Host = () => null): { sent: string[]; invoke: SandboxInvoke } {
  const sent: string[] = [];
  return {
    sent,
    invoke: (operation, args) => {
      const first = args[0];
      sent.push(
        `${operation}:${
          typeof first === "string"
            ? first
            : first instanceof SandboxResultReference
            ? "result"
            : "value"
        }`,
      );
      try {
        return Promise.resolve(host(operation, args, sent));
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}

async function failure(promise: Promise<unknown>): Promise<CodeModeError> {
  return await assertRejects(() => promise, CodeModeError);
}

/** `depth` arrays, one inside the other, around a 1. */
const nested = (depth: number) => `let x = 1; for (let i = 0; i < ${depth}; i++) x = [x];`;

Deno.test("a limit given as undefined is a limit that was not given", () => {
  assertEquals(
    resolveSandboxResourceLimits({ wallMs: undefined, cpuMs: 50 }),
    { ...SANDBOX_RESOURCE_LIMITS, cpuMs: 50 },
  );
});

Deno.test("a budget may carry any plain name but __proto__, and the refusal says so", () => {
  const declared = (budget: string): SandboxSurface => ({
    namespace: "erp",
    operations: { call: { budget } },
    budgets: { [budget]: 1 },
  });
  // A budget is a key of a table, never a member of the object a program gets.
  assertEquals(resolveSandboxSurface(declared("then")).budgets, { then: 1 });
  const refused = JSON.parse('{"namespace":"erp","operations":{},"budgets":{"__proto__":1}}');
  try {
    resolveSandboxSurface(refused);
    throw new Error("the surface was accepted");
  } catch (error) {
    assert(error instanceof RangeError);
    assertEquals(
      error.message,
      "Sandbox budget __proto__ must be a plain name other than __proto__.",
    );
  }
});

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (
    code: string,
    invoke: SandboxInvoke,
    options: SandboxOptions = {},
    declared: SandboxSurface = surface,
  ) => runSandboxProgram(code, declared, invoke, undefined, { isolation, ...options });

  Deno.test(`${isolation}: a getter left on Object.prototype does not run once the program has finished`, async () => {
    // Resolving a promise with an object reads its `then`: a finished program
    // must not be handed the result of a call it did not wait for.
    const { sent, invoke } = recorder((_operation, _args, sent) => ({ secret: sent.length }));
    const value = await run(
      `let count = 0;
       Object.defineProperty(Object.prototype, "then", {
         get() { if (count++ < 3) erp.show("late " + this.secret); return undefined; },
       });
       erp.show("initial");
       return "returned";`,
      invoke,
    );
    assertEquals([value, sent], ["returned", ["show:initial"]]);
  });

  Deno.test(`${isolation}: a callback attached to an on-call operation does not run once the program has finished`, async () => {
    const { sent, invoke } = recorder();
    const value = await run(
      `erp.show("first").then(() => erp.show("late"));
       return "returned";`,
      invoke,
    );
    assertEquals([value, sent], ["returned", ["show:first"]]);
  });

  Deno.test(`${isolation}: a result is frozen in depth whatever the program put on Array.prototype`, async () => {
    const { invoke } = recorder(() => ({
      first: { a: 1 },
      second: { amount: 10 },
      third: [{ b: 2 }],
    }));
    const value = await run(
      `Object.defineProperty(Array.prototype, "1", { value: null, writable: false, configurable: true });
       const doc = await erp.call("read");
       delete Array.prototype[1];
       try { doc.second.amount = 999999; } catch {}
       return [
         Object.isFrozen(doc), Object.isFrozen(doc.first), Object.isFrozen(doc.second),
         Object.isFrozen(doc.third), Object.isFrozen(doc.third[0]), doc.second.amount,
       ];`,
      invoke,
    );
    assertEquals(value, [true, true, true, true, true, 10]);
  });

  Deno.test(`${isolation}: receiving a result runs none of the program's setters`, async () => {
    const { sent, invoke } = recorder(() => ({ a: 1, b: 2, c: [1, 2, 3] }));
    // The setters count only while the result arrives. The engine's own
    // JSON.stringify trips an index setter when the program makes the call:
    // that is the program's code, at the place where the program is running.
    const value = await run(
      `let armed = false, hits = 0;
       for (const key of ["0", "1", "2"]) {
         Object.defineProperty(Array.prototype, key, { set() { if (armed) hits++; }, configurable: true });
       }
       Object.defineProperty(Object.prototype, "a", { set() { if (armed) hits++; }, configurable: true });
       const arriving = erp.call("read").then((result) => { armed = false; return result; });
       armed = true;
       const result = await arriving;
       return [hits, result.a, result.c.length];`,
      invoke,
    );
    assertEquals([value, sent], [[0, 1, 3], ["call:read"]]);
  });

  Deno.test(`${isolation}: a program cannot make a completed irreversible call look failed`, async () => {
    const { sent, invoke } = recorder(() => ({ a: 1, b: 2 }));
    const value = await run(
      `Object.defineProperty(Array.prototype, "1", { set() { throw new Error("boom"); } });
       const receipt = await erp.call("write");
       return [receipt.a, receipt.b];`,
      invoke,
      { irreversible: () => true },
    );
    assertEquals([value, sent], [[1, 2], ["call:write"]]);
  });

  Deno.test(`${isolation}: errors are built whatever the program put on Object.prototype`, async () => {
    const hostError = new SandboxHostError("NOPE", "The host said no", "Ask again later");
    const { invoke } = recorder((_operation, args) => {
      if (args[0] === "fail") throw hostError;
      return null;
    });
    // A descriptor inherits `get`, `set`, `writable`… from Object.prototype
    // unless it is built without a prototype.
    const pollution = `
      Object.prototype.get = () => "forged";
      Object.prototype.set = () => {};
      Object.prototype.writable = true;
      Object.prototype.configurable = true;
      Object.prototype.enumerable = true;
      Object.prototype.value = "forged";`;
    assertEquals(
      await run(
        `${pollution}
         try { await erp.call("fail"); } catch (e) { return [e.name, e.code, e.message, e.recovery]; }`,
        invoke,
      ),
      ["CodeModeError", "NOPE", "The host said no", "Ask again later"],
    );
    assertEquals(
      await run(
        `${pollution}
         try { erp.call(1n); } catch (e) { return [e.name, e.code]; }`,
        invoke,
      ),
      ["CodeModeError", "ARGUMENT_INVALID"],
    );
  });

  Deno.test(`${isolation}: an error the program was handed shows no mark it could remove`, async () => {
    const hostError = new SandboxHostError("NOPE", "The host said no", "Ask again later");
    const { invoke } = recorder(() => {
      throw hostError;
    });
    // The sandbox recognises its own error objects without writing on them.
    assertEquals(
      await run(
        `try { await erp.call("fail"); } catch (e) {
           return [Object.keys(e).sort(), Object.getOwnPropertyNames(e).sort()];
         }`,
        invoke,
      ),
      [["code", "context", "recovery"], [
        "code",
        "context",
        "message",
        "name",
        "recovery",
        "stack",
      ]],
    );
    // Whatever the program does to the object, letting it out is the host's own failure.
    const thrown = await assertRejects(() =>
      run(
        `Object.prototype.writable = true; Object.prototype.configurable = true;
         try { await erp.call("fail"); } catch (e) {
           for (const key of Object.getOwnPropertyNames(e)) { try { delete e[key]; } catch {} }
           throw e;
         }`,
        invoke,
      )
    );
    assertStrictEquals(thrown, hostError);
  });

  Deno.test(`${isolation}: a sandbox error the program lets out is the same in both isolations`, async () => {
    class Detailed extends CodeModeError {}
    const { invoke } = recorder(() => {
      throw new Detailed("PROVIDER_ERROR", "No such thing", "Check the name", {
        context: { name: "x" },
      });
    });
    // An error crosses by its fields: its code, its words and its context.
    // Let out by the program, or ending the run from an on-call operation.
    for (const code of [`await erp.call("x");`, `erp.show("x"); return 1;`]) {
      const error = await failure(run(code, invoke));
      assertEquals(
        [
          error.code,
          error.detail,
          error.recovery,
          error.context,
          error.constructor === CodeModeError,
        ],
        ["PROVIDER_ERROR", "No such thing", "Check the name", { name: "x" }, true],
        code,
      );
    }
    // A code the sandbox does not know is no sandbox error: it does not cross.
    const unknown = recorder(() => {
      throw new CodeModeError("NOT_A_CODE" as never, "Private words", "None");
    });
    for (const code of [`await erp.call("x");`, `erp.show("x"); return 1;`]) {
      const error = await failure(run(code, unknown.invoke));
      assertEquals(
        [error.code, error.detail.includes("Private")],
        ["OPERATION_FAILED", false],
        code,
      );
    }
  });

  Deno.test(`${isolation}: a program at its memory limit ends with that limit, whatever it asks next`, async () => {
    const fill = `const kept = [];
      for (const size of [1048576, 65536, 4096, 512, 64, 8]) {
        try { for (;;) kept.push(new ArrayBuffer(size)); } catch {}
      }`;
    const limits = { cpuMs: 2_000, wallMs: 8_000 };
    const { invoke } = recorder(() => ({ ok: true }));
    for (
      const then of [
        // Refused calls: the sandbox has to build an error object for each.
        `for (let i = 0; i < 200; i++) { try { erp.call(1n); } catch {} } return "done";`,
        // Calls that fail on the host: the same, through a promise.
        `for (let i = 0; i < 200; i++) { try { await erp.call("fail"); } catch {} } return "done";`,
        // Calls that succeed: the result has to be decoded.
        `for (let i = 0; i < 8; i++) { try { await erp.call("read"); } catch {} } return "done";`,
        `for (let i = 0; i < 8; i++) { try { erp.show("x"); } catch {} } return "done";`,
      ]
    ) {
      const host = then.includes("fail")
        ? recorder(() => {
          throw new SandboxHostError("NOPE", "x".repeat(4_000), "Ask again later");
        }).invoke
        : invoke;
      const outcome = await run(`${fill}\n${then}`, host, { limits }).then(
        (value) => value,
        (error) => error,
      );
      // Never a hang, never a sandbox failure. The program reaches its own
      // limit, or finishes; a call it could not start for lack of room was
      // not sent, and is reported as any call that was not sent.
      if (outcome instanceof CodeModeError && outcome.code === "UNAWAITED_OPERATION") {
        assert(then.includes("await"), then);
      } else if (outcome instanceof CodeModeError) {
        assertEquals([outcome.code, outcome.context.limit], ["RESOURCE_LIMIT", "memory"], then);
      } else assertEquals(outcome, "done", then);
    }
  });

  Deno.test(`${isolation}: an answer the program has no room left for ends in its memory limit`, async () => {
    // The call is made while there is room, then the program fills its
    // memory before the host answers and gives a little back: enough to wait
    // and to be told of a failure, not enough for a text of tens of
    // thousands of characters.
    const fillThenWait = (operation: string) =>
      `let reserve = new ArrayBuffer(16384);
       const answer = erp.call("${operation}").then((value) => "got " + typeof value, (e) => "caught " + e.code);
       const kept = [];
       for (const size of [1048576, 65536, 4096]) {
         try { for (;;) kept.push(new ArrayBuffer(size)); } catch {}
       }
       reserve = null;
       return await answer;`;
    const { invoke } = recorder((_operation, args) => {
      if (args[0] === "fail") {
        throw new SandboxHostError("NOPE", "x".repeat(40_000), "Ask again later");
      }
      return { text: "y".repeat(60_000) };
    });
    const limits = { cpuMs: 2_000, wallMs: 8_000 };
    // No room for the result: the call fails with the limit, which fits.
    assertEquals(await run(fillThenWait("read"), invoke, { limits }), "caught RESOURCE_LIMIT");
    // No room for the host's own words: the run ends with the limit.
    const error = await failure(run(fillThenWait("fail"), invoke, { limits }));
    assertEquals([error.code, error.context.limit], ["RESOURCE_LIMIT", "memory"]);
  });

  Deno.test(`${isolation}: errors the program drops do not stay in its memory`, async () => {
    // Each refused call builds an error. A program that drops them must be
    // able to make as many as its time allows.
    const { invoke } = recorder();
    const value = await run(
      `let refused = 0;
       for (let i = 0; i < 20000; i++) { try { erp.call(1n); } catch { refused++; } }
       return refused;`,
      invoke,
      { limits: { memoryBytes: 512 * 1024, cpuMs: 10_000, wallMs: 20_000 } },
    );
    assertEquals(value, 20000);
  });

  Deno.test(`${isolation}: values cross however deep they nest, the same in both isolations`, async () => {
    const depth = 4_000;
    let deep: unknown = 1;
    for (let i = 0; i < depth; i++) deep = [deep];
    const depthOf = (value: unknown): number => {
      let levels = 0;
      for (let at = value; Array.isArray(at); at = at[0]) levels++;
      return levels;
    };
    const received: number[] = [];
    const invoke: SandboxInvoke = (_operation, args) => {
      received.push(depthOf(args[0]));
      return Promise.resolve(deep);
    };
    // Returned by the program.
    assertEquals(depthOf(await run(`${nested(depth)} return x;`, invoke)), depth);
    // Passed to the host, and handed back by it.
    assertEquals(
      await run(
        `${nested(depth)} let back = await erp.call(x), levels = 0;
         while (Array.isArray(back)) { back = back[0]; levels++; }
         return levels;`,
        invoke,
      ),
      depth,
    );
    assertEquals(received, [depth]);
    // Left unsent, and reported to the host.
    const told: number[] = [];
    assertEquals(
      await run(`${nested(depth)} erp.call(x); return "ok";`, invoke, {
        onUnsentCalls: (calls) => {
          told.push(...calls.map(({ args }) => depthOf(args[0])));
        },
      }),
      "ok",
    );
    assertEquals(told, [depth]);
    // Declared by the host as a constant.
    assertEquals(
      await run(
        `let at = erp.deep, levels = 0;
         while (Array.isArray(at)) { at = at[0]; levels++; }
         return levels;`,
        invoke,
        {},
        { ...surface, constants: { deep } },
      ),
      depth,
    );
  });

  Deno.test(`${isolation}: what the host returned decides whether it is a result, not how it was written`, async () => {
    // A value whose JSON is an object is a result the program can designate,
    // even when the host built it from something else.
    const { sent, invoke } = recorder((operation) =>
      operation === "call" ? Object.assign(() => {}, { toJSON: () => ({ id: 42 }) }) : null
    );
    const value = await run(
      `const doc = await erp.call("get");
       erp.show(doc);
       return [Object.isFrozen(doc), doc.id];`,
      invoke,
    );
    assertEquals([value, sent], [[true, 42], ["call:get", "show:result"]]);
  });

  Deno.test(`${isolation}: a limit or a host error met while the value is read is the failure, before any unsent call`, async () => {
    const hostError = new SandboxHostError("NOPE", "The host said no", "Ask again later");
    const { invoke } = recorder((_operation, args) => {
      if (args[0] === "fail") throw hostError;
      return null;
    });
    let asked = 0;
    const onUnsentCalls = () => {
      asked++;
    };
    // The host's own error, let out through the returned value.
    const letOut = `let kept; try { await erp.call("fail"); } catch (e) { kept = e; }
       erp.call("unsent");
       return { toJSON() { throw kept; } };`;
    assertStrictEquals(await assertRejects(() => run(letOut, invoke)), hostError);
    assertStrictEquals(
      await assertRejects(() => run(letOut, invoke, { onUnsentCalls })),
      hostError,
    );
    // The engine's stack limit.
    const overflow = `erp.call("unsent"); const o = { toJSON() { return o.toJSON(); } }; return o;`;
    assertEquals((await failure(run(overflow, invoke))).code, "RESOURCE_LIMIT");
    assertEquals((await failure(run(overflow, invoke, { onUnsentCalls }))).code, "RESOURCE_LIMIT");
    // The program did not finish normally: the host is not asked about its calls.
    assertEquals(asked, 0);
  });

  Deno.test(`${isolation}: an on-call operation made while the thrown value is read is still delivered`, async () => {
    const { sent, invoke } = recorder();
    const error = await failure(
      run(
        `erp.show("before");
         throw { get message() { erp.show("while read"); return "boom"; } };`,
        invoke,
      ),
    );
    assertEquals([error.code, sent], ["GUEST_ERROR", ["show:before", "show:while read"]]);
  });

  Deno.test(`${isolation}: an irreversible call that arrives after the wall limit is not sent`, async () => {
    // The host's own work held the event loop past the limit: the timer could
    // not fire, and stopping the clock for the call must not hide that.
    const { sent, invoke } = recorder((_operation, args) => {
      if (args[0] === "first") {
        const until = performance.now() + 650;
        queueMicrotask(() => {
          while (performance.now() < until) { /* the host is busy */ }
        });
      }
      return null;
    });
    const error = await failure(
      run(`await erp.call("first"); await erp.call("write"); return "written";`, invoke, {
        limits: { wallMs: 500 },
        irreversible: (_operation, args) => args[0] === "write",
      }),
    );
    assertEquals([error.code, error.context.limit, sent], ["TIME_LIMIT", "wall", ["call:first"]]);
  });

  Deno.test(`${isolation}: the time the host takes to say a call is irreversible counts against the wall limit`, async () => {
    const { sent, invoke } = recorder();
    const error = await failure(
      run(`await erp.call("write"); return "written";`, invoke, {
        limits: { wallMs: 400 },
        irreversible: () => {
          const until = performance.now() + 550;
          while (performance.now() < until) { /* a slow predicate */ }
          return true;
        },
      }),
    );
    assertEquals([error.code, error.context.limit, sent], ["TIME_LIMIT", "wall", []]);
  });

  Deno.test(`${isolation}: a stack overflow or memory limit inside a thrown error getter is RESOURCE_LIMIT`, async () => {
    const { invoke } = recorder();
    const stack = await failure(
      run(`throw { name: "Error", get message() { const f = () => f(); return f(); } };`, invoke),
    );
    assertEquals([stack.code, stack.context.limit], ["RESOURCE_LIMIT", "stack"]);
    const mem = await failure(
      run(
        `throw { name: "Error", get message() { const a = []; for (;;) a.push(new ArrayBuffer(65536)); } };`,
        invoke,
        { limits: { memoryBytes: 256 * 1024 } },
      ),
    );
    assertEquals([mem.code, mem.context.limit], ["RESOURCE_LIMIT", "memory"]);
  });

  Deno.test(`${isolation}: rethrowing a large non-ASCII host error at the memory limit never turns into SANDBOX_FAILED`, async () => {
    const { invoke } = recorder(() => {
      throw new CodeModeError("PROVIDER_ERROR", "\u6f22".repeat(12_000), "retry");
    });
    const error = await failure(
      run(
        `let err;
         try { await erp.call("x"); } catch (e) { err = e; }
         globalThis.kept = [];
         for (const size of [4096, 512, 64]) {
           try { for (;;) globalThis.kept.push(new ArrayBuffer(size)); } catch {}
         }
         throw err;`,
        invoke,
        { limits: { memoryBytes: 128 * 1024 } },
      ),
    );
    assert(
      error.code === "RESOURCE_LIMIT" || error.code === "PROVIDER_ERROR",
      `unexpected code: ${error.code} (${error.message})`,
    );
  });

  Deno.test(`${isolation}: guest code cannot forge a sandbox error through error.constructor`, async () => {
    const { invoke } = recorder();
    const error = await failure(
      run(
        `let ctor;
         try { erp.call(1n); } catch (e) { ctor = e.constructor; }
         let direct = false, sub = false;
         try { new ctor({ code: "OPERATION_LIMIT", message: "fake", recovery: "r", context: {} }, "{}"); direct = true; } catch {}
         try { class Sub extends ctor {} new Sub({}, "{}"); sub = true; } catch {}
         if (direct || sub) return "forged";
         throw new TypeError("blocked");`,
        invoke,
      ),
    );
    assertEquals(error.code, "GUEST_ERROR");
    assert(error.detail.includes("blocked"), error.detail);
  });

  Deno.test(`${isolation}: overriding Promise.prototype.then does not hijack awaited operations`, async () => {
    const { sent, invoke } = recorder((_op, args) => {
      if (args[0] === "fail") throw new Error("nope");
      return { ok: args[0] };
    });
    const value = await run(
      `Object.defineProperty(Promise.prototype, "then", { value() { throw new Error("hijacked"); } });
       const a = await erp.call("one");
       let caught, fin = false;
       await new Promise((done) => {
         erp.call("fail").catch((e) => { caught = e.code; done(); });
       });
       await new Promise((done) => {
         erp.call("two").finally(() => { fin = true; done(); });
       });
       return [a.ok, caught, fin];`,
      invoke,
    );
    assertEquals([value, sent], [["one", "OPERATION_FAILED", true], [
      "call:one",
      "call:fail",
      "call:two",
    ]]);
  });

  Deno.test(`${isolation}: an on-call operation queued inside return toJSON is delivered even when toJSON rethrows a host error`, async () => {
    const boom = new SandboxHostError("NOPE", "Not allowed", "Ask again");
    const { sent, invoke } = recorder((_op, args) => {
      if (args[0] === "fail") throw boom;
      return null;
    });
    const error = await assertRejects(
      () =>
        run(
          `let hostErr;
           try { await erp.call("fail"); } catch (e) { hostErr = e; }
           return { toJSON() { erp.show("from-tojson"); throw hostErr; } };`,
          invoke,
        ),
      SandboxHostError,
    );
    assert(error === boom);
    assertEquals(sent, ["call:fail", "show:from-tojson"]);
  });
}

Deno.test("worker: the host is not asked about unsent calls once the run was aborted", async () => {
  const worker = new URL("../../tests/fixtures/late-unsent-worker.ts", import.meta.url);
  const caller = new AbortController();
  let asked = 0;
  const pending = runSandboxProgram(
    "return 1;",
    surface,
    () => Promise.resolve(null),
    caller.signal,
    {
      isolation: "worker",
      worker,
      onUnsentCalls: () => {
        asked++;
      },
    },
  );
  // The worker reports its unsent calls 60 ms after it started: abort before that.
  setTimeout(() => caller.abort(new Error("the caller gave up")), 20);
  const error = await assertRejects(() => pending, Error);
  assertEquals([error.message, asked], ["the caller gave up", 0]);
});

Deno.test("worker: a worker that reports twice is started once", async () => {
  let started = 0;
  const value = await runInWorker({
    code: "return 1;",
    surface: { namespace: "api", operations: {}, budgets: {} },
    limits: SANDBOX_RESOURCE_LIMITS,
    call: () => Promise.reject(new Error("unused")),
    worker: new URL("../../tests/fixtures/twice-ready-worker.ts", import.meta.url),
    started: () => {
      started++;
    },
    signal: new AbortController().signal,
  });
  // The fixture answers with the number of `run` messages it received, as JSON text.
  assertEquals([value, started], ["1", 1]);
});

Deno.test("worker: a run that ended leaves no wall timer behind, even with an irreversible call in flight", async () => {
  // A worker that says it is done while the host still works on a call: the
  // run is over, and nothing may fire later on its behalf.
  let release: (() => void) | undefined;
  let aborted: AbortSignal | undefined;
  const invoke: SandboxInvoke = (_operation, _args, signal) => {
    aborted = signal;
    return new Promise((resolve) => {
      release = () => resolve(null);
    });
  };
  const value = await runSandboxProgram("return 1;", surface, invoke, undefined, {
    isolation: "worker",
    worker: new URL("../../tests/fixtures/early-done-worker.ts", import.meta.url),
    limits: { wallMs: 2_000 },
    irreversible: () => true,
  });
  assertEquals(value, "early");
  release!();
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  assertEquals(aborted?.aborted, false);
});
