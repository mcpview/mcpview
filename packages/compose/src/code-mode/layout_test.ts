import { assertEquals, assertThrows } from "@std/assert";
import {
  defineWidgetLayout,
  WIDGET_KINDS,
  WIDGET_SIZES,
  type WidgetLayout,
  WidgetLayoutError,
  type WidgetSize,
} from "@mcpview/contracts";
import { ComposeError, ErrorCode } from "../core/types/errors.ts";
import {
  isPanelLayoutSnapshot,
  PANEL_LAYOUT_RESTORE_CODES,
  type PanelRestoreTarget,
  validatePanelLayoutRestore,
} from "./layout.ts";

const stat = defineWidgetLayout({ kind: "stat", sizes: ["small", "medium", "large"] });
const chart = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });
const board: PanelRestoreTarget[] = [
  { id: "kpi", layout: stat },
  { id: "trend", layout: chart },
  { id: "table", supportedWidths: [380, 580, 820] },
];

function v2(patch: Record<string, unknown> = {}) {
  return {
    version: 2,
    order: ["kpi", "trend", "table"],
    choices: [
      { panel: "kpi", size: "large" },
      { panel: "table", width: 580 },
      { panel: "trend", size: "small" },
    ],
    placements: [{ panel: "trend", beside: "kpi", side: "right" }],
    ...patch,
  };
}

function v1(patch: Record<string, unknown> = {}) {
  return {
    version: 1,
    order: ["table", "kpi", "trend"],
    widths: [
      { panel: "kpi", width: 640 },
      { panel: "table", width: 820 },
      { panel: "trend", width: 960 },
    ],
    placements: [{ panel: "kpi", beside: "table", side: "below" }],
    ...patch,
  };
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen);
}

function refusal(snapshot: unknown, targets: PanelRestoreTarget[] = board) {
  const result = validatePanelLayoutRestore(snapshot, targets);
  return result.ok ? undefined : [result.code, result.context];
}

Deno.test("a v2 snapshot that fits the board comes back unchanged, as a frozen copy", () => {
  const input = v2();
  const result = validatePanelLayoutRestore(input, board);
  assertEquals(result as unknown, { ok: true, snapshot: input });
  if (!result.ok) throw new Error("unreachable");
  assertEquals(result.snapshot === (input as unknown), false);
  assertEquals(isDeepFrozen(result), true);
  assertEquals(Object.keys(result.snapshot), ["version", "order", "choices", "placements"]);
});

Deno.test("the order of choices is kept: widths and sizes share one list", () => {
  // The order is the priority of the choices when two grown panels compete for space.
  for (
    const choices of [
      [{ panel: "table", width: 580 }, { panel: "kpi", size: "large" }],
      [{ panel: "kpi", size: "large" }, { panel: "table", width: 580 }],
    ]
  ) {
    const result = validatePanelLayoutRestore(v2({ choices }), board);
    assertEquals(result.ok ? result.snapshot.choices as unknown : undefined, choices);
  }
});

Deno.test("v1 migrates to v2 deterministically: sizes derive from widths, stat 640 is medium", () => {
  const first = validatePanelLayoutRestore(v1(), board);
  assertEquals(first, {
    ok: true,
    snapshot: {
      version: 2,
      order: ["table", "kpi", "trend"],
      // Migrated entries stay where they were.
      choices: [
        { panel: "kpi", size: "medium" },
        { panel: "table", width: 820 },
        { panel: "trend", size: "large" },
      ],
      placements: [{ panel: "kpi", beside: "table", side: "below" }],
    },
  });
  // Same input, same bytes.
  const second = validatePanelLayoutRestore(JSON.parse(JSON.stringify(v1())), board);
  assertEquals(JSON.stringify(second), JSON.stringify(first));
  // A migrated snapshot validates to itself.
  if (!first.ok) throw new Error("unreachable");
  assertEquals(validatePanelLayoutRestore(first.snapshot, board), first);
});

Deno.test("v1 migration keeps a width chosen before a migrated size in first place", () => {
  const result = validatePanelLayoutRestore(
    v1({
      widths: [{ panel: "table", width: 580 }, { panel: "kpi", width: 380 }],
      placements: [],
    }),
    board,
  );
  assertEquals(result.ok ? result.snapshot.choices : undefined, [
    { panel: "table", width: 580 },
    { panel: "kpi", size: "small" },
  ]);
});

