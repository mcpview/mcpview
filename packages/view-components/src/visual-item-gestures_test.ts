import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  bindVisualItemGestures,
  VISUAL_ITEM_DOUBLE_CLICK_DELAY_MS,
  VISUAL_ITEM_HOLD_DELAY_MS,
} from "./visual-item-gestures.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function box(x: number, y: number, width: number, height: number) {
  return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
}

Deno.test("visual items distinguish activation, context and rectangle selection", async (test) => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML(`
    <html><body>
      <button id="previous">Previous focus</button>
      <div id="scrollport"><section data-visual-selection-surface>
        <button data-visual-item="a" data-visual-selection-start><img alt="">A</button>
        <div id="inner"><div data-visual-item="b" data-visual-selection-start role="button" tabindex="0">B</div></div>
        <button data-visual-item="c">C</button>
        <button data-visual-item="d">D</button>
        <button data-visual-item="e">E</button>
      </section></div>
    </body></html>
  `);
  const document = dom.document as unknown as Document;
  const root = document.querySelector("section")!;
  const earlierFocus = document.querySelector("#previous")!;
  const a = root.querySelector('[data-visual-item="a"]')!;
  const b = root.querySelector('[data-visual-item="b"]')!;
  const setBounds = (element: Element, x: number, y: number, w: number, h: number) => {
    element.getBoundingClientRect = () => box(x, y, w, h) as DOMRect;
  };
  setBounds(root, 0, 0, 250, 180);
  setBounds(a, 10, 10, 120, 30);
  setBounds(b, 10, 55, 120, 40);
  setBounds(root.querySelector('[data-visual-item="c"]')!, 140, 10, 70, 60);

  // Linkedom does not provide browser layout or event capture through Window.
  // Recorded listener options independently guard against capturing element blur.
  const window = document.defaultView!;
  const windowAdd = window.addEventListener;
  const blurOptions: (boolean | AddEventListenerOptions | undefined)[] = [];
  window.addEventListener = function (
    ...[type, listener, options]: Parameters<EventTarget["addEventListener"]>
  ) {
    if (type === "blur") blurOptions.push(options);
    if (listener) windowAdd.call(this, type, listener, options);
  };
  const previousDOMRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
  Object.defineProperty(globalThis, "DOMRect", {
    configurable: true,
    value: class {
      constructor(x: number, y: number, width: number, height: number) {
        Object.assign(this, box(x, y, width, height));
      }
    },
  });

  const observed: string[][] = [];
  const shapeRects: DOMRectReadOnly[] = [];
  let requireUnclippedShape = false;
  const detach = bindVisualItemGestures(root, {
    onActivate: (id) => observed.push(["activate", id]),
    onToggle: (id) => observed.push(["toggle", id]),
    onAdd: (ids) => observed.push(["add", ...ids]),
    getItemBounds: (item) => item.getBoundingClientRect(),
    intersectsItem(item, rect) {
      if (item !== b || !requireUnclippedShape) return true;
      shapeRects.push(rect);
      return rect.bottom > 85;
    },
  });
  const output = () => observed.splice(0);
  const dispatch = (
    element: EventTarget,
    type: string,
    data: Record<string, unknown> = {},
    bubbles = true,
  ) => {
    const event = new dom.Event(type, { bubbles, cancelable: true });
    element.dispatchEvent(Object.assign(event, data) as unknown as Event);
    return event;
  };
  const pointer = (
    element: EventTarget,
    type: string,
    clientX: number,
    clientY: number,
    pointerType = "mouse",
    pointerId = 1,
  ) =>
    dispatch(element, type, {
      button: 0,
      clientX,
      clientY,
      pointerId,
      pointerType,
      isPrimary: pointerId === 1,
    });
  const click = (element: Element, detail = 1) => dispatch(element, "click", { detail });

  try {
    await test.step("mouse single activates once and mouse double toggles once", async () => {
      click(a);
      assertEquals(output(), []);
      await wait(520);
      assertEquals(output(), [["activate", "a"]]);

      click(a);
      click(a, 2);
      assertEquals(output(), [["toggle", "a"]]);
      await wait(520);
      assertEquals(output(), []);
    });

    await test.step("touch tap activates immediately and touch hold never activates", async () => {
      pointer(a, "pointerdown", 20, 20, "touch");
      pointer(a, "pointerup", 20, 20, "touch");
      click(a);
      assertEquals(output(), [["activate", "a"]]);

      pointer(a, "pointerdown", 20, 20, "touch");
      await wait(570);
      assertEquals(output(), [["toggle", "a"]]);
      pointer(a, "pointerup", 20, 20, "touch");
      assert(click(a).defaultPrevented);
      assertEquals(output(), []);
    });

    await test.step("a second touch cancels a pending hold", async () => {
      pointer(a, "pointerdown", 20, 20, "touch");
      pointer(b, "pointerdown", 50, 65, "touch", 2);
      await wait(570);
      pointer(a, "pointerup", 20, 20, "touch");
      assert(click(a).defaultPrevented);
      assertEquals(output(), []);
    });

    await test.step("moving focus leaves the rectangle active and adds only overlaps", () => {
      assertEquals(blurOptions.length, 1);
      const options = blurOptions[0];
      assert(options !== true && !(typeof options === "object" && options.capture));

      pointer(a, "pointerdown", 20, 20);
      dispatch(earlierFocus, "blur", {}, false);
      assert(pointer(b, "pointermove", 90, 70).defaultPrevented);
      assert(document.body.querySelector('[aria-hidden="true"]'));
      pointer(b, "pointerup", 90, 70);
      assertEquals(output(), [["add", "a", "b"]]);
      assertEquals(document.body.querySelector('[aria-hidden="true"]'), null);
      assert(click(a).defaultPrevented);
      assertEquals(output(), []);
    });

    await test.step("native image drag only yields when a rectangle can start", () => {
      const image = a.querySelector("img")!;
      pointer(image, "pointerdown", 20, 20);
      assert(dispatch(image, "dragstart").defaultPrevented);
      pointer(b, "pointermove", 90, 70);
      pointer(b, "pointerup", 90, 70);
      assertEquals(output(), [["add", "a", "b"]]);

      image.setAttribute("draggable", "true");
      pointer(image, "pointerdown", 20, 20);
      assert(!dispatch(image, "dragstart").defaultPrevented);
      pointer(b, "pointermove", 90, 70);
      pointer(b, "pointerup", 90, 70);
      assertEquals(output(), []);
    });

    await test.step("the guide and custom hit tests use only the visible scrollports", () => {
      const outer = document.querySelector("#scrollport")!;
      const inner = document.querySelector("#inner")!;
      const hidden = root.querySelector('[data-visual-item="c"]')!;
      setBounds(outer, 0, 0, 230, 103);
      setBounds(inner, 10, 55, 130, 20);
      setBounds(root.querySelector('[data-visual-item="d"]')!, 190, 10, 35, 30);
      setBounds(root.querySelector('[data-visual-item="e"]')!, 10, 100, 90, 25);
      Object.defineProperties(outer, {
        offsetWidth: { value: 230 },
        offsetHeight: { value: 103 },
        clientTop: { value: 3 },
        clientLeft: { value: 3 },
        clientWidth: { value: 224 },
        clientHeight: { value: 87 },
      });
      Object.defineProperties(document.documentElement, {
        clientWidth: { value: 180 },
        clientHeight: { value: 160 },
      });
      const previousStyle = window.getComputedStyle;
      window.getComputedStyle = (item) =>
        ({
          display: "block",
          overflowX: item === inner ? "hidden" : "visible",
          overflowY: item === inner || item === outer ? "clip" : "visible",
          visibility: item === hidden ? "hidden" : "visible",
        }) as CSSStyleDeclaration;
      requireUnclippedShape = true;
      try {
        pointer(a, "pointerdown", 20, 20);
        pointer(b, "pointermove", 235, 140);
        const guide = document.body.querySelector<HTMLElement>('[aria-hidden="true"]')!;
        assertEquals(guide.style.width, "160px");
        assertEquals(guide.style.height, "70px");
        pointer(b, "pointerup", 235, 140);
        assertEquals(output(), [["add", "a"]]);
        assertEquals(shapeRects.map((rect) => rect.bottom), [75]);
      } finally {
        window.getComputedStyle = previousStyle;
      }
    });
  } finally {
    detach();
    window.addEventListener = windowAdd;
    if (previousDOMRect) Object.defineProperty(globalThis, "DOMRect", previousDOMRect);
    else Reflect.deleteProperty(globalThis, "DOMRect");
  }
});

