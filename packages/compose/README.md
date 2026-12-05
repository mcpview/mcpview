# mcp-compose

Lightweight Deno library for composing and synchronizing multiple MCP Apps UIs into composite
dashboards.

**Your MCP servers already have UIs. mcp-compose makes them talk to each other.**

## Positioning

`mcp-compose` is a composition primitive for developers, integrators, and agents. It consumes
explicit orchestration plus MCP tool results and renders a composite UI. It does not provide an
end-user or no-code dashboard builder; intent-first authoring belongs in a higher product layer
built on top of this library.

## Static composition and interactive local hosting

The core pipeline and `renderComposite()` remain deterministic, pure composition primitives. They
can produce a static iframe layout without connecting a browser back to MCP.

When an MCP App needs its initial tool result, `resources/read`, or an App-initiated tool call, use
the explicit runtime host:

```ts
import { composeAndServeDashboard } from "@mcpview/compose/runtime";

const dashboard = await composeAndServeDashboard({ manifests, template });
console.log(dashboard.url);
// dashboard.shutdown() closes the local listeners and MCP cluster.
```

It is a loopback-only host for one local dashboard, not a general MCP proxy. It resolves App
resources with MCP `resources/read`; it never assumes an upstream server-specific `/ui` route. See
the [runtime contract](./src/runtime/contract.md) and
[ADR 0004](./docs/decision-records/0004-local-multi-app-host-runtime.md) for the security and
deployment boundary.

## Why mcp-compose?

MCP Apps (SEP-1865) let each MCP server expose its own UI via `_meta.ui.resourceUri`. But when an
agent calls 3 tools and gets 3 separate UIs, they sit in isolation — no shared state, no event
routing, no coordinated layout.

**mcp-compose** bridges that gap:

| Without mcp-compose                        | With mcp-compose                             |
| ------------------------------------------ | -------------------------------------------- |
| 3 separate iframes, no communication       | Single dashboard with layout + event routing |
| Manual postMessage wiring per tool pair    | Declarative sync rules (`from/event/to`)     |
| Each UI builds its own host handshake      | Automatic MCP Apps protocol compliance       |
| Agent must manually track UI relationships | Pipeline: collect -> compose -> render       |

**For agents:** the pipeline is three pure function calls with zero ambient knowledge required.
**For integrators:** you can render a working composite dashboard without hand-writing host HTML or
`postMessage` plumbing.

## Install

```bash
# Deno (JSR)
deno add jsr:@mcpview/compose

# Node (npm)
npm i @mcpview/compose
```

```typescript
import { buildCompositeUi, createCollector, renderComposite } from "@mcpview/compose";
```

## Code Mode across MCP servers

A chat can call one `execute` tool that runs snippets on several MCP servers. For example, a CAD
provider generates a plate and returns an STL digest. A slicing provider accepts that digest and
estimates print time. The script decides which results to show and in what order.

```js
const plate = await api.runSnippet("cad", "plate-stl", { thicknessMm: api.params.thicknessMm });
const estimate = await api.runSnippet("slicer", "pla-print-estimate", {
  stlSha256: plate.value.stlSha256,
});
await api.panel(estimate.id, "PLA estimate");
await api.panel(plate.id, "Plate geometry");
return { seconds: estimate.value.print_time_s };
```

To offer this workflow, register the upstream connections on the server that owns the board. The
following code assumes an existing MCPView `app` with a registered MCP App resource at
`ui://parts/board`.

```ts
import {
  connectSnippetProviders,
  createSnippetChain,
  createSnippetExecuteTool,
} from "@mcpview/compose/code-mode";

const connections = await connectSnippetProviders([
  { alias: "cad", url: "http://127.0.0.1:3614/mcp", snippets: ["plate-stl"] },
  { alias: "slicer", url: "http://127.0.0.1:3622/mcp", snippets: ["pla-print-estimate"] },
]);
const execute = createSnippetChain(connections.providers);
app.registerTool(
  createSnippetExecuteTool({ resourceUri: "ui://parts/board", providers: connections.providers }),
  (args, ctx) => execute(args, { signal: ctx?.request?.signal }),
);
// On shutdown, await connections.close().
```

On an upstream MCPView server, `registerSnippetProvider(app, { snippets, authorize })` exposes
`list_snippets` and `run_snippet`. Each definition supplies its name, description, JSON input schema
and `run(input, context)` callback for its saved program. The callback returns a native MCP result
with the script-visible JSON in `structuredContent.value`. Discovery and replay both check the
configured authorization. A configured URL uses the host's upstream identity. Where users have
different permissions, bind a client resolver for the authenticated caller.

To save complete workflows, pass a catalog from `@mcpview/server/snippets` as the second argument to
`createSnippetChain`, set `savedChains: true` on the tool declaration and supply a trusted `scope`
per call. The host derives this scope from the authenticated user and integration. `saveAs` retains
the program and its parameter types. `replay` runs it with fresh inputs and the caller's current
provider permissions.

Each program runs in QuickJS with no host bindings. By default it runs in a short-lived worker, so a
CPU-bound program cannot block the server: `createSnippetChain(providers, catalog, { isolation })`
accepts `"worker"` (default) or `"inline"`. Use `"inline"` explicitly in runtimes or bundles that
cannot start the worker module. An unavailable isolation fails at configuration with
`SANDBOX_UNAVAILABLE`, never by falling back silently. Under Deno the worker inherits the host's
permissions: grant read access to the `code-mode` directory of the package and to the QuickJS WASM
file shipped with `quickjs-emscripten`. Loaded from JSR, the package directory needs import access
to `jsr.io:443` instead, which Deno grants by default. Configuration only checks the worker module
itself: a missing grant for the modules it imports fails the first run with `SANDBOX_FAILED`, and
one for the WASM file with `SANDBOX_UNAVAILABLE`, so run one program at startup to verify the setup.
`CODE_MODE_LIMITS` gives the defaults: 2 s of guest CPU (host calls excluded), 30 s of wall time, 12
MiB of memory, 16 provider calls (`listSnippets`, `runSnippet`) and 48 board operations (`panel`,
`sync`) per program. Pass `limits` to override some of them (`memoryBytes` must be at least 64 KiB
and `stackBytes` at least 16 KiB, or configuration throws a `RangeError`). `valueLength` counts
UTF-16 code units of the JSON text, not UTF-8 bytes. Under Node's permission model, workers need
`--allow-worker`; without it configuration fails with `SANDBOX_UNAVAILABLE` (audit mode does not
count). Browsers have no worker guest: a browser-targeted bundle must use `isolation: "inline"` (the
default `"worker"` fails at configuration with `SANDBOX_UNAVAILABLE`); the Node worker adapter is
loaded at run time, so bundlers do not resolve `node:worker_threads`. `NODE_OPTIONS` that a worker
cannot start with (such as `--input-type`) are not passed to it either.

