/** Presentation state for an element using the visual item gestures. */
export interface VisualItemPropsOptions {
  id: string;
  activation?: {
    label?: string;
    expanded?: boolean;
    controls?: string;
  };
  /**
   * Context pin state. Enables the toggle gestures (Shift+Space, double-click, long press).
   * It is exposed as `data-visual-pinned`. An item with an `activation` opens a detail, so it is
   * not a toggle button and never gets `aria-pressed`. An item without an `activation` is a true
   * toggle button: Enter, Space and assistive-technology clicks toggle it and it exposes
   * `aria-pressed`. A single pointer click does nothing; double-click and long press toggle.
   */
  pinned?: boolean | "mixed";
  /** @deprecated Use `pinned`. */
  pressed?: boolean | "mixed";
  /**
   * Id of a visually hidden element that states the pin status ("Pinned to context"). Emitted as
   * `aria-describedby` when the item can toggle; otherwise the property is omitted, so spreading
   * the result never erases a description you set. To keep your own description, join the ids
   * yourself: `aria-describedby={`help ${statusId}`}` placed after the spread.
   */
  pinnedStatusId?: string;
  selectionStart?: boolean;
}

/** Attributes for a focusable visual item with independent activation and context gestures. */
export function visualItemProps({
  id,
  activation,
  pinned,
  pressed,
  pinnedStatusId,
  selectionStart,
}: VisualItemPropsOptions): {
  "data-visual-item": string | undefined;
  "data-visual-no-activate": string | undefined;
  "data-visual-no-toggle": string | undefined;
  "data-visual-selection-start": string | undefined;
  "data-visual-pinned": "true" | "mixed" | "false" | undefined;
  role: "button" | undefined;
  tabIndex: number | undefined;
  "aria-label": string | undefined;
  "aria-pressed"?: boolean | "mixed";
  "aria-describedby"?: string;
  "aria-keyshortcuts": string | undefined;
  "aria-expanded": boolean | undefined;
  "aria-controls": string | undefined;
  title: string | undefined;
} {
  const state = pinned ?? pressed;
  const canToggle = state !== undefined;
  const interactive = activation !== undefined || canToggle;
  return {
    "data-visual-item": interactive ? id : undefined,
    "data-visual-no-activate": activation ? undefined : "",
    "data-visual-no-toggle": canToggle ? undefined : "",
    "data-visual-selection-start": (selectionStart ?? canToggle) ? "" : undefined,
    "data-visual-pinned": canToggle ? (String(state) as "true" | "mixed" | "false") : undefined,
    role: interactive ? "button" as const : undefined,
    tabIndex: interactive ? 0 : undefined,
    "aria-label": activation?.label,
    "aria-keyshortcuts": canToggle ? "Shift+Space" : undefined,
    "aria-expanded": activation?.expanded,
    "aria-controls": activation?.controls,
    title: activation?.label,
    ...(canToggle && !activation ? { "aria-pressed": state } : {}),
    ...(canToggle && pinnedStatusId !== undefined ? { "aria-describedby": pinnedStatusId } : {}),
  };
}
