import type { RefCallback } from "preact";
import { useCallback, useLayoutEffect, useRef } from "preact/hooks";
import {
  bindVisualItemGestures,
  resolveVisualItemGestureDelays,
  syncSelectionModeAttribute,
  type VisualItemGestureOptions,
} from "../visual-item-gestures.ts";

/** A stable callback ref that delegates to the latest gesture callbacks. */
export function useVisualItemGestures<T extends Element = HTMLElement>(
  options: VisualItemGestureOptions,
): RefCallback<T> {
  const current = useRef(options);
  const rootRef = useRef<T | null>(null);
  const detach = useRef<() => void>();
  resolveVisualItemGestureDelays(options);
  current.current = options;
  const selectionMode = Boolean(options.selectionMode);

  useLayoutEffect(() => {
    if (rootRef.current) {
      syncSelectionModeAttribute(rootRef.current, selectionMode);
    }
  }, [selectionMode]);

  return useCallback((root: T | null) => {
    detach.current?.();
    rootRef.current = root;
    detach.current = root
      ? bindVisualItemGestures(root, {
        get onActivate() {
          return current.current.onActivate;
        },
        get onToggle() {
          return current.current.onToggle;
        },
        get onAdd() {
          return current.current.onAdd;
        },
        get selectionMode() {
          return current.current.selectionMode;
        },
        get onExitSelectionMode() {
          return current.current.onExitSelectionMode;
        },
        get getItemBounds() {
          return current.current.getItemBounds;
        },
        get intersectsItem() {
          return current.current.intersectsItem;
        },
        get doubleClickDelayMs() {
          return current.current.doubleClickDelayMs;
        },
        get holdDelayMs() {
          return current.current.holdDelayMs;
        },
      })
      : undefined;
  }, []);
}
