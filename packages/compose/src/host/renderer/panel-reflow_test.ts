/// <reference lib="dom" />

import { assertEquals } from "@std/assert";
import { parseHTML } from "npm:linkedom@0.18.12";
import { createPanelReflow } from "./panel-reflow.js";

Deno.test("a wide viewer displaces only intersecting named areas and restores their placement on shrink", () => {
  const { document } = parseHTML(
    "<main>" +
      ["cad", "cut", "cost", "print"].map((name) =>
        '<section data-compose-panel data-area="' + name + '"><iframe></iframe></section>'
      ).join("") + "</main>",
  );
  const container = document.querySelector("main")!;
  Object.defineProperty(document, "defaultView", {
    value: {
      getComputedStyle: () => ({
        direction: "ltr",
        columnGap: "8px",
        rowGap: "8px",
        paddingLeft: "0",
        paddingTop: "0",
        gridTemplateColumns: "400px 400px 400px",
        gridTemplateRows: "120px 160px",
        gridTemplateAreas: '"cad cut cost" "cad print print"',
      }),
    },
  });
  for (const key of ["scrollTop", "scrollLeft", "clientTop", "clientLeft"]) {
    Object.defineProperty(container, key, { value: 0 });
  }
  const panels = Array.from(container.querySelectorAll("section"));
  const [cad, cut, cost, print] = panels;
  const frames = panels.map((node) => node.firstElementChild);
  const rect = (
    left: number,
    top: number,
    width: number,
    height: number,
  ) => ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect);
  container.getBoundingClientRect = () => rect(0, 0, 1216, 288);
  cad.getBoundingClientRect = () => rect(0, 0, 400, 268);
  cut.getBoundingClientRect = () => rect(408, 0, 400, 96);
  cost.getBoundingClientRect = () => rect(816, 0, 400, 118);
  print.getBoundingClientRect = () => rect(408, 128, 808, 146);
  const flow = createPanelReflow(container);
  const choices = new Map<HTMLElement, number>([[cad, 384]]);
  flow.layout(choices);
  assertEquals(cad.style.width, "384px");
  assertEquals(cut.style.gridRow, "1 / span 1");

  choices.set(cad, 640);
  const skeleton = document.createElement("div");
  flow.layout(choices, { panel: cad, skeleton });
  assertEquals(skeleton.parentNode === container, true);
  assertEquals(skeleton.style.width, "640px");
  assertEquals(cad.style.position, "absolute");
  assertEquals(cut.style.gridRow, "3 / span 1");
  assertEquals(cut.style.width, "400px");
  assertEquals(print.style.width, "808px");
  choices.set(cad, 384);
  flow.layout(choices);
  assertEquals(skeleton.isConnected, false);
  assertEquals(cut.style.gridRow, "1 / span 1");

  choices.set(cad, 640);
  flow.layout(choices);
  assertEquals(cad.style.gridColumn, "1 / span 2");
  assertEquals(cad.style.gridRow, "1 / span 2");
  assertEquals(cut.style.gridRow, "3 / span 1");
  assertEquals(cost.style.gridColumn, "3 / span 1");
  assertEquals(cost.style.gridRow, "1 / span 1");
  assertEquals(print.style.gridRow, "3 / span 1");
  assertEquals(panels.every((node, i) => node.firstElementChild === frames[i]), true);

  choices.set(cut, 320);
  flow.layout(choices);
  assertEquals(cut.style.width, "320px");
  choices.set(cad, 384);
  flow.layout(choices);
  assertEquals(cut.style.gridRow, "1 / span 1");
  assertEquals(cut.style.width, "320px");
  flow.reset();
  assertEquals(panels.map((node) => node.style.gridRow || ""), ["", "", "", ""]);
  // The rightmost viewer can grow into the board from its single bottom-right corner.
  flow.layout(new Map([[cost, 768]]));
  assertEquals(cost.style.gridColumn, "2 / span 2");
  assertEquals(cost.style.marginLeft, "40px");
  assertEquals(cut.style.gridRow, "3 / span 1");
  flow.layout(new Map());
  assertEquals(cut.style.gridRow || "", "");
});

