import { assert, assertEquals, assertThrows } from "@std/assert";
import { resolveSandboxSurface, type SandboxSurface } from "./surface.ts";

const surface: SandboxSurface = {
  namespace: "erp",
  constants: { params: { n: 1 } },
  operations: { call: { budget: "calls" }, panel: { budget: "board" } },
  budgets: { calls: 12, board: 4 },
};

/** The same surface with one part replaced, without the checks of the type. */
function withPart(part: Record<string, unknown>): SandboxSurface {
  return { ...surface, ...part } as SandboxSurface;
}

Deno.test("a valid surface resolves to a frozen copy with the same content", () => {
  const resolved = resolveSandboxSurface(surface);
  assertEquals(resolved, surface);
  assert(resolved !== surface);
  assert(Object.isFrozen(resolved));
  assert(Object.isFrozen(resolved.operations));
  assert(Object.isFrozen(resolved.operations.call));
  assert(Object.isFrozen(resolved.budgets));
});

Deno.test("a surface without constants or operations is valid", () => {
  const empty = resolveSandboxSurface({ namespace: "api", operations: {}, budgets: {} });
  assertEquals(empty.operations, {});
});

Deno.test("the namespace must be a name a strict async function can bind", () => {
  for (const namespace of ["", "1erp", "my-erp", "erp.v2", "class", "await", "arguments", "eval"]) {
    const error = assertThrows(() => resolveSandboxSurface(withPart({ namespace })), RangeError);
    assert(error.message.includes("namespace"), error.message);
  }
  assertThrows(() => resolveSandboxSurface(withPart({ namespace: 3 })), RangeError);
});

Deno.test("operation and constant names must be plain property names", () => {
  for (const name of ["", "a-b", "1st", "__proto__", "then"]) {
    assertThrows(
      () => resolveSandboxSurface(withPart({ operations: { [name]: { budget: "calls" } } })),
      RangeError,
    );
    assertThrows(
      () => resolveSandboxSurface(withPart({ constants: { [name]: 1 } })),
      RangeError,
    );
  }
});

Deno.test("a constant cannot take the name of an operation", () => {
  const error = assertThrows(
    () => resolveSandboxSurface(withPart({ constants: { call: 1 } })),
    RangeError,
  );
  assert(error.message.includes("erp.call"), error.message);
});

Deno.test("every budget an operation names must be listed as a positive integer", () => {
  assertThrows(
    () => resolveSandboxSurface(withPart({ operations: { call: { budget: "writes" } } })),
    RangeError,
  );
  assertThrows(
    () => resolveSandboxSurface(withPart({ operations: { call: {} } })),
    RangeError,
  );
  // An own `__proto__` key, as JSON.parse produces it, must not vanish silently.
  const error = assertThrows(
    () => resolveSandboxSurface(withPart({ budgets: JSON.parse('{"calls":12,"__proto__":3}') })),
    RangeError,
  );
  assert(error.message.includes("__proto__"), error.message);
  for (const limit of [0, -1, 1.5, Number.NaN, "12"]) {
    assertThrows(
      () => resolveSandboxSurface(withPart({ budgets: { calls: limit, board: 4 } })),
      RangeError,
    );
  }
});

Deno.test("an option value outside its named values is refused", () => {
  assertThrows(
    () =>
      resolveSandboxSurface(withPart({ operations: { call: { budget: "calls", start: true } } })),
    RangeError,
  );
  assertThrows(
    () =>
      resolveSandboxSurface(
        withPart({ operations: { call: { budget: "calls", resultArguments: "ref" } } }),
      ),
    RangeError,
  );
});

Deno.test("the default option values are accepted when written out", () => {
  const resolved = resolveSandboxSurface(withPart({
    operations: { call: { budget: "calls", start: "on-await", resultArguments: "copy" } },
  }));
  assertEquals(resolved.operations.call.start, "on-await");
});

Deno.test("the options of ADR 0007, decision 3, are kept as declared", () => {
  const resolved = resolveSandboxSurface(withPart({
    operations: { panel: { budget: "board", start: "on-call", resultArguments: "reference" } },
    returnedResult: "reference",
  }));
  assertEquals(resolved.operations.panel, {
    budget: "board",
    start: "on-call",
    resultArguments: "reference",
  });
  assertEquals(resolved.returnedResult, "reference");
  assertThrows(() => resolveSandboxSurface(withPart({ returnedResult: true })), RangeError);
  assertThrows(() => resolveSandboxSurface(withPart({ returnedResult: "ref" })), RangeError);
});
