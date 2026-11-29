/** Tests the generated browser event bus with a small DOM/postMessage harness. */

import { assert, assertEquals } from "@std/assert";
import { buildCompositeUi } from "../../../core/composer/composer.ts";
import { resolveRendererSlots } from "../html-generator.ts";
import { generateEventBusScript } from "./event-bus.ts";

interface PostedMessage {
  readonly message: unknown;
  readonly targetOrigin: string;
}

class FakeChildWindow {
  readonly posts: PostedMessage[] = [];

  postMessage(message: unknown, targetOrigin: string): void {
    this.posts.push({ message, targetOrigin });
  }
}

interface FakeIframe {
  readonly dataset: { readonly slot: string };
  readonly contentWindow: FakeChildWindow;
  getBoundingClientRect?(): { width: number; height: number };
}

interface FakeMessageEvent {
  readonly data: unknown;
  readonly source: FakeChildWindow;
  readonly origin: string;
}

type MessageListener = (event: FakeMessageEvent) => void;

function createHarness(
  script: string,
  iframes: readonly FakeIframe[],
  fetchFn: (input: string, init: RequestInit) => Promise<unknown>,
  prefersDark = false,
): {
  emit(source: FakeChildWindow, data: unknown, origin?: string): void;
  resizePanel(child: FakeChildWindow): void;
  runTimers(): void;
  readonly warnings: unknown[][];
} {
  const listeners: MessageListener[] = [];
  const observed = new Map<FakeIframe, () => void>();
  const timers: (() => void)[] = [];
  const fakeWindow = {
    setTimeout: (callback: () => void) => timers.push(callback),
    matchMedia: () => ({ matches: prefersDark }),
    ResizeObserver: class {
      constructor(private callback: (entries: { target: FakeIframe }[]) => void) {}
      observe(iframe: FakeIframe) {
        observed.set(iframe, () => this.callback([{ target: iframe }]));
      }
    },
    addEventListener(type: string, listener: MessageListener) {
      if (type === "message") listeners.push(listener);
    },
  };
  const fakeDocument = {
    body: { classList: { contains: () => false } },
    documentElement: { classList: { contains: () => false } },
    querySelectorAll(selector: string): readonly FakeIframe[] {
      return selector === "iframe[data-slot]" ? iframes : [];
    },
  };
  const warnings: unknown[][] = [];
  const silentConsole = {
    debug: () => {},
    log: () => {},
    warn: (...args: unknown[]) => warnings.push(args),
  };

  const run = new Function("window", "document", "fetch", "console", script) as (
    window: typeof fakeWindow,
    document: typeof fakeDocument,
    fetch: (input: string, init: RequestInit) => Promise<unknown>,
    console: typeof silentConsole,
  ) => void;
  run(fakeWindow, fakeDocument, fetchFn, silentConsole);

  return {
    warnings,
    runTimers() {
      for (const timer of timers.splice(0)) timer();
    },
    emit(source, data, origin = "http://legacy-slot.test") {
      for (const listener of listeners) listener({ source, data, origin });
    },
    resizePanel(child: FakeChildWindow) {
      const frame = iframes.find((iframe) => iframe.contentWindow === child);
      assert(frame && observed.has(frame), "host must observe each mounted iframe");
      observed.get(frame)!();
    },
  };
}