Deno.test("moving a viewer up into an occupied row reclaims its old row", () => {
  const { document } = parseHTML(
    "<main>" + "<section data-compose-panel></section>".repeat(4) + "</main>",
  );
  const container = document.querySelector("main")!;
  const panels = Array.from(container.querySelectorAll("section"));
  Object.defineProperty(document, "defaultView", {
    value: {
      getComputedStyle: () => ({
        direction: "ltr",
        columnGap: "8px",
        rowGap: "8px",
        gridTemplateAreas: "none",
        gridTemplateColumns: "400px",
        gridTemplateRows: "100px 100px 100px 100px",
      }),
    },
  });
  for (const key of ["scrollTop", "scrollLeft", "clientTop", "clientLeft"]) {
    Object.defineProperty(container, key, { value: 0 });
  }
  const box = (top: number, height: number) => ({
    left: 0,
    right: 400,
    width: 400,
    top,
    bottom: top + height,
    height,
  } as DOMRect);
  container.getBoundingClientRect = () => box(0, 424);
  panels.forEach((panel, index) => panel.getBoundingClientRect = () => box(index * 108, 100));
  const flow = createPanelReflow(container);
  const [revenue, previous, stock, last] = panels;
  assertEquals(
    flow.layout(new Map(), undefined, new Map([[stock, { beside: revenue, side: "below" }]])),
    true,
  );
  assertEquals([revenue, stock, previous, last].map((panel) => panel.style.gridRow), [
    "1 / span 1",
    "2 / span 1",
    "3 / span 1",
    "4 / span 1",
  ]);
  flow.reset();
  assertEquals(container.style.gridTemplateRows || "", "");
});

Deno.test("the next preset first slides a compact neighbor on the same row, also during preview", () => {
  const { document } = parseHTML(
    "<main><section data-compose-panel></section><section data-compose-panel></section></main>",
  );
  const container = document.querySelector("main")!;
  const [stock, kpi] = Array.from(container.querySelectorAll("section"));
  Object.defineProperty(document, "defaultView", {
    value: {
      getComputedStyle: () => ({
        direction: "ltr",
        columnGap: "8px",
        rowGap: "8px",
        paddingLeft: "0",
        paddingTop: "0",
        gridTemplateColumns: "606px 606px",
        gridTemplateRows: "250px",
        gridTemplateAreas: "none",
      }),
    },
  });
  for (const prop of ["clientLeft", "clientTop", "scrollLeft", "scrollTop"]) {
    Object.defineProperty(container, prop, { value: 0 });
  }
  const bounds = (
    x: number,
    width: number,
    height: number,
  ) => ({ left: x, top: 0, right: x + width, bottom: height, width, height } as DOMRect);
  container.getBoundingClientRect = () => bounds(0, 1220, 250);
  stock.getBoundingClientRect = () => bounds(0, parseFloat(stock.style.width) || 606, 250);
  kpi.getBoundingClientRect = () => bounds(614, parseFloat(kpi.style.width) || 606, 243);
  const flow = createPanelReflow(container);
  const choices = new Map([[stock, 380], [kpi, 380]]);
  flow.layout(choices);
  const skeleton = document.createElement("div");
  choices.set(stock, 640);
  flow.layout(choices, { panel: stock, skeleton });
  assertEquals(stock.style.width, "380px");
  assertEquals(skeleton.style.width, "640px");
  assertEquals(kpi.style.width, "380px");
  assertEquals(kpi.style.marginLeft, "34px");
  assertEquals(kpi.style.gridRow, "1 / span 1");
  flow.layout(choices);
  assertEquals(stock.style.width, "640px");
  assertEquals(kpi.style.marginLeft, "34px");
  assertEquals(kpi.style.gridRow, "1 / span 1");
  choices.set(kpi, 640);
  flow.layout(choices);
  assertEquals(stock.style.gridRow, "1 / span 1");
  assertEquals(kpi.style.gridRow, "2 / span 1");
  choices.set(stock, 380);
  flow.layout(choices);
  assertEquals(kpi.style.gridRow, "1 / span 1");
  assertEquals(kpi.style.width, "640px");

  // A compact or medium first viewer shares its row flexibly with an unchosen
  // fluid neighbor, and returns it smoothly from row 2 when narrowed again.
  const stockOnly = new Map([[stock, 380]]);
  flow.layout(stockOnly);
  assertEquals(kpi.style.gridRow, "1 / span 1");
  assertEquals(kpi.style.marginLeft, "388px");
  assertEquals(kpi.style.width, "832px");
  stockOnly.set(stock, 640);
  flow.layout(stockOnly);
  assertEquals(kpi.style.gridRow, "1 / span 1");
  assertEquals(kpi.style.marginLeft, "34px");
  assertEquals(kpi.style.width, "572px");
  stockOnly.set(stock, 960);
  flow.layout(stockOnly);
  assertEquals(kpi.style.gridRow, "2 / span 1");
  assertEquals(kpi.style.width, "606px");
  stockOnly.set(stock, 380);
  flow.layout(stockOnly, { panel: stock, skeleton });
  assertEquals(stock.style.width, "960px");
  assertEquals(kpi.style.gridRow, "1 / span 1");
  assertEquals(kpi.style.marginLeft, "388px");
  assertEquals(kpi.style.width, "832px");
  flow.layout(stockOnly);
  assertEquals(kpi.style.marginLeft, "388px");
  assertEquals(kpi.style.width, "832px");
});