async function timingHarness(options: Parameters<typeof bindVisualItemGestures>[1]) {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML(`
    <html><body><section>
      <button data-visual-item="a">A</button>
      <button data-visual-item="b">B</button>
      <button data-visual-item="n" data-visual-no-toggle>N</button>
    </section></body></html>
  `);
  const document = dom.document as unknown as Document;
  const root = document.querySelector("section")!;
  const observed: string[] = [];
  const detach = bindVisualItemGestures(root, {
    onActivate: (id) => observed.push(`activate:${id}`),
    onToggle: (id) => observed.push(`toggle:${id}`),
    ...options,
  });
  const dispatch = (element: EventTarget, type: string, data: Record<string, unknown> = {}) =>
    element.dispatchEvent(
      Object.assign(
        new dom.Event(type, { bubbles: true, cancelable: true }),
        data,
      ) as unknown as Event,
    );
  const pointer = (element: Element, type: string, pointerType = "mouse") =>
    dispatch(element, type, {
      button: 0,
      clientX: 5,
      clientY: 5,
      pointerId: 1,
      pointerType,
      isPrimary: true,
    });
  return {
    a: root.querySelector('[data-visual-item="a"]')!,
    b: root.querySelector('[data-visual-item="b"]')!,
    n: root.querySelector('[data-visual-item="n"]')!,
    detach,
    pointer,
    click: (element: Element, detail = 1) => dispatch(element, "click", { detail }),
    output: () => observed.splice(0),
  };
}