function findPost(
  source: FakeChildWindow,
  predicate: (message: Record<string, unknown>) => boolean,
): Record<string, unknown> | undefined {
  for (const post of source.posts) {
    if (typeof post.message === "object" && post.message !== null) {
      const message = post.message as Record<string, unknown>;
      if (predicate(message)) return message;
    }
  }
  return undefined;
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

Deno.test("a mounted viewer supplies its natural height at each width", () => {
  const child = new FakeChildWindow();
  const properties = new Map<string, string>();
  const style = {
    getPropertyValue: (name: string) => properties.get(name) ?? "",
    setProperty: (name: string, value: string) => properties.set(name, value),
  };
  let width = 380;
  const frame = {
    dataset: { slot: "0" },
    contentWindow: child,
    getBoundingClientRect: () => ({ width, height: 275 }),
    closest: () => ({ style }),
  };
  const descriptor = buildCompositeUi([{ source: "stock", resourceUri: "ui://stock", slot: 0 }]);
  const harness = createHarness(
    generateEventBusScript(descriptor),
    [frame],
    () => Promise.reject(new Error("not used")),
  );
  harness.emit(child, { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
  const initial = child.posts[0].message as {
    result: { hostContext: { containerDimensions: unknown } };
  };
  assertEquals(initial.result.hostContext.containerDimensions, { width: 380, maxHeight: 2400 });
  for (const height of [274.6, -1, "auto"]) {
    harness.emit(child, {
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { width: 800, height },
    });
  }
  assertEquals([...properties], [["--compose-native-height", "275px"]]);
  width = 640;
  harness.resizePanel(child);
  const update = child.posts.at(-1)?.message as { params: { containerDimensions: unknown } };
  assertEquals(update.params.containerDimensions, { width: 640, maxHeight: 2400 });
});

interface FakeViewer {
  readonly classList: { contains(name: string): boolean };
  readonly style: {
    getPropertyValue(name: string): string;
    setProperty(name: string, value: string): void;
  };
  readonly parentElement: FakeBoard;
  readonly properties: Map<string, string>;
  getBoundingClientRect(): { width: number; height: number };
}

interface FakeBoard {
  children: FakeViewer[];
  readonly attributes: Set<string>;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void, options?: unknown): void;
  fire(type: string): void;
}

/** A board whose viewers fill template tracks of the given heights. */
function mountBoard(trackHeights: readonly number[], options: { embedded?: boolean } = {}) {
  let frameWidth = 380;
  const attributes = new Set<string>();
  if (options.embedded) attributes.add("data-compose-card-pending");
  const listeners = new Map<string, () => void>();
  const board: FakeBoard = {
    children: [],
    attributes,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name) => void attributes.add(name),
    addEventListener: (type, listener) => void listeners.set(type, listener),
    fire: (type) => listeners.get(type)?.(),
  };
  board.children = trackHeights.map((trackHeight) => {
    const properties = new Map<string, string>();
    return {
      classList: { contains: (name: string) => name === "compose-viewer" },
      style: {
        getPropertyValue: (name: string) => properties.get(name) ?? "",
        setProperty: (name: string, value: string) => void properties.set(name, value),
      },
      parentElement: board,
      properties,
      getBoundingClientRect: () => ({ width: 380, height: trackHeight }),
    };
  });
  const children = board.children.map(() => new FakeChildWindow());
  const descriptor = buildCompositeUi(
    trackHeights.map((_, slot) => ({ source: `v${slot}`, resourceUri: `ui://v${slot}`, slot })),
  );
  const harness = createHarness(
    generateEventBusScript(descriptor),
    board.children.map((viewer, slot) => ({
      dataset: { slot: String(slot) },
      contentWindow: children[slot],
      getBoundingClientRect: () => ({ width: frameWidth, height: 450 }),
      closest: () => viewer,
    })),
    () => Promise.reject(new Error("not used")),
  );
  for (const child of children) {
    harness.emit(child, { jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} });
  }
  return {
    board,
    harness,
    report(slot: number, height: unknown) {
      harness.emit(children[slot], {
        jsonrpc: "2.0",
        method: "ui/notifications/size-changed",
        params: { height },
      });
      return board.children[slot].properties.get("--compose-native-height");
    },
    setWidth(width: number) {
      frameWidth = width;
    },
    reinitialize(slot: number) {
      harness.emit(children[slot], {
        jsonrpc: "2.0",
        id: "reinit",
        method: "ui/initialize",
        params: {},
      });
    },
    codes: () =>
      harness.warnings.map(([, detail]) => (detail as { code?: string } | undefined)?.code),
  };
}

Deno.test("a viewer cannot claim more than the advertised maximum height", () => {
  const { report, harness } = mountBoard([450]);
  assertEquals(report(0, Infinity), undefined);
  assertEquals(report(0, 1e12), "2400px");
  assertEquals(report(0, 1e12), "2400px");
  assertEquals(harness.warnings, [[
    "[mcp-compose] Viewer height capped",
    { code: "VIEWER_HEIGHT_CAPPED", slot: 0, reported: 1e12, max: 2400 },
  ]]);
  assertEquals(report(0, 640), "640px");
});

Deno.test("a viewer that grows with its own frame returns to its height before the loop", () => {
  const { report, reinitialize, harness, codes } = mountBoard([450]);
  // min-height: 100vh plus 32 px of padding: each report is the frame plus 32.
  assertEquals([824, 856, 888, 920].map((height) => report(0, height)), [
    "824px",
    "856px",
    "888px",
    "824px",
  ]);
  // The rollback is a probe: only the viewer's echo of it proves the loop.
  assertEquals(codes(), []);
  assertEquals(report(0, 856), "824px");
  assertEquals(harness.warnings.at(-1), [
    "[mcp-compose] Viewer height feedback loop stopped",
    { code: "VIEWER_HEIGHT_LOOP", slot: 0, height: 824, growth: 32 },
  ]);
  // Later echoes are ignored; growth of another size is content again.
  harness.runTimers();
  assertEquals(report(0, 856), "824px");
  assertEquals(report(0, 857), "824px");
  assertEquals(report(0, 1100), "1100px");
  assertEquals(report(0, 600), "600px");
  assertEquals(codes(), ["VIEWER_HEIGHT_LOOP"]);

  // A reloaded viewer is a new document with no loop history.
  report(0, 632);
  report(0, 664);
  reinitialize(0);
  assertEquals(report(0, 696), "696px");
  assertEquals(report(0, 728), "728px");
  assertEquals(codes(), ["VIEWER_HEIGHT_LOOP"]);
});

