import { assert, assertEquals, assertRejects, assertStrictEquals, assertThrows } from "@std/assert";
import { CodeModeError } from "./errors.ts";
import {
  runSandboxProgram,
  type SandboxInvoke,
  type SandboxIsolation,
  type SandboxOptions,
} from "./sandbox.ts";
import { SandboxHostError, SandboxResultReference, type SandboxSurface } from "./surface.ts";

const surface: SandboxSurface = {
  namespace: "erp",
  operations: {
    call: { budget: "calls" },
    panel: { budget: "board", start: "on-call" },
  },
  budgets: { calls: 6, board: 6 },
};

const changed = () =>
  new SandboxHostError(
    "DOCUMENT_CHANGED",
    "Sales Invoice SINV-1 changed since it was read",
    "Read it again, then decide",
  );

Deno.test("a host error keeps the code the host gave it, and that code must be a code", () => {
  const error = changed();
  assert(error instanceof Error);
  assertEquals(
    [error.code, error.message, error.recovery],
    [
      "DOCUMENT_CHANGED",
      "Sales Invoice SINV-1 changed since it was read",
      "Read it again, then decide",
    ],
  );
  for (const code of ["", "document_changed", "1ST", "TWO WORDS", "A".repeat(65)]) {
    assertThrows(() => new SandboxHostError(code, "m", "r"), RangeError);
  }
});

Deno.test("a host error cannot take a code the sandbox itself throws into a program", () => {
  // In a catch block, a program must be able to tell the host's refusal from the sandbox's own.
  for (
    const code of [
      "ARGUMENT_INVALID",
      "OPERATION_LIMIT",
      "OPERATION_FAILED",
      "RECEIPT_TOO_LARGE",
      "RESOURCE_LIMIT",
      "INTERRUPTED",
    ]
  ) {
    const refusal = assertThrows(() => new SandboxHostError(code, "m", "r"), RangeError);
    assert(refusal.message.includes(code), refusal.message);
  }
  // Codes a program never catches from the sandbox stay free, and so do the
  // codes of Compose's own chain: another host has its own meaning for them.
  for (const code of ["INVALID_INPUT", "TIME_LIMIT", "GUEST_ERROR", "PROVIDER_ERROR"]) {
    assertEquals(new SandboxHostError(code, "m", "r").code, code);
  }
});

Deno.test("a host error needs its message and its recovery, as text", () => {
  assertThrows(() => new SandboxHostError("NO_MESSAGE", 1 as never, "r"), RangeError);
  assertThrows(() => new SandboxHostError("NO_RECOVERY", "m", undefined as never), RangeError);
  assertThrows(() => new SandboxHostError("NO_RECOVERY", "m", { text: "r" } as never), RangeError);
});

