/**
 * Versioned layout preferences for a Code Mode dashboard.
 *
 * A snapshot records the panel order, the widths and sizes the user chose, in the order chosen
 * (version 2), and the relative placements. It never holds data shown by the panels.
 * {@linkcode isPanelLayoutSnapshot} checks the shape of both versions without a board.
 * {@linkcode validatePanelLayoutRestore} checks a snapshot against the panels of a board and
 * returns version 2, migrating version 1.
 *
 * @module
 */
import {
  parseWidgetLayout,
  WIDGET_SIZES,
  type WidgetLayout,
  widgetLayoutPresets,
  type WidgetSize,
} from "@mcpview/contracts";
import { ComposeError, ErrorCode } from "../core/types/errors.ts";
import { readViewerSizes } from "../core/types/resources.ts";
import { isValidPanelId, MAX_PANEL_ID_LENGTH, pointerToken, shortScalar } from "./panel-ids.ts";

/** Width chosen for a panel that declares widths. */
export interface PanelWidthChoice {
  /** Panel ID. */
  readonly panel: string;
  /** Chosen width in CSS pixels, one of the widths the panel declares. */
  readonly width: number;
}

/** Size chosen for a panel that declares a widget layout. */
export interface PanelSizeChoice {
  /** Panel ID. */
  readonly panel: string;
  /** Chosen size, one of the sizes of the panel's layout. */
  readonly size: WidgetSize;
}

/** A width for a panel that declares widths, or a size for a panel with a widget layout. */
export type PanelChoice = PanelWidthChoice | PanelSizeChoice;

/** A panel placed beside or below another one. */
export interface PanelPlacement {
  /** Panel ID of the placed panel. */
  readonly panel: string;
  /** Panel ID of its anchor. */
  readonly beside: string;
  /** Side of the anchor the panel is placed on. */
  readonly side: "left" | "right" | "below";
}

/** Version 1: order, widths and placements. Compose still reads it. */
export type PanelLayoutSnapshotV1 = {
  readonly version: 1;
  /** Panel IDs in the template's original slot order. */
  readonly order: readonly string[];
  /** Chosen widths, in the order they were first chosen. */
  readonly widths: readonly PanelWidthChoice[];
  readonly placements: readonly PanelPlacement[];
};

/** Version 2, written since Compose 0.19.0. */
export type PanelLayoutSnapshotV2 = {
  readonly version: 2;
  /** Panel IDs in the template's original slot order. */
  readonly order: readonly string[];
  /**
   * Widths of panels that declare widths and sizes of panels that declare a widget layout, in the
   * order the user first chose them. When two grown panels need the same space, the earlier
   * choice keeps it. A panel appears at most once.
   */
  readonly choices: readonly PanelChoice[];
  readonly placements: readonly PanelPlacement[];
};

/** Any snapshot version Compose reads. `capturePanelLayout` writes version 2. */
export type PanelLayoutSnapshot = PanelLayoutSnapshotV1 | PanelLayoutSnapshotV2;

/** Version written by `capturePanelLayout` and returned by {@linkcode validatePanelLayoutRestore}. */
export const PANEL_LAYOUT_SNAPSHOT_VERSION = 2;

/**
 * Every failure code of {@linkcode validatePanelLayoutRestore}. Each is also an `ErrorCode`, the
 * code of the `ComposeError` that `BoardLayoutRuns.stage` throws for a refused snapshot. Codes are
 * API: never rename one.
 */
export const PANEL_LAYOUT_RESTORE_CODES: readonly [
  "SNAPSHOT_INVALID",
  "SNAPSHOT_VERSION_UNSUPPORTED",
  "SNAPSHOT_UNKNOWN_PANEL",
  "SNAPSHOT_UNSUPPORTED_SIZE",
] = Object.freeze(
  [
    "SNAPSHOT_INVALID",
    "SNAPSHOT_VERSION_UNSUPPORTED",
    "SNAPSHOT_UNKNOWN_PANEL",
    "SNAPSHOT_UNSUPPORTED_SIZE",
  ] as const,
);