Deno.test("doubleClickDelayMs sets the wait for a second mouse click", async (test) => {
  await test.step("a custom delay activates after it and a late second click does not toggle", async () => {
    const h = await timingHarness({ doubleClickDelayMs: 30 });
    h.click(h.a);
    assertEquals(h.output(), []);
    await wait(80);
    assertEquals(h.output(), ["activate:a"]);
    h.click(h.a, 2);
    assertEquals(h.output(), []);
    h.detach();
  });

  await test.step("a second click inside the custom delay toggles once", async () => {
    const h = await timingHarness({ doubleClickDelayMs: 200 });
    h.click(h.a);
    await wait(20);
    h.click(h.a, 2);
    assertEquals(h.output(), ["toggle:a"]);
    await wait(250);
    assertEquals(h.output(), []);
    h.detach();
  });

  await test.step("the default still arbitrates", async () => {
    const h = await timingHarness({});
    h.click(h.a);
    h.click(h.a, 2);
    assertEquals(h.output(), ["toggle:a"]);
    h.detach();
  });

  await test.step("0 activates immediately and a double-click never toggles", async () => {
    const h = await timingHarness({ doubleClickDelayMs: 0 });
    h.click(h.a);
    h.click(h.a, 2);
    assertEquals(h.output(), ["activate:a", "activate:a"]);
    h.detach();
  });

  await test.step("keyboard, touch and non-toggle items stay immediate with a huge delay", async () => {
    const h = await timingHarness({ doubleClickDelayMs: 10_000 });
    // A native button turns Enter and Space into a click with detail 0.
    h.click(h.a, 0);
    assertEquals(h.output(), ["activate:a"]);
    h.click(h.n);
    assertEquals(h.output(), ["activate:n"]);
    h.pointer(h.a, "pointerdown", "touch");
    h.pointer(h.a, "pointerup", "touch");
    h.click(h.a);
    assertEquals(h.output(), ["activate:a"]);
    h.detach();
  });
});

Deno.test("holdDelayMs sets the long press duration", async (test) => {
  await test.step("a hold longer than the delay toggles", async () => {
    const h = await timingHarness({ holdDelayMs: 40 });
    h.pointer(h.a, "pointerdown");
    await wait(90);
    assertEquals(h.output(), ["toggle:a"]);
    h.pointer(h.a, "pointerup");
    h.detach();
  });

  await test.step("a release before the delay does not toggle", async () => {
    const h = await timingHarness({ holdDelayMs: 150 });
    h.pointer(h.a, "pointerdown");
    await wait(20);
    h.pointer(h.a, "pointerup");
    await wait(200);
    assertEquals(h.output(), []);
    h.detach();
  });

  await test.step("the default is longer than a short hold", async () => {
    const h = await timingHarness({});
    h.pointer(h.a, "pointerdown");
    await wait(100);
    assertEquals(h.output(), []);
    h.pointer(h.a, "pointerup");
    h.detach();
  });
});

