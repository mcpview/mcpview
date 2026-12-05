/**
 * Browser-side composition of completed Code Mode results.
 * @module
 */

import type { WidgetLayout } from "@mcpview/contracts";
import { createCollector } from "../core/collector/collector.ts";
import { extractUiMeta } from "../core/collector/extractor.ts";
import { buildCompositeUi } from "../core/composer/composer.ts";
import type { ComponentSurface, ViewComponentEventPorts } from "../core/types/components.ts";
import type { CompositeUiDescriptor } from "../core/types/descriptor.ts";
import { ComposeError } from "../core/types/errors.ts";
import type { UiLayout } from "../core/types/layout.ts";
import type { UiSyncRule } from "../core/types/sync-rules.ts";
import {
  parseSnippetSyncRule,
  readSnippetEventPorts,
  SNIPPET_SYNC_META_KEY,
  snippetSyncKey,
  supportsSnippetSync,
} from "./sync.ts";
import { defaultSnippetView, readSnippetViews, type SnippetViewDeclaration } from "./views.ts";

export { SNIPPET_SYNC_META_KEY };

export {
  createPanelContexts,
  type PanelContexts,
  type PanelContextUpdate,
  type SendPanelContext,
} from "./panel-contexts.ts";
export {
  connectSnippetBoardLayout,
  type SnippetBoardLayoutOptions,
  type SnippetLayoutReceipt,
  type SnippetLayoutStatus,
} from "./layout-publisher.ts";
export { getPanelControlsCss } from "../host/renderer/css/panel-controls.ts";
export {
  isPanelLayoutSnapshot,
  PANEL_LAYOUT_RESTORE_CODES,
  PANEL_LAYOUT_SNAPSHOT_VERSION,
  type PanelChoice,
  type PanelLayoutRestoreCode,
  type PanelLayoutRestoreFailure,
  type PanelLayoutRestoreResult,
  type PanelLayoutSnapshot,
  type PanelLayoutSnapshotV1,
  type PanelLayoutSnapshotV2,
  type PanelPlacement,
  type PanelRestoreTarget,
  type PanelSizeChoice,
  type PanelWidthChoice,
  validatePanelLayoutRestore,
} from "./layout.ts";
export {
  capturePanelLayout,
  installPanelMovement,
  installPanelResizing,
  restorePanelLayout,
} from "../host/renderer/panel-controls.js";

/** MCP App result metadata containing the receipts selected by the program. */
export const SNIPPET_PANELS_META_KEY = "io.mcpview/snippet-panels";

/**
 * A selected provider result. `id` names the panel: the receipt ID for the result's
 * default view, `<receiptId>~<view>` for another view the result declares, so one
 * result can appear in several widgets and each panel stays addressable.
 */
export interface SnippetPanel {
  readonly id: string;
  /** Receipt shown by this panel; absent in results produced before panel views. */
  readonly receiptId?: string;
  readonly provider: string;
  readonly name: string;
  readonly title: string;
  readonly result: Record<string, unknown>;
  /** Widget view declared by the result and chosen by the program. */
  readonly view?: SnippetViewDeclaration;
  readonly events?: ViewComponentEventPorts;
}

/** An App-owned view for a receipt, with optional renderer data and component selection. */
export interface SnippetPanelView {
  readonly resourceUri: string;
  readonly context?: Record<string, unknown>;
  readonly surface?: ComponentSurface;
  /** Widths offered by this local view in CSS pixels. An empty list disables resizing. */
  readonly supportedWidths?: readonly number[];
  /**
   * Widget kind and sizes of this local view. When `supportedWidths` is also set, it must equal
   * the widths of the layout, or `composeSnippetBoard` throws `WIDGET_LAYOUT_WIDTHS_MISMATCH`.
   */
  readonly layout?: WidgetLayout;
  /** Restrict routing to the ports implemented by this local view. */
  readonly events?: ViewComponentEventPorts;
}

