/**
 * `@mcpview/contracts` — dependency-free MCP App resource contracts.
 *
 * This entry point is safe in servers, hosts, agents, and App bundles. It has
 * no DOM, MCP Apps runtime, SDK, React, or Preact dependency.
 *
 * It also holds the tool error contract `mcpview.tool-error/1` and quantity
 * formatting functions that do not depend on the locale.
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

export {
  ANALYSIS_STATUS_JSON_SCHEMA,
  boundedTail,
  CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT,
  clipValue,
  defineToolErrorCatalog,
  defineToolWarningCatalog,
  invalidInputError,
  isToolError,
  readAnalysisStatus,
  readToolError,
  readToolWarnings,
  redactPrivatePaths,
  RESERVED_TOOL_ERRORS,
  TOOL_CODE_PATTERN,
  TOOL_CONTEXT_KEY_PATTERN,
  TOOL_ERROR_CONTRACT_ERROR_CODES,
  TOOL_ERROR_ENVELOPE_JSON_SCHEMA,
  TOOL_ERROR_LIMITS,
  TOOL_ERROR_SCHEMA,
  TOOL_INPUT_AJV_OPTIONS,
  TOOL_WARNING_JSON_SCHEMA,
  ToolError,
  ToolErrorContractError,
  toolErrorPayload,
  toolErrorResult,
  toolErrorText,
  withToolErrorEnvelope,
} from "./src/tool-error.ts";
export type {
  AnalysisStatus,
  ReservedToolErrorCode,
  SchemaIssue,
  ToolErrorCatalog,
  ToolErrorContext,
  ToolErrorContractErrorCode,
  ToolErrorContractErrorFields,
  ToolErrorEffects,
  ToolErrorFields,
  ToolErrorJSON,
  ToolErrorPayload,
  ToolErrorResult,
  ToolErrorSpec,
  ToolWarning,
  ToolWarningCatalog,
} from "./src/tool-error.ts";

export {
  FORMAT_CURRENCIES,
  FORMAT_DEFAULT_SIG,
  FORMAT_ERROR_CODES,
  FORMAT_MAX_DECIMALS,
  formatCurrency,
  formatDuration,
  FormatError,
  formatExtent,
  formatFixed,
  formatQuantity,
  formatScientific,
  humanizeLabel,
} from "./src/format.ts";
export type {
  FormatCurrencyCode,
  FormatDurationOptions,
  FormatErrorCode,
  FormatErrorFields,
  FormatExtentOptions,
  FormatFixedOptions,
  FormatQuantityOptions,
  FormatSig,
} from "./src/format.ts";