Deno.test("invalid timing options throw a RangeError when binding", async () => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const root = (parseHTML("<html><body><section></section></body></html>")
    .document as unknown as Document).querySelector("section")!;
  for (const doubleClickDelayMs of [Number.NaN, -1, Infinity, 2 ** 31]) {
    assertThrows(
      () => bindVisualItemGestures(root, { doubleClickDelayMs }),
      RangeError,
      "doubleClickDelayMs must be a finite non-negative number",
    );
  }
  for (const holdDelayMs of [0, -5, Number.NaN, Infinity, 3e9]) {
    assertThrows(
      () => bindVisualItemGestures(root, { holdDelayMs }),
      RangeError,
      "holdDelayMs must be a finite number greater than 0",
    );
  }
  assertEquals(VISUAL_ITEM_DOUBLE_CLICK_DELAY_MS, 500);
  assertEquals(VISUAL_ITEM_HOLD_DELAY_MS, 550);
  bindVisualItemGestures(root, { doubleClickDelayMs: 0, holdDelayMs: 1 })();
});

Deno.test("a hold on one item leaves another item's pending click on its timer", async () => {
  const h = await timingHarness({ holdDelayMs: 40, doubleClickDelayMs: 150 });
  h.click(h.a);
  await wait(10);
  h.pointer(h.b, "pointerdown");
  await wait(80);
  assertEquals(h.output(), ["toggle:b"]);
  h.pointer(h.b, "pointerup");
  await wait(150);
  assertEquals(h.output(), ["activate:a"]);
  h.detach();
});

Deno.test("flushing a pending click never activates a stale target", async (test) => {
  await test.step("a callback that detaches the binding stops the second click", async () => {
    const options: Parameters<typeof bindVisualItemGestures>[1] = { doubleClickDelayMs: 500 };
    let detach: () => void = () => {};
    const h = await timingHarness(options);
    h.detach();
    const seen: string[] = [];
    options.onToggle = () => {};
    options.onActivate = (id) => {
      seen.push(id);
      detach();
    };
    detach = bindVisualItemGestures(h.a.parentElement!, options);
    h.click(h.a);
    options.doubleClickDelayMs = 0;
    h.click(h.b);
    await wait(30);
    assertEquals(seen, ["a"]);
  });
  await test.step("the keyboard path has the same guard", async () => {
    const options: Parameters<typeof bindVisualItemGestures>[1] = { doubleClickDelayMs: 500 };
    let detach: () => void = () => {};
    const h = await timingHarness(options);
    h.detach();
    const seen: string[] = [];
    options.onToggle = () => {};
    options.onActivate = (id) => {
      seen.push(id);
      detach();
    };
    detach = bindVisualItemGestures(h.a.parentElement!, options);
    h.click(h.a);
    const row = h.a.ownerDocument.createElement("div");
    row.setAttribute("data-visual-item", "k");
    h.a.parentElement!.append(row);
    row.dispatchEvent(
      Object.assign(
        new (h.a.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("keydown", {
          bubbles: true,
          cancelable: true,
        }),
        { key: "Enter" },
      ) as unknown as Event,
    );
    await wait(30);
    assertEquals(seen, ["a"]);
  });
  await test.step("a callback that recycles the clicked node does not schedule the new id", async () => {
    const options: Parameters<typeof bindVisualItemGestures>[1] = { doubleClickDelayMs: 40 };
    const h = await timingHarness(options);
    h.detach();
    const seen: string[] = [];
    options.onToggle = () => {};
    options.onActivate = (id) => {
      seen.push(id);
      h.b.setAttribute("data-visual-item", "c");
    };
    const detach = bindVisualItemGestures(h.a.parentElement!, options);
    h.click(h.a);
    h.click(h.b);
    await wait(120);
    assertEquals(seen, ["a"]);
    detach();
  });
});

Deno.test("a completed hold on another item prevents click pairing", async () => {
  const h = await timingHarness({ holdDelayMs: 30, doubleClickDelayMs: 200 });
  h.click(h.a);
  h.pointer(h.b, "pointerdown");
  await wait(60);
  h.pointer(h.b, "pointerup");
  h.pointer(h.a, "pointerdown");
  h.pointer(h.a, "pointerup");
  h.click(h.a);
  const early = h.output();
  assert(!early.includes("toggle:a"), early.join());
  // The unpairable first click is flushed by the second click; the second runs at its deadline.
  assertEquals(early, ["toggle:b", "activate:a"]);
  await wait(260);
  assertEquals(h.output(), ["activate:a"]);
  h.detach();
});

Deno.test("a hold on a recycled node keeps the click of the item it used to show", async () => {
  const h = await timingHarness({ holdDelayMs: 30, doubleClickDelayMs: 150 });
  h.click(h.a);
  h.a.setAttribute("data-visual-item", "z");
  h.pointer(h.a, "pointerdown");
  await wait(60);
  h.pointer(h.a, "pointerup");
  h.a.setAttribute("data-visual-item", "a");
  await wait(150);
  assertEquals(h.output(), ["toggle:z", "activate:a"]);
  h.detach();
});

Deno.test("a detached binding never activates from a timer scheduled during cleanup", async () => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML(`
    <html><body><section>
      <button data-visual-item="a">A</button>
      <button data-visual-item="b">B</button>
    </section></body></html>
  `);
  const document = dom.document as unknown as Document;
  const root = document.querySelector("section")!;
  const [a, b] = [...root.querySelectorAll("button")];
  const observed: string[] = [];
  let detachOld: () => void = () => {};
  let detachNew: () => void = () => {};
  detachOld = bindVisualItemGestures(root, {
    onActivate: (id) => {
      observed.push(`old:${id}`);
      detachOld();
      detachNew = bindVisualItemGestures(root, {
        onActivate: (next) => observed.push(`new:${next}`),
        onToggle: () => {},
        doubleClickDelayMs: 500,
      });
    },
    onToggle: () => {},
    doubleClickDelayMs: 30,
  });
  const click = (element: Element) =>
    element.dispatchEvent(
      Object.assign(
        new dom.Event("click", { bubbles: true, cancelable: true }),
        { detail: 1 },
      ) as unknown as Event,
    );
  click(a);
  click(b);
  await wait(100);
  assertEquals(observed, ["old:a"]);
  detachNew();
});

