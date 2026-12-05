/**
 * Widget views declared on a tool or a tool result.
 *
 * A server lists the widget views that can render a tool's results under
 * {@linkcode DECLARED_WIDGET_VIEWS_META_KEY} in the `_meta` of the tool definition or of a result.
 * A host or a Code Mode program then picks one view by name. Only declared views are accepted,
 * so a program cannot mount an arbitrary resource on a provider's data.
 *
 * This key is distinct from `DECLARED_VIEW_META_KEY` (`dev.mcpview/declared-view`, see
 * `declared-view.ts`): that key sits on one result and selects the single resource that renders
 * it, while this key lists the views a result can be rendered with.
 *
 * Fields match `SnippetViewDeclaration` in `@mcpview/compose` (`src/code-mode/views.ts`), which
 * uses the same key. A view declares its sizes with `layout`; `supportedWidths` is kept so that
 * declarations written before `layout` existed stay valid. Fields this module does not define
 * (for example `description` or `events`) are not validated and are left out of the returned
 * copies, as the Compose reader does.
 *
 * @module
 */

import {
  isRecord,
  observed,
  parseWidgetLayout,
  type WidgetLayout,
  WidgetLayoutError,
  widgetLayoutWidths,
} from "./widget-layout.ts";

/** `_meta` key listing the widget views that can render a tool's results. */
export const DECLARED_WIDGET_VIEWS_META_KEY = "io.mcpview/views";

/** Maximum number of views one tool or result can declare. */
export const MAX_DECLARED_WIDGET_VIEWS = 16;

/** One widget view a tool's results can be rendered with. */
export interface DeclaredWidgetView {
  /** Stable name a host or program selects the view with: `a-z`, `0-9`, `-`, 1 to 64 characters. */
  readonly name: string;
  /** MCP App resource that renders the result. */
  readonly resourceUri: `ui://${string}`;
  /** Short human title, at most 120 characters. */
  readonly title?: string;
  /** Kind and sizes the view supports. */
  readonly layout?: WidgetLayout;
  /**
   * Widths the view supports, in CSS pixels. When `layout` is present, it must equal
   * `widgetLayoutWidths(layout)`.
   *
   * @deprecated Declare `layout` instead.
   */
  readonly supportedWidths?: readonly number[];
}

const VIEW_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UI_URI = /^ui:\/\/[^\s]+$/;
const MAX_TITLE_LENGTH = 120;

function invalidView(
  index: number,
  detail: string,
  recovery: string,
  context: Record<string, unknown>,
): WidgetLayoutError {
  return new WidgetLayoutError("WIDGET_VIEW_INVALID", detail, recovery, { index, ...context });
}

function isSupportedWidths(value: unknown): value is readonly number[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    const width: unknown = value[index];
    if (!Number.isSafeInteger(width) || (width as number) <= 0) return false;
  }
  return true;
}

function sameWidths(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((width, index) => width === b[index]);
}

function parseView(view: unknown, index: number): DeclaredWidgetView {
  if (!isRecord(view)) {
    throw invalidView(
      index,
      "A declared view must be an object.",
      "Declare each view as an object.",
      { expected: "object", ...observed(view) },
    );
  }
  const { name, resourceUri, title, layout, supportedWidths } = view;
  if (typeof name !== "string" || !VIEW_NAME.test(name)) {
    throw invalidView(
      index,
      "A declared view name is invalid.",
      "Use 1 to 64 characters from a-z, 0-9 and -, starting with a letter or a digit.",
      { field: "name", ...observed(name) },
    );
  }
  if (typeof resourceUri !== "string" || !UI_URI.test(resourceUri)) {
    throw invalidView(
      index,
      "A declared view resourceUri is not a ui:// URI.",
      "Set resourceUri to the ui:// URI of the MCP App resource that renders the view.",
      { field: "resourceUri", name, ...observed(resourceUri) },
    );
  }
  if (title !== undefined && (typeof title !== "string" || title.length > MAX_TITLE_LENGTH)) {
    throw invalidView(
      index,
      "A declared view title is not a string of at most 120 characters.",
      "Shorten the title to 120 characters or omit it.",
      { field: "title", name, limit: MAX_TITLE_LENGTH, ...observed(title) },
    );
  }
  let parsedLayout: WidgetLayout | undefined;
  if (layout !== undefined) {
    try {
      parsedLayout = parseWidgetLayout(layout);
    } catch (error) {
      if (!(error instanceof WidgetLayoutError)) throw error;
      throw invalidView(index, "A declared view layout is invalid.", error.recovery, {
        field: "layout",
        name,
        cause: { code: error.code, context: error.context },
      });
    }
  }
  if (supportedWidths !== undefined && !isSupportedWidths(supportedWidths)) {
    throw invalidView(
      index,
      "A declared view supportedWidths is not an array of positive whole pixel values.",
      parsedLayout === undefined
        ? "Declare layout instead, or list positive whole pixel widths."
        : "Remove supportedWidths: layout already declares the widths.",
      { field: "supportedWidths", name },
    );
  }
  if (parsedLayout !== undefined && supportedWidths !== undefined) {
    const expected = widgetLayoutWidths(parsedLayout);
    if (!sameWidths(supportedWidths, expected)) {
      throw new WidgetLayoutError(
        "WIDGET_VIEW_WIDTHS_MISMATCH",
        "A declared view supportedWidths differs from the widths of its layout.",
        `Remove supportedWidths, or set it to [${expected.join(", ")}].`,
        { index, name, expected, observed: [...supportedWidths] },
      );
    }
  }
  return Object.freeze({
    name,
    resourceUri: resourceUri as `ui://${string}`,
    ...(title === undefined ? {} : { title }),
    ...(parsedLayout === undefined ? {} : { layout: parsedLayout }),
    ...(supportedWidths === undefined
      ? {}
      : { supportedWidths: Object.freeze([...supportedWidths]) }),
  });
}

