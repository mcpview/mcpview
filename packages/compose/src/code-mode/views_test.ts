import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { MCPTool, ToolHandler } from "@mcpview/server";
import { composeSnippetBoard, readSnippetPanels, SNIPPET_PANELS_META_KEY } from "./board.ts";
import { createSnippetChain } from "./chain.ts";
import { CodeModeError } from "./errors.ts";
import {
  DECLARED_WIDGET_VIEWS_META_KEY,
  defineWidgetLayout,
  WidgetLayoutError,
} from "@mcpview/contracts";
import { renderComposite } from "../host/renderer/html-generator.ts";
import { registerSnippetProvider } from "./provider-tools.ts";
import {
  defaultSnippetView,
  inspectSnippetViews,
  isSnippetViewDeclaration,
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
  // The error is the contracts WidgetLayoutError, still a TypeError, now with a code.
  const duplicate = assertThrows(() => validateSnippetViews([verdict, verdict]), TypeError);
  assertEquals((duplicate as WidgetLayoutError).code, "WIDGET_VIEW_DUPLICATE_NAME");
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
    WidgetLayoutError,
    "WIDGET_VIEW_DUPLICATE_NAME",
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

// --- Widget layouts (compose 0.18.0) ---

const chartLayout = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });
const statLayout = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium"] });

/** Views as mcp-render declares them today: widths only, plus fields Compose does not define. */
const renderViews = [
  {
    name: "studio-still",
    resourceUri: "ui://mcp-render/studio-still",
    title: "Studio PBR render",
    description: "Studio PBR still with zoom and PNG download.",
    supportedWidths: [380, 580, 820],
    events: { emits: ["part.selected"], accepts: ["part.focus"] },
  },
  {
    name: "part-materials",
    resourceUri: "ui://mcp-render/part-materials",
    title: "Part materials & explosion",
    description: "Table of resolved scene parts.",
    supportedWidths: [360, 540, 780],
    events: { emits: ["part.selected"], accepts: ["part.focus"] },
  },
];

Deno.test("views: the deprecated key keeps the value of the contracts key", () => {
  assertEquals(SNIPPET_VIEWS_META_KEY, DECLARED_WIDGET_VIEWS_META_KEY);
  assertEquals(SNIPPET_VIEWS_META_KEY, "io.mcpview/views");
});

Deno.test("views: widths-only declarations from mcp-render read and render as before", () => {
  const result = {
    _meta: {
      ui: { resourceUri: "ui://mcp-render/studio-still" },
      [SNIPPET_VIEWS_META_KEY]: renderViews,
    },
  };
  const expected = renderViews.map(({ name, resourceUri, title, supportedWidths }) => ({
    name,
    resourceUri,
    title,
    supportedWidths,
  }));
  assertEquals(readSnippetViews(result), expected);
  assertEquals(inspectSnippetViews(result), { views: expected, issues: [] });
  assertEquals(validateSnippetViews(renderViews), expected);
  assertEquals(renderViews.every(isSnippetViewDeclaration), true);
  assertEquals(defaultSnippetView(result)?.name, "studio-still");

  const board = composeSnippetBoard({
    structuredContent: { value: null },
    _meta: {
      [SNIPPET_PANELS_META_KEY]: [
        { id: "r", receiptId: "r", provider: "render", name: "still", title: "s", result },
        {
          id: "r~part-materials",
          receiptId: "r",
          provider: "render",
          name: "still",
          title: "m",
          view: expected[1],
          result,
        },
      ],
    },
  });
  assertEquals(
    board.children.map(({ supportedWidths, layout }) => ({ supportedWidths, layout })),
    [
      { supportedWidths: [380, 580, 820], layout: undefined },
      { supportedWidths: [360, 540, 780], layout: undefined },
    ],
  );
  const html = renderComposite(board);
  assert(html.includes('data-compose-widths="380 580 820"'));
  assert(html.includes('data-compose-widths="360 540 780"'));
});

