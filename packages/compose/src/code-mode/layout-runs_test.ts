import { assertEquals, assertNotEquals, assertRejects, assertThrows } from "@std/assert";
import { defineWidgetLayout, type WidgetLayout, WidgetLayoutError } from "@mcpview/contracts";
import { ComposeError, ErrorCode } from "../core/types/errors.ts";
import { BoardLayoutRuns } from "./layout-runs.ts";

const panels = new Map([["revenue", []], ["margin", [380, 640]]]);
const scope = "workspace:alice";
function arrangement() {
  return {
    version: 2 as const,
    order: ["margin", "revenue"],
    choices: [{ panel: "margin", width: 640 }],
    placements: [{ panel: "margin", beside: "revenue", side: "left" as const }],
  };
}

Deno.test("layout drafts are scoped, name-bound and only accept widths declared for each panel", () => {
  const runs = new BoardLayoutRuns();
  const id = "test-run";
  runs.open(scope, id, panels);
  const layout = arrangement();
  assertThrows(() => runs.stage("other", id, 1, layout));
  assertThrows(() => runs.open("other", id, panels), Error, "already registered");
  assertThrows(() =>
    runs.stage(scope, id, 1, { ...layout, choices: [{ panel: "revenue", width: 640 }] })
  );
  assertThrows(() => runs.stage(scope, id, 1, { ...layout, order: ["margin"] }));
  assertThrows(() => runs.stage(scope, id, 1, { ...layout, basket: ["October"] }));
  assertEquals(runs.stage(scope, id, 1, layout), { runId: id, revision: 1 });
  assertThrows(() => runs.selected(scope, id));
  assertThrows(() => runs.selected(scope, id, 1, "Monday"));
  runs.saved("other", id, "Monday");
  assertThrows(() => runs.selected(scope, id, 1, "Monday"));
  runs.saved(scope, id, "Monday");
  assertThrows(() => runs.selected(scope, id, 1, "Tuesday"));
  assertEquals(runs.selected(scope, id, 1, "Monday"), layout);
  const revised = { ...layout, order: ["revenue", "margin"] };
  runs.stage(scope, id, 2, revised);
  runs.stage(scope, id, 2, { ...revised, choices: [{ width: 640, panel: "margin" }] });
  assertThrows(() => runs.stage(scope, id, 2, layout), Error, "stale");
  assertThrows(() => runs.stage(scope, id, 1, layout), Error, "stale");
  assertThrows(() => runs.selected("other", id, 2, "Monday"));
  assertThrows(() => runs.selected(scope, id, 1, "Monday"));
  revised.order.reverse();
  assertNotEquals(runs.selected(scope, id, 2, "Monday")?.order, revised.order);
});

Deno.test("replays validate the saved layout against today's widths and keep a separate revision history", () => {
  const runs = new BoardLayoutRuns({ maxPendingReferences: 2 });
  const initial = arrangement();
  const restored = runs.open(scope, "first", panels, "Monday", initial);
  assertEquals(restored, initial);
  initial.choices[0].width = 380;
  assertEquals(runs.selected(scope, "first"), restored);
  const changed = new Map(panels).set("margin", [380]);
  assertEquals(runs.open(scope, "second", changed, "Monday", restored), undefined);
  runs.stage(scope, "second", 1, initial);
  assertThrows(() => runs.selected(scope, "second", 1, "Tuesday"));
  assertEquals(runs.selected(scope, "second", 1, "Monday"), initial);
  runs.open(scope, "third", panels);
  assertThrows(() => runs.stage(scope, "first", 1, initial), Error, "expired");
});

Deno.test("a lost update receipt is retried without undoing a later save in another chat", async () => {
  const runs = new BoardLayoutRuns<string>();
  for (const id of ["chat-a", "chat-b"]) {
    runs.open(scope, id, panels, "Monday");
    runs.stage(scope, id, 1, arrangement());
  }
  const writes: string[] = [];
  const update = (id: string) =>
    runs.commitUpdate(scope, id, 1, "Monday", () => {
      writes.push(id);
      return Promise.resolve("receipt-" + id);
    });
  assertEquals(await update("chat-a"), "receipt-chat-a");
  assertEquals(await update("chat-b"), "receipt-chat-b");
  assertEquals(await update("chat-a"), "receipt-chat-a");
  assertEquals(writes, ["chat-a", "chat-b"]);
});

