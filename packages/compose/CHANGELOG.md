# Changelog

All notable changes to `@mcpview/compose` (published as `@casys/mcp-compose` up to 0.9.1) will be
documented in this file.

## [Unreleased]

## [0.19.0] - 2026-12-05

The board renders the presets of a widget layout: resize stops, height ceilings and the size host
context. Layout snapshots move to version 2, which stores sizes. Viewers that declare only
`supportedWidths`, or no size, render and resize as in 0.18.0.

### Migration

- A server that registers dashboard runs with `BoardLayoutRuns` must declare each panel whose viewer
  has a widget layout with that layout (`child.layout`), not with its widths
  (`resolveSupportedWidths(child)`, as the 0.18.0 README showed). The board now saves a size for
  such a panel, and `stage` refuses a size for a panel declared with widths: it throws
  `SNAPSHOT_UNSUPPORTED_SIZE` with `reason: "no_widget_layout"`. Panels without a layout keep their
  widths.
- `BoardLayoutRuns.open`, `stage`, `selected` and `commitUpdate` now return or pass
  `PanelLayoutSnapshotV2` instead of the 0.18.0 `PanelLayoutSnapshot` (now the union of both
  versions). `capturePanelLayout` returns `PanelLayoutSnapshotV2`. Code that reads `widths` from
  these values reads `choices` instead.
- `BoardLayoutRuns.stage` throws a refused snapshot as a `ComposeError` (a `TypeError`) with a
  `SNAPSHOT_*` code, instead of `Error("Invalid layout for this dashboard execution.")`. An invalid
  revision still throws that `Error`.
- `BoardLayoutRuns.open` checks the panel declarations before anything else, also without a saved
  layout. It throws `INVALID_BOARD_PANELS` for a panel ID that is blank, longer than 256 characters
  or contains a control character (0.18.0 accepted such IDs, but could never restore or stage a
  layout for them), and `INVALID_SUPPORTED_WIDTHS` for a width that is not a positive safe integer.

### Added

- Panels of viewers with a widget layout get `data-compose-kind` and `data-compose-sizes` (the JSON
  of `widgetLayoutPresets(layout)`) in the `split`, `grid`, `stack` and area layouts. Tabs do not.
  The renderer never chooses a size.
- Resize controls for these panels: every stop is a preset, in size order. Arrow keys, Home and End
  step through the presets that fit the board, and there is no return to the template width. A
  pointer stop sits at the preset width and maximum height, so pulling the corner down changes stat
  `medium` to `large` at 640 px. The skeleton shows the preset width and maximum height, and carries
  `data-compose-preview-size`. A layout with one size has no handle.
- `data-compose-size` holds the applied size. On a board too narrow for the chosen size, the largest
  smaller size that fits is applied, and the attribute is removed when none fits. The board
  dispatches `compose-panel-size-change` when an applied size changes. The event bus reads the
  attribute with `getAttribute`.
- Height ceiling per preset: a viewer with a layout is capped at the `maxHeight` of its preset
  instead of 2400 px. The first report above it, per viewer and size, logs
  `{ code: "VIEWER_CEILING_REACHED", field: "/children/<i>/layout", observed, limit, unit: "px" }`.
  The last reported height is applied again when the size changes.
- `hostContext` and `ui/notifications/host-context-changed` carry `containerDimensions.maxHeight`
  from the preset and the `io.mcpview.widget-size/v1` key. Its value is
  `{ version: 1, kind, size, width, maxHeight }`, as built by `defineWidgetSizeContext`. Before a
  size is chosen, the size is the preset nearest the viewer width: the wider one on a tie, the
  smaller size at a shared width.
- `ui/notifications/size-changed` heights that are not positive finite numbers are ignored. For a
  viewer with a layout, Compose logs
  `{ code: "VIEWER_HEIGHT_INVALID", field: "/children/<i>", reason, observed? }` once per viewer and
  reason (`not_a_number`, `not_finite`, `not_positive`).
- An invalid `data-compose-sizes` or `data-compose-kind` logs
  `{ code: "PANEL_SIZES_INVALID", field, reason }` and the panel keeps its widths. `field` is
  `/children/<i>/layout`, `/children/<i>/layout/kind` or `/children/<i>/layout/sizes/<j>`.
- In these logs `field` is a JSON Pointer into the descriptor given to `renderComposite`, and `<i>`
  is the index of the viewer in `descriptor.children`.
- Gap token `widget` (`UiLayoutGap`): a 10 px gap and padding, the widget gutter
  (`WIDGET_GUTTER_PX`). Opt-in; the default stays `normal` (8 px).
- `PanelLayoutSnapshotV2` (`version: 2`, with one ordered `choices` list of `{ panel, width }` and
  `{ panel, size }` entries), `PanelLayoutSnapshotV1`, `PanelChoice`, `PanelSizeChoice`,
  `PanelWidthChoice`, `PanelPlacement` and `PANEL_LAYOUT_SNAPSHOT_VERSION` (2).
  `PanelLayoutSnapshot` is now the union of both versions. The order of `choices` is the order in
  which the user first resized each panel: when two grown panels need the same space, the earlier
  choice keeps it, as in version 1.
- `validatePanelLayoutRestore(snapshot, panels)` checks a snapshot against the board panels
  (`PanelRestoreTarget`: `{ id, layout?, supportedWidths? }`) and returns a frozen version 2
  snapshot or `{ ok: false, code, context, recovery }`. Codes, in `PANEL_LAYOUT_RESTORE_CODES`:
  `SNAPSHOT_INVALID`, `SNAPSHOT_VERSION_UNSUPPORTED`, `SNAPSHOT_UNKNOWN_PANEL`,
  `SNAPSHOT_UNSUPPORTED_SIZE`. Version 1 is migrated without changing the order of choices: a width
  on a panel that now declares a layout becomes the size whose preset has that width, the smaller
  size when two presets share it. For a value no longer declared, `context.expected` names the
  nearest one (a size for a panel with a layout, with `allowed`); nothing is applied. A snapshot
  whose panels differ from the board is refused as a whole.