Deno.test("a list gaining equal rows is content: silence after the rollback applies its height", () => {
  const { report, harness, codes } = mountBoard([450]);
  assertEquals([300, 340, 380, 420].map((height) => report(0, height)), [
    "300px",
    "340px",
    "380px",
    "300px",
  ]);
  // The SDK reports only when the measured content changes: nothing follows.
  harness.runTimers();
  assertEquals(report(0, 420), "420px");
  assertEquals(report(0, 460), "460px");
  assertEquals(codes(), []);
});

Deno.test("duplicate reports neither reset the growth streak nor defeat the loop", () => {
  const { report, harness, codes } = mountBoard([450]);
  const sent = [482, 482, 514, 514, 546, 546, 578, 578].map((height) => report(0, height));
  assertEquals(sent.at(-1), "482px");
  assertEquals(codes(), []);
  // The rolled-back viewer reports its new frame plus 32 px, twice.
  assertEquals([514, 514, 515].map((height) => report(0, height)), ["482px", "482px", "482px"]);
  assertEquals(codes(), ["VIEWER_HEIGHT_LOOP"]);
  harness.runTimers();
  assertEquals(report(0, 514), "482px");
});

Deno.test("a report during the probe that is not the echo is content", () => {
  const { report, harness } = mountBoard([450]);
  [824, 856, 888, 920].forEach((height) => report(0, height));
  assertEquals(report(0, 1000), "1000px");
  harness.runTimers();
  assertEquals(report(0, 1000), "1000px");
});

Deno.test("an embedded board keeps its frame until the outer host accepts, then applies buffered heights", () => {
  const { board, report, harness } = mountBoard([450, 520], { embedded: true });
  assertEquals(report(0, 280), undefined);
  assertEquals(report(0, 240), undefined);
  assertEquals(report(1, 260), undefined);
  assertEquals(board.attributes.has("data-compose-intrinsic"), false);
  board.attributes.delete("data-compose-card-pending");
  board.fire("compose-card-ready");
  assertEquals(board.attributes.has("data-compose-intrinsic"), true);
  assertEquals(
    board.children.map((viewer) => viewer.properties.get("--compose-native-height")),
    ["240px", "260px"],
  );
  assertEquals(report(0, 300), "300px");
  assertEquals(harness.warnings, []);
});

Deno.test("content that grows by different amounts is never treated as a loop", () => {
  const { report, codes } = mountBoard([450]);
  assertEquals([300, 340, 420, 430, 431].map((height) => report(0, height)), [
    "300px",
    "340px",
    "420px",
    "430px",
    "431px",
  ]);
  assertEquals(codes(), []);
});

Deno.test("viewers that never report keep their template height in an intrinsic board", () => {
  const { board, report } = mountBoard([450, 520, 150]);
  assertEquals(board.attributes.has("data-compose-intrinsic"), false);
  assertEquals(report(0, 300), "300px");
  assertEquals(board.attributes.has("data-compose-intrinsic"), true);
  const pinned = board.children.map((viewer) => viewer.properties.get("--compose-template-height"));
  // A track at or below the 200 px fallback keeps the fallback.
  assertEquals(pinned, ["450px", "520px", undefined]);
  // A viewer that reports later uses its own height; the pin stays a fallback.
  assertEquals(report(1, 380), "380px");
  assertEquals(board.children[1].properties.get("--compose-template-height"), "520px");
});

Deno.test("generated event bus rejects unsupported ui/message requests without false success", () => {
  const descriptor = buildCompositeUi(
    [{ source: "console_snapshot", resourceUri: "ui://console/snapshot", slot: 0 }],
    { layout: "stack" },
  );
  const expectedOrigin = "http://127.0.0.1:45678";
  const slots = resolveRendererSlots(descriptor, {
    slots: { 0: { iframeSrc: `${expectedOrigin}/ui`, expectedOrigin } },
  });
  const child = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, slots),
    [{ dataset: { slot: "0" }, contentWindow: child }],
    () => Promise.reject(new Error("not used")),
  );
  const params = { role: "user", content: [{ type: "text", text: "Explain this result" }] };

  harness.emit(
    child,
    { jsonrpc: "2.0", id: "initialize", method: "ui/initialize", params: {} },
    expectedOrigin,
  );
  harness.emit(
    child,
    { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
    expectedOrigin,
  );
  child.posts.length = 0;

  // Même un viewer qui ignore les capacités doit recevoir un refus explicite.
  for (const id of ["message-request", 0]) {
    harness.emit(child, { jsonrpc: "2.0", id, method: "ui/message", params }, expectedOrigin);
    assertEquals(child.posts.at(-1), {
      message: {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "[mcp-compose] ui/message is not supported" },
      },
      targetOrigin: expectedOrigin,
    });
  }
  assertEquals(child.posts.length, 2);

  // Une notification sans identifiant ne reçoit aucune réponse JSON-RPC.
  harness.emit(child, { jsonrpc: "2.0", method: "ui/message", params }, expectedOrigin);
  assertEquals(child.posts.length, 2);
});

