/** Default wait for a possible second click before a mouse click activates (`0` ms = immediate). */
export const VISUAL_ITEM_DOUBLE_CLICK_DELAY_MS = 0;
/** Default pointer hold duration that toggles an item. */
export const VISUAL_ITEM_HOLD_DELAY_MS = 550;

export interface VisualItemGestureOptions {
  onActivate?: (id: string) => void;
  onToggle?: (id: string) => void;
  onAdd?: (ids: readonly string[]) => void;
  /**
   * When `true`, primary clicks, taps, Enter and Space on any toggle-capable item immediately
   * call `onToggle` at 0 ms instead of `onActivate`, and `data-visual-selection-mode="true"`
   * is reflected on the container element. Default `false`.
   */
  selectionMode?: boolean;
  /**
   * Called when `Escape` is pressed inside the container while `selectionMode` is `true` and
   * `!event.defaultPrevented` (calling `event.preventDefault()`).
   */
  onExitSelectionMode?: () => void;
  getItemBounds?: (item: Element) => DOMRectReadOnly;
  intersectsItem?: (item: Element, rect: DOMRectReadOnly) => boolean;
  /**
   * Optional legacy wait for a second mouse/pen click on dual-action items before activating.
   * Default `0` (0 ms immediate activation; double-click does not toggle). When `> 0`, keep it
   * equal to the `@mcpview/view` arbiter's `doubleClickDelayMs` when an App combines both.
   * Must be finite, >= 0 and <= 2_147_483_647 (the longest delay `setTimeout` honours).
   * Only `undefined` selects the default.
   */
  doubleClickDelayMs?: number;
  /**
   * Pointer hold duration that toggles a toggle-capable item. Default 550. Finite, > 0 and
   * <= 2_147_483_647. Only `undefined` selects the default.
   */
  holdDelayMs?: number;
}

/** Longest delay setTimeout honours; larger values fire after about 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Throws a RangeError when a timing option is invalid. Returns the resolved delays. */
export function resolveVisualItemGestureDelays(
  options: Pick<VisualItemGestureOptions, "doubleClickDelayMs" | "holdDelayMs">,
): { doubleClickDelayMs: number; holdDelayMs: number } {
  const doubleClickDelayMs = options.doubleClickDelayMs === undefined
    ? VISUAL_ITEM_DOUBLE_CLICK_DELAY_MS
    : options.doubleClickDelayMs;
  const holdDelayMs = options.holdDelayMs === undefined
    ? VISUAL_ITEM_HOLD_DELAY_MS
    : options.holdDelayMs;
  if (
    !Number.isFinite(doubleClickDelayMs) || doubleClickDelayMs < 0 ||
    doubleClickDelayMs > MAX_TIMER_DELAY_MS
  ) {
    throw new RangeError(
      `doubleClickDelayMs must be a finite non-negative number of at most ${MAX_TIMER_DELAY_MS} ms`,
    );
  }
  if (!Number.isFinite(holdDelayMs) || holdDelayMs <= 0 || holdDelayMs > MAX_TIMER_DELAY_MS) {
    throw new RangeError(
      `holdDelayMs must be a finite number greater than 0 and at most ${MAX_TIMER_DELAY_MS} ms`,
    );
  }
  return { doubleClickDelayMs, holdDelayMs };
}

const itemSelector = "[data-visual-item]";
const surfaceSelector = "[data-visual-selection-surface]";
const nativeControl = "button, a[href], input, select, textarea, summary, [contenteditable=true]";
const interactiveControl = `${nativeControl}, [role=button], [role=link]`;
const excluded = "[data-visual-ignore], [disabled], [aria-disabled=true]";
const movementThreshold = 8;
const boundRoots = new WeakSet<Element>();

interface Point {
  x: number;
  y: number;
}

interface Press {
  pointerId: number;
  pointerType: string;
  start: Point;
  item: Element | null;
  surface: Element | null;
  hold?: ReturnType<typeof setTimeout>;
  drawing: boolean;
}

interface PendingClick {
  item: Element;
  id: string;
  timer: ReturnType<typeof setTimeout>;
  /** False once another gesture completed in between: a second click must not pair with it. */
  pairable: boolean;
}

function isModified(event: MouseEvent | KeyboardEvent): boolean {
  return event.shiftKey || event.ctrlKey || event.altKey || event.metaKey;
}

