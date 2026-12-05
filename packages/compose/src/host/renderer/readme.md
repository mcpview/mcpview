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
  iframe, and the cap also bounds a viewer that measures its own frame. It logs
  `VIEWER_HEIGHT_CAPPED` once per viewer;
- caps a viewer with a widget layout at the `maxHeight` of its current preset instead. The preset is
  the panel's `data-compose-size` when the layout declares it, else the preset nearest the iframe
  width (the wider one on a tie, the smaller size at a shared width). The host context carries that
  `maxHeight` in `containerDimensions` and the `io.mcpview.widget-size/v1` key. It reads
  `data-compose-size` with `getAttribute`. It logs
  `{ code: "VIEWER_CEILING_REACHED", field: "/children/<i>/layout", observed, limit, unit: "px" }`
  once per viewer and size, and
  `{ code: "VIEWER_HEIGHT_INVALID", field: "/children/<i>", reason, observed? }` once per viewer and
  reason for a height that is not a positive finite number. `field` is a JSON Pointer into the
  descriptor given to `renderComposite`. On `compose-panel-size-change` from the board it applies
  the last reported height again and sends `ui/notifications/host-context-changed`;
- switches the board to intrinsic rows on the first report. A viewer that never reports keeps the
  height of its template track at that moment, and never less than 200 px.

Height sizing and the embedded handshake apply to split, grid, stack and areas layouts. A `tabs`
layout fills its frame, and its viewers get no preset ceiling or size key.

## Panel controls

`panel-resizing.js` reads `data-compose-sizes` (the JSON of `widgetLayoutPresets(layout)`) and
`data-compose-kind` on each panel. With a valid pair, every stop is a preset and the applied size is
written to `data-compose-size`; a change of applied size dispatches `compose-panel-size-change` on
the board. An invalid pair logs `{ code: "PANEL_SIZES_INVALID", field, reason }` and the panel keeps
`data-compose-widths`. `field` is `/children/<i>/layout`, with `/kind` or `/sizes/<j>` appended when
the kind or the preset at index `<j>` is refused, and `<i>` is the panel's position among the
board's panels in document order. The function is embedded as source in the standalone host, so its
helpers live inside it, including copies of `WIDGET_KINDS` and `WIDGET_SIZES` that a test compares
with `@mcpview/contracts`. Choices are kept in the order the user made them: when two grown panels
need the same space, the earlier choice keeps it. `panel-snapshot.js` captures version 2 snapshots,
whose `choices` list keeps that order, and restores versions 1 and 2 through
`validatePanelLayoutRestore`.

Embedded as an App, the board applies viewer heights at once and offers `ui/initialize` to the
enclosing host. A host that refuses it (an error reply or another protocol version) is logged as
`CARD_HANDSHAKE_FAILED`; the board then fills its frame again (`data-compose-card-refused`) and
ignores later viewer reports for sizing. A plain iframe that never replies keeps resizing, and
ChatGPT's `notifyIntrinsicHeight` keeps sizing the card.

It never itself chooses an MCP server, tool, or resource. User-controlled content is HTML-escaped
and inline configuration is safely serialized.
