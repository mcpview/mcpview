# Changelog

All notable changes to `@casys/mcp-compose` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.19.0] - 2026-12-05

### Changed

- Follows `@mcpview/compose` 0.19.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.19.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.19.0 brings (preset rendering of widget layouts,
  and version 2 layout snapshots with `validatePanelLayoutRestore`).

## [0.18.0] - 2026-12-05

### Changed

- Follows `@mcpview/compose` 0.18.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.18.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.18.0 brings (widget layouts declared with
  `@mcpview/contracts` carried through the collector, manifests, Code Mode views and the board).

## [0.17.0] - 2026-12-03

### Changed

- Updated `@mcpview/compose` dependency to `^0.17.0` (Code Mode execution receipts, `onComplete`
  hook, and `timeoutMs`).

## [0.16.0] - 2026-12-03

### Changed

- Follows `@mcpview/compose` 0.16.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.16.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.16.0 brings (Code Mode panel views and configurable
  snippet provider timeouts).

## [0.15.0] - 2026-12-01

### Added

- Re-export `./code-mode/sandbox` and `./code-mode/sandbox-worker` from `@mcpview/compose@^0.15.0`.

### Changed

- Follows `@mcpview/compose` 0.15.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.15.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.15.0 brings, including the host-declared sandbox
  surface and its breaking end-of-program rule for unsent calls.

## [0.14.0] - 2026-11-29

### Changed

- Follows `@mcpview/compose` 0.14.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.14.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.14.0 brings, including its breaking changes to Code
  Mode (worker isolation by default, coded errors, lazy api calls).

## [0.13.1] - 2026-11-27

### Added

- Re-export `./code-mode/layout` and `./code-mode/layout-runs` from `@mcpview/compose@^0.13.1` for
  applications that store dashboard layout preferences with a snippet.

## [0.13.0] - 2026-11-27

### Changed

- Follow `@mcpview/compose@^0.13.0` on npm and JSR so existing imports can use viewer movement,
  preset widths and intrinsic dashboard height.

## [0.12.0] - 2026-11-26

### Added

- Re-export the server-side Code Mode API at `./code-mode` and the browser-side panel composition
  API at `./code-mode/board` from `@mcpview/compose@^0.12.0`.

## [0.11.0] - 2026-10-24

### Changed

- Follows `@mcpview/compose` 0.11.0: both the JSR and npm publications now depend on
  `@mcpview/compose@^0.11.0`. Still a deprecated alias that re-exports the new package unchanged;
  see `packages/compose/CHANGELOG.md` for what 0.11.0 brings.

## [0.10.0] - 2026-10-17

### Changed

- **Deprecated alias.** Renamed from `@casys/mcp-compose` to `@mcpview/compose`: the whole family
  moved to the `@mcpview` scope. This package now re-exports `@mcpview/compose` unchanged, with the
  same API and the same export sub-paths (`.`, `./core`, `./sdk`, `./host`, `./runtime`,
  `./deploy`). Its npm publication is marked deprecated ("Moved to @mcpview/compose"). The last
  release with code under this name is 0.9.1; its history is in the `@mcpview/compose` changelog
  (`packages/compose/CHANGELOG.md`).
- Both the JSR and npm publications depend on `@mcpview/compose@^0.10.0`; the npm build derives that
  range from the Deno manifest so the two registries cannot drift apart. Compatible patches of the
  new package are adopted without another alias release.
- The export-name parity test (`mod_test.ts`) fails whenever the new package gains, drops, or
  renames an export or an entry point, and the npm publication smoke installs the declared lower
  bound as well as the newest compatible release.

### Documentation

- Added the
  [migration guide](https://github.com/mcpview/mcpview/blob/main/docs/migration/casys-to-mcpview.md):
  the package-name mapping and the import replacement. The rename is a package-name migration, not
  an API migration.