- `ErrorCode.INVALID_BOARD_PANELS`, thrown by `validatePanelLayoutRestore` and
  `BoardLayoutRuns.open` for invalid panels. Context: `field`, `reason` (`not_a_list`,
  `not_an_object`, `invalid_id`, `duplicate_id`), and for `invalid_id` `limit: 256`, `unit: "chars"`
  and `observed` for an ID of at most 64 characters.
- `ErrorCode.SNAPSHOT_INVALID`, `SNAPSHOT_VERSION_UNSUPPORTED`, `SNAPSHOT_UNKNOWN_PANEL` and
  `SNAPSHOT_UNSUPPORTED_SIZE`, thrown by `BoardLayoutRuns.stage` with the context and recovery of
  `validatePanelLayoutRestore`.
- `PanelSizeDeclarations`: `BoardLayoutRuns.open` takes declared widths or a widget layout per
  panel. Pointers in its errors read the map as an object keyed by panel ID: `/<panel ID>/<index>`,
  with the ID escaped as a JSON Pointer token.
- The board entry point re-exports the snapshot types, `validatePanelLayoutRestore` and the codes.

### Changed

- `capturePanelLayout` writes version 2. `restorePanelLayout` reads versions 1 and 2 through
  `validatePanelLayoutRestore`, and still returns a boolean.
- `BoardLayoutRuns.open`, `stage`, `selected` and `commitUpdate` validate with
  `validatePanelLayoutRestore` and return or store version 2. A version 1 layout is accepted and
  migrated. See Migration above.
- The panel layout controls expose `read()` with `choices`, `layout(panel)`, `widths(panel)` and
  `restore(choices, placements)`. The internal `supports(panel, width)` is removed.

## [0.18.0] - 2026-12-05

Compose now reads and carries the widget layout of each viewer, as defined by `@mcpview/contracts`
0.3.0 (`{ version: 1, kind, sizes }`). Rendering does not change in this release: a layout only
gives the panel its resize widths. Resize stops and height ceilings per preset are not applied yet.
Viewers that declare only `supportedWidths` behave as in 0.17.0.

### Added

- Dependency on `@mcpview/contracts@^0.3.0` (JSR and npm). The npm job of the publish workflow now
  waits for the view family job, which publishes contracts.
- `layout?: WidgetLayout` on `CollectedUiResource`, on the collector options (`collect` and
  `collectFromSdk`), on `McpToolDeclaration` (manifests), on `SnippetPanelView` (local Code Mode
  view adapters) and on `SnippetViewDeclaration` (views declared under `io.mcpview/views`). The
  collector parses it with `parseWidgetLayout` and stores it in canonical form. `composeDashboard`
  passes the manifest tool's layout to its panel, and `composeSnippetBoard` takes the layout from
  the same declaration as the widths: the chosen view, else the adapter, else the default view.
- `uiMeta({ layout })` writes the layout to `_meta.ui.layout`, for MCP Apps hosts that read tool
  metadata. Compose itself does not read sizes from tool results, as for `supportedWidths`.
- `resolveSupportedWidths({ layout, supportedWidths })`: the widths a viewer offers. With a layout,
  the distinct widths of its presets (`widgetLayoutWidths`); without one, `supportedWidths`. The
  renderer derives `data-compose-widths` from it.
- `ComposeError` (`code`, `detail`, `context`, `recovery`, `toJSON()`, a `TypeError`) and two codes:
  - `ErrorCode.WIDGET_LAYOUT_WIDTHS_MISMATCH`: a viewer declares both a layout and
    `supportedWidths`, and the widths differ. The collector, `composeSnippetBoard`,
    `renderComposite` and `resolveSupportedWidths` throw it. Context: `field`, `expected` (layout
    widths), `observed` (declared widths).
  - `ErrorCode.INVALID_SUPPORTED_WIDTHS`: `supportedWidths` is not an array of positive safe
    integers. The collector throws it, and so do the functions above when the widths stand next to a
    layout. Context: `field`, `reason` (`not_an_array` or `not_a_positive_integer`), and `observed`
    for a JSON scalar.
  - `field` is a JSON Pointer into the argument: `/supportedWidths` for the collector options and
    `resolveSupportedWidths`, `/children/<i>/supportedWidths` for `renderComposite`. For an adapter
    view, `composeSnippetBoard` names the panel in `detail`.
  - `validateManifest` reports the mismatch as
    `tools[i].supportedWidths: WIDGET_LAYOUT_WIDTHS_MISMATCH: ...` and an invalid layout as
    `tools[i].layout: <contracts code>: ...`. `validateTemplate` reports the same issues for each
    called tool that declares a layout, so `composeDashboard` refuses a manifest built in code
    before starting any server (`TEMPLATE_PARSE_ERROR`).
- `inspectSnippetViews(result)` returns `{ views, issues }`: the views `readSnippetViews` keeps, and
  the issues (`code`, `context`, `recovery`) in declaration order: one per invalid or repeated entry
  among the first 16 (`WIDGET_VIEW_INVALID`, `WIDGET_VIEW_WIDTHS_MISMATCH`,
  `WIDGET_VIEW_DUPLICATE_NAME`), then one `WIDGET_VIEWS_TOO_MANY` issue for the entries after the
  16th. Types `SnippetViewIssue` and `SnippetViewsInspection`.
- Re-exports from `@mcpview/contracts` on the root and `./core` entry points: `WidgetLayout`,
  `defineWidgetLayout`, `WIDGET_SIZE_CONTEXT_KEY` and `WidgetLayoutError`.

### Changed

