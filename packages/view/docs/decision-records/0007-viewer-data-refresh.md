# ADR 0007: Viewer Data Refresh

Date: 2026-11-29 Status: Proposed

Amends view ADR 0002 items 2–3, and details the `@mcpview/view/refresh` subpath planned in root
ADR 0002. View ADR 0001 §7 (no automatic refresh on every tool result) still applies.

## Context

A view shows the result of one tool call and gets old. Nothing pushes new data to the existing
views, so they call a read tool again, for example when the user comes back to the window. Each
server writes this itself. The ERPNext pilot (github.com/Casys-AI/mcp-erpnext) and a second,
React-based server each carry a version, and they have diverged: the pilot's drops out-of-order
responses, the other does not. `mcpview` has no such engine.

Three facts shape the design:

- Existing views read a refresh request (tool name and arguments) from a tool result. For a view
  this is untrusted input. A list of allowed tool names does not make it safe: with an allowed tool,
  changing one identifier reads another document.
- The read can legitimately use another tool than the call that produced the view. After creating a
  document, a view re-reads it with the matching `get` tool.
- Most pilot views use the `ext-apps` `App` directly, not `createMcpApp`. A refresh engine tied to
  `createMcpApp` or `startSurfaceApp` would not reach them.

A host push into a composed view (issue 68) was closed as not planned.

## Decision

### The view owns the read

The engine receives a function, `read(signal)`. The view builds it from a tool it knows and
arguments it has validated for the document on screen. The engine knows no tool name and no
argument: it only decides when to call `read` and whether to keep the answer.

A view that supplies no `read` is never refreshed. A request carried by a result is information the
view may use after checking it, not an order.

### Transitions

- **New host result.** In one step, the read in flight is invalidated and the target is replaced. If
  the new result yields no target, the target is cleared. A target kept from an earlier result would
  bring the previous document back. A failure of the previous target is cleared too.
- **Confirmed write.** The view invalidates the read in flight at once, then asks for one rerun when
  it is ready. Older values must not come back in between. A caller that awaits the rerun is never
  left with a read that predates its write: when a newer `after-write` or a hold takes its read
  over, it resolves with the outcome of the read that replaces it.
- **Local changes in progress.** `hold()` invalidates the read in flight and blocks every read until
  the last hold is released. Waiting `manual` and `after-write` calls then share one read on the
  next microtask; `setRead()` keeps them for the new target, `setRead(undefined)` resolves them
  `no-read`, and `dispose()` resolves them `superseded`.
- **Late answers.** A response or an error from an invalidated read is ignored. After `dispose()`,
  everything is ignored.

### Behaviour

- **Triggers stay under the view's control.** A separate, optional binding connects focus,
  visibility and an opt-in timer. The view holds refreshes back with `hold()`, for example while the
  user drags a card or while writes are queued; passive calls are then skipped as `held`, and the
  binding has no option of its own for it. Nothing runs while the document is hidden.
- **Floor.** A focus, visibility or timer refresh waits two seconds after the last read started. A
  manual refresh, the reread after a write and the read after the last release of a hold ignore that
  floor.
- **One accepted read at a time.** A manual refresh joins a pending read. `after-write` calls made
  in the same tick share one new read.
- **Applying.** `onResult` should render synchronously where it can, since a rendering already under
  way cannot be cancelled. It must not await a refresh of the same instance.
- **Timeout.** 15 seconds by default, configurable, passed on through the signal. A local expiry
  does not prove that the server stopped working.
- **Failure.** The values on screen stay. The engine reports a coded status, for example `timeout`
  or `failed`. An `isError` result never replaces data. A host that does not announce `serverTools`
  gets no refresh, reported as `unsupported`.

### What this does not guarantee

`readOnlyHint` is what a tool declares about itself, not a proof. The server checks access rights on
every call, including each refresh. The engine narrows what a view can get wrong; it does not
replace those checks.

### Slices

1. **Engine, `@mcpview/view/refresh`.** Framework-neutral, no server or wire change, usable with a
   plain `App`. Port the pilot's sequencing, not only the throttle gate named in view ADR 0002.
   Before the API is fixed, prove it on two cases: a board that defers reads during drag and queued
   writes, and a slow read that must not overwrite a newer host result.
2. **Later: format and server helper.** A shared request block, `_meta["dev.mcpview/refresh"]` =
   `{ version: 1, toolName, arguments }`, in `@mcpview/contracts`, and a server helper that attaches
   it only for a target declared `readOnlyHint: true` and not destructive. It can wait: the pilot
   already carries its own block in `_meta`. Root ADR 0002 conditions this move on hosts being
   confirmed to relay `_meta` to views.
3. **Later, on demand.** A `startSurfaceApp` option and a React hook.

Shape of slice 1, as implemented:

```ts
const refresher = createViewerRefresh({ onResult, onState, timeoutMs });
// New host result: the view builds the read, or passes undefined.
refresher.setRead((signal) => callTool("invoice_get", { name }, signal));
refresher.invalidate(); // a drag or a write starts
await refresher.refresh("after-write"); // the write is confirmed: read once
refresher.dispose();
```

## Not in scope

Host push, timers by default, synchronising separate MCP Apps, replaying writes, and the pilot's
navigation enrichment.

## Open questions

- Several views in one frame (a Code Mode board) refresh on the same focus event. Slice 1 has no
  shared scheduler; measure latency and refusals on a board before adding a limit.
- Which chat hosts announce `serverTools`, and which relay `_meta` to views. The Compose local host
  announces `serverTools` when a route is configured.
- The two-second floor and the 15-second timeout are starting values, not measured ones.

## Consequences

- Two existing consumers can delete their own gate and sequence code, which meets the rule that no
  subpath ships without a second consumer.
- Each view writes its own `read`. That is a small upkeep cost, paid on purpose.
