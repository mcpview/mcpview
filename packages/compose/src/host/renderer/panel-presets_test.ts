/// <reference lib="dom" />

/** Resize controls of panels that declare widget presets (`data-compose-sizes`). */

import { assertEquals } from "@std/assert";
import { parseHTML } from "npm:linkedom@0.18.12";
import {
  defineWidgetLayout,
  WIDGET_KINDS,
  WIDGET_SIZE_CONTEXT_KEY,
  WIDGET_SIZES,
} from "@mcpview/contracts";
import { buildCompositeUi } from "../../core/composer/composer.ts";
import { renderComposite, resolveRendererSlots } from "./html-generator.ts";
import { generateEventBusScript } from "./js/event-bus.ts";
import { createPanelReflow } from "./panel-reflow.js";
import { installPanelResizing } from "./panel-resizing.js";
import { capturePanelLayout, restorePanelLayout } from "./panel-snapshot.js";

const CHART = [
  { size: "small", width: 380, maxHeight: 330 },
  { size: "medium", width: 640, maxHeight: 330 },
  { size: "large", width: 960, maxHeight: 500 },
];
const STAT = [
  { size: "small", width: 380, maxHeight: 160 },
  { size: "medium", width: 640, maxHeight: 160 },
  { size: "large", width: 640, maxHeight: 330 },
];