- `validateSnippetViews`, `readSnippetViews` and `isSnippetViewDeclaration` delegate to the declared
  views readers of `@mcpview/contracts`.
  - `validateSnippetViews` (and so `registerSnippetProvider`) throws `WidgetLayoutError` instead of
    a plain `TypeError`. It is still a `TypeError`; the message now starts with a code such as
    `WIDGET_VIEW_DUPLICATE_NAME` or `WIDGET_VIEWS_TOO_MANY` instead of the former prose.
  - `readSnippetViews` still leaves out invalid entries, entries after the 16th and repeated names
    without throwing, because a result comes from another server. Use `inspectSnippetViews` to see
    what was left out.
  - A view whose `layout` is invalid, or whose `supportedWidths` differs from its layout widths, is
    now invalid. Before 0.18.0 Compose ignored the `layout` field.
  - Returned declarations are now frozen. As before, they keep only the known fields (`name`,
    `resourceUri`, `title`, `layout`, `supportedWidths`).
- `SnippetViewDeclaration` is now derived from `DeclaredWidgetView` of `@mcpview/contracts`. Its
  `resourceUri` stays typed `string`, so existing declarations still compile. Its `supportedWidths`
  is declared in Compose and is not deprecated, unlike `DeclaredWidgetView.supportedWidths` in
  contracts.
- The collector throws `ComposeError` with code `INVALID_SUPPORTED_WIDTHS` for invalid
  `supportedWidths`, instead of a plain `TypeError`. It is still a `TypeError`, and the former
  message follows the code:
  `INVALID_SUPPORTED_WIDTHS: supportedWidths must be an array of positive
  safe integers. Recovery: ...`.
  This also applies to the views that `composeSnippetBoard` gets from `resolveView`.
- `parseManifest` returns tool layouts in canonical form. A manifest without layouts is returned as
  parsed.
- `CASYS_COMPONENT_CATALOG_CAPABILITY_KEY` and `CASYS_SURFACE_CONTEXT_KEY` (`./host`) are
  re-exported from `@mcpview/contracts` instead of being defined twice. Values are unchanged.
- The CAD and print estimate example (`examples/multi-mcp-snippets/ui`) reads each panel's widths
  with `resolveSupportedWidths`, so a view with only a layout gets its widths. Its Bun build and
  tests resolve `@mcpview/contracts` to the repository sources.

### Deprecated

- `SNIPPET_VIEWS_META_KEY`: import `DECLARED_WIDGET_VIEWS_META_KEY` from `@mcpview/contracts`. The
  value is the same (`io.mcpview/views`).

## [0.17.0] - 2026-12-03

### Added

