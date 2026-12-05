/**
 * Type definitions for mcp-compose.
 *
 * @module types
 */

export type { UiLayout } from "./layout.ts";
export { isLayoutAreas, isLayoutPreset, isValidLayout, UI_LAYOUT_PRESETS } from "./layout.ts";
export type { UiLayoutAreas, UiLayoutGap, UiLayoutPreset } from "./layout.ts";

export type { ResolvedSyncRule, UiPortSyncRule, UiSyncRule } from "./sync-rules.ts";

export type { UiOrchestration } from "./orchestration.ts";

export type { CollectedUiResource, ViewerSizeDeclaration } from "./resources.ts";
export { resolveSupportedWidths } from "./resources.ts";

export type {
  AdvertisedComponentCatalog,
  ComponentSurface,
  ComponentSurfaceItem,
  ComponentSurfaceLayout,
  ComponentSurfaceResolution,
  JsonValue,
  ReadyComponentSurface,
  SurfaceGap,
  SurfaceLayoutType,
  UnresolvedComponentSurface,
  ViewComponentDescriptor,
  ViewComponentEventPorts,
} from "./components.ts";

export type { CompositeUiDescriptor } from "./descriptor.ts";

export type {
  McpToolResult,
  McpUiCsp,
  McpUiPermissions,
  McpUiResourceMeta,
  McpUiToolMeta,
} from "./mcp-apps.ts";

export { ComposeError, ErrorCode } from "./errors.ts";
export type { ComposeErrorFields, ValidationIssue, ValidationResult } from "./errors.ts";
