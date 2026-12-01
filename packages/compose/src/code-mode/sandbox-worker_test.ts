import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import * as viaPackage from "@mcpview/compose/code-mode/sandbox-worker";
import { CodeModeError } from "./errors.ts";
import { assertSandboxIsolation, runSandboxProgram, type SandboxInvoke } from "./sandbox.ts";
import * as entry from "./sandbox-worker.ts";
import type { SandboxSurface } from "./surface.ts";

const surface: SandboxSurface = {
  namespace: "erp",
  operations: { call: { budget: "calls" } },
  budgets: { calls: 4 },
};

Deno.test("the worker entry exposes one function, and the package sub-path is that entry", () => {
  assertEquals(Object.keys(entry), ["serveSandboxWorker"]);
  assertEquals(Object.keys(viaPackage), ["serveSandboxWorker"]);
  assert(viaPackage.serveSandboxWorker === entry.serveSandboxWorker);
});

Deno.test("outside a worker, serving the sandbox does nothing and says so", async () => {
  const first = entry.serveSandboxWorker();
  assertEquals(await first, false);
  // Asking again changes nothing: it is the same answer, not a second attempt.
  assert(entry.serveSandboxWorker() === first);
});

Deno.test("a worker entry that serves twice by mistake still runs the program once", async () => {
  let calls = 0;
  assertEquals(
    await runSandboxProgram(
      "return (await erp.call('SINV-1')).doc;",
      surface,
      (_operation, args) => {
        calls++;
        return Promise.resolve({ doc: args[0] });
      },
      undefined,
      {
        isolation: "worker",
        worker: new URL("../../tests/fixtures/sandbox-worker-twice.ts", import.meta.url),
      },
    ),
    "SINV-1",
  );
  assertEquals(calls, 1);
});

Deno.test("a worker entry the host wrote, somewhere else, serves the program", async () => {
  const seen: unknown[] = [];
  const invoke: SandboxInvoke = (_operation, args) => {
    seen.push(args[0]);
    return Promise.resolve({ doc: args[0] });
  };
  assertEquals(
    await runSandboxProgram(
      "return (await erp.call('SINV-1')).doc;",
      surface,
      invoke,
      undefined,
      {
        isolation: "worker",
        worker: new URL("../../tests/fixtures/sandbox-worker.ts", import.meta.url),
      },
    ),
    "SINV-1",
  );
  assertEquals(seen, ["SINV-1"]);
});

Deno.test("a worker module that is not there fails the run: nothing falls back to inline", async () => {
  // If the option were ignored, Compose's own worker would run the program and
  // this would succeed.
  let invoked = false;
  const failure = await assertRejects(
    () =>
      runSandboxProgram(
        "return (await erp.call('SINV-1')).doc;",
        surface,
        () => {
          invoked = true;
          return Promise.resolve(null);
        },
        undefined,
        { isolation: "worker", worker: new URL("./no-such-worker.ts", import.meta.url) },
      ),
    CodeModeError,
  );
  // The module is readable as far as permissions go, so configuration lets it
  // through: the worker itself fails to load. Deno also prints that on stderr.
  assertEquals(failure.code, "SANDBOX_FAILED", failure.message);
  assert(failure.recovery.includes("worker module cannot be loaded"), failure.recovery);
  assertEquals(invoked, false);
});

Deno.test("a worker module that loads but never serves is reported as that, not as the program's time limit", async () => {
  let invoked = false;
  const failure = await assertRejects(
    () =>
      runSandboxProgram(
        "return (await erp.call('SINV-1')).doc;",
        surface,
        () => {
          invoked = true;
          return Promise.resolve(null);
        },
        undefined,
        {
          isolation: "worker",
          worker: new URL("../../tests/fixtures/idle-worker.ts", import.meta.url),
          limits: { wallMs: 400 },
        },
      ),
    CodeModeError,
  );
  // No program ran, so no program exceeded its time.
  assertEquals(
    [failure.code, failure.context],
    ["SANDBOX_FAILED", { worker: "not-started", ms: 400 }],
  );
  assert(failure.recovery.includes("serveSandboxWorker"), failure.recovery);
  assertEquals(invoked, false);
});

Deno.test("the permission check is made on the worker module the host named", async () => {
  // Deno grants no import from this host, whatever it grants for Compose's own module.
  const elsewhere = new URL("https://worker.example.invalid/sandbox-worker.js");
  const refused = assertThrows(() => assertSandboxIsolation("worker", elsewhere), CodeModeError);
  assertEquals(refused.code, "SANDBOX_UNAVAILABLE");
  assert(refused.message.includes(elsewhere.href), refused.message);
  assertSandboxIsolation("worker");

  let invoked = false;
  const failure = await assertRejects(
    () =>
      runSandboxProgram(
        "return 1;",
        surface,
        () => {
          invoked = true;
          return Promise.resolve(null);
        },
        undefined,
        { isolation: "worker", worker: elsewhere },
      ),
    CodeModeError,
  );
  assertEquals(failure.code, "SANDBOX_UNAVAILABLE");
  assertEquals(invoked, false);
});

Deno.test("a worker option that is not a URL is refused before anything runs", async () => {
  for (const worker of ["./sandbox-worker.ts", {}, 1]) {
    assertThrows(() => assertSandboxIsolation("worker", worker as never), RangeError);
    await assertRejects(
      () =>
        runSandboxProgram("return 1;", surface, () => Promise.resolve(null), undefined, {
          isolation: "worker",
          worker: worker as never,
        }),
      RangeError,
    );
  }
});

Deno.test("naming a worker module while asking for inline isolation is refused", async () => {
  await assertRejects(
    () =>
      runSandboxProgram("return 1;", surface, () => Promise.resolve(null), undefined, {
        isolation: "inline",
        worker: new URL("../../tests/fixtures/sandbox-worker.ts", import.meta.url),
      }),
    RangeError,
  );
});
