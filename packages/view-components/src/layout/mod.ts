/** Responsive viewer layout and widget size for `@mcpview/components` Apps. */

export {
  isNarrow,
  layoutFromSearch,
  layoutWidth,
  NARROW_BREAKPOINT,
  resolveViewerLayout,
  touchInput,
  VIEWER_LAYOUTS,
  viewerBoundsStyle,
} from "./viewer-layout.ts";
export type {
  LayoutContainerDimensions,
  LayoutHostHints,
  ViewerBoundsStyle,
  ViewerLayout,
  ViewerLayoutInputs,
} from "./viewer-layout.ts";
export { useCoarsePointer, useContainerWidth, useViewerLayout, useWidgetSize } from "./hooks.ts";
export type { UseViewerLayoutOptions, ViewerLayoutState, WidgetSizeState } from "./hooks.ts";
export {
  bySize,
  resolveWidgetSize,
  WIDGET_FILLS,
  WIDGET_SIZE_SOURCES,
  widgetBoundsStyle,
} from "./widget-size.ts";
export type {
  ResolvedWidgetSize,
  ResolveWidgetSizeInput,
  WidgetFill,
  WidgetSizeSource,
} from "./widget-size.ts";
export {
  isViewComponentError,
  VIEW_COMPONENT_ERROR_CODES,
  VIEW_COMPONENT_ERROR_RECOVERY,
  ViewComponentError,
} from "../errors.ts";
export type {
  ViewComponentErrorCode,
  ViewComponentErrorContext,
  ViewComponentErrorContextValue,
  ViewComponentErrorFields,
} from "../errors.ts";