Deno.test("generated event bus hosts slot-local MCP Apps lifecycle and proxy", async () => {
  const descriptor = buildCompositeUi(
    [
      { source: "console_snapshot", resourceUri: "ui://console/snapshot", slot: 0 },
      { source: "requirements_trace", resourceUri: "ui://syson/trace", slot: 1 },
    ],
    {
      layout: "stack",
      sync: [{
        from: "console_snapshot",
        event: "filter",
        to: "requirements_trace",
        action: "refresh",
      }],
    },
  );
  const initialResult = {
    content: [{ type: "text", text: '{"status":"ready"}' }],
    structuredContent: { runs: [{ id: "run-1", status: "healthy" }] },
    _meta: { ui: { resourceUri: "ui://console/snapshot" } },
    isError: false,
  };
  const slots = resolveRendererSlots(descriptor, {
    slots: {
      0: {
        iframeSrc: "/ui/0",
        capabilities: { serverTools: true, serverResources: true },
        initialToolResult: initialResult,
      },
      1: { iframeSrc: "/ui/1" },
    },
  });
  const child0 = new FakeChildWindow();
  const child1 = new FakeChildWindow();
  const fetchCalls: Array<{ input: string; init: RequestInit }> = [];
  const harness = createHarness(
    generateEventBusScript(descriptor, slots),
    [
      { dataset: { slot: "0" }, contentWindow: child0 },
      { dataset: { slot: "1" }, contentWindow: child1 },
    ],
    (input, init) => {
      fetchCalls.push({ input, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            jsonrpc: "2.0",
            id: "proxy-may-not-change-client-id",
            result: {
              content: [{ type: "text", text: "proxied" }],
              structuredContent: { ok: true },
            },
          }),
      });
    },
  );

  harness.emit(child0, { jsonrpc: "2.0", id: "init-0", method: "ui/initialize", params: {} });
  harness.emit(child1, { jsonrpc: "2.0", id: "init-1", method: "ui/initialize", params: {} });

  const firstHandshake = findPost(child0, (message) => message.id === "init-0");
  const secondHandshake = findPost(child1, (message) => message.id === "init-1");
  assert(firstHandshake);
  assert(secondHandshake);
  const firstCapabilities = (firstHandshake.result as Record<string, unknown>)
    .hostCapabilities as Record<string, unknown>;
  const secondCapabilities = (secondHandshake.result as Record<string, unknown>)
    .hostCapabilities as Record<string, unknown>;
  // Aucune livraison au modèle : ni le slot interactif ni le slot statique n'annonce message.
  assertEquals("message" in firstCapabilities, false);
  assertEquals("message" in secondCapabilities, false);
  assert("serverTools" in firstCapabilities);
  assert("serverResources" in firstCapabilities);
  assertEquals("serverTools" in secondCapabilities, false);
  assertEquals("serverResources" in secondCapabilities, false);
  assertEquals(
    findPost(child0, (message) => message.method === "ui/notifications/tool-result"),
    undefined,
  );

  // The result must not be sent until after the MCP Apps initialized notification.
  harness.emit(child0, { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  harness.emit(child0, { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  const deliveredInitialResult = findPost(
    child0,
    (message) => message.method === "ui/notifications/tool-result",
  );
  assert(deliveredInitialResult);
  assertEquals(deliveredInitialResult.params, initialResult);
  assertEquals(
    child0.posts.filter((post) =>
      (post.message as Record<string, unknown>).method === "ui/notifications/tool-result"
    ).length,
    1,
  );

  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "tool-request",
    method: "tools/call",
    params: { name: "console_refresh", arguments: { runId: "run-1" } },
  });
  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "resource-request",
    method: "resources/read",
    params: { uri: "ui://console/other" },
  });
  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "tools-list-request",
    method: "tools/list",
    params: {},
  });
  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "resources-list-request",
    method: "resources/list",
    params: {},
  });
  await flushPromises();

  assertEquals(fetchCalls.length, 4);
  assertEquals(fetchCalls[0].input, "/api/slots/0/mcp");
  assertEquals(JSON.parse(String(fetchCalls[0].init.body)), {
    jsonrpc: "2.0",
    id: "tool-request",
    method: "tools/call",
    params: { name: "console_refresh", arguments: { runId: "run-1" } },
  });
  assertEquals(fetchCalls[1].input, "/api/slots/0/mcp");
  assertEquals(JSON.parse(String(fetchCalls[1].init.body)), {
    jsonrpc: "2.0",
    id: "resource-request",
    method: "resources/read",
    params: { uri: "ui://console/other" },
  });
  assertEquals(JSON.parse(String(fetchCalls[2].init.body)), {
    jsonrpc: "2.0",
    id: "tools-list-request",
    method: "tools/list",
    params: {},
  });
  assertEquals(JSON.parse(String(fetchCalls[3].init.body)), {
    jsonrpc: "2.0",
    id: "resources-list-request",
    method: "resources/list",
    params: {},
  });
  assertEquals(
    findPost(child0, (message) => message.id === "tool-request")?.result,
    { content: [{ type: "text", text: "proxied" }], structuredContent: { ok: true } },
  );
  assertEquals(
    findPost(child0, (message) => message.id === "resource-request")?.result,
    { content: [{ type: "text", text: "proxied" }], structuredContent: { ok: true } },
  );
  assertEquals(
    findPost(child0, (message) => message.id === "tools-list-request")?.result,
    { content: [{ type: "text", text: "proxied" }], structuredContent: { ok: true } },
  );
  assertEquals(
    findPost(child0, (message) => message.id === "resources-list-request")?.result,
    { content: [{ type: "text", text: "proxied" }], structuredContent: { ok: true } },
  );

  harness.emit(child1, {
    jsonrpc: "2.0",
    id: "blocked-tool",
    method: "tools/call",
    params: { name: "console_refresh", arguments: {} },
  });
  assertEquals(fetchCalls.length, 4);
  assertEquals(
    (findPost(child1, (message) => message.id === "blocked-tool")?.error as Record<string, unknown>)
      .code,
    -32601,
  );

  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "display-mode",
    method: "ui/request-display-mode",
    params: { mode: "fullscreen" },
  });
  assertEquals(findPost(child0, (message) => message.id === "display-mode")?.result, {
    mode: "inline",
  });

  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "size-ack",
    method: "ui/notifications/size-changed",
    params: { width: 640, height: 480 },
  });
  assertEquals(findPost(child0, (message) => message.id === "size-ack")?.result, {});

  harness.emit(child0, {
    jsonrpc: "2.0",
    id: "compose-event",
    method: "ui/compose/event",
    params: { event: "filter", data: { requirementId: "REQ-1" } },
  });
  assertEquals(
    findPost(child1, (message) => message.method === "ui/compose/event")?.params,
    {
      action: "refresh",
      data: { requirementId: "REQ-1" },
      sourceSlot: 0,
      sharedContext: {},
    },
  );
});

