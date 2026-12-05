/** @jsxImportSource preact */
/** Root of one board widget: bounded on its preset, with optional header and footer slots. */

import type { ComponentChildren, JSX } from "preact";
import type { WidgetLayout } from "@mcpview/contracts";
import { useWidgetSize } from "../layout/hooks.ts";
import {
  type ResolvedWidgetSize,
  widgetBoundsStyle,
  type WidgetFill,
} from "../layout/widget-size.ts";

export interface WidgetFrameProps {
  /** Layout the widget declares, from `defineWidgetLayout`. */
  readonly layout: WidgetLayout;
  /**
   * MCP Apps host context, passed by value: the frame reads the host size key and the declared
   * container width from it and imports no MCP Apps runtime.
   */
  readonly hostContext: unknown;
  /** `elastic` takes the whole maximum height of the preset; `intrinsic` stops where it ends. */
  readonly fill: WidgetFill;
  /** Content above the body, such as a view header. */
  readonly header?: ComponentChildren;
  /** Content below the body, such as a provenance disclosure. */
  readonly footer?: ComponentChildren;
  /** Body. A function receives the resolved size, to render a different body per size. */
  readonly children: ComponentChildren | ((widget: ResolvedWidgetSize) => ComponentChildren);
}

/**
 * Root of one widget placed on a board. It resolves the size with `useWidgetSize`, bounds itself
 * with `widgetBoundsStyle`, and sets `data-widget-kind`, `data-widget-size`, `data-widget-source`
 * and `data-widget-fill`. It draws no border: the board tile draws the frame.
 *
 * @example
 * ```tsx
 * <WidgetFrame layout={LAYOUT} hostContext={context.hostContext} fill="elastic">
 *   {(widget) => bySize(widget.size, { small: <Peak />, medium: <Chart />, large: <Chart full /> })}
 * </WidgetFrame>;
 * ```
 */
export function WidgetFrame({
  layout,
  hostContext,
  fill,
  header,
  footer,
  children,
}: WidgetFrameProps): JSX.Element {
  const widget = useWidgetSize<HTMLDivElement>(layout, hostContext);
  const style = widgetBoundsStyle(widget.preset, fill);
  const resolved: ResolvedWidgetSize = Object.freeze({
    size: widget.size,
    preset: widget.preset,
    source: widget.source,
  });
  return (
    <div
      ref={widget.ref}
      class="mcp-view-widget"
      data-widget-kind={layout.kind}
      data-widget-size={widget.size}
      data-widget-source={widget.source}
      data-widget-fill={fill}
      style={style}
    >
      {isPresent(header) && <div class="mcp-view-widget-header">{header}</div>}
      <div class="mcp-view-widget-body">
        {typeof children === "function" ? children(resolved) : children}
      </div>
      {isPresent(footer) && <div class="mcp-view-widget-footer">{footer}</div>}
    </div>
  );
}

function isPresent(value: ComponentChildren): boolean {
  return value !== undefined && value !== null && value !== false;
}
