# Changelog

All notable changes to `@mcpview/create` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-05

### Added

- Initial `@mcpview/create` CLI and programmatic scaffolder (`scaffoldMcpApp`, `parseScaffoldArgs`,
  `normalizeProjectName`).
- Domain presets (`--preset=generic` with `semantic.selection.changed` / `semantic.selection.apply`
  and `--preset=engineering` with `part`, `requirement`, and `artifact` ports), plus arbitrary
  custom `--compose-ports=<list|none>`.
- Aligned with `@mcpview/server@^0.31.0` HTTP `Host` and `Origin` guard (`--allowed-origins`,
  `--allowed-hosts`, runtime `MCP_ALLOWED_ORIGINS` / `MCP_ALLOWED_HOSTS`, loopback-safe defaults,
  wildcard `"*"` rejected).
- Zero-dependency `deno bundle` single-file HTML widget builds (`build:ui`, `check:ui:bundle`),
  daylight/dark theming (`--theme`), multi-locale i18n (`--locales`), optional Level-2 Code Mode
  snippets (`--snippets`), HTTP auth presets (`--auth=none|bearer|oidc`), rate limiting
  (`--rate-limit`), hardened `Dockerfile` (`--docker`), and `@deno/dnt` npm build script (`--npm`).
