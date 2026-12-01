/** @jsxImportSource preact */
import { assertEquals, assertThrows } from "@std/assert";
import { render } from "preact";
import { PERMISSIONS, withDocument } from "../testing/surface-app-double.ts";
import { DataTable } from "./components.tsx";
import { useVisualItemGestures } from "./visual-item-gestures.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function send(target: Element, type: string, fields: Record<string, unknown> = {}) {
  const EventClass = target.ownerDocument.defaultView!.Event;
  const event = new EventClass(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(Object.assign(event, fields));
}

Deno.test({
  name: "the hook forwards timing options and follows changes without rebinding",
  permissions: PERMISSIONS,
  async fn() {
    await withDocument(async (root) => {
      const observed: string[] = [];
      function Probe({ delay }: { delay?: number }) {
        const ref = useVisualItemGestures<HTMLDivElement>({
          onActivate: (id) => observed.push(`activate:${id}`),
          onToggle: (id) => observed.push(`toggle:${id}`),
          doubleClickDelayMs: delay,
          holdDelayMs: 40,
        });
        return (
          <div ref={ref}>
            <button type="button" data-visual-item="a">A</button>
          </div>
        );
      }
      render(<Probe delay={0} />, root);
      const item = root.querySelector("button")!;
      send(item, "click", { detail: 1 });
      assertEquals(observed.splice(0), ["activate:a"]);

      render(<Probe delay={25} />, root);
      send(item, "click", { detail: 1 });
      assertEquals(observed.splice(0), []);
      await wait(70);
      assertEquals(observed.splice(0), ["activate:a"]);

      send(item, "pointerdown", {
        button: 0,
        clientX: 1,
        clientY: 1,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      });
      await wait(90);
      assertEquals(observed.splice(0), ["toggle:a"]);
      send(item, "pointerup", { pointerId: 1 });
    });
  },
});

Deno.test({
  name: "invalid hook timing options throw during render",
  permissions: PERMISSIONS,
  async fn() {
    await withDocument((root) => {
      function Probe({ delay, hold }: { delay?: number; hold?: number }) {
        useVisualItemGestures({ doubleClickDelayMs: delay, holdDelayMs: hold });
        return <div />;
      }
      assertThrows(() => render(<Probe delay={-1} />, root), RangeError, "doubleClickDelayMs");
      assertThrows(() => render(<Probe hold={0} />, root), RangeError, "holdDelayMs");
      render(null, root);
    });
  },
});

Deno.test({
  name: "DataTable forwards contextSelection timings and rows never carry aria-pressed",
  permissions: PERMISSIONS,
  async fn() {
    await withDocument((root) => {
      const observed: string[] = [];
      const draw = (doubleClickDelayMs?: number) =>
        render(
          <DataTable
            label="Parts"
            rows={["a"]}
            rowKey={(id) => id}
            selected={() => true}
            onSelect={(id) => observed.push(`select:${id}`)}
            contextSelection={{
              onToggle: (id) => observed.push(`toggle:${id}`),
              doubleClickDelayMs,
            }}
            columns={[{ id: "id", label: "Id", render: (id) => id }]}
          />,
          root,
        );
      draw(0);
      const row = root.querySelector("tbody tr")!;
      assertEquals(row.getAttribute("aria-pressed"), null);
      assertEquals(root.querySelectorAll("[aria-pressed]").length, 0);
      send(row.querySelector("td")!, "click", { detail: 1 });
      send(row.querySelector("td")!, "click", { detail: 2 });
      assertEquals(observed.splice(0), ["select:a", "select:a"]);

      assertThrows(() => draw(Number.NaN), RangeError, "doubleClickDelayMs");
      render(null, root);
    });
  },
});

