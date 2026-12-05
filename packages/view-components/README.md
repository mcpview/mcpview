# @mcpview/components

Optional presentation runtime and light-first component kit for MCP Apps. It gives provider-owned
viewers a shared visual grammar without moving their data, semantics, or rendering authority into
the host.

The intended unit is a small recorded view: one run, artifact, requirement, metric, or other bounded
object. A provider may export several whole-view resources; it should not turn one viewer into a
dashboard that contains every provider capability. In a composed host such as the Digital Thread
Whiteboard, `chip`, `row`, and `card` densities project the same semantic object while the
whole-view App remains the exact viewer opened for that object.

## Install

```bash
# Deno (JSR)
deno add jsr:@mcpview/components

# Node (npm)
npm i @mcpview/components
```

## Package boundary

- `@mcpview/contracts` is dependency-free and owns serializable contracts.
- `@mcpview/view` owns the MCP App lifecycle and transport.
- `@mcpview/components` is optional. Apps that do not want the kit do not import it.
- Providers resolve references and validate values, units, limits, verdicts, and provenance. The
  components display those values and never infer them.
- The host composes and opens recorded views. It does not become a native CAD, Modelica, FEA, or
  SysML renderer.

The package root is renderer-neutral and carries no MCP Apps runtime: `@mcpview/view` and
`@modelcontextprotocol/ext-apps` are reached through the `/surface` entry (also re-exported by
`/preact`), which owns the App lifecycle. The responsive layout decision, the widget size and their
hooks live in the `/layout` entry, which takes the host context as a value and loads no App runtime.
The axis scales and the coded error are on the package root and import nothing else. The embedded
webfonts are reached only through the `/fonts` entry. Preact is an optional peer and is loaded only
through the Preact subpaths and `/layout`, whose hooks are Preact:

```ts
import { defineComponentRegistry, installMcpViewTheme } from "@mcpview/components";
import {
  ArtifactRow,
  BadgeGroup,
  Card,
  CodeBlock,
  CollectionCard,
  DrillHint,
  ElementBody,
  ElementIdent,
  ElementLimit,
  ElementProvenance,
  ElementReading,
  InlineCode,
  IntervalPlot,
  LimitGauge,
  NoticeGroup,
  PathBar,
  renderStatusMessage,
  Row,
  SemanticElement,
  SemanticList,
  SeriesChart,
  Skeleton,
  Slot3D,
  Sparkline,
  StaleBanner,
  TextInput,
  TreeList,
  TypeBadge,
} from "@mcpview/components/preact";
```

## Presentation vocabulary

Primitives:

- `Card`, `Badge`, `BadgeGroup`, `Button`, `Toolbar`, `Stack`, `Row`, `TextInput`, `InlineCode`,
  `CodeBlock`, `Skeleton`
- `Metric`, `MetricGrid`, `KeyValueList`, `DataTable`
- `Message`, `StateMessage`, `EmptyState`, `CrossSelection`, `NoticeGroup`

Reusable structures:

- `PathBar` for local navigation inside one bounded view; a path of one item renders nothing. New
  optional props: `maxVisible` (inline capacity before leading items collapse; default three),
  `collapsedLabel` (accessible name of the collapsed disclosure), `backLabel` (leading step-out
  control), and `PathBarItem.detail` (recorded state of a kept level, revealed in the collapsed
  disclosure).
- `LimitGauge` for caller-supplied readings, bounds, labels, and tone
- `ArtifactRow` for immutable artifact identity and literal verification status
- `DrillHint` for one available drill-down, in direction `"in-view"` or `"to-model"`. Without a
  callback the hint degrades to plain text so a host that cannot follow it never advertises a step
  that does not exist.
- `TypeBadge` names what kind of view one level is (`"list"`, `"chart"`, or `"record"`); the caller
  supplies all wording.
- `StaleBanner` marks surrounding values as recorded earlier without hiding or replacing them. Tone
  defaults to `"warning"`; `"danger"` promotes the ARIA role to `alert`.
- `Slot3D` reserves a bounded area for a provider-owned renderer; without `children` the slot stays
  visibly reserved. The kit renders no geometry.
- `TreeList` for a controlled hierarchy with caller-owned type wording and coverage labels;
  expansion and selection state are fully caller-managed.

Numeric evidence:

- `Sparkline` for the compact shape of one recorded series, readable at chip and row density.
  Requires at least two finite samples already ordered by the caller. `variant="inline"` (default)
  keeps the compact mark; `variant="block"` shows the caller-supplied label and summary above a
  full-width, `2.5rem`-high plot.
- `SeriesChart` for a multi-series plot on a shared finite scale. Each series requires a `mark`
  field (`"line"` or `"bar"`): `"line"` connects samples with a polyline — an assertion that the
  quantity existed between them; `"bar"` draws each recorded sample as an isolated mark and claims
  nothing about the interval. The optional `onScrub` callback reports the pointer position on the
  shared x scale (`undefined` when the pointer leaves); a series with no recorded point at that
  position is absent from the readout rather than filled. The kit never interpolates, aligns to a
  nearest neighbour, draws a continuity it has not measured, or invents a value — the provider
  declares both the mark shape and which sample a position corresponds to. `legend?: boolean`
  defaults to `true` and shows a legend for two or more series, using each caller-supplied series
  label with a line or square swatch matching its mark. Set `legend={false}` to hide it. Optional
  `yTicks?: readonly { value: number; label: string }[]` places caller-formatted labels on the y
  scale with subtle horizontal grid lines; omitting `yTicks` keeps the plot free of grid lines.
  Every tick value must be finite and within the inclusive `yMin`–`yMax` bounds. The CSS properties
  `--mcp-view-series-chart-bar-width` (default `8px`) and `--mcp-view-series-chart-height` (default
  `10rem`) control bar width and plot height.
- `IntervalPlot` for caller-declared deviation intervals laid out against a shared zero line. The
  scale must contain zero; every bound and label is caller-supplied. Labels, interval tracks, and
  readings share aligned columns across rows, including at narrow widths.
- `StackedDistributionBar` for one or more 100% horizontal proportional bars with an automatic or
  caller-supplied legend, controlled `focusedId`, and optional `onSelect` interactivity (degrading
  to static read-only marks when omitted). Segments accept theme tones (`SeriesChartTone`) or an
  explicit CSS `color` token.
