# Changelog

All notable changes to `@mcpview/contracts` (published as `@casys/mcp-view-contracts` up to 0.1.1)
will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-05

### Added

- Widget size presets. `WIDGET_KINDS` (`stat`, `table`, `chart`, `diagram`), `WIDGET_SIZES`
  (`small`, `medium`, `large`), `WIDGET_GUTTER_PX` (10) and `WIDGET_SIZE_PRESETS` give one width and
  one maximum height per kind and size. Widths are 380, 640 and 960 px. Maximum heights are 160, 160
  and 330 px for `stat`, and 330, 330 and 500 px for the other kinds. A maximum height is a ceiling:
  content with a natural height may use less. `widgetSizePreset(kind, size)` returns one preset.
- Declarative widget layouts. `defineWidgetLayout({ kind, sizes })` and `parseWidgetLayout(value)`
  return a frozen `{ version: 1, kind, sizes }` with the sizes in canonical order. `sizes` is
  required and has no default. `widgetLayoutPresets(layout)` and `widgetLayoutWidths(layout)` derive
  the presets and the distinct ascending widths.
- Host context key `io.mcpview.widget-size/v1` (`WIDGET_SIZE_CONTEXT_KEY`). A host writes
  `defineWidgetSizeContext(kind, size)` under it; a view reads it with
  `readWidgetSizeContext(hostContext)`, which returns `null` when the key is absent. The key carries
  the size because stat medium and stat large are both 640 px wide.
- Declared widget views under the `_meta` key `io.mcpview/views` (`DECLARED_WIDGET_VIEWS_META_KEY`,
  at most `MAX_DECLARED_WIDGET_VIEWS` = 16 views): `defineDeclaredWidgetViews`,
  `readDeclaredWidgetViews` and `withDeclaredWidgetViews`. A view declares `layout`; the deprecated
  `supportedWidths` is still accepted alone, and must equal `widgetLayoutWidths(layout)` when both
  are present. The fields match `SnippetViewDeclaration` in `@mcpview/compose`, which uses the same
  key and is unchanged in this release.
- `WidgetLayoutError`, a `TypeError` thrown by all of the functions above, with a stable `code`
  (listed in `WIDGET_LAYOUT_ERROR_CODES`), a frozen `context` object and a `recovery` string.
  `toJSON()` returns these fields.

## [0.2.1] - 2026-11-26

### Added

- Added a versioned result annotation for selecting a declared App resource. The executor can
  identify a direct tool result or deliver a recorded session whose schema matches the publisher’s
  manifest. App code can decode the selection independently of the MCP SDK.

## [0.2.0] - 2026-10-17

### Changed

- Renamed from `@casys/mcp-view-contracts` to `@mcpview/contracts`. The whole family moves to the
  `@mcpview` scope on JSR and npm (repository `mcpview/mcpview`, site https://mcpview.dev,
  maintained by Casys). Same code and same API: only the dependency and import name change. The
  version moves to the next minor, and `@casys/mcp-view-contracts@0.2.0` stays published as a
  deprecated alias that re-exports this package.
- Schema and capability identifiers (`io.casys.*`) are unchanged: they are part of the wire
  contract, not of the package name.
- See the
  [migration guide](https://github.com/mcpview/mcpview/blob/main/docs/migration/casys-to-mcpview.md).

## [0.1.1] - 2026-09-18

### Fixed

- Update npm `repository` metadata to the renamed `Casys-AI/mcp-platform` repository. No code
  changes.

## [0.1.0] - 2026-08-31

### Added

- Initial release: dependency-free App/resource manifests and composition/session contracts, split
  out of `@casys/mcp-view`.
