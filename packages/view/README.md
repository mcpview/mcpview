# `@mcpview/view`

Browser-side core runtime for MCP Apps. It creates the ext-apps connection, applies host styles,
provides memory-only view routing, handles result and teardown lifecycle, capability-gates calls to
the originating MCP server, and exposes the optional Compose event channel.

## Install

```bash
# Deno (JSR)
deno add jsr:@mcpview/view

# Node (npm)
npm i @mcpview/view
```

```ts
import { createMcpApp, defineView } from "@mcpview/view";

const app = await createMcpApp({
  info: { name: "Engineering Viewer", version: "0.1.0" },
  root: document.getElementById("root")!,
  views: {
    home: defineView({ render: () => "<h1>Ready</h1>" }),
  },
  initialView: "home",
});
```

The root export has no component kit, theme, React, or Preact export. React remains an optional
adapter subpath for existing component trees:

```tsx
import { readStructuredContent } from "@mcpview/view";
import { defineReactView } from "@mcpview/view/react";

const detail = defineReactView<State, { id: string }, Invoice>({
  async onEnter(ctx, { id }) {
    return readStructuredContent<Invoice>(await ctx.callTool("invoice_get", { id }));
  },
  component: ({ ctx, data }) => (
    <InvoiceViewer
      invoice={data}
      onBack={() => ctx.navigate("list")}
    />
  ),
});
```

React and ReactDOM are optional npm peers and are never loaded by the main export.

## MCP SDK v2

Node consumers require Node 20+. This runtime uses `@modelcontextprotocol/ext-apps@^2.0.3`,
`@modelcontextprotocol/client@^2.3.1` and `zod@^4.2.0`. Import MCP types from
`@modelcontextprotocol/client` and schemas from `@modelcontextprotocol/core`. View tool schemas need
`~standard.jsonSchema`; Zod 4.2+ supplies it.