Deno.test("concurrent retries share one write, revisions finish in order and a failed write can retry", async () => {
  const runs = new BoardLayoutRuns<number>();
  runs.open(scope, "run", panels, "Monday");
  runs.stage(scope, "run", 1, arrangement());
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const writes: number[] = [];
  const slow = () =>
    runs.commitUpdate(scope, "run", 1, "Monday", async () => {
      writes.push(1);
      started.resolve();
      await release.promise;
      return 1;
    });
  const first = slow(), duplicate = slow();
  await started.promise;
  runs.stage(scope, "run", 2, arrangement());
  const second = runs.commitUpdate(scope, "run", 2, "Monday", () => {
    writes.push(2);
    return Promise.resolve(2);
  });
  assertEquals(writes, [1]);
  release.resolve();
  assertEquals(await Promise.all([first, duplicate, second]), [1, 1, 2]);
  assertEquals(writes, [1, 2]);
  runs.stage(scope, "run", 3, arrangement());
  await assertRejects(
    () =>
      runs.commitUpdate(scope, "run", 3, "Monday", () => {
        return Promise.reject(new Error("disk unavailable"));
      }),
    Error,
    "disk unavailable",
  );
  assertEquals(await runs.commitUpdate(scope, "run", 3, "Monday", () => Promise.resolve(3)), 3);
});

Deno.test("widget panels stage, save and replay sizes from their layout", () => {
  const runs = new BoardLayoutRuns();
  const board = new Map<string, readonly number[] | WidgetLayout>([
    ["kpi", defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] })],
    ["margin", [380, 640]],
  ]);
  runs.open(scope, "run", board);
  const layout = {
    version: 2 as const,
    order: ["kpi", "margin"],
    choices: [{ panel: "margin", width: 380 }, { panel: "kpi", size: "large" as const }],
    placements: [],
  };
  assertEquals(runs.stage(scope, "run", 1, layout), { runId: "run", revision: 1 });
  runs.saved(scope, "run", "Monday");
  assertEquals(runs.selected(scope, "run", 1, "Monday"), layout);
  // A size the layout does not declare, or a size on a width panel, is refused.
  assertThrows(() =>
    runs.stage(scope, "run", 2, { ...layout, choices: [{ panel: "margin", size: "small" }] })
  );
  const smaller = new Map(board).set(
    "kpi",
    defineWidgetLayout({ kind: "stat", sizes: ["small", "medium"] }),
  );
  assertEquals(runs.open(scope, "replay", smaller, "Monday", layout), undefined);
});

Deno.test("a saved v1 layout reopens as v2, with sizes derived from its widths in place", () => {
  const runs = new BoardLayoutRuns();
  const board = new Map<string, readonly number[] | WidgetLayout>([
    ["kpi", defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] })],
    ["margin", [380, 640]],
  ]);
  const saved = {
    version: 1,
    order: ["margin", "kpi"],
    widths: [{ panel: "kpi", width: 640 }, { panel: "margin", width: 380 }],
    placements: [],
  };
  const expected = {
    version: 2 as const,
    order: ["margin", "kpi"],
    choices: [{ panel: "kpi", size: "medium" as const }, { panel: "margin", width: 380 }],
    placements: [],
  };
  assertEquals(runs.open(scope, "run", board, "Monday", saved), expected);
  assertEquals(runs.selected(scope, "run"), expected);
  // A board that still sends v1 is accepted and stored as v2.
  runs.stage(scope, "run", 1, saved);
  assertEquals(runs.selected(scope, "run", 1, "Monday"), expected);
});

