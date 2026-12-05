/** Tests the generated browser event bus with a small DOM/postMessage harness. */

import { assert, assertEquals } from "@std/assert";
import {
  defineWidgetLayout,
  defineWidgetSizeContext,
  readWidgetSizeContext,
  WIDGET_SIZE_CONTEXT_KEY,
  type WidgetLayout,
} from "@mcpview/contracts";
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
  readonly warnings: unknown[][];
} {
  const listeners: MessageListener[] = [];
  const observed = new Map<FakeIframe, () => void>();
  const fakeWindow = {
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
    removeProperty(name: string): void;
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
}

/** A board whose viewers fill template tracks of the given heights. */
function mountBoard(trackHeights: readonly number[]) {
  let frameWidth = 380;
  const attributes = new Set<string>();
  const board: FakeBoard = {
    children: [],
    attributes,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name) => void attributes.add(name),
  };
  board.children = trackHeights.map((trackHeight) => {
    const properties = new Map<string, string>();
    return {
      classList: { contains: (name: string) => name === "compose-viewer" },
      style: {
        getPropertyValue: (name: string) => properties.get(name) ?? "",
        setProperty: (name: string, value: string) => void properties.set(name, value),
        removeProperty: (name: string) => void properties.delete(name),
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

Deno.test("viewer reports apply at once, with or without an enclosing handshake", () => {
  const { board, report, harness } = mountBoard([450, 520]);
  assertEquals(report(0, 280), "280px");
  assertEquals(report(1, 260), "260px");
  assertEquals(board.attributes.has("data-compose-intrinsic"), true);
  assertEquals(harness.warnings, []);
});

Deno.test("a board whose host refused the card ignores viewer heights", () => {
  const { board, report } = mountBoard([450]);
  board.attributes.add("data-compose-card-refused");
  assertEquals(report(0, 280), undefined);
  assertEquals(board.attributes.has("data-compose-intrinsic"), false);
});

Deno.test("a viewer that reconnects keeps the height it reported", () => {
  const { report, reinitialize, board } = mountBoard([450]);
  assertEquals(report(0, 730), "730px");
  reinitialize(0);
  assertEquals(board.children[0].properties.get("--compose-native-height"), "730px");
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

Deno.test("equal growth steps are content: every report applies, up to the cap", () => {
  const { report, harness } = mountBoard([450]);
  assertEquals([300, 340, 380, 420, 460].map((height) => report(0, height)), [
    "300px",
    "340px",
    "380px",
    "420px",
    "460px",
  ]);
  assertEquals(harness.warnings, []);
});

Deno.test("a viewer that grows with its own frame stops at the cap", () => {
  const { report, codes, reinitialize } = mountBoard([450]);
  let frame = 450;
  for (let i = 0; i < 100; i++) {
    // min-height: 100vh plus 32 px of padding: each report is the frame plus 32.
    frame = Number.parseInt(report(0, frame + 32)!, 10);
  }
  assertEquals(frame, 2400);
  assertEquals(codes(), ["VIEWER_HEIGHT_CAPPED"]);
  assertEquals(report(0, 600), "600px");
  // A reloaded viewer is warned again if it reaches the cap.
  reinitialize(0);
  report(0, 9000);
  assertEquals(codes(), ["VIEWER_HEIGHT_CAPPED", "VIEWER_HEIGHT_CAPPED"]);
});

Deno.test("the cap warning stays once per viewer across width changes", () => {
  const { report, setWidth, codes } = mountBoard([450]);
  report(0, 2500);
  setWidth(640);
  report(0, 2600);
  assertEquals(codes(), ["VIEWER_HEIGHT_CAPPED"]);
});

// --- Widget presets: ceiling per preset and the host size key ---

interface WidgetViewer extends FakeViewer {
  /** Like linkedom, and unlike a browser, `dataset` does not follow later attribute changes. */
  readonly dataset: { composePanelId: string };
  readonly attributes: Map<string, string>;
  getAttribute(name: string): string | null;
}

/** A board of viewers that may declare a widget layout, each in an iframe of the given width. */
function mountWidgetBoard(children: readonly { layout?: WidgetLayout; width: number }[]) {
  const listeners = new Map<string, (() => void)[]>();
  const attributes = new Set<string>();
  const board = {
    children: [] as WidgetViewer[],
    attributes,
    hasAttribute: (name: string) => attributes.has(name),
    setAttribute: (name: string) => void attributes.add(name),
    addEventListener(type: string, listener: () => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    dispatchEvent(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) listener();
      return true;
    },
  };
  const widths = children.map((child) => child.width);
  board.children = children.map((_, slot) => {
    const properties = new Map<string, string>();
    const attributes = new Map<string, string>();
    return {
      classList: { contains: (name: string) => name === "compose-viewer" },
      style: {
        getPropertyValue: (name: string) => properties.get(name) ?? "",
        setProperty: (name: string, value: string) => void properties.set(name, value),
        removeProperty: (name: string) => void properties.delete(name),
      },
      parentElement: board as unknown as FakeBoard,
      properties,
      dataset: { composePanelId: `v${slot}` },
      attributes,
      getAttribute: (name: string) => attributes.get(name) ?? null,
      getBoundingClientRect: () => ({ width: widths[slot], height: 450 }),
    };
  });
  const windows = children.map(() => new FakeChildWindow());
  const descriptor = buildCompositeUi(
    children.map((child, slot) => ({
      source: `v${slot}`,
      resourceUri: `ui://v${slot}`,
      slot,
      ...(child.layout ? { layout: child.layout } : {}),
    })),
  );
  const harness = createHarness(
    generateEventBusScript(descriptor, resolveRendererSlots(descriptor)),
    board.children.map((viewer, slot) => ({
      dataset: { slot: String(slot) },
      contentWindow: windows[slot],
      getBoundingClientRect: () => ({ width: widths[slot], height: 450 }),
      closest: () => viewer,
    })),
    () => Promise.reject(new Error("not used")),
  );
  const initialize = (slot: number) =>
    harness.emit(windows[slot], {
      jsonrpc: "2.0",
      id: "init",
      method: "ui/initialize",
      params: {},
    });
  windows.forEach((_, slot) => initialize(slot));
  /** Host context of the last handshake or change notification sent to a viewer. */
  function context(slot: number): Record<string, unknown> {
    const message = windows[slot].posts.at(-1)?.message as {
      result?: { hostContext: Record<string, unknown> };
      params?: Record<string, unknown>;
    };
    return (message.result?.hostContext ?? message.params)!;
  }
  return {
    board,
    harness,
    windows,
    context,
    initialize,
    report(slot: number, params: Record<string, unknown>) {
      harness.emit(windows[slot], {
        jsonrpc: "2.0",
        method: "ui/notifications/size-changed",
        params,
      });
      return board.children[slot].properties.get("--compose-native-height");
    },
    /** What the resize controls do: set `data-compose-size`, then announce the change. */
    choose(slot: number, size: string | undefined) {
      const { attributes } = board.children[slot];
      if (size === undefined) attributes.delete("data-compose-size");
      else attributes.set("data-compose-size", size);
      board.dispatchEvent(new Event("compose-panel-size-change"));
    },
    setWidth(slot: number, width: number) {
      widths[slot] = width;
    },
    warnings: () => harness.warnings,
  };
}

const chartLayout = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });
const statLayout = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] });

Deno.test("a widget viewer gets its preset ceiling and size key in the handshake", () => {
  const { context } = mountWidgetBoard([{ layout: chartLayout, width: 380 }]);
  const hostContext = context(0);
  assertEquals(hostContext.containerDimensions, { width: 380, maxHeight: 330 });
  assertEquals(hostContext[WIDGET_SIZE_CONTEXT_KEY], {
    version: 1,
    kind: "chart",
    size: "small",
    width: 380,
    maxHeight: 330,
  });
  // The value is exactly what the contracts reader accepts.
  assertEquals(readWidgetSizeContext(hostContext), defineWidgetSizeContext("chart", "small"));
});

Deno.test("without a chosen size, the nearest preset width gives the size", () => {
  const cases: [WidgetLayout, number, string][] = [
    [chartLayout, 510, "medium"], // Equidistant from 380 and 640: the wider preset.
    [chartLayout, 900, "large"],
    [chartLayout, 200, "small"],
    [statLayout, 640, "medium"], // Stat medium and large share 640 px: the smaller size.
    [statLayout, 1200, "medium"],
  ];
  for (const [layout, width, size] of cases) {
    const { context } = mountWidgetBoard([{ layout, width }]);
    assertEquals(
      (context(0)[WIDGET_SIZE_CONTEXT_KEY] as { size: string }).size,
      size,
      `${layout.kind} at ${width} px`,
    );
  }
});

Deno.test("a chart small that reports 400 px is held at 330 px with one ceiling log", () => {
  const { report, warnings } = mountWidgetBoard([{ layout: chartLayout, width: 380 }]);
  assertEquals(report(0, { height: 400 }), "330px");
  assertEquals(report(0, { height: 420 }), "330px");
  // `field` points to the viewer's layout in the descriptor given to renderComposite.
  assertEquals(warnings(), [[{
    code: "VIEWER_CEILING_REACHED",
    field: "/children/0/layout",
    observed: 400,
    limit: 330,
    unit: "px",
  }]]);
  assertEquals(report(0, { height: 300 }), "300px");
});

Deno.test("stat medium to large keeps 640 px, raises the ceiling and sends the size", () => {
  const { report, choose, context, windows, warnings } = mountWidgetBoard([
    { layout: statLayout, width: 640 },
  ]);
  assertEquals((context(0)[WIDGET_SIZE_CONTEXT_KEY] as { size: string }).size, "medium");
  assertEquals(report(0, { height: 300 }), "160px");
  choose(0, "medium");
  const posts = windows[0].posts.length;
  choose(0, "large");
  assertEquals(windows[0].posts.length, posts + 1);
  const update = windows[0].posts.at(-1)?.message as Record<string, unknown>;
  assertEquals(update.method, "ui/notifications/host-context-changed");
  const params = update.params as Record<string, unknown>;
  assertEquals(params.containerDimensions, { width: 640, maxHeight: 330 });
  assertEquals(params[WIDGET_SIZE_CONTEXT_KEY], defineWidgetSizeContext("stat", "large"));
  // The last reported height applies again under the new ceiling.
  assertEquals(report(0, {}), "300px");
  assertEquals(
    warnings().map(([event]) => (event as { code: string }).code),
    ["VIEWER_CEILING_REACHED"],
  );
  // Back to medium: the height falls to the medium ceiling at once.
  choose(0, "medium");
  assertEquals(report(0, {}), "160px");
});

Deno.test("a size the layout does not declare is ignored", () => {
  const { choose, context } = mountWidgetBoard([
    { layout: defineWidgetLayout({ kind: "chart", sizes: ["small", "medium"] }), width: 380 },
  ]);
  choose(0, "large");
  assertEquals((context(0)[WIDGET_SIZE_CONTEXT_KEY] as { size: string }).size, "small");
  choose(0, "medium");
  assertEquals((context(0)[WIDGET_SIZE_CONTEXT_KEY] as { size: string }).size, "medium");
});

Deno.test("negative, NaN and other invalid heights are ignored with a coded log", () => {
  const { report, warnings } = mountWidgetBoard([{ layout: chartLayout, width: 640 }]);
  assertEquals(report(0, { height: -5 }), undefined);
  assertEquals(report(0, { height: Number.NaN }), undefined);
  assertEquals(report(0, { height: Infinity }), undefined);
  assertEquals(report(0, { height: 0 }), undefined);
  assertEquals(report(0, { height: "auto" }), undefined);
  // A report without a height only carries a width: nothing to log.
  assertEquals(report(0, { width: 600 }), undefined);
  // The same fault is logged once per viewer.
  assertEquals(report(0, { height: -7 }), undefined);
  const field = "/children/0";
  assertEquals(warnings().map(([event]) => event), [
    { code: "VIEWER_HEIGHT_INVALID", field, reason: "not_positive", observed: -5 },
    { code: "VIEWER_HEIGHT_INVALID", field, reason: "not_a_number" },
    { code: "VIEWER_HEIGHT_INVALID", field, reason: "not_finite" },
  ]);
  assertEquals(report(0, { height: 200 }), "200px");
});

Deno.test("a viewer without a layout keeps the 2400 px ceiling and the 0.18 logs", () => {
  const { report, context, warnings } = mountWidgetBoard([
    { layout: chartLayout, width: 380 },
    { width: 380 },
  ]);
  assertEquals(context(1).containerDimensions, { width: 380, maxHeight: 2400 });
  assertEquals(WIDGET_SIZE_CONTEXT_KEY in context(1), false);
  assertEquals(report(1, { height: 3000 }), "2400px");
  assertEquals(report(1, { height: -5 }), "2400px");
  assertEquals(warnings(), [[
    "[mcp-compose] Viewer height capped",
    { code: "VIEWER_HEIGHT_CAPPED", slot: 1, reported: 3000, max: 2400 },
  ]]);
});

Deno.test("a reloaded widget viewer is warned again at its ceiling", () => {
  const { report, initialize, warnings } = mountWidgetBoard([{ layout: chartLayout, width: 380 }]);
  report(0, { height: 400 });
  initialize(0);
  report(0, { height: 500 });
  assertEquals(
    warnings().map(([event]) => (event as { observed: number }).observed),
    [400, 500],
  );
});

Deno.test("log pointers name the viewer by its index in descriptor.children", () => {
  const { report, warnings } = mountWidgetBoard([
    { width: 380 },
    { layout: chartLayout, width: 380 },
  ]);
  report(1, { height: 400 });
  report(1, { height: -1 });
  assertEquals(warnings().map(([event]) => (event as { field: string }).field), [
    "/children/1/layout",
    "/children/1",
  ]);
});