Deno.test("a drop can fill an authored gap while preserving the anchor and other areas in LTR and RTL", () => {
  for (const rtl of [false, true]) {
    const { document } = parseHTML(
      "<main>" +
        ["a", "b", "c"].map((name) =>
          '<section data-compose-panel data-area="' + name + '"><iframe></iframe></section>'
        ).join("") + "</main>",
    );
    const container = document.querySelector("main")!;
    const [a, b, c] = Array.from(container.querySelectorAll("section"));
    const frame = c.firstElementChild;
    Object.defineProperty(document, "defaultView", {
      value: {
        getComputedStyle: () => ({
          direction: rtl ? "rtl" : "ltr",
          columnGap: "8px",
          rowGap: "8px",
          gridTemplateColumns: "400px 400px 400px",
          gridTemplateRows: "100px 100px",
          gridTemplateAreas: '"a . b" "c c ."',
        }),
      },
    });
    for (const key of ["scrollTop", "scrollLeft", "clientTop", "clientLeft"]) {
      Object.defineProperty(container, key, { value: 0 });
    }
    const bounds = (start: number, width: number, top: number) => {
      const left = rtl ? 1216 - start - width : start;
      return { left, right: left + width, width, top, bottom: top + 100, height: 100 } as DOMRect;
    };
    container.getBoundingClientRect = () => bounds(0, 1216, 0);
    a.getBoundingClientRect = () => bounds(0, 400, 0);
    b.getBoundingClientRect = () => bounds(816, 400, 0);
    c.getBoundingClientRect = () => bounds(0, 808, 108);
    const flow = createPanelReflow(container);
    const choices = new Map([[a, 380], [c, 384]]);
    const after = rtl ? "left" : "right";
    const before = rtl ? "right" : "left";
    flow.layout(choices);
    // The hole was explicit; simply narrowing A does not pull B across it.
    assertEquals(b.style.gridColumn, "3 / span 1");
    assertEquals(b.style.marginLeft, "0px");
    assertEquals(c.style.gridRow, "2 / span 1");
    assertEquals(flow.layout(choices, undefined, new Map([[c, { beside: a, side: after }]])), true);
    assertEquals(c.style.gridRow, "1 / span 1");
    assertEquals(c.style.gridColumn, "1 / span 2");
    assertEquals(c.style.marginLeft, rtl ? "36px" : "388px");
    assertEquals(a.style.width, "380px");
    assertEquals(c.style.width, "384px");
    assertEquals(c.firstElementChild === frame, true);
    // C follows A even though A was moved beside B after the choice for C.
    assertEquals(
      flow.layout(
        choices,
        undefined,
        new Map([
          [c, { beside: a, side: before }],
          [a, { beside: b, side: before }],
        ]),
      ),
      true,
    );
    assertEquals(c.style.gridRow, "1 / span 1");
    assertEquals(c.style.marginLeft, rtl ? "388px" : "36px");
    // An older, now impossible placement does not block a valid new one.
    assertEquals(
      flow.layout(
        choices,
        undefined,
        new Map([
          [c, { beside: b, side: after }],
          [a, { beside: b, side: before }],
        ]),
      ),
      true,
    );
    assertEquals(c.style.gridRow, "2 / span 1");
    assertEquals(
      flow.layout(choices, undefined, new Map([[c, { beside: b, side: after }]])),
      false,
    );
    assertEquals(b.style.gridColumn, "3 / span 1");
    assertEquals(c.style.gridRow, "2 / span 1");
    const skeleton = document.createElement("div");
    const below = new Map([[b, { beside: a, side: "below" as const }]]);
    // Insert the new row between A and C; C has a real view in the desired
    // space. The source keeps its iframe while the preview shows the new row.
    assertEquals(flow.layout(choices, { panel: b, skeleton }, below), true);
    assertEquals(skeleton.style.gridRow, "2 / span 1");
    assertEquals(skeleton.style.width, "400px");
    assertEquals(a.style.gridRow, "1 / span 1");
    assertEquals(c.style.gridRow, "3 / span 1");
    flow.layout(choices);
    assertEquals(skeleton.isConnected, false);
    assertEquals(b.style.gridRow, "1 / span 1");
    assertEquals(c.style.gridRow, "2 / span 1");
    below.set(c, { beside: b, side: "below" });
    assertEquals(flow.layout(choices, undefined, below), true);
    assertEquals(b.style.gridRow, "2 / span 1");
    assertEquals(c.style.gridRow, "3 / span 1");
    assertEquals(c.firstElementChild === frame, true);
    // The other side of the existing lower row is free: reuse it.
    assertEquals(
      flow.layout(choices, undefined, new Map([[a, { beside: b, side: "below" }]])),
      true,
    );
    assertEquals(a.style.gridRow, "2 / span 1");
    assertEquals(c.style.gridRow, "2 / span 1");
    flow.reset();
    assertEquals(c.style.gridRow || "", "");
  }
});

