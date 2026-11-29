# ADR 0007: Viewer Data Refresh

Date: 2026-11-29 Status: Proposed

Amends view ADR 0002 items 2–3, and details the `@mcpview/view/refresh` subpath planned in root
ADR 0002. View ADR 0001 §7 (no automatic refresh on every tool result) still applies.

## Context

A view shows the result of one tool call and gets old. Nothing pushes new data to the existing
views, so they call the read tool again, for example when the user comes back to the window. Each
server writes this itself. The ERPNext pilot (github.com/Casys-AI/mcp-erpnext) and a second,
React-based server each carry a version, and they have diverged: the pilot's drops out-of-order
responses, the other does not. `mcpview` has no such engine.

Two facts shape the design:

- The refresh request (tool name and arguments) travels inside a tool result. For the view it is
  untrusted input: a server bug, or upstream data reaching that field, could name a tool that
  writes.
- Most pilot views use the `ext-apps` `App` directly, not `createMcpApp`. A refresh engine tied to
  `createMcpApp` or `startSurfaceApp` would not reach them.

A host push into a composed view (issue 68) was closed as not planned.

## Decision

### Behaviour

- **Opt-in by the server.** A result without a refresh request is never refreshed.
- **Triggers.** On by default: the window regains focus or becomes visible. Always available: a
  manual `refresh()`. Forced: after a write the view itself made. Opt-in: a timer. Nothing runs
  while the document is hidden.
- **Failure.** The values on screen stay. The engine reports a coded status, for example
  `unsupported`, `tool-not-allowed`, `timeout` or `failed`. An `isError` result never replaces data.
- **Ordering.** One call in flight per instance. A result pushed by the host invalidates it, so a
  late response is dropped. Forced requests made during a call collapse into one rerun.
- **Lifecycle.** Each call has a timeout. After `dispose()`, late responses are ignored.

### Safety

Neither layer relies on the other, or on the host.

1. **View.** `allowedTools` is required and set in the view's own code. A request naming any other
   tool is refused with `tool-not-allowed`. A tool list carried by the result is not an independent
   check. Arguments must be plain JSON within a size limit.
2. **Server.** The helper that attaches a request accepts a target only if it is declared
   `readOnlyHint: true` and not destructive. A mutating call is never replayed.

App-only visibility hides a tool from the model; it does not stop a call by name
(`registerAppOnlyTool`). The Compose local host already filters calls by tool name; this design does
not assume other hosts do.

### Slices

1. **Engine, `@mcpview/view/refresh`.** Framework-neutral, no server or wire change. The view
   supplies `callTool`, `allowedTools` and the request it read from its result, so it works with a
   plain `App`. Port the pilot's sequencing, not only the throttle gate named in view ADR 0002. A
   separate small binding connects focus, visibility and the optional timer.
2. **Format and server helper.** `_meta["dev.mcpview/refresh"]` holding
   `{ version: 1, toolName, arguments }`, read and written by `@mcpview/contracts`, plus the server
   helper above. `_meta` because some hosts show `structuredContent` to the model. Root ADR 0002
   conditions this move on the host matrix confirming that hosts relay `_meta` to views.
3. **Later, on demand.** A `startSurfaceApp` option, a React hook, and a shared per-frame scheduler.

Illustrative shape for slice 1; names are not final:

```ts
const refresher = createViewerRefresh({ callTool, allowedTools, onResult, onStatus });
refresher.setRequest(request); // read from the tool result
refresher.invalidate(); // the host pushed a newer result
await refresher.refresh(); // manual
refresher.dispose();
```

## Not in scope

Host push, timers by default, synchronising separate MCP Apps, replaying writes, and the pilot's
navigation enrichment.

## Open questions

- Several views in one frame (a Code Mode board) all refresh on the same focus event. Is a shared
  concurrency limit needed, and from how many views?
- The existing views ignore the minimum interval on focus and visibility. Keep that, or set a short
  floor so that repeated clicks do not repeat calls?
- Default timeout value.
- Which hosts announce `serverTools`, and which relay `_meta` to views.

## Consequences

- Two existing consumers can delete their own gate and sequence code, which meets the rule that no
  subpath ships without a second consumer.
- Each view lists the tools it accepts to call again. That is a small upkeep cost, paid on purpose.