Deno.test("generated event bus ignores unknown windows", () => {
  const descriptor = buildCompositeUi(
    [{ source: "console_snapshot", resourceUri: "ui://console/snapshot", slot: 0 }],
    { layout: "stack" },
  );
  const child = new FakeChildWindow();
  const stranger = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [{ dataset: { slot: "0" }, contentWindow: child }],
    () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ jsonrpc: "2.0", result: {} }),
      }),
  );

  harness.emit(stranger, { jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} });

  assertEquals(stranger.posts.length, 0);
});

Deno.test("generated event bus rejects a navigated WindowProxy with the wrong origin", async () => {
  const descriptor = buildCompositeUi(
    [{ source: "console_snapshot", resourceUri: "ui://console/snapshot", slot: 0 }],
    { layout: "stack" },
  );
  const expectedOrigin = "http://127.0.0.1:49152";
  const initialResult = { structuredContent: { runId: "run-1" } };
  const slots = resolveRendererSlots(descriptor, {
    slots: {
      0: {
        iframeSrc: `${expectedOrigin}/ui`,
        expectedOrigin,
        capabilities: { serverTools: true },
        initialToolResult: initialResult,
      },
    },
  });
  const child = new FakeChildWindow();
  const fetchCalls: Array<{ input: string; init: RequestInit }> = [];
  const harness = createHarness(
    generateEventBusScript(descriptor, slots),
    [{ dataset: { slot: "0" }, contentWindow: child }],
    (input, init) => {
      fetchCalls.push({ input, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ jsonrpc: "2.0", result: { ok: true } }),
      });
    },
  );

  // The real App document completes its initial handshake. The reply is
  // constrained to the exact child origin, not a wildcard.
  harness.emit(
    child,
    { jsonrpc: "2.0", id: "initialize", method: "ui/initialize", params: {} },
    expectedOrigin,
  );
  const handshakePost = child.posts.find((post) =>
    (post.message as Record<string, unknown>).id === "initialize"
  );
  assertEquals(handshakePost?.targetOrigin, expectedOrigin);

  // The same WindowProxy is retained when an iframe navigates. A document at
  // another origin must not receive hydration data or drive the local proxy.
  harness.emit(
    child,
    { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
    "https://evil.example",
  );
  harness.emit(
    child,
    {
      jsonrpc: "2.0",
      id: "evil-tool-call",
      method: "tools/call",
      params: { name: "console_refresh", arguments: {} },
    },
    "https://evil.example",
  );
  await flushPromises();
  assertEquals(fetchCalls.length, 0);
  assertEquals(
    findPost(child, (message) => message.method === "ui/notifications/tool-result"),
    undefined,
  );
  assertEquals(findPost(child, (message) => message.id === "evil-tool-call"), undefined);

  // The original document still works and receives every host response at the
  // pinned origin.
  harness.emit(
    child,
    { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
    expectedOrigin,
  );
  const initialPost = child.posts.find((post) =>
    (post.message as Record<string, unknown>).method === "ui/notifications/tool-result"
  );
  assertEquals(initialPost?.targetOrigin, expectedOrigin);
  assertEquals((initialPost?.message as Record<string, unknown>).params, initialResult);

  harness.emit(
    child,
    {
      jsonrpc: "2.0",
      id: "trusted-tool-call",
      method: "tools/call",
      params: { name: "console_refresh", arguments: {} },
    },
    expectedOrigin,
  );
  await flushPromises();
  assertEquals(fetchCalls.length, 1);
  const toolResponse = child.posts.find((post) =>
    (post.message as Record<string, unknown>).id === "trusted-tool-call"
  );
  assertEquals(toolResponse?.targetOrigin, expectedOrigin);
});