function parseViews(views: unknown, field: string): readonly DeclaredWidgetView[] {
  if (!Array.isArray(views)) {
    throw new WidgetLayoutError(
      "WIDGET_VIEW_INVALID",
      "Declared views must be an array.",
      "Pass an array of views.",
      { field, expected: "array", ...observed(views) },
    );
  }
  if (views.length > MAX_DECLARED_WIDGET_VIEWS) {
    throw new WidgetLayoutError(
      "WIDGET_VIEWS_TOO_MANY",
      `More than ${MAX_DECLARED_WIDGET_VIEWS} views are declared.`,
      `Declare at most ${MAX_DECLARED_WIDGET_VIEWS} views.`,
      { limit: MAX_DECLARED_WIDGET_VIEWS, observed: views.length },
    );
  }
  const names = new Set<string>();
  const parsed: DeclaredWidgetView[] = [];
  for (let index = 0; index < views.length; index++) {
    const view = parseView(views[index], index);
    if (names.has(view.name)) {
      throw new WidgetLayoutError(
        "WIDGET_VIEW_DUPLICATE_NAME",
        "Two declared views have the same name.",
        `Rename one of the views named "${view.name}".`,
        { index, name: view.name },
      );
    }
    names.add(view.name);
    parsed.push(view);
  }
  return Object.freeze(parsed);
}

/**
 * Validate a list of declared views. Returns frozen copies that keep only the known fields, in the
 * input order. Throws a {@linkcode WidgetLayoutError} on an invalid, duplicate, or oversized list.
 */
export function defineDeclaredWidgetViews(
  views: readonly DeclaredWidgetView[],
): readonly DeclaredWidgetView[] {
  return parseViews(views, "views");
}

/**
 * Read the views declared in a `_meta` object. Returns `[]` when `meta` is not an object or does
 * not carry the key. Throws a {@linkcode WidgetLayoutError} when the key is present but invalid.
 */
export function readDeclaredWidgetViews(meta: unknown): readonly DeclaredWidgetView[] {
  if (!isRecord(meta)) return Object.freeze([]);
  const views = meta[DECLARED_WIDGET_VIEWS_META_KEY];
  if (views === undefined) return Object.freeze([]);
  return parseViews(views, DECLARED_WIDGET_VIEWS_META_KEY);
}

/**
 * Return a copy of a tool definition or result whose `_meta` lists the validated views. Other
 * `_meta` keys are kept; the input is not modified.
 */
export function withDeclaredWidgetViews<T extends object>(
  tool: T & { _meta?: Record<string, unknown> },
  views: readonly DeclaredWidgetView[],
): T & { _meta: Record<string, unknown> } {
  if (!isRecord(tool)) {
    throw new WidgetLayoutError(
      "WIDGET_VIEW_INVALID",
      "The tool must be an object.",
      "Pass the tool definition or result object.",
      { field: "tool", expected: "object", ...observed(tool) },
    );
  }
  if (tool._meta !== undefined && !isRecord(tool._meta)) {
    throw new WidgetLayoutError(
      "WIDGET_VIEW_INVALID",
      "The tool _meta must be an object.",
      "Set _meta to an object or omit it.",
      { field: "_meta", expected: "object", ...observed(tool._meta) },
    );
  }
  const declared = defineDeclaredWidgetViews(views);
  return { ...tool, _meta: { ...tool._meta, [DECLARED_WIDGET_VIEWS_META_KEY]: declared } };
}