interface PanelSpec {
  id: string;
  kind?: string;
  /** Presets, or a raw attribute value. */
  sizes?: unknown;
  widths?: string;
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

/** A board whose layout planner records the widths it is asked to apply. */
function presetBoard(specs: PanelSpec[], natural = 500) {
  const markup = specs.map((spec) => {
    const sizes = spec.sizes === undefined
      ? ""
      : ` data-compose-sizes="${
        escape(typeof spec.sizes === "string" ? spec.sizes : JSON.stringify(spec.sizes))
      }"`;
    const kind = spec.kind === undefined ? "" : ` data-compose-kind="${spec.kind}"`;
    const widths = spec.widths === undefined ? "" : ` data-compose-widths="${spec.widths}"`;
    const label = spec.id[0].toUpperCase() + spec.id.slice(1);
    return `<section data-compose-panel data-compose-panel-id="${spec.id}" data-panel-label="${label}"${sizes}${kind}${widths}><iframe></iframe></section>`;
  }).join("");
  const { document, Event } = parseHTML(`<main>${markup}</main>`);
  const root = document.querySelector("main")!;
  const panels = Array.from(root.querySelectorAll<HTMLElement>("section"));
  const browserEvents = document.createElement("span");
  let available = 1100;
  let frame: FrameRequestCallback | undefined;
  Object.defineProperty(root, "clientWidth", { get: () => available });
  Object.defineProperty(document, "defaultView", {
    value: {
      Event,
      innerWidth: 1100,
      addEventListener: browserEvents.addEventListener.bind(browserEvents),
      getComputedStyle: () => ({ display: "grid", paddingLeft: "0", paddingRight: "0" }),
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (fn: FrameRequestCallback) => {
        frame = fn;
        return 1;
      },
      cancelAnimationFrame: () => {
        frame = undefined;
      },
    },
  });
  const widths = new Map<HTMLElement, number>();
  const calls: number[][] = [];
  let skeleton: HTMLElement | undefined;
  function reset() {
    skeleton?.remove();
    skeleton = undefined;
    widths.clear();
  }
  const planner = () => ({
    layout(
      choices: ReadonlyMap<HTMLElement, number>,
      preview?: { panel: HTMLElement; skeleton: HTMLElement },
    ) {
      const frozen = preview ? (widths.get(preview.panel) ?? natural) : 0;
      reset();
      for (const [node, width] of choices) widths.set(node, width);
      calls.push([...choices.values()]);
      if (preview) {
        widths.set(preview.panel, frozen);
        skeleton = preview.skeleton;
        skeleton.style.width = choices.get(preview.panel) + "px";
        root.append(skeleton);
      }
      return true;
    },
    reset,
  });
  for (const panel of panels) {
    panel.getBoundingClientRect = () =>
      ({ width: widths.get(panel) ?? natural, height: 160, right: 600 }) as DOMRect;
  }
  const events: string[] = [];
  for (const type of ["compose-panel-size-change", "compose-panel-layout-committed"]) {
    root.addEventListener(type, () => events.push(type));
  }
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  const ctrl = new AbortController();
  try {
    installPanelResizing(root, ctrl.signal, planner);
  } finally {
    console.warn = warn;
  }
  const byId = (id: string) => panels.find((panel) => panel.dataset.composePanelId === id)!;
  const grip = (id: string) =>
    byId(id).querySelector<HTMLButtonElement>('[data-compose-corner="right"]');
  function fire(el: EventTarget, type: string, props: object = {}) {
    el.dispatchEvent(Object.assign(new Event(type), props));
  }
  const key = (id: string, name: string) => fire(grip(id)!, "keydown", { key: name });
  const pointer = (id: string, type: string, x: number, y = 100) => {
    const handle = grip(id)!;
    handle.focus = () => {};
    handle.setPointerCapture = () => {};
    handle.hasPointerCapture = () => false;
    fire(handle, type, { isPrimary: true, button: 0, pointerId: 3, clientX: x, clientY: y });
  };
  const resize = (room: number) => {
    available = room;
    fire(browserEvents, "resize");
    frame?.(0);
  };
  const controls = () =>
    Reflect.get(root, Symbol.for("@mcpview/compose/panel-layout-controls/v1")) as {
      read(): {
        choices: ({ panel: string; width: number } | { panel: string; size: string })[];
        placements: unknown[];
      };
      layout(panel: HTMLElement): unknown;
    };
  const size = (id: string) => byId(id).getAttribute("data-compose-size");
  const preview = () => root.querySelector<HTMLElement>("[data-compose-resize-preview]");
  return {
    root,
    byId,
    grip,
    key,
    pointer,
    resize,
    calls,
    widths,
    events,
    warnings,
    controls,
    size,
    preview,
    ctrl,
    status: () => root.querySelector('[role="status"]')?.textContent,
  };
}

Deno.test("keyboard stops are exactly the layout presets, with no automatic width", () => {
  const b = presetBoard([{ id: "chart", kind: "chart", sizes: CHART }]);
  const committed: (string | null)[] = [];
  const press = (name: string) => {
    b.key("chart", name);
    committed.push(b.size("chart"));
  };
  press("ArrowRight"); // 500 px fluid -> first preset wider than the viewer.
  assertEquals(b.calls.at(-1), [640]);
  press("ArrowRight");
  assertEquals(b.calls.at(-1), [960]);
  press("ArrowRight"); // Already at the last preset.
  press("ArrowLeft");
  press("ArrowLeft");
  press("ArrowLeft"); // Already at the first preset.
  press("End");
  press("Home");
  assertEquals(committed, [
    "medium",
    "large",
    "large",
    "medium",
    "small",
    "small",
    "large",
    "small",
  ]);
  // Every committed width is a preset width; the fluid 500 px never comes back.
  const presetWidths = new Set(CHART.map((preset) => preset.width));
  assertEquals(b.calls.flat().every((width) => presetWidths.has(width)), true);
  assertEquals(b.controls().read(), {
    choices: [{ panel: "chart", size: "small" }],
    placements: [],
  });
  b.ctrl.abort();
});

Deno.test("pointer previews land only on presets", () => {
  const b = presetBoard([{ id: "chart", kind: "chart", sizes: CHART }]);
  const seen = new Set<string>();
  b.pointer("chart", "pointerdown", 100);
  for (let x = 100; x >= -300; x -= 7) {
    b.pointer("chart", "pointermove", x);
    if (b.preview()) seen.add(b.preview()!.style.width);
  }
  for (let x = -300; x <= 700; x += 7) {
    // Pulling down as well reaches the taller large preset.
    b.pointer("chart", "pointermove", x, 100 + Math.max(0, x - 100) / 2);
    if (b.preview()) seen.add(b.preview()!.style.width);
  }
  assertEquals([...seen].sort(), ["380px", "640px", "960px"]);
  assertEquals(b.preview()?.dataset.composePreviewSize, "large");
  // The skeleton shows the preset: its width and its maximum height.
  assertEquals(b.preview()?.style.height, "500px");
  b.pointer("chart", "pointerup", 700, 400);
  assertEquals(b.size("chart"), "large");
  assertEquals(b.calls.at(-1), [960]);
  b.ctrl.abort();
});

Deno.test("stat medium to large keeps 640 px and changes only the size", () => {
  const b = presetBoard([{ id: "stat", kind: "stat", sizes: STAT }]);
  b.key("stat", "ArrowRight");
  assertEquals(b.size("stat"), "medium");
  assertEquals(b.calls.at(-1), [640]);
  b.events.length = 0;
  b.key("stat", "ArrowRight");
  assertEquals(b.size("stat"), "large");
  assertEquals(b.calls.at(-1), [640]);
  assertEquals(b.events, ["compose-panel-size-change", "compose-panel-layout-committed"]);
  assertEquals(b.status(), "Stat size large, 640 pixels wide.");
  assertEquals(b.controls().read().choices, [{ panel: "stat", size: "large" }]);
  b.key("stat", "ArrowLeft");
  assertEquals(b.size("stat"), "medium");
  assertEquals(b.calls.at(-1), [640]);
  b.ctrl.abort();
});

Deno.test("pulling the corner down switches stat medium to large at the same width", () => {
  const b = presetBoard([{ id: "stat", kind: "stat", sizes: STAT }], 640);
  b.key("stat", "ArrowLeft");
  b.key("stat", "ArrowRight");
  assertEquals(b.size("stat"), "medium");
  b.pointer("stat", "pointerdown", 600, 100);
  b.pointer("stat", "pointermove", 600, 160); // Short of the midpoint between 160 and 330.
  assertEquals(b.preview(), null);
  b.pointer("stat", "pointermove", 600, 300);
  assertEquals(b.preview()?.style.width, "640px");
  assertEquals(b.preview()?.style.height, "330px");
  assertEquals(b.preview()?.dataset.composePreviewSize, "large");
  b.pointer("stat", "pointerup", 600, 300);
  assertEquals(b.size("stat"), "large");
  // Pushing back up returns to medium.
  b.pointer("stat", "pointerdown", 600, 300);
  b.pointer("stat", "pointermove", 600, 120);
  assertEquals(b.preview()?.dataset.composePreviewSize, "medium");
  b.pointer("stat", "pointerup", 600, 120);
  assertEquals(b.size("stat"), "medium");
  b.ctrl.abort();
});

Deno.test("a single-size layout has no resize handle, unlike a single declared width", () => {
  const b = presetBoard([
    { id: "chart", kind: "chart", sizes: [CHART[1]] },
    { id: "legacy", widths: "640" },
  ]);
  assertEquals(b.grip("chart"), null);
  assertEquals(b.grip("legacy") !== null, true);
  assertEquals(b.size("chart"), null);
  b.ctrl.abort();
});

Deno.test("a narrow board applies a smaller preset and keeps the chosen size", () => {
  const b = presetBoard([{ id: "chart", kind: "chart", sizes: CHART }]);
  b.key("chart", "End");
  assertEquals(b.size("chart"), "large");
  b.events.length = 0;
  b.resize(700);
  assertEquals(b.size("chart"), "medium");
  assertEquals(b.calls.at(-1), [640]);
  assertEquals(b.events, ["compose-panel-size-change"]);
  b.resize(300);
  assertEquals(b.size("chart"), null);
  b.resize(1100);
  assertEquals(b.size("chart"), "large");
  assertEquals(b.calls.at(-1), [960]);
  // The snapshot keeps the requested size, not the applied one.
  b.resize(700);
  assertEquals(b.controls().read().choices, [{ panel: "chart", size: "large" }]);
  b.ctrl.abort();
});

Deno.test("the handle describes the presets to assistive technology", () => {
  const b = presetBoard([{ id: "stat", kind: "stat", sizes: STAT }]);
  assertEquals(
    b.grip("stat")!.getAttribute("aria-description"),
    "Current width 500 pixels, no size chosen. Available sizes: small 380 by 160, " +
      "medium 640 by 160, large 640 by 330 pixels. Use Left or Right to choose.",
  );
  b.ctrl.abort();
});

Deno.test("the controls expose the layout read from the panel", () => {
  const b = presetBoard([
    { id: "stat", kind: "stat", sizes: [STAT[2], STAT[0]] },
    { id: "legacy", widths: "380 640" },
  ]);
  assertEquals(b.controls().layout(b.byId("stat")), {
    version: 1,
    kind: "stat",
    sizes: ["small", "large"],
  });
  assertEquals(b.controls().layout(b.byId("legacy")), undefined);
  b.ctrl.abort();
});

Deno.test("invalid preset attributes fall back to the declared widths with a coded warning", () => {
  // `field` points to the layout of the panel in `descriptor.children`, by document order.
  const cases: [PanelSpec, Record<string, unknown>][] = [
    [{ id: "a", kind: "chart", sizes: "{oops", widths: "380 640" }, {
      field: "/children/1/layout",
      reason: "not_json",
    }],
    [{ id: "a", kind: "chart", sizes: [], widths: "380 640" }, {
      field: "/children/1/layout",
      reason: "not_a_list",
    }],
    [
      { id: "a", kind: "chart", sizes: [CHART[0], { ...CHART[1], width: 0 }], widths: "380 640" },
      { field: "/children/1/layout/sizes/1", reason: "invalid_preset" },
    ],
    [
      { id: "a", kind: "chart", sizes: [CHART[0], CHART[0]], widths: "380 640" },
      { field: "/children/1/layout/sizes/1", reason: "invalid_preset" },
    ],
    [{ id: "a", sizes: CHART, widths: "380 640" }, {
      field: "/children/1/layout/kind",
      reason: "invalid_kind",
    }],
    [{ id: "a", kind: "gauge", sizes: CHART, widths: "380 640" }, {
      field: "/children/1/layout/kind",
      reason: "invalid_kind",
    }],
  ];
  for (const [spec, facts] of cases) {
    const b = presetBoard([{ id: "first", widths: "380" }, spec]);
    assertEquals(b.warnings, [[{ code: "PANEL_SIZES_INVALID", ...facts }]]);
    assertEquals(b.controls().layout(b.byId("a")), undefined);
    b.key("a", "ArrowRight");
    assertEquals(b.calls.at(-1), [640]);
    assertEquals(b.controls().read().choices, [{ panel: "a", width: 640 }]);
    assertEquals(b.size("a"), null);
    b.ctrl.abort();
  }
});

Deno.test("every widget kind and size of @mcpview/contracts is accepted, and only those", () => {
  // The controls embed their own copies of the kinds and sizes: they must not drift.
  const source = String(installPanelResizing);
  const list = (name: string) =>
    JSON.parse(source.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`))![1]);
  assertEquals(list("KINDS"), [...WIDGET_KINDS]);
  assertEquals(list("SIZE_ORDER"), [...WIDGET_SIZES]);
  for (const kind of WIDGET_KINDS) {
    const b = presetBoard([{ id: "w", kind, sizes: CHART }]);
    assertEquals([b.warnings, b.controls().layout(b.byId("w"))], [[], {
      version: 1,
      kind,
      sizes: [...WIDGET_SIZES],
    }]);
    b.ctrl.abort();
  }
});

Deno.test("width panels and preset panels share one board", () => {
  const b = presetBoard([
    { id: "legacy", widths: "380 580 820" },
    { id: "chart", kind: "chart", sizes: CHART },
  ]);
  b.key("legacy", "ArrowRight");
  b.key("chart", "ArrowLeft");
  assertEquals(b.calls.at(-1), [580, 380]);
  assertEquals(b.controls().read(), {
    choices: [{ panel: "legacy", width: 580 }, { panel: "chart", size: "small" }],
    placements: [],
  });
  assertEquals(b.size("legacy"), null);
  b.ctrl.abort();
});

Deno.test("removing the controls removes the applied sizes", () => {
  const b = presetBoard([{ id: "chart", kind: "chart", sizes: CHART }]);
  b.key("chart", "ArrowRight");
  assertEquals(b.size("chart"), "medium");
  b.events.length = 0;
  b.ctrl.abort();
  assertEquals(b.size("chart"), null);
  assertEquals(b.events, ["compose-panel-size-change"]);
});

// --- Snapshot v2: capture and restore on preset panels ---

const MIXED: PanelSpec[] = [
  { id: "stat", kind: "stat", sizes: STAT },
  { id: "chart", kind: "chart", sizes: CHART },
  { id: "legacy", widths: "380 580 820" },
];

Deno.test("capture and restore round-trip sizes and widths in a v2 snapshot", () => {
  const previous = presetBoard(MIXED);
  previous.key("stat", "End");
  previous.key("chart", "Home");
  previous.key("legacy", "ArrowRight");
  const snapshot = capturePanelLayout(previous.root);
  assertEquals(snapshot, {
    version: 2,
    order: ["stat", "chart", "legacy"],
    choices: [
      { panel: "stat", size: "large" },
      { panel: "chart", size: "small" },
      { panel: "legacy", width: 580 },
    ],
    placements: [],
  });
  const fresh = presetBoard(MIXED);
  assertEquals(restorePanelLayout(fresh.root, JSON.parse(JSON.stringify(snapshot))), true);
  assertEquals([fresh.size("stat"), fresh.size("chart"), fresh.size("legacy")], [
    "large",
    "small",
    null,
  ]);
  // The planner gets the choices in the order they were made.
  assertEquals(fresh.calls.at(-1), [640, 380, 580]);
  assertEquals(capturePanelLayout(fresh.root), snapshot);
  previous.ctrl.abort();
  fresh.ctrl.abort();
});

Deno.test("a v1 snapshot restores on preset panels with sizes derived from its widths", () => {
  const fresh = presetBoard(MIXED);
  const restored = restorePanelLayout(fresh.root, {
    version: 1,
    order: ["stat", "chart", "legacy"],
    widths: [
      { panel: "stat", width: 640 },
      { panel: "chart", width: 960 },
      { panel: "legacy", width: 820 },
    ],
    placements: [],
  });
  assertEquals(restored, true);
  assertEquals([fresh.size("stat"), fresh.size("chart")], ["medium", "large"]);
  assertEquals(capturePanelLayout(fresh.root), {
    version: 2,
    order: ["stat", "chart", "legacy"],
    choices: [
      { panel: "stat", size: "medium" },
      { panel: "chart", size: "large" },
      { panel: "legacy", width: 820 },
    ],
    placements: [],
  });
  fresh.ctrl.abort();
});

Deno.test("restore refuses a size the current layout no longer declares", () => {
  const fresh = presetBoard([
    { id: "stat", kind: "stat", sizes: STAT },
    { id: "chart", kind: "chart", sizes: CHART.slice(0, 2) },
  ]);
  fresh.key("chart", "ArrowRight");
  const before = capturePanelLayout(fresh.root);
  const refused = restorePanelLayout(fresh.root, {
    version: 2,
    order: ["stat", "chart"],
    choices: [{ panel: "chart", size: "large" }],
    placements: [],
  });
  assertEquals(refused, false);
  assertEquals(fresh.size("chart"), "medium");
  assertEquals(capturePanelLayout(fresh.root), before);
  // A version this Compose does not read is refused the same way.
  assertEquals(restorePanelLayout(fresh.root, { ...before, version: 3 }), false);
  fresh.ctrl.abort();
});

// --- Choice order: the priority of grown panels survives capture and restore ---

/**
 * Named areas `"cad cut cost" "cad print print"` with 400 px columns and the real reflow. `cut`
 * declares widths; `cost` declares chart presets unless `sized` is false.
 */
function areaBoard(sized = true) {
  const chart = escape(JSON.stringify(CHART));
  const extra: Record<string, string> = {
    cad: "",
    print: "",
    cut: ' data-compose-widths="380 640 960"',
    cost: ` data-compose-widths="380 640 960"${
      sized ? ` data-compose-kind="chart" data-compose-sizes="${chart}"` : ""
    }`,
  };
  const markup = ["cad", "cut", "cost", "print"].map((name) =>
    `<section data-compose-panel data-compose-panel-id="${name}" data-panel-label="${name}" data-area="${name}"${
      extra[name]
    }><iframe></iframe></section>`
  ).join("");
  const { document, Event } = parseHTML(`<main>${markup}</main>`);
  const root = document.querySelector("main")!;
  let frame: FrameRequestCallback | undefined;
  Object.defineProperty(root, "clientWidth", { value: 1216 });
  for (const prop of ["scrollTop", "scrollLeft", "clientTop", "clientLeft"]) {
    Object.defineProperty(root, prop, { value: 0 });
  }
  Object.defineProperty(document, "defaultView", {
    value: {
      Event,
      innerWidth: 1300,
      addEventListener: () => {},
      getComputedStyle: (el: Element) =>
        el === root
          ? {
            display: "grid",
            direction: "ltr",
            columnGap: "8px",
            rowGap: "8px",
            paddingLeft: "0",
            paddingRight: "0",
            paddingTop: "0",
            gridTemplateColumns: "400px 400px 400px",
            gridTemplateRows: "120px 160px",
            gridTemplateAreas: '"cad cut cost" "cad print print"',
          }
          : { minWidth: "0px" },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (fn: FrameRequestCallback) => {
        frame = fn;
        return 1;
      },
      cancelAnimationFrame: () => {
        frame = undefined;
      },
    },
  });
  const panels = Array.from(root.querySelectorAll<HTMLElement>("section"));
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  root.getBoundingClientRect = () => rect(0, 0, 1216, 288);
  const base: Record<string, DOMRect> = {
    cad: rect(0, 0, 400, 268),
    cut: rect(408, 0, 400, 96),
    cost: rect(816, 0, 400, 118),
    print: rect(408, 128, 808, 146),
  };
  for (const panel of panels) {
    const area = panel.dataset.area!;
    panel.getBoundingClientRect = () => {
      const width = parseFloat(panel.style.width);
      return Number.isFinite(width)
        ? rect(base[area].left, base[area].top, width, base[area].height)
        : base[area];
    };
  }
  const ctrl = new AbortController();
  installPanelResizing(root, ctrl.signal, createPanelReflow);
  const key = (id: string, name: string) => {
    const panel = panels.find((item) => item.dataset.composePanelId === id)!;
    panel.querySelector('[data-compose-corner="right"]')!.dispatchEvent(
      Object.assign(new Event("keydown"), { key: name }),
    );
    frame?.(0);
  };
  const geometry = () =>
    Object.fromEntries(
      panels.map((panel) => [
        panel.dataset.area,
        [panel.style.gridRow, panel.style.gridColumn, panel.style.width].join("|"),
      ]),
    );
  return { root, key, geometry, ctrl };
}

Deno.test("capture and restore keep the priority of grown panels on a named-area board", () => {
  for (const sized of [true, false]) {
    const previous = areaBoard(sized);
    previous.key("cost", "ArrowRight"); // Chosen first: it keeps row 1.
    previous.key("cut", "ArrowRight");
    const before = previous.geometry();
    assertEquals(before.cost.startsWith("1 /"), true, JSON.stringify(before));
    assertEquals(before.cut.startsWith("2 /"), true, JSON.stringify(before));
    const snapshot = capturePanelLayout(previous.root)!;
    assertEquals(snapshot.choices.map((choice) => choice.panel), ["cost", "cut"]);
    const fresh = areaBoard(sized);
    assertEquals(restorePanelLayout(fresh.root, JSON.parse(JSON.stringify(snapshot))), true);
    assertEquals(fresh.geometry(), before, sized ? "widget panel" : "width panels");
    previous.ctrl.abort();
    fresh.ctrl.abort();
  }
});

Deno.test("a 0.18 v1 snapshot restores the same geometry once a panel declares presets", () => {
  const previous = areaBoard();
  previous.key("cost", "ArrowRight");
  previous.key("cut", "ArrowRight");
  const fresh = areaBoard();
  const v1 = {
    version: 1,
    order: ["cad", "cut", "cost", "print"],
    widths: [{ panel: "cost", width: 640 }, { panel: "cut", width: 640 }],
    placements: [],
  };
  assertEquals(restorePanelLayout(fresh.root, v1), true);
  assertEquals(fresh.geometry(), previous.geometry());
  previous.ctrl.abort();
  fresh.ctrl.abort();
});

// --- Integration: rendered HTML, the real event bus and the real controls ---

Deno.test("a size chosen with the real controls reaches the viewer through the event bus", () => {
  const descriptor = buildCompositeUi([
    {
      source: "kpi",
      resourceUri: "ui://kpi",
      slot: 0,
      layout: defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] }),
    },
    { source: "legacy", resourceUri: "ui://legacy", slot: 1, supportedWidths: [380, 640] },
  ], { layout: "stack" });
  const html = renderComposite(descriptor);
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script>"));
  // linkedom does not reflect attributes set later in `dataset`, so the bus must read attributes.
  const { document, Event } = parseHTML(`<html><body>${body}</body></html>`);
  const board = document.querySelector<HTMLElement>("[data-compose-board]")!;
  const panels = Array.from(board.querySelectorAll<HTMLElement>("section"));
  const widths = new Map<HTMLElement, number>();
  const widthOf = (panel: HTMLElement) => widths.get(panel) ?? 500;
  Object.defineProperty(board, "clientWidth", { value: 1100 });
  const listeners: ((event: unknown) => void)[] = [];
  const fakeWindow: Record<string, unknown> = {
    Event,
    innerWidth: 1100,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "message") listeners.push(listener);
    },
    getComputedStyle: () => ({ display: "grid", paddingLeft: "0", paddingRight: "0" }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false }),
  };
  fakeWindow.parent = fakeWindow;
  Object.defineProperty(document, "defaultView", { value: fakeWindow });
  const iframes = Array.from(board.querySelectorAll<HTMLIFrameElement>("iframe[data-slot]"));
  const posts = iframes.map(() => [] as Record<string, unknown>[]);
  iframes.forEach((iframe, slot) => {
    Object.defineProperty(iframe, "contentWindow", {
      value: { postMessage: (message: Record<string, unknown>) => posts[slot].push(message) },
    });
    iframe.getBoundingClientRect = () =>
      ({ width: widthOf(iframe.closest("section")!), height: 300 }) as DOMRect;
  });
  for (const panel of panels) {
    panel.getBoundingClientRect = () =>
      ({ width: widthOf(panel), height: 300, right: widthOf(panel) }) as DOMRect;
  }
  const warnings: unknown[][] = [];
  const quiet = {
    debug() {},
    log() {},
    info() {},
    warn: (...args: unknown[]) => warnings.push(args),
  };
  new Function(
    "window",
    "document",
    "fetch",
    "console",
    "Event",
    generateEventBusScript(
      descriptor,
      resolveRendererSlots(descriptor),
    ),
  )(fakeWindow, document, () => Promise.reject(new Error("unused")), quiet, Event);
  const planner = () => ({
    layout(choices: ReadonlyMap<HTMLElement, number>) {
      widths.clear();
      for (const [panel, width] of choices) widths.set(panel, width);
      return true;
    },
    reset() {
      widths.clear();
    },
  });
  const ctrl = new AbortController();
  installPanelResizing(board, ctrl.signal, planner);
  const emit = (slot: number, data: unknown) => {
    for (const listener of listeners) {
      listener({ source: iframes[slot].contentWindow, data, origin: "null" });
    }
  };
  iframes.forEach((_, slot) =>
    emit(slot, { jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} })
  );
  const sizeOf = () => {
    const last = posts[0].at(-1) as {
      result?: { hostContext: Record<string, unknown> };
      params?: Record<string, unknown>;
    };
    return ((last.result?.hostContext ?? last.params)![WIDGET_SIZE_CONTEXT_KEY] as {
      size: string;
    }).size;
  };
  const press = (name: string) =>
    panels[0].querySelector('[data-compose-corner="right"]')!.dispatchEvent(
      Object.assign(new Event("keydown"), { key: name }),
    );
  press("ArrowRight"); // 500 px fluid -> stat medium at 640 px.
  assertEquals(panels[0].getAttribute("data-compose-size"), "medium");
  assertEquals(sizeOf(), "medium");
  const sent = posts[0].length;
  press("ArrowRight"); // Medium -> large, still 640 px wide.
  assertEquals(panels[0].getAttribute("data-compose-size"), "large");
  assertEquals(posts[0].length, sent + 1);
  assertEquals(posts[0].at(-1)?.method, "ui/notifications/host-context-changed");
  assertEquals(sizeOf(), "large");
  // A report above the large ceiling logs the panel's layout pointer.
  emit(0, { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 400 } });
  assertEquals(panels[0].style.getPropertyValue("--compose-native-height"), "330px");
  assertEquals(warnings, [[{
    code: "VIEWER_CEILING_REACHED",
    field: "/children/0/layout",
    observed: 400,
    limit: 330,
    unit: "px",
  }]]);
  ctrl.abort();
});