- `RangeScrubber` for an indexed or continuous native `<input type="range">` scrubber with
  `aria-valuetext`, Prev/Next step buttons, optional quick-jump `actions` (hidden when `compact` is
  true), optional lower/center/upper bound labels, and discrete event `markers` along the track.

`Sparkline` and `SeriesChart` series also accept `"accent"` and `"brand"` tones. These plot-specific
choices use `--mcp-view-accent` and `--mcp-view-brand`, respectively, and do not extend
`PresentationTone` for other components.

Semantic composition:

- `SemanticElement` with `chip | row | card` density and kit-owned explicit selection
- `SemanticList` for a bounded, optionally scrollable group of row-density semantic objects
- `CollectionCard` composing `Card` and `SemanticList` into one outer-border collection
- required `ElementIdent`
- optional `ElementReading` or caller-declared `ElementLimit`, plus `ElementBody`, `ElementVerdict`,
  and `ElementProvenance`
- `ElementSection` for one titled group inside the body

`viewer` is deliberately not a `SemanticElement` density. It is the provider's whole-view App,
usually composed from one `card` plus an optional `PathBar`.

```tsx
<SemanticElement
  reference={{ domain: "cad", kind: "artifact", id: "bracket.step" }}
  density="card"
  tone="warning"
  ident={<ElementIdent marker="STEP" label="Bracket" detail="revision 4" />}
  reading={<ElementReading label="Minimum thickness" value="0.84" unit="mm" />}
  provenance={<ElementProvenance label="SHA-256" value={digest} />}
/>;
```

The semantic reference is structured but never dereferenced by the component. Likewise, `LimitGauge`
never derives whether a value passes a limit, and `ArtifactRow` never claims a digest was verified
unless the caller supplies that recorded status.

Use `ElementLimit` when the record contains only an authored bound. It displays the supplied
operator, value, and unit without inventing a measurement, range, satisfaction state, or verdict.

## System states

Three components express a view's readiness without hiding or fabricating content.

`Skeleton` is a frame-first loading placeholder: it draws the structure before values arrive so
layout does not shift on load. The caller supplies an accessible label and an optional line count
(default three).

`StaleBanner` keeps dated values visible while flagging that the snapshot is not current. The caller
formats the message, including the recorded instant. The banner never refetches or replaces a value
with a gap.

`DrillHint` without a callback degrades to plain text. A host that cannot follow a drill-down step
omits `onActivate`; the hint stays visible but renders no affordance. Providers declare every
available next step without advertising actions the host cannot execute.

`NoticeGroup` gathers short notices under a single severity heading. It renders nothing when there
are no items and no `omittedLabel`, so the caller never has to guard the call site. Truncation is
stated by the caller via `omittedLabel`: the group displays only the items it was handed and never
counts what it was not given.

## Imperative bridge

`renderStatusMessage(detail, options?)` renders a `StateMessage` into a real DOM node and returns
it. `defineView` must return a native element, so every viewer built on it previously wrote its own
Preact-to-DOM bridge; those bridges drifted in tone, ARIA role, and class. `renderStatusMessage` is
that bridge, made canonical. Without `container` it returns the rendered `.mcp-view-state` element,
so what you mount carries the class, the tone and the alert role; `className` lands on that same
node. Pass `container` to render into a node you already own, which is then what comes back. It
lives in the pure presentation module `@mcpview/components/preact/components` and does not import
`@mcpview/view`, so it is reachable from any entry that does not need the surface lifecycle.

Without `container` it returns the rendered `.mcp-view-state` element; with one it renders into the
node you passed and returns that.

## Viewer layout

`useViewerLayout(hints, options?)` (`/layout` entry) decides one of three treatments for one viewer
root — `"wide" | "panel" | "mobile"` — from the host's word first, the browser's measure as fallback
and an explicit override on top. The three treatments are two contexts under one breakpoint
(`NARROW_BREAKPOINT`, 480px), not a width scale: under it, a finger without hover picks `mobile`,
anything else `panel`; a tablet under a finger but with room keeps `wide`. The hook measures the
element you attach `ref` to, not the window, because an iframe's width says nothing about the
screen's; the host's declared `containerDimensions.width` (then `maxWidth`) outranks that measure
because it describes the room actually granted. `boundsStyle` bounds the root on the host's declared
`height` (else `maxHeight`) instead of `100vh`, and is `undefined` when the host declares none so
the viewer stays intrinsic and lets the host auto-resize.

```tsx
import { useViewerLayout } from "@mcpview/components/layout";

const Viewer = ({ data, context }: PreactSurfaceComponentProps<RunModel>) => {
  const { ref, layout, boundsStyle } = useViewerLayout<HTMLDivElement>(context.hostContext);
  return (
    <div ref={ref} data-layout={layout} style={boundsStyle}>
      {layout === "wide"
        ? <RunTable data={data} />
        : <RunRows data={data} touch={layout === "mobile"} />}
    </div>
  );
};
```

`hints` is any `{ deviceCapabilities?, containerDimensions? }` — the kit's `McpViewHostContext`
satisfies it structurally, so the entry never imports `@mcpview/view`. Touch follows the host's
`deviceCapabilities` (`touch && hover !== true`: a touch-screen laptop driven by a mouse is no
phone) and only falls back to `matchMedia("(pointer: coarse)")` when the host says nothing.
`?layout=mobile` in the page query string forces a treatment for reviewing it without the matching
device; pass `{ forced: null }` to ignore the URL, or `{ forced: "panel" }` to pin one. The decision
itself — `resolveViewerLayout`, `layoutWidth`, `touchInput`, `layoutFromSearch`, `viewerBoundsStyle`
— is exported pure, and the two measuring hooks, `useContainerWidth()` and `useCoarsePointer()`, are
exported on their own.

`useViewerLayout` is for full-screen viewers. A widget placed on a board at one of three sizes uses
`useWidgetSize` (next section).

## Widget size

A widget view declares its kind and the sizes it supports with `defineWidgetLayout` from
`@mcpview/contracts`. Each kind and size pair has one preset: a width and a maximum height in CSS
pixels. The height is a ceiling: elastic content such as a plot fills it, content with a natural
height stops where it ends.