/** One of {@linkcode PANEL_LAYOUT_RESTORE_CODES}. */
export type PanelLayoutRestoreCode = typeof PANEL_LAYOUT_RESTORE_CODES[number];

/** A panel of the board a snapshot is restored on. */
export interface PanelRestoreTarget {
  /** Stable panel ID, the `data-compose-panel-id` of the panel. */
  readonly id: string;
  /** Widget layout of the panel. Its sizes are the sizes a snapshot may restore. */
  readonly layout?: WidgetLayout;
  /**
   * Widths of a panel without a layout. Omitted or empty, no width can be restored for the panel.
   * Next to a layout it must equal the layout widths.
   */
  readonly supportedWidths?: readonly number[];
}

/** Refused snapshot: a code, facts about the refused value, and one corrective action. */
export interface PanelLayoutRestoreFailure {
  readonly ok: false;
  /** Stable failure code. Match on it. */
  readonly code: PanelLayoutRestoreCode;
  /**
   * Facts with the reserved keys `field` (JSON Pointer into the snapshot), `observed`, `expected`,
   * `allowed` and `reason`. See {@linkcode validatePanelLayoutRestore} for the keys of each code.
   */
  readonly context: Readonly<Record<string, unknown>>;
  /** One corrective action. */
  readonly recovery: string;
}

/** Result of {@linkcode validatePanelLayoutRestore}. */
export type PanelLayoutRestoreResult =
  | { readonly ok: true; readonly snapshot: PanelLayoutSnapshotV2 }
  | PanelLayoutRestoreFailure;

// This is a versioned wire format. Only geometry crosses the snippet boundary.
const MAX_PANELS = 128;
const SIDES: readonly string[] = Object.freeze(["left", "right", "below"]);
const V1_FIELDS: readonly string[] = Object.freeze(["version", "order", "widths", "placements"]);
const V2_FIELDS: readonly string[] = Object.freeze(["version", "order", "choices", "placements"]);
const WIDTH_FIELDS: readonly string[] = Object.freeze(["panel", "width"]);
const SIZE_FIELDS: readonly string[] = Object.freeze(["panel", "size"]);
const PLACEMENT_FIELDS: readonly string[] = Object.freeze(["panel", "beside", "side"]);

const RECOVERY = Object.freeze({
  invalid: "Capture the layout again with capturePanelLayout, or restore no saved layout",
  version: "Capture the layout again with this Compose version, which reads versions 1 and 2",
  panels: "The board panels changed: restore no saved layout and capture a new one",
  noSizes: "Capture the layout again: this panel no longer declares sizes",
  noLayout: "Capture the layout again: this panel no longer declares a widget layout",
  boardPanels: "Pass one { id, layout?, supportedWidths? } object per panel, with distinct ids",
});

type Inspection =
  | { readonly ok: true; readonly snapshot: PanelLayoutSnapshot }
  | PanelLayoutRestoreFailure;

/** Keys of one list entry, or the failure that refuses it. */
type EntryKeys = readonly string[] | PanelLayoutRestoreFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function failure(
  code: PanelLayoutRestoreCode,
  context: Record<string, unknown>,
  recovery: string,
): PanelLayoutRestoreFailure {
  return deepFreeze({ ok: false, code, context: { ...context }, recovery });
}

function invalid(
  field: string | undefined,
  reason: string,
  extra: Record<string, unknown> = {},
): PanelLayoutRestoreFailure {
  return failure(
    "SNAPSHOT_INVALID",
    { ...(field === undefined ? {} : { field }), reason, ...extra },
    RECOVERY.invalid,
  );
}

/** The first field outside `keys`, then the first missing one, as a failure. */
function checkFields(
  value: Record<string, unknown>,
  keys: readonly string[],
  base: string,
): PanelLayoutRestoreFailure | undefined {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) return invalid(`${base}/${pointerToken(key)}`, "unknown_field");
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) return invalid(`${base}/${key}`, "missing_field");
  }
  return undefined;
}