function point(event: MouseEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

type RectEdges = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

function clipRect(rect: DOMRectReadOnly, clip: RectEdges): DOMRectReadOnly | undefined {
  if (clip.right <= clip.left || clip.bottom <= clip.top) return undefined;
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);
  if (
    left > right || top > bottom || (left === right && rect.width > 0) ||
    (top === bottom && rect.height > 0)
  ) return undefined;
  return new DOMRect(left, top, right - left, bottom - top);
}

function scrollport(element: Element): RectEdges | undefined {
  const document = element.ownerDocument;
  if (element === document.documentElement) return undefined;
  const style = document.defaultView?.getComputedStyle?.(element);
  if (!style || style.display === "contents" || style.display === "inline") return undefined;
  const clips = /^(auto|scroll|hidden|clip|overlay)$/;
  const clipX = clips.test(style.overflowX);
  const clipY = clips.test(style.overflowY);
  if (!clipX && !clipY) return undefined;
  const bounds = element.getBoundingClientRect();
  let { left, top, right, bottom } = bounds;
  if ("offsetWidth" in element && "offsetHeight" in element) {
    const layout = element as HTMLElement;
    const scaleX = layout.offsetWidth > 0 ? bounds.width / layout.offsetWidth : 1;
    const scaleY = layout.offsetHeight > 0 ? bounds.height / layout.offsetHeight : 1;
    left += element.clientLeft * scaleX;
    top += element.clientTop * scaleY;
    right = left + element.clientWidth * scaleX;
    bottom = top + element.clientHeight * scaleY;
  }
  return {
    left: clipX ? left : -Infinity,
    right: clipX ? right : Infinity,
    top: clipY ? top : -Infinity,
    bottom: clipY ? bottom : Infinity,
  };
}

function clipToScrollports(
  rect: DOMRectReadOnly | undefined,
  element: Element | null,
  stopBefore?: Element,
  cache?: Map<Element, RectEdges | undefined>,
): DOMRectReadOnly | undefined {
  for (
    let ancestor = element;
    ancestor && ancestor !== stopBefore && rect;
    ancestor = ancestor.parentElement
  ) {
    const clip = cache?.has(ancestor) ? cache.get(ancestor) : scrollport(ancestor);
    cache?.set(ancestor, clip);
    if (clip) rect = clipRect(rect, clip);
  }
  return rect;
}

function selectionRect(start: Point, end: Point, surface: Element): DOMRectReadOnly | undefined {
  const doc = surface.ownerDocument;
  const viewport = doc.defaultView?.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const rect = new DOMRect(
    Math.min(start.x, end.x),
    Math.min(start.y, end.y),
    Math.abs(end.x - start.x),
    Math.abs(end.y - start.y),
  );
  const inSurface = clipRect(rect, surface.getBoundingClientRect());
  const inViewport = inSurface && clipRect(inSurface, {
    left: viewportLeft,
    top: viewportTop,
    right: viewportLeft + (viewport?.width ?? doc.documentElement.clientWidth ?? Infinity),
    bottom: viewportTop + (viewport?.height ?? doc.documentElement.clientHeight ?? Infinity),
  });
  return clipToScrollports(inViewport, surface);
}

function intersects(bounds: DOMRectReadOnly, rect: DOMRectReadOnly): boolean {
  return bounds.width > 0 && bounds.height > 0 &&
    bounds.left < rect.right && bounds.right > rect.left &&
    bounds.top < rect.bottom && bounds.bottom > rect.top;
}

function hasEnabledFlag(element: Element, name: string): boolean {
  return element.hasAttribute(name) && element.getAttribute(name) !== "false";
}

/** Reflect selection mode on the container element for CSS and DOM inspection. */
export function syncSelectionModeAttribute(root: Element, active: boolean): void {
  if (active) root.setAttribute("data-visual-selection-mode", "true");
  else root.removeAttribute("data-visual-selection-mode");
}

/**
 * Delegate drill and context gestures to descendants marked with `data-visual-item`.
 * Mark rectangle surfaces with `data-visual-selection-surface` and use `touch-action: pan-y`
 * there to allow horizontal touch selection alongside vertical scrolling.
 * Mark items where a rectangle can start with `data-visual-selection-start`.
 * Use native buttons or focusable equivalents and expose Shift+Space in their keyboard help.
 * Returns the listener cleanup function.
 */