Deno.test("views: a declared layout travels from the provider to the board and the renderer", async () => {
  const tools = new Map<string, { tool: MCPTool; run: ToolHandler }>();
  registerSnippetProvider({
    registerTool(tool: MCPTool, run: ToolHandler) {
      tools.set(tool.name, { tool, run });
    },
    getToolNames: () => [...tools.keys()],
  }, {
    runResourceUri: "ui://avl/stability-verdict",
    snippets: [{
      name: "run_stability",
      description: "Run AVL",
      inputSchema: { type: "object" },
      views: [
        { name: "verdict", resourceUri: "ui://avl/stability-verdict", layout: statLayout },
        {
          name: "polar",
          resourceUri: "ui://avl/polar",
          layout: chartLayout,
          supportedWidths: [380, 640, 960],
        },
      ],
      run: () => ({ structuredContent: { value: 1 } }),
    }],
  });
  const execute = createSnippetChain(
    new Map([["avl", {
      names: ["run_stability"],
      call: async (tool: string, args: Record<string, unknown>) =>
        await tools.get(tool)!.run(args, { toolName: tool }) as CallToolResult,
    }]]),
  );
  const result = await execute({
    code: `const r = await api.runSnippet("avl", "run_stability", {});
      await api.panel(r.id);
      await api.panel(r.id, { view: "polar" });`,
  }, {});
  const board = composeSnippetBoard(result);
  assertEquals(
    board.children.map(({ layout, supportedWidths }) => ({ layout, supportedWidths })),
    [
      { layout: statLayout, supportedWidths: undefined },
      { layout: chartLayout, supportedWidths: [380, 640, 960] },
    ],
  );
  const html = renderComposite(board);
  assert(html.includes('data-compose-widths="380 640"'));
  assert(html.includes('data-compose-widths="380 640 960"'));
});

Deno.test("views: provider validation relays the contracts codes", () => {
  const many = Array.from({ length: 17 }, (_, index) => ({
    name: `v${index}`,
    resourceUri: `ui://a/v${index}`,
  }));
  const tooMany = assertThrows(() => validateSnippetViews(many), WidgetLayoutError);
  assertEquals(tooMany.code, "WIDGET_VIEWS_TOO_MANY");
  assertEquals(tooMany.context, { limit: 16, observed: 17 });

  const mismatch = assertThrows(
    () =>
      validateSnippetViews([{
        name: "polar",
        resourceUri: "ui://a/polar",
        layout: chartLayout,
        supportedWidths: [380, 580, 820],
      }]),
    WidgetLayoutError,
  );
  assertEquals(mismatch.code, "WIDGET_VIEW_WIDTHS_MISMATCH");
  assertEquals(mismatch.context.expected, [380, 640, 960]);
  assertEquals(mismatch.context.observed, [380, 580, 820]);

  const badLayout = assertThrows(
    () =>
      validateSnippetViews([{
        name: "polar",
        resourceUri: "ui://a/polar",
        layout: { version: 2, kind: "chart", sizes: ["small"] },
      }]),
    WidgetLayoutError,
  );
  assertEquals(badLayout.code, "WIDGET_VIEW_INVALID");
  assertEquals(badLayout.context.field, "layout");
});

Deno.test("views: reading a result reports each entry it leaves out", () => {
  const valid = { name: "a", resourceUri: "ui://a/a" };
  const result = {
    _meta: {
      [SNIPPET_VIEWS_META_KEY]: [
        valid,
        { name: "Bad Name", resourceUri: "ui://a/b" },
        { name: "polar", resourceUri: "ui://a/polar", layout: chartLayout, supportedWidths: [1] },
        { ...valid, resourceUri: "ui://a/other" },
        ...Array.from({ length: 13 }, (_, index) => ({
          name: `v${index}`,
          resourceUri: `ui://a/v${index}`,
        })),
      ],
    },
  };
  const first = inspectSnippetViews(result);
  assertEquals(first.views.map((view) => view.name), [
    "a",
    ...Array.from({ length: 12 }, (_, index) => `v${index}`),
  ]);
  // Declaration order: the first 16 entries, then the entries after the 16th.
  assertEquals(first.issues.map(({ code, context }) => [code, context.index]), [
    ["WIDGET_VIEW_INVALID", 1],
    ["WIDGET_VIEW_WIDTHS_MISMATCH", 2],
    ["WIDGET_VIEW_DUPLICATE_NAME", 3],
    ["WIDGET_VIEWS_TOO_MANY", undefined],
  ]);
  assertEquals(first.issues[3].context, { limit: 16, observed: 17 });
  assertEquals(first.issues[0].context.field, "name");
  assertEquals(first.issues[2].context, { index: 3, name: "a" });
  assertEquals(first.issues[2].recovery, 'Rename one of the views named "a".');
  assert(Object.isFrozen(first) && Object.isFrozen(first.issues) && Object.isFrozen(first.views));
  assertEquals(readSnippetViews(result), first.views);
  // Same input, same output.
  assertEquals(JSON.stringify(inspectSnippetViews(result)), JSON.stringify(first));
});

