/** Scoped layout drafts for saved Code Mode dashboards. @module */
import { parseWidgetLayout, type WidgetLayout } from "@mcpview/contracts";
import { ComposeError, ErrorCode } from "../core/types/errors.ts";
import {
  type PanelLayoutRestoreCode,
  type PanelLayoutSnapshotV2,
  type PanelRestoreTarget,
  validatePanelLayoutRestore,
} from "./layout.ts";
import { isValidPanelId, MAX_PANEL_ID_LENGTH, pointerToken, shortScalar } from "./panel-ids.ts";

/** Accepted widths per stable panel ID. Use an empty list for a fixed-width viewer. */
export type PanelWidths = ReadonlyMap<string, readonly number[]>;

/**
 * Size declaration per stable panel ID: the widths of a width panel (an empty list for a
 * fixed-width viewer) or the widget layout of a widget panel. A panel whose viewer declares a
 * widget layout must be declared with that layout: the board saves a size for it, and a panel
 * declared with widths takes no size.
 */
export type PanelSizeDeclarations = ReadonlyMap<string, readonly number[] | WidgetLayout>;

interface BoardRun<Receipt> {
  scope: string;
  panels: readonly PanelRestoreTarget[];
  expiresAt: number;
  names: Map<string, { revision: number; receipt: Promise<Receipt> } | undefined>;
  initial?: PanelLayoutSnapshotV2;
  draft?: { revision: number; layout: PanelLayoutSnapshotV2 };
}

/** Detail of the `ComposeError` that `stage` throws for each refused snapshot code. */
const REFUSED_DETAIL: Readonly<Record<PanelLayoutRestoreCode, string>> = Object.freeze({
  SNAPSHOT_INVALID: "The layout is not a valid layout snapshot",
  SNAPSHOT_VERSION_UNSUPPORTED: "The layout snapshot version is not supported",
  SNAPSHOT_UNKNOWN_PANEL: "The layout panels differ from the panels of this dashboard execution",
  SNAPSHOT_UNSUPPORTED_SIZE: "The layout holds a width or size that a panel does not declare",
});

/**
 * Check the declarations passed to `open` and turn them into restore targets. Pointers treat the
 * map as an object keyed by panel ID: `/<id>/<index>` is a declared width.
 */
function readDeclarations(panels: PanelSizeDeclarations): PanelRestoreTarget[] {
  const targets: PanelRestoreTarget[] = [];
  for (const [id, declared] of panels) {
    if (!isValidPanelId(id)) {
      // A map key has no JSON Pointer, so the context has no `field`.
      throw new ComposeError(
        ErrorCode.INVALID_BOARD_PANELS,
        `A panel ID is not a non-blank string of at most ${MAX_PANEL_ID_LENGTH} characters without control characters`,
        `Use panel IDs of 1 to ${MAX_PANEL_ID_LENGTH} characters, the data-compose-panel-id of each panel`,
        {
          reason: "invalid_id",
          ...shortScalar("observed", id),
          limit: MAX_PANEL_ID_LENGTH,
          unit: "chars",
        },
      );
    }
    if (!Array.isArray(declared)) {
      targets.push({ id, layout: parseWidgetLayout(declared) });
      continue;
    }
    for (let index = 0; index < declared.length; index++) {
      const width: unknown = declared[index];
      if (!Number.isSafeInteger(width) || (width as number) <= 0) {
        throw new ComposeError(
          ErrorCode.INVALID_SUPPORTED_WIDTHS,
          "A declared panel width is not a positive safe integer",
          "List positive whole CSS pixel widths, such as [380, 640], or [] for a fixed-width viewer",
          {
            field: `/${pointerToken(id)}/${index}`,
            reason: "not_a_positive_integer",
            ...shortScalar("observed", width),
          },
        );
      }
    }
    targets.push({ id, supportedWidths: [...declared] });
  }
  return targets;
}

function copyLayout({ order, choices, placements }: PanelLayoutSnapshotV2): PanelLayoutSnapshotV2 {
  return {
    version: 2,
    order: [...order],
    choices: choices.map((choice) =>
      "size" in choice
        ? { panel: choice.panel, size: choice.size }
        : { panel: choice.panel, width: choice.width }
    ),
    placements: placements.map(({ panel, beside, side }) => ({ panel, beside, side })),
  };
}

/** Correlate app gestures and explicit snippet saves within a trusted execution scope. */
export class BoardLayoutRuns<Receipt = void> {
  private readonly runs = new Map<string, BoardRun<Receipt>>();
  private readonly referenceTtlMs: number;
  private readonly maxPendingReferences: number;

  /** Pass the reference lifetime and capacity used by the snippet catalog. */
  constructor(options: { referenceTtlMs?: number; maxPendingReferences?: number } = {}) {
    this.referenceTtlMs = options.referenceTtlMs ?? 10 * 60_000;
    this.maxPendingReferences = options.maxPendingReferences ?? 1024;
    for (const limit of [this.referenceTtlMs, this.maxPendingReferences]) {
      if (!Number.isSafeInteger(limit) || limit <= 0) {
        throw new RangeError("Invalid reference limit");
      }
    }
  }

