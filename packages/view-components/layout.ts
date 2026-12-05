/**
 * Responsive viewer layout and widget size for `@mcpview/components` Apps.
 *
 * Import as `@mcpview/components/layout`. Widgets placed on a board resolve their preset with
 * `resolveWidgetSize`, `bySize`, `widgetBoundsStyle` and the `useWidgetSize` hook; refused input
 * throws `ViewComponentError`. Full-screen viewers use the viewer layout: the decision
 * (`resolveViewerLayout`, `layoutWidth`, `touchInput`, `viewerBoundsStyle`) is
 * pure; the Preact hooks (`useViewerLayout`, `useContainerWidth`,
 * `useCoarsePointer`) measure the DOM but take the host context as a
 * parameter, so this entry loads no MCP Apps runtime.
 *
 * @module
 */

export * from "./src/layout/mod.ts";
