# Changelog

All notable changes to `@casys/mcp-view-contracts` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-12-05

### Changed

- Follows `@mcpview/contracts` 0.4.0: both the JSR and npm publications now depend on
  `@mcpview/contracts@^0.4.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-contracts/CHANGELOG.md` for what 0.4.0 adds (the tool error contract
  `mcpview.tool-error/1` and quantity formatting).

## [0.3.0] - 2026-12-05

### Changed

- Follows `@mcpview/contracts` 0.3.0: both the JSR and npm publications now depend on
  `@mcpview/contracts@^0.3.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-contracts/CHANGELOG.md` for what 0.3.0 adds (widget size presets, widget
  layouts, the `io.mcpview.widget-size/v1` host context key and the `io.mcpview/views` declared
  views).

## [0.2.0] - 2026-10-17

### Changed

- **Deprecated alias.** Renamed from `@casys/mcp-view-contracts` to `@mcpview/contracts`: the whole
  family moved to the `@mcpview` scope. This package now re-exports `@mcpview/contracts` unchanged,
  with the same API and the same export sub-paths (`.`). Its npm publication is marked deprecated
  ("Moved to @mcpview/contracts"). The last release with code under this name is 0.1.1; its history
  is in the `@mcpview/contracts` changelog (`packages/view-contracts/CHANGELOG.md`).
- Both the JSR and npm publications depend on `@mcpview/contracts@^0.2.0`; the npm build derives
  that range from the Deno manifest so the two registries cannot drift apart. Compatible patches of
  the new package are adopted without another alias release.
- The export-name parity test (`mod_test.ts`) fails whenever the new package gains, drops, or
  renames an export or an entry point, and the npm publication smoke installs the declared lower
  bound as well as the newest compatible release.

### Documentation

- Added the
  [migration guide](https://github.com/mcpview/mcpview/blob/main/docs/migration/casys-to-mcpview.md):
  the package-name mapping and the import replacement. The rename is a package-name migration, not
  an API migration.