/** Display options supplied by the board hosting the results. */
export interface SnippetBoardOptions {
  /** A Compose layout or a function of the number of mounted panels. Defaults to stack. */
  readonly layout?: UiLayout | ((count: number) => UiLayout);
  /** Provide a local view adapter or return undefined to use the result's native MCP App URI. */
  readonly resolveView?: (panel: SnippetPanel) => SnippetPanelView | undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPanel(value: unknown): value is SnippetPanel {
  return record(value) &&
    typeof value.id === "string" && value.id.length > 0 &&
    typeof value.provider === "string" && value.provider.length > 0 &&
    typeof value.name === "string" && value.name.length > 0 &&
    typeof value.title === "string" && record(value.result);
}

/**
 * Return selected receipts in display order from the App-only MCP result metadata.
 * Invalid entries, undeclared views and repeated panel IDs are ignored. Distinct
 * receipts can point to the same snippet and viewer, and one receipt can appear
 * in several declared views.
 *
 * @example
 * ```ts
 * for (const panel of readSnippetPanels(toolResult)) {
 *   console.log(panel.provider, panel.name, panel.title);
 * }
 * ```
 */
export function readSnippetPanels(result: unknown): SnippetPanel[] {
  if (!record(result) || !record(result._meta)) return [];
  const items = result._meta[SNIPPET_PANELS_META_KEY];
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const panels: SnippetPanel[] = [];
  for (const item of items) {
    if (!isPanel(item) || seen.has(item.id)) continue;
    // Keep a chosen view only when the result itself declares it.
    const view = item.view === undefined ? undefined : readSnippetViews(item.result).find(
      (declared) =>
        declared.name === item.view?.name && declared.resourceUri === item.view?.resourceUri,
    );
    if (item.view !== undefined && !view) continue;
    panels.push(view ? { ...item, view } : item);
    seen.add(item.id);
  }
  return panels;
}

/** Read unique, declared Compose routes between panels in this result. */
export function readSnippetSyncRules(result: unknown): UiSyncRule[] {
  if (!record(result) || !record(result._meta)) return [];
  const routes = result._meta[SNIPPET_SYNC_META_KEY];
  const items = result._meta[SNIPPET_PANELS_META_KEY];
  if (!Array.isArray(routes) || !Array.isArray(items)) return [];
  const panels = new Map<string, ViewComponentEventPorts | undefined>();
  const duplicates = new Set<string>();
  for (const item of items) {
    if (!isPanel(item)) continue;
    if (panels.has(item.id)) duplicates.add(item.id);
    panels.set(item.id, readSnippetEventPorts(item.events));
  }
  for (const id of duplicates) panels.delete(id);
  const rules = new Map<string, UiSyncRule>();
  for (const item of routes) {
    const rule = parseSnippetSyncRule(item);
    if (rule && supportsSnippetSync(rule, panels)) rules.set(snippetSyncKey(rule), rule);
  }
  return [...rules.values()];
}

/**
 * Build a Compose descriptor from the current execution, without making any provider calls.
 * Each child keeps its receipt in `context.panel` and adapter data in `context.view`.
 * The returned summary is shared as `sharedContext.value` when the execution has a value.
 * A data-only receipt needs a local view adapter to produce a child. Each child takes its
 * `supportedWidths` and widget `layout` from the chosen view, else the adapter, else the
 * result's default declared view. Sizes refused by the collector throw its `ComposeError`; for
 * an adapter view, the detail names the panel and `field` is relative to the view.
 *
 * @example
 * ```ts
 * const board = composeSnippetBoard(toolResult, {
 *   layout: "split",
 *   resolveView: (panel) => panel.provider === "metrics"
 *     ? { resourceUri: "ui://my-board/metrics" }
 *     : undefined,
 * });
 * ```
 */
export function composeSnippetBoard(
  result: unknown,
  options: SnippetBoardOptions = {},
): CompositeUiDescriptor {
  const summary = record(result) && record(result.structuredContent)
    ? result.structuredContent
    : {};
  const collector = createCollector();
  const mountedPorts = new Map<string, ViewComponentEventPorts | undefined>();
  for (const panel of readSnippetPanels(result)) {
    // A view the program chose explicitly wins over the host adapter.
    const chosen = panel.view;
    const view = chosen ? undefined : options.resolveView?.(panel);
    const resourceUri = chosen?.resourceUri ?? view?.resourceUri ??
      extractUiMeta(panel.result)?.resourceUri;
    if (!resourceUri || !/^ui:\/\/[^\s]+$/.test(resourceUri)) continue;
    // Sizes come from one declaration: the chosen view, else the adapter, else the result's
    // default declared view. A chosen view or an adapter without sizes stays without sizes.
    const sizes = chosen ?? view ?? defaultSnippetView(panel.result);
    const declared = readSnippetEventPorts(panel.events);
    const viewEvents = readSnippetEventPorts(view?.events);
    const panelEvents = view
      ? {
        emits: declared?.emits?.filter((name) => viewEvents?.emits?.includes(name)),
        accepts: declared?.accepts?.filter((name) => viewEvents?.accepts?.includes(name)),
      }
      : declared;
    mountedPorts.set(panel.id, panelEvents);
    try {
      collector.collect(
        `${panel.provider}:${panel.name}`,
        { _meta: { ui: { resourceUri } } },
        {
          panel,
          panelEvents,
          ...(view?.context === undefined ? {} : { view: view.context }),
          ...(Object.hasOwn(summary, "value") ? { value: summary.value } : {}),
        },
        {
          componentId: panel.id,
          surface: view?.surface,
          supportedWidths: sizes?.supportedWidths,
          layout: sizes?.layout,
        },
      );
    } catch (error) {
      // Declared views are validated when read, so a size error comes from the adapter view.
      if (!(view && error instanceof ComposeError)) throw error;
      throw new ComposeError(
        error.code,
        `In the view resolveView returned for panel ${JSON.stringify(panel.id)}, ${error.detail}`,
        error.recovery,
        error.context,
      );
    }
  }
  const resources = collector.getResources();
  const layout = typeof options.layout === "function"
    ? options.layout(resources.length)
    : options.layout;
  const sync = readSnippetSyncRules(result).filter((rule) =>
    supportsSnippetSync(rule, mountedPorts)
  );
  return buildCompositeUi(resources, { layout: layout ?? "stack", sharedContext: ["value"], sync });
}

/**
 * Deliver a JSON event through the current board's declared routes to mounted views.
 * The board owns dispatch and supplies the receipts and data from its active UI.
 */
export function emitSnippetBoardEvent(
  descriptor: CompositeUiDescriptor,
  sourceReceiptId: string,
  event: string,
  data: unknown,
  deliver: (targetReceiptId: string, action: string, data: unknown) => void,
): void {
  const source = descriptor.children.find((child) => child.componentId === sourceReceiptId);
  if (!source || !readSnippetEventPorts(source.context?.panelEvents)?.emits?.includes(event)) {
    return;
  }
  let payload: string | undefined;
  try {
    payload = JSON.stringify(data);
  } catch {
    return;
  }
  if (payload === undefined || payload.length > 128 * 1024) return;
  for (const rule of descriptor.sync) {
    if (rule.from !== source.slot || rule.event !== event || rule.to === "*") continue;
    const target = descriptor.children.find((child) => child.slot === rule.to);
    const ports = readSnippetEventPorts(target?.context?.panelEvents);
    if (target?.componentId && ports?.accepts?.includes(rule.action)) {
      deliver(target.componentId, rule.action, JSON.parse(payload));
    }
  }
}
