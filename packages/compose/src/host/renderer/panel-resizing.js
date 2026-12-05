import { createPanelReflow } from "./panel-reflow.js";

/**
 * Choose one of a viewer's declared viewport widths from its bottom-right corner.
 * A panel with a valid `data-compose-sizes` attribute (the presets of its widget layout, as
 * written by `widgetLayoutPresets`) and `data-compose-kind` chooses one of those presets instead:
 * every stop is a preset, the applied preset is written to `data-compose-size`, and a change of
 * applied size dispatches `compose-panel-size-change` on the container. An invalid attribute logs
 * `{ code: "PANEL_SIZES_INVALID", field, reason }` and the panel keeps its widths. `field` points
 * to the panel's layout in `descriptor.children`, by the panel's position among the board's
 * panels in document order: `/children/<i>/layout`, `/children/<i>/layout/kind`, or
 * `/children/<i>/layout/sizes/<j>` for the preset at index `<j>` of the attribute.
 * The standalone host embeds this function as JavaScript and supplies the layout
 * factory as the third argument, so every helper lives inside it. A viewer always owns its
 * intrinsic height.
 * @param {HTMLElement} container
 * @param {AbortSignal} [signal]
 * @param {(container: HTMLElement) => {
 *   layout: ReturnType<typeof createPanelReflow>["layout"];
 *   reset: () => void;
 *   measureWidth?: ReturnType<typeof createPanelReflow>["measureWidth"];
 * }} [createReflow]
 */
