import { isPanelLayoutSnapshot, validatePanelLayoutRestore } from "../../code-mode/layout.ts";

const slotState = Symbol.for("@mcpview/compose/panel-layout-controls/v1");

/** @param {HTMLElement} board */
function panelSlots(board) {
  const panels = Array.from(
    /** @type {NodeListOf<HTMLElement>} */ (
      board.querySelectorAll(":scope > [data-compose-panel]")
    ),
  );

  const ids = panels.map((node) => node.dataset.composePanelId);
  if (!ids.every(Boolean) || new Set(ids).size !== ids.length) return;
  const named = panels.every((node) => node.dataset.area);
  // Named areas follow the template even when the viewport changes its number of columns.
  const slots = panels.map((node, i) =>
    named ? node.dataset.composeTemplateArea ?? node.dataset.area ?? "" : String(i)
  );
  if (new Set(slots).size !== slots.length) return;
  return { panels, slots, named, byId: new Map(panels.map((p) => [p.dataset.composePanelId, p])) };
}

/** Read only the last committed layout preferences, as a version 2 snapshot.
 * @param {HTMLElement} board
 * @returns {import("../../code-mode/layout.ts").PanelLayoutSnapshotV2 | undefined}
 */
export function capturePanelLayout(board) {
  if (board.hasAttribute("data-compose-dragging")) return;
  const table = panelSlots(board);
  if (!table) return;
  const { panels, named, slots } = table;
  const occupants = new Map(panels.map((panel, i) => [
    named ? panel.dataset.area : (panel.style.order || String(i)),
    panel.dataset.composePanelId,
  ]));
  const controls = Reflect.get(board, slotState);
  const geometry = controls?.read() ?? { choices: [], placements: [] };
  const snapshot = {
    version: 2,
    order: slots.map((slot) => occupants.get(slot)),
    choices: geometry.choices,
    placements: geometry.placements,
  };
  return isPanelLayoutSnapshot(snapshot)
    ? /** @type {import("../../code-mode/layout.ts").PanelLayoutSnapshotV2} */ (snapshot)
    : undefined;
}

/** Apply a saved snapshot of version 1 or 2 only when it fits the panels and their current size
 * declarations (see `validatePanelLayoutRestore`). Returns `false` and changes nothing otherwise.
 * @param {HTMLElement} board
 * @param {unknown} snapshot
 */
export function restorePanelLayout(board, snapshot) {
  if (board.hasAttribute("data-compose-dragging")) return false;
  const table = panelSlots(board);
  if (!table) return false;
  const controls = Reflect.get(board, slotState);
  const targets = table.panels.map((node) => {
    const id = /** @type {string} */ (node.dataset.composePanelId);
    const layout = controls?.layout?.(node);
    return layout ? { id, layout } : { id, supportedWidths: controls?.widths?.(node) };
  });
  let result;
  try {
    result = validatePanelLayoutRestore(snapshot, targets);
  } catch {
    return false;
  }
  if (!result.ok) return false;
  const value = result.snapshot;
  if ((value.choices.length || value.placements.length) && !controls) return false;
  value.order.forEach((id, index) => {
    const panel = /** @type {HTMLElement} */ (table.byId.get(id));
    if (table.named) panel.dataset.area = table.slots[index];
    else panel.style.order = table.slots[index];
  });
  // The choices keep their order: it decides which grown panel keeps contested space.
  controls?.restore(
    value.choices.map((choice) => [
      table.byId.get(choice.panel),
      "size" in choice ? { size: choice.size } : { width: choice.width },
    ]),
    value.placements.map(({ panel, beside, side }) => [
      table.byId.get(panel),
      { beside: table.byId.get(beside), side },
    ]),
  );
  return true;
}