/**
 * Entries of a list field: objects with exactly the keys `keysOf` gives for each of them, one per
 * panel listed in `order`.
 */
function checkEntries(
  list: unknown,
  field: string,
  keysOf: (item: Record<string, unknown>, base: string) => EntryKeys,
  ids: ReadonlySet<string>,
  maxLength: number,
): PanelLayoutRestoreFailure | Record<string, unknown>[] {
  if (!Array.isArray(list)) return invalid(field, "not_a_list");
  if (list.length > maxLength) return invalid(field, "too_many");
  const seen = new Set<unknown>();
  for (let index = 0; index < list.length; index++) {
    const item: unknown = list[index];
    const base = `${field}/${index}`;
    if (!isRecord(item)) return invalid(base, "not_an_object");
    const keys = keysOf(item, base);
    if ("ok" in keys) return keys;
    const refused = checkFields(item, keys, base);
    if (refused) return refused;
    if (typeof item.panel !== "string" || !ids.has(item.panel)) {
      return invalid(`${base}/panel`, "unlisted_panel");
    }
    if (seen.has(item.panel)) return invalid(`${base}/panel`, "duplicate_panel");
    seen.add(item.panel);
  }
  return list as Record<string, unknown>[];
}

/** Shape of a snapshot of either version, independent of any board. Returns a plain copy. */
function inspectSnapshot(value: unknown): Inspection {
  if (!isRecord(value)) return invalid(undefined, "not_an_object");
  if (value.version !== 1 && value.version !== 2) {
    return failure(
      "SNAPSHOT_VERSION_UNSUPPORTED",
      {
        field: "/version",
        ...shortScalar("observed", value.version),
        expected: PANEL_LAYOUT_SNAPSHOT_VERSION,
      },
      RECOVERY.version,
    );
  }
  const version = value.version;
  const fieldsRefused = checkFields(value, version === 1 ? V1_FIELDS : V2_FIELDS, "");
  if (fieldsRefused) return fieldsRefused;

  const order = value.order;
  if (!Array.isArray(order)) return invalid("/order", "not_a_list");
  if (order.length === 0) return invalid("/order", "empty");
  if (order.length > MAX_PANELS) return invalid("/order", "too_many");
  const ids = new Set<string>();
  for (let index = 0; index < order.length; index++) {
    const id: unknown = order[index];
    if (!isValidPanelId(id)) return invalid(`/order/${index}`, "invalid_id");
    if (ids.has(id)) return invalid(`/order/${index}`, "duplicate_panel");
    ids.add(id);
  }

  // Version 1 lists widths only; version 2 lists widths and sizes in one ordered list.
  const listField = version === 1 ? "/widths" : "/choices";
  const entries = checkEntries(
    version === 1 ? value.widths : value.choices,
    listField,
    (item, base) => {
      if (version === 1 || !Object.hasOwn(item, "size")) return WIDTH_FIELDS;
      return Object.hasOwn(item, "width") ? invalid(base, "width_and_size") : SIZE_FIELDS;
    },
    ids,
    ids.size,
  );
  if (!Array.isArray(entries)) return entries;
  const choices: PanelChoice[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const panel = entry.panel as string;
    const base = `${listField}/${index}`;
    if (Object.hasOwn(entry, "size")) {
      if (!(WIDGET_SIZES as readonly unknown[]).includes(entry.size)) {
        return invalid(`${base}/size`, "invalid_size", shortScalar("observed", entry.size));
      }
      choices.push({ panel, size: entry.size as WidgetSize });
      continue;
    }
    const width = entry.width;
    if (typeof width !== "number" || !Number.isSafeInteger(width) || width <= 0) {
      return invalid(`${base}/width`, "invalid_width", shortScalar("observed", width));
    }
    choices.push({ panel, width });
  }

  const placements = checkEntries(
    value.placements,
    "/placements",
    () => PLACEMENT_FIELDS,
    ids,
    ids.size - 1,
  );
  if (!Array.isArray(placements)) return placements;
  const anchors = new Map<string, string>();
  for (let index = 0; index < placements.length; index++) {
    const { panel, beside, side } = placements[index];
    if (typeof beside !== "string" || !ids.has(beside)) {
      return invalid(`/placements/${index}/beside`, "unlisted_panel");
    }
    if (typeof side !== "string" || !SIDES.includes(side)) {
      return invalid(`/placements/${index}/side`, "invalid_side", shortScalar("observed", side));
    }
    anchors.set(panel as string, beside);
  }
  for (let id of anchors.keys()) {
    const seen = new Set<string>();
    while (anchors.has(id)) {
      if (seen.has(id)) return invalid("/placements", "cyclic_placement");
      seen.add(id);
      id = anchors.get(id)!;
    }
  }

  const copiedOrder = [...ids];
  const copiedPlacements = placements.map(({ panel, beside, side }) =>
    ({ panel, beside, side }) as PanelPlacement
  );
  if (version === 1) {
    return {
      ok: true,
      snapshot: {
        version,
        order: copiedOrder,
        widths: choices as PanelWidthChoice[],
        placements: copiedPlacements,
      },
    };
  }
  return {
    ok: true,
    snapshot: { version, order: copiedOrder, choices, placements: copiedPlacements },
  };
}

