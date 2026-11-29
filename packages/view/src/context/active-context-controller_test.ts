import { assertEquals } from "@std/assert";
import {
  activeContextOwnerCount,
  createActiveContextController,
} from "./active-context-controller.ts";
import { createActiveContextPolicy } from "./active-context.ts";
import { config, host, item } from "./testing/fixtures_test.ts";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => resolve = r);
  return { promise, resolve };
}
async function tick() {
  await Promise.resolve();
  await Promise.resolve();
}
Deno.test("controller publishes desired immediately and shared chips only after ACK", async () => {
  const ack = deferred<unknown>();
  const h = host();
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return ack.promise;
  };
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const operation = c.actionsForScope("root").activate(item("a"));
  assertEquals(c.getSnapshot().desiredSelections.length, 1);
  assertEquals(c.getSnapshot().selections.length, 0);
  assertEquals(c.getSnapshot().pending, true);
  ack.resolve({});
  assertEquals(await operation, "context");
  assertEquals(c.getSnapshot().selections.length, 1);
  assertEquals(c.getSnapshot().pending, false);
});
Deno.test("queued toggles use desired intent and writes cannot overtake an ACK", async () => {
  const ack = deferred<unknown>();
  const h = host();
  let index = 0;
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return index++ === 0 ? ack.promise : Promise.resolve({});
  };
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const a = c.actionsForScope("root");
  const one = a.toggle(item("a"));
  const two = a.toggle(item("a"));
  await tick();
  assertEquals(h.calls.length, 1);
  assertEquals(c.getSnapshot().desiredSelections, []);
  ack.resolve({});
  await Promise.all([one, two]);
  assertEquals(h.calls.length, 2);
  assertEquals(c.getSnapshot().selections, []);
});
Deno.test("failure preserves confirmed chips and desired intent; retry writes desired and later success clears failure", async () => {
  const h = host();
  let fail = false;
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return Promise.resolve(fail ? { isError: true } : {});
  };
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const a = c.actionsForScope("root");
  await a.activate(item("a"));
  fail = true;
  await a.activate(item("b"));
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a"]);
  assertEquals(c.getSnapshot().desiredSelections.map((s) => s.item.id), ["a", "b"]);
  assertEquals(c.getSnapshot().error?.code, "host-rejection");
  fail = false;
  assertEquals(await c.retry(), "shared");
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a", "b"]);
  assertEquals(c.getSnapshot().error, null);
  fail = true;
  await a.activate(item("c"));
  fail = false;
  await a.activate(item("d"));
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a", "b", "c", "d"]);
  assertEquals(c.getSnapshot().failed, false);
});
Deno.test("root change commits in-flight host truth until clear ACK, rejects stale actions including clear", async () => {
  const first = deferred<unknown>();
  const clear = deferred<unknown>();
  const h = host();
  let index = 0;
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return index++ === 0 ? first.promise : clear.promise;
  };
  const c = createActiveContextController(h.app, "old", createActiveContextPolicy(config));
  const old = c.actionsForScope("old");
  const activation = old.activate(item("a"));
  await tick();
  c.setScope("new");
  assertEquals(await old.clear(), "superseded");
  assertEquals(await old.activate(item("b")), "superseded");
  first.resolve({});
  assertEquals(await activation, "superseded");
  await tick();
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a"]);
  assertEquals(c.getSnapshot().desiredSelections, []);
  clear.resolve({});
  await c.clearPreviousScope();
  assertEquals(c.getSnapshot().selections, []);
  assertEquals(h.calls.length, 2);
});
Deno.test("failed root clear remains retryable and new root action never resends old members", async () => {
  const h = host();
  let fail = false;
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return Promise.resolve(fail ? { isError: true } : {});
  };
  const c = createActiveContextController(h.app, "old", createActiveContextPolicy(config));
  await c.actionsForScope("old").activate(item("old-item"));
  fail = true;
  c.setScope("new");
  await c.clearPreviousScope();
  assertEquals(c.getSnapshot().selections[0].item.id, "old-item");
  assertEquals(c.getSnapshot().desiredSelections, []);
  fail = false;
  assertEquals(await c.retry(), "cleared");
  await c.actionsForScope("new").activate(item("new-item"));
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["new-item"]);
});
Deno.test("late reversible undo replays newer gestures and refresh intent without restoring removed data", async () => {
  const h = host();
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const a = c.actionsForScope("root");
  await a.activate(item("a"));
  const revert = await a.toggleReversible(item("a"));
  await a.activate(item("b"));
  await a.reconcileGroup("parts", [item("b")]);
  assertEquals(await revert!(), true);
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["b"]);
  revert!.release?.();
});
Deno.test("undo restores an evicted member while retaining later selections and release seals the journal", async () => {
  const h = host();
  const p = createActiveContextPolicy({ ...config, maxItems: 2 });
  const c = createActiveContextController(h.app, "root", p);
  const a = c.actionsForScope("root");
  await a.activate(item("a"));
  await a.activate(item("b"));
  const revert = await a.activateReversible(item("c"));
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["b", "c"]);
  assertEquals(await revert!(), true);
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a", "b"]);
  revert!.release?.();
});
Deno.test("batch selects 50 raw members but sends exactly one query; group reconciliation is isolated", async () => {
  let queries = 0;
  const h = host();
  const p = createActiveContextPolicy({
    ...config,
    query: (items) => {
      queries++;
      return config.query!(items);
    },
  });
  const c = createActiveContextController(h.app, "root", p);
  const a = c.actionsForScope("root");
  await a.select(Array.from({ length: 50 }, (_, i) => item(String(i), i < 25 ? "one" : "two")));
  assertEquals(queries, 1);
  assertEquals(c.getSnapshot().selections.length, 50);
  assertEquals((h.calls[0].structuredContent?.items as unknown[]).length, 1);
  await a.reconcileGroup("one", []);
  assertEquals(c.getSnapshot().selections.length, 25);
  await a.select([item("25")], "remove");
  assertEquals(c.getSnapshot().selections.length, 24);
});
Deno.test("listener exceptions never reinterpret a successful host ACK and remount subscriptions retain state", async () => {
  const h = host();
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  let observed = 0;
  c.subscribe(() => {
    throw new Error("render failure");
  });
  const unsubscribe = c.subscribe(() => observed++);
  assertEquals(await c.actionsForScope("root").activate(item("a")), "context");
  unsubscribe();
  c.subscribe(() => observed++);
  assertEquals(c.getSnapshot().selections.length, 1);
  assertEquals(c.getSnapshot().failed, false);
  assertEquals(observed > 0, true);
});
Deno.test("two controllers on one App share transport serialization", async () => {
  const ack = deferred<unknown>();
  const h = host();
  let index = 0;
  h.app.updateModelContext = (params) => {
    h.calls.push(params);
    return index++ === 0 ? ack.promise : Promise.resolve({});
  };
  const p = createActiveContextPolicy(config);
  const one = createActiveContextController(h.app, "root", p);
  const two = createActiveContextController(h.app, "root", p);
  const a = one.actionsForScope("root").activate(item("a"));
  const b = two.actionsForScope("root").activate(item("b"));
  await tick();
  assertEquals(h.calls.length, 1);
  ack.resolve({});
  await Promise.all([a, b]);
  assertEquals(h.calls.length, 2);
});
Deno.test("unsupported controller remains neutral, retains no optimistic shared state and sends no message", async () => {
  const h = host({});
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  assertEquals(await c.actionsForScope("root").activate(item("a")), "unsupported");
  assertEquals(c.getSnapshot().failed, false);
  assertEquals(c.getSnapshot().pending, false);
  assertEquals(c.getSnapshot().selections, []);
  assertEquals(h.calls.length, 0);
});
Deno.test("invalid projection becomes visible error without mutating ACK state", async () => {
  const h = host();
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  await c.actionsForScope("root").activate(item("a"));
  await c.actionsForScope("root").activate(item("x".repeat(81)));
  assertEquals(h.calls.length, 1);
  assertEquals(c.getSnapshot().error?.code, "invalid-snapshot");
  assertEquals(c.getSnapshot().selections.length, 1);
});
Deno.test("empty scope changes and disposal preserve the host without a pending update", async () => {
  const h = host();
  const policy = createActiveContextPolicy(config);
  const neighbour = createActiveContextController(h.app, "revenue", policy);
  await neighbour.actionsForScope("revenue").activate(item("october"));
  const c = createActiveContextController(h.app, "October", policy);
  const stale = c.actionsForScope("October");
  const notifications: boolean[] = [];
  c.subscribe((s) => notifications.push(s.pending));

  c.setScope("November");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(await stale.activate(item("obsolete")), "superseded");
  assertEquals(await c.dispose(), "cleared");
  assertEquals(await c.dispose(), "superseded");
  assertEquals(notifications, []);
  assertEquals(h.calls.length, 1);
});