Deno.test("generated event bus negotiates component surfaces, updates dimensions, and keeps compose events", () => {
  const requestedSurface = {
    layout: { type: "grid" as const, columns: 2, gap: "sm" as const },
    components: [
      { id: "status", component: "modelica.status" },
      { id: "metrics", component: "modelica.metrics" },
    ],
  };
  const descriptor = buildCompositeUi(
    [
      {
        componentId: "thermal",
        source: "modelica:simulate",
        resourceUri: "ui://modelica/result",
        slot: 0,
        surface: requestedSurface,
      },
      {
        componentId: "architecture",
        source: "syson:snapshot",
        resourceUri: "ui://syson/diagram",
        slot: 1,
      },
    ],
    {
      layout: "split",
      portSync: [{
        event: "requirement.select",
        action: "requirement.highlight",
      }],
    },
  );
  let dimensions = { width: 560, height: 340 };
  const thermal = new FakeChildWindow();
  const architecture = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [
      {
        dataset: { slot: "0" },
        contentWindow: thermal,
        getBoundingClientRect: () => dimensions,
      },
      {
        dataset: { slot: "1" },
        contentWindow: architecture,
        getBoundingClientRect: () => ({ width: 560, height: 340 }),
      },
    ],
    () => Promise.reject(new Error("not used")),
  );

  harness.emit(thermal, {
    jsonrpc: "2.0",
    id: "thermal-init",
    method: "ui/initialize",
    params: {
      appInfo: { name: "thermal", version: "1.0.0" },
      protocolVersion: "2026-01-26",
      appCapabilities: {
        experimental: {
          "io.casys.mcp.view-components/v1": {
            components: {
              "modelica.status": {
                title: "Status",
                events: { emits: ["requirement.select"] },
              },
              "modelica.metrics": { title: "Metrics" },
              "modelica.provenance": { title: "Provenance" },
            },
            defaultSurface: {
              layout: { type: "stack" },
              components: [
                { id: "status", component: "modelica.status" },
                { id: "metrics", component: "modelica.metrics" },
                { id: "provenance", component: "modelica.provenance" },
              ],
            },
          },
        },
      },
    },
  });
  harness.emit(architecture, {
    jsonrpc: "2.0",
    id: "architecture-init",
    method: "ui/initialize",
    params: {
      appCapabilities: {
        experimental: {
          "io.casys.mcp.view-components/v1": {
            components: {
              "syson.diagram": {
                title: "Diagram",
                events: { accepts: ["requirement.highlight"] },
              },
            },
            defaultSurface: {
              layout: { type: "stack" },
              components: [{ id: "diagram", component: "syson.diagram" }],
            },
          },
        },
      },
    },
  });

  const handshake = findPost(thermal, (message) => message.id === "thermal-init");
  const result = handshake?.result as Record<string, unknown>;
  const capabilities = result.hostCapabilities as Record<string, unknown>;
  const context = result.hostContext as Record<string, unknown>;
  assertEquals(
    (capabilities.experimental as Record<string, unknown>)[
      "io.casys.mcp.view-components/v1"
    ],
    { version: "1", eventChannel: "ui/compose/event" },
  );
  assertEquals(context.containerDimensions, { width: 560, height: 340 });
  assertEquals(context.theme, "light");
  assertEquals(context["io.casys.mcp.surface/v1"], {
    instanceId: "thermal",
    status: "ready",
    source: "requested",
    surface: requestedSurface,
    eventChannel: "ui/compose/event",
  });

  dimensions = { width: 820, height: 560 };
  harness.resizePanel(thermal);
  const contextChanges = thermal.posts.filter((post) =>
    (post.message as Record<string, unknown>).method ===
      "ui/notifications/host-context-changed"
  );
  const latest = contextChanges.at(-1)?.message as Record<string, unknown>;
  const latestParams = latest.params as Record<string, unknown>;
  assertEquals(latestParams.containerDimensions, { width: 820, height: 560 });
  assertEquals(latestParams["io.casys.mcp.surface/v1"], {
    instanceId: "thermal",
    status: "ready",
    source: "requested",
    surface: requestedSurface,
    eventChannel: "ui/compose/event",
  });

  harness.emit(thermal, {
    jsonrpc: "2.0",
    method: "ui/compose/event",
    params: { event: "requirement.select", data: { id: "REQ-THERMAL-1" } },
  });
  assertEquals(
    findPost(architecture, (message) => message.method === "ui/compose/event")?.params,
    {
      action: "requirement.highlight",
      data: { id: "REQ-THERMAL-1" },
      sourceSlot: 0,
      sharedContext: {},
    },
  );
});