| Kind                        | small     | medium    | large     |
| --------------------------- | --------- | --------- | --------- |
| `stat`                      | 380 × 160 | 640 × 160 | 640 × 330 |
| `table`, `chart`, `diagram` | 380 × 330 | 640 × 330 | 960 × 500 |

`resolveWidgetSize({ layout, hostContext, containerWidth })` (`/layout` entry) returns the size the
widget renders at, its preset and the source of the decision, in this order:

1. The host size key `io.mcpview.widget-size/v1` wins whenever it is present (`source: "host"`).
   Stat medium and stat large share the 640 px width; only the key tells them apart.
2. Otherwise the preset whose width is nearest `containerWidth`, the wider one on a tie: 510 px
   gives 640 (`source: "width"`).
3. When several presets of the layout share that width (stat at 640 px without the key), the
   smallest of them (`source: "width-ambiguous"`).
4. With neither the key nor a width, the largest size of the layout (`source: "default"`). A width
   of 0 or below counts as no width.

A host key that names a size the layout does not declare throws `WIDGET_SIZE_UNSUPPORTED` with
`context.allowed` (the layout sizes). A host key of another kind throws `WIDGET_KIND_MISMATCH` with
`context.observed` (the host kind) and `context.expected` (the layout kind). An invalid layout or
host key throws the `WidgetLayoutError` of `@mcpview/contracts`.

`bySize(size, { small, medium, large })` reads one entry of a table that must hold all three sizes.
`widgetBoundsStyle(preset, fill)` returns the inline style of the widget root: `elastic` gives
`{ height: "330px" }`, `intrinsic` gives `{ maxHeight: "330px" }`.

`useWidgetSize(layout, hostContext)` (`/layout` and `/preact`) measures the element you attach `ref`
to and calls `resolveWidgetSize` with the host's declared `containerDimensions.width` (then
`maxWidth`), else the measured width. `WidgetFrame` (`/preact` and `/preact/components`) does the
same on its own root, bounds itself with `widgetBoundsStyle`, and sets `data-widget-kind`,
`data-widget-size`, `data-widget-source` and `data-widget-fill`. It draws no border: the board tile
draws the frame. Its children may be a function of the resolved size:

```tsx
import { defineWidgetLayout } from "@mcpview/contracts";
import { bySize } from "@mcpview/components/layout";
import { WidgetFrame } from "@mcpview/components/preact";

const LAYOUT = defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] });

const TemperatureWidget = ({ data, context }: PreactSurfaceComponentProps<RunModel>) => (
  <WidgetFrame
    layout={LAYOUT}
    hostContext={context.hostContext}
    fill="elastic"
    header={<ViewHeader run={data} />}
  >
    {(widget) =>
      bySize(widget.size, {
        small: <PeakReading run={data} />,
        medium: <TemperatureChart run={data} />,
        large: <TemperatureChart run={data} detailed />,
      })}
  </WidgetFrame>
);
```

In a Compose tile the tile draws the frame. Start the App with `chrome: "none"` (see Surface App) so
that the surface does not draw a second one.

## Focused viewers and technical details

`FocusedView` keeps one primary visualization or reading prominent and puts optional technical
metadata behind a closed `Disclosure`. Its `status` slot stays outside that disclosure: warnings,
unavailable evidence and literal verification state remain visible. The existing surface supplies
the frame, so the preset adds no card, shadow or application chrome.

```tsx
import { FocusedView } from "@mcpview/components/preact/components";

<FocusedView
  label={labels.geometry}
  hostContext={context.hostContext}
  status={<StateMessage title={recorded.status}>{recorded.message}</StateMessage>}
  primary={<GeometryCanvas geometry={recorded.geometry} />}
  detailsLabel={labels.technicalDetails}
  details={<KeyValueList layout="facts" items={recorded.provenance} />}
/>;
```

The preset calls `useViewerLayout` with the host hints and applies its container ref, `data-layout`
and height bounds. At a narrow desktop width it uses `panel`; under a finger it uses `mobile` with a
larger disclosure target. Pass `layout` only to review a forced treatment. The primary remains
provider-owned; the preset never invents a preview, a status or an evidence value.

Use `Disclosure` on its own for an inline technical section: `label` is supplied by the caller,
`children` hold the detail, and optional `open` / `onToggle(open)` expose its native state. Native
`details` / `summary` provide keyboard behavior and expanded state. Omit `open` to start closed.
`FocusedView` requires a `detailsLabel` whenever it receives `details`; omit both to render no
technical control. Keep consequential state in `status` or `primary`.

## Saved snippet library

Import `SnippetLibrary` from `@mcpview/components/preact/components`. Supply the snippet summaries
as `entries` and localized text as `labels`. The library filters names and descriptions locally. Use
`onInspect(entry)` to fetch the selected source, then pass it as `source` to show the program as
selectable text. Set `source.language` to `"javascript"` for syntax highlighting. Clear `source` in
`onBack` to return to the list.

The App owns the catalog calls and can provide navigation next to the library title through
`headerAction`. The component uses the package's existing theme styles.

## Theme

`installMcpViewTheme()` installs the shared CSS once. The defaults are light-first and include an
explicit dark mapping (`:root[data-theme="dark"]`, or `prefers-color-scheme` unless the host pins
`data-theme="light"`). The surface is the one frame a viewer shows — border, radius, panel and a 2px
accent→brand rule — and its stacked components are separated by hairlines, so a `stack` surface
defaults to `gap: "none"`. Inside, values sit in hairline cells rather than filled tiles.

Typography has three roles: the heading face for titles and large values, the body face for prose,
and the mono face for labels, keys, units, markers, verdicts, provenance and identifiers. Sizes come
from a px scale (`--mcp-view-size-micro` 10px … `--mcp-view-size-metric` 22px) so a host that
rescales `rem` cannot squash the datasheet. The preferred faces mirror the v2 reference
(`Space Grotesk`, `Work Sans`, `JetBrains Mono`) and fall back to native families; the theme itself
neither embeds fonts nor makes a network font request. Apps can override the stable variables
exported as `MCP_VIEW_THEME_TOKENS`:

```css
:root {
  --mcp-view-accent: #0d7c8a;
  --mcp-view-brand: #8a4fa3;
  --mcp-view-font-heading: "Space Grotesk", "Avenir Next", sans-serif;
  --mcp-view-font-body: "Work Sans", Avenir, sans-serif;
  --mcp-view-font-mono: "JetBrains Mono", "SFMono-Regular", monospace;
  --mcp-view-radius: 8px;
}
```

### Embedded fonts

A viewer bundled into one HTML file and opened inside a host iframe usually has neither network
access nor a CSP that allows font requests, so the preferred faces would silently fall back. The
`/fonts` entry embeds them (three variable faces, latin subset, ~137 KB of base64 woff2, SIL Open
Font License 1.1). It is opt-in: import it only from the viewer bundle that wants it.

```ts
import { installMcpViewTheme } from "@mcpview/components";
import { installMcpViewFonts } from "@mcpview/components/fonts";

installMcpViewFonts();
installMcpViewTheme();
```

`MCP_VIEW_FONT_FAMILIES` lists the families, their weight range and the theme role each serves. The
payload lives in `src/fonts-data.ts`, generated by `deno task fonts:fetch` and drift-checked by
`deno task fonts:check`.

## Surface App

`startSurfaceApp()` (`/surface` entry) runs the whole result-driven App lifecycle for a component
registry: it opens on a loading status, projects every tool result into one `SurfaceDisplayState`,
mounts the host-selected surface (or the registry default), remounts it when the host context
changes, guards overtaken mounts, and converts every failure into a status instead of a blank page.
A viewer supplies its registry, the projection and how a status is rendered; everything else —
`strict`, `theme`, the status labels, `onError`, `viewerSession` — has a documented default.

```ts
import { createTranslator } from "@mcpview/components";
import { startSurfaceApp } from "@mcpview/components/surface";

const messages = createTranslator({
  defaultLocale: "en",
  messages: {
    solvingTitle: "Solving",
    solvingMessage: "The run is still open.",
  },
  translations: {
    fr: {
      solvingTitle: "Résolution",
      solvingMessage: "L’exécution est encore ouverte.",
    },
  },
});

const app = await startSurfaceApp<RunModel>({
  root,
  info: { name: "Run viewer", version: "1.0.0" },
  registry,
  strict: true,
  documentLanguage: messages.locale,
  fromToolResult: async (result, host) => {
    if (result.isError) return { kind: "error", message: toolErrorMessage(result) };
    const model = parseRun(result.structuredContent);
    if (!model) return { kind: "empty" };
    if (model.pending) {
      return {
        kind: "notice",
        title: (locale) => messages(locale)("solvingTitle"),
        message: (locale) => messages(locale)("solvingMessage"),
        busy: true,
      };
    }
    return { kind: "result", result: model };
  },
  renderStatus: (status) => renderMyStatus(status),
});
```

The projection may return a promise and may read server resources through `host.readServerResource`.
Without a projection, `validate` (a type guard) is applied to `structuredContent` with a JSON-text
fallback; passing both is refused with `SURFACE_APP_PROJECTION_CONFLICT`.

Every non-result state reaches `renderStatus` as one `SurfaceStatus` — `kind`, `message`, `title?`,
`tone`, `busy` and the caller's optional `code`:

| `kind`             | When                                             | `tone`    | `busy`  |
| ------------------ | ------------------------------------------------ | --------- | ------- |
| `loading`          | before the first result, and on tool input       | `info`    | `true`  |
| `empty`            | `{ kind: "empty" }` or a rejected `validate`     | `neutral` | `false` |
| `error`            | `{ kind: "error" }`, a rejected session          | `danger`  | `false` |
| `notice`           | `{ kind: "notice" }`, defaults `neutral`/`false` | given     | given   |
| `surface-required` | component-only registry without a host selection | `warning` | `false` |

`code` is passed through from a `notice` or `error` state and never invented, so a viewer can key
its own recovery hints on it. A projection that throws becomes a `Result rejected` error status and
wipes the previous result; to keep the last good values under the failure, return a `result` that
carries it — the scaffold does exactly that. A mount that fails or a malformed host selection stays
on the surface route as `Surface failed` or `Surface invalid`, so a corrected selection can recover
in place. All three are reported to `onError` (default `console.error`) and the App keeps running.

`surfaceFor(data)` lets a result own its composition: a returned surface is mounted as is, with
neither the host selection nor the registry default consulted, so a recorded session that replaces
the whole read model composes itself while live results keep following the host. `undefined` keeps
the host flow. It is asked on every mount of that result, remounts included; a malformed owned
surface stays on the route as `Surface invalid` and names its owner. `onTeardown` runs once when the
host tears the App down or `dispose()` runs, before the surface is disposed — the place to close
what the App holds outside its surface, such as a bridge to the parent page. Its throw goes to
`onError`.

The projection and the session subscription are registered before the App connects, so nothing the
host sends during the handshake is lost. The host context is re-applied on every
`hostcontextchanged`, including the notifications the runtime replays from the handshake; the
surface is remounted only while the surface route holds a result (a surface-route failure included)
and the context object actually moved — never while a status is shown or a transition is in flight.
`theme: false` skips the theme install at boot only — primitives still install it when they mount.

`chrome` sets the frame of the mounted surface. The default `frame` draws the hairline border, the
radius and the brand rule. `chrome: "none"` draws none of them, for an App shown in a host tile that
already draws a frame, such as a Compose board tile. The mounted `.mcp-view-surface` carries
`data-surface-chrome`. Any other value is refused with `SURFACE_CHROME_INVALID` before the App
starts; `mountComponentSurface` takes the same option.

For a renderer that already follows the CSS theme tokens, `themeUpdates: "in-place"` keeps that
renderer mounted when only the host theme changes. This preserves local camera or interaction state.
Hosts that resend a complete JSON snapshot with new object identities but the same non-theme values
do not remount: comparison is structural (object key order ignored, array order kept). The default
remains `"remount"`; do not opt in if a component reads theme colors only at mount. Locale,
dimensions, styles, component selection and other value changes still remount normally in either
mode.