- Code Mode execution receipts (`SnippetChainExecutionReceipt`, `SnippetCallReceipt`,
  `SnippetExecutionPanel`, `SnippetChainCompletion`, `SnippetChainMode`, `canonicalJson`),
  `onComplete` hook, `RECEIPT_FAILED` error code, and `timeoutMs` option on `createSnippetChain`
  (#76).

## [0.16.0] - 2026-12-03

### Added

- Code Mode panel views: a snippet provider declares the widget views that render a result (`views`
  on `registerSnippetProvider` definitions, result metadata `io.mcpview/views`). A program shows one
  receipt in several widgets with `api.panel(receipt.id, { view, title })`, which now returns the
  panel ID (the receipt ID for the default view, `<receiptId>~<view>` otherwise). Execute results
  report `receiptId` and `view` for each panel. The board mounts the chosen view ahead of
  `resolveView` adapters, uses its declared `supportedWidths`, and drops views the result does not
  declare.
- Configurable `connectTimeoutMs` and `callTimeoutMs` options on `connectSnippetProviders` (defaults
  15,000 ms and 25,000 ms, validated as positive safe integers).

## [0.15.1] - 2026-12-01

### Fixed

- **Fluid neighbor reflow beside resized panels**: `createPanelReflow` no longer treats unchosen
  fluid panels as rigid at their pre-reflow pixel width. Widening a sibling on a dense board (e.g.
  `584px -> 640px` in a `1200px` row) now lets an unchosen neighbor flex into the remaining row
  width down to its declared minimum width instead of prematurely wrapping to row 2, and shrinking a
  panel lets the fluid neighbor expand into the freed space.
- **Return to authored fluid (`auto`) width**: `installPanelResizing` preserves each panel's natural
  authored width as an `"auto"` snap stop for both pointer dragging and keyboard resizing. Dragging
  or stepping back to `"auto"` clears the panel's fixed width choice (`choices.delete(panel)`) and
  restores balanced fluid sizing instead of staying stuck at a preset stop.
- **Hole-free layout after moving a resized panel**: swapping or moving a widened panel with a
  wrapped row-2 neighbor now compacts rows densely in visual reading order instead of leaving an
  empty leading column on row 1.

## [0.15.0] - 2026-12-01

### Added

- `@mcpview/compose/code-mode/sandbox`: the Code Mode sandbox for another package's own vocabulary.
  `runSandboxProgram(code, surface, invoke, signal, options)` runs a program against a
  `SandboxSurface` the host declares: the name of the object the program receives, JSON constants
  and a closed table of operations with named budgets. Compose's chain declares `api` and its four
  operations on the same sandbox. See ADR 0007.
- Operation options: `start: "on-call"` sends a call as soon as the program makes it, and its
  failure ends the run before any later call; `resultArguments: "reference"` passes an earlier
  result as a `SandboxResultReference` to the call that produced it, and `returnedResult` set to
  `"reference"` on the surface reports a returned result the same way. Results of such a surface are
  frozen before the program receives them. The host callback receives an identifier with each call.
- `SandboxHostError(code, message, recovery)`: an error in the host's own vocabulary. The program
  reads it in a `catch`; if it does not handle it, the run rejects with the host's original object.
  It cannot take a code the sandbox itself throws into a program, such as `OPERATION_FAILED`.
- The `irreversible(operation, args)` option marks a call whose effect cannot be undone, such as an
  approved write. The wall limit does not cut it: the wall clock stops while it runs, and a call
  that arrives after the limit is not sent. Once the host has completed it, a result that cannot be
  handed to the program (too large, not JSON, no memory left) ends the run, where another call gets
  an error the program can catch.
- The `onUnsentCalls(calls)` option: when a program finished normally with calls it did not wait
  for, the host is told which ones, in the order they were made, and decides. It returns to let the
  program's value stand, or throws to fail the run with its own error.
- `SandboxResourceLimits`, `SANDBOX_RESOURCE_LIMITS` and `resolveSandboxResourceLimits`: the five
  resource limits of a program (CPU time, wall time, memory, stack, value length), which the public
  sandbox takes as `limits`. Call counts are the budgets of the surface; `SandboxLimits` and
  `CODE_MODE_LIMITS` keep their shape for the chain.
- `@mcpview/compose/code-mode/sandbox-worker` (`serveSandboxWorker`) and the `worker` option, for a
  host bundled into one file: it ships the worker as a second file, whose entry calls
  `serveSandboxWorker`, names that file in the option, and copies the engine's
  `emscripten-module.wasm` next to its bundle. The README says how a build script finds that file
  and lists what each mistake fails with.
- The build of the npm package now runs a program from the built package as ESM and as CommonJS, and
  from an esbuild bundle with its worker and its `.wasm` file, starts a worker that serves nothing,
  and builds a browser-targeted bundle. CI runs it for every change.

### Changed

- **Breaking:** once a program has finished, nothing more of it is sent. A call it started but did
  not wait for (a handler attached without `await`, the loser of a `Promise.race`, the rest of a
  `Promise.all` that failed early) is no longer run after the program: it is not sent, and the
  program fails with `UNAWAITED_OPERATION`, like a call that was never started. Since 0.14.0 such a
  call ran after the program had returned, where the program could not see whether it failed.
  Migration: wait for every call, with `await`, `Promise.all`, or `Promise.allSettled` when one of
  them may fail. The text of `UNAWAITED_OPERATION` now reads "did not wait for" and "were not sent".
  This amends ADR 0006; see ADR 0007.
- A call refused where it is written, for arguments that are not JSON, no longer counts against its
  budget: it was not made.
- An error handed to a program no longer has a `ref` property: the sandbox recognises its own errors
  without writing on them. A `CodeModeError` a host operation rejects with crosses by its fields in
  both isolations: when the program does not handle it, the run rejects with an equal error. With
  `isolation: "inline"` it was the host's own object.
- `resolveSandboxLimits` and `resolveSandboxResourceLimits` treat a limit given as `undefined` as
  not given, instead of refusing it.
- An error of the sandbox raised while a result or an argument is serialized, such as the
  `OPERATION_LIMIT` of a call a `toJSON` makes over the budget, is reported as itself. It was
  replaced by `RESULT_INVALID` or `ARGUMENT_INVALID`.
- A program reaches the object it receives and nothing else of the sandbox. Up to 0.14 it could read
  `params` without `api.` and call the internal `declare` and `start` functions; a saved chain that
  reads `params` directly must read `api.params`.
- An engine that cannot be loaded, for example because its `.wasm` file is not readable, fails the
  run with `SANDBOX_UNAVAILABLE` and a recovery that names the file. It was `SANDBOX_FAILED` with
  the advice to run the program again.
- The recovery texts of `OPERATION_LIMIT` and `TIME_LIMIT` say "several runs" where they named the
  `execute` tool and the saved chain. The text of `OPERATION_LIMIT` for the board budget says "board
  calls" where it said "board operations". Codes and contexts are unchanged.
- In a program's own stack traces its first line is now line 2 of `mcpview-code-mode.js`. It was
  line 25, after the sandbox's own setup code.

### Fixed

- Every program now runs in its own fresh WebAssembly instance, in `inline` as well as `worker`
  isolation, with a bounded `WebAssembly.Memory` (and initial C-heap reservation below the 16 MiB
  WASM floor) plus a guarded `_malloc`. QuickJS's Emscripten build lacks `malloc_usable_size`, which
  let `ArrayBuffer`s, strings and arrays bypass `memoryBytes` up to 2 GiB and let `newString` write
  at WASM address `0` when `_malloc` returned `0`, poisoning later inline runs. `memoryBytes` now
  genuinely caps every allocation type, and no program state can cross to another run.
- Data nested a few thousand levels deep made the host's stack overflow inside the engine's native
  JSON functions: the run ended as `SANDBOX_FAILED` and freeing the VM aborted. It now ends as
  `RESOURCE_LIMIT` with `limit: "stack"`, and the faulted engine instance is abandoned.
- A program that allocated many objects after an `await` could finish correctly and still fail with
  `SANDBOX_FAILED`: QuickJS leaks such objects and then aborts when the runtime is freed. The
  program's value, or its own failure, now stands.
- A program that made `code`, `recovery` or `context` read-only on `Error.prototype`, put `get` or
  `set` on `Object.prototype`, or replaced `Promise.prototype.then` could break error delivery or
  hijack awaited operations. The sandbox's own code inside the engine now reads nothing through a
  prototype the program can change.
- A program at its memory limit could freeze the host with `isolation: "inline"`, or leave a worker
  thread spinning: the sandbox asked the engine to describe an error it had no room to build. Such a
  program now ends with `RESOURCE_LIMIT`, and stack overflows or out-of-memory failures inside a
  thrown error's getters report `RESOURCE_LIMIT` instead of `GUEST_ERROR`. Errors carry their host
  fields in a private class field so QuickJS frees dropped errors immediately on refcount zero.
- A value nested a few thousand levels deep crossed with `isolation: "inline"` and crashed the
  worker under Deno (`SANDBOX_FAILED`, with an uncaught error on stderr), as an argument, a result,
  a returned value or a constant. Every value now crosses the worker boundary as JSON text, so both
  isolations accept the same values.
- With `isolation: "inline"`, a host result that the host itself cannot serialize is
  `OPERATION_FAILED`, as it already was with `isolation: "worker"`. With `isolation: "worker"`, that
  error now carries the same `context.operation` as inline.

## [0.14.1] - 2026-11-29

### Fixed

- Under Deno, the default `isolation: "worker"` no longer fails with `SANDBOX_UNAVAILABLE` when
  Compose is loaded from JSR without an unrestricted import grant. The check now asks for
  `jsr.io:443`, which Deno grants by default, instead of every port of `jsr.io`. The recovery text
  for a missing Deno permission now proposes granting it.

## [0.14.0] - 2026-11-29

**Breaking** (0.x minor): Code Mode now runs programs in a worker by default (runtimes without
workers must pass `isolation: "inline"` or fail with `SANDBOX_UNAVAILABLE`); failures are coded
`CodeModeError`s instead of prose messages; and api calls are lazy, dispatched in the order the
program awaits them, with never-started calls failing as `UNAWAITED_OPERATION`. See the **Changed**
section below for the migration notes.

### Changed

- Code Mode programs run in a short-lived worker by default, so a CPU-bound program no longer blocks
  the server's event loop for up to 2 s. A shared flag stops the guest within milliseconds on abort
  or timeout. `createSnippetChain` and `runProgram` accept `isolation: "worker" | "inline"`.
  Runtimes or bundles without workers must pass `"inline"` explicitly; otherwise configuration fails
  with `SANDBOX_UNAVAILABLE`. Under Deno the worker inherits the host's permissions and needs read
  access to the whole `code-mode` directory (or import access from JSR) and to the QuickJS WASM file
  of `quickjs-emscripten`. Configuration only checks the worker module, so a missing grant for the
  other files shows up at the first run as `SANDBOX_FAILED`. The npm package ships the worker as an
  internal file; it is not a public export. Node options such as `--max-old-space-size` and
  `--input-type` no longer reach the worker, whether they come from `execArgv` or `NODE_OPTIONS`.
  Browsers cannot run the worker guest: configuring `"worker"` there fails with
  `SANDBOX_UNAVAILABLE`, so use `"inline"`.
- Code Mode failures are `CodeModeError`s with a stable `code`, `recovery` and `context`, rendered
  as `[execute] CODE: detail. Recovery: hint.` instead of prose such as `JavaScript failed.` or
  `Chain execution failed.`. Inside a program, a failed api call throws an `Error` that carries the
  same fields, so `e.code` works in a `catch`. Once a provider call was dispatched, errors carry
  `effects: "possible"` and keep hiding guest, provider and transport text.
- **Breaking:** api calls are dispatched in the order the program awaits them, not in declaration
  order. A saved chain that assigns `const write = api.runSnippet(...)`, awaits a read, then awaits
  `write` now runs the read first and can return stale data. Migration: await calls in the order
  they must run, and re-save any chain that depended on declaration order.
- An api call reaches the host once the program starts it (awaits it or attaches a handler). A call
  that was started is committed, like an in-flight promise: it runs before the program completes,
  even when `Promise.race` or a failed `Promise.all` moved on or the program returned without
  waiting. A call that was never started no longer runs in the background; the program fails with
  `UNAWAITED_OPERATION` and nothing was sent for it. Arguments are copied when the call is made.
- `panel` and `sync` no longer consume the provider budget: a program can make 16 provider calls and
  48 board operations, so a board is no longer capped at 8 panels. `CODE_MODE_LIMITS` exports the
  defaults, and `limits` overrides them.

### Added

- `CodeModeError`, `CODE_MODE_ERROR_CODES`, `formatCodeModeError`, `isCodeModeError`,
  `CODE_MODE_LIMITS`, `assertSandboxIsolation` and the `SnippetChainOptions` type from
  `@mcpview/compose/code-mode`.
- ADR 0006 records how Compose runs agent-written Code Mode programs.

### Fixed

- Cap the height a viewer can claim with `ui/notifications/size-changed` at 2400 px, advertised as
  `containerDimensions.maxHeight`. A report such as `1e12` no longer stretches the board, and a
  viewer whose content follows its own frame (`min-height: 100vh` plus padding) stops growing there.
  `VIEWER_HEIGHT_CAPPED` is logged once per viewer.
- Keep the template height of a viewer that never reports its height once the board sizes its rows
  from content, instead of dropping it to 200 px.
- Apply viewer heights at once, as before, even while an embedded board's MCP Apps handshake is
  pending, so plain iframe embeds keep resizing their viewers. Only an enclosing host that
  explicitly refuses `ui/initialize` (an error reply or another protocol version) makes the board
  fill its frame again, drop its native heights and ignore later viewer reports for sizing. The
  refusal is logged as `CARD_HANDSHAKE_FAILED` with the expected and received protocol versions.
  Committed panel placements are recomputed when the board changes layout mode. If ChatGPT's height
  bridge appears after a refusal, the board is sized through it again.
- A host error whose serializer throws no longer causes an unhandled rejection in the host: replies
  are built from the error's base fields and any failure settles the run with `SANDBOX_FAILED`.
- An unexpected worker exit aborts in-flight provider calls (their signal), and still reports
  `SANDBOX_FAILED`.
- Quoted values in `NODE_OPTIONS` (for example `--conditions="custom condition"`) are parsed and
  forwarded to the worker with Node's quoting rules.
- `PROVIDER_UNAVAILABLE` after a dispatch tells the guest to check whether the operation took effect
  before retrying.
- A never-started call is reported as `UNAWAITED_OPERATION` before an invalid return value.
- A parameter rejected before the store write is reported as such, not as an uncertain
  `SAVE_FAILED`.
- README: before provider dispatch, `execute` preserves the caller's original abort reason.
- Code Mode never starts a provider call after the wall deadline, even when a slow `names` lookup
  held the event loop; inline startup of QuickJS is cancellable; calls started by a `toJSON` that
  then fails are still run before `RESULT_INVALID`; a guest error property read that crosses the CPU
  limit reports `TIME_LIMIT`; a store's own `AbortError` is `CATALOG_ERROR` and a caller's abort
  reason is kept when a catalog lookup fails meanwhile.
- A provider error with code `UNAVAILABLE` is reported as such instead of a generic execution error.
- `listSnippets` counts as a provider dispatch: guest text is redacted and errors carry
  `effects: "possible"` after a catalogue read, as after `runSnippet`.
- The wall deadline is checked right before a provider call starts, so work queued behind a busy
  event loop no longer begins after the deadline.
- A host result that decodes past the VM's memory reports `RESOURCE_LIMIT` instead of
  `OPERATION_FAILED`. The host also rejects a result over `valueLength` before posting it to the
  worker.
- A save whose acknowledgement is lost reports `SAVE_FAILED` (check `listSaved` before retrying)
  even when the program called no provider. A caller's own abort reason is preserved before any
  provider call.
- `memoryBytes` and `stackBytes` above 2 GiB - 1 are rejected instead of wrapping at the WASM
  boundary. Values too small for the VM to start (under 64 KiB of memory or 16 KiB of stack) are
  rejected at configuration instead of failing every run with `SANDBOX_FAILED`.
- A stack or memory overflow while serializing a program's result or an api argument (a recursive
  `toJSON`) reports `RESOURCE_LIMIT` instead of `RESULT_INVALID` or `ARGUMENT_INVALID`.
