/**
 * Browser helper shared by the event bus and the card-height bridge.
 *
 * In intrinsic mode a board sizes its rows from its viewers instead of filling
 * the viewport. A viewer that reports its height through
 * `ui/notifications/size-changed` gets it as `--compose-native-height`. A
 * viewer that never reports keeps the height its template track gave it when
 * the board switched (`--compose-template-height`), and never less than
 * {@link VIEWER_FALLBACK_HEIGHT}.
 *
 * @module renderer/js/intrinsic-layout
 */

/** Height, in CSS pixels, of a viewer that has not reported its own. */
export const VIEWER_FALLBACK_HEIGHT = 200;

/**
 * Source of `enterIntrinsicLayout(board)`, to embed in a generated script.
 * The function is idempotent: once the board is intrinsic, it does nothing.
 *
 * @example
 * ```ts
 * const script = `${generateIntrinsicLayoutFunction()}
 *   enterIntrinsicLayout(document.querySelector('[data-compose-board]'));`;
 * ```
 */
export function generateIntrinsicLayoutFunction(): string {
  return `
    function enterIntrinsicLayout(board) {
      if (!board || board.hasAttribute('data-compose-intrinsic')) return;
      // Measure before switching: afterwards the tracks follow their content.
      for (const viewer of Array.from(board.children ?? [])) {
        if (!viewer.classList?.contains('compose-viewer')) continue;
        if (viewer.style.getPropertyValue('--compose-native-height')) continue;
        const height = Math.ceil(viewer.getBoundingClientRect().height);
        if (height > ${VIEWER_FALLBACK_HEIGHT}) {
          viewer.style.setProperty('--compose-template-height', height + 'px');
        }
      }
      board.setAttribute('data-compose-intrinsic', '');
      // Placements committed before the switch hold fixed row minimums.
      if (typeof board.dispatchEvent === 'function') {
        board.dispatchEvent(new Event('compose-layout-intrinsic'));
      }
    }`;
}
