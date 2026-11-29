# renderer

Render composite descriptors into self-contained HTML for an MCP Apps parent.

## API

- `renderComposite(descriptor, options?)` — generate a complete HTML5 document. Omitting `options`
  preserves the static renderer behaviour.
- `resolveRendererSlots(descriptor, options?)` — resolve the serializable per-slot contract used by
  the event bus.

## Pipeline position

Final pure presentation stage: a composite descriptor in, HTML string out. It does not read MCP
resources or start a server.

## Interactive slot options

An interactive runtime may supply, per numeric slot:

- a local iframe source and exact expected origin;
- a local JSON-RPC endpoint;
- `serverTools` and/or `serverResources` capability flags;
- the complete initial `CallToolResult`;
- a sandbox override.

The default interactive sandbox permits scripts and retains the child origin. The runtime is
responsible for assigning a unique child loopback origin, so that this does not grant same-origin
access to the parent or siblings.

## Event-bus behaviour

The generated browser code implements JSON-RPC 2.0 over `postMessage` and:

- replies to `ui/initialize` with only implemented host capabilities;
- waits for `ui/notifications/initialized` before delivering the complete initial result as
  `ui/notifications/tool-result`;
- relays `tools/call`, `tools/list`, `resources/read`, and `resources/list` only when that slot was
  explicitly given the matching capability and route;
- routes declared `ui/compose/event` traffic between panels, including `to:
  "*"` broadcasts;
- verifies both the source iframe window and configured origin when a runtime supplies an expected
  origin;
- sizes a viewer from its `ui/notifications/size-changed` reports, capped at `MAX_VIEWER_HEIGHT`
  (2400 px, advertised as `containerDimensions.maxHeight`). Taller content scrolls inside the
  iframe. After `VIEWER_HEIGHT_LOOP_STEPS` (3) consecutive growths of the same size, the viewer is
  suspected of measuring its own frame: it returns to its height before the growth and, if it
  reports that height plus the growth step within `VIEWER_HEIGHT_PROBE_MS` (400 ms), stays there;
  silence means real content and the last height is applied. It logs `VIEWER_HEIGHT_CAPPED` or
  `VIEWER_HEIGHT_LOOP`;
- switches the board to intrinsic rows on the first report. A viewer that never reports keeps the
  height of its template track at that moment, and never less than 200 px.

Embedded as an App, the board fills its frame until the enclosing host accepts `ui/initialize` with
the same protocol version (or offers ChatGPT's `notifyIntrinsicHeight`). A refused reply is logged
as `CARD_HANDSHAKE_FAILED` with the expected and received versions. Viewer heights are buffered
until then (`data-compose-card-pending` on the board, released by `compose-card-ready`).

It never itself chooses an MCP server, tool, or resource. User-controlled content is HTML-escaped
and inline configuration is safely serialized.