export function installPanelResizing(container, signal, createReflow = createPanelReflow) {
  const doc = container.ownerDocument;
  if (
    !doc.defaultView || signal?.aborted || container.hasAttribute("data-compose-resizing-ready")
  ) return;
  const browser = doc.defaultView;
  if (browser.getComputedStyle(container).display !== "grid") return;
  const panels = Array.from(
    /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll(
      ":scope > [data-compose-panel]",
    )),
  );
  if (!panels.length) return;

  /** @typedef {{size: string, width: number, maxHeight: number}} Preset */
  // Copies of WIDGET_SIZES and WIDGET_KINDS (`@mcpview/contracts`): this function is embedded as
  // standalone JavaScript. A test compares them.
  const SIZE_ORDER = ["small", "medium", "large"];
  const KINDS = ["stat", "table", "chart", "diagram"];

  /**
   * Read the presets of a panel. `undefined` without the attribute, or with an invalid one.
   * @param {HTMLElement} panel
   * @returns {{kind: string, presets: Preset[]} | undefined}
   */
  function readSizes(panel) {
    const raw = panel.getAttribute("data-compose-sizes");
    if (raw === null) return undefined;
    const layoutField = "/children/" + panels.indexOf(panel) + "/layout";
    /** @param {string} reason @param {string} [suffix] */
    const refuse = (reason, suffix = "") => {
      console.warn({ code: "PANEL_SIZES_INVALID", field: layoutField + suffix, reason });
      return undefined;
    };
    /** @type {unknown} */
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      return refuse("not_json");
    }
    if (!Array.isArray(value) || !value.length) return refuse("not_a_list");
    /** @type {Preset[]} */
    const presets = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (
        !item || typeof item !== "object" || !SIZE_ORDER.includes(item.size) ||
        presets.some((preset) => preset.size === item.size) ||
        !Number.isSafeInteger(item.width) || item.width <= 0 ||
        !Number.isSafeInteger(item.maxHeight) || item.maxHeight <= 0
      ) return refuse("invalid_preset", "/sizes/" + i);
      presets.push({ size: item.size, width: item.width, maxHeight: item.maxHeight });
    }
    const kind = panel.dataset.composeKind;
    if (kind === undefined || !KINDS.includes(kind)) return refuse("invalid_kind", "/kind");
    presets.sort((a, b) => SIZE_ORDER.indexOf(a.size) - SIZE_ORDER.indexOf(b.size));
    return { kind, presets };
  }

  /** Widths of width panels, and the distinct preset widths of size panels.
   * @type {Map<HTMLElement, number[]>} */
  const declared = new Map();
  /** Presets of size panels, in canonical size order.
   * @type {Map<HTMLElement, Preset[]>} */
  const presets = new Map();
  /** @type {Map<HTMLElement, {version: 1, kind: string, sizes: string[]}>} */
  const layouts = new Map();
  for (const panel of panels) {
    const read = readSizes(panel);
    if (read) {
      presets.set(panel, read.presets);
      layouts.set(panel, {
        version: 1,
        kind: read.kind,
        sizes: read.presets.map((preset) => preset.size),
      });
      declared.set(
        panel,
        [...new Set(read.presets.map((preset) => preset.width))].sort((a, b) => a - b),
      );
      continue;
    }
    const widths = (panel.dataset.composeWidths ?? "").trim().split(/\s+/)
      .filter((s) => /^\d+$/.test(s)).map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    if (widths.length) declared.set(panel, [...new Set(widths)].sort((a, b) => a - b));
  }
  if (!declared.size && panels.length < 2) return;
  container.setAttribute("data-compose-resizing-ready", "");
  const reflow = createReflow(container);
  const status = doc.createElement("span");
  status.setAttribute("role", "status");
  status.style.cssText =
    "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)";
  if (declared.size) container.append(status);
  /** Wanted width per panel; for a size panel, the width of its wanted preset. Insertion order
   * is the order of the first choice of each panel, and gives grown panels their priority. A
   * snapshot keeps that order in `choices`.
   * @type {Map<HTMLElement, number>} */
  const choices = new Map();
  /** Wanted size per size panel.
   * @type {Map<HTMLElement, string>} */
  const sizeChoices = new Map();
  /** @type {Map<HTMLElement, number>} */
  const naturalWidths = new Map();
  /** @typedef {{beside:HTMLElement, side:"left"|"right"|"below"}} Placement */
  /** @type {Map<HTMLElement, Placement>} */
  let placements = new Map();
  /** @type {Map<HTMLElement, Placement> | undefined} */
  let manualPreview;
  let lastSlots = panels.map(slot);
  /** @type {Map<HTMLElement, HTMLButtonElement>} */
  const handles = new Map();
  /** @type {(() => void) | undefined} */
  let cancelDrag;
  /** @type {(() => void) | undefined} */
  let projectDrag;
  let available = -1, viewport = -1, pending = 0;

  /**
   * The applied preset of a size panel: the largest preset up to the wanted size that fits.
   * @param {HTMLElement} panel
   */
  function fittingPreset(panel) {
    const wanted = sizeChoices.get(panel);
    const list = presets.get(panel);
    if (wanted === undefined || !list) return undefined;
    const limit = SIZE_ORDER.indexOf(wanted);
    return list.filter((preset) =>
      SIZE_ORDER.indexOf(preset.size) <= limit && preset.width <= available
    ).at(-1);
  }

  /** Return the chosen widths that fit now; a wider choice survives a temporary narrow viewport. */
  function fittingChoices() {
    /** @type {Map<HTMLElement, number>} */
    const fitting = new Map();
    for (const [panel, wanted] of choices) {
      if (presets.has(panel)) {
        const preset = fittingPreset(panel);
        if (preset) fitting.set(panel, preset.width);
        continue;
      }
      const widths = /** @type {number[]} */ (declared.get(panel));
      const width = widths.filter((n) => n <= available && n <= wanted).at(-1);
      if (width !== undefined) fitting.set(panel, width);
    }
    return fitting;
  }

  /** Write the applied size of each size panel, and announce a change once. */
  function syncSizes() {
    let changed = false;
    for (const panel of presets.keys()) {
      const size = fittingPreset(panel)?.size;
      if (panel.getAttribute("data-compose-size") === (size ?? null)) continue;
      if (size === undefined) panel.removeAttribute("data-compose-size");
      else panel.setAttribute("data-compose-size", size);
      changed = true;
    }
    if (changed) container.dispatchEvent(new browser.Event("compose-panel-size-change"));
  }

  /** @param {HTMLElement} panel */
  function slot(panel) {
    return panel.dataset.area ?? panel.style.order;
  }

  // Swapping a viewer supersedes its previous manual drop. During a swap
  // preview keep the previous placement so canceling restores it.
  function placementsAfterSwap() {
    const result = new Map(placements);
    panels.forEach((panel, i) => {
      if (slot(panel) !== lastSlots[i]) result.delete(panel);
    });
    return result;
  }

  function place() {
    reflow.layout(fittingChoices(), undefined, manualPreview ?? placementsAfterSwap());
    syncSizes();
  }

  /** @param {HTMLElement} panel @param {number[]} options */
  function autoStopFor(panel, options) {
    /** @type {number | undefined} */
    let candidate;
    if (typeof reflow.measureWidth === "function") {
      const without = fittingChoices();
      without.delete(panel);
      candidate = reflow.measureWidth(panel, without, manualPreview ?? placementsAfterSwap());
    }
    if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) {
      candidate = naturalWidths.get(panel);
    }
    if (
      candidate === undefined || !Number.isFinite(candidate) || candidate <= 0 ||
      candidate > available
    ) {
      return undefined;
    }
    if (options.some((n) => Math.abs(n - candidate) < 16)) return undefined;
    return candidate;
  }

  /** @param {HTMLElement} panel @param {number} width */
  function commitWidth(panel, width) {
    choices.set(panel, width);
    place();
    container.dispatchEvent(new browser.Event("compose-panel-layout-committed"));
    status.textContent = (panel.dataset.panelLabel || "Viewer") + " width " + width + " pixels.";
  }

  /** @param {HTMLElement} panel @param {Preset} preset */
  function commitSize(panel, preset) {
    sizeChoices.set(panel, preset.size);
    choices.set(panel, preset.width);
    place();
    container.dispatchEvent(new browser.Event("compose-panel-layout-committed"));
    status.textContent = (panel.dataset.panelLabel || "Viewer") + " size " + preset.size + ", " +
      preset.width + " pixels wide.";
  }

  /**
   * Presets that fit the board now, and the one the panel shows: its applied preset, or without a
   * choice the first preset at the current width.
   * @param {HTMLElement} panel
   */
  function sizeStops(panel) {
    const options = /** @type {Preset[]} */ (presets.get(panel)).filter((preset) =>
      preset.width <= available
    );
    const current = panel.getBoundingClientRect().width;
    const applied = fittingPreset(panel);
    const anchor = sizeChoices.has(panel)
      ? applied
      : options.find((preset) => Math.abs(preset.width - current) < 0.5);
    return { options, current, anchor, applied };
  }

  /** @param {KeyboardEvent} event @param {HTMLElement} panel */
  function keyboardSize(event, panel) {
    if (cancelDrag) return;
    const { options, current, anchor } = sizeStops(panel);
    const index = anchor ? options.indexOf(anchor) : -1;
    let next;
    switch (event.key) {
      case "ArrowLeft":
        next = index >= 0
          ? options[index - 1]
          : options.filter((preset) => preset.width < current - 0.5).at(-1);
        break;
      case "ArrowRight":
        next = index >= 0
          ? options[index + 1]
          : options.find((preset) => preset.width > current + 0.5);
        break;
      case "Home":
        next = options[0];
        break;
      case "End":
        next = options.at(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next === undefined || next === anchor) return;
    commitSize(panel, next);
    schedule();
  }

  /** @param {HTMLElement} panel */
  function clearWidth(panel) {
    choices.delete(panel);
    place();
    container.dispatchEvent(new browser.Event("compose-panel-layout-committed"));
    status.textContent = (panel.dataset.panelLabel || "Viewer") + " width auto.";
  }

  /** @param {KeyboardEvent} event @param {HTMLElement} panel @param {number[]} widths */
  function keyboard(event, panel, widths) {
    if (presets.has(panel)) return keyboardSize(event, panel);
    if (cancelDrag) return;
    const options = widths.filter((n) => n <= available);
    const current = panel.getBoundingClientRect().width;
    const auto = choices.has(panel) ? autoStopFor(panel, options) : undefined;
    const stops = auto === undefined ? options : [...options, auto].sort((a, b) => a - b);
    let next;
    switch (event.key) {
      case "ArrowLeft":
        next = stops.filter((n) => n < current - 0.5).at(-1);
        break;
      case "ArrowRight":
        next = stops.find((n) => n > current + 0.5);
        break;
      case "Home":
        next = stops[0];
        break;
      case "End":
        next = stops.at(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next === undefined || Math.abs(next - current) < 0.5) return;
    if (auto !== undefined && Math.abs(next - auto) < 0.5) clearWidth(panel);
    else commitWidth(panel, next);
    schedule();
  }

  /**
   * @param {PointerEvent} event @param {HTMLElement} panel
   * @param {HTMLButtonElement} handle @param {number[]} widths
   */
  function start(event, panel, handle, widths) {
    if (container.hasAttribute("data-compose-dragging") || !event.isPrimary || event.button !== 0) {
      return;
    }
    const sized = presets.has(panel);
    const bounds = panel.getBoundingClientRect();
    const initial = bounds.width;
    /** @typedef {{width: number, x: number, y: number, preset?: Preset, auto?: boolean}} Stop */
    // The authored (possibly fluid) width, or the shown preset, is the neutral or return stop.
    /** @type {Stop} */
    const neutral = { width: initial, x: 0, y: 0 };
    /** @type {Stop[]} */
    const others = [];
    if (sized) {
      // A preset stop sits at its width and, vertically, at its maximum height relative to the
      // shown preset. Pointer height only counts for size panels.
      const { options, anchor } = sizeStops(panel);
      const base = anchor?.maxHeight ?? Math.min(...options.map((preset) => preset.maxHeight));
      for (const preset of options) {
        if (preset === anchor) continue;
        others.push({
          width: preset.width,
          x: preset.width - initial,
          y: preset.maxHeight - base,
          preset,
        });
      }
    } else {
      const options = widths.filter((n) => n <= available);
      const autoStop = choices.has(panel) ? autoStopFor(panel, options) : undefined;
      for (const width of options) {
        if (Math.abs(width - initial) > 0.5) others.push({ width, x: width - initial, y: 0 });
      }
      if (autoStop !== undefined && Math.abs(autoStop - initial) > 0.5) {
        others.push({ width: autoStop, x: autoStop - initial, y: 0, auto: true });
      }
    }
    if (!others.length) return;
    const stops = [neutral, ...others].sort((a, b) => a.width - b.width || a.y - b.y);
    /** @type {Map<Stop, [number, number]>} */
    const planar = new Map(stops.map((stop) => [stop, [stop.x, sized ? stop.y : 0]]));
    const bigger = stops.slice(stops.indexOf(neutral) + 1);
    /** @type {Map<Stop, [number, number]>} */
    const down = new Map([neutral, ...bigger].map((stop, i) => [stop, [0, i * 40]]));
    // At the physical edge the pointer cannot reach the next horizontal midpoint.
    // Pulling down there steps through wider presets without changing height.
    const firstGap = bigger.length ? bigger[0].width - initial : NaN;
    const edgeFallback = viewport - bounds.right <= 28 &&
      viewport - event.clientX < firstGap / 2 + Math.min(6, firstGap / 8);
    event.preventDefault();
    const skeleton = doc.createElement("div");
    skeleton.dataset.composeDropPreview = "";
    skeleton.dataset.composeResizePreview = "";
    skeleton.setAttribute("aria-hidden", "true");
    skeleton.inert = true;
    const drag = new AbortController();
    let preview = neutral;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    container.setAttribute("data-compose-dragging", "");
    panel.setAttribute("data-compose-resizing", "");

    /** @param {boolean} commit */
    function finish(commit) {
      drag.abort();
      cancelDrag = undefined;
      projectDrag = undefined;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      container.removeAttribute("data-compose-dragging");
      panel.removeAttribute("data-compose-resizing");
      if (preview !== neutral) {
        if (!commit) place();
        else if (preview.preset) commitSize(panel, preview.preset);
        else if (preview.auto) clearWidth(panel);
        else commitWidth(panel, preview.width);
      }
      schedule();
    }
    cancelDrag = () => finish(false);
    projectDrag = () => {
      // A new row can introduce a vertical scrollbar. Keep the gesture alive
      // and project the same preset into the board's available width.
      if (preview.width > available) preview = neutral;
      const fitting = fittingChoices();
      if (preview === neutral) reflow.layout(fitting, undefined, placements);
      else {
        if (preview.auto) fitting.delete(panel);
        else fitting.set(panel, preview.width);
        reflow.layout(fitting, { panel, skeleton }, placements);
        if (preview.preset) {
          // The skeleton shows the preset: its width and its maximum height.
          skeleton.dataset.composePreviewSize = preview.preset.size;
          skeleton.style.height = preview.preset.maxHeight + "px";
        }
      }
      syncSizes();
    };
    browser.addEventListener("blur", cancelDrag, { signal: drag.signal });
    handle.addEventListener("keydown", (key) => {
      if (key.key === "Escape") {
        key.preventDefault();
        finish(false);
      }
    }, { signal: drag.signal });
    handle.addEventListener("pointermove", (move) => {
      if (move.pointerId !== event.pointerId) return;
      const dx = move.clientX - event.clientX;
      const dy = move.clientY - event.clientY;
      const pullDown = edgeFallback && dy > Math.abs(dx);
      const positions = pullDown ? down : planar;
      /** @type {[number, number]} */
      const vector = pullDown ? [0, dy] : [dx, sized ? dy : 0];
      const gap = (/** @type {[number, number]} */ [x, y]) =>
        Math.hypot(vector[0] - x, vector[1] - y);
      let next = neutral;
      if (Math.hypot(vector[0], vector[1]) >= 5) {
        /** @type {[number, number]} */
        let nearest = [0, 0];
        for (const [stop, offset] of positions) {
          if (stop !== neutral && stop.width > available) continue;
          if (gap(offset) < gap(nearest)) {
            next = stop;
            nearest = offset;
          }
        }
        // A small band around the midpoint prevents jitter from moving neighbors.
        const previous = positions.get(preview) ?? [0, 0];
        const hysteresis = Math.min(
          6,
          Math.hypot(nearest[0] - previous[0], nearest[1] - previous[1]) / 8,
        );
        if (gap(previous) - gap(nearest) < 2 * hysteresis) return;
      }
      if (next === preview) return;
      preview = next;
      projectDrag?.();
    }, { signal: drag.signal });
    for (
      const type of /** @type {const} */ (["pointerup", "pointercancel", "lostpointercapture"])
    ) {
      handle.addEventListener(type, (end) => {
        if (end.pointerId === event.pointerId) finish(type === "pointerup");
      }, { signal: drag.signal });
    }
  }

  function refresh() {
    pending = 0;
    const style = browser.getComputedStyle(container);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const room = container.clientWidth - padding;
    if (room !== available || viewport !== browser.innerWidth) {
      available = room;
      viewport = browser.innerWidth;
      if (projectDrag) projectDrag();
      else place();
    }
    if (!choices.size && !placements.size && !cancelDrag) {
      for (const panel of panels) {
        const width = panel.getBoundingClientRect().width;
        if (width > 0 && Number.isFinite(width)) naturalWidths.set(panel, width);
      }
    }
    for (const [panel, widths] of declared) {
      const bounds = panel.getBoundingClientRect();
      const current = bounds.width;
      let handle = handles.get(panel);
      const atEdge = viewport - bounds.right <= 28;
      const edgeHint = " At the screen edge, pull down to choose a wider size.";
      let description;
      let useful;
      const list = presets.get(panel);
      if (list) {
        // Only presets are stops, and a single-size layout has nothing to choose.
        const { options, anchor } = sizeStops(panel);
        useful = list.length > 1 && options.some((preset) => preset !== anchor);
        description = (sizeChoices.has(panel) && anchor
          ? "Current size " + anchor.size + ", width " + Math.round(current) + " pixels."
          : "Current width " + Math.round(current) + " pixels, no size chosen.") +
          " Available sizes: " +
          options.map((preset) =>
            preset.size + " " + preset.width + " by " + preset.maxHeight
          )
            .join(", ") +
          " pixels. Use Left or Right to choose." +
          (atEdge && options.some((preset) => preset.width > current) ? edgeHint : "");
      } else {
        const options = widths.filter((n) => n <= available);
        const canReturnAuto = choices.has(panel) && autoStopFor(panel, options) !== undefined;
        useful = canReturnAuto || options.some((n) => Math.abs(n - current) > 0.5);
        description = "Current width " + Math.round(current) +
          " pixels. Available widths: " + options.join(", ") +
          " pixels. Use Left or Right to choose." +
          (atEdge && options.some((width) => width > current) ? edgeHint : "");
      }
      if (!panel.hasAttribute("data-compose-resizing") && !useful) {
        handle?.remove();
        handles.delete(panel);
        continue;
      }
      if (!handle) {
        handle = doc.createElement("button");
        handle.type = "button";
        handle.dataset.composeResize = "";
        handle.dataset.composeCorner = "right";
        handle.setAttribute(
          "aria-label",
          "Resize " + (panel.dataset.panelLabel || "viewer") + " from bottom right",
        );
        handle.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight Home End");
        const grip = handle;
        grip.addEventListener("keydown", (e) => keyboard(e, panel, widths), { signal });
        grip.addEventListener("pointerdown", (e) => start(e, panel, grip, widths), { signal });
        panel.append(grip);
        handles.set(panel, grip);
      }
      handle.setAttribute("aria-description", description);
    }
  }

  function schedule() {
    if (!pending && !signal?.aborted) pending = browser.requestAnimationFrame(refresh);
  }

  const observer = new browser.ResizeObserver(schedule);
  observer.observe(container);
  for (const panel of declared.keys()) observer.observe(panel);
  browser.addEventListener("resize", schedule, { signal });
  container.addEventListener("compose-layout-preview", () => {
    place();
    schedule();
  }, { signal });
  // Entering intrinsic layout drops the row floors of committed placements.
  container.addEventListener("compose-layout-intrinsic", () => {
    if (projectDrag) projectDrag();
    else place();
    schedule();
  }, { signal });
  container.addEventListener("compose-layout-change", () => {
    placements = placementsAfterSwap();
    manualPreview = undefined;
    lastSlots = panels.map(slot);
    place();
    schedule();
  }, { signal });
  container.addEventListener("compose-panel-place", (event) => {
    const d =
      /** @type {CustomEvent<{phase:string, panel:HTMLElement, beside:HTMLElement, side:Placement["side"], placed:boolean}>} */ (event)
        .detail;
    if (!d) return;
    d.placed = false;
    manualPreview = undefined;
    if (d.phase === "cancel") {
      place();
      schedule();
      return;
    }
    if (
      (d.phase !== "preview" && d.phase !== "commit") || !panels.includes(d.panel) ||
      !panels.includes(d.beside) || d.panel === d.beside ||
      (d.side !== "left" && d.side !== "right" && d.side !== "below")
    ) {
      place();
      return;
    }
    const proposed = new Map(placements);
    proposed.delete(d.panel);
    // A new anchor cannot remain a dependent of the moved viewer. Reverse
    // that old relation only if the new drop is successfully committed.
    let anchor = d.beside;
    while (proposed.has(anchor)) {
      const next = /** @type {Placement} */ (proposed.get(anchor)).beside;
      if (next === d.panel) {
        proposed.delete(d.beside);
        break;
      }
      anchor = next;
    }
    proposed.set(d.panel, { beside: d.beside, side: d.side });
    d.placed = reflow.layout(fittingChoices(), undefined, proposed);
    if (!d.placed) place();
    else if (d.phase === "commit") placements = proposed;
    else manualPreview = proposed;
    schedule();
  }, { signal });

  // Expose committed preferences to the owning board without touching viewer results or iframes.
  // Symbol.for also connects hosts that embed these controls as standalone JavaScript.
  const slotState = Symbol.for("@mcpview/compose/panel-layout-controls/v1");
  // `read` returns the requested widths and sizes, not the applied ones, in the order they were
  // chosen. `layout` and `widths` give the declarations `validatePanelLayoutRestore` checks a
  // snapshot against.
  Reflect.set(container, slotState, {
    read: () => ({
      choices: Array.from(
        choices,
        ([p, width]) =>
          presets.has(p)
            ? { panel: p.dataset.composePanelId, size: sizeChoices.get(p) }
            : { panel: p.dataset.composePanelId, width },
      ),
      placements: Array.from(placements, ([p, { beside, side }]) => ({
        panel: p.dataset.composePanelId,
        beside: beside.dataset.composePanelId,
        side,
      })),
    }),
    layout: (/** @type {HTMLElement} */ panel) => {
      const layout = layouts.get(panel);
      return layout && { version: 1, kind: layout.kind, sizes: [...layout.sizes] };
    },
    widths: (/** @type {HTMLElement} */ panel) => {
      const widths = presets.has(panel) ? undefined : declared.get(panel);
      return widths && [...widths];
    },
    // `wanted` lists `{ width }` or `{ size }` per panel, in the order of the snapshot.
    restore: (
      /** @type {Array<[HTMLElement, {width: number} | {size: string}]>} */ wanted,
      /** @type {Array<[HTMLElement, Placement]>} */ positions,
    ) => {
      choices.clear();
      sizeChoices.clear();
      for (const [panel, choice] of wanted) {
        if ("size" in choice) {
          const preset = presets.get(panel)?.find((item) => item.size === choice.size);
          if (!preset) continue;
          sizeChoices.set(panel, choice.size);
          choices.set(panel, preset.width);
        } else if (!presets.has(panel)) {
          choices.set(panel, choice.width);
        }
      }
      placements = new Map(positions);
      lastSlots = panels.map(slot);
      manualPreview = undefined;
      place();
      schedule();
    },
  });
  signal?.addEventListener("abort", () => {
    Reflect.deleteProperty(container, slotState);
    cancelDrag?.();
    observer.disconnect();
    browser.cancelAnimationFrame(pending);
    reflow.reset();
    // The applied sizes leave with the controls.
    sizeChoices.clear();
    syncSizes();
    for (const handle of handles.values()) handle.remove();
    status.remove();
    container.removeAttribute("data-compose-resizing-ready");
  }, { once: true });
  refresh();
}