/**
 * Validate the shape of an untrusted snapshot of version 1 or 2: unique panel IDs, positive whole
 * widths, known sizes, each panel at most once in `choices` (`widths` in version 1), and placement
 * anchors without cycles. It does not compare the snapshot with a board: use
 * {@linkcode validatePanelLayoutRestore}.
 */
export function isPanelLayoutSnapshot(value: unknown): value is PanelLayoutSnapshot {
  return inspectSnapshot(value).ok;
}

interface DeclaredPanel {
  readonly layout?: WidgetLayout;
  /** Widths of a width panel, or the distinct preset widths of a widget panel. */
  readonly widths: readonly number[];
}

/** Check the board panels. Throws: they come from the caller, not from the snapshot. */
function readTargets(panels: readonly PanelRestoreTarget[]): Map<string, DeclaredPanel> {
  if (!Array.isArray(panels)) {
    throw new ComposeError(
      ErrorCode.INVALID_BOARD_PANELS,
      "The board panels must be an array",
      RECOVERY.boardPanels,
      { reason: "not_a_list" },
    );
  }
  const declared = new Map<string, DeclaredPanel>();
  for (let index = 0; index < panels.length; index++) {
    const panel: unknown = panels[index];
    if (!isRecord(panel)) {
      throw new ComposeError(
        ErrorCode.INVALID_BOARD_PANELS,
        "A board panel is not an object",
        RECOVERY.boardPanels,
        { field: `/${index}`, reason: "not_an_object" },
      );
    }
    if (!isValidPanelId(panel.id)) {
      throw new ComposeError(
        ErrorCode.INVALID_BOARD_PANELS,
        `A board panel id is not a non-blank string of at most ${MAX_PANEL_ID_LENGTH} characters without control characters`,
        RECOVERY.boardPanels,
        {
          field: `/${index}/id`,
          reason: "invalid_id",
          ...shortScalar("observed", panel.id),
          limit: MAX_PANEL_ID_LENGTH,
          unit: "chars",
        },
      );
    }
    if (declared.has(panel.id)) {
      throw new ComposeError(
        ErrorCode.INVALID_BOARD_PANELS,
        "Two board panels share an id",
        RECOVERY.boardPanels,
        { field: `/${index}/id`, reason: "duplicate_id" },
      );
    }
    const target = panel as unknown as PanelRestoreTarget;
    const layout = target.layout === undefined ? undefined : parseWidgetLayout(target.layout);
    const widths = readViewerSizes(
      { layout, supportedWidths: target.supportedWidths },
      `/${index}`,
    ) ?? [];
    declared.set(panel.id, { layout, widths });
  }
  return declared;
}

/** The value nearest `target`, the smaller one on a tie. `values` is not empty. */
function nearest(values: readonly number[], target: number): number {
  return values.reduce((best, value) => {
    const distance = Math.abs(value - target);
    const current = Math.abs(best - target);
    return distance < current || (distance === current && value < best) ? value : best;
  });
}