export function bindVisualItemGestures(
  root: Element,
  options: VisualItemGestureOptions,
): () => void {
  resolveVisualItemGestureDelays(options);
  const doc = root.ownerDocument;
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  const passiveCapture = { ...capture, passive: true };
  boundRoots.add(root);
  syncSelectionModeAttribute(root, Boolean(options.selectionMode));
  let press: Press | undefined;
  let pending: PendingClick | undefined;
  let suppressClick = false;
  let disposed = false;
  let pointerType = "";
  let overlay: HTMLDivElement | undefined;

  function owns(element: Element | null): element is Element {
    for (let node = element; node; node = node.parentElement) {
      if (boundRoots.has(node)) return node === root;
    }
    return false;
  }

  function target(event: Event): Element | null {
    const node = event.target;
    if (!node || !("nodeType" in node) || node.nodeType !== 1) return null;
    const element = node as Element;
    return owns(element) && !element.closest(excluded) ? element : null;
  }

  function itemFor(element: Element): Element | null {
    const item = element.closest(itemSelector);
    const control = element.closest(interactiveControl);
    if (
      !owns(item) || (control && control !== item && item.contains(control) &&
        !hasEnabledFlag(control, "data-visual-activate"))
    ) return null;
    return item;
  }

  function canToggle(item: Element): boolean {
    return options.onToggle !== undefined && !hasEnabledFlag(item, "data-visual-no-toggle");
  }

  function canActivate(item: Element): boolean {
    return options.onActivate !== undefined && !hasEnabledFlag(item, "data-visual-no-activate");
  }

  function primaryIsToggle(item: Element): boolean {
    return canToggle(item) && (Boolean(options.selectionMode) || !canActivate(item));
  }

  function id(item: Element): string {
    return item.getAttribute("data-visual-item") ?? "";
  }

  function settle(click: PendingClick, activate: boolean) {
    if (pending === click) pending = undefined;
    clearTimeout(click.timer);
    if (
      activate && !options.selectionMode && !stale(click.item, click.id) &&
      canActivate(click.item)
    ) {
      options.onActivate?.(click.id);
    }
  }

  function clearPending(activate = false) {
    if (pending) settle(pending, activate);
  }

  /**
   * True when the binding was detached, the item no longer is the one that was targeted, or it
   * is no longer attached to the document or became disabled in the meantime.
   */
  function stale(item: Element, targetId: string): boolean {
    return disposed || !owns(item) || id(item) !== targetId || !item.isConnected ||
      item.closest(excluded) !== null;
  }

  function clearPress() {
    clearTimeout(press?.hold);
    press = undefined;
    overlay?.remove();
    overlay = undefined;
  }

  function onPointerDown(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    pointerType = event.pointerType;
    if (isModified(event)) return;
    const element = target(event);
    if (!element) return;
    clearPress();
    const item = itemFor(element);
    const surface = element.closest(surfaceSelector);
    const rectangle = options.onAdd && owns(surface) &&
      !element.closest("[draggable=true]") &&
      (item
        ? hasEnabledFlag(item, "data-visual-selection-start")
        : !element.closest(interactiveControl));
    if (!item && !rectangle) return;
    const active: Press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      start: point(event),
      item,
      surface: rectangle ? surface : null,
      drawing: false,
    };
    press = active;
    if (item && canToggle(item)) {
      const pressedId = id(item);
      active.hold = setTimeout(() => {
        if (press !== active || stale(item, pressedId) || !canToggle(item)) return;
        if (pending) {
          // Match the element AND the id: virtualized lists recycle nodes.
          if (pending.item === item && pending.id === pressedId) clearPending();
          else pending.pairable = false;
        }
        suppressClick = true;
        options.onToggle?.(pressedId);
      }, resolveVisualItemGestureDelays(options).holdDelayMs);
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    const end = point(event);
    const dx = Math.abs(end.x - press.start.x);
    const dy = Math.abs(end.y - press.start.y);
    if (!press.drawing && Math.max(dx, dy) < movementThreshold) return;
    clearTimeout(press.hold);
    if (
      !press.drawing && (suppressClick || !press.surface ||
        (press.pointerType === "touch" && dx <= dy))
    ) {
      suppressClick = true;
      clearPress();
      return;
    }
    event.preventDefault();
    if (!press.surface) return;
    if (!press.drawing) {
      press.drawing = true;
      clearPending();
      overlay = doc.createElement("div");
      overlay.setAttribute("aria-hidden", "true");
      Object.assign(overlay.style, {
        position: "fixed",
        pointerEvents: "none",
        zIndex: "2147483647",
        boxSizing: "border-box",
        border: "1px solid Highlight",
        background: "color-mix(in srgb, Highlight 15%, transparent)",
      });
      doc.body.append(overlay);
    }
    const rect = selectionRect(press.start, end, press.surface);
    if (!overlay) return;
    overlay.hidden = !rect;
    if (!rect) return;
    Object.assign(overlay.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  }

  function onPointerUp(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    const { drawing, surface, start } = press;
    clearPress();
    if (!drawing || !surface || !owns(surface)) return;
    suppressClick = true;
    const rect = selectionRect(start, point(event), surface);
    if (!rect) return;
    const matches = new Set<string>();
    const scrollports = new Map<Element, RectEdges | undefined>();
    for (const item of surface.querySelectorAll(itemSelector)) {
      if (
        !owns(item) || item.closest(surfaceSelector) !== surface ||
        hasEnabledFlag(item, "data-visual-no-toggle") || item.closest(excluded)
      ) continue;
      const visibility = doc.defaultView?.getComputedStyle?.(item).visibility;
      if (visibility === "hidden" || visibility === "collapse") continue;
      const visibleRect = clipToScrollports(rect, item.parentElement, surface, scrollports);
      if (!visibleRect) continue;
      const bounds = options.getItemBounds?.(item) ?? item.getBoundingClientRect();
      if (
        intersects(bounds, visibleRect) && (options.intersectsItem?.(item, visibleRect) ?? true)
      ) {
        matches.add(id(item));
      }
    }
    if (matches.size > 0) options.onAdd?.([...matches]);
  }

  function onCancel(event: PointerEvent | DragEvent) {
    if (!press || ("pointerId" in event && event.pointerId !== press.pointerId)) return;
    suppressClick = true;
    pointerType = "";
    clearPress();
  }

  function onDragStart(event: DragEvent) {
    const element = target(event);
    if (
      press?.surface && element?.localName === "img" &&
      !element.closest("[draggable=true], a[href], [role=link]")
    ) {
      event.preventDefault();
      return;
    }
    onCancel(event);
  }

  function consume(event: Event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onClick(event: MouseEvent) {
    const currentPointerType = pointerType;
    pointerType = "";
    const element = target(event);
    if (!element) return;
    const immediate = element.closest("[data-visual-immediate-activate]");
    if (immediate && immediate.getAttribute("data-visual-immediate-activate") !== "false") {
      // The native control owns activation. Discard its row's pending click
      // before that control receives the event.
      if (pending && immediate.closest(itemSelector) === pending.item) clearPending();
      return;
    }
    const item = itemFor(element);
    if (event.shiftKey || event.altKey) {
      if (item) clearPending();
      return;
    }
    if (event.detail > 0 && suppressClick && (item || element.closest(surfaceSelector))) {
      suppressClick = false;
      consume(event);
      return;
    }
    if (!item || (!canActivate(item) && !canToggle(item))) return;
    const targetId = id(item);
    if (event.ctrlKey || event.metaKey) {
      if (!canToggle(item)) {
        clearPending();
        return;
      }
      consume(event);
      clearPending(pending?.item !== item);
      if (stale(item, targetId) || !canToggle(item)) return;
      options.onToggle?.(targetId);
      return;
    }
    consume(event);
    if (primaryIsToggle(item)) {
      clearPending(pending?.item !== item);
      if (stale(item, targetId)) return;
      if (primaryIsToggle(item)) options.onToggle?.(targetId);
      else if (canActivate(item)) options.onActivate?.(targetId);
      return;
    }
    const { doubleClickDelayMs } = resolveVisualItemGestureDelays(options);
    if (
      event.detail === 0 || currentPointerType === "touch" || !canToggle(item) ||
      doubleClickDelayMs === 0
    ) {
      clearPending(pending?.item !== item);
      // Flushing may have run a callback that detached or recycled this target.
      if (stale(item, targetId)) return;
      if (primaryIsToggle(item)) options.onToggle?.(targetId);
      else if (canActivate(item)) options.onActivate?.(targetId);
    } else if (pending?.pairable && pending.item === item && pending.id === targetId) {
      clearPending();
      options.onToggle?.(targetId);
    } else {
      // A click that a hold made unpairable is flushed here: the same item is activated now
      // instead of at its deadline. Only one click per item can be pending.
      clearPending(true);
      if (stale(item, targetId)) return;
      const click: PendingClick = {
        item,
        id: targetId,
        timer: setTimeout(() => settle(click, true), doubleClickDelayMs),
        pairable: true,
      };
      pending = click;
    }
  }

  /** True when a native control turns this key into its own click. */
  function ownsKey(key: string, element: Element, item: Element): boolean {
    const control = element.closest(nativeControl);
    if (!control) return false;
    // An anchor has no native Space activation: toggleable anchors without primary
    // navigation (pin-only or selection mode) handle Space themselves.
    return !(
      key === " " && control === item && control.localName === "a" && primaryIsToggle(item)
    );
  }

  function onKeyDown(event: KeyboardEvent) {
    const element = target(event);
    if (!element) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const item = itemFor(element);
    if (!item) return;
    if (
      event.key === " " && event.shiftKey && !event.altKey && !event.ctrlKey &&
      !event.metaKey && canToggle(item)
    ) {
      consume(event);
      clearPending();
      const targetId = id(item);
      if (!event.repeat && !stale(item, targetId)) options.onToggle?.(targetId);
    } else if (!isModified(event) && ownsKey(event.key, element, item)) {
      // Holding Enter or Space on a native toggle button would click, and toggle, once per repeat.
      if (event.repeat && primaryIsToggle(item)) event.preventDefault();
    } else if (!isModified(event)) {
      if (!canActivate(item) && !primaryIsToggle(item)) return;
      consume(event);
      const targetId = id(item);
      clearPending(pending?.item !== item);
      // Flushing may have run a callback that disabled, recycled, or updated this target.
      if (event.repeat || stale(item, targetId)) return;
      if (primaryIsToggle(item)) options.onToggle?.(targetId);
      else if (canActivate(item)) options.onActivate?.(targetId);
    }
  }

  root.addEventListener("pointerdown", onPointerDown as EventListener, passiveCapture);
  doc.addEventListener("pointerdown", (event) => {
    if (!press || event.isPrimary || event.pointerType !== "touch") return;
    suppressClick = true;
    clearPress();
    clearPending();
  }, passiveCapture);
  doc.addEventListener("pointermove", onPointerMove, capture);
  doc.addEventListener("pointerup", onPointerUp, passiveCapture);
  doc.addEventListener("pointercancel", onCancel, passiveCapture);
  doc.addEventListener("dragstart", onDragStart, capture);
  root.addEventListener("click", onClick as EventListener, capture);
  root.addEventListener("keydown", onKeyDown as EventListener, capture);
  root.addEventListener("keydown", (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (
      disposed || keyEvent.key !== "Escape" || keyEvent.defaultPrevented || keyEvent.repeat ||
      press?.drawing || !options.selectionMode || !options.onExitSelectionMode
    ) return;
    const node = keyEvent.target;
    if (!node || !("nodeType" in node) || node.nodeType !== 1 || !owns(node as Element)) return;
    keyEvent.preventDefault();
    clearPending();
    options.onExitSelectionMode();
  }, { signal: listeners.signal });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !press?.drawing) return;
    consume(event);
    suppressClick = true;
    clearPress();
  }, capture);
  root.addEventListener("contextmenu", (event) => {
    if (press?.pointerType !== "mouse" && press?.item && canToggle(press.item)) {
      event.preventDefault();
    }
  }, capture);
  root.addEventListener("selectstart", (event) => {
    if (press?.surface) event.preventDefault();
  }, capture);
  doc.defaultView?.addEventListener("blur", () => {
    clearPress();
    clearPending();
  }, { signal: listeners.signal });

  return () => {
    disposed = true;
    listeners.abort();
    boundRoots.delete(root);
    root.removeAttribute("data-visual-selection-mode");
    clearPress();
    clearPending();
  };
}
