/**
 * Widget views a snippet result declares it can be rendered with.
 *
 * A provider attaches the list to each `run_snippet` result under the `io.mcpview/views` key
 * (`DECLARED_WIDGET_VIEWS_META_KEY` in `@mcpview/contracts`). Code Mode programs pick one by name
 * with `api.panel(receipt.id, { view })`; only declared views are accepted, so a program cannot
 * mount an arbitrary resource on a provider's data.
 *
 * Each entry is validated by `@mcpview/contracts`. A view declares its sizes with a widget
 * `layout`, with `supportedWidths`, or with both when they agree.
 *
 * @module
 */
import {
  DECLARED_WIDGET_VIEWS_META_KEY,
  type DeclaredWidgetView,
  defineDeclaredWidgetViews,
  MAX_DECLARED_WIDGET_VIEWS,
  readDeclaredWidgetViews,
  WidgetLayoutError,
  type WidgetLayoutErrorCode,
} from "@mcpview/contracts";
import { extractUiMeta } from "../core/collector/extractor.ts";

/**
 * Result metadata key listing the widget views that can render this result.
 *
 * @deprecated Import `DECLARED_WIDGET_VIEWS_META_KEY` from `@mcpview/contracts`. Same value.
 */
export const SNIPPET_VIEWS_META_KEY: "io.mcpview/views" = DECLARED_WIDGET_VIEWS_META_KEY;

/**
 * One widget view a result can be rendered with: `name`, `resourceUri`, optional `title`, and
 * optional sizes (`layout`, `supportedWidths`). Fields come from `DeclaredWidgetView` in
 * `@mcpview/contracts`, except two declared here for declarations written for earlier releases:
 * `resourceUri`, typed `string` (the `ui://` scheme is checked at run time), and
 * `supportedWidths`, which Compose does not deprecate.
 */
export type SnippetViewDeclaration = Omit<DeclaredWidgetView, "resourceUri" | "supportedWidths"> & {
  /** MCP App resource rendering the result. Must be a `ui://` URI. */
  readonly resourceUri: string;
  /**
   * Widths in CSS pixels, positive whole numbers. Accepted alone, including widths outside the
   * preset grid such as `[380, 580, 820]`. Next to a `layout`, it must equal the layout widths.
   */
  readonly supportedWidths?: readonly number[];
};

/** A declared view entry that {@linkcode readSnippetViews} left out, and why. */
export interface SnippetViewIssue {
  /** Code of the `WidgetLayoutError` that `@mcpview/contracts` reports for this entry. */
  readonly code: WidgetLayoutErrorCode;
  /** Facts about the entry. `index` is its position in the declared list, when it has one. */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action for the provider that declared the entry. */
  readonly recovery: string;
}

