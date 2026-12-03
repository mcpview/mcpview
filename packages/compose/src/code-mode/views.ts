/**
 * Widget views a snippet result declares it can be rendered with.
 *
 * A provider attaches the list to each `run_snippet` result under
 * {@linkcode SNIPPET_VIEWS_META_KEY}. Code Mode programs pick one by name with
 * `api.panel(receipt.id, { view })`; only declared views are accepted, so a
 * program cannot mount an arbitrary resource on a provider's data.
 *
 * @module
 */
import { extractUiMeta } from "../core/collector/extractor.ts";
import { isSupportedWidths } from "../core/types/resources.ts";

/** Result metadata key listing the widget views that can render this result. */
export const SNIPPET_VIEWS_META_KEY = "io.mcpview/views";

/** One widget view a result can be rendered with. */
export interface SnippetViewDeclaration {
  /** Stable name a program passes to `api.panel` (`a-z`, `0-9`, `-`, at most 64 characters). */
  readonly name: string;
  /** MCP App resource rendering the result. */
  readonly resourceUri: string;
  /** Short human title, at most 120 characters. */
  readonly title?: string;
  /** Widths offered by this view in CSS pixels, enabling the Compose resize handle. */
  readonly supportedWidths?: readonly number[];
}

const MAX_VIEWS = 16;
const VIEW_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UI_URI = /^ui:\/\/[^\s]+$/;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True for a structurally valid declaration. */
export function isSnippetViewDeclaration(value: unknown): value is SnippetViewDeclaration {
  if (!record(value)) return false;
  const { name, resourceUri, title, supportedWidths } = value;
  return typeof name === "string" && VIEW_NAME.test(name) &&
    typeof resourceUri === "string" && UI_URI.test(resourceUri) &&
    (title === undefined || (typeof title === "string" && title.length <= 120)) &&
    (supportedWidths === undefined || isSupportedWidths(supportedWidths));
}

/** Copy a declaration, keeping only its known fields. */
function copy(view: SnippetViewDeclaration): SnippetViewDeclaration {
  return {
    name: view.name,
    resourceUri: view.resourceUri,
    ...(view.title === undefined ? {} : { title: view.title }),
    ...(view.supportedWidths === undefined ? {} : { supportedWidths: [...view.supportedWidths] }),
  };
}

/**
 * Validate a provider's declared views. Throws on an invalid, duplicate or
 * oversized list so a misconfigured provider fails at registration.
 */
export function validateSnippetViews(
  views: readonly unknown[],
): SnippetViewDeclaration[] {
  if (!Array.isArray(views) || views.length > MAX_VIEWS) {
    throw new TypeError(`Declare at most ${MAX_VIEWS} snippet views.`);
  }
  const names = new Set<string>();
  return views.map((view) => {
    if (!isSnippetViewDeclaration(view)) {
      throw new TypeError(
        "Each snippet view needs a name (a-z, 0-9, -), a ui:// resourceUri and valid widths.",
      );
    }
    if (names.has(view.name)) throw new TypeError(`Duplicate snippet view name: ${view.name}.`);
    names.add(view.name);
    return copy(view);
  });
}

/** Read the valid, uniquely named views declared on a result; invalid entries are ignored. */
export function readSnippetViews(result: unknown): SnippetViewDeclaration[] {
  if (!record(result) || !record(result._meta)) return [];
  const items = result._meta[SNIPPET_VIEWS_META_KEY];
  if (!Array.isArray(items)) return [];
  const names = new Set<string>();
  const views: SnippetViewDeclaration[] = [];
  for (const item of items.slice(0, MAX_VIEWS)) {
    if (isSnippetViewDeclaration(item) && !names.has(item.name)) {
      names.add(item.name);
      views.push(copy(item));
    }
  }
  return views;
}

/** The declared view matching the result's default `_meta.ui.resourceUri`, if any. */
export function defaultSnippetView(result: unknown): SnippetViewDeclaration | undefined {
  const uri = extractUiMeta(result)?.resourceUri;
  return uri ? readSnippetViews(result).find((view) => view.resourceUri === uri) : undefined;
}