Deno.test("generated event bus does not dynamically route to undeclared component ports", () => {
  const descriptor = buildCompositeUi(
    [
      { source: "cad", resourceUri: "ui://cad/result", slot: 0 },
      { source: "fea", resourceUri: "ui://fea/result", slot: 1 },
    ],
    {
      layout: "split",
      portSync: [{
        event: "semantic.selection.changed",
        action: "semantic.selection.apply",
      }],
    },
  );
  const cad = new FakeChildWindow();
  const fea = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [
      { dataset: { slot: "0" }, contentWindow: cad },
      { dataset: { slot: "1" }, contentWindow: fea },
    ],
    () => Promise.reject(new Error("not used")),
  );
  for (
    const [viewer, name, events] of [
      [cad, "cad.scene", { emits: ["semantic.selection.changed"] }],
      [fea, "calculix.results", { accepts: ["another.action"] }],
    ] as const
  ) {
    harness.emit(viewer, {
      jsonrpc: "2.0",
      id: `${name}-init`,
      method: "ui/initialize",
      params: {
        appCapabilities: {
          experimental: {
            "io.casys.mcp.view-components/v1": {
              components: { [name]: { title: name, events } },
              defaultSurface: {
                layout: { type: "stack" },
                components: [{ id: name, component: name }],
              },
            },
          },
        },
      },
    });
  }

  harness.emit(cad, {
    jsonrpc: "2.0",
    method: "ui/compose/event",
    params: { event: "semantic.selection.changed", data: { id: "face-12" } },
  });

  assertEquals(
    findPost(fea, (message) => message.method === "ui/compose/event"),
    undefined,
  );
});

Deno.test("generated event bus keeps unknown requested components unresolved", () => {
  const descriptor = buildCompositeUi(
    [{
      componentId: "thermal",
      source: "modelica:simulate",
      resourceUri: "ui://modelica/result",
      slot: 0,
      surface: {
        layout: { type: "stack" },
        components: [{ id: "chart", component: "modelica.chart" }],
      },
    }],
    { layout: "stack" },
  );
  const viewer = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [{ dataset: { slot: "0" }, contentWindow: viewer }],
    () => Promise.reject(new Error("not used")),
  );
  harness.emit(viewer, {
    jsonrpc: "2.0",
    id: "viewer-init",
    method: "ui/initialize",
    params: {
      appCapabilities: {
        experimental: {
          "io.casys.mcp.view-components/v1": {
            components: { "modelica.status": { title: "Status" } },
            defaultSurface: {
              layout: { type: "stack" },
              components: [{ id: "status", component: "modelica.status" }],
            },
          },
        },
      },
    },
  });
  const handshake = findPost(viewer, (message) => message.id === "viewer-init");
  const context = (handshake?.result as Record<string, unknown>).hostContext as Record<
    string,
    unknown
  >;
  assertEquals(context["io.casys.mcp.surface/v1"], {
    instanceId: "thermal",
    status: "unresolved",
    reason: "unknown-components",
    missingComponents: ["modelica.chart"],
    eventChannel: "ui/compose/event",
  });
});