**Breaking change: calls dispatch in the order they are awaited.** A call reaches the provider when
the program starts it, not where it is written. A program that stores
`const write =
api.runSnippet(...)`, awaits a read and only then awaits `write` now sends the read
first; before, the provider received the write first. Await calls in the order they must run,
including in saved chains: edit any saved chain that relied on declaration order and save it again.

Every api call is lazy: it reaches the host once the program starts it (awaits it or attaches a
handler), in its turn, since calls run one at a time. Once the program has finished, nothing more is
sent: a call it made and did not wait for (never started, the loser of a `Promise.race`, the rest of
a `Promise.all` that failed early) does not run, and the program fails with `UNAWAITED_OPERATION`.
That check applies when the program returns, so a program that throws or stalls reports
`GUEST_ERROR` or `GUEST_STALLED` instead. A provider call never starts after the wall limit has
passed, and an exhausted CPU or wall limit wins over a guest error. Failures are `CodeModeError`s
whose message reads `[execute] CODE: detail. Recovery: hint.`, so a host that forwards
`error.message` keeps the code. Inside the program, a failed api call throws an `Error` with `code`,
`recovery` and `context`. Once a provider call was dispatched, errors carry `effects: "possible"`
and never repeat guest, provider or transport text. A program's result is serialized once at the
end; a call its `toJSON` makes then is not sent either, and counts as one the program did not wait
for.

A caller abort is not a `CodeModeError`: once a provider was dispatched or a save confirmed,
`execute` rejects with a `DOMException` (`AbortError`, or `TimeoutError` for a timeout) so a host
can tell a cancelled task from a failed one. Before any provider dispatch, `execute` preserves the
caller's original abort reason, whatever its type (for example `new Error("stop")`), so detect a
cancellation through your own `AbortSignal`, not through `DOMException` alone. A `DOMException` has
no `effects` field: after a provider call was dispatched, or after a chain was saved, its message
reads `[execute] INTERRUPTED: ... Recovery: ...` and says to check the effects or call `listSaved`.
A save the store confirmed after the caller aborted is still saved. A failure of the catalog write
itself is `SAVE_FAILED`, whatever exception the store threw.