Deno.test("fluid unchosen panels flex beside chosen panels, wrap below their minimum width, and pack densely after reorder", () => {
  const { document } = parseHTML(
    '<main><section data-compose-panel data-compose-widths="380 640 960"></section>' +
      '<section data-compose-panel data-compose-widths="380 640 960"></section></main>',
  );
  const container = document.querySelector("main")!;
  const [list, get] = Array.from(container.querySelectorAll("section"));
  list.style.order = "0";
  get.style.order = "1";
  Object.defineProperty(document, "defaultView", {
    value: {
      getComputedStyle: (el: Element) =>
        el === container
          ? {
            direction: "ltr",
            columnGap: "16px",
            rowGap: "16px",
            paddingLeft: "0",
            paddingTop: "0",
            gridTemplateColumns: "592px 592px",
            gridTemplateRows: "260px",
            gridTemplateAreas: "none",
          }
          : { minWidth: "0px" },
    },
  });
  for (const prop of ["clientLeft", "clientTop", "scrollLeft", "scrollTop"]) {
    Object.defineProperty(container, prop, { value: 0 });
  }
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
  container.getBoundingClientRect = () => rect(0, 0, 1200, 260);
  const naturalSlot = (panel: HTMLElement) => Number(panel.style.order) === 0 ? 0 : 608;
  list.getBoundingClientRect = () =>
    rect(naturalSlot(list), 0, parseFloat(list.style.width) || 592, 260);
  get.getBoundingClientRect = () =>
    rect(naturalSlot(get), 0, parseFloat(get.style.width) || 592, 260);

  const flow = createPanelReflow(container);

  // Bug 1a: widening list to 640 keeps unchosen get on row 1, flexing into 544px.
  flow.layout(new Map([[list, 640]]));
  assertEquals(list.style.gridRow, "1 / span 1");
  assertEquals(list.style.width, "640px");
  assertEquals(get.style.gridRow, "1 / span 1");
  assertEquals(get.style.width, "544px");
  assertEquals(get.style.marginLeft, "48px");
  assertEquals(flow.measureWidth(list, new Map()), 592);

  // Bug 1b: widening list to 960 leaves only 224px (< 380px), wrapping get to row 2.
  flow.layout(new Map([[list, 960]]));
  assertEquals(list.style.gridRow, "1 / span 1");
  assertEquals(get.style.gridRow, "2 / span 1");
  assertEquals(get.style.marginLeft, "0px");

  // Bug 1c: shrinking list to 380 expands unchosen get into the remaining 804px.
  flow.layout(new Map([[list, 380]]));
  assertEquals(list.style.gridRow, "1 / span 1");
  assertEquals(get.style.gridRow, "1 / span 1");
  assertEquals(get.style.width, "804px");
  assertEquals(get.style.marginLeft, "396px");
  assertEquals(flow.measureWidth(get, new Map([[list, 380]])), 804);

  // Bug 3a: swap [get, list] with both at 640 packs densely with no column-1 hole.
  list.style.order = "1";
  get.style.order = "0";
  flow.layout(new Map([[list, 640], [get, 640]]));
  assertEquals(get.style.gridRow, "1 / span 1");
  assertEquals(get.style.gridColumn, "1 / span 2");
  assertEquals(get.style.marginLeft, "0px");
  assertEquals(list.style.gridRow, "2 / span 1");
  assertEquals(list.style.gridColumn, "1 / span 2");
  assertEquals(list.style.marginLeft, "0px");

  // Bug 3b: swap [get (unchosen), list (960)] puts get on row 1 col 1, list on row 2.
  flow.layout(new Map([[list, 960]]));
  assertEquals(get.style.gridRow, "1 / span 1");
  assertEquals(get.style.gridColumn, "1 / span 1");
  assertEquals(get.style.marginLeft, "0px");
  assertEquals(list.style.gridRow, "2 / span 1");
  assertEquals(list.style.gridColumn, "1 / span 2");
  assertEquals(list.style.marginLeft, "0px");

  // Bug 3c: swap [get (unchosen), list (640)] keeps both on row 1, get on left (544px).
  flow.layout(new Map([[list, 640]]));
  assertEquals(get.style.gridRow, "1 / span 1");
  assertEquals(get.style.marginLeft, "0px");
  assertEquals(get.style.width, "544px");
  assertEquals(list.style.gridRow, "1 / span 1");
  assertEquals(list.style.marginLeft, "560px");
  assertEquals(list.style.width, "640px");
});