Deno.test("an acknowledged empty snapshot need not be cleared again by a root change", async () => {
  const h = host();
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const actions = c.actionsForScope("one");
  await actions.activate(item("a"));
  assertEquals(await actions.clear(), "cleared");
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(h.calls.length, 2);
  // Explicit clear remains a request to replace whatever the host holds.
  assertEquals(await c.actionsForScope("two").clear(), "cleared");
  assertEquals(h.calls.length, 3);
});

Deno.test("scope cleanup retries an uncertain empty snapshot even after the error is dismissed", async () => {
  for (const dispose of [false, true]) {
    const h = host();
    let accepted = false;
    h.app.updateModelContext = (payload) => {
      h.calls.push(payload);
      return accepted ? Promise.resolve({}) : Promise.reject(new Error("no ACK"));
    };
    const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
    const actions = c.actionsForScope("one");
    assertEquals(await actions.activate(item("a")), "none");
    assertEquals(await actions.clear(), "error");
    assertEquals(c.getSnapshot().desiredSelections, []);
    assertEquals(c.getSnapshot().selections, []);
    c.dismissFailure();
    accepted = true;
    if (dispose) assertEquals(await c.dispose(), "cleared");
    else {
      c.setScope("two");
      assertEquals(await c.clearPreviousScope(), "cleared");
    }
    assertEquals(h.calls.length, 3);
  }
});