Deno.test("timing options apply defaults only to undefined", async () => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const root = (parseHTML("<html><body><section></section></body></html>")
    .document as unknown as Document).querySelector("section")!;
  const bad = null as unknown as number;
  assertThrows(() => bindVisualItemGestures(root, { doubleClickDelayMs: bad }), RangeError);
  assertThrows(() => bindVisualItemGestures(root, { holdDelayMs: bad }), RangeError);
  bindVisualItemGestures(root, { doubleClickDelayMs: undefined, holdDelayMs: undefined })();
});

function key(dom: { Event: typeof Event }, element: Element, init: Record<string, unknown>) {
  return element.dispatchEvent(
    Object.assign(
      new dom.Event("keydown", { bubbles: true, cancelable: true }),
      init,
    ) as unknown as Event,
  );
}

Deno.test("items that can toggle but not activate are true toggle buttons", async (test) => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const setup = (delay = 500) => {
    const dom = parseHTML(`
      <html><body><section>
        <div role="button" tabindex="0" data-visual-item="p" data-visual-no-activate aria-pressed="false">P</div>
        <button data-visual-item="n" data-visual-no-activate aria-pressed="false">N</button>
        <div role="button" tabindex="0" data-visual-item="o">O</div>
      </section></body></html>
    `);
    const root = (dom.document as unknown as Document).querySelector("section")!;
    const seen: string[] = [];
    const detach = bindVisualItemGestures(root, {
      onActivate: (id) => seen.push(`activate:${id}`),
      onToggle: (id) => seen.push(`toggle:${id}`),
      doubleClickDelayMs: delay,
      holdDelayMs: 30,
    });
    const click = (element: Element, detail: number) =>
      element.dispatchEvent(
        Object.assign(
          new dom.Event("click", { bubbles: true, cancelable: true }),
          { detail },
        ) as unknown as Event,
      );
    const pointer = (element: Element, type: string) =>
      element.dispatchEvent(
        Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), {
          button: 0,
          clientX: 5,
          clientY: 5,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        }) as unknown as Event,
      );
    const q = (id: string) => root.querySelector(`[data-visual-item="${id}"]`)!;
    return { dom, seen, detach, click, pointer, q };
  };
  await test.step("Enter, Space and detail-0 clicks toggle", () => {
    const h = setup();
    key(h.dom, h.q("p"), { key: "Enter" });
    key(h.dom, h.q("p"), { key: " " });
    h.click(h.q("n"), 0);
    assertEquals(h.seen, ["toggle:p", "toggle:p", "toggle:n"]);
    h.detach();
  });
  await test.step("a single pointer click does nothing and a double-click toggles once", async () => {
    const h = setup(40);
    h.click(h.q("p"), 1);
    await wait(80);
    assertEquals(h.seen, []);
    h.click(h.q("p"), 1);
    h.click(h.q("p"), 2);
    await wait(80);
    assertEquals(h.seen, ["toggle:p"]);
    h.detach();
  });
  await test.step("a long press toggles once", async () => {
    const h = setup();
    h.pointer(h.q("p"), "pointerdown");
    await wait(70);
    h.pointer(h.q("p"), "pointerup");
    assertEquals(h.seen, ["toggle:p"]);
    h.detach();
  });
  await test.step("items with an activation keep Enter as activation", () => {
    const h = setup();
    key(h.dom, h.q("o"), { key: "Enter" });
    assertEquals(h.seen, ["activate:o"]);
    h.detach();
  });
});

