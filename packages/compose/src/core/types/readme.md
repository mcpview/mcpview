# types

Shared type definitions for the mcp-compose composition pipeline.

## Contents

- `layout.ts` — `UiLayout` union type and validation (`split`, `grid`, `stack`, `tabs`)
- `sync-rules.ts` — `UiSyncRule` (input) and `ResolvedSyncRule` (output with slot indices)
- `orchestration.ts` — `UiOrchestration` combining layout, sync, and sharedContext
- `resources.ts` — `CollectedUiResource` (slot-indexed resource from collector) and
  `resolveSupportedWidths`, the widths a viewer offers from its widget `layout` or its
  `supportedWidths`
- `descriptor.ts` — `CompositeUiDescriptor` (final output consumed by renderer)
- `mcp-apps.ts` — SEP-1865 MCP Apps spec types (`McpToolResult`, `McpUiToolMeta`, etc.)
- `errors.ts` — `ErrorCode` enum, `ComposeError` (thrown, with `code`, `context` and `recovery`) and
  `ValidationIssue`/`ValidationResult` shapes

## Design

Types are transport-agnostic and reusable across all core slices. Apart from the size checks in
`resources.ts`, no business logic lives here, only shapes and stable identifiers.