Deno.test("a refused layout throws a ComposeError with the restore code, context and recovery", () => {
  const runs = new BoardLayoutRuns();
  const stat = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium"] });
  runs.open(scope, "run", new Map<string, readonly number[] | WidgetLayout>([["kpi", stat]]));
  const refused = assertThrows(
    () =>
      runs.stage(scope, "run", 1, {
        version: 2,
        order: ["kpi"],
        choices: [{ panel: "kpi", size: "large" }],
        placements: [],
      }),
    ComposeError,
  );
  assertEquals(refused.code, ErrorCode.SNAPSHOT_UNSUPPORTED_SIZE);
  assertEquals(refused.context, {
    field: "/choices/0/size",
    observed: "large",
    allowed: ["small", "medium"],
    expected: "medium",
    reason: "not_declared",
  });
  assertEquals(
    refused.recovery,
    'Restore size "medium" for this panel, or capture the layout again',
  );
  const version = assertThrows(
    () => runs.stage(scope, "run", 1, { version: 3 }),
    ComposeError,
  );
  assertEquals(version.code, ErrorCode.SNAPSHOT_VERSION_UNSUPPORTED);
  const shape = assertThrows(() => runs.stage(scope, "run", 1, { version: 2 }), ComposeError);
  assertEquals([shape.code, shape.context], [
    ErrorCode.SNAPSHOT_INVALID,
    { field: "/order", reason: "missing_field" },
  ]);
  // An invalid revision keeps the 0.18 error.
  assertThrows(() => runs.stage(scope, "run", 0, { version: 3 }), Error, "Invalid layout");
});

Deno.test("a widget panel declared by its widths cannot take a size: declare its layout", () => {
  // A 0.18 server passed the widths of every panel, widget panels included.
  const runs = new BoardLayoutRuns();
  runs.open(scope, "run", new Map([["kpi", [380, 640]], ["table", [380, 640]]]));
  const refused = assertThrows(
    () =>
      runs.stage(scope, "run", 1, {
        version: 2,
        order: ["kpi", "table"],
        choices: [{ panel: "kpi", size: "large" }],
        placements: [],
      }),
    ComposeError,
  );
  assertEquals([refused.code, refused.context], [
    ErrorCode.SNAPSHOT_UNSUPPORTED_SIZE,
    { field: "/choices/0/size", observed: "large", reason: "no_widget_layout" },
  ]);
  // Widths still stage on such a board.
  assertEquals(
    runs.stage(scope, "run", 1, {
      version: 2,
      order: ["kpi", "table"],
      choices: [{ panel: "table", width: 640 }],
      placements: [],
    }),
    { runId: "run", revision: 1 },
  );
});

Deno.test("open checks the declarations with pointers into the panel map, keyed by panel ID", () => {
  const open = (declared: Map<string, unknown>) =>
    new BoardLayoutRuns().open(
      scope,
      "run",
      declared as Map<string, readonly number[] | WidgetLayout>,
    );
  const width = assertThrows(() => open(new Map([["a", [380.5]]])), ComposeError);
  assertEquals([width.code, width.context], [
    ErrorCode.INVALID_SUPPORTED_WIDTHS,
    { field: "/a/0", reason: "not_a_positive_integer", observed: 380.5 },
  ]);
  // The panel ID is one JSON Pointer token (RFC 6901).
  const escaped = assertThrows(
    () => open(new Map([["ok", [380]], ["x/y~z", [380, 0]]])),
    ComposeError,
  );
  assertEquals(escaped.context.field, "/x~1y~0z/1");
  const blank = assertThrows(() => open(new Map([[" ", [380]]])), ComposeError);
  assertEquals([blank.code, blank.context], [
    ErrorCode.INVALID_BOARD_PANELS,
    { reason: "invalid_id", observed: " ", limit: 256, unit: "chars" },
  ]);
  // A long ID is left out of the context.
  const long = assertThrows(() => open(new Map([["p".repeat(300), [380]]])), ComposeError);
  assertEquals(long.context, { reason: "invalid_id", limit: 256, unit: "chars" });
  assertThrows(
    () => open(new Map([["kpi", { version: 1, kind: "gauge", sizes: ["small"] }]])),
    WidgetLayoutError,
  );
  // Valid declarations open without a saved layout.
  assertEquals(open(new Map([["fixed", []], ["a", [380, 640]]])), undefined);
});