Deno.test({
  name:
    "useVisualItemGestures toggles selectionMode dynamically without breaking active marquee drag",
  permissions: PERMISSIONS,
  async fn() {
    await withDocument((root) => {
      const previousDOMRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
      Object.defineProperty(globalThis, "DOMRect", {
        configurable: true,
        value: class {
          constructor(
            public x: number,
            public y: number,
            public width: number,
            public height: number,
          ) {
            Object.assign(this, {
              left: x,
              top: y,
              right: x + width,
              bottom: y + height,
            });
          }
        },
      });
      const observed: string[] = [];
      const refs = new Set<unknown>();
      function Probe({ selectionMode }: { selectionMode: boolean }) {
        const ref = useVisualItemGestures<HTMLDivElement>({
          selectionMode,
          onExitSelectionMode: () => observed.push("exit"),
          onActivate: (id) => observed.push(`activate:${id}`),
          onToggle: (id) => observed.push(`toggle:${id}`),
          onAdd: (ids) => observed.push(`add:${ids.join(",")}`),
        });
        refs.add(ref);
        return (
          <div ref={ref} data-visual-selection-surface="">
            <button type="button" data-visual-item="a" data-visual-selection-start="">A</button>
            <button type="button" data-visual-item="b" data-visual-selection-start="">B</button>
          </div>
        );
      }
      try {
        render(<Probe selectionMode={false} />, root);
        const container = root.querySelector("div")!;
        const a = root.querySelector('[data-visual-item="a"]')!;
        const b = root.querySelector('[data-visual-item="b"]')!;
        let listenerChanges = 0;
        const origAdd = container.addEventListener.bind(container);
        const origRemove = container.removeEventListener.bind(container);
        container.addEventListener = (...args: Parameters<Element["addEventListener"]>) => {
          listenerChanges += 1;
          return origAdd(...args);
        };
        container.removeEventListener = (...args: Parameters<Element["removeEventListener"]>) => {
          listenerChanges += 1;
          return origRemove(...args);
        };
        const rect = (x: number, y: number, w: number, h: number) =>
          ({ x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h }) as DOMRect;
        container.getBoundingClientRect = () => rect(0, 0, 200, 120);
        a.getBoundingClientRect = () => rect(10, 10, 80, 30);
        b.getBoundingClientRect = () => rect(10, 50, 80, 30);

        assertEquals(container.getAttribute("data-visual-selection-mode"), null);
        assertEquals(refs.size, 1);
        send(a, "click", { detail: 1 });
        assertEquals(observed.splice(0), ["activate:a"]);

        // Start a marquee drag in default mode, toggle selectionMode mid-drag, and complete drag.
        send(a, "pointerdown", {
          button: 0,
          clientX: 20,
          clientY: 20,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        });
        send(b, "pointermove", {
          button: 0,
          clientX: 60,
          clientY: 65,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        });
        render(<Probe selectionMode />, root);
        assertEquals(container.getAttribute("data-visual-selection-mode"), "true");
        assertEquals(refs.size, 1);
        assertEquals(listenerChanges, 0);
        send(b, "pointerup", {
          button: 0,
          clientX: 60,
          clientY: 65,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        });
        assertEquals(observed.splice(0), ["add:a,b"]);
        // Trailing click from marquee release is suppressed.
        send(a, "click", { detail: 1 });
        assertEquals(observed.splice(0), []);

        // Primary click now toggles at 0 ms, Escape exits selectionMode.
        send(a, "pointerdown", {
          button: 0,
          clientX: 20,
          clientY: 20,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        });
        send(a, "pointerup", {
          button: 0,
          clientX: 20,
          clientY: 20,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        });
        send(a, "click", { detail: 1 });
        assertEquals(observed.splice(0), ["toggle:a"]);
        send(a, "keydown", { key: "Escape" });
        assertEquals(observed.splice(0), ["exit"]);

        // Switching back to false removes attribute and restores 0 ms activation.
        render(<Probe selectionMode={false} />, root);
        assertEquals(container.getAttribute("data-visual-selection-mode"), null);
        assertEquals(refs.size, 1);
        assertEquals(listenerChanges, 0);
        send(a, "click", { detail: 1 });
        assertEquals(observed.splice(0), ["activate:a"]);

        // Re-entering selectionMode then unmounting cleans up the attribute.
        render(<Probe selectionMode />, root);
        assertEquals(container.getAttribute("data-visual-selection-mode"), "true");
        render(null, root);
        assertEquals(container.getAttribute("data-visual-selection-mode"), null);
      } finally {
        if (previousDOMRect) Object.defineProperty(globalThis, "DOMRect", previousDOMRect);
        else Reflect.deleteProperty(globalThis, "DOMRect");
      }
    });
  },
});

Deno.test({
  name: "DataTable forwards selectionMode and onExitSelectionMode without setting aria-pressed",
  permissions: PERMISSIONS,
  async fn() {
    await withDocument((root) => {
      const observed: string[] = [];
      render(
        <DataTable
          label="Parts"
          rows={["a"]}
          rowKey={(id) => id}
          selected={() => true}
          onSelect={(id) => observed.push(`select:${id}`)}
          contextSelection={{
            selectionMode: true,
            onExitSelectionMode: () => observed.push("exit"),
            onToggle: (id) => observed.push(`toggle:${id}`),
          }}
          columns={[{ id: "id", label: "Id", render: (id) => id }]}
        />,
        root,
      );
      const tbody = root.querySelector("tbody")!;
      const row = tbody.querySelector("tr")!;
      assertEquals(tbody.getAttribute("data-visual-selection-mode"), "true");
      assertEquals(row.getAttribute("aria-pressed"), null);
      send(row.querySelector("td")!, "click", { detail: 1 });
      send(row, "keydown", { key: "Escape" });
      assertEquals(observed.splice(0), ["toggle:a", "exit"]);
      render(null, root);
    });
  },
});
