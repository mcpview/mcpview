# collector contract

## Role

Extract UI metadata from raw MCP tool results and build a slot-ordered resource list.

## Inputs

- Raw tool result payload (any shape — defensive extraction)
- Source tool name (`string`)
- Optional context (`Record<string, unknown>`)
- Optional options: `componentId`, `surface`, `supportedWidths`, widget `layout`

## Outputs

- `CollectedUiResource | null` per call
- `CollectedUiResource[]` via `getResources()`

## Invariants

- Slot numbering is stable and append-only per collector instance.
- Results without `_meta.ui.resourceUri` return `null` and consume no slot.
- `getResources()` returns a defensive copy.
- Sizes come only from the options, never from the tool result. A `layout` is stored in canonical
  form. Invalid `supportedWidths` throw `ComposeError` with code `INVALID_SUPPORTED_WIDTHS`. When
  `supportedWidths` is given next to a `layout` it must equal the layout widths, or the call throws
  `ComposeError` with code `WIDGET_LAYOUT_WIDTHS_MISMATCH`. Error pointers (`field`) are relative to
  the options, such as `/supportedWidths/1`. A refused resource takes no slot.

## Dependency constraints

- Imports only from `../types/` (resources, mcp-apps, errors) and `@mcpview/contracts`.
- No dependency on sync, composer, renderer, sdk, or host.