- A call started by a result's `toJSON` runs before the program completes, and a call it declared
  without starting reports `UNAWAITED_OPERATION`, like any other call.
- A browser-targeted bundle that selects `isolation: "inline"` no longer fails to resolve
  `node:worker_threads`: the Node worker adapter loads it at run time.
- Under Node's permission model without `--allow-worker`, worker isolation fails with
  `SANDBOX_UNAVAILABLE` (at configuration, or when the worker constructor is refused) instead of
  `SANDBOX_FAILED`. Audit mode is not treated as a denial.
- A catalog write that the store confirmed after the caller aborted is reported as interrupted (the
  message says the chain was saved and to call `listSaved`); the name stays counted. A store that
  fails with a `DOMException` while writing reports `SAVE_FAILED`, not the raw exception.
- Documented: a caller abort rejects with a `DOMException` (`AbortError` or `TimeoutError`), not a
  `CodeModeError`, so it carries no `effects` field. The 128 KiB value limit counts UTF-16 code
  units of the JSON text, not UTF-8 bytes.

## [0.13.1] - 2026-11-27

### Added

- Route events between mounted Code Mode panels through their declared ports. A linked panel can
  update its result while the user keeps a separate selection in the conversation.
- Capture and restore a dashboard's committed positions and supported widths using stable panel IDs.
  Hosts can associate an acknowledged layout revision with an authenticated Code Mode execution.
