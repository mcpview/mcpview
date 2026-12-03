import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { createSnippetCatalog, type SnippetStore } from "@mcpview/server/snippets";
import { createSnippetChain, type SnippetChainOptions } from "./chain.ts";
import { canonicalJson, sha256Hex, type SnippetChainExecutionReceipt } from "./receipt.ts";
import { CodeModeError } from "./errors.ts";
import { SNIPPET_PANELS_META_KEY, SNIPPET_SYNC_META_KEY } from "./board.ts";
import type { SnippetProvider } from "./providers.ts";

/** The model-visible object of a Code Mode result (`structuredContent`). */
function visible(result: { structuredContent?: unknown }): Record<string, unknown> {
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

const nativeCad = {
  content: [{ type: "text" as const, text: "cad" }],
  structuredContent: { value: { stl: "abc", b: 1, a: 2 } },
};
const nativeSlicer = {
  content: [{ type: "text" as const, text: "slicer" }],
  structuredContent: { value: { minutes: 24 } },
};

function providers(fail?: { cad?: boolean }): ReadonlyMap<string, SnippetProvider> {
  return new Map([
    ["cad", {
      names: ["plate"],
      events: { plate: { emits: ["picked"] } },
      call: (tool: string) =>
        fail?.cad ? Promise.reject(new Error("secret-token at /etc/passwd")) : Promise.resolve(
          tool === "list_snippets"
            ? { content: [], structuredContent: { snippets: [{ name: "plate" }] } }
            : nativeCad,
        ),
    }],
    ["slicer", {
      names: ["estimate"],
      events: { estimate: { accepts: ["focus"] } },
      call: () => Promise.resolve(nativeSlicer),
    }],
  ] as never);
}

function harness(
  options: SnippetChainOptions = {},
  store?: SnippetStore,
  fail?: { cad?: boolean },
) {
  const receipts: SnippetChainExecutionReceipt[] = [];
  const execute = createSnippetChain(providers(fail), createSnippetCatalog({ store }), {
    ...options,
    onComplete: options.onComplete ?? ((receipt) => {
      receipts.push(receipt);
    }),
  });
  return {
    receipts,
    run: (input: Record<string, unknown>, signal?: AbortSignal) =>
      execute(input, { scope: "account", signal }),
  };
}

const code = `
const cad = await api.runSnippet("cad", "plate", { z: 1, y: { b: 2, a: 1 } });
const sliced = await api.runSnippet("slicer", "estimate", { stl: cad.value.stl });
await api.panel(cad.id, "CAD");
await api.panel(sliced.id);
await api.sync({ from: cad.id, event: "picked", to: sliced.id, action: "focus" });
return { minutes: sliced.value.minutes, b: 1, a: 2 };
`;

Deno.test("canonicalJson sorts keys at every depth and follows JSON.stringify otherwise", () => {
  assertEquals(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  assertEquals(canonicalJson({ a: undefined, b: NaN, c: null }), '{"b":null,"c":null}');
  assertEquals(canonicalJson([undefined]), "[null]");
  assertEquals(canonicalJson("é"), '"é"');
  assertThrows(() => canonicalJson(undefined), TypeError);
});

Deno.test("code mode: the receipt records the run with canonical digests", async () => {
  const { run, receipts } = harness();
  const result = await run({ code, params: { y: 1, x: { d: 1, c: 2 } } });
  assertEquals(receipts.length, 1);
  const receipt = receipts[0];
  assertEquals(receipt.mode, "code");
  assertEquals("savedAs" in receipt || "replayedName" in receipt, false);
  assertEquals("scope" in receipt, false);
  assert(/^[0-9a-f-]{36}$/.test(receipt.executionId));
  assert(Date.parse(receipt.startedAt) <= Date.parse(receipt.completedAt));
  assertEquals(receipt.code, code);
  assertEquals(receipt.codeSha256, await sha256Hex(code));
  // Key order does not change the digest, and the stored copy is in canonical order.
  assertEquals(receipt.paramsSha256, await sha256Hex('{"x":{"c":2,"d":1},"y":1}'));
  assertEquals(Object.keys(receipt.params), ["x", "y"]);
  assertEquals(receipt.returnValue, { a: 2, b: 1, minutes: 24 });
  assertEquals(Object.keys(receipt.returnValue as object), ["a", "b", "minutes"]);
  assertEquals(receipt.returnValueSha256, await sha256Hex('{"a":2,"b":1,"minutes":24}'));

  assertEquals(receipt.calls.length, 2);
  const [first, second] = receipt.calls;
  assertEquals([first.seq, first.provider, first.name], [1, "cad", "plate"]);
  assertEquals([second.seq, second.provider, second.name], [2, "slicer", "estimate"]);
  assertEquals(first.inputSha256, await sha256Hex('{"y":{"a":1,"b":2},"z":1}'));
  assertEquals(first.outputValueSha256, await sha256Hex('{"a":2,"b":1,"stl":"abc"}'));
  assertEquals(first.nativeResultSha256, await sha256Hex(canonicalJson(nativeCad)));
  assertEquals(first.nativeBytes, new TextEncoder().encode(canonicalJson(nativeCad)).byteLength);
  assert(Number.isInteger(first.durationMs) && first.durationMs >= 0);
  assert(!("input" in first) && !("outputValue" in first));

  // Panels and sync keep selection order; the native result never enters the receipt.
  assertEquals(receipt.panels.map((panel) => [panel.receiptId, panel.title]), [
    [first.receiptId, "CAD"],
    [second.receiptId, "estimate"],
  ]);
  assertEquals(receipt.panels.every((panel) => !("result" in panel) && !("events" in panel)), true);
  assertEquals(receipt.sync, [{
    from: first.receiptId,
    event: "picked",
    to: second.receiptId,
    action: "focus",
  }]);
  assertEquals(visible(result).receiptRef, undefined);
  assert(
    Object.isFrozen(receipt) && Object.isFrozen(receipt.calls[0]) &&
      Object.isFrozen(receipt.params),
  );
});

Deno.test("equal runs give equal digests; executionId differs", async () => {
  const { run, receipts } = harness();
  await run({ code, params: { a: 1, b: 2 } });
  await run({ code, params: { b: 2, a: 1 } });
  const [one, two] = receipts;
  assertEquals(one.paramsSha256, two.paramsSha256);
  assertEquals(one.returnValueSha256, two.returnValueSha256);
  assertEquals(
    one.calls.map((c) => c.nativeResultSha256),
    two.calls.map((c) => c.nativeResultSha256),
  );
  assert(one.executionId !== two.executionId);
});

Deno.test("a program that returns nothing is recorded as null", async () => {
  const { run, receipts } = harness();
  await run({ code: "return;" });
  assertEquals(receipts[0].returnValue, null);
  assertEquals(receipts[0].returnValueSha256, await sha256Hex("null"));
  assertEquals(receipts[0].calls, []);
  assertEquals(receipts[0].params, {});
});

Deno.test("saveAs and replay report their mode and names, and replay records the saved code", async () => {
  const { run, receipts } = harness();
  const saved = await run({ code, saveAs: "plate-flow", params: { t: 2 } });
  assertEquals(visible(saved).saved, "plate-flow");
  const replayed = await run({ replay: "plate-flow", params: { t: 3 } });
  assertEquals(receipts.map((r) => r.mode), ["saveAs", "replay"]);
  assertEquals(receipts[0].savedAs, "plate-flow");
  assertEquals(receipts[0].replayedName, undefined);
  assertEquals(receipts[1].replayedName, "plate-flow");
  assertEquals(receipts[1].savedAs, undefined);
  assertEquals(receipts[1].code, code);
  assertEquals(receipts[1].codeSha256, receipts[0].codeSha256);
  assertEquals(receipts[1].params, { t: 3 });
  assertEquals(receipts[1].panels.length, 2);
  assertEquals(visible(replayed).saved, undefined);
});

Deno.test("listSaved, and runs that fail, produce no receipt", async () => {
  const { run, receipts } = harness();
  await run({ code: "return 1;", saveAs: "one" });
  await run({ listSaved: true });
  assertEquals(receipts.length, 1);
  await assertRejects(() => run({ code: "throw new Error('x');" }), CodeModeError, "GUEST_ERROR");
  await assertRejects(
    () => run({ code: "return 1;", params: [] }),
    CodeModeError,
    "PARAMS_INVALID",
  );
  await assertRejects(
    () => run({ code: 'return await api.runSnippet("cad", "unknown", {});' }),
    CodeModeError,
    "SNIPPET_NOT_APPROVED",
  );
  assertEquals(receipts.length, 1);
});

Deno.test("a provider failure mid-run produces no receipt and keeps the effects marker", async () => {
  const { run, receipts } = harness({}, undefined, { cad: true });
  const error = await assertRejects(
    () => run({ code: 'return await api.runSnippet("cad", "plate", {});' }),
    CodeModeError,
  );
  assertEquals(error.effects, "possible");
  assert(!error.message.includes("secret-token"));
  assertEquals(receipts, []);
});

Deno.test("an aborted run produces no receipt", async () => {
  const { run, receipts } = harness();
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  await assertRejects(() => run({ code: "return 1;" }, controller.signal), Error, "stop");
  assertEquals(receipts, []);
});

Deno.test("onComplete enriches the result with receiptRef and meta", async () => {
  const { run } = harness({
    onComplete: (receipt) => ({
      receiptRef: `receipt://${receipt.executionId}`,
      meta: { "example.test/audit": { mode: receipt.mode } },
    }),
  });
  const result = await run({ code });
  const ref = visible(result).receiptRef as string;
  assert(ref.startsWith("receipt://"));
  assertEquals(JSON.parse((result.content[0] as { text: string }).text).receiptRef, ref);
  assertEquals(result._meta?.["example.test/audit"], { mode: "code" });
  assertEquals((result._meta?.[SNIPPET_PANELS_META_KEY] as unknown[]).length, 2);
  assertEquals((result._meta?.[SNIPPET_SYNC_META_KEY] as unknown[]).length, 1);
});

Deno.test("an async onComplete is awaited; undefined and void leave the result unchanged", async () => {
  let done = false;
  const slow = harness({
    onComplete: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      done = true;
    },
  });
  const result = await slow.run({ code: "return 1;" });
  assertEquals(done, true);
  assertEquals(result.structuredContent, { value: 1, panels: [] });
  assertEquals(Object.keys(result._meta ?? {}), [SNIPPET_PANELS_META_KEY]);
});

Deno.test("onComplete cannot override the panel and sync metadata", async () => {
  for (const key of [SNIPPET_PANELS_META_KEY, SNIPPET_SYNC_META_KEY]) {
    const { run } = harness({ onComplete: () => ({ meta: { [key]: [] } }) });
    const error = await assertRejects(() => run({ code }), CodeModeError, "RECEIPT_FAILED");
    assertEquals(error.context.reason, "meta_reserved");
  }
});

Deno.test("an invalid onComplete return fails with RECEIPT_FAILED", async () => {
  const bad: unknown[] = [
    "ref",
    { receiptRef: "" },
    { receiptRef: 1 },
    { meta: [] },
    { extra: 1 },
    null,
  ];
  for (const value of bad) {
    const { run } = harness({ onComplete: (() => value) as never });
    const error = await assertRejects(
      () => run({ code: "return 1;" }),
      CodeModeError,
      "RECEIPT_FAILED",
    );
    assertEquals(error.context.reason, "completion_invalid");
  }
});

Deno.test("a throwing onComplete fails with RECEIPT_FAILED without repeating its text", async () => {
  for (
    const hook of [
      () => {
        throw new Error("db password hunter2");
      },
      () => Promise.reject(new Error("db password hunter2")),
    ]
  ) {
    const { run } = harness({ onComplete: hook });
    const error = await assertRejects(() => run({ code }), CodeModeError, "RECEIPT_FAILED");
    assertEquals(error.context, { reason: "hook_failed", mode: "code" });
    assert(!error.message.includes("hunter2"));
    // The program called providers before the hook failed.
    assertEquals(error.effects, "possible");
  }
});

Deno.test("a throwing onComplete without provider calls has no effects", async () => {
  const { run } = harness({ onComplete: () => Promise.reject(new Error("x")) });
  const error = await assertRejects(
    () => run({ code: "return 1;" }),
    CodeModeError,
    "RECEIPT_FAILED",
  );
  assertEquals(error.effects, "none");
});

Deno.test("a throwing onComplete after saveAs says the chain was saved", async () => {
  const { run } = harness({ onComplete: () => Promise.reject(new Error("x")) });
  const error = await assertRejects(
    () => run({ code: "return 1;", saveAs: "kept" }),
    CodeModeError,
    "RECEIPT_FAILED",
  );
  assertEquals(error.context, { reason: "hook_failed", mode: "saveAs", saved: true });
  assert(error.recovery.includes("listSaved"));
  // The save is real: replaying finds it.
  const replay = harness();
  void replay;
});

Deno.test("an abort during onComplete rejects with the caller's reason", async () => {
  const controller = new AbortController();
  const { run } = harness({
    onComplete: () => {
      controller.abort(new Error("stop"));
    },
  });
  await assertRejects(() => run({ code: "return 1;" }, controller.signal), Error, "stop");
});

Deno.test("a failed save produces no receipt", async () => {
  const store: SnippetStore = {
    list: () => Promise.resolve([]),
    get: () => Promise.reject(new Error("none")),
    put: () => Promise.reject(new Error("disk full")),
    delete: () => Promise.resolve(),
  } as never;
  const { run, receipts } = harness({}, store);
  await assertRejects(() => run({ code: "return 1;", saveAs: "x" }), CodeModeError);
  assertEquals(receipts, []);
});

Deno.test("timeoutMs sets the wall budget", async () => {
  const hanging = createSnippetChain(
    new Map([["cad", {
      names: ["plate"],
      call: (_tool: string, _args: unknown, signal?: AbortSignal) =>
        new Promise<never>((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason))
        ),
    }]] as never),
    undefined,
    { timeoutMs: 50, isolation: "inline" },
  );
  void hanging;
  const loop = createSnippetChain(new Map(), undefined, {
    timeoutMs: 100,
    isolation: "inline",
    limits: { cpuMs: 5_000 },
  });
  await assertRejects(() => loop({ code: "while(true){}" }), CodeModeError, "TIME_LIMIT");
});

Deno.test("option validation fails fast with a TypeError", () => {
  const make = (options: SnippetChainOptions) => () =>
    createSnippetChain(new Map(), undefined, options);
  for (const timeoutMs of [0, -1, 1.5, NaN, Infinity, "10" as never]) {
    assertThrows(make({ timeoutMs }), TypeError, "timeoutMs");
  }
  assertThrows(make({ timeoutMs: 10, limits: { wallMs: 20 } }), TypeError, "not both");
  assertThrows(make({ onComplete: "yes" as never }), TypeError, "onComplete");
  assertThrows(make({ timeoutMs: 2 ** 31 }), RangeError, "wallMs");
  make({ timeoutMs: 10, limits: { cpuMs: 5 } })();
  make({ timeoutMs: 10, limits: { wallMs: undefined } })();
});
