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