- The Code Mode board can publish layout acknowledgements and merge selections from mounted panels
  into the host's conversation context.

## [0.13.0] - 2026-11-27

### Added

- Drag a viewer by its top-left grip to swap or position it beside or below another viewer. Embedded
  dashboards report their height to the host as rows appear or disappear. The bottom-right corner
  snaps to widths declared by the viewer's Compose manifest or local adapter. A skeleton reserves
  the destination during the drag so neighbors can move before release. Each App keeps its content
  height, mounted state and event routes. Code Mode boards can use the same controls for locally
  rendered panels.

## [0.12.0] - 2026-11-26

### Added

- `@mcpview/compose/code-mode` connects approved snippets on independent MCP servers to a single
  `execute` tool. Programs can pass values between providers, select and order their results, and
  save or replay a chain in a caller-scoped catalog.
- `@mcpview/compose/code-mode/board` turns selected receipts into a Compose descriptor for one
  interactive MCP App. It preserves repeated views as separate panels and reuses the original
  results when rendering.

## [0.11.0] - 2026-10-24

### Changed

- **BREAKING:** MCP Apps 2.x now requires Zod 4.2+ and Node.js 20+. Direct SDK imports move from
  `@modelcontextprotocol/sdk` to the split client/core packages. SDK `callTool(params, options)`
  takes two arguments; Compose’s public `McpConnection.callTool(name, args)` signature remains
  unchanged.
- Migrate the runtime client to the split MCP SDK 2.x packages and MCP Apps 2.x, with Zod 4.2+
  peers. Update the two-argument tool-call API and recognize local `SdkError` request timeouts while
  retaining Compose's public runtime error codes and original error causes.
- Preserve explicit stateless-first protocol selection, initialized Streamable HTTP sessions,
  one-page list results and cursors, tool output-schema validation, and fresh resource reads despite
  SDK 2.x list aggregation and response caching defaults. Listed definitions are isolated per
  connection and invalidated on catalog changes and closure. The structural collector remains
  compatible with existing client result objects. Conversation and model-context host callbacks
  remain deferred.

### Fixed

- Stop advertising `message.text` in the Compose host's initialization response: Compose has no
  conversation/model delivery path. Direct `ui/message` requests now return JSON-RPC error `-32601`
  instead of logging the payload and acknowledging `{}`, so a viewer cannot mistake a console log
  for a delivered message. Viewers should treat the missing `message` capability as unsupported,
  following view ADR 0005's "No false success" rule.

## [0.10.0] - 2026-10-17

### Changed

- Renamed from `@casys/mcp-compose` to `@mcpview/compose`. The whole family moves to the `@mcpview`
  scope on JSR and npm (repository `mcpview/mcpview`, site https://mcpview.dev, maintained by
  Casys). Same code and same API: only the dependency and import name change. Version numbers
  continue from 0.9.1, and `@casys/mcp-compose@0.10.0` stays published as a deprecated alias with
  the same `.`, `./core`, `./sdk`, `./host`, `./runtime`, and `./deploy` entry points.