  /**
   * Register a successful run and return the saved layout, as version 2, if it fits today's panel
   * declarations, otherwise `undefined`. A version 1 layout is migrated (see
   * `validatePanelLayoutRestore`).
   *
   * Declare each widget panel with its widget layout, not with its widths: the board saves a size
   * for such a panel, and `stage` refuses a size for a panel declared with widths.
   *
   * The declarations are checked first, even without a saved layout, and throw a `ComposeError`:
   * `INVALID_BOARD_PANELS` for a panel ID that is blank, longer than 256 characters or contains a
   * control character, and `INVALID_SUPPORTED_WIDTHS` for a width that is not a positive safe
   * integer, with `field` as `/<panel ID>/<index>` (the ID escaped as a JSON Pointer token). An
   * invalid layout throws the `WidgetLayoutError` of `@mcpview/contracts`.
   */
  open(
    scope: string,
    runId: string,
    panels: PanelSizeDeclarations,
    replayedName?: string,
    savedLayout?: unknown,
  ): PanelLayoutSnapshotV2 | undefined {
    if (!scope.trim() || !runId.trim()) {
      throw new TypeError("Dashboard runs require a scope and run ID");
    }
    const now = Date.now();
    if ((this.runs.get(runId)?.expiresAt ?? 0) > now) {
      throw new Error("Dashboard execution already registered");
    }
    for (const [key, run] of this.runs) {
      if (run.expiresAt > now && this.runs.size < this.maxPendingReferences) break;
      this.runs.delete(key);
    }
    const targets = readDeclarations(panels);
    const restored = validatePanelLayoutRestore(savedLayout, targets);
    const initial = restored.ok ? restored.snapshot : undefined;
    this.runs.set(runId, {
      scope,
      panels: targets,
      names: new Map(replayedName === undefined ? [] : [[replayedName, undefined]]),
      initial,
      expiresAt: now + this.referenceTtlMs,
    });
    return initial && copyLayout(initial);
  }

  private find(scope: string, runId: string): BoardRun<Receipt> | undefined {
    const run = this.runs.get(runId);
    if (run?.scope === scope && run.expiresAt > Date.now()) return run;
  }

  /** Bind the name only after the scoped catalog has successfully saved the program. */
  saved(scope: string, runId: string, name: string): void {
    const run = this.find(scope, runId);
    if (!run || run.names.has(name)) return;
    // Cap both bound aliases and retained receipts. A dropped alias can be reopened normally.
    if (run.names.size >= 32) run.names.delete(run.names.keys().next().value!);
    run.names.set(name, undefined);
  }

  /**
   * Acknowledge a committed layout, including an identical retry after a lost response. A version 1
   * layout is accepted and stored as version 2.
   *
   * A snapshot that does not fit the panels given to `open` throws a `ComposeError` whose code,
   * context and recovery are those of the `validatePanelLayoutRestore` failure, for example
   * `SNAPSHOT_UNSUPPORTED_SIZE` with `reason: "no_widget_layout"` for a size on a panel declared
   * with widths.
   */
  stage(
    scope: string,
    runId: unknown,
    revision: unknown,
    snapshot: unknown,
  ): { runId: string; revision: number } {
    const run = typeof runId === "string" && this.find(scope, runId);
    if (!run || typeof runId !== "string") {
      throw new Error("Dashboard execution expired or unavailable. Reopen the dashboard.");
    }
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
      throw new Error("Invalid layout for this dashboard execution.");
    }
    const result = validatePanelLayoutRestore(snapshot, run.panels);
    if (!result.ok) {
      throw new ComposeError(
        ErrorCode[result.code],
        REFUSED_DETAIL[result.code],
        result.recovery,
        result.context,
      );
    }
    const layout = copyLayout(result.snapshot);
    if (
      run.draft && (revision < run.draft.revision ||
        (revision === run.draft.revision &&
          JSON.stringify(layout) !== JSON.stringify(run.draft.layout)))
    ) {
      throw new Error("The dashboard layout revision is stale.");
    }
    run.draft = { revision, layout };
    return { runId, revision };
  }

  /** Return only acknowledged geometry for save or update. An update must target a bound name. */
  selected(
    scope: string,
    runId: string,
    revision?: unknown,
    updateName?: string,
  ): PanelLayoutSnapshotV2 | undefined {
    const run = this.find(scope, runId);
    if (revision === undefined && updateName === undefined && !run?.draft) {
      return run?.initial && copyLayout(run.initial);
    }
    if (!run?.draft || revision !== run.draft.revision) {
      throw new Error("Use the latest ready snippetLayout runId and revision from the dashboard.");
    }
    if (updateName !== undefined && !run.names.has(updateName)) {
      throw new Error(
        "This dashboard belongs to a different snippet. Open or save the requested snippet first.",
      );
    }
    return copyLayout(run.draft.layout);
  }

  /**
   * Apply the explicit update once per named board revision. Retain only the
   * latest receipt per bound name until this execution expires. A failed
   * write can be retried, and an older in-flight write finishes before a newer one.
   */
  async commitUpdate(
    scope: string,
    runId: string,
    revision: number,
    name: string,
    write: (layout: PanelLayoutSnapshotV2) => Promise<Receipt>,
  ): Promise<Receipt> {
    const layout = this.selected(scope, runId, revision, name);
    if (!layout) throw new Error("The dashboard has no acknowledged layout.");
    const run = this.runs.get(runId)!;
    const previous = run.names.get(name);
    if (previous?.revision === revision) return await previous.receipt;
    const receipt = (previous?.receipt ?? Promise.resolve())
      .catch(() => {})
      .then(() => write(layout));
    run.names.set(name, { revision, receipt });
    try {
      return await receipt;
    } catch (error) {
      if (run.names.get(name)?.receipt === receipt) run.names.set(name, undefined);
      throw error;
    }
  }
}
