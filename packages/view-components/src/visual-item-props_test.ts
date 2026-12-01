import { assert, assertEquals, assertFalse } from "@std/assert";
import { visualItemProps } from "./visual-item-props.ts";

Deno.test("visual item attributes keep detail, context and group selection independent", () => {
  assertEquals(
    visualItemProps({
      id: "a",
      activation: { label: "Read record", expanded: false, controls: "detail-a" },
      pinned: "mixed",
      pinnedStatusId: "status-a",
      selectionStart: false,
    }),
    {
      "data-visual-item": "a",
      "data-visual-no-activate": undefined,
      "data-visual-no-toggle": undefined,
      "data-visual-selection-start": undefined,
      "data-visual-pinned": "mixed",
      role: "button",
      tabIndex: 0,
      "aria-label": "Read record",
      "aria-describedby": "status-a",
      "aria-keyshortcuts": "Shift+Space",
      "aria-expanded": false,
      "aria-controls": "detail-a",
      title: "Read record",
    },
  );

  const contextOnly = visualItemProps({ id: "b", pinned: false });
  assertEquals(contextOnly["data-visual-item"], "b");
  assertEquals(contextOnly["data-visual-no-activate"], "");
  assertEquals(contextOnly["data-visual-no-toggle"], undefined);
  assertEquals(contextOnly["data-visual-selection-start"], "");
  assertEquals(contextOnly["data-visual-pinned"], "false");
  assertEquals(contextOnly["aria-expanded"], undefined);

  const readOnly = visualItemProps({ id: "c", activation: { label: "Read" } });
  assertEquals(readOnly["data-visual-item"], "c");
  assertEquals(readOnly["data-visual-no-toggle"], "");
  assertEquals(readOnly["data-visual-selection-start"], undefined);
  assertEquals(readOnly["data-visual-pinned"], undefined);
  assertEquals(readOnly["aria-keyshortcuts"], undefined);
  assertEquals(visualItemProps({ id: "d" })["data-visual-item"], undefined);
});

Deno.test("items that open a detail omit aria-pressed outside selectionMode", () => {
  const inputs = [
    { id: "a" },
    { id: "a", activation: { label: "Open" } },
    { id: "a", pinned: true, activation: { label: "Open" } },
    { id: "a", pinned: false, activation: { label: "Open", expanded: true } },
    { id: "a", pinned: "mixed" as const, activation: {} },
    { id: "a", pressed: true, activation: { label: "Open" } },
    { id: "a", pressed: "mixed" as const, pinnedStatusId: "s", activation: { label: "Open" } },
    { id: "a", pinned: true, activation: { label: "Open" }, selectionMode: false },
    { id: "a", activation: { label: "Open" }, selectionMode: true },
  ];
  for (const input of inputs) {
    assertFalse("aria-pressed" in visualItemProps(input), JSON.stringify(input));
  }
});

Deno.test("selectionMode exposes aria-pressed on toggleable items even with activation", () => {
  for (const state of [true, false, "mixed"] as const) {
    const props = visualItemProps({
      id: "a",
      activation: { label: "Open", expanded: false },
      pinned: state,
      pinnedStatusId: "status-a",
      selectionMode: true,
    });
    assertEquals(props["aria-pressed"], state);
    assertEquals(props["data-visual-pinned"], String(state));
    assertEquals(props["aria-describedby"], "status-a");
  }
  const pinOnly = visualItemProps({ id: "b", pinned: true, selectionMode: true });
  assertEquals(pinOnly["aria-pressed"], true);
  assertEquals(pinOnly["data-visual-pinned"], "true");
});

Deno.test("pin-only items are toggle buttons and expose aria-pressed", () => {
  for (const state of [true, false, "mixed"] as const) {
    assertEquals(visualItemProps({ id: "a", pinned: state })["aria-pressed"], state);
    assertEquals(visualItemProps({ id: "a", pressed: state })["aria-pressed"], state);
  }
  assertEquals(visualItemProps({ id: "a" })["aria-pressed"], undefined);
});

Deno.test("pinned is exposed as data-visual-pinned and pressed is a deprecated alias", () => {
  for (const state of [true, false, "mixed"] as const) {
    const pinned = visualItemProps({ id: "a", pinned: state });
    assertEquals(pinned["data-visual-pinned"], String(state));
    assertEquals(visualItemProps({ id: "a", pressed: state }), pinned);
  }
  assertEquals(
    visualItemProps({ id: "a", pinned: false, pressed: true })["data-visual-pinned"],
    "false",
  );
  assertEquals(
    visualItemProps({ id: "a", pinned: true, pressed: false })["data-visual-pinned"],
    "true",
  );
});

Deno.test("aria-describedby is emitted only when the item can toggle", () => {
  assertEquals(
    visualItemProps({ id: "a", pinned: false, pinnedStatusId: "s" })["aria-describedby"],
    "s",
  );
  assertEquals(visualItemProps({ id: "a", pinned: false })["aria-describedby"], undefined);
  const activationOnly = visualItemProps({
    id: "a",
    activation: { label: "Open" },
    pinnedStatusId: "s",
  });
  assertEquals(activationOnly["aria-describedby"], undefined);
  assert(activationOnly.role === "button");
});

Deno.test("aria-describedby is omitted so a caller's own description survives a spread", () => {
  assertEquals("aria-describedby" in visualItemProps({ id: "a", pinned: true }), false);
  assertEquals(
    "aria-describedby" in visualItemProps({ id: "a", activation: { label: "Open" } }),
    false,
  );
  const merged = { "aria-describedby": "help", ...visualItemProps({ id: "a", pinned: true }) };
  assertEquals(merged["aria-describedby"], "help");
});