Deno.test("disposal waits for the last pin and then for the host to acknowledge its removal", async () => {
  const h = host();
  const first = deferred<unknown>();
  const last = deferred<unknown>();
  h.app.updateModelContext = (payload) => {
    h.calls.push(payload);
    return h.calls.length === 1 ? first.promise : last.promise;
  };
  const c = createActiveContextController(h.app, "October", createActiveContextPolicy(config));
  const pin = c.actionsForScope("October").activate(item("margin"));
  await tick();
  const close = c.dispose();
  assertEquals(h.calls.length, 1);
  first.resolve({});
  await pin;
  await tick();
  assertEquals(h.calls.length, 2);
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["margin"]);
  assertEquals(c.getSnapshot().pending, true);
  last.resolve({});
  assertEquals(await close, "cleared");
  assertEquals(c.getSnapshot().selections, []);
  assertEquals(c.getSnapshot().pending, false);
});

// Several views share one App and its transport queue: a view's cleanup must
// only clear what its own writes can have left on the host.
function sharedHost() {
  const h = host({ structuredContent: {}, resource: {} });
  const gates: Array<ReturnType<typeof deferred<unknown>> | undefined> = [];
  let capabilities = true;
  h.app.getHostCapabilities = () =>
    capabilities ? { updateModelContext: { structuredContent: {}, resource: {} } } : {};
  h.app.updateModelContext = (payload) => {
    h.calls.push(payload);
    return gates[h.calls.length - 1]?.promise ?? Promise.resolve({});
  };
  return {
    ...h,
    gate(callNumber: number) {
      const gate = deferred<unknown>();
      gates[callNumber - 1] = gate;
      return gate;
    },
    capabilities(value: boolean) {
      capabilities = value;
    },
  };
}
async function emptyAcknowledged(h: ReturnType<typeof sharedHost>, scope = "one") {
  const c = createActiveContextController(h.app, scope, createActiveContextPolicy(config));
  const a = c.actionsForScope(scope);
  await a.activate(item("a"));
  await a.clear();
  assertEquals(h.calls.length, 2);
  return { c, a };
}

Deno.test("disposal revokes public actions before it publishes teardown state", async () => {
  const h = host();
  const c = createActiveContextController(
    h.app,
    "one",
    createActiveContextPolicy({ ...config, maxItems: 1 }),
  );
  const a = c.actionsForScope("one");
  await a.activate(item("a"));
  await a.activate(item("b"));
  assertEquals(c.getSnapshot().evictedLabel, "Part a");
  await a.select([item("b")], "remove");
  assertEquals(c.getSnapshot().selections, []);
  const calls = h.calls.length;
  const late: Promise<unknown>[] = [];
  c.subscribe((s) => {
    if (s.evictedLabel === null && late.length === 0) late.push(a.activate(item("c")));
  });
  assertEquals(await c.dispose(), "cleared");
  assertEquals(await late[0], "superseded");
  assertEquals(h.calls.length, calls);
});

Deno.test("a superseded queued pin does not trigger a clear over another view's pin", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  c.setScope("two");
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await mine, "superseded");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(h.calls.length, 3);
});