In the board's MCP Apps tool-result handler, call `composeSnippetBoard(result, { layout: "split" })`
from `@mcpview/compose/code-mode/board`. Each selected receipt has its own component ID, including
two instances of the same viewer. The board renders each child from `child.context.panel.result`.
For a result with no declared UI resource, supply `resolveView` to select a local renderer. This
path uses results already returned by the script. The runnable engineering example includes the
server, both providers, and a single-frame board with a 3D viewer and interactive print report.
[Engineering example and setup](https://github.com/mcpview/mcpview/tree/main/packages/compose/examples/multi-mcp-snippets)

### One result in several widgets

A provider can declare the widget views that render a snippet's result, for example a stability
verdict stat and a derivatives table for one AVL run. Each view has a name, a `ui://` resource and
optional sizes: a widget `layout` or `supportedWidths` (see
[Declared widget layouts](#declared-widget-layouts)). Sizes give the panel Compose's resize handle:

```ts
import { defineWidgetLayout } from "@mcpview/compose";
import { registerSnippetProvider } from "@mcpview/compose/code-mode";

registerSnippetProvider(app, {
  runResourceUri: "ui://avl/stability-verdict",
  snippets: [{
    name: "run_stability",
    description: "Run AVL",
    inputSchema: { type: "object" },
    views: [
      {
        name: "verdict",
        resourceUri: "ui://avl/stability-verdict",
        layout: defineWidgetLayout({ kind: "stat", sizes: ["small", "medium"] }),
      },
      {
        name: "derivatives",
        resourceUri: "ui://avl/derivatives-table",
        supportedWidths: [360, 520, 720],
      },
    ],
    run: (input) => runStability(input),
  }],
});
```

The receipt returned by `api.runSnippet` then lists `views`. The program shows the same result in
several widgets, and each call returns the panel's ID:

```js
const avl = await api.runSnippet("avl", "run_stability", input);
const verdict = await api.panel(avl.id); // default view: panel ID is the receipt ID
const table = await api.panel(avl.id, { view: "derivatives", title: "Derivatives" }); // `${avl.id}~derivatives`
```

The `execute` result reports every panel with its `id`, `receiptId`, `title` and chosen `view`, so
the agent can tell which panel a user refers to. An undeclared view fails with `PANEL_INVALID` and
the list of declared names. The board keeps a chosen view only when the result declares it, mounts
it before any `resolveView` adapter, and passes its `layout` and `supportedWidths` to the panel.

`registerSnippetProvider` validates the views with `@mcpview/contracts` and throws its
`WidgetLayoutError` (code `WIDGET_VIEW_INVALID`, `WIDGET_VIEW_DUPLICATE_NAME`,
`WIDGET_VIEWS_TOO_MANY` or `WIDGET_VIEW_WIDTHS_MISMATCH`). On the reading side, `readSnippetViews`
leaves out the entries of a result that are not valid, and `inspectSnippetViews(result)` also
returns the issues with the same codes, in declaration order: one per invalid or repeated entry
among the first 16, then one `WIDGET_VIEWS_TOO_MANY` issue for the entries after the 16th.

The server can declare event ports for each snippet under the provider binding's `events` field. For
example, use
`{ "invoice-list": { emits: ["invoice.selected"] }, "invoice-detail": {
accepts: ["invoice.focus"] } }`.
The `execute` description advertises the configured ports. Once the program has selected both
receipts with `api.panel`, it can add a route:

```js
await api.sync({
  from: list.id,
  event: "invoice.selected",
  to: detail.id,
  action: "invoice.focus",
});
```

The route is scoped to those two receipts in the current result. For local renderers, declare the
implemented ports in each `resolveView` result and call
`emitSnippetBoardEvent(descriptor, sourceReceiptId, event, data, deliver)` with the active board
descriptor. The board's `deliver(targetReceiptId, action, data)` callback handles the action
locally. The target view owns validation of its action data.

### Running your own surface in the sandbox

The chain above gives a program `api` and four snippet operations. A server that wants the same
sandbox for its own vocabulary declares the object the program receives and implements its
operations in one callback:

```typescript
import { runSandboxProgram, SandboxHostError } from "@mcpview/compose/code-mode/sandbox";

const total = await runSandboxProgram(
  "const order = await shop.getOrder(shop.params.id); return order.total;",
  {
    namespace: "shop",
    constants: { params: { id: 1042 } },
    operations: { getOrder: { budget: "reads" } },
    budgets: { reads: 12 },
  },
  async (operation, args) => {
    const order = await findOrder(args[0]);
    if (!order) {
      // The program reads this code, message and recovery in its `catch`.
      throw new SandboxHostError("ORDER_UNKNOWN", `No order ${args[0]}`, "List the orders first");
    }
    return order;
  },
);
```

Only JSON crosses into the program, and an operation the table does not declare does not exist in
it. An operation can start as soon as it is called (`start: "on-call"`) and can receive an earlier
result as a `SandboxResultReference` instead of a copy (`resultArguments: "reference"`), so the
native result stays on the host. The `irreversible` option marks a call whose effect cannot be
undone: the wall limit does not cut it, and if its result cannot be handed to the program the run
ends, instead of an error the program could catch and answer by calling again. `onUnsentCalls` hands
the host the calls a finished program did not wait for, which were not sent, and lets it decide
whether the run still succeeds. Isolation and coded errors work as for the chain. `limits` overrides
the five resource limits of `SANDBOX_RESOURCE_LIMITS` (CPU time, wall time, memory, stack, value
length); how many calls a program may make is set by the `budgets` of the surface, so a call count
passed as a limit is refused. A host error cannot take a code the sandbox itself throws into a
program, such as `OPERATION_FAILED`. A `SandboxHostError` the program does not handle comes back as
the host's own object; any other `CodeModeError` crosses by its fields, so the run rejects with an
equal error. A program that returns nothing gives `undefined`, not `null`. See
[ADR 0007](docs/decision-records/0007-host-declared-sandbox-surface.md).

A host that is bundled into one file ships two more files next to its bundle. A bundler carries
neither of them, because both are found by a URL at run time.

The first is its worker, which Compose can no longer find beside itself. The host writes the entry,
bundles it as a second file and says where it is:

```typescript
// sandbox-worker.ts, bundled next to the main file
import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";

serveSandboxWorker();
```

```typescript
await runSandboxProgram(code, surface, invoke, signal, {
  worker: new URL("./sandbox-worker.mjs", import.meta.url),
});
```

The second is the QuickJS WebAssembly file, `emscripten-module.wasm`: copy it next to the bundle,
under the same name. It serves the main file and the worker. The file belongs to the engine library,
which Compose depends on, so a build script finds it from Compose, one dependency at a time:

```typescript
import { createRequire } from "node:module";

const fromCompose = createRequire(import.meta.resolve("@mcpview/compose/code-mode/sandbox"));
const fromEngine = createRequire(fromCompose.resolve("quickjs-emscripten"));
const wasm = fromEngine.resolve("@jitl/quickjs-wasmfile-release-sync/wasm");
```

Each mistake has its own answer, and nothing falls back to `inline`:

| What is wrong                                    | The run fails with                                   |
| ------------------------------------------------ | ---------------------------------------------------- |
| The `.wasm` file is missing or unreadable        | `SANDBOX_UNAVAILABLE`, `context.unavailable: engine` |
| The worker file is missing                       | `SANDBOX_FAILED`                                     |
| The worker file never calls `serveSandboxWorker` | `SANDBOX_FAILED`, `context.worker: not-started`      |
| `worker` is given with `isolation: "inline"`     | a `RangeError`, before anything runs                 |

Node reports the last but one at once: a worker with nothing to do ends by itself. Deno keeps such a
worker alive, and reports it only once the wall time of the program has passed (30 s by default), so
run one program at startup. `createSnippetChain` has no `worker` option: a bundled host of the chain
still uses `isolation: "inline"`, and ships the `.wasm` file the same way.

## MCP SDK compatibility

Compose uses MCP Apps 2.x and the split MCP SDK 2.x packages. Integrations importing SDK types or
classes should use `@modelcontextprotocol/client` instead of the former monolithic SDK package. MCP
Apps 2.x requires `@modelcontextprotocol/client@^2.0.0` and `zod@^4.2.0`; this workspace uses
client/core `^2.3.1` and ext-apps `^2.0.3`. Node consumers require Node.js 20 or later. The
structural `createMcpSdkCollector()` adapter also accepts results from existing SDK clients without
importing those clients into the composition core.

The runtime retains its stateless-first transport selection and its initialized Streamable HTTP
fallback. Each connection owns its SDK client and session; closing it terminates the remote session
before closing the client. `listTools()` and `listResources()` return one page plus `nextCursor`,
and `readResource()` always reads from its source. Listed tool definitions retain SDK output-schema
validation across explicitly fetched pages; refreshing the first page, a tool-list change, or
closing the connection invalidates them. Tool results with `isError: true` remain results; remote
protocol failures and local request timeouts become the existing Compose `RuntimeError` codes, with
the original SDK error available as `cause`.

The Apps iframe protocol is unchanged by the dependency migration. Compose's conversation and
model-context host callbacks remain deferred; this migration adds no runtime agent or callbacks. See
the
[official MCP Apps migration guide](https://apps.extensions.modelcontextprotocol.io/api/documents/migrate-to-v2.html)
for SDK import, peer dependency, and error-class changes.

## Quick Start

A complete, runnable example — from MCP tool results to rendered HTML:

```typescript
import {
  buildCompositeUi,
  createCollector,
  renderComposite,
  validateSyncRules,
} from "@mcpview/compose";

// 1. Collect UI resources from MCP tool results
const collector = createCollector();

// Simulate MCP tool call results with _meta.ui.resourceUri
const pgResult = {
  content: [{ type: "text", text: "Query executed" }],
  _meta: { ui: { resourceUri: "ui://postgres/table/sales-q1" } },
};
const vizResult = {
  content: [{ type: "text", text: "Chart rendered" }],
  _meta: { ui: { resourceUri: "ui://viz/chart/bar-sales" } },
};

collector.collect("postgres:query", pgResult, { query: "SELECT * FROM sales" });
collector.collect("viz:render", vizResult);

const resources = collector.getResources();
// resources.length === 2, slots [0, 1]

// 2. (Optional) Validate sync rules before composing
const orchestration = {
  layout: "split" as const,
  sync: [
    { from: "postgres:query", event: "filter", to: "viz:render", action: "update" },
  ],
  sharedContext: ["query"],
};

const validation = validateSyncRules(
  orchestration.sync,
  resources.map((r) => r.source),
);
// validation.valid === true

// 3. Build a composite descriptor
const descriptor = buildCompositeUi(resources, orchestration);
// descriptor.sync[0] === { from: 0, event: "filter", to: 1, action: "update" }
// descriptor.sharedContext === { query: "SELECT * FROM sales" }

// 4. Render to self-contained HTML
const html = renderComposite(descriptor);
// html is a complete HTML document with layout CSS, event bus JS, and iframes
```

## Pipeline

```
Collector  ->  Composer  ->  Renderer
(collect)     (build)       (render)
```

Each step is a pure function. Use them independently or together.

## Layouts

| Layout  | Description                   |
| ------- | ----------------------------- |
| `split` | Side-by-side panels           |
| `tabs`  | Tabbed interface with tab bar |
| `grid`  | Auto-fit grid for dashboards  |
| `stack` | Vertical stack (default)      |

Drag the grip in the top-left corner to move a viewer. Aim at the bottom edge of another viewer to
place it on the row below. Drop beside it to return to one row when both widths fit, or drop in its
center to swap. The skeleton shows where the viewer will land. An embedded Compose board reports its
content height to the host as the rows change, including during the preview and on cancellation. You
can also swap by clicking or tapping two handles in sequence. In a tabbed dashboard the handles
reorder the tabs.

Declare a viewer's sizes on its Compose manifest tool, either as a widget `layout` (see
[Declared widget layouts](#declared-widget-layouts)) or as widths in CSS pixels, for example
`"supportedWidths": [380, 640]`. Programmatic descriptors and local Code Mode view adapters accept
the same fields. Omit both for a viewer that should keep its template size.

Drag the bottom-right corner to preview an allowed width. At the right edge of the screen, pull down
to reach a wider format. The skeleton reserves the space and neighbors shift sideways or wrap to a
new row. When the viewer shrinks, its neighbor returns beside it with the template's original gap as
soon as both fit. Release to apply the width or press Escape to cancel. The left and right arrow
keys step between available widths when the corner has focus. The template supplies the initial
layout unless the host restores a saved layout. Each iframe stays mounted and reports its own
content height as its width changes. A viewer with a widget layout steps between its presets instead
of widths: see [Preset rendering](#preset-rendering).

A Code Mode host can store panel order, requested widths and relative placements with a snippet.
Give each panel a stable `data-compose-panel-id` across runs, including when two panels use the same
viewer.

Use one context writer per mounted App. Give each panel its own writer with
`contexts.forPanel(id, title, basketSignal)`. The board uses the same queue to publish the execution
reference and revision that the model can use to save a layout. A month or record selected in a
panel stays in the conversation when the user moves the panel.

```ts
import { connectSnippetBoardLayout, createPanelContexts } from "@mcpview/compose/code-mode/board";

const contexts = createPanelContexts(app.updateModelContext.bind(app));
const retry = connectSnippetBoardLayout(board, {
  host: app,
  stageTool: "stage_dashboard_layout", // App-only callback registered by your server
  runId,
  savedLayout,
  updateContext: contexts.forBoard(displaySignal),
  signal: displaySignal,
  onStatus: showLayoutStatus,
});
```

`connectSnippetBoardLayout` installs the move and resize controls, restores a saved layout and
stages each committed gesture. The server acknowledges the revision before the writer publishes its
`ready` receipt using the host's supported context format. The App supplies its own status display
and can call `retry()` after an error. Give the layout receipt the lifetime of the displayed board.
If a save confirmation replaces the board while the basket still belongs to the conversation, end
the display lifetime and call `contexts.clear()` to remove expired contributions. End the basket
lifetime and clear again when the selection is discarded.

On a text-only host, Compose forwards the panels' content blocks in order. In structured context,
multiple selections are grouped under `panels` with their titles. A single panel keeps its original
shape unless a board metadata key overlaps, in which case its selection also appears under `panels`.

To associate edits with the correct execution, the server can use `BoardLayoutRuns` from
`@mcpview/compose/code-mode/layout-runs`. Register the scoped execution with `open`, passing a map
from stable panel IDs to their declared widths or their widget layout. `stage` acknowledges a
snapshot and revision from the app. On an explicit save or update, `selected` supplies the
acknowledged geometry to the snippet catalog. Call `saved` only after a successful save. Updates
accept names bound by saving or replaying this dashboard. Repeating a stage request with the same
revision and geometry is safe if the response was lost. A user-initiated retry in the App stages the
current layout with a new revision.

Declare a panel whose viewer has a widget layout with that layout, not with its widths. Since 0.19.0
the board saves a size for such a panel, and `stage` refuses a size for a panel declared with
widths. A server written for 0.18.0 that passes `resolveSupportedWidths(child)` for every panel must
pass `child.layout` instead when it is set:

```ts
// One entry per panel, keyed by the panel's data-compose-panel-id.
const panels = new Map(
  children.map((child) => {
    const declared = child.layout ?? resolveSupportedWidths(child) ?? [];
    return [stablePanelId(child), declared];
  }),
);
runs.open(scope, runId, panels, replayedName, savedLayout);
```

`open` checks the declarations before anything else, also without a saved layout. A panel ID that is
blank, longer than 256 characters or contains a control character throws `INVALID_BOARD_PANELS`
(`reason: "invalid_id"`, `limit: 256`, `unit: "chars"`). A width that is not a positive safe integer
throws `INVALID_SUPPORTED_WIDTHS` with `field` as `/<panel ID>/<index>`: the map is read as an
object keyed by panel ID, and the ID is escaped as a JSON Pointer token. `stage` throws a refused
snapshot as a `ComposeError` with the code, context and recovery of `validatePanelLayoutRestore`,
for example `SNAPSHOT_UNSUPPORTED_SIZE` with `reason: "no_widget_layout"` for a size on a panel
declared with widths. An invalid revision still throws
`Error("Invalid layout for this dashboard execution.")`.

On a fresh board, `restorePanelLayout(board, snapshot)` applies the saved preference once the
controls are installed. It returns false and changes nothing if `validatePanelLayoutRestore` refuses
the snapshot for the board's panels, for example when a panel ID, a width or a size is no longer
declared. On narrow screens the controls apply a width or size that fits and retain the requested
one for a larger screen.

`@mcpview/compose/code-mode/layout` exports the snapshot types and the DOM-independent
`isPanelLayoutSnapshot` and `validatePanelLayoutRestore` functions (see
[Layout snapshots](#layout-snapshots)). The board entry point (`@mcpview/compose/code-mode/board`)
also exports these and the browser capture and restore functions.

For a Code Mode board with local renderers, `@mcpview/compose/code-mode/board` exports
`getPanelControlsCss()`, `installPanelMovement(board, signal?)` and
`installPanelResizing(board, signal?)`. Mark the grid with `data-compose-board` and its direct panel
elements with `data-compose-panel` and `data-panel-label`. Set `data-compose-widths` to the
space-separated widths of each resizable local viewer, for example
`resolveSupportedWidths(child)?.join(" ")`. For a viewer with a widget layout, also set
`data-compose-kind` to `layout.kind` and `data-compose-sizes` to
`JSON.stringify(widgetLayoutPresets(layout))`. Place a `button[data-compose-grip]` inside each
panel. Named layouts identify each panel's grid area with `data-area`. The
[CAD and print estimate board](./examples/multi-mcp-snippets/ui/main.ts) shows the full setup.

## Declared widget layouts

A viewer declares its widget kind and the sizes it supports with a layout from `@mcpview/contracts`.
Each kind and size maps to one preset, a width and a maximum height in CSS pixels:

| Kind                        | `small`   | `medium`  | `large`   |
| --------------------------- | --------- | --------- | --------- |
| `stat`                      | 380 × 160 | 640 × 160 | 640 × 330 |
| `table`, `chart`, `diagram` | 380 × 330 | 640 × 330 | 960 × 500 |

```typescript
import { defineWidgetLayout, resolveSupportedWidths } from "@mcpview/compose";

const layout = defineWidgetLayout({ kind: "chart", sizes: ["small", "large"] });
// { version: 1, kind: "chart", sizes: ["small", "large"] }
resolveSupportedWidths({ layout }); // [380, 960]
```

Compose reads a layout from these declarations. It does not read `_meta.ui.layout` from a tool
result:

| Where                                             | Field                                         |
| ------------------------------------------------- | --------------------------------------------- |
| Collector options (`collect`, `collectFromSdk`)   | `layout`                                      |
| Runtime manifest tool                             | `"layout": { "version": 1, "kind", "sizes" }` |
| Code Mode views declared under `io.mcpview/views` | `layout` on each view                         |
| Local Code Mode view adapter (`resolveView`)      | `layout` on the returned `SnippetPanelView`   |

The layout reaches `CollectedUiResource.layout` in canonical form. The renderer sets
`data-compose-widths` to the distinct widths of its presets, and renders the presets as described in
[Preset rendering](#preset-rendering).

`supportedWidths` alone stays accepted and behaves as before, including widths outside the preset
grid such as `[380, 580, 820]`. Compose does not deprecate it. A viewer can declare both fields only
when `supportedWidths` equals the layout widths in ascending order. Otherwise the collector,
`composeSnippetBoard`, `renderComposite` and `resolveSupportedWidths` throw a `ComposeError` with
code `WIDGET_LAYOUT_WIDTHS_MISMATCH` and the context `{ field, expected, observed }`, and
`validateTemplate` reports the called manifest tool, so `composeDashboard` stops before starting any
server. `field` is a JSON Pointer into the argument, for example `/children/1/supportedWidths` for
`renderComposite`. An invalid layout throws the `WidgetLayoutError` of `@mcpview/contracts`, with
its own code.

A view declared under `io.mcpview/views` follows the `@mcpview/contracts` rules instead: when its
`supportedWidths` differs from its layout widths, `readSnippetViews` leaves the view out
(`WIDGET_VIEW_WIDTHS_MISMATCH`). The default panel then has no resize widths, and a program that
picks that view with `api.panel` gets `PANEL_INVALID`. A view whose widths are outside the preset
grid keeps `supportedWidths` alone.

For MCP Apps hosts other than Compose, `uiMeta({ resourceUri, layout })` writes the layout to the
tool's `_meta.ui.layout`.

### Preset rendering

Since 0.19.0 the board renders the presets of a widget layout. This applies to the `split`, `grid`,
`stack` and named area layouts. In `tabs`, a viewer with a layout behaves as one without.

- **Panel attributes.** Each panel gets `data-compose-kind` (the layout kind) and
  `data-compose-sizes`, the JSON of `widgetLayoutPresets(layout)`, for example
  `[{"size":"small","width":380,"maxHeight":330},{"size":"large","width":960,"maxHeight":500}]`. The
  renderer never chooses a size.
- **Resize stops.** Every stop of the bottom-right handle is a preset. The arrow keys step through
  the presets in size order, Home and End go to the first and last one, and there is no return to
  the template width. A pointer stop sits at the preset width and, vertically, at its maximum
  height: pulling the corner down moves a stat from `medium` to `large` at a constant 640 px. The
  skeleton shows the preset width and maximum height. A layout with one size has no handle.
- **Applied size.** The controls write the applied size to `data-compose-size` and dispatch
  `compose-panel-size-change` on the board when an applied size changes. On a board too narrow for
  the chosen size, the controls apply the largest smaller size that fits, and remove the attribute
  when none fits. The chosen size comes back when the board widens.
- **Height ceiling.** A viewer's reported height is capped at the `maxHeight` of its preset instead
  of 2400 px. The first report above the ceiling, per viewer and size, logs
  `{ code: "VIEWER_CEILING_REACHED", field: "/children/<i>/layout", observed, limit, unit: "px" }`
  with `console.warn`. When the size changes, the last reported height is applied again under the
  new ceiling.
- **Size context.** `hostContext` in the `ui/initialize` response, and each
  `ui/notifications/host-context-changed`, carry `containerDimensions: { width, maxHeight }` with
  the preset `maxHeight`, and the key `io.mcpview.widget-size/v1` (`WIDGET_SIZE_CONTEXT_KEY`) with
  `{ version: 1, kind, size, width, maxHeight }`, as built by `defineWidgetSizeContext`. Before the
  user chooses a size, the size is the preset nearest the viewer width: the wider one on a tie, the
  smaller size when two presets share a width (stat 640 px is `medium`).
- **Invalid heights.** A `ui/notifications/size-changed` height that is not a positive finite number
  is ignored. For a viewer with a layout, Compose logs
  `{ code: "VIEWER_HEIGHT_INVALID", field: "/children/<i>", reason, observed? }` once per viewer and
  reason (`not_a_number`, `not_finite` or `not_positive`). A reloaded viewer is logged again.
- **Invalid attributes.** A `data-compose-sizes` value that is not a list of presets with distinct
  sizes, or a missing or unknown `data-compose-kind`, logs
  `{ code: "PANEL_SIZES_INVALID", field, reason }` and the panel keeps its `data-compose-widths`.
  `field` is `/children/<i>/layout`, with `/kind` or `/sizes/<j>` appended when the kind or the
  preset at index `<j>` of the attribute is refused.
- **Widget gap.** The `widget` gap token of an area layout sets a 10 px gap and padding, the widget
  gutter (`WIDGET_GUTTER_PX`). It is opt-in: the default gap stays `normal` (8 px).

Each `field` is a JSON Pointer into the descriptor given to `renderComposite`: `<i>` is the index of
the viewer in `descriptor.children`. For the resize controls it is the panel's position among the
board's panels in document order, which is the same index when the panels are written in descriptor
order. A viewer without a layout keeps the 0.18 behaviour: a 2400 px ceiling, the
`VIEWER_HEIGHT_CAPPED` log, no size key and no preset attributes.

### Layout snapshots

`capturePanelLayout` writes a version 2 snapshot. `choices` holds one entry per resized panel, in
the order the user first resized them: `{ panel, width }` for a panel that declares widths and
`{ panel, size }` for a panel that declares a widget layout. The order matters: when two grown
panels need the same space, the earlier choice keeps it, so a restored board places them as before.
A snapshot holds the requested width or size, not the one applied on a narrow board.

```json
{
  "version": 2,
  "order": ["kpi", "trend", "table"],
  "choices": [{ "panel": "kpi", "size": "large" }, { "panel": "table", "width": 580 }],
  "placements": [{ "panel": "trend", "beside": "kpi", "side": "right" }]
}
```

`validatePanelLayoutRestore(snapshot, panels)` checks a saved snapshot against the panels of a board
(`{ id, layout?, supportedWidths? }`) and returns `{ ok: true, snapshot }` with a frozen version 2
snapshot, or `{ ok: false, code, context, recovery }`. It never applies a fallback: for a value that
is no longer declared, `context.expected` names the nearest one and the caller decides.

| Code                           | When                                         | Context                                                                          |
| ------------------------------ | -------------------------------------------- | -------------------------------------------------------------------------------- |
| `SNAPSHOT_INVALID`             | Not a valid snapshot of version 1 or 2       | `field`, `reason`, `observed` for a short scalar                                 |
| `SNAPSHOT_VERSION_UNSUPPORTED` | `version` is neither 1 nor 2                 | `field: "/version"`, `observed`, `expected: 2` (the version written)             |
| `SNAPSHOT_UNKNOWN_PANEL`       | The panel IDs differ from the board          | `field`, `reason`, `observed` (`not_on_board`) or `expected` (`not_in_snapshot`) |
| `SNAPSHOT_UNSUPPORTED_SIZE`    | A width or size the panel no longer declares | `field`, `observed`, `expected`, `allowed` (sizes), `reason`                     |

`PANEL_LAYOUT_RESTORE_CODES` lists the codes. A panel ID longer than 64 characters is left out of
`observed` and `expected`; `field` still points to it. A snapshot whose panels differ from the board
is not applied at all: its `order` places every panel of the board. For a panel with a widget
layout, `expected` is a size and `allowed` lists the layout sizes, also when the snapshot holds a
width.

A version 1 snapshot is migrated deterministically: `widths` becomes `choices` in the same order,
and a width saved for a panel that now declares a layout becomes the size whose preset has that
width, the smaller size when two presets share it. Invalid `panels` are a caller error and throw a
`ComposeError` (`INVALID_BOARD_PANELS`, or the size codes above). `BoardLayoutRuns` and
`restorePanelLayout` use the same function, so a server and a board accept the same snapshots.

## Sync Rules

Declarative event routing between UIs:

```typescript
const orchestration = {
  layout: "split",
  sync: [
    // When postgres:query emits "filter", update viz:render
    { from: "postgres:query", event: "filter", to: "viz:render", action: "update" },

    // Broadcast to all UIs when date changes
    { from: "date:picker", event: "change", to: "*", action: "refresh" },
  ],
  // Extract and share context across all UIs
  sharedContext: ["workflowId", "userId"],
};
```

Stable component IDs may be used in routes, including when the same tool is instantiated more than
once. A repeated tool name without explicit IDs is rejected instead of silently routing to the last
panel.

## Component surfaces

A componentized MCP App advertises small domain components and may expose a standalone default
surface. Component-only Apps omit the default and require Compose to select and arrange components
explicitly:

```yaml
sources:
  - id: thermal
    manifest: mcp-modelica
    surface:
      layout: { type: grid, columns: 2, gap: sm }
      components:
        - { id: status, component: modelica.execution-status }
        - { id: metrics, component: modelica.metrics }
    calls:
      - tool: modelica_simulate
```

The viewer advertises `io.casys.mcp.view-components/v1` during `ui/initialize`. Compose sends the
requested surface under `io.casys.mcp.surface/v1`; without an explicit request, the viewer's
standalone default is used when one exists, otherwise resolution returns `surface-required`. Unknown
keys resolve explicitly instead of silently disappearing. Legacy Apps continue unchanged.
`ui/compose/event` remains the cross-view event plane.

Components may also advertise event ports. A host can declare one stable policy and let Compose
resolve it against the components active in the current session:

```json
{
  "orchestration": {
    "layout": "split",
    "portSync": [{
      "event": "semantic.selection.changed",
      "action": "semantic.selection.apply"
    }]
  }
}
```

`portSync` is dynamic in topology, not in meaning. It routes only when the source surface currently
contains a component declaring the event and the target surface contains a distinct component
declaring the action. The payload is forwarded unchanged; Compose performs no identifier mapping.
Explicit `sync` rules remain available for named one-off routes.

For preflight, put the same `emits` / `accepts` names in the tool's `_meta.ui` or Compose manifest.
`validateComposition(tools, sync, portSync)` can then prove that at least one distinct source/target
pair exists before the Apps are opened. The runtime component catalog confirms the actual mounted
surface during `ui/initialize`.

See [`ADR 0005`](docs/decision-records/0005-component-surfaces-and-a2ui-boundary.md) for the
contract and A2UI boundary.

## Validation

Validate sync rules before composition:

```typescript
import { validateSyncRules } from "@mcpview/compose";

const result = validateSyncRules(
  [{ from: "a", event: "click", to: "unknown", action: "update" }],
  ["a", "b"],
);
// result.valid === false
// result.issues[0].code === "ORPHAN_SYNC_REFERENCE"
```

For a dynamic port policy, validate the pre-open tool manifests as well:

```ts
const result = validateComposition(tools, [], [{
  event: "semantic.selection.changed",
  action: "semantic.selection.apply",
}]);
```

## Collector API

```typescript
import { createCollector, defineWidgetLayout } from "@mcpview/compose";

const collector = createCollector();

// Collect from MCP tool results (auto-extracts _meta.ui.resourceUri)
const resource = collector.collect("tool:name", mcpToolResult, optionalContext);
// Returns CollectedUiResource | null

// Sizes are declared by the caller, as a widget layout or as widths
collector.collect("tool:chart", chartResult, undefined, {
  layout: defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] }),
});

collector.getResources(); // All collected resources in slot order
collector.clear(); // Reset
```

## MCP SDK Adapter

For projects using `CallToolResult` from `@modelcontextprotocol/client` (or an existing client with
the same result shape):

```typescript
import { createMcpSdkCollector } from "@mcpview/compose";

const collector = createMcpSdkCollector();

// Accepts SDK CallToolResult objects directly
// Automatically skips error results (isError: true)
collector.collectFromSdk("postgres:query", sdkCallToolResult, { query: "..." });

// Access the underlying core collector if needed
collector.inner.collect("manual", rawResult);

const resources = collector.getResources();
```

## MCP Server Integration

### Declaring composable tools

Use `uiMeta()` to declare `emits` and `accepts` on your tools:

```typescript
import { uiMeta } from "@mcpview/compose/sdk";

const tools = [
  {
    name: "einvoice_invoice_search",
    ...uiMeta({
      resourceUri: "ui://mcp-einvoice/doclist-viewer",
      emits: ["invoice.selected"],
      accepts: ["filter.apply"],
    }),
  },
];
```

If your server uses `@mcpview/server`, import the helpers from the compose SDK:

```typescript
import { composeEvents, uiMeta } from "@mcpview/compose/sdk";
```

### UI-side events with `composeEvents()`

UIs emit and listen to cross-UI events via a dedicated `ui/compose/event` channel, separate from the
MCP Apps protocol:

```typescript
import { composeEvents } from "@mcpview/compose/sdk";

const events = composeEvents();
events.emit("invoice.selected", { invoiceId: "INV-001" });
events.on("filter.apply", (payload) => applyFilter(payload.data));
events.destroy(); // cleanup
```

## Runtime — Dashboard from templates

The runtime module starts MCP servers, calls tools, and feeds results through the core pipeline to
produce complete dashboards:

```typescript
import { composeDashboardFromFiles } from "@mcpview/compose/runtime";

const result = await composeDashboardFromFiles(
  "./manifests/", // directory of .json manifest files
  "./dashboards/sales.json", // canonical agent-facing JSON manifest
  { customer_id: "CUST-001" }, // runtime args (replaces {{placeholders}})
);
await Deno.writeTextFile("dashboard.html", result.html);
```

The API above keeps the historical static rendering path. For a live local MCP Apps dashboard, load
the same template/manifests and call `composeAndServeDashboard()` instead:

```ts
import { composeAndServeDashboard, loadManifests, loadTemplate } from "@mcpview/compose/runtime";

const manifests = await loadManifests("./manifests");
const template = await loadTemplate("./dashboards/sales.json");
const dashboard = await composeAndServeDashboard(
  { manifests, template },
  { open: true },
);
```

The returned `ComposedDashboardHandle` owns its cluster until `dashboard.shutdown()` is called.
Standalone dashboards deny embedding by default. A trusted local product shell can opt in with an
exact reviewed origin:

```ts
const dashboard = await composeAndServeDashboard(
  { manifests, template },
  { open: false, frameAncestors: ["http://127.0.0.1:60060"] },
);
```

Only valid HTTP(S) origins are admitted to the generated `frame-ancestors` policy.

### Manifest

Each MCP server has a JSON manifest describing its transport and tools. Generated at build time — no
server startup needed for discovery.

```json
{
  "name": "mcp-einvoice",
  "transport": {
    "type": "http",
    "url": "http://localhost:3015",
    "protocol": "auto"
  },
  "tools": [
    {
      "name": "invoice_search",
      "emits": ["invoice.selected"],
      "accepts": ["filter.apply"],
      "appCallable": true
    }
  ]
}
```

Transport: `"stdio"` (cluster starts the process with `--http --port=0`) or `"http"` (connect to an
existing server). HTTP `protocol` defaults to `"auto"`: stateless MCP `2026-07-28` is tried first,
then Compose falls back only for a compatible legacy response to initialized Streamable HTTP. Pin
`"streamable-http"` or `"stateless-2026-07-28"` when the endpoint is known.

`appCallable` is deny-by-default. Set it only for an MCP App method that may be invoked through a
local Compose panel. A panel can read only the original `ui://` resource that created it; it cannot
select another server or resource.

### Template

Dashboard templates are YAML — typically generated by an agent, not written by hand.
`{{placeholders}}` are replaced with runtime args at compose time.

```yaml
name: Sales Dashboard
sources:
  - manifest: mcp-einvoice
    calls:
      - tool: invoice_search
        args: { customer_id: "{{customer_id}}" }
  - manifest: mcp-dataviz
    calls:
      - tool: render_chart
orchestration:
  layout: split
  sync:
    - from: "mcp-einvoice:invoice_search"
      event: invoice.selected
      to: "mcp-dataviz:render_chart"
      action: data.update
  sharedContext:
    - customer_id
```

## Event Bus Protocol

The rendered HTML includes a JavaScript event bus implementing:

- **`ui/initialize`** -- Handshake with host capabilities (MCP Apps SEP-1865)
- **`ui/notifications/initialized`** -- Gate before the full initial tool result is sent
- **`ui/compose/event`** -- Dedicated cross-UI event routing (mcp-compose protocol)
- **`ui/notifications/tool-result`** -- Full initiating result delivered after initialization
- **`tools/call` / `tools/list`** -- Only when the slot has a local route and manifest grant
- **`resources/read` / `resources/list`** -- Only for the resource bound to that slot

All messages use JSON-RPC 2.0 via `postMessage`.

Compose does not deliver messages to a conversation or model, so it does not advertise the `message`
host capability (including `message.text`). Viewers should treat this channel as unsupported. Direct
`ui/message` requests receive JSON-RPC error `-32601` (method not found), never a delivery
acknowledgement; notifications without an `id` receive no response. This follows the
[three-channel ADR's "No false success" rule](../view/docs/decision-records/0005-three-view-channels.md).

## Error Codes

**Core errors (`ErrorCode`):**

| Code                            | Description                                                    |
| ------------------------------- | -------------------------------------------------------------- |
| `ORPHAN_SYNC_REFERENCE`         | Sync rule references unknown tool name                         |
| `CIRCULAR_SYNC_RULE`            | Sync rule routes to itself                                     |
| `INVALID_LAYOUT`                | Invalid board layout value                                     |
| `MISSING_RESOURCE_URI`          | Missing resourceUri in UI metadata                             |
| `NO_UI_METADATA`                | Tool result has no UI metadata                                 |
| `EMPTY_RESOURCES`               | No resources provided to composer                              |
| `WIDGET_LAYOUT_WIDTHS_MISMATCH` | `supportedWidths` differs from the widths of the widget layout |
| `INVALID_SUPPORTED_WIDTHS`      | `supportedWidths` is not an array of positive safe integers    |
| `INVALID_BOARD_PANELS`          | Invalid panels given to `validatePanelLayoutRestore` or `open` |
| `SNAPSHOT_INVALID`              | `BoardLayoutRuns.stage` got a value that is not a snapshot     |
| `SNAPSHOT_VERSION_UNSUPPORTED`  | `BoardLayoutRuns.stage` got a snapshot version other than 1, 2 |
| `SNAPSHOT_UNKNOWN_PANEL`        | `BoardLayoutRuns.stage` got panel IDs other than the board's   |
| `SNAPSHOT_UNSUPPORTED_SIZE`     | `BoardLayoutRuns.stage` got a width or size a panel lacks      |

The collector, `resolveSupportedWidths`, `renderComposite` and `composeSnippetBoard` throw size
errors as `ComposeError` instances (a `TypeError`) with `code`, `detail`, `context` and `recovery`.
The context uses the keys `field` (a JSON Pointer), `expected`, `observed` and `reason`
(`not_an_array` or `not_a_positive_integer` for `INVALID_SUPPORTED_WIDTHS`). Widget layout and
declared view errors come from `@mcpview/contracts` as `WidgetLayoutError`.

**Code Mode errors (`CodeModeErrorCode`):** see `CODE_MODE_ERROR_CODES` in
`@mcpview/compose/code-mode`. Messages read `[execute] CODE: detail. Recovery: hint.`

**Runtime errors (`RuntimeErrorCode`):**

| Code                    | Description                               |
| ----------------------- | ----------------------------------------- |
| `MANIFEST_PARSE_ERROR`  | Invalid manifest JSON or structure        |
| `TEMPLATE_PARSE_ERROR`  | Invalid template YAML or structure        |
| `MANIFEST_NOT_FOUND`    | Template references unknown manifest      |
| `PROCESS_START_FAILED`  | MCP server failed to start                |
| `TOOL_CALL_FAILED`      | HTTP tool call returned an error          |
| `TOOL_CALL_TIMEOUT`     | Tool call exceeded timeout                |
| `TOOL_LIST_FAILED`      | MCP tools/list call returned an error     |
| `TOOL_LIST_TIMEOUT`     | MCP tools/list call exceeded timeout      |
| `RESOURCE_READ_FAILED`  | MCP resources/read call returned an error |
| `RESOURCE_READ_TIMEOUT` | MCP resources/read call exceeded timeout  |
| `RESOURCE_LIST_FAILED`  | MCP resources/list call returned an error |
| `RESOURCE_LIST_TIMEOUT` | MCP resources/list call exceeded timeout  |
| `PROCESS_DIED`          | Server process exited unexpectedly        |

## Development

```bash
deno task test      # Run the full test suite
deno task check     # Type check
deno task lint      # Lint
deno task fmt       # Format
```

See also [PRD.md](./PRD.md) and
[`docs/decision-records/0001-orchestration-authoring-boundary.md`](./docs/decision-records/0001-orchestration-authoring-boundary.md)
for the product boundary.

## Design Principles (AX)

This library follows [AX (Agent Experience)](https://github.com/AXDesignPattern) principles:

- **Pure core** -- No I/O, network, filesystem, or runtime client dependency in `core/`
- **Narrow runtime dependency** -- The optional runtime uses the official MCP SDK for legacy
  Streamable HTTP plus a small protocol-defined stateless adapter
- **Deterministic** -- Same inputs produce same outputs (UUID isolated)
- **Machine-readable errors** -- Structured `ErrorCode` + `ValidationIssue`, not string throws
- **Fail-fast** -- Invalid sync rules rejected upfront, no silent fallbacks
- **Composable primitives** -- Each pipeline step works independently
- **Narrow contracts** -- Functions take minimal inputs, maximal type safety
- **Co-located docs** -- JSDoc + @example on every public export

## License

MIT