for (const isolation of ["worker", "inline"] as SandboxIsolation[]) {
  const run = (code: string, invoke: SandboxInvoke, options: SandboxOptions = {}) =>
    runSandboxProgram(code, surface, invoke, undefined, { isolation, ...options });

  Deno.test(`${isolation}: the program reads the host's own code, message and recovery`, async () => {
    assertEquals(
      await run(
        `try { await erp.call('submit'); return 'submitted'; }
         catch (error) {
           return [error.code, error.message, error.recovery, error instanceof Error,
             JSON.stringify(error.context)];
         }`,
        () => Promise.reject(changed()),
      ),
      [
        "DOCUMENT_CHANGED",
        "Sales Invoice SINV-1 changed since it was read",
        "Read it again, then decide",
        true,
        // Nothing of the sandbox's own bookkeeping is shown.
        "{}",
      ],
    );
  });

  Deno.test(`${isolation}: the host's words reach the program whole, however long`, async () => {
    const message = "m".repeat(3_000);
    const recovery = "r".repeat(2_500);
    assertEquals(
      await run(
        `try { await erp.call('submit'); }
         catch (error) { return [error.message === ${
          JSON.stringify(message)
        }, error.recovery.length]; }`,
        () => Promise.reject(new SandboxHostError("LONG_REFUSAL", message, recovery)),
      ),
      [true, 2_500],
    );
  });

  Deno.test(`${isolation}: every code the sandbox itself throws into a program is closed to host errors`, async () => {
    const codes = await run(
      `const seen = [];
       const loop = {}; loop.self = loop;
       try { erp.call(loop); } catch (error) { seen.push(error.code); }
       try { await erp.call('plain'); } catch (error) { seen.push(error.code); }
       try { await erp.call('big'); } catch (error) { seen.push(error.code); }
       try { for (;;) await erp.call('ok'); } catch (error) { seen.push(error.code); }
       return seen;`,
      (_operation, args) =>
        args[0] === "plain"
          ? Promise.reject(new Error("nothing the program may read"))
          : Promise.resolve(args[0] === "big" ? "x".repeat(200_000) : null),
    ) as string[];
    // A result the program has no memory left to hold.
    const memory = await run(
      "try { await erp.call('large'); return 'held'; } catch (error) { return error.code; }",
      () => Promise.resolve("x".repeat(100_000)),
      { limits: { memoryBytes: 64 * 1024 } },
    ) as string;
    codes.push(memory);
    assertEquals(codes, [
      "ARGUMENT_INVALID",
      "OPERATION_FAILED",
      "RECEIPT_TOO_LARGE",
      "OPERATION_LIMIT",
      "RESOURCE_LIMIT",
    ]);
    for (const code of codes) {
      assertThrows(() => new SandboxHostError(code, "m", "r"), RangeError);
    }
  });

  Deno.test(`${isolation}: a program that locks properties on Error.prototype still reads the errors it is given`, async () => {
    const lock = `for (const name of ['code', 'recovery', 'context', 'name', 'message', 'ref']) {
        Object.defineProperty(Error.prototype, name, { value: 'FAKE', writable: false });
      }`;
    assertEquals(
      await run(
        `${lock}
         try { await erp.call('submit'); return 'submitted'; }
         catch (error) { return [error.code, error.message, error.recovery, JSON.stringify(error.context)]; }`,
        () => Promise.reject(changed()),
      ),
      [
        "DOCUMENT_CHANGED",
        "Sales Invoice SINV-1 changed since it was read",
        "Read it again, then decide",
        "{}",
      ],
    );
    // The sandbox's own errors are built the same way.
    assertEquals(
      await run(
        `${lock}
         try { for (;;) await erp.call('ok'); } catch (error) { return error.code; }`,
        () => Promise.resolve(null),
      ),
      "OPERATION_LIMIT",
    );
    // An uncaught one still maps back to the host's own object.
    const original = changed();
    assertStrictEquals(
      await assertRejects(() =>
        run(`${lock} await erp.call('submit'); return 1;`, () => Promise.reject(original))
      ),
      original,
    );
  });

  Deno.test(`${isolation}: a host error the program does not catch is the run's own failure`, async () => {
    const original = changed();
    const failure = await assertRejects(() =>
      run("await erp.call('submit'); return 1;", () => Promise.reject(original))
    );
    assertStrictEquals(failure, original);

    const rethrown = changed();
    assertStrictEquals(
      await assertRejects(() =>
        run(
          "try { await erp.call('submit'); } catch (error) { throw error; }",
          () => Promise.reject(rethrown),
        )
      ),
      rethrown,
    );
  });

  Deno.test(`${isolation}: a failed on-call operation ends the run with the host's own error`, async () => {
    const original = changed();
    const seen: string[] = [];
    const failure = await assertRejects(() =>
      run("erp.panel('p'); await erp.call('later'); return 1;", (operation) => {
        seen.push(operation);
        return operation === "panel" ? Promise.reject(original) : Promise.resolve(null);
      })
    );
    assertStrictEquals(failure, original);
    assertEquals(seen, ["panel"]);
  });

  Deno.test(`${isolation}: only the host's own object counts, never one the program made up`, async () => {
    const original = changed();
    // The program caught the real error, then throws a look-alike of it.
    const failure = await assertRejects(
      () =>
        run(
          `let seen;
           try { await erp.call('submit'); } catch (error) { seen = error; }
           const fake = new Error(seen.message);
           fake.code = seen.code; fake.recovery = seen.recovery; fake.context = seen.context;
           Object.defineProperty(fake, 'ref', { value: seen.ref });
           throw fake;`,
          () => Promise.reject(original),
        ),
      CodeModeError,
    );
    assertEquals(failure.code, "GUEST_ERROR");
    assert(failure !== (original as unknown));
  });

  Deno.test(`${isolation}: with two host errors the run fails with the one the program let out`, async () => {
    const first = new SandboxHostError("FIRST_REFUSAL", "first", "check the first");
    const second = new SandboxHostError("SECOND_REFUSAL", "second", "check the second");
    const invoke: SandboxInvoke = (_operation, args) =>
      Promise.reject(args[0] === "a" ? first : second);
    const letOut = (index: number) =>
      assertRejects(() =>
        run(
          `const kept = [];
           for (const name of ['a', 'b']) {
             try { await erp.call(name); } catch (error) { kept.push(error); }
           }
           throw kept[${index}];`,
          invoke,
        )
      );
    assertStrictEquals(await letOut(0), first);
    assertStrictEquals(await letOut(1), second);
  });

  Deno.test(`${isolation}: any other host error still reaches the program without its text`, async () => {
    assertEquals(
      await run(
        "try { await erp.call('x'); } catch (error) { return [error.code, error.message.includes('secret')]; }",
        () => Promise.reject(new Error("secret upstream detail")),
      ),
      ["OPERATION_FAILED", false],
    );
  });

  Deno.test(`${isolation}: a call the host marks irreversible outlives the wall limit and is not charged to it`, async () => {
    const seen: string[] = [];
    const finished: string[] = [];
    const invoke: SandboxInvoke = async (_operation, args) => {
      const [name, ms] = args as [string, number];
      seen.push(name);
      await new Promise((resolve) => setTimeout(resolve, ms));
      finished.push(name);
      return name;
    };
    const options: SandboxOptions = {
      limits: { wallMs: 900 },
      irreversible: (operation, args) => operation === "call" && args[0] === "approved write",
    };
    // 1300 ms inside an irreversible call, then 400 ms inside an ordinary one:
    // more than the wall limit in total, less than it once the first is set aside.
    assertEquals(
      await run(
        "const a = await erp.call('approved write', 1300); const b = await erp.call('read', 400); return [a, b];",
        invoke,
        options,
      ),
      ["approved write", "read"],
    );
    assertEquals(seen, ["approved write", "read"]);
    assertEquals(finished, ["approved write", "read"]);

    // The same long call without the mark is abandoned at the wall limit.
    const expired = await assertRejects(
      () => run("await erp.call('slow read', 1300); return 1;", invoke, options),
      CodeModeError,
    );
    assertEquals([expired.code, expired.context.limit], ["TIME_LIMIT", "wall"]);

    // After an irreversible call the limit holds again, and it still ABANDONS a
    // call: the run ends at the limit (200 ms set aside + 900 ms) while the
    // slow read, which the host does not cancel, is still running (200 + 1300 ms).
    const later = await assertRejects(
      () =>
        run(
          "await erp.call('approved write', 200); await erp.call('abandoned read', 1300); return 1;",
          invoke,
          options,
        ),
      CodeModeError,
    );
    assertEquals([later.code, later.context.limit], ["TIME_LIMIT", "wall"]);
    assertEquals(seen.includes("abandoned read"), true);
    assertEquals(finished.includes("abandoned read"), false, "the run waited for the slow read");
  });

  Deno.test(`${isolation}: during an irreversible call the host is not told to stop at the wall limit`, async () => {
    // The host checks \`stopped\` right before an effect: past the wall limit it
    // must still read false inside a call that is exempt from it.
    assertEquals(
      await run(
        "return await erp.call('approved write');",
        async (_operation, _args, _signal, stopped) => {
          await new Promise((resolve) => setTimeout(resolve, 600));
          return stopped();
        },
        { limits: { wallMs: 300 }, irreversible: () => true },
      ),
      false,
    );
  });

  Deno.test(`${isolation}: the host decides an irreversible call from what it receives, references included`, async () => {
    const received: unknown[][] = [];
    const referencing: SandboxSurface = {
      namespace: "erp",
      operations: {
        call: { budget: "calls" },
        keep: { budget: "calls", resultArguments: "reference" },
      },
      budgets: { calls: 6 },
    };
    await runSandboxProgram(
      "const doc = await erp.call('read'); await erp.keep(doc, 'label'); return 1;",
      referencing,
      () => Promise.resolve({ name: "A" }),
      undefined,
      {
        isolation,
        irreversible: (operation, args) => {
          if (operation === "keep") received.push(args);
          return false;
        },
      },
    );
    assertEquals(received.length, 1);
    assert(received[0][0] instanceof SandboxResultReference, "the predicate got a copy");
    assertEquals(received[0][1], "label");
  });

  Deno.test(`${isolation}: a predicate that throws fails the call, which is never sent`, async () => {
    let invoked = false;
    assertEquals(
      await run(
        "try { await erp.call('x'); return 'sent'; } catch (error) { return error.code; }",
        () => {
          invoked = true;
          return Promise.resolve(null);
        },
        {
          irreversible: () => {
            throw new Error("a bug in the host's predicate");
          },
        },
      ),
      "OPERATION_FAILED",
    );
    assertEquals(invoked, false);
  });

  Deno.test(`${isolation}: an irreversible option that is not a function is refused before anything runs`, async () => {
    let invoked = false;
    await assertRejects(
      () =>
        run("return await erp.call('x');", () => {
          invoked = true;
          return Promise.resolve(null);
        }, { irreversible: true as never }),
      RangeError,
    );
    assertEquals(invoked, false);
  });

  Deno.test(`${isolation}: once an irreversible call is done, a result that cannot be handed over ends the run`, async () => {
    // The program must not be given a failure it could answer by calling again.
    const retrying =
      "try { return await erp.call('write'); } catch { return await erp.call('write'); }";
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (
      const [result, code, limits] of [
        ["x".repeat(200_000), "RECEIPT_TOO_LARGE", {}],
        [cyclic, "OPERATION_FAILED", {}],
        // Within the size limit, but the program has no memory left to hold it.
        ["x".repeat(100_000), "RESOURCE_LIMIT", { memoryBytes: 64 * 1024 }],
      ] as const
    ) {
      let writes = 0;
      const error = await assertRejects(
        () =>
          run(retrying, () => {
            writes++;
            return Promise.resolve(result);
          }, { irreversible: () => true, limits }),
        CodeModeError,
      );
      assertEquals([error.code, writes], [code, 1]);
      // A call that is not marked keeps a failure the program can catch.
      let reads = 0;
      await run(retrying, () => {
        reads++;
        return Promise.resolve(reads === 1 ? result : "small");
      }, { limits });
      assertEquals(reads, 2, code);
    }
  });

  Deno.test(`${isolation}: an irreversible call the host itself refuses can still be caught`, async () => {
    // Nothing was done: the host says so, and the program may decide what to do.
    assertEquals(
      await run(
        "try { await erp.call('write'); return 'written'; } catch (error) { return error.code; }",
        () => Promise.reject(changed()),
        { irreversible: () => true },
      ),
      "DOCUMENT_CHANGED",
    );
  });

  Deno.test(`${isolation}: the caller can still end a run during an irreversible call`, async () => {
    const controller = new AbortController();
    const reason = new Error("suspended for approval");
    const failure = await assertRejects(() =>
      runSandboxProgram(
        "await erp.call('approved write'); return 1;",
        surface,
        () => {
          setTimeout(() => controller.abort(reason), 50);
          return new Promise(() => {});
        },
        controller.signal,
        { isolation, irreversible: () => true },
      )
    );
    assertStrictEquals(failure, reason);
  });
}
