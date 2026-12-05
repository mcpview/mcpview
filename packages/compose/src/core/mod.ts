/**
 * Core composition primitives — types, collector, sync, composer, renderer.
 *
 * @module core
 */

// Types
export type {
  AdvertisedComponentCatalog,
  CollectedUiResource,
  ComponentSurface,
  ComponentSurfaceItem,
  ComponentSurfaceLayout,
  ComponentSurfaceResolution,
  CompositeUiDescriptor,
  JsonValue,
  McpToolResult,
  McpUiCsp,
  McpUiPermissions,
  McpUiResourceMeta,
  McpUiToolMeta,
  ReadyComponentSurface,
  ResolvedSyncRule,
  SurfaceGap,
  SurfaceLayoutType,
  UiLayout,
  UiOrchestration,
  UiPortSyncRule,
  UiSyncRule,
  UnresolvedComponentSurface,
  ValidationIssue,
  ValidationResult,
  ViewComponentDescriptor,
  ViewComponentEventPorts,
  ViewerSizeDeclaration,
} from "./types/mod.ts";

export type { ComposeErrorFields } from "./types/mod.ts";

export {
  ComposeError,
  ErrorCode,
  isLayoutAreas,
  isLayoutPreset,
  isValidLayout,
  resolveSupportedWidths,
  UI_LAYOUT_PRESETS,
} from "./types/mod.ts";

// Widget layouts, from @mcpview/contracts
export type { WidgetLayout } from "@mcpview/contracts";
export { defineWidgetLayout, WIDGET_SIZE_CONTEXT_KEY, WidgetLayoutError } from "@mcpview/contracts";

// Collector
export { createCollector, extractUiMeta } from "./collector/mod.ts";
export type { UiCollector } from "./collector/mod.ts";

// Sync
export { resolveSyncRules, validateSyncRules } from "./sync/mod.ts";
export type { ResolutionResult } from "./sync/mod.ts";

// Composer
export { buildCompositeUi } from "./composer/mod.ts";

// Small-component surfaces
export { resolveComponentSurface } from "./components/mod.ts";