Generic loading, empty and failure headings follow the host locale, including `Result rejected` and
`Session rejected` after a locale change while that status is visible. `loadingLabel`, `emptyLabel`
and `surfaceRequiredLabel` also accept `(locale) => string`. `error` and `notice` `title`/`message`
accept the same `SurfaceLabel` callbacks, resolved on each visible status render so a provider
dictionary can follow the host locale without re-running `fromToolResult`, session projection or
resource reads. Literal titles, messages and `code` stay unchanged.
`documentLanguage: messages.locale` sets `document.documentElement.lang` to the selected dictionary
at boot and on locale changes; omit it to leave the document language untouched. The `messages`
option accepts a `createTranslator` catalog for additional languages. Domain values, contract
states, raw provider messages, codes, identifiers, numbers and units remain literal. Tool-result and
session projections receive `host.locale` for interface wording, never for interpreting or
validating domain values.

`startPreactSurfaceApp()` (`/preact`) is the same App with statuses rendered through
`renderStatusMessage`, plus `statusClassName` for viewer-owned styling hooks; its shell keeps the
`mcp-view-preact-surface` class 0.5 viewers style (the core default is `mcp-view-surface-shell`).
Both return a `SurfaceAppHandle` whose `show(state)` drives the App from outside the MCP lifecycle
and whose `dispose()` tears it down. Option conflicts throw `SurfaceAppError`, a `TypeError` with a
stable `code` (`SURFACE_APP_PROJECTION_CONFLICT`) and a `data.recovery` sentence; `show()` on a
handle the host already tore down rejects with `SURFACE_APP_CLOSED`.

Whole-view recorded sessions are declared in `@mcpview/contracts` and consumed through the core
resource lifecycle. `viewerSession` pairs a `validate` guard with a `toState` projection; the App
subscribes before it connects and the runtime buffers what arrives during the handshake, so a
one-shot session cannot be lost and no individual component claims `viewer.session.apply`. The 0.6
`validateSession`/`mapSessionToData`/`onInvalidSession` options of `startPreactSurfaceApp()` are
gone in 0.7.0; `viewerSession: { validate, toState, onInvalid }` is the one form.

## Scales and ticks

The package root exports pure functions for axes drawn by hand. They read no locale, clock or random
source, and every returned array is frozen.

- `niceScale([min, max], { maxTicks, bounds })` returns `{ min, max, step, ticks }`. Both options
  are required. The step is 1, 2, 2.5 or 5 times a power of ten, and 2.5 times a power of ten only
  when the step is an integer (25, 250, never 0.25 or 2.5). It starts as the allowed value nearest
  `(max - min) / (maxTicks - 1)` and moves up while the domain would carry more than `maxTicks`
  ticks (3 to 100). `bounds: "data"` keeps the domain and puts every tick inside it;
  `bounds: "nice"` widens `min` and `max` to the first and last tick. Ticks are exact decimal
  multiples of the step. A domain with `min === max` is widened by one unit of its leading digit: 42
  gives `[32, 52]`, 0.3 gives `[0.2, 0.4]`, 0 gives `[-1, 1]`.
- `tickFormatter(scale, { unit?, si? })` returns a label writer. Every label has the decimals of the
  step (`0.0`, `0.2`, `0.4`), thousands are grouped with a comma, negatives use the minus sign
  U+2212. `si: true` chooses one SI prefix for the axis from its largest bound (`2.5k`, `2.5 kN`).
  The unit follows a narrow no-break space.
- `thinLabels(scale, pixelLength, minGapPx)` returns the ticks that keep a label on an axis
  `pixelLength` pixels long: one tick in `k`, with labels on multiples of `k` steps, so zero is
  always labelled.
- `placeLabels(labels, { top, bottom })` returns vertical centres for labels (`{ y, height }`) such
  that none overlap and all stay inside the band, moving each label only as far as needed.
- `logTicks([min, max])` returns the powers of ten inside the domain; `min` must be above 0.
- `symlog(value, constant)` and `symlogInverse(value, constant)` are the symmetric log transform
  `sign(v) × log10(1 + |v| / constant)` and its inverse, continuous through 0.

```ts
import { niceScale, thinLabels, tickFormatter } from "@mcpview/components";

const scale = niceScale([0, 13871], { maxTicks: 6, bounds: "data" });
// { min: 0, max: 13871, step: 2500, ticks: [0, 2500, 5000, 7500, 10000, 12500] }
const label = tickFormatter(scale, { si: true, unit: "N" });
thinLabels(scale, 298, 80).map(label); // ["0.0 kN", "5.0 kN", "10.0 kN"]
```

The test fixture `src/fixtures/scale-oracle.json` holds the values these functions reproduce, taken
once from the reference mock-up code.

## Errors

Functions of the kit refuse invalid input with a `ViewComponentError`, a `TypeError` with:

- `code`: a stable code from the closed list `VIEW_COMPONENT_ERROR_CODES`;
- `context`: frozen facts, with the keys of the tool error contract (`field`, `observed`,
  `expected`, `limit`, `unit`, `allowed`, `reason`). `field` is a JSON Pointer into the arguments of
  the function, named by parameter (`/options/maxTicks`);
- `recovery`: one sentence built from the template of the code in `VIEW_COMPONENT_ERROR_RECOVERY`;
- `toJSON()`, so `JSON.stringify(error)` keeps all of the above.

`isViewComponentError(error)` tells it apart from other errors, including an error built by another
installed copy of the package. Match on `code`, not on the message.

| Code                           | Thrown by                                                                            | Context                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `SCALE_INVALID_DOMAIN`         | `niceScale`, `logTicks`                                                              | `field`, `reason` (`shape`, `non_finite`, `inverted`), `observed`, `min`, `max` |
| `SCALE_DOMAIN_PRECISION`       | `niceScale`                                                                          | `field`, `min`, `max`                                                           |
| `SCALE_LOG_NON_POSITIVE`       | `logTicks`                                                                           | `field`, `observed`, `expected`                                                 |
| `SCALE_INVALID_ARGUMENT`       | `niceScale`, `tickFormatter`, `thinLabels`, `placeLabels`, `symlog`, `symlogInverse` | `field`, `expected`, `observed`, `allowed`                                      |
| `SCALE_LABELS_OVERFLOW`        | `placeLabels`                                                                        | `observed`, `limit`, `unit`                                                     |
| `WIDGET_SIZE_UNSUPPORTED`      | `resolveWidgetSize`, `useWidgetSize`, `WidgetFrame`                                  | `kind`, `observed`, `allowed`                                                   |
| `WIDGET_KIND_MISMATCH`         | `resolveWidgetSize`, `useWidgetSize`, `WidgetFrame`                                  | `observed`, `expected`                                                          |
| `WIDGET_SIZE_INVALID_ARGUMENT` | `resolveWidgetSize`, `bySize`, `widgetBoundsStyle`, `WidgetFrame`                    | `field`, `expected`, `observed`, `allowed`                                      |
| `SURFACE_CHROME_INVALID`       | `mountComponentSurface`, `startSurfaceApp`                                           | `field`, `observed`, `allowed`                                                  |