Deno.test("3-panel row packs unchosen siblings flexibly and preserves row structure when narrowed", () => {
  const { document } = parseHTML(
    "<main>" +
      '<section data-compose-panel data-compose-widths="380 640 960"></section>'.repeat(3) +
      "</main>",
  );
  const container = document.querySelector("main")!;
  const [a, b, c] = Array.from(container.querySelectorAll("section"));
  Object.defineProperty(document, "defaultView", {
    value: {
      getComputedStyle: (el: Element) =>
        el === container
          ? {
            direction: "ltr",
            columnGap: "16px",
            rowGap: "16px",
            paddingLeft: "0",
            paddingTop: "0",
            gridTemplateColumns: "389px 389px 389px",
            gridTemplateRows: "220px",
            gridTemplateAreas: "none",
          }
          : { minWidth: "0px" },
    },
  });
  for (const prop of ["clientLeft", "clientTop", "scrollLeft", "scrollTop"]) {
    Object.defineProperty(container, prop, { value: 0 });
  }
  const rect = (left: number, top: number, width: number) =>
    ({ left, top, right: left + width, bottom: top + 220, width, height: 220 }) as DOMRect;
  container.getBoundingClientRect = () => rect(0, 0, 1199);
  a.getBoundingClientRect = () => rect(0, 0, 389);
  b.getBoundingClientRect = () => rect(405, 0, 389);
  c.getBoundingClientRect = () => rect(810, 0, 389);

  const flow = createPanelReflow(container);
  flow.layout(new Map([[a, 640]]));
  assertEquals(b.style.gridRow, "1 / span 1");
  assertEquals(b.style.width, "543px");
  assertEquals(c.style.gridRow, "2 / span 1");

  flow.layout(new Map([[a, 380]]));
  assertEquals([a.style.gridRow, b.style.gridRow, c.style.gridRow], [
    "1 / span 1",
    "1 / span 1",
    "1 / span 1",
  ]);
  assertEquals([a.style.width, b.style.width, c.style.width], ["380px", "393.5px", "393.5px"]);
});

