/**
 * `@mcpview/create` — Canonical project scaffolder for `@mcpview/server` +
 * `@mcpview/compose` MCP Apps with zero-dependency `deno bundle` widgets,
 * daylight/dark theming, optional multi-locale i18n, auth, resilience,
 * Docker/npm packaging, and bidirectional `ui/compose/event` sync.
 *
 * @module
 */
export {
  type AuthMode,
  type ComposePortKind,
  normalizeProjectName,
  parseScaffoldArgs,
  scaffoldMcpApp,
  type ScaffoldOptions,
  type ScaffoldPreset,
  type ScaffoldResult,
  type ThemeMode,
  type ViewSpec,
} from "./src/scaffold.ts";
