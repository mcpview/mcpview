# Changelog

All notable changes to `@casys/mcp-view-components` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.18.0] - 2026-12-05

### Changed

- Follows `@mcpview/components` 0.18.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.18.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.18.0 brings.

## [0.17.0] - 2026-12-05

### Changed

- Follows `@mcpview/components` 0.17.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.17.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.17.0 brings.

## [0.16.0] - 2026-12-01

### Changed

- Follows `@mcpview/components` 0.16.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.16.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.16.0 brings.

## [0.15.0] - 2026-11-29

### Changed

- Follows `@mcpview/components` 0.15.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.15.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.15.0 brings.

## [0.14.0] - 2026-11-27

### Added

- Re-exports the reusable gesture controls through `./preact/controls`. The compatibility package
  now resolves `@mcpview/components@^0.14.0` on npm and JSR.

## [0.13.0] - 2026-11-26

### Added

- Re-exports `SnippetLibrary` through `./preact/components`. The alias now requires
  `@mcpview/components@^0.13.0` on JSR and npm.

## [0.12.0] - 2026-10-24

### Changed

- Follows `@mcpview/components` 0.12.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.12.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.12.0 brings.
- Re-exports `./preact/context`; the new lower bound includes those controls and the MCP SDK v2
  migration.

## [0.11.0] - 2026-10-18

### Changed

- Follows `@mcpview/components` 0.11.0: both the JSR and npm publications now depend on
  `@mcpview/components@^0.11.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/view-components/CHANGELOG.md` for what 0.11.0 brings.

## [0.10.0] - 2026-10-17

### Changed

- **Deprecated alias.** Renamed from `@casys/mcp-view-components` to `@mcpview/components`: the
  whole family moved to the `@mcpview` scope. This package now re-exports `@mcpview/components`
  unchanged, with the same API and the same export sub-paths (`.`, `./preact`,
  `./preact/components`, `./scaffold`, `./surface`, `./layout`, `./fonts`). Its npm publication is
  marked deprecated ("Moved to @mcpview/components"). The last release with code under this name is
  0.9.2; its history is in the `@mcpview/components` changelog
  (`packages/view-components/CHANGELOG.md`).
- Both the JSR and npm publications depend on `@mcpview/components@^0.10.0`; the npm build derives
  that range from the Deno manifest so the two registries cannot drift apart. Compatible patches of
  the new package are adopted without another alias release.
- `./scaffold` is Deno/JSR-only, exactly as in `@mcpview/components`: it is exported on JSR and
  absent from the npm package. `deno run -A jsr:@casys/mcp-view-components/scaffold` keeps working,
  prints a deprecation notice, and generates a project that imports `@mcpview/*`.
- The export-name parity test (`mod_test.ts`) fails whenever the new package gains, drops, or
  renames an export or an entry point, and the npm publication smoke installs the declared lower
  bound as well as the newest compatible release.

### Documentation

- Added the
  [migration guide](https://github.com/mcpview/mcpview/blob/main/docs/migration/casys-to-mcpview.md):
  the package-name mapping and the import replacement. The rename is a package-name migration, not
  an API migration.
