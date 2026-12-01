import { assert, assertEquals, assertRejects, assertStrictEquals } from "@std/assert";
import * as viaPackage from "@mcpview/compose/code-mode/sandbox";
import * as api from "./sandbox-api.ts";

Deno.test("the public sandbox entry exposes the host's vocabulary and nothing internal", () => {
  // A name added here becomes API of the package and of its `@casys/mcp-compose` alias.
  assertEquals(Object.keys(api).sort(), [
    "CODE_MODE_ERROR_CODES",
    "CodeModeError",
    "SANDBOX_RESOURCE_LIMITS",
    "SandboxHostError",
    "SandboxResultReference",
    "assertSandboxIsolation",
    "formatCodeModeError",
    "isCodeModeError",
    "resolveSandboxResourceLimits",
    "resolveSandboxSurface",
    "runSandboxProgram",
  ]);
});

Deno.test("the package sub-path is that entry", () => {
  assertEquals(Object.keys(viaPackage).sort(), Object.keys(api).sort());
  assertStrictEquals(viaPackage.runSandboxProgram, api.runSandboxProgram);
  assertStrictEquals(viaPackage.SandboxHostError, api.SandboxHostError);
});

Deno.test("a host runs its own vocabulary through the public entry alone", async () => {
  const surface: api.SandboxSurface = api.resolveSandboxSurface({
    namespace: "erp",
    constants: { params: { name: "SINV-1" } },
    operations: {
      call: { budget: "calls" },
      panel: { budget: "board", start: "on-call", resultArguments: "reference" },
    },
    budgets: { calls: 4, board: 4 },
    returnedResult: "reference",
  });
  const kept = new Map<number, unknown>();
  const shown: unknown[] = [];
  const invoke: api.SandboxInvoke = (operation, args, _signal, _stopped, call) => {
    if (operation === "panel") {
      const [target] = args;
      assert(target instanceof api.SandboxResultReference);
      shown.push(kept.get(target.call));
      return Promise.resolve(null);
    }
    if (args[0] === "submit") {
      return Promise.reject(
        new api.SandboxHostError(
          "DOCUMENT_CHANGED",
          "It changed since it was read",
          "Read it again",
        ),
      );
    }
    const native = { doc: args[1], secret: "stays on the host" };
    kept.set(call, native);
    return Promise.resolve({ doc: args[1] });
  };
  const options: api.SandboxOptions = { isolation: "inline", limits: { wallMs: 5_000 } };

  const returned = await api.runSandboxProgram(
    `const invoice = await erp.call('get', erp.params.name);
     erp.panel(invoice);
     try { await erp.call('submit'); } catch (error) { if (error.code !== 'DOCUMENT_CHANGED') throw error; }
     return invoice;`,
    surface,
    invoke,
    undefined,
    options,
  );
  assert(returned instanceof api.SandboxResultReference);
  assertEquals(kept.get(returned.call), { doc: "SINV-1", secret: "stays on the host" });
  assertEquals(shown, [{ doc: "SINV-1", secret: "stays on the host" }]);

  const failure = await assertRejects(
    () =>
      api.runSandboxProgram(
        "await erp.call('nope'); await erp.call('a'); await erp.call('b'); await erp.call('c'); await erp.call('d'); return 1;",
        surface,
        () => Promise.resolve(null),
        undefined,
        options,
      ),
    api.CodeModeError,
  );
  assert(api.isCodeModeError(failure));
  assertEquals(failure.code, "OPERATION_LIMIT");
});
