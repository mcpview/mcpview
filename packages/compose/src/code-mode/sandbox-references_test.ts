import { assert, assertEquals, assertRejects } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import { runSandboxProgram, type SandboxInvoke, type SandboxIsolation } from "./sandbox.ts";
import { SandboxResultReference, type SandboxSurface } from "./surface.ts";

/**
 * The shape an ERP server declares: `call` is awaited and copies its
 * arguments; `panel` and `sync` run as soon as they are called and designate
 * earlier results themselves.
 */
const surface: SandboxSurface = {
  namespace: "erp",
  operations: {
    call: { budget: "calls" },
    panel: { budget: "board", start: "on-call", resultArguments: "reference" },
    sync: { budget: "board", start: "on-call", resultArguments: "reference" },
  },
  budgets: { calls: 6, board: 6 },
};

/** What the host saw, in order: `operation(call id): arguments`. */
interface Seen {
  readonly operation: string;
  readonly call: number;
  readonly args: unknown[];
}

function recorder(
  answer: (operation: string, args: unknown[]) => unknown = (_operation, args) => ({
    doc: args[0],
  }),
): { seen: Seen[]; invoke: SandboxInvoke } {
  const seen: Seen[] = [];
  return {
    seen,
    invoke: (operation, args, _signal, _stopped, call) => {
      seen.push({ operation, call, args });
      try {
        return Promise.resolve(answer(operation, args));
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (code: string, invoke: SandboxInvoke, declared: SandboxSurface = surface) =>
    runSandboxProgram(code, declared, invoke, undefined, { isolation });

  Deno.test(`${isolation}: an on-call operation runs without await, in the order of the calls`, async () => {
    const { seen, invoke } = recorder();
    assertEquals(
      await run(
        "erp.panel('first'); await erp.call('read'); erp.panel('last'); return 1;",
        invoke,
      ),
      1,
    );
    assertEquals(seen.map((entry) => `${entry.operation}:${entry.args[0]}`), [
      "panel:first",
      "call:read",
      "panel:last",
    ]);
  });

  Deno.test(`${isolation}: an on-call operation returns a promise of the host result`, async () => {
    const { invoke } = recorder();
    assertEquals(await run("return await erp.panel('p');", invoke), { doc: "p" });
    assertEquals(await run("return typeof erp.panel('p').then;", invoke), "function");
  });

  Deno.test(`${isolation}: a failed on-call operation ends the program before any later call`, async () => {
    const refusal = new CodeModeError(
      "PANEL_INVALID",
      "No such result",
      "Pass a result of this run",
    );
    const { seen, invoke } = recorder((operation) => {
      if (operation === "panel") throw refusal;
      return null;
    });
    const error = await assertRejects(
      () => run("erp.panel('bad'); await erp.call('write'); return 1;", invoke),
      CodeModeError,
    );
    assertEquals(error.code, "PANEL_INVALID");
    assertEquals(seen.map((entry) => entry.operation), ["panel"]);
  });

  Deno.test(`${isolation}: the program cannot catch the failure of an on-call operation`, async () => {
    const { invoke } = recorder((operation) => {
      if (operation === "panel") throw new Error("upstream detail");
      return null;
    });
    for (
      const code of [
        "try { erp.panel('bad'); } catch { return 'caught'; } return 'continued';",
        "try { await erp.panel('bad'); } catch { return 'caught'; } return 'continued';",
        "erp.panel('bad').catch(() => {}); return 'continued';",
      ]
    ) {
      const error = await assertRejects(() => run(code, invoke), CodeModeError);
      assertEquals(error.code, "OPERATION_FAILED");
      assert(error.message.includes("erp.panel failed"), error.message);
      assert(!error.message.includes("upstream"), error.message);
    }
  });

  Deno.test(`${isolation}: a refusal at the call site of an on-call operation can still be caught`, async () => {
    const { seen, invoke } = recorder();
    assertEquals(
      await run(
        "try { erp.panel(10n); return 'sent'; } catch (error) { return error.code; }",
        invoke,
      ),
      "ARGUMENT_INVALID",
    );
    assertEquals(seen, []);
  });

  Deno.test(`${isolation}: an earlier result passed to a reference operation crosses as a reference`, async () => {
    const { seen, invoke } = recorder();
    await run(
      `const invoice = await erp.call('SINV-1');
       const order = await erp.call('SO-9');
       erp.panel(invoice, 'Invoice');
       erp.sync({ from: invoice, event: 'select', to: order, action: 'show' });
       await erp.call('note', invoice);
       return 1;`,
      invoke,
    );
    const [first, second, panel, sync, note] = seen;
    assertEquals(
      panel.args,
      [new SandboxResultReference(first.call), "Invoice"],
    );
    assertEquals(sync.args, [{
      from: new SandboxResultReference(first.call),
      event: "select",
      to: new SandboxResultReference(second.call),
      action: "show",
    }]);
    // The same object passed to an operation that copies its arguments is plain data.
    assertEquals(note.args, ["note", { doc: "SINV-1" }]);
    assert(panel.args[0] instanceof SandboxResultReference);
    assert(first.call !== second.call);
  });

  Deno.test(`${isolation}: only the result itself is a reference, never a copy of it`, async () => {
    const { seen, invoke } = recorder();
    await run(
      `const invoice = await erp.call('SINV-1');
       erp.panel({ ...invoice });
       erp.panel(JSON.parse(JSON.stringify(invoice)));
       erp.panel({ call: 0 });
       erp.panel(invoice.doc);
       return 1;`,
      invoke,
    );
    for (const entry of seen.slice(1)) {
      assert(!(entry.args[0] instanceof SandboxResultReference), JSON.stringify(entry.args));
    }
    assertEquals(seen.slice(1).map((entry) => entry.args[0]), [
      { doc: "SINV-1" },
      { doc: "SINV-1" },
      { call: 0 },
      "SINV-1",
    ]);
  });

  Deno.test(`${isolation}: a result that is not an object cannot be designated`, async () => {
    const { seen, invoke } = recorder((operation) => operation === "call" ? 5 : null);
    await run("const five = await erp.call('n'); erp.panel(five); return 1;", invoke);
    assertEquals(seen[1].args, [5]);
  });

  Deno.test(`${isolation}: arguments a reference operation cannot serialize are refused like any other`, async () => {
    const { seen, invoke } = recorder();
    assertEquals(
      await run(
        `const loop = {}; loop.self = loop;
         try { erp.panel(loop); return 'sent'; } catch (error) { return error.code; }`,
        invoke,
      ),
      "ARGUMENT_INVALID",
    );
    assertEquals(seen, []);
  });

  Deno.test(`${isolation}: a returned result is a copy unless the surface asks for a reference`, async () => {
    const copy = recorder();
    assertEquals(
      await run("return await erp.call('SINV-1');", copy.invoke),
      { doc: "SINV-1" },
    );

    const referenced = { ...surface, returnedResult: "reference" } as SandboxSurface;
    const exact = recorder();
    const returned = await run("return await erp.call('SINV-1');", exact.invoke, referenced);
    assertEquals(returned, new SandboxResultReference(exact.seen[0].call));
    assert(returned instanceof SandboxResultReference);

    // Only the result itself: a value that merely contains it is data.
    const wrapped = recorder();
    assertEquals(
      await run(
        "const invoice = await erp.call('SINV-1'); return { invoice };",
        wrapped.invoke,
        referenced,
      ),
      { invoice: { doc: "SINV-1" } },
    );
  });

  Deno.test(`${isolation}: every call the host receives carries its own identifier`, async () => {
    const { seen, invoke } = recorder();
    assertEquals(
      await run("await erp.call('a'); erp.panel('p'); await erp.call('b'); return 1;", invoke),
      1,
    );
    const identifiers = seen.map((entry) => entry.call);
    assertEquals(identifiers.length, 3);
    assertEquals(new Set(identifiers).size, 3);
    for (const identifier of identifiers) assert(Number.isSafeInteger(identifier));
  });

  Deno.test(`${isolation}: a result the program can designate is frozen, so it stays what the host kept`, async () => {
    const change = `const invoice = await erp.call('SINV-1'); const outcomes = [];
      for (const edit of [
        () => { invoice.doc = 'changed'; },
        () => { invoice.lines.push(2); },
        () => { invoice.toJSON = () => 1; },
      ]) { try { edit(); outcomes.push('changed'); } catch (error) { outcomes.push(error.name); } }
      return outcomes;`;
    const answer = () => ({ doc: "SINV-1", lines: [1] });
    assertEquals(
      await run(change, recorder(answer).invoke),
      ["TypeError", "TypeError", "TypeError"],
    );
    // A surface without references leaves results as they were: plain, mutable data.
    const plain: SandboxSurface = {
      namespace: "erp",
      operations: { call: { budget: "calls" } },
      budgets: { calls: 6 },
    };
    assertEquals(
      await run(change, recorder(answer).invoke, plain),
      ["changed", "changed", "changed"],
    );
  });

  Deno.test(`${isolation}: a result is found however deep it sits in the arguments`, async () => {
    const depth = 2500;
    const { seen, invoke } = recorder();
    assertEquals(
      await run(
        `let nested = await erp.call('SINV-1');
         for (let i = 0; i < ${depth}; i++) nested = [nested];
         erp.panel(nested); return 1;`,
        invoke,
      ),
      1,
    );
    let value = seen[1].args[0];
    let levels = 0;
    while (Array.isArray(value)) {
      value = value[0];
      levels++;
    }
    assertEquals(levels, depth);
    assertEquals(value, new SandboxResultReference(seen[0].call));
  });

  // Documented, not ideal: `await` starts a call one job later, so an on-call
  // operation written after an async function was launched can reach the host first.
  Deno.test(`${isolation}: host calls follow the order in which they start, not the order they are written in`, async () => {
    const { seen, invoke } = recorder();
    await run(
      "const first = (async () => { await erp.call('written first'); })(); erp.panel('written second'); await first; return 1;",
      invoke,
    );
    assertEquals(seen.map((entry) => entry.args[0]), ["written second", "written first"]);
  });

  Deno.test(`${isolation}: a refusal at the call site that the program swallows does not end the run`, async () => {
    const { seen, invoke } = recorder();
    assertEquals(
      await run(
        "let refused = 0; for (let i = 0; i < 8; i++) { try { erp.panel(i); } catch { refused++; } } return refused;",
        invoke,
      ),
      2,
    );
    assertEquals(seen.length, 6);
  });

  Deno.test(`${isolation}: a record the program writes designates nothing, even with the key of an earlier run`, async () => {
    // The key that marks a designating record is drawn afresh for each run.
    // Learn one run's key where it is drawn, then let the next program use it.
    const drawn: string[] = [];
    const draw = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: () => {
        const value = draw.call(crypto);
        drawn.push(value);
        return value;
      },
    });
    try {
      await run("await erp.call('read'); return 1;", recorder().invoke);
      assertEquals(drawn.length, 1, "the key of the run was not drawn afresh");
      const stale = `mcpview-result-${drawn[0]}`;
      const { seen, invoke } = recorder();
      await run(
        `const doc = await erp.call('read');
         erp.panel({ ${JSON.stringify(stale)}: 0 }, { 'mcpview-result': 0 }, doc);
         return 1;`,
        invoke,
      );
      const [forgedStale, forgedPlain, real] = seen[1].args;
      assertEquals(forgedStale, { [stale]: 0 });
      assertEquals(forgedPlain, { "mcpview-result": 0 });
      assert(real instanceof SandboxResultReference);
      assertEquals(drawn.length, 2);
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
    }
  });

  Deno.test(`${isolation}: nothing a program hooks shows it the key that marks a result`, async () => {
    const { seen, invoke } = recorder();
    // Every hook a serializer could reach: toJSON on all objects, a proxy, patched built-ins.
    const leaked = await run(
      `const leaked = [];
       const note = (value) => {
         if (typeof value === 'string' && value.includes('mcpview-result')) leaked.push(value);
       };
       const doc = await erp.call('read');
       const keys = Object.keys, own = Reflect.ownKeys, stringify = JSON.stringify;
       Object.prototype.toJSON = function (key) {
         note(key);
         for (const name of own(this)) note(String(name));
         return this;
       };
       Object.keys = (value) => { const list = keys(value); list.forEach(note); return list; };
       Reflect.ownKeys = (value) => {
         const list = own(value);
         list.forEach((name) => note(String(name)));
         return list;
       };
       JSON.stringify = (...args) => { const text = stringify(...args); note(text); return text; };
       const spy = new Proxy({ doc }, {
         get: (target, name) => { note(String(name)); return target[name]; },
         ownKeys: (target) => own(target),
       });
       erp.panel(doc, { nested: doc }, spy);
       for (const name of own(globalThis)) note(String(name));
       delete Object.prototype.toJSON;
       return leaked;`,
      invoke,
    );
    assertEquals(leaked, []);
    const [direct, nested, proxied] = seen[1].args as [
      unknown,
      { nested: unknown },
      { doc: unknown },
    ];
    assert(direct instanceof SandboxResultReference);
    assert(nested.nested instanceof SandboxResultReference);
    assert(proxied.doc instanceof SandboxResultReference);
  });
}
