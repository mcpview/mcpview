import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { MCPTool, ToolHandler } from "@mcpview/server";
import { composeSnippetBoard, readSnippetPanels, SNIPPET_PANELS_META_KEY } from "./board.ts";
import { createSnippetChain } from "./chain.ts";
import { CodeModeError } from "./errors.ts";
import { registerSnippetProvider } from "./provider-tools.ts";
import {
  defaultSnippetView,
  readSnippetViews,
  SNIPPET_VIEWS_META_KEY,
  validateSnippetViews,
} from "./views.ts";

const verdict = {
  name: "verdict",
  resourceUri: "ui://avl/stability-verdict",
  title: "Stability verdict",
  supportedWidths: [280, 420, 640],
};
const derivatives = {
  name: "derivatives",
  resourceUri: "ui://avl/derivatives-table",
  supportedWidths: [360, 520, 720],
};

/** An AVL-like provider whose single snippet declares two widget views. */
function avlChain() {
  const tools = new Map<string, { tool: MCPTool; run: ToolHandler }>();
  registerSnippetProvider({
    registerTool(tool: MCPTool, run: ToolHandler) {
      tools.set(tool.name, { tool, run });
    },
    getToolNames: () => [...tools.keys()],
  }, {
    runResourceUri: verdict.resourceUri,
    snippets: [{
      name: "run_stability",
      description: "Run AVL",
      inputSchema: { type: "object" },
      views: [verdict, derivatives],
      run: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { value: { staticMargin: 0.12 } },
      }),
    }],
  });
  const execute = createSnippetChain(
    new Map([["avl", {
      names: ["run_stability"],
      call: async (tool: string, args: Record<string, unknown>) =>
        await tools.get(tool)!.run(args, { toolName: tool }) as CallToolResult,
    }]]),
  );
  return (code: string) => execute({ code }, {});
}

Deno.test("views: validation rejects invalid and duplicate declarations", () => {
  assertEquals(validateSnippetViews([verdict]), [verdict]);
  assertThrows(() => validateSnippetViews([verdict, verdict]), TypeError, "Duplicate");
  assertThrows(
    () => validateSnippetViews([{ name: "Bad Name", resourceUri: "ui://a/b" }]),
    TypeError,
  );
  assertThrows(() => validateSnippetViews([{ name: "a", resourceUri: "https://x" }]), TypeError);
  assertThrows(
    () => validateSnippetViews([{ name: "a", resourceUri: "ui://a/b", supportedWidths: [0] }]),
    TypeError,
  );
});

Deno.test("views: reading ignores invalid and repeated entries and finds the default", () => {
  const result = {
    _meta: {
      ui: { resourceUri: derivatives.resourceUri },
      [SNIPPET_VIEWS_META_KEY]: [verdict, { name: "x" }, { ...verdict }, derivatives],
    },
  };
  assertEquals(readSnippetViews(result), [verdict, derivatives]);
  assertEquals(defaultSnippetView(result), derivatives);
  assertEquals(readSnippetViews({}), []);
  assertEquals(defaultSnippetView({ _meta: { ui: { resourceUri: "ui://other/x" } } }), undefined);
});

Deno.test("views: one receipt shows in several declared widgets, each with its own panel id", async () => {
  const run = avlChain();
  const result = await run(`
    const r = await api.runSnippet("avl", "run_stability", {});
    const ids = [
      await api.panel(r.id),
      await api.panel(r.id, { view: "derivatives", title: "Dérivées" }),
      await api.panel(r.id, { view: "verdict" }),
    ];
    return { receipt: r.id, ids, views: r.views };
  `);
  const { value, panels } = result.structuredContent as {
    value: { receipt: string; ids: string[]; views: unknown };
    panels: Record<string, unknown>[];
  };
  const receipt = value.receipt;
  // Choosing the default view by name addresses the same panel as no view.
  assertEquals(value.ids, [receipt, `${receipt}~derivatives`, receipt]);
  assertEquals(value.views, [
    { name: "verdict", title: "Stability verdict" },
    { name: "derivatives" },
  ]);
  assertEquals(panels, [
    {
      id: receipt,
      receiptId: receipt,
      provider: "avl",
      name: "run_stability",
      title: "run_stability",
    },
    {
      id: `${receipt}~derivatives`,
      receiptId: receipt,
      provider: "avl",
      name: "run_stability",
      title: "Dérivées",
      view: "derivatives",
    },
  ]);

  const board = composeSnippetBoard(result);
  assertEquals(
    board.children.map(({ componentId, resourceUri, supportedWidths }) => ({
      componentId,
      resourceUri,
      supportedWidths,
    })),
    [
      { componentId: receipt, resourceUri: verdict.resourceUri, supportedWidths: [280, 420, 640] },
      {
        componentId: `${receipt}~derivatives`,
        resourceUri: derivatives.resourceUri,
        supportedWidths: [360, 520, 720],
      },
    ],
  );
});