Deno.test("local previews and validation errors do not clear another view's pin", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  assertEquals(await other.actionsForScope("other").activate(item("theirs")), "context");
  const resource = { uri: "local:x", mimeType: "text/plain", bytes: new Uint8Array(21) };
  assertEquals(await a.activate({ ...item("big"), resource }), "none");
  assertEquals(c.getSnapshot().error?.code, "resource-too-large");
  a.previewToggle(item("preview"));
  assertEquals(c.getSnapshot().pending, true);
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(c.getSnapshot().desiredSelections, []);
  assertEquals(c.getSnapshot().pending, false);
  assertEquals(h.calls.length, 3);
});

Deno.test("an unsupported retry does not leave a false unconfirmed-write flag", async () => {
  const h = sharedHost();
  const { c } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const retry = c.retry();
  await tick();
  h.capabilities(false);
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await retry, "unsupported");
  h.capabilities(true);
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(h.calls.length, 3);
});

Deno.test("explicit teardown clears once; stale handles and disposed controller cannot write", async () => {
  const h = host();
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const a = c.actionsForScope("root");
  await a.activate(item("a"));
  assertEquals(await c.dispose(), "cleared");
  assertEquals(await a.activate(item("b")), "superseded");
  assertEquals(await c.retry(), "superseded");
  assertEquals(h.calls.length, 2);
});

Deno.test("controller rejects oversized attachment visibly and preserves confirmed bytes on omitted resource", async () => {
  const h = host({ structuredContent: {}, resource: {} });
  const c = createActiveContextController(h.app, "root", createActiveContextPolicy(config));
  const a = c.actionsForScope("root");
  const resource = { uri: "local:a", mimeType: "text/plain", bytes: new Uint8Array([1]) };
  await a.activate({ ...item("a"), resource });
  await a.activate({ ...item("b"), resource: { ...resource, bytes: new Uint8Array(21) } });
  assertEquals(c.getSnapshot().error?.code, "resource-too-large");
  assertEquals(h.calls.length, 1);
  assertEquals(c.getSnapshot().selections[0].item.resource, resource);
  await a.activate({ ...item("a"), label: "Updated" });
  assertEquals(c.getSnapshot().selections[0].item.resource, resource);
  await a.activate({ ...item("a"), resource: undefined });
  assertEquals(c.getSnapshot().selections[0].item.resource, undefined);
});

Deno.test("a skipped scope clear keeps the pins made in the new scope", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  c.setScope("two");
  // Pinned while the old scope's clear still waits in the shared queue.
  const b = c.actionsForScope("two");
  const first = b.activate(item("b1"));
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await mine, "superseded");
  assertEquals(await c.clearPreviousScope(), "cleared");
  await first;
  await b.activate(item("b2"));
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["b1", "b2"]);
  assertEquals(c.getSnapshot().desiredSelections.map((s) => s.item.id), ["b1", "b2"]);
});

Deno.test("a skipped immediate scope clear drops the old root's failure without a host write", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  assertEquals(await other.actionsForScope("other").activate(item("theirs")), "context");
  const resource = { uri: "local:x", mimeType: "text/plain", bytes: new Uint8Array(21) };
  assertEquals(await a.activate({ ...item("big"), resource }), "none");
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(c.getSnapshot().failed, false);
  assertEquals(c.getSnapshot().error, null);
  assertEquals(h.calls.length, 3);
});

Deno.test("a skipped deferred scope clear drops the old root's failure but keeps a newer one", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const resource = { uri: "local:x", mimeType: "text/plain", bytes: new Uint8Array(21) };
  assertEquals(await a.activate({ ...item("big"), resource }), "none");
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  c.setScope("two");
  gate.resolve({});
  await theirs;
  await mine;
  assertEquals(await c.clearPreviousScope(), "cleared");
  assertEquals(c.getSnapshot().failed, false);
  // A failure raised by the new root after the clear is not erased.
  assertEquals(await c.actionsForScope("two").activate({ ...item("big2"), resource }), "none");
  assertEquals(c.getSnapshot().error?.code, "resource-too-large");
});

Deno.test("a subscriber pinning in the new root during a scope change is queued behind cleanup", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  let pinned: Promise<unknown> | undefined;
  c.subscribe((s) => {
    if (!pinned && s.desiredSelections.length === 0) {
      pinned = c.actionsForScope("two").activate(item("fresh"));
    }
  });
  c.setScope("two");
  gate.resolve({});
  await theirs;
  await mine;
  await c.clearPreviousScope();
  await pinned;
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["fresh"]);
  const last = h.calls[h.calls.length - 1] as { structuredContent?: unknown };
  assertEquals(JSON.stringify(last).includes("fresh"), true);
});