Deno.test("generated event bus composes catalogs with no standalone default", () => {
  const requestedSurface = {
    layout: { type: "stack" as const, gap: "sm" as const },
    components: [{ id: "metrics", component: "erpnext.bom.metrics" }],
  };
  const descriptor = buildCompositeUi(
    [{
      componentId: "bom",
      source: "erpnext:bom",
      resourceUri: "ui://erpnext-components/bom",
      slot: 0,
      surface: requestedSurface,
    }],
    { layout: "stack" },
  );
  const viewer = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [{ dataset: { slot: "0" }, contentWindow: viewer }],
    () => Promise.reject(new Error("not used")),
  );
  harness.emit(viewer, {
    jsonrpc: "2.0",
    id: "viewer-init",
    method: "ui/initialize",
    params: {
      appCapabilities: {
        experimental: {
          "io.casys.mcp.view-components/v1": {
            components: {
              "erpnext.bom.metrics": { title: "BOM metrics" },
            },
          },
        },
      },
    },
  });
  const handshake = findPost(viewer, (message) => message.id === "viewer-init");
  const context = (handshake?.result as Record<string, unknown>).hostContext as Record<
    string,
    unknown
  >;
  assertEquals(context["io.casys.mcp.surface/v1"], {
    instanceId: "bom",
    status: "ready",
    source: "requested",
    surface: requestedSurface,
    eventChannel: "ui/compose/event",
  });
});

Deno.test("generated event bus reports when a component-only App is not composed", () => {
  const descriptor = buildCompositeUi(
    [{ source: "erpnext:bom", resourceUri: "ui://erpnext-components/bom", slot: 0 }],
    { layout: "stack" },
  );
  const viewer = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [{ dataset: { slot: "0" }, contentWindow: viewer }],
    () => Promise.reject(new Error("not used")),
  );
  harness.emit(viewer, {
    jsonrpc: "2.0",
    id: "viewer-init",
    method: "ui/initialize",
    params: {
      appCapabilities: {
        experimental: {
          "io.casys.mcp.view-components/v1": {
            components: {
              "erpnext.bom.metrics": { title: "BOM metrics" },
            },
          },
        },
      },
    },
  });
  const handshake = findPost(viewer, (message) => message.id === "viewer-init");
  const context = (handshake?.result as Record<string, unknown>).hostContext as Record<
    string,
    unknown
  >;
  assertEquals(context["io.casys.mcp.surface/v1"], {
    instanceId: "erpnext:bom",
    status: "unresolved",
    reason: "surface-required",
    eventChannel: "ui/compose/event",
  });
});

Deno.test("generated event bus advertises the system dark theme used by its CSS", () => {
  const descriptor = buildCompositeUi(
    [{ source: "viewer", resourceUri: "ui://viewer/main", slot: 0 }],
    { layout: "stack" },
  );
  const viewer = new FakeChildWindow();
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    [{ dataset: { slot: "0" }, contentWindow: viewer }],
    () => Promise.reject(new Error("not used")),
    true,
  );

  harness.emit(viewer, {
    jsonrpc: "2.0",
    id: "viewer-init",
    method: "ui/initialize",
    params: { appCapabilities: {} },
  });

  const handshake = findPost(viewer, (message) => message.id === "viewer-init");
  const context = (handshake?.result as Record<string, unknown>).hostContext as Record<
    string,
    unknown
  >;
  assertEquals(context.theme, "dark");
});

Deno.test("heights buffered while the card is pending never arm the loop detector", () => {
  const { board, report, codes } = mountBoard([450], { embedded: true });
  [300, 340, 380, 420, 340].forEach((height) => report(0, height));
  board.attributes.delete("data-compose-card-pending");
  board.fire("compose-card-ready");
  assertEquals(board.children[0].properties.get("--compose-native-height"), "340px");
  assertEquals(codes(), []);
  assertEquals(report(0, 340), "340px");
  assertEquals(report(0, 380), "380px");
});

Deno.test("a width change ends a height lock", () => {
  const { report, setWidth, codes } = mountBoard([450]);
  [482, 514, 546, 578].forEach((height) => report(0, height));
  assertEquals(report(0, 514), "482px");
  assertEquals(codes(), ["VIEWER_HEIGHT_LOOP"]);
  setWidth(640);
  assertEquals(report(0, 514), "514px");
});

Deno.test("the cap warning fires once while a viewer keeps growing past it", () => {
  const { report, codes } = mountBoard([450]);
  [2400, 2450, 2460, 2470].forEach((height) => report(0, height));
  assertEquals(codes(), ["VIEWER_HEIGHT_CAPPED"]);
});

Deno.test("the cap warning stays once per viewer across width changes", () => {
  const { report, setWidth, codes } = mountBoard([450]);
  report(0, 2500);
  setWidth(640);
  report(0, 2500);
  assertEquals(codes(), ["VIEWER_HEIGHT_CAPPED"]);
});