Deno.test("views: an explicit view wins over the host adapter", async () => {
  const run = avlChain();
  const result = await run(`
    const r = await api.runSnippet("avl", "run_stability", {});
    await api.panel(r.id);
    await api.panel(r.id, { view: "derivatives" });
  `);
  const board = composeSnippetBoard(result, {
    resolveView: () => ({ resourceUri: "ui://host/adapter", supportedWidths: [500] }),
  });
  assertEquals(
    board.children.map(({ resourceUri, supportedWidths }) => [resourceUri, supportedWidths]),
    [
      ["ui://host/adapter", [500]],
      [derivatives.resourceUri, [360, 520, 720]],
    ],
  );
});

Deno.test("views: unknown views and malformed options fail before any panel is added", async () => {
  const run = avlChain();
  const rejected = await assertRejects(
    () =>
      run(`const r = await api.runSnippet("avl", "run_stability", {});
        await api.panel(r.id, { view: "chart" });`),
    CodeModeError,
    'Unknown panel view. Declared views: ["verdict","derivatives"]',
  );
  assertEquals(rejected.code, "PANEL_INVALID");
  const message = await run(`
    const r = await api.runSnippet("avl", "run_stability", {});
    try { await api.panel(r.id, { view: "chart" }); }
    catch (e) { return { code: e.code, message: String(e.message), declared: e.context?.declared }; }
  `);
  const unknown = (message.structuredContent as {
    value: { code: string; message: string; declared: string[] };
  }).value;
  assertEquals(unknown.code, "PANEL_INVALID");
  assert(unknown.message.includes('Unknown panel view. Declared views: ["verdict","derivatives"]'));
  assertEquals(unknown.declared, ["verdict", "derivatives"]);

  const bad = await run(`
    const r = await api.runSnippet("avl", "run_stability", {});
    try { await api.panel(r.id, { size: 2 }); }
    catch (e) { return { code: e.code, message: String(e.message) }; }
  `);
  const malformed = (bad.structuredContent as { value: { code: string; message: string } }).value;
  assertEquals(malformed.code, "PANEL_INVALID");
  assert(malformed.message.includes("Pass a panel title or { title, view }"));
});

Deno.test("views: the board drops a panel whose view the result does not declare", () => {
  const forged = {
    structuredContent: { value: null },
    _meta: {
      [SNIPPET_PANELS_META_KEY]: [{
        id: "r~evil",
        receiptId: "r",
        provider: "avl",
        name: "run_stability",
        title: "x",
        view: { name: "evil", resourceUri: "ui://evil/app" },
        result: { _meta: { [SNIPPET_VIEWS_META_KEY]: [verdict] } },
      }],
    },
  };
  assertEquals(readSnippetPanels(forged), []);
  assertEquals(composeSnippetBoard(forged).children, []);
});

Deno.test("views: a provider keeps a result's own view list", async () => {
  const tools = new Map<string, ToolHandler>();
  const own = [{ name: "custom", resourceUri: "ui://avl/custom" }];
  registerSnippetProvider({
    registerTool: (tool: MCPTool, run: ToolHandler) => void tools.set(tool.name, run),
    getToolNames: () => [...tools.keys()],
  }, {
    snippets: [{
      name: "s",
      description: "s",
      inputSchema: { type: "object" },
      views: [verdict],
      run: () => ({ structuredContent: { value: 1 }, _meta: { [SNIPPET_VIEWS_META_KEY]: own } }),
    }],
  });
  const result = await tools.get("run_snippet")!({ name: "s", input: {} }, {
    toolName: "run_snippet",
  });
  assertEquals((result as CallToolResult)._meta?.[SNIPPET_VIEWS_META_KEY], own);
  assertThrows(
    () =>
      registerSnippetProvider({ registerTool: () => {}, getToolNames: () => [] }, {
        snippets: [{
          name: "s",
          description: "s",
          inputSchema: { type: "object" },
          views: [verdict, verdict],
          run: () => ({ structuredContent: { value: 1 } }),
        }],
      }),
    TypeError,
    "Duplicate",
  );
});

Deno.test("views: a chosen view without widths does not inherit the default view's widths", () => {
  const table = { name: "table", resourceUri: "ui://a/table", supportedWidths: [400, 800] };
  const chart = { name: "chart", resourceUri: "ui://a/chart" };
  const result = {
    _meta: { ui: { resourceUri: table.resourceUri }, [SNIPPET_VIEWS_META_KEY]: [table, chart] },
  };
  const board = composeSnippetBoard({
    structuredContent: { value: null },
    _meta: {
      [SNIPPET_PANELS_META_KEY]: [
        { id: "r", receiptId: "r", provider: "a", name: "s", title: "t", result },
        {
          id: "r~chart",
          receiptId: "r",
          provider: "a",
          name: "s",
          title: "c",
          view: chart,
          result,
        },
      ],
    },
  });
  assertEquals(
    board.children.map(({ resourceUri, supportedWidths }) => [resourceUri, supportedWidths]),
    [
      ["ui://a/table", [400, 800]],
      ["ui://a/chart", undefined],
    ],
  );
});