/** The supported size nearest `size` in canonical order, the smaller one on a tie. */
function nearestSize(size: WidgetSize, supported: readonly WidgetSize[]): WidgetSize {
  const index = nearest(
    supported.map((item) => WIDGET_SIZES.indexOf(item)),
    WIDGET_SIZES.indexOf(size),
  );
  return WIDGET_SIZES[index];
}

/**
 * The size of the preset nearest `width`: the narrower preset on a tie, and the smaller size when
 * two presets share that width.
 */
function nearestPresetSize(layout: WidgetLayout, width: number): WidgetSize {
  const presets = widgetLayoutPresets(layout);
  const target = nearest(presets.map((preset) => preset.width), width);
  return presets.find((preset) => preset.width === target)!.size;
}

function unsupported(
  context: Record<string, unknown>,
  recovery: string,
): PanelLayoutRestoreFailure {
  return failure("SNAPSHOT_UNSUPPORTED_SIZE", context, recovery);
}

/** Recovery for a size, or a width, that a panel with a widget layout does not declare. */
function restoreSize(size: WidgetSize): string {
  return `Restore size "${size}" for this panel, or capture the layout again`;
}

/** One choice checked against its panel: the choice to keep, or a failure. */
function fitChoice(
  choice: PanelChoice,
  field: string,
  declared: DeclaredPanel,
): PanelChoice | PanelLayoutRestoreFailure {
  const { layout, widths: supported } = declared;
  if ("size" in choice) {
    const { panel, size } = choice;
    if (!layout) {
      return unsupported(
        { field: `${field}/size`, observed: size, reason: "no_widget_layout" },
        RECOVERY.noLayout,
      );
    }
    if (layout.sizes.includes(size)) return { panel, size };
    const expected = nearestSize(size, layout.sizes);
    return unsupported(
      {
        field: `${field}/size`,
        observed: size,
        allowed: [...layout.sizes],
        expected,
        reason: "not_declared",
      },
      restoreSize(expected),
    );
  }
  const { panel, width } = choice;
  if (supported.length === 0) {
    return unsupported(
      { field: `${field}/width`, observed: width, reason: "no_declared_sizes" },
      RECOVERY.noSizes,
    );
  }
  if (layout) {
    // Presets are in canonical order: at a shared width the smaller size comes first.
    const match = widgetLayoutPresets(layout).find((preset) => preset.width === width);
    if (match) return { panel, size: match.size };
    const expected = nearestPresetSize(layout, width);
    return unsupported(
      {
        field: `${field}/width`,
        observed: width,
        allowed: [...layout.sizes],
        expected,
        reason: "not_declared",
      },
      restoreSize(expected),
    );
  }
  if (supported.includes(width)) return { panel, width };
  const expected = nearest(supported, width);
  return unsupported(
    { field: `${field}/width`, observed: width, expected, reason: "not_declared" },
    `Restore width ${expected} for this panel, or capture the layout again`,
  );
}