`observed` is replaced by `observedType` when the refused value is not a string, a boolean or a
number. Later versions add codes to the list; existing codes keep their meaning. The prose
`TypeError` and `RangeError` messages of older functions are unchanged in this version.

## Common compositions

The kit stays small and non-prescriptive, leaving assembly to the caller. When multiple viewers
build the same assembly from the same primitives, this section is what they should have found first.

For a whole-view App, place a `PathBar` before one `SemanticElement density="card"`. Put numeric
evidence inside its `ElementBody` or an `ElementSection`: a bare plot directly in
`.mcp-view-surface-stack` touches the frame edge. The card body supplies the surrounding space.

### Named quantity section

`Card` + `MetricGrid` carries one named group of measurements. Repeat the pattern for each domain
region; `EmptyState` handles the no-data case without shifting layout.

```tsx
<Card title="Load margins">
  {items.length === 0 ? <EmptyState>No values recorded.</EmptyState> : <MetricGrid items={items} />}
</Card>;
```

### Datasheet body

A card-density `SemanticElement` reads as a datasheet only while every figure has one place. The
readings strip is the headline, so it shows either every measurement or none — a subset picked by
position is not a headline. Its tiles wrap into rows and a short last row widens them, so five
readings are four and one wide, never four and a hole. The body is `ElementSection`s, each naming
what it holds: measurements in a `DataTable` (one row per quantity, the unit in its own column),
documentary facts in a `KeyValueList layout="facts"`, artifacts in an `ArtifactRow`. Labels are
worded for the reader, never raw field names. One fingerprint closes the sheet in
`ElementProvenance`; nothing shown in a section is repeated there.

```tsx
<SemanticElement
  reference={reference}
  density="card"
  ident={<ElementIdent marker="OP" label="Operating point" detail="Admitted result · r150" />}
  reading={observables.length <= READING_STRIP_LIMIT ? observables.map(toReading) : []}
  body={
    <ElementBody>
      {observables.length > READING_STRIP_LIMIT && (
        <ElementSection title="Observables">
          <DataTable
            label="Observables"
            rows={observables}
            columns={QUANTITY_COLUMNS}
            rowKey={rowKey}
          />
        </ElementSection>
      )}
      <ElementSection title="Provenance">
        <KeyValueList layout="facts" items={provenanceFacts} />
        <ArtifactRow label="Admitted result" uri={artifact.id} fingerprint={artifact.fingerprint} />
      </ElementSection>
    </ElementBody>
  }
  provenance={<ElementProvenance label="Projection" value={projectionFingerprint} />}
/>;
```

### Artifact collection

`CollectionCard` + `ArtifactRow` keeps a single outer border for a bounded list of immutable
artifacts. Thread the count through `eyebrow` or `actions`; `EmptyState` fills the list body when
there is nothing to show. `CollectionCard` is available since 0.3.x; the `eyebrow` slot on `Card`
accepts any `ComponentChildren`, so a plain count string requires no extra component.

```tsx
<CollectionCard
  label="Build artifacts"
  title="Artifacts"
  eyebrow={artifacts.length > 0 ? `${artifacts.length} items` : undefined}
>
  {artifacts.length === 0
    ? <EmptyState>No artifacts recorded.</EmptyState>
    : artifacts.map((a) => (
      <ArtifactRow
        key={a.uri}
        label={a.label}
        uri={a.uri}
        verification={a.verification}
      />
    ))}
</CollectionCard>;
```

## Contributing interface translations

English is the default and reference language. French is an optional existing translation;
additional languages are contributions, not a prerequisite for building or improving a viewer.

`createTranslator` is a small renderer-neutral dictionary helper from the package root. Keep stable
keys in a complete base dictionary, and add language dictionaries as partial overrides. Select the
translator from the current host locale when rendering, so the same recorded result can change its
interface language without changing its data.

```ts
import { createTranslator } from "@mcpview/components";

const en = {
  technicalDetails: "Technical details",
  revisionLabel: "Revision {revision}",
};
const fr: Partial<Record<keyof typeof en, string>> = {
  technicalDetails: "Détails techniques",
  revisionLabel: "Révision {revision}",
};
const messages = createTranslator({ defaultLocale: "en", messages: en, translations: { fr } });
const t = messages(context.hostContext.locale);
t("technicalDetails");
t("revisionLabel", { revision: 17 });
messages.locale("fr-CA"); // "fr" — the dictionary actually selected
```

Lookup falls back **per key** through the exact locale, its language parents, then the base
dictionary: with an English base, `fr-CA` → `fr` → English. A missing entry in a partial dictionary
does not hide the base text. An absent or invalid host locale uses the configured default locale;
there is no global mutable locale. `messages.locale(hostLocale)` uses that same chain and returns
the exact registered locale, the matched parent, or the canonical default — pass it as
`documentLanguage` so `document.documentElement.lang` names the selected dictionary. Keep
interpolation names such as `{revision}` intact. Render returned messages as text, never as HTML.

Translate interface labels and helper text only. Preserve authored names, payload values, units,
identifiers, digests, server messages and literal contract states such as `documentary`,
`unverified`, `unresolved` or `TRACE GAP`. Use `Intl.NumberFormat` and `Intl.DateTimeFormat` with
the host locale for presentation; formatting must not convert units or overwrite the stored
evidence.

For a new locale contribution, use this short PR checklist:

- Name the locale tag and the dictionary being extended (shared interface or a particular MCP).
- Keep existing keys stable; add any new key to the base dictionary first.
- List deliberately missing translations and preserve every interpolation placeholder.
- Include one small example showing a translated label and fallback for an untranslated key.
- Check the changed wording in a narrow viewer, including accessible labels and technical details.
- Confirm that authored data and contract states retain their original bytes and meaning.