Deno.test("a v2 width on a widget panel migrates in place to the matching size", () => {
  const result = validatePanelLayoutRestore(
    v2({ choices: [{ panel: "trend", width: 960 }, { panel: "table", width: 380 }] }),
    board,
  );
  assertEquals(result.ok ? result.snapshot.choices : undefined, [
    { panel: "trend", size: "large" },
    { panel: "table", width: 380 },
  ]);
});

Deno.test("a version 3 snapshot is SNAPSHOT_VERSION_UNSUPPORTED", () => {
  const result = validatePanelLayoutRestore(v2({ version: 3, extra: true }), board);
  assertEquals(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assertEquals(result.code, "SNAPSHOT_VERSION_UNSUPPORTED");
  // `expected` is the version capturePanelLayout writes; the recovery names both versions read.
  assertEquals(result.context, { field: "/version", observed: 3, expected: 2 });
  assertEquals(result.recovery.includes("versions 1 and 2"), true);
  assertEquals(isDeepFrozen(result), true);
  for (const version of [0, "2", null]) {
    const refused = validatePanelLayoutRestore(v2({ version }), board);
    assertEquals(refused.ok ? undefined : refused.code, "SNAPSHOT_VERSION_UNSUPPORTED");
  }
});

Deno.test("a panel that left the board is SNAPSHOT_UNKNOWN_PANEL and the snapshot is not applied", () => {
  assertEquals(refusal(v2({ order: ["kpi", "gone", "trend", "table"] })), [
    "SNAPSHOT_UNKNOWN_PANEL",
    { field: "/order/1", observed: "gone", reason: "not_on_board" },
  ]);
  // A board panel the snapshot does not list is expected, not observed.
  assertEquals(refusal(v2({ order: ["kpi", "trend"], choices: [], placements: [] })), [
    "SNAPSHOT_UNKNOWN_PANEL",
    { field: "/order", expected: "table", reason: "not_in_snapshot" },
  ]);
});

Deno.test("panel IDs longer than 64 characters are left out of the context", () => {
  const long = "x".repeat(200);
  assertEquals(refusal({ version: 2, order: [long], choices: [], placements: [] }), [
    "SNAPSHOT_UNKNOWN_PANEL",
    { field: "/order/0", reason: "not_on_board" },
  ]);
  assertEquals(
    refusal({ version: 2, order: ["kpi"], choices: [], placements: [] }, [
      { id: "kpi" },
      { id: long },
    ]),
    ["SNAPSHOT_UNKNOWN_PANEL", { field: "/order", reason: "not_in_snapshot" }],
  );
});

Deno.test("a size removed from the layout is SNAPSHOT_UNSUPPORTED_SIZE with the nearest size", () => {
  const smaller = [
    { id: "kpi", layout: stat },
    { id: "trend", layout: defineWidgetLayout({ kind: "chart", sizes: ["small", "medium"] }) },
    { id: "table", supportedWidths: [380, 580, 820] },
  ];
  const result = validatePanelLayoutRestore(
    v2({ choices: [{ panel: "kpi", size: "large" }, { panel: "trend", size: "large" }] }),
    smaller,
  );
  assertEquals(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assertEquals(result.code, "SNAPSHOT_UNSUPPORTED_SIZE");
  assertEquals(result.context, {
    field: "/choices/1/size",
    observed: "large",
    allowed: ["small", "medium"],
    expected: "medium",
    reason: "not_declared",
  });
  assertEquals(result.recovery.includes('"medium"'), true);
});

Deno.test("unsupported widths name the nearest declared width, or size for a widget panel", () => {
  const cases: [unknown, PanelRestoreTarget[], Record<string, unknown>, string][] = [
    [
      v2({ choices: [{ panel: "table", width: 640 }] }),
      board,
      { field: "/choices/0/width", observed: 640, expected: 580, reason: "not_declared" },
      "Restore width 580",
    ],
    // A width on a panel that now has a layout must match a preset width. The nearest preset
    // gives a size, since the panel takes a size.
    [
      v1({ widths: [{ panel: "kpi", width: 500 }] }),
      board,
      {
        field: "/widths/0/width",
        observed: 500,
        allowed: ["small", "medium", "large"],
        expected: "small",
        reason: "not_declared",
      },
      'Restore size "small"',
    ],
    [
      v2({ choices: [{ panel: "trend", width: 700 }] }),
      board,
      {
        field: "/choices/0/width",
        observed: 700,
        allowed: ["small", "medium", "large"],
        expected: "medium",
        reason: "not_declared",
      },
      'Restore size "medium"',
    ],
    [
      v2({ choices: [{ panel: "table", size: "small" }] }),
      board,
      { field: "/choices/0/size", observed: "small", reason: "no_widget_layout" },
      "no longer declares a widget layout",
    ],
    [
      v2({ order: ["kpi", "trend", "note"], choices: [{ panel: "note", width: 380 }] }),
      [{ id: "kpi", layout: stat }, { id: "trend", layout: chart }, { id: "note" }],
      { field: "/choices/0/width", observed: 380, reason: "no_declared_sizes" },
      "no longer declares sizes",
    ],
  ];
  for (const [snapshot, targets, context, recovery] of cases) {
    const result = validatePanelLayoutRestore(snapshot, targets);
    assertEquals(result.ok ? undefined : [result.code, result.context], [
      "SNAPSHOT_UNSUPPORTED_SIZE",
      context,
    ]);
    assertEquals(result.ok ? undefined : result.recovery.includes(recovery), true, recovery);
  }
});

Deno.test("restored sizes are always sizes of the current layout", () => {
  const subsets = (1 << WIDGET_SIZES.length) - 1;
  for (const kind of WIDGET_KINDS) {
    for (let mask = 1; mask <= subsets; mask++) {
      const sizes = WIDGET_SIZES.filter((_, index) => mask & (1 << index));
      const layout: WidgetLayout = defineWidgetLayout({ kind, sizes });
      for (const size of WIDGET_SIZES) {
        const result = validatePanelLayoutRestore(
          { version: 2, order: ["w"], choices: [{ panel: "w", size }], placements: [] },
          [{ id: "w", layout }],
        );
        if (result.ok) {
          assertEquals(
            result.snapshot.choices.every((item) => "size" in item && sizes.includes(item.size)),
            true,
          );
        } else {
          assertEquals(result.code, "SNAPSHOT_UNSUPPORTED_SIZE");
          assertEquals(sizes.includes(result.context.expected as WidgetSize), true);
        }
      }
    }
  }
});

Deno.test("malformed snapshots are SNAPSHOT_INVALID with a pointer and a reason", () => {
  const { choices: _choices, ...withoutChoices } = v2();
  const cases: [unknown, Record<string, unknown>][] = [
    [null, { reason: "not_an_object" }],
    [[], { reason: "not_an_object" }],
    [v2({ context: "October" }), { field: "/context", reason: "unknown_field" }],
    [withoutChoices, { field: "/choices", reason: "missing_field" }],
    [v2({ widths: [], sizes: [] }), { field: "/widths", reason: "unknown_field" }],
    [v2({ order: [] }), { field: "/order", reason: "empty" }],
    [v2({ order: "kpi" }), { field: "/order", reason: "not_a_list" }],
    [v2({ order: ["kpi", "kpi", "table"] }), { field: "/order/1", reason: "duplicate_panel" }],
    [v2({ order: ["kpi", "", "table"] }), { field: "/order/1", reason: "invalid_id" }],
    [
      v2({ order: Array.from({ length: 129 }, (_, i) => `p${i}`), choices: [] }),
      { field: "/order", reason: "too_many" },
    ],
    [v2({ choices: {} }), { field: "/choices", reason: "not_a_list" }],
    [v2({ choices: ["kpi"] }), { field: "/choices/0", reason: "not_an_object" }],
    [v2({ choices: [{ panel: "table", width: 1.5 }] }), {
      field: "/choices/0/width",
      reason: "invalid_width",
      observed: 1.5,
    }],
    [v2({ choices: [{ panel: "else", width: 380 }] }), {
      field: "/choices/0/panel",
      reason: "unlisted_panel",
    }],
    [v2({ choices: [{ panel: "table" }] }), {
      field: "/choices/0/width",
      reason: "missing_field",
    }],
    [v2({ choices: [{ panel: "kpi", size: "huge" }] }), {
      field: "/choices/0/size",
      reason: "invalid_size",
      observed: "huge",
    }],
    [v2({ choices: [{ panel: "kpi", size: "small" }, { panel: "kpi", size: "large" }] }), {
      field: "/choices/1/panel",
      reason: "duplicate_panel",
    }],
    [v2({ choices: [{ panel: "kpi", width: 640 }, { panel: "kpi", size: "medium" }] }), {
      field: "/choices/1/panel",
      reason: "duplicate_panel",
    }],
    [v2({ choices: [{ panel: "kpi", width: 640, size: "medium" }] }), {
      field: "/choices/0",
      reason: "width_and_size",
    }],
    [v2({ choices: [{ panel: "kpi", size: "medium", extra: 1 }] }), {
      field: "/choices/0/extra",
      reason: "unknown_field",
    }],
    [v2({ placements: [{ panel: "trend", beside: "kpi", side: "top" }] }), {
      field: "/placements/0/side",
      reason: "invalid_side",
      observed: "top",
    }],
    [v2({ placements: [{ panel: "trend", beside: "kpi", side: "right", extra: 1 }] }), {
      field: "/placements/0/extra",
      reason: "unknown_field",
    }],
    [
      v2({
        placements: [
          { panel: "trend", beside: "kpi", side: "right" },
          { panel: "kpi", beside: "trend", side: "below" },
        ],
      }),
      { field: "/placements", reason: "cyclic_placement" },
    ],
    // v1 has no choices and no sizes.
    [v1({ choices: [] }), { field: "/choices", reason: "unknown_field" }],
    [v1({ widths: [{ panel: "kpi", size: "small" }] }), {
      field: "/widths/0/size",
      reason: "unknown_field",
    }],
  ];
  for (const [snapshot, context] of cases) {
    assertEquals(refusal(snapshot), ["SNAPSHOT_INVALID", context], JSON.stringify(context));
    assertEquals(isPanelLayoutSnapshot(snapshot), false);
  }
});

Deno.test("an unknown field name is escaped as a JSON Pointer token (RFC 6901)", () => {
  assertEquals(refusal({ ...v2(), "x/y~z": 1 }), [
    "SNAPSHOT_INVALID",
    { field: "/x~1y~0z", reason: "unknown_field" },
  ]);
  assertEquals(refusal(v2({ choices: [{ panel: "kpi", size: "small", "a/b": 1 }] })), [
    "SNAPSHOT_INVALID",
    { field: "/choices/0/a~1b", reason: "unknown_field" },
  ]);
});

Deno.test("isPanelLayoutSnapshot accepts the shape of both versions", () => {
  assertEquals(isPanelLayoutSnapshot(v1()), true);
  assertEquals(isPanelLayoutSnapshot(v2()), true);
  // v1 has no choices; v2 requires them.
  assertEquals(isPanelLayoutSnapshot({ ...v1(), choices: [] }), false);
  assertEquals(isPanelLayoutSnapshot({ ...v2(), version: 1 }), false);
});

Deno.test("invalid board panels throw before any snapshot is read", () => {
  const duplicate = assertThrows(
    () => validatePanelLayoutRestore(v2(), [{ id: "kpi" }, { id: "kpi" }]),
    ComposeError,
  );
  assertEquals(duplicate.code, ErrorCode.INVALID_BOARD_PANELS);
  assertEquals(duplicate.context, { field: "/1/id", reason: "duplicate_id" });
  const blank = assertThrows(() => validatePanelLayoutRestore(v2(), [{ id: " " }]), ComposeError);
  assertEquals(blank.context, {
    field: "/0/id",
    reason: "invalid_id",
    observed: " ",
    limit: 256,
    unit: "chars",
  });
  const notAList = assertThrows(
    () => validatePanelLayoutRestore(v2(), {} as unknown as PanelRestoreTarget[]),
    ComposeError,
  );
  assertEquals(notAList.context, { reason: "not_a_list" });
  const mismatch = assertThrows(
    () => validatePanelLayoutRestore(v2(), [{ id: "kpi", layout: stat, supportedWidths: [380] }]),
    ComposeError,
  );
  assertEquals(mismatch.code, ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH);
  assertEquals(mismatch.context.field, "/0/supportedWidths");
  assertThrows(
    () =>
      validatePanelLayoutRestore(v2(), [{
        id: "kpi",
        layout: { version: 1, kind: "gauge", sizes: ["small"] } as unknown as WidgetLayout,
      }]),
    WidgetLayoutError,
  );
});

Deno.test("the restore codes are a frozen list, and each is a ComposeError code", () => {
  assertEquals(PANEL_LAYOUT_RESTORE_CODES, [
    "SNAPSHOT_INVALID",
    "SNAPSHOT_VERSION_UNSUPPORTED",
    "SNAPSHOT_UNKNOWN_PANEL",
    "SNAPSHOT_UNSUPPORTED_SIZE",
  ]);
  assertEquals(Object.isFrozen(PANEL_LAYOUT_RESTORE_CODES), true);
  // BoardLayoutRuns.stage throws a refused snapshot as a ComposeError with the same code.
  for (const code of PANEL_LAYOUT_RESTORE_CODES) {
    assertEquals((ErrorCode as Record<string, string>)[code], code);
  }
});