Deno.test("a pending click is dropped when its row became disabled", async () => {
  const h = await timingHarness({ holdDelayMs: 30, doubleClickDelayMs: 120 });
  h.click(h.a);
  h.pointer(h.b, "pointerdown");
  h.a.setAttribute("aria-disabled", "true");
  await wait(60);
  h.pointer(h.b, "pointerup");
  await wait(150);
  assertEquals(h.output(), ["toggle:b"]);
  h.detach();
});

Deno.test("flushing a click never opens a row of a detached list", async () => {
  const options: Parameters<typeof bindVisualItemGestures>[1] = { doubleClickDelayMs: 500 };
  const h = await timingHarness(options);
  h.detach();
  const seen: string[] = [];
  const root = h.a.parentElement!;
  options.onToggle = () => {};
  options.onActivate = (id) => {
    seen.push(id);
    root.remove();
  };
  const detach = bindVisualItemGestures(root, options);
  h.click(h.a);
  options.doubleClickDelayMs = 0;
  h.click(h.b);
  await wait(30);
  assertEquals(seen, ["a"]);
  detach();
});

Deno.test("a click separated from its pair by a hold is flushed by the next click on that item", async () => {
  const h = await timingHarness({ holdDelayMs: 30, doubleClickDelayMs: 200 });
  h.click(h.a);
  await wait(10);
  h.pointer(h.b, "pointerdown");
  await wait(50);
  h.pointer(h.b, "pointerup");
  assertEquals(h.output(), ["toggle:b"]);
  await wait(40);
  h.pointer(h.a, "pointerdown");
  h.pointer(h.a, "pointerup");
  h.click(h.a);
  assertEquals(h.output(), ["activate:a"]);
  await wait(250);
  assertEquals(h.output(), ["activate:a"]);
  h.detach();
});

async function richHarness(html: string, options: Parameters<typeof bindVisualItemGestures>[1]) {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const dom = parseHTML(`<html><body><section>${html}</section></body></html>`);
  const root = (dom.document as unknown as Document).querySelector("section")!;
  const seen: string[] = [];
  const detach = bindVisualItemGestures(root, {
    onActivate: (id) => seen.push(`activate:${id}`),
    onToggle: (id) => seen.push(`toggle:${id}`),
    ...options,
  });
  const fire = (element: Element, type: string, data: Record<string, unknown> = {}) =>
    element.dispatchEvent(
      Object.assign(
        new dom.Event(type, { bubbles: true, cancelable: true }),
        data,
      ) as unknown as Event,
    );
  const q = (selector: string) => root.querySelector(selector)!;
  return {
    seen,
    detach,
    q,
    click: (element: Element, detail = 1) => fire(element, "click", { detail }),
    key: (element: Element, k: string) => fire(element, "keydown", { key: k }),
    pointer: (element: Element, type: string) =>
      fire(element, type, {
        button: 0,
        clientX: 5,
        clientY: 5,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      }),
  };
}

