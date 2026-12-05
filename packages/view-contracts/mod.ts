/**
 * `@mcpview/contracts` — dependency-free MCP App resource contracts.
 *
 * This entry point is safe in servers, hosts, agents, and App bundles. It has
 * no DOM, MCP Apps runtime, SDK, React, or Preact dependency.
 *
 * @module
 */

export {
  DECLARED_VIEW_META_KEY,
  type DeclaredViewSelection,
  isExactSchemaIdentity,
  isExactUiResourceUri,
  readDeclaredViewSelection,
  readDeclaredViewUri,
  withDeclaredViewUri,
} from "./src/declared-view.ts";

export {
  defineViewAppManifest,
  parseViewAppManifestJson,
  VIEW_APP_MANIFEST_SCHEMA,
  VIEWER_SESSION_APPLY_ACTION,
} from "./src/app-manifest.ts";
export type {
  ViewAppManifest,
  ViewAppManifestResource,
  ViewAppResourceOwnership,
} from "./src/app-manifest.ts";

export {
  CASYS_COMPONENT_CATALOG_CAPABILITY_KEY,
  CASYS_SURFACE_CONTEXT_KEY,
  defineSemanticSelection,
  parseSemanticSelection,
  readSurfaceContext,
  SEMANTIC_SELECTION_APPLY_ACTION,
  SEMANTIC_SELECTION_CHANGED_EVENT,
  SEMANTIC_SELECTION_EVENT_PORTS,
  SEMANTIC_SELECTION_SCHEMA,
  validateSemanticSelection,
} from "./src/composition-contracts.ts";
export type {
  AdvertisedComponentCatalog,
  ComponentSurface,
  ComponentSurfaceItem,
  ComponentSurfaceLayout,
  ComposedSemanticRef,
  JsonValue,
  SemanticSelection,
  SemanticSelectionInput,
  SemanticSelectionMode,
  SurfaceContext,
  SurfaceGap,
  SurfaceLayoutType,
  ViewComponentDescriptor,
  ViewComponentEventPorts,
} from "./src/composition-contracts.ts";

export {
  defineWidgetLayout,
  defineWidgetSizeContext,
  parseWidgetLayout,
  readWidgetSizeContext,
  WIDGET_GUTTER_PX,
  WIDGET_KINDS,
  WIDGET_LAYOUT_ERROR_CODES,
  WIDGET_SIZE_CONTEXT_KEY,
  WIDGET_SIZE_PRESETS,
  WIDGET_SIZES,
  WidgetLayoutError,
  widgetLayoutPresets,
  widgetLayoutWidths,
  widgetSizePreset,
} from "./src/widget-layout.ts";
export type {
  WidgetKind,
  WidgetLayout,
  WidgetLayoutErrorCode,
  WidgetLayoutErrorFields,
  WidgetLayoutInput,
  WidgetSize,
  WidgetSizeContext,
  WidgetSizePreset,
} from "./src/widget-layout.ts";

export {
  DECLARED_WIDGET_VIEWS_META_KEY,
  defineDeclaredWidgetViews,
  MAX_DECLARED_WIDGET_VIEWS,
  readDeclaredWidgetViews,
  withDeclaredWidgetViews,
} from "./src/declared-widget-views.ts";
export type { DeclaredWidgetView } from "./src/declared-widget-views.ts";