Deno.test("dense named-area boards flex fluid neighbors, drop beside/below cleanly, and pack densely in LTR and RTL", () => {
  for (const rtl of [false, true]) {
    const { document } = parseHTML(
      '<main><section data-compose-panel data-area="list" data-compose-widths="380 640 960"></section>' +
        '<section data-compose-panel data-area="get" data-compose-widths="380 640 960"></section></main>',
    );
    const container = document.querySelector("main")!;
    const [list, get] = Array.from(container.querySelectorAll("section"));
    Object.defineProperty(document, "defaultView", {
      value: {
        getComputedStyle: (el: Element) =>
          el === container
            ? {
              direction: rtl ? "rtl" : "ltr",
              columnGap: "16px",
              rowGap: "16px",
              paddingLeft: "0",
              paddingTop: "0",
              gridTemplateColumns: "592px 592px",
              gridTemplateRows: "240px",
              gridTemplateAreas: '"list get"',
            }
            : { minWidth: "0px" },
      },
    });
    for (const prop of ["clientLeft", "clientTop", "scrollLeft", "scrollTop"]) {
      Object.defineProperty(container, prop, { value: 0 });
    }
    const bounds = (start: number, width: number) => {
      const left = rtl ? 1200 - start - width : start;
      return { left, right: left + width, width, top: 0, bottom: 240, height: 240 } as DOMRect;
    };
    container.getBoundingClientRect = () => bounds(0, 1200);
    const areaStart = (panel: HTMLElement) => (panel.dataset.area === "list" ? 0 : 608);
    list.getBoundingClientRect = () => bounds(areaStart(list), 592);
    get.getBoundingClientRect = () => bounds(areaStart(get), 592);

    const flow = createPanelReflow(container);
    flow.layout(new Map([[list, 640]]));
    assertEquals(list.style.gridRow, "1 / span 1");
    assertEquals(get.style.gridRow, "1 / span 1");
    assertEquals(get.style.width, "544px");

    // Manual drop below and back beside an unchosen fluid sibling leaves no holes.
    assertEquals(
      flow.layout(
        new Map([[list, 640]]),
        undefined,
        new Map([[list, { beside: get, side: "below" }]]),
      ),
      true,
    );
    assertEquals(get.style.gridRow, "1 / span 1");
    assertEquals(get.style.marginLeft, "0px");
    assertEquals(list.style.gridRow, "2 / span 1");
    assertEquals(list.style.marginLeft, rtl ? "560px" : "0px");
    assertEquals(
      flow.layout(
        new Map([[list, 640]]),
        undefined,
        new Map([[list, { beside: get, side: rtl ? "left" : "right" }]]),
      ),
      true,
    );
    assertEquals(get.style.gridRow, "1 / span 1");
    assertEquals(get.style.width, "544px");
    assertEquals(list.style.gridRow, "1 / span 1");
    assertEquals(list.style.width, "640px");

    // Swap areas with list at 960px: get takes row 1 col 1, list takes row 2 with no col-1 hole.
    list.dataset.area = "get";
    get.dataset.area = "list";
    flow.layout(new Map([[list, 960]]));
    assertEquals(get.style.gridRow, "1 / span 1");
    assertEquals(get.style.marginLeft, "0px");
    assertEquals(list.style.gridRow, "2 / span 1");
    assertEquals(list.style.marginLeft, rtl ? "240px" : "0px");
  }
});