Deno.test("disposal invalidates the view's queued pin so it cannot overwrite another view's pin", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  const close = c.dispose();
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await mine, "superseded");
  assertEquals(await close, "cleared");
  // Neither the queued pin nor a replacement clear reached the host.
  assertEquals(h.calls.length, 3);
});

Deno.test("disposal still clears a pin already sent when the view closes", async () => {
  const h = sharedHost();
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const gate = h.gate(1);
  const pin = c.actionsForScope("one").activate(item("a"));
  await tick();
  const close = c.dispose();
  gate.resolve({});
  assertEquals(await pin, "superseded");
  assertEquals(await close, "cleared");
  assertEquals(h.calls.length, 2);
  assertEquals(c.getSnapshot().selections, []);
});

Deno.test("a subscriber restoring a pin while a preview is cancelled by a root change keeps it", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  assertEquals(await other.actionsForScope("other").activate(item("theirs")), "context");
  a.previewToggle(item("p"));
  let restored = false;
  let pinned: Promise<unknown> | undefined;
  c.subscribe(() => {
    // Guard before calling: activate() notifies subscribers synchronously.
    if (!restored && c.scopeVersion() === 1) {
      restored = true;
      pinned = c.actionsForScope("two").activate(item("fresh"));
    }
  });
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "cleared");
  await pinned;
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["fresh"]);
  assertEquals(c.getSnapshot().desiredSelections.map((s) => s.item.id), ["fresh"]);
  const last = h.calls[h.calls.length - 1] as { structuredContent?: unknown };
  assertEquals(JSON.stringify(last).includes("fresh"), true);
});

Deno.test("a subscriber's new-root validation error survives the old root's cleanup", async () => {
  const h = sharedHost();
  const c = createActiveContextController(
    h.app,
    "one",
    createActiveContextPolicy({ ...config, maxSnapshotBytes: 200 }),
  );
  // Too large for one snapshot: rejected before any request, yet kept as intent.
  assertEquals(await c.actionsForScope("one").select([item("a"), item("b"), item("c")]), "error");
  assertEquals(c.getSnapshot().desiredSelections.length, 3);
  assertEquals(h.calls.length, 0);
  const resource = { uri: "local:x", mimeType: "text/plain", bytes: new Uint8Array(21) };
  let attempt: Promise<unknown> | undefined;
  let tried = false;
  c.subscribe(() => {
    if (!tried && c.scopeVersion() === 1 && c.getSnapshot().desiredSelections.length === 0) {
      tried = true;
      attempt = c.actionsForScope("two").activate({ ...item("big2"), resource });
    }
  });
  c.setScope("two");
  await c.clearPreviousScope();
  assertEquals(await attempt, "none");
  assertEquals(c.getSnapshot().error?.code, "resource-too-large");
  assertEquals(c.getSnapshot().failed, true);
});

Deno.test("a nested root change keeps the latest cleanup promise pending until its ACK", async () => {
  const h = sharedHost();
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  assertEquals(await c.actionsForScope("one").activate(item("a")), "context");
  const gate = h.gate(2);
  let redirected = false;
  c.subscribe(() => {
    if (!redirected && c.scopeVersion() === 1) {
      redirected = true;
      c.setScope("fallback");
    }
  });
  c.setScope("two");
  const cleanup = c.clearPreviousScope()!;
  let settled = false;
  cleanup.then(() => settled = true);
  await tick();
  assertEquals(settled, false);
  assertEquals(c.getSnapshot().selections.map((s) => s.item.id), ["a"]);
  gate.resolve({});
  assertEquals(await cleanup, "cleared");
  assertEquals(c.getSnapshot().selections, []);
});

Deno.test("cleanup does not erase another view's acknowledged replacement", async () => {
  for (const dispose of [false, true]) {
    const h = sharedHost();
    const a = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
    const b = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
    assertEquals(await a.actionsForScope("one").activate(item("mine")), "context");
    assertEquals(await b.actionsForScope("other").activate(item("theirs")), "context");
    if (dispose) assertEquals(await a.dispose(), "cleared");
    else {
      a.setScope("two");
      assertEquals(await a.clearPreviousScope(), "cleared");
    }
    assertEquals(h.calls.length, 2);
    assertEquals(b.getSnapshot().selections.map((s) => s.item.id), ["theirs"]);
    assertEquals(a.getSnapshot().selections, []);
  }
});