/**
 * Check a saved snapshot against the panels of a board and return it as version 2.
 *
 * Version 1 is migrated: its `widths` become `choices`, in the same order. A width saved for a
 * panel that now declares a widget layout becomes the size whose preset has that width, the
 * smaller size when two presets share it (stat 640 px is `medium`). A version 2 width on such a
 * panel is migrated the same way. A migrated choice keeps its place in the list, since the order
 * of choices decides which grown panel keeps contested space. The result is a new, frozen object,
 * and the same input always gives the same result.
 *
 * Checks run in this order, and the first failure is returned:
 *
 * 1. `SNAPSHOT_INVALID`: not an object. Context: `reason: "not_an_object"`.
 * 2. `SNAPSHOT_VERSION_UNSUPPORTED`: `version` is neither 1 nor 2. Context: `field: "/version"`,
 *    `observed`, and `expected: 2`, the version `capturePanelLayout` writes (version 1 is also
 *    read). It is checked before the shape: another version has another shape.
 * 3. `SNAPSHOT_INVALID`: not a valid snapshot of its version. Context: `field` and `reason`:
 *    `unknown_field`, `missing_field`, `not_an_object`, `not_a_list`, `empty`, `too_many`,
 *    `invalid_id`, `duplicate_panel`, `unlisted_panel`, `invalid_width`, `invalid_size`,
 *    `width_and_size` (a choice with both keys), `invalid_side` or `cyclic_placement`; `observed`
 *    for a short scalar.
 * 4. `SNAPSHOT_UNKNOWN_PANEL`: the panel IDs differ from the board, and nothing is applied.
 *    Context: `field` and `reason`. For `not_on_board`, `observed` is the snapshot ID the board
 *    does not have. For `not_in_snapshot`, `expected` is the board ID the snapshot does not list.
 *    An ID longer than 64 characters is left out; `field` still points to it.
 * 5. `SNAPSHOT_UNSUPPORTED_SIZE`: a width or size the panel does not declare today. Context:
 *    `field`, `observed`, `reason` (`not_declared`, `no_declared_sizes` or `no_widget_layout`).
 *    For `not_declared`, `expected` is the nearest supported value (the smaller one on a tie;
 *    sizes compare in canonical order). For a panel with a widget layout, `expected` is a size and
 *    `allowed` lists the layout sizes, also when the snapshot holds a width. Nothing is applied:
 *    the caller decides whether to restore with `expected`.
 *
 * Invalid `panels` are a caller error and throw a `ComposeError` (`INVALID_BOARD_PANELS`,
 * `INVALID_SUPPORTED_WIDTHS` or `WIDGET_LAYOUT_WIDTHS_MISMATCH`, with `field` pointing into
 * `panels`), or the `WidgetLayoutError` of `@mcpview/contracts` for an invalid layout.
 *
 * @example
 * ```ts
 * const result = validatePanelLayoutRestore(saved, [
 *   { id: "kpi", layout: defineWidgetLayout({ kind: "stat", sizes: ["small", "medium"] }) },
 *   { id: "table", supportedWidths: [380, 640] },
 * ]);
 * if (result.ok) restore(result.snapshot);
 * else if (result.code === "SNAPSHOT_UNSUPPORTED_SIZE") {
 *   console.log(result.context.field, result.context.expected, result.recovery);
 * }
 * ```
 */
export function validatePanelLayoutRestore(
  snapshot: unknown,
  panels: readonly PanelRestoreTarget[],
): PanelLayoutRestoreResult {
  const declared = readTargets(panels);
  const inspected = inspectSnapshot(snapshot);
  if (!inspected.ok) return inspected;
  const value = inspected.snapshot;

  for (let index = 0; index < value.order.length; index++) {
    const id = value.order[index];
    if (!declared.has(id)) {
      return failure(
        "SNAPSHOT_UNKNOWN_PANEL",
        { field: `/order/${index}`, ...shortScalar("observed", id), reason: "not_on_board" },
        RECOVERY.panels,
      );
    }
  }
  const listed = new Set(value.order);
  for (const id of declared.keys()) {
    if (!listed.has(id)) {
      return failure(
        "SNAPSHOT_UNKNOWN_PANEL",
        { field: "/order", ...shortScalar("expected", id), reason: "not_in_snapshot" },
        RECOVERY.panels,
      );
    }
  }

  const listField = value.version === 1 ? "/widths" : "/choices";
  const saved: readonly PanelChoice[] = value.version === 1 ? value.widths : value.choices;
  const choices: PanelChoice[] = [];
  for (let index = 0; index < saved.length; index++) {
    const choice = saved[index];
    const fitted = fitChoice(choice, `${listField}/${index}`, declared.get(choice.panel)!);
    if ("ok" in fitted) return fitted;
    choices.push(fitted);
  }

  return deepFreeze({
    ok: true,
    snapshot: {
      version: 2,
      order: [...value.order],
      choices,
      placements: value.placements.map(({ panel, beside, side }) => ({ panel, beside, side })),
    },
  });
}