The iframe protocol remains compatible with ext-apps 1.x hosts. The underlying `app` escape hatch
follows v2: custom handlers use method names and `ctx.mcpReq.signal` / `ctx.mcpReq.id`; remote
failures use `ProtocolError`, and local failures use `SdkError` with string codes. See the
[upstream migration guide](https://apps.extensions.modelcontextprotocol.io/api/documents/migrate-to-v2.html).

Tool results can carry any JSON value in `structuredContent`. The convenience helpers
`readStructuredContent()` and `readResultData()` continue to return only records. Read the raw
result for arrays, primitives or null; their presence never enables legacy text fallback.

## Package boundaries

- `@mcpview/contracts` owns the dependency-free App/resource manifest, composition, semantic
  selection, and recorded-session compatibility contracts. The compatibility subpath
  `@mcpview/view/contracts` re-exports it.
- `@mcpview/components` owns component catalogs, surface mounting, generic presentation roles, the
  ERPNext-inspired theme, Preact bindings, and the Deno/JSR result-viewer scaffold.
- `@mcpview/view` owns only the iframe lifecycle, routing, results, events, tools, sampling, and
  optional React adapter, plus the renderer-neutral active-context engine and, under
  `@mcpview/view/refresh`, the viewer data-refresh engine. Neither subpath loads the App lifecycle.

Domain rendering stays in the owning MCP App. The generic component package deliberately contains no
CAD, Modelica, FEA, SysML, ERP, or other domain viewer.

## App-owned resource manifests

Server-side code should import the standalone contracts package:

```ts
import {
  defineViewAppManifest,
  VIEW_APP_MANIFEST_SCHEMA,
  VIEWER_SESSION_APPLY_ACTION,
} from "@mcpview/contracts";

export const manifest = defineViewAppManifest({
  schemaVersion: VIEW_APP_MANIFEST_SCHEMA,
  app: { id: "io.casys.mcp-example.results", title: "Example results", version: "1.0.0" },
  resources: [{
    uri: "ui://mcp-example/results-viewer",
    ownership: "whole-view",
    resultSchemas: ["io.casys.example.result/1.0"],
    acceptedActions: [VIEWER_SESSION_APPLY_ACTION],
    sessionSchemas: ["io.casys.thread.example-viewer-session/1.0"],
  }],
});
```

A `whole-view` resource is valid without a component catalog. `viewer.session.apply` and
`sessionSchemas` are an inseparable resource-level declaration; compatibility is never inferred from
whichever components happen to be mounted.

## Recorded viewer sessions

Declare `viewerSession` on `createMcpApp()`. The runtime calls `onViewerSession()` before
`connect()`, buffers valid early actions until the initial route and handle exist, and serializes
delivery. The host forwards an opaque payload; the owning App validates the versioned envelope
before interpreting it:

```ts
const app = await createMcpApp<State, ExampleViewerSession>({
  // ...info, root, views, initialView
  viewerSession: {
    validate: isExampleViewerSession,
    async onSession(session, _payload, app) {
      app.ctx.state.currentSession = session;
      await app.navigate("result", session);
    },
  },
});
```

The subscription belongs to the App resource and is disposed with it; mounted components never own
it. Disposal is synchronous: it unsubscribes, drops queued sessions, and revokes both `app.navigate`
and `app.ctx.navigate` on the session callback facade. It does not wait for or cancel arbitrary
callback code already in flight; that code may finish, but it cannot navigate late through the
revoked facade. The underlying router remains independently fail-closed after App disposal.

The surface Apps of `@mcpview/components` (`/surface`, `/preact`) take the same flow as a
`viewerSession: { validate, toState }` pair and keep the projected state across remounts.

## Host tool notifications

Pass `onToolInput`, `onToolInputPartial`, or `onToolResult` directly to `createMcpApp`. Each
callback receives the host notification and a complete `AppHandle`.

```ts
const app = await createMcpApp({
  // ...info, root, views, initialView
  async onToolResult(result, app) {
    if (result.isError) return;
    await app.navigate("summary", result.structuredContent);
  },
});
```

The callbacks are installed before `App.connect()`. Events received during the handshake or initial
route are buffered and replayed in arrival order after the handle exists. Async callbacks are
serialized; one failure does not stop later notifications.

Use `readStructuredContent()` for the normal data path or `readResultData()` when a legacy JSON text
fallback is explicitly requested. Neither helper prefers model-facing text over `structuredContent`.

For an executable two-view core bundle, see [`examples/basic`](./examples/basic/README.md). Run the
componentized result-viewer generator from JSR with
`deno run -A jsr:@mcpview/components@0.15.2/scaffold result-viewer <target>`. The Deno-only scaffold
is deliberately absent from the npm package.

## Active context

Import the optional engine from `@mcpview/view/context`. It uses the existing App's
`updateModelContext` transport; it never creates an App or sends a conversation message. Keep one
controller outside the render tree for each App instance, so a surface remount does not lose its
basket. Pass that controller to optional controls from `@mcpview/components/preact/context`.

In a document list, bind row activation to reading the document. Place a decorative
`DisclosureChevron` before the record identifier and a separate `ContextPinButton` at the end of the
row. Both controls come from `@mcpview/components/preact/controls`. Set the pin from the
acknowledged selection and bind its activation to the controller. A header pin can act on the
currently filtered, loaded records across pages. On a KPI, activating a dated point can update a
linked panel while an explicit pin adds that point to the conversation context.

The policy carries application-owned schema, field/resource limits and selection projections. The
graduated defaults keep up to three compact records, four to eight references, and turn a larger
selection into one caller-supplied query item. The query must identify a tool and filters that can
reproduce the selection. Stable IDs remain available at every tier. Compact records and the final
serialized snapshot are bounded; a policy rejects an invalid or oversized snapshot before transport.

Display the controller's acknowledged `selections` in the basket and its separate `pending` and
error state. For selectable rows, `selectionState(itemOrId)` returns `selected`, `adding`,
`removing` or `none`; `isSelected(item)` continues to mean host-confirmed membership.
`desiredSelections` represents local intent, including a pointer preview before transport. Writes
are serialized. A new root scope invalidates captured actions and clears the host contribution only
if this controller's writes may still be what the host holds (its replacement was the latest
acknowledged, or a later write is unconfirmed). A later acknowledged replacement sent through the
shared controller queue revokes that ownership, so it is not erased. Writes made directly with
`activateContext()` bypass this ledger, and a later write whose delivery is unconfirmed (for example
a timeout) leaves the cleanup conservatively clearing the previous basket. While a previous scope's
cleanup could not run or failed, conversation actions stay blocked. Navigation within the same root
keeps the basket. Reconcile refreshed data with explicit groups. For applications that intentionally
assign selection and drill-down to the same target, connect the optional click arbiter's `onPreview`
to `actions.previewToggle(item)` for immediate desired selection and pending feedback. Its default
500 ms window delays only the host write; a double-click at 200 ms cancels the preview without a
write. Supply `onSingle` for immediate Space/assistive activation. Configure the delay for the
gestures the App supports. Each first click keeps its own deadline, including repeated independent
sequences on the same target. Local detail cancels only that target's unresolved gestures; reserve
`cancelScope` for replacing the root dataset.

Resource attachment is an explicit action. Disclose the filename, size and destination before
sending it; binary resources have no automatic text conversion. The capability ladder uses announced
structured content or JSON text, with bounded resource/text fallbacks. An unsupported host keeps
local detail navigation available and receives no `sendMessage` fallback.