Deno.test("a queued cleanup that loses ownership drops its stale confirmed chips", async () => {
  const h = sharedHost();
  const a = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const b = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  assertEquals(await a.actionsForScope("one").activate(item("mine")), "context");
  const gate = h.gate(2);
  const theirs = b.actionsForScope("other").activate(item("theirs"));
  a.setScope("two");
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await a.clearPreviousScope(), "cleared");
  assertEquals(h.calls.length, 2);
  assertEquals(a.getSnapshot().selections, []);
});

Deno.test("an old failure is reset in the scope transaction, so a subscriber cannot retry it", async () => {
  const h = sharedHost();
  const { c, a } = await emptyAcknowledged(h);
  const other = createActiveContextController(h.app, "other", createActiveContextPolicy(config));
  const resource = { uri: "local:x", mimeType: "text/plain", bytes: new Uint8Array(21) };
  assertEquals(await a.activate({ ...item("big"), resource }), "none");
  assertEquals(c.getSnapshot().failed, true);
  const gate = h.gate(3);
  const theirs = other.actionsForScope("other").activate(item("theirs"));
  const mine = a.activate(item("mine"));
  const seen: boolean[] = [];
  let retried = false;
  c.subscribe((s) => {
    seen.push(s.failed);
    if (s.failed && !retried) {
      retried = true;
      c.retry();
    }
  });
  c.setScope("two");
  gate.resolve({});
  assertEquals(await theirs, "context");
  assertEquals(await mine, "superseded");
  await c.clearPreviousScope();
  await c.settled();
  assertEquals(seen.includes(true), false);
  assertEquals(h.calls.length, 3);
  assertEquals(other.getSnapshot().selections.map((s) => s.item.id), ["theirs"]);
});

Deno.test("a late error from the old scope does not mark the new scope failed", async () => {
  const h = sharedHost();
  const gate = h.gate(1);
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const pin = c.actionsForScope("one").activate(item("a"));
  await tick();
  c.setScope("two");
  gate.resolve({ isError: true });
  await pin;
  assertEquals(c.getSnapshot().failed, false);
  await c.clearPreviousScope();
  assertEquals(c.getSnapshot().failed, false);
  assertEquals(c.getSnapshot().error, null);
});

const oversized = {
  uri: "local:x",
  mimeType: "text/plain",
  bytes: new Uint8Array(21),
};

Deno.test("an unsupported cleanup keeps conversation actions blocked while the old context may remain", async () => {
  const h = sharedHost();
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const a = c.actionsForScope("one");
  assertEquals(await a.activate(item("a")), "context");
  assertEquals(await a.activate({ ...item("big"), resource: oversized }), "none");
  h.capabilities(false);
  c.setScope("two");
  assertEquals(await c.clearPreviousScope(), "unsupported");
  h.capabilities(true);
  let sent = 0;
  const next = c.actionsForScope("two");
  assertEquals(await next.runConversation(() => sent++, Promise.resolve(true)), false);
  assertEquals(sent, 0);
  // A retry that reaches the host replaces the old context and unblocks.
  assertEquals(await c.retry(), "cleared");
  assertEquals(await next.runConversation(() => sent++, Promise.resolve(true)), true);
  assertEquals(sent, 1);
});

Deno.test("disposal resets the previous failure before its first notification", async () => {
  const h = sharedHost();
  const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
  const a = c.actionsForScope("one");
  assertEquals(await a.activate(item("a")), "context");
  assertEquals(await a.activate({ ...item("big"), resource: oversized }), "none");
  assertEquals(c.getSnapshot().failed, true);
  const gate = h.gate(2);
  const seen: boolean[] = [];
  c.subscribe((s) => seen.push(s.failed));
  const disposal = c.dispose();
  assertEquals(seen[0], false);
  gate.resolve({});
  assertEquals(await disposal, "cleared");
  assertEquals(seen.includes(true), false);
});

Deno.test("a disposed controller leaves the App ledger once its teardown settles, even on failure", async () => {
  const h = sharedHost();
  for (let i = 0; i < 3; i++) {
    const c = createActiveContextController(h.app, "one", createActiveContextPolicy(config));
    const pin = c.actionsForScope("one").activate(item("a"));
    await tick();
    h.app.updateModelContext = () => Promise.reject(new Error("timeout"));
    await pin;
    await c.dispose();
  }
  assertEquals(activeContextOwnerCount(h.app), 0);
});