- The example servers import `@mcpview/server`, and the MCP client identity Compose announces when
  it connects to a panel server (`clientInfo.name`, and the stateless client info) is now
  `@mcpview/compose`.
- Wire identifiers (`ui://mcp-compose/...`, `io.casys.mcp.*`) are unchanged.
- See the
  [migration guide](https://github.com/mcpview/mcpview/blob/main/docs/migration/casys-to-mcpview.md).

## [0.9.1] - 2026-09-19

### Changed

- Point the example servers and npm repository metadata at the canonical `@casys/mcp-platform`
  package and renamed `Casys-AI/mcp-platform` repository. Existing `@casys/mcp-server` imports
  remain supported by the deprecated compatibility alias; this patch does not remove or narrow that
  compatibility path.

### Fixed

- Correct the README integration example to import `composeEvents` and `uiMeta` from
  `@casys/mcp-compose/sdk`, where those helpers are actually exported. Neither the canonical
  framework package nor its `@casys/mcp-server` compatibility alias owns the Compose SDK surface.

## [0.9.0] - 2026-08-31

### Added

- Add component event-port catalogs and `portSync` policies. Hosts can keep one stable composition
  policy while Compose connects only distinct active surfaces that advertise both ends, with
  preflight against tool manifests and no payload or identifier transformation.
- Add an explicit JSON template parser and `.json` loading path for canonical agent-authored
  composition manifests; existing YAML dashboards remain compatible.

### Fixed

- Include the licence, README, and changelog in the npm tarball and fail the publish workflow when
  any of those release files is missing.

## [0.8.1] - 2026-08-01

### Added

- Add explicit small-component surface negotiation between a Compose host and componentized MCP
  Apps, with safe layout, stable instance identities, default standalone surfaces, and explicit
  unknown-component failures.
- Support component-only Apps with no standalone default and report `surface-required` when a host
  omits the selection.

### Changed

- Keep `ui/compose/event` as the separate viewer-to-viewer event plane while adding component-only
  catalogs.

## [0.7.1] - 2026-07-31

### Fixed

- **Nested App framing.** Reviewed `frameAncestors` now propagate to every child MCP App response as
  well as the parent dashboard, so an embedded dashboard works through the complete product-shell
  iframe chain. Invalid CSP sources remain excluded.

## [0.7.0] - 2026-07-31

### Added

- **Reviewed dashboard embedding.** `composeAndServeDashboard()` and `serveComposedDashboard()`
  accept `frameAncestors` when a local product shell needs to mount the live dashboard in-place.
  Values are restricted to validated HTTP(S) origins; the default remains `frame-ancestors 'none'`
  so standalone dashboards are not embeddable accidentally.

## [0.6.0] - 2026-07-31

### Added

- **Local MCP Apps dashboard host.** `composeAndServeDashboard()` resolves each declared App through
  MCP `resources/read`, serves panels on distinct loopback origins, completes the Apps handshake,
  and delivers the initiating tool result.
- **Capability-bounded panel proxy.** Each panel may call only the tools explicitly marked
  `appCallable` in its manifest. Resource URIs and child CSP metadata are narrowed before rendering.
- **Stateless 2026-07-28 transport support.** HTTP manifests can opt into the stateless wire
  contract without initialize, session identifiers, SSE, or guessed `/ui` routes.

## [0.5.2] - 2026-05-09

Maintenance release: align with upstream `@modelcontextprotocol/ext-apps` 1.7.x.

### Changed

- **Bump `@modelcontextprotocol/ext-apps` `^1.6.0` → `^1.7.1`** — picks up `App.registerTool()` /
  `sendToolListChanged()` (View-side WebMCP-style tool exposure), `App.createSamplingMessage()`, and
  handshake-ordering guards (warn-or-throw via `AppOptions.strict`). Compose only consumes ext-apps
  **types** (see 0.4.1), so the new runtime defaults — notably `allowUnsafeEval: false` with
  `z.config({ jitless: true })` enforced inside the `App` constructor — do not alter compose host
  behaviour. They do affect `@casys/mcp-view`, which wraps the runtime class; cross-check the view
  changelog if you embed both.

- **Transitive: `zod` `4.3.6` → `4.4.3`** in `deno.lock`. Single zod family preserved (no duplicate
  zod tree). Pulled in via the ext-apps re-resolution.

## [0.5.1] - 2026-04-19

Maintenance release: housekeeping after splitting `view/` into its own workspace package
(`@casys/mcp-view`). The `compose/view` sub-export was preserved as a re-export shim, so existing
`@casys/mcp-compose/view` consumers keep working unchanged.

## [0.5.0] - 2026-04-18

### Added

- **New sub-export `@casys/mcp-compose/view`: a View-side SDK for SPA MCP Apps.** Lets MCP App
  authors build single-page apps with internal routing instead of `sendMessage(ui/message)`, which
  pollutes the chat thread and triggers Claude's prompt-injection warning. Pattern shifts from
  `[click row] → sendMessage("show details X") → chat → warning → new card` to
  `[click row] → ctx.callTool("get_x") → ctx.navigate("detail") → same iframe`.

  Public API (`src/view/`): `createMcpApp({ info, root, views, initialView, … })` bootstraps the
  `ui/initialize` handshake via ext-apps `App`; `defineView({ onEnter?, render, onLeave? })`
  expresses view lifecycle; `AppContext { navigate, callTool, capabilities, state, app }` is passed
  to every hook (`callTool` capability-gated on `host.serverTools`); `AppHandle` exposes router
  controls and `dispose()`.

  Thin wrapper around the ext-apps `App` runtime class — fits the 1-iframe-per-app model perfectly.
  Memory-only routing (no URL / history API: iframes have no address bar). Router serialises
  concurrent `goto()` via promise queue to prevent `onLeave`/`onEnter` interleaving on
  double-clicks. `_currentView` is invalidated between `onLeave` and `onEnter` so a throwing
  `onEnter` cannot corrupt router state. Errors propagate: the router never swallows user-code
  exceptions.

  Non-goals for 0.5.0 (reachable via `ctx.app` escape hatch; first-class wrappers later):
  `sendMessage`, `updateModelContext`, `requestDisplayMode`, `openLink`, `downloadFile`.

  Example: `packages/compose/examples/view-basic/` — vanilla list+detail App bundled via esbuild
  into a self-contained ~490KB `index.html`. (No Vite: `import.meta.url` breaks under Vite SSR.)

  16 new view/ tests cover handshake, router, capabilities gate, concurrent navigation, dispose
  idempotence.

### Known issues

- Bundle weight dominated by `@modelcontextprotocol/sdk` + `zod` pulled transitively through
  ext-apps — not tree-shakeable. Acceptable for single-page MCP Apps; mitigation deferred.

## [0.4.1] - 2026-04-18

Spec-alignment release: stop redefining types that the official `@modelcontextprotocol/ext-apps`
spec already publishes. No behaviour changes.

### Changed

- **Consume `@modelcontextprotocol/ext-apps` types directly** — re-export `McpUiToolMeta`,
  `McpUiResourceMeta`, `McpUiResourceCsp`, `McpUiResourcePermissions` from ext-apps instead of
  redefining them locally. `McpUiCsp` / `McpUiPermissions` kept as `@deprecated` aliases for
  backwards compat. `McpToolResult` stays compose-local (loose structural subset).
  `LATEST_PROTOCOL_VERSION` now re-exported as `MCP_APPS_PROTOCOL_VERSION` from ext-apps so the
  protocol version advertised in `ui/initialize` follows the dependency automatically (was hardcoded
  `'2026-01-26'`).

  Why types-only: ext-apps `App`/`AppBridge` runtime classes target a 1-iframe-per-client model
  incompatible with compose's multi-iframe dashboard architecture. Types-only consumption keeps
  compose Deno-first and avoids pulling Node>=20 runtime deps.

## [0.4.0] - 2026-04-08

Cleanup release: removes dead code, fixes version drift, and tightens the MCP Apps host role compose
plays for embedded apps (stops advertising capabilities it doesn't implement, drops a legacy sync
path that was bending the spec). No new features.

### Removed

- **Dead code: `src/core/renderer/`** — the renderer was moved from `core/` to `host/` in an earlier
  refactor (the renderer generates HTML, which violates `core/`'s "no I/O" rule), but the old
  `core/renderer/` directory was left behind orphaned. The two `html-generator.ts` files had
  diverged and the two `renderer_test.ts` files were mirrored duplicates. Removed the core side
  entirely (contract.md, readme.md, mod.ts, html-generator.ts, renderer_test.ts, css/, js/). Zero
  loss of coverage — the 20 tests in the removed file were symmetric duplicates of the host side.

- **`hostContext.sharedContext` field in `ui/initialize` response** — write-only data. Verified by
  grep that nothing in the compose codebase (stubs, SDK, runtime event bus) reads
  `hostContext.sharedContext`; consumers extract `sharedContext` from the `ui/compose/event` message
  params instead. Also fixes a spec drift issue (`McpUiHostContext` in the official ext-apps spec
  doesn't define `sharedContext`, and injecting compose-specific data into an otherwise-standard
  shape could break embedded apps that use strict validators).

- **Legacy `ui/update-model-context` sync routing** — the handler was originally written before
  `ui/compose/event` existed, and it bent the spec by using `ui/update-model-context` (whose
  documented intent is "inject content into the LLM's context for the next turn") as a broadcast
  channel for cross-UI sync. The `composeEvents()` SDK from `@casys/mcp-compose/sdk` has been the
  documented migration path for a while. This release removes the legacy handler, the
  `sendToolResult` helper it depended on, and the `ui/notifications/tool-result` forwarding logic.
  Cross-UI sync now routes exclusively through `ui/compose/event`.

- **`hostCapabilities.openLinks`** — was advertised but no handler existed for `ui/open-link`
  requests. Embedded apps calling `app.openLink(url)` would have hung or errored silently. Removed
  from the advertised capabilities until a real handler is added.

- **`hostCapabilities.updateModelContext`** — same cleanup as above: advertised but the handler was
  routing the method as a sync broadcast rather than injecting into LLM context. Not its documented
  purpose.

### Fixed

- **`hostInfo.version` was hardcoded to `'0.1.0'`** in the `ui/initialize` response for the last two
  minor versions (package had been at 0.3.0 for a while). Embedded apps were being told they're
  talking to compose 0.1.0 regardless of the actual package version. Now reads from a new
  `COMPOSE_VERSION` constant in `src/version.ts`, kept in sync with `deno.json` by a drift test
  (`src/version_test.ts`) that fails CI if the two files disagree.

- **`scripts/build-npm.ts` hardcoded `version: "0.3.0"`** in the dnt build config — matched
  `deno.json` today but was guaranteed to drift on the next bump. Now reads from `deno.json` via
  `JSON.parse(
  readTextFile(...))` at build time and fails fast if the version is missing. Mirrors
  the same fix from `@casys/mcp-server`'s `scripts/build-node.sh` landed in server v0.14.0.

### Breaking changes

Two behaviors changed that may affect consumers on 0.3.x:

1. **`ui/update-model-context` no longer routes sync events.** Consumers who were using raw
   `ui/update-model-context` postMessage calls as a cross-UI broadcast channel (an undocumented
   bending of the spec) will now hit the event bus's "Unknown method" warning. **Migration:** use
   `composeEvents().emit(event, data)` from `@casys/mcp-compose/sdk` instead. Consumers who were
   already using `composeEvents()` are unaffected.

2. **`hostCapabilities.openLinks` and `updateModelContext` are no longer advertised on
   `ui/initialize`.** Consumers who were checking these capabilities via `hostCapabilities`
   introspection will see them absent. This is a correctness fix — neither was actually implemented,
   so any consumer relying on them was already broken in practice.
