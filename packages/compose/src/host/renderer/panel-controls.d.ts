import type { PanelLayoutSnapshotV2 } from "../../code-mode/layout.ts";

/** The board element available to a caller running in a DOM environment. */
type PanelContainer = typeof globalThis extends { HTMLElement: { prototype: infer Element } }
  ? Element
  : never;

/**
 * Capture the current board's committed choices as a version 2 snapshot, keeping the requested
 * widths and sizes across viewport changes.
 */
export declare function capturePanelLayout(
  board: PanelContainer,
): PanelLayoutSnapshotV2 | undefined;
/**
 * Restore a version 1 or 2 snapshot in place on a compatible mounted board. Returns `false` and
 * changes nothing when `validatePanelLayoutRestore` refuses it for the board's panels.
 */
export declare function restorePanelLayout(board: PanelContainer, value: unknown): boolean;

/** Install pointer and keyboard controls for moving panels within a Compose board. */
export declare function installPanelMovement(container: PanelContainer, signal?: AbortSignal): void;

/**
 * Install a lower-right handle to select one of the viewer's declared widths, or one of the sizes
 * of its widget layout when the panel carries `data-compose-sizes`.
 */
export declare function installPanelResizing(container: PanelContainer, signal?: AbortSignal): void;

/** Layout operations used by the resize handles in both browser renderers. */
export declare function createPanelReflow(container: PanelContainer): {
  layout(
    choices: ReadonlyMap<PanelContainer, number>,
    preview?: { panel: PanelContainer; skeleton: PanelContainer },
    placements?: ReadonlyMap<
      PanelContainer,
      { beside: PanelContainer; side: "left" | "right" | "below" }
    >,
  ): boolean;
  reset(): void;
};