Deno.test("views: entries after the 16th are reported once, after the first 16", () => {
  const views = Array.from({ length: 20 }, (_, index) => ({
    name: index === 3 || index === 5 ? "BAD" : `v${index}`,
    resourceUri: `ui://a/v${index}`,
  }));
  const inspection = inspectSnippetViews({ _meta: { [SNIPPET_VIEWS_META_KEY]: views } });
  assertEquals(inspection.views.length, 14);
  assertEquals(inspection.issues.map(({ code, context }) => [code, context.index]), [
    ["WIDGET_VIEW_INVALID", 3],
    ["WIDGET_VIEW_INVALID", 5],
    ["WIDGET_VIEWS_TOO_MANY", undefined],
  ]);
  assertEquals(inspection.issues[2].context, { limit: 16, observed: 20 });

  // An invalid first entry still comes before the list issue.
  const late = inspectSnippetViews({
    _meta: { [SNIPPET_VIEWS_META_KEY]: [{ name: "BAD", resourceUri: "ui://a/bad" }, ...views] },
  });
  assertEquals(late.issues[0].code, "WIDGET_VIEW_INVALID");
  assertEquals(late.issues[0].context.index, 0);
  assertEquals(late.issues.at(-1)?.code, "WIDGET_VIEWS_TOO_MANY");
});

Deno.test("views: SnippetViewDeclaration.supportedWidths is not deprecated in Compose", async () => {
  // `deno doc` reads the JSDoc an editor shows. The field must be declared here, without the
  // @deprecated tag that DeclaredWidgetView.supportedWidths has in @mcpview/contracts.
  const output = await new Deno.Command(Deno.execPath(), {
    args: ["doc", "--json", new URL("./views.ts", import.meta.url).pathname],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(output.success, new TextDecoder().decode(output.stderr));
  const nodes: unknown[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(collect);
    if (value === null || typeof value !== "object") return;
    nodes.push(value);
    Object.values(value).forEach(collect);
  };
  collect(JSON.parse(new TextDecoder().decode(output.stdout)));
  const declaration = nodes.find((node) =>
    (node as { name?: unknown }).name === "SnippetViewDeclaration"
  );
  assert(declaration, "SnippetViewDeclaration is documented");
  const fields: unknown[] = [];
  const collectFields = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(collectFields);
    if (value === null || typeof value !== "object") return;
    if ((value as { name?: unknown }).name === "supportedWidths") fields.push(value);
    Object.values(value).forEach(collectFields);
  };
  collectFields(declaration);
  assertEquals(fields.length, 1, "SnippetViewDeclaration declares supportedWidths itself");
  assertEquals(JSON.stringify(fields[0]).includes('"deprecated"'), false);
});

Deno.test("views: a malformed list gives no views and one issue; no list gives neither", () => {
  for (const value of [null, "views", { name: "a" }]) {
    const inspection = inspectSnippetViews({ _meta: { [SNIPPET_VIEWS_META_KEY]: value } });
    assertEquals(inspection.views, []);
    assertEquals(inspection.issues.map((issue) => issue.code), ["WIDGET_VIEW_INVALID"]);
    assertEquals(readSnippetViews({ _meta: { [SNIPPET_VIEWS_META_KEY]: value } }), []);
  }
  for (const result of [undefined, null, {}, { _meta: null }, { _meta: { ui: {} } }]) {
    assertEquals(inspectSnippetViews(result), { views: [], issues: [] });
  }
});

Deno.test("views: the structural check accepts a consistent layout and refuses a divergent one", () => {
  assertEquals(
    isSnippetViewDeclaration({ name: "a", resourceUri: "ui://a/a", layout: chartLayout }),
    true,
  );
  assertEquals(
    isSnippetViewDeclaration({
      name: "a",
      resourceUri: "ui://a/a",
      layout: chartLayout,
      supportedWidths: [380, 640],
    }),
    false,
  );
  assertEquals(
    isSnippetViewDeclaration({ name: "a", resourceUri: "ui://a/a", layout: "large" }),
    false,
  );
  assertEquals(isSnippetViewDeclaration({ name: "a", resourceUri: "https://a" }), false);
});