See [`examples/context`](./examples/context/README.md) for a current-App integration and the
3/8/query policy. This is experimental: a host ACK proves host acceptance, not model consumption.
Cross-iframe supersession and production host conformance remain open. There is no automatic
host-removal event wiring; an App can route explicit removed IDs to
`controller.reconcileHostRemoval(ids)`.
[ADR 0006](./docs/decision-records/0006-active-context-contract.md) remains Proposed. Teardown
cleanup is best-effort and cannot guarantee that a host discards context after the view closes.

## Data refresh

Import the optional engine from `@mcpview/view/refresh`. It keeps the data on screen current when
the host does not push a new tool result. It never loads `@modelcontextprotocol/ext-apps`: the view
supplies the read, and the engine only decides when to call it and whether to keep the answer.

The view builds the read from a tool it knows and arguments it validated. Never pass a tool name
taken from a result to `callServerTool` unchecked. `readOnlyHint` is not a guarantee, and the server
checks every call regardless of what the view believes about the tool.

```ts
import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { bindRefreshTriggers, createViewerRefresh } from "@mcpview/view/refresh";

const refresher = createViewerRefresh<CallToolResult>({
  isSupported: () => app.getHostCapabilities()?.serverTools !== undefined,
  onResult: (result) => render(result.structuredContent),
  onState: (state) => showStatus(state), // idle | refreshing | failed (keep the old values)
});
const unbind = bindRefreshTriggers(refresher);

// The host pushed a result: say how to read it again (the tool is fixed by the view).
app.ontoolresult = (result) => {
  render(result.structuredContent);
  const filters = parseFilters(result.structuredContent); // validated by the view, or undefined
  // Nothing to read again: pass undefined so the previous target is not kept.
  refresher.setRead(
    filters === undefined
      ? undefined
      : (signal) => app.callServerTool({ name: "list_orders", arguments: filters }, { signal }),
  );
};

// The user asked for a refresh.
refreshButton.onclick = () => refresher.refresh("manual");

// Teardown.
unbind();
refresher.dispose();
```

The example is for a view that creates its own `App`. With `createMcpApp`, do not assign
`ctx.app.ontoolresult`, which would replace the framework's dispatcher: call `setRead()` from the
`onToolResult` option instead.

`App.callServerTool(params, options)` takes a `RequestOptions` as second argument; its `signal`
cancels the request when the answer is no longer wanted.

Wrap a drag or a batch of queued writes in `hold()`:

```ts
const release = refresher.hold(); // drag starts, or writes are queued
// ... later, once the drag ended or every write is confirmed:
release();
await refresher.refresh("after-write");
```

`hold()` invalidates the read in flight, so it cannot overwrite the local change, and nothing reads
until every hold is released. While held, passive triggers are skipped (`held`), and `manual` and
`after-write` calls wait for the last release, then share one read. Call
`refresher.refresh("after-write")` once the writes are confirmed: it invalidates at once, then reads
one time. An awaited `manual` or `after-write` call reports the read that includes its write: if a
newer `after-write` or a hold takes its read over, the call resolves with the outcome of the read
that replaces it, so `applied` means that a read started after the write is on screen. A failed
refresh never calls `onResult`, so the values on screen stay. Keep `onResult` synchronous where you
can, since the engine cannot cancel a rendering already under way, and never await `refresh()` from
inside it. Passive triggers (focus, visibility, optional timer) are skipped while the engine is
held, while a read is pending, or within `floorMs` of the last read. Rules a viewer must apply on
its side:

- `invalidate()` alone does not block passive reads. Wrap a pending server-side commit or a
  read-back delay in `hold()`, then `release()` and `refresh("after-write")`; otherwise a passive
  read can start in the delay and apply pre-commit data.
- `hold()` aborts a passive read already in flight, and `release()` starts nothing when no call
  waits. When a drag is cancelled without a write, call `refresh("manual")` after the release.
- `refresh("after-write")` resolves `skipped` `unsupported` while `isSupported()` is false, and
  nothing stays pending. If the post-write read is mandatory, retry it once the capability returns.
- Map the outcomes explicitly: `applied` is fresh, `superseded` means newer data is already on
  screen (for example a host push), only `failed` is an error, and `skipped` needs its own handling
  by `reason`.
- `timeoutMs` (default 15000) is the engine expiry, separate from any timeout of the view's own tool
  call. Pass the same value when the view already uses a shorter one.

[ADR 0007](./docs/decision-records/0007-viewer-data-refresh.md) records the design, and the
[refresh demo](./examples/refresh-demo/README.md) shows it in a chat host.