The kit exports its English and French interface dictionaries as `MCP_VIEW_MESSAGES_EN` and
`MCP_VIEW_MESSAGES_FR`. MCPs keep their domain-specific interface dictionaries beside their viewers;
they can reuse the same helper without importing a new localization runtime.

## Result-viewer scaffold (Deno/JSR only)

The project generator intentionally uses Deno filesystem APIs and `deno fmt`. The generated
`src/main.ts` is a component registry plus one `fromToolResult` projection handed to
`startSurfaceApp()` from `@mcpview/components/surface`; it hand-rolls no App lifecycle. Its
`build.ts` accepts `MCP_VIEW_MODULE` and `MCP_VIEW_COMPONENTS_MODULE` overrides (the `mod.ts` of a
local checkout); the `/surface` entry is derived from the latter unless
`MCP_VIEW_COMPONENTS_SURFACE_MODULE` names it. Run the generator from JSR:

```sh
deno run -A jsr:@mcpview/components@0.18.0/scaffold result-viewer ./result-viewer
```

The npm package contains only the runtime and presentation entry points. It does not export or ship
`@mcpview/components/scaffold`; Node ESM imports and CommonJS requires of that subpath are expected
to fail with `ERR_PACKAGE_PATH_NOT_EXPORTED` rather than loading a Deno-only module.

## Opening details and pinning context

The working version of `@mcpview/components/preact/controls` provides `useVisualItemGestures` for
views that handle navigation and context directly on data. Attach the returned callback ref to the
collection. Give each selectable mark a stable `data-visual-item` ID. In default navigation mode, a
click or tap immediately calls `onActivate(id)` at 0 ms (or `onToggle(id)` for pin-only items).
Cmd/Ctrl+click, long press, or Shift+Space calls `onToggle(id)`. When `selectionMode` is `true`,
clicks, taps, Enter, and Space on toggle-capable items call `onToggle(id)` immediately instead of
activating, `data-visual-selection-mode="true"` is reflected on the container, and `Escape` invokes
`onExitSelectionMode`. Supply `onAdd(ids)` for collections that support dragging a rectangle. It
receives the covered IDs on release. The viewer adds those identities to its current context and
uses its acknowledged state to draw the outline and update the basket.

```tsx
import { useId } from "preact/hooks";

const gestures = useVisualItemGestures({
  onActivate: openInvoice,
  onToggle: contextSupported ? toggleInvoice : undefined,
  onAdd: contextSupported ? addInvoices : undefined,
});
const statusId = useId();

return (
  <div ref={gestures} data-visual-selection-surface style={{ touchAction: "pan-y" }}>
    {contextSupported && (
      <>
        <span hidden id={`${statusId}-pinned`}>Pinned to context</span>
        <span hidden id={`${statusId}-unpinned`}>Not pinned</span>
      </>
    )}
    {invoices.map((invoice) => (
      <button
        key={invoice.name}
        type="button"
        data-visual-item={invoice.name}
        data-visual-selection-start
        data-visual-pinned={contextSupported ? String(isSelected(invoice.name)) : undefined}
        aria-label={`Open ${invoice.name}`}
        aria-describedby={contextSupported
          ? `${statusId}-${isSelected(invoice.name) ? "pinned" : "unpinned"}`
          : undefined}
        aria-keyshortcuts={contextSupported ? "Shift+Space" : undefined}
      >
        {invoice.name}
      </button>
    ))}
  </div>
);
```

`visualItemProps({ id, activation, pinned, pinnedStatusId, selectionMode })` returns these
attributes for you. It accepts `pinned: true | false | "mixed"` (`pressed` is a deprecated alias).