Deno.test("an explicit disclosure never leaves a second pending click to reopen the item", async () => {
  const h = await richHarness(
    `<div data-visual-item="a"><button data-visual-immediate-activate>open</button></div>
     <button data-visual-item="b">B</button>`,
    { holdDelayMs: 30, doubleClickDelayMs: 300 },
  );
  const a = h.q('[data-visual-item="a"]');
  const chevron = h.q("button");
  h.click(a);
  h.pointer(h.q('[data-visual-item="b"]'), "pointerdown");
  await wait(60);
  h.pointer(h.q('[data-visual-item="b"]'), "pointerup");
  h.pointer(a, "pointerdown");
  h.pointer(a, "pointerup");
  h.click(a);
  h.click(chevron);
  h.seen.length = 0;
  await wait(400);
  assertEquals(h.seen, []);
  h.detach();
});

Deno.test("Enter rechecks the item after flushing a pending click", async () => {
  const flags: { onActivate?: () => void } = {};
  const h = await richHarness(
    `<button data-visual-item="a">A</button>
     <div role="button" tabindex="0" data-visual-item="b" data-visual-no-activate aria-pressed="false">B</div>`,
    {
      doubleClickDelayMs: 500,
      onActivate: () => flags.onActivate?.(),
    },
  );
  flags.onActivate = () => h.q('[data-visual-item="b"]').setAttribute("data-visual-no-toggle", "");
  h.click(h.q('[data-visual-item="a"]'));
  h.key(h.q('[data-visual-item="b"]'), "Enter");
  assertEquals(h.seen, []);
  h.detach();
});

Deno.test("a long press never toggles an item disabled while it was held", async () => {
  const h = await richHarness(`<button data-visual-item="a">A</button>`, { holdDelayMs: 30 });
  h.pointer(h.q("button"), "pointerdown");
  h.q("button").setAttribute("aria-disabled", "true");
  await wait(80);
  h.pointer(h.q("button"), "pointerup");
  assertEquals(h.seen, []);
  h.detach();
});

Deno.test("Space toggles a pin-only anchor but stays native on buttons", async () => {
  const h = await richHarness(
    `<a href="#x" role="button" data-visual-item="p" data-visual-no-activate aria-pressed="false">P</a>
     <button data-visual-item="n" data-visual-no-activate aria-pressed="false">N</button>`,
    {},
  );
  h.key(h.q("a"), " ");
  assertEquals(h.seen, ["toggle:p"]);
  h.seen.length = 0;
  h.key(h.q("button"), " ");
  assertEquals(h.seen, []);
  h.detach();
});

Deno.test("context-only rows and non-button roles keep native Enter, Space and detail-0 clicks", async () => {
  const h = await richHarness(
    `<div role="row" tabindex="0" data-visual-item="r" data-visual-no-activate></div>
     <div role="row" tabindex="0" data-visual-item="s" data-visual-no-activate aria-pressed="false"></div>`,
    { onActivate: undefined },
  );
  for (const row of ["[data-visual-item=r]", "[data-visual-item=s]"]) {
    assertEquals(h.key(h.q(row), "Enter"), true);
    assertEquals(h.key(h.q(row), " "), true);
    h.click(h.q(row), 0);
  }
  assertEquals(h.seen, []);
  h.detach();
});

Deno.test("auto-repeat keydown on a native pin button is cancelled", async () => {
  const { parseHTML } = await import("npm:linkedom@0.18.12");
  const h = await richHarness(
    `<button data-visual-item="n" data-visual-no-activate aria-pressed="false">N</button>`,
    {},
  );
  const dom = parseHTML("<html></html>");
  const fire = (init: Record<string, unknown>) =>
    h.q("button").dispatchEvent(
      Object.assign(
        new dom.Event("keydown", { bubbles: true, cancelable: true }),
        init,
      ) as unknown as Event,
    );
  assertEquals(fire({ key: "Enter" }), true, "the first press stays native");
  assertEquals(fire({ key: "Enter", repeat: true }), false, "repeats are cancelled");
  h.click(h.q("button"), 0);
  assertEquals(h.seen, ["toggle:n"]);
  h.detach();
});