/** Views read from a result, and the entries that were left out. */
export interface SnippetViewsInspection {
  /** Valid, uniquely named views in declaration order, at most 16. */
  readonly views: readonly SnippetViewDeclaration[];
  /**
   * Issues in declaration order: one per invalid or repeated entry among the first 16, then one
   * `WIDGET_VIEWS_TOO_MANY` issue when more than 16 entries are declared. Entries after the 16th
   * are not inspected one by one. Empty when every entry is valid.
   */
  readonly issues: readonly SnippetViewIssue[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function issueFrom(error: WidgetLayoutError, index?: number): SnippetViewIssue {
  return Object.freeze({
    code: error.code,
    context: Object.freeze(index === undefined ? error.context : { ...error.context, index }),
    recovery: error.recovery,
  });
}

/** Validate one entry with contracts. Returns the frozen copy or the contracts error. */
function parseEntry(value: unknown): SnippetViewDeclaration | WidgetLayoutError {
  try {
    return defineDeclaredWidgetViews([value as DeclaredWidgetView])[0];
  } catch (error) {
    if (error instanceof WidgetLayoutError) return error;
    throw error;
  }
}

/** True for a structurally valid declaration, including the agreement of `layout` and widths. */
export function isSnippetViewDeclaration(value: unknown): value is SnippetViewDeclaration {
  return !(parseEntry(value) instanceof WidgetLayoutError);
}

/**
 * Validate a provider's declared views. Throws the `WidgetLayoutError` of `@mcpview/contracts`
 * (a `TypeError`) on an invalid, duplicate or oversized list, so a misconfigured provider fails at
 * registration. Returns frozen copies that keep only the known fields.
 */
export function validateSnippetViews(
  views: readonly unknown[],
): SnippetViewDeclaration[] {
  return [...defineDeclaredWidgetViews(views as readonly DeclaredWidgetView[])];
}

/**
 * Read the views declared on a result and report the entries left out.
 *
 * A result comes from another server, so one bad entry does not discard the others: invalid
 * entries, entries after the 16th, and repeated names are left out. Each invalid or repeated entry
 * among the first 16 gives one issue with the `@mcpview/contracts` code (`WIDGET_VIEW_INVALID`,
 * `WIDGET_VIEW_WIDTHS_MISMATCH`, `WIDGET_VIEW_DUPLICATE_NAME`). The entries after the 16th give one
 * `WIDGET_VIEWS_TOO_MANY` issue, last. A malformed list gives one `WIDGET_VIEW_INVALID` issue. A
 * result without `_meta` or without the key gives no views and no issues.
 *
 * @example
 * ```ts
 * const { views, issues } = inspectSnippetViews(result);
 * for (const issue of issues) console.warn(issue.code, issue.context, issue.recovery);
 * ```
 */
export function inspectSnippetViews(result: unknown): SnippetViewsInspection {
  const meta = record(result) ? result._meta : undefined;
  try {
    return Object.freeze({
      views: readDeclaredWidgetViews(meta),
      issues: Object.freeze([]),
    });
  } catch (error) {
    if (!(error instanceof WidgetLayoutError)) throw error;
    const items = (meta as Record<string, unknown>)[DECLARED_WIDGET_VIEWS_META_KEY];
    if (!Array.isArray(items)) {
      return Object.freeze({ views: Object.freeze([]), issues: Object.freeze([issueFrom(error)]) });
    }
    return readEachEntry(items, error);
  }
}

/** Lenient pass over a list that failed strict validation. */
function readEachEntry(
  items: readonly unknown[],
  listError: WidgetLayoutError,
): SnippetViewsInspection {
  const issues: SnippetViewIssue[] = [];
  const names = new Set<string>();
  const views: SnippetViewDeclaration[] = [];
  for (let index = 0; index < Math.min(items.length, MAX_DECLARED_WIDGET_VIEWS); index++) {
    const entry = parseEntry(items[index]);
    if (entry instanceof WidgetLayoutError) {
      issues.push(issueFrom(entry, index));
    } else if (names.has(entry.name)) {
      issues.push(Object.freeze({
        code: "WIDGET_VIEW_DUPLICATE_NAME",
        context: Object.freeze({ index, name: entry.name }),
        recovery: `Rename one of the views named "${entry.name}".`,
      }));
    } else {
      names.add(entry.name);
      views.push(entry);
    }
  }
  // The entries after the 16th come last in declaration order.
  if (listError.code === "WIDGET_VIEWS_TOO_MANY") issues.push(issueFrom(listError));
  return Object.freeze({ views: Object.freeze(views), issues: Object.freeze(issues) });
}

/**
 * Read the valid, uniquely named views declared on a result. Invalid entries are left out; use
 * {@linkcode inspectSnippetViews} to see why.
 */
export function readSnippetViews(result: unknown): SnippetViewDeclaration[] {
  return [...inspectSnippetViews(result).views];
}

/** The declared view matching the result's default `_meta.ui.resourceUri`, if any. */
export function defaultSnippetView(result: unknown): SnippetViewDeclaration | undefined {
  const uri = extractUiMeta(result)?.resourceUri;
  return uri ? readSnippetViews(result).find((view) => view.resourceUri === uri) : undefined;
}