Accessibility contract: outside `selectionMode`, an element that carries `data-visual-item` and
opens a detail omits `aria-pressed`: a toggle button flips on its own click, Enter and Space, and
this one does not. An item that can toggle without an activation (`visualItemProps({ id, pinned })`
without `activation`), or any toggleable item when `selectionMode` is `true`, toggles on primary
action (click, tap, Enter, Space) and exposes `aria-pressed`. Expose the pin through
`data-visual-pinned` for styling, and state it as text: render two `hidden` nodes ("Pinned to
context" / "Not pinned", localized) with a `useId()` prefix (`DataTable` does this), and point
`aria-describedby` (or `pinnedStatusId`) at it. When the element already has its own description,
join the ids after the spread (`aria-describedby={`help ${statusId}-${isSelected(invoice.name) ?
"pinned" : "unpinned"}`}`): `visualItemProps` omits the attribute when it has no pin status, so it
never overwrites yours. Keep the label stable. Offer the explicit toggle with a `ContextPinButton`
placed beside the item, never inside it, because the children of `role="button"` are presentational
and the pin would become unreachable. Shift+Space is announced through `aria-keyshortcuts`.

Timing is configurable on `useVisualItemGestures`, `bindVisualItemGestures` and
`DataTable.contextSelection`. `doubleClickDelayMs` (default `0`, exported as
`VISUAL_ITEM_DOUBLE_CLICK_DELAY_MS`) activates dual-action items immediately at 0 ms and never
toggles on double-click. Pass a positive value (such as `500`, equal to the `@mcpview/view`
arbiter's `doubleClickDelayMs` when an App combines both) only to opt into legacy delayed-click
arbitration. Keyboard, touch taps, pin-only items, `selectionMode` and items that cannot toggle
always act immediately. `holdDelayMs` (default 550, `VISUAL_ITEM_HOLD_DELAY_MS`) is the long-press
duration. Invalid values throw a `RangeError`: `doubleClickDelayMs` must be finite, at least 0 and
at most 2_147_483_647 ms, `holdDelayMs` finite, above 0 and at most 2_147_483_647 ms (the longest
delay `setTimeout` honours). Only an omitted or `undefined` value selects the default; `null`
throws.

Rectangles can start in the collection background or on a mark with `data-visual-selection-start`.
For draggable cards, leave the mark unflagged so the background starts a rectangle and the card
keeps its drag action. An image inside a rectangle start can also declare `draggable={false}` to
disable native image dragging explicitly.

Custom surfaces can supply `getItemBounds` and `intersectsItem` for their geometry, including marks
partially or completely covered by an opaque overlay. `DataTable` accounts for a continuous
top-sticky `thead` in its own table.

For viewers with explicit buttons, import `DisclosureChevron` and `ContextPinButton` from the same
entry. A standalone viewer can call `installMcpViewInteractionStyles()` once in its document, or
include `MCP_VIEW_INTERACTION_CSS` in its own stylesheet. The full MCPView theme already includes
these styles.

Place `DisclosureChevron` before the identity inside the button that opens a detail. Place
`ContextPinButton` beside that button, at the end of the row. The pin accepts a localized `label`, a
controlled `pressed` state, and `onToggle(shiftKey)`. Use `group` for a collection, with
`pressed="mixed"` when part of it is pinned. Show the pin when the host accepts context. The viewer
owns the item identity, the pin state and the operation sent to the host.

```tsx
<div class="mcp-view-disclosure-row">
  <button type="button" aria-expanded={open} onClick={openInvoice}>
    <DisclosureChevron expanded={open} /> {invoice.name}
  </button>
  <ContextPinButton label={pinLabel} pressed={pinned} onToggle={toggleInvoicePin} />
</div>;
```

`DataTable` can handle the gestures on the rows themselves. In this example `context` comes from
`useActiveContext(controller, scopeKey)`. The app supplies `invoiceContext(row)`, which returns a
stable `ContextSelectionItem` for that invoice.

```tsx
<DataTable
  label="Invoices"
  rows={invoices}
  rowKey={(invoice) => invoice.name}
  columns={columns}
  getDisclosure={(invoice) => ({
    label: `Open ${invoice.name}`,
    onOpen: () => openInvoice(invoice.name),
  })}
  selected={(invoice) => context.isSelected(invoiceContext(invoice))}
  contextSelection={contextSupported
    ? {
      onToggle: (invoice) => context.toggle(invoiceContext(invoice)),
      onAdd: (invoices) => context.select(invoices.map(invoiceContext), "add"),
    }
    : undefined}
/>;
```

A click opens the invoice immediately through its disclosure at 0 ms. Cmd/Ctrl+click, long press,
Shift+Space, or a primary click in `selectionMode` toggles the targeted invoice. Dragging a
rectangle with the mouse adds the covered rows in one context update. Touch users can scroll
horizontally. The selection outline follows the existing data cells and surrounds each run of
adjacent joined rows. A focused row announces its context status using
`contextSelection.labels.selected` or `contextSelection.labels.unselected` if provided. Pass
localized labels and use acknowledged selection state so that both the contour and the announcement
follow the host's reply.

Custom tables can use the same contour by installing `MCP_VIEW_CONTEXT_ROW_CSS` from
`@mcpview/components/preact/controls`; it is also included by `installMcpViewInteractionStyles()`.
Set `data-mcp-view-context-row="selected"` on each joined `tr`. For a list layout, put the attribute
on each row wrapper and `data-mcp-view-context-row-outline` on its content. If the wrapper also
contains an open detail below the row, mark the wrapper with `data-mcp-view-context-row-break` to
end that outline. `--mcp-view-context-row-accent` overrides the default `--mcp-view-accent` colour.

Rows without a disclosure retain their optional `onSelect` action. A `TreeList` branch expands from
its row when there is no selection action. When `onSelect` is supplied, the branch keeps its leading
disclosure and the label performs the selection.

On a KPI chart, a click can update a linked panel for the chosen month. A context gesture on another
month targets that month and preserves the period on display.

## Active context

`@mcpview/components/preact/context` exports `ActiveContextChip`, `useActiveContext`,
`MCP_VIEW_CONTEXT_BASKET_CSS`, `MCP_VIEW_CONTEXT_SELECTION_CSS` and English/French labels through
`contextBasketLabels(locale)`. This narrow entry uses an existing `@mcpview/view/context` controller
and loads no App lifecycle, surface mounting or embedded fonts. Preact remains an optional peer.

Create the controller once outside the component tree, then call
`useActiveContext(controller, scopeKey)` in the view. The hook subscribes to acknowledged
selections, pending updates, failures and root-scoped actions. `selectionState(itemOrId)` exposes
`selected | adding | removing | none` for rows/cards immediately, including provisional pointer
intent; `isSelected(item)` retains its ACK-confirmed meaning. `ActiveContextChip` displays the
basket and calls the supplied removal, clear and optional retry callbacks. Labels, tool-resolvable
IDs, grouping and resource disclosure belong to the App; groups affect presentation rather than the
wire snapshot.

```ts
import { createActiveContextController, createActiveContextPolicy } from "@mcpview/view/context";
import {
  ActiveContextChip,
  contextBasketLabels,
  MCP_VIEW_CONTEXT_BASKET_CSS,
  MCP_VIEW_CONTEXT_SELECTION_CSS,
  useActiveContext,
} from "@mcpview/components/preact/context";
```

Install the exported CSS once for the view; importing the entry does not inject styles. The chip
keeps confirmed selections visible while an update is pending or fails, exposes failures to
assistive technology and lets the App provide retry. Accepted Retry restores focus to a retained
basket control, or an external control if the basket disappears; rejected results preserve focus.
Use explicit buttons for selection/removal alongside optional gestures. Before sending a resource,
show its name, byte size and that it will be sent to the model.

For optional row styling, install `MCP_VIEW_CONTEXT_SELECTION_CSS` alongside the shared
`MCP_VIEW_THEME_CSS` from `@mcpview/components`. Apply class `mcp-view-context-selection` and
`data-context-state={context.selectionState(item)}` to the selection control. The styles use the
shared light/dark theme tokens; dashed borders distinguish adding/removing from confirmed selection.
Expose the pending state in accessible text or `aria-busy`, and derive desired `aria-pressed` from
`selected`/`adding`. The basket count still uses acknowledged selections. Connect `onPreview` to
`context.previewToggle(item)` for immediate row feedback during the arbiter's default 500 ms delay.

See the [context example](../view/examples/context/README.md) for a complete integration. The
controls are experimental. An ACK confirms host acceptance only; model consumption, production host
behavior and cross-iframe ownership require separate validation.
