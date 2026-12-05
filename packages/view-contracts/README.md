# @mcpview/contracts

Dependency-free contracts for MCP App resources, composition, recorded viewer sessions, and widget
sizes.

The package is safe to import from MCP servers, hosts, agents, and browser Apps. Its public module
graph has no DOM, MCP Apps runtime, MCP SDK, React, or Preact dependency.

## Install

```bash
# Deno (JSR)
deno add jsr:@mcpview/contracts

# Node (npm)
npm i @mcpview/contracts
```

```ts
import {
  defineViewAppManifest,
  VIEW_APP_MANIFEST_SCHEMA,
  VIEWER_SESSION_APPLY_ACTION,
} from "@mcpview/contracts";

export const manifest = defineViewAppManifest({
  schemaVersion: VIEW_APP_MANIFEST_SCHEMA,
  app: { id: "io.casys.cad.results", title: "CAD results", version: "1.0.0" },
  resources: [{
    uri: "ui://mcp-cad/results-viewer",
    ownership: "whole-view",
    resultSchemas: ["io.casys.cad.execution/1.0"],
    acceptedActions: [VIEWER_SESSION_APPLY_ACTION],
    sessionSchemas: ["io.casys.thread.cad-viewer-session/1.0"],
  }],
});
```

`viewer.session.apply` and `sessionSchemas` are an inseparable resource-level declaration. The
payload stays opaque to the host and is validated by the owning App. Component catalogs are optional
for `whole-view` resources and required only for `component-catalog` resources.

Schema identities must end in an exact numeric version such as `/1.0` or `/1.2.3`; mutable aliases
(`latest`, `stable`, `v1`) and version ranges are rejected. Every manifest array, including nested
JSON arrays in component props, must be dense and carry no additional own properties.

## Widget sizes and layouts

A widget view declares its kind and the sizes it supports. Each kind and size maps to one preset: a
width and a maximum height in CSS pixels. Widgets on a board are separated by `WIDGET_GUTTER_PX` (10
px).

| Kind                        | `small`   | `medium`  | `large`   |
| --------------------------- | --------- | --------- | --------- |
| `stat`                      | 380 × 160 | 640 × 160 | 640 × 330 |
| `table`, `chart`, `diagram` | 380 × 330 | 640 × 330 | 960 × 500 |

The second number is a maximum height, not a fixed height. Elastic content such as a plot fills it;
content with a natural height, such as a short table or a stat, may use less.

```ts
import { defineWidgetLayout, widgetLayoutPresets, widgetLayoutWidths } from "@mcpview/contracts";

const layout = defineWidgetLayout({ kind: "stat", sizes: ["large", "small", "medium"] });
// { version: 1, kind: "stat", sizes: ["small", "medium", "large"] }
widgetLayoutWidths(layout); // [380, 640]: medium and large share 640 px
widgetLayoutPresets(layout)[2]; // { size: "large", width: 640, maxHeight: 330 }
```

`sizes` is required. Sizes are stored in canonical order (`small`, `medium`, `large`) whatever the
input order, and every returned value is frozen. Use `parseWidgetLayout(value)` for a layout read
from the network.

### Host size context

A host tells a view which preset it was given with the host context key `io.mcpview.widget-size/v1`
(`WIDGET_SIZE_CONTEXT_KEY`). The width alone is not enough: stat medium and stat large are both 640
px wide.

```ts
import {
  defineWidgetSizeContext,
  readWidgetSizeContext,
  WIDGET_SIZE_CONTEXT_KEY,
} from "@mcpview/contracts";

// Host
const hostContext = { [WIDGET_SIZE_CONTEXT_KEY]: defineWidgetSizeContext("stat", "large") };

// View
readWidgetSizeContext(hostContext);
// { version: 1, kind: "stat", size: "large", width: 640, maxHeight: 330 }
```

`readWidgetSizeContext` returns `null` when the key is absent. It throws when the key is present but
malformed, or when its width or maximum height differs from the preset.

### Declared widget views

A server lists the widget views that can render a tool's results under the `_meta` key
`io.mcpview/views` (`DECLARED_WIDGET_VIEWS_META_KEY`), at most 16 views. A host or a Code Mode
program selects one by name.

```ts
import { defineWidgetLayout, withDeclaredWidgetViews } from "@mcpview/contracts";

const tool = withDeclaredWidgetViews({ name: "render_still" }, [{
  name: "studio-still",
  resourceUri: "ui://render/studio-still",
  title: "Studio render",
  layout: defineWidgetLayout({ kind: "chart", sizes: ["small", "medium", "large"] }),
}]);
```

`readDeclaredWidgetViews(meta)` reads the list back from a `_meta` object and returns `[]` when the
key is absent. `supportedWidths` is deprecated but still accepted on its own; when a view declares
both, `supportedWidths` must equal `widgetLayoutWidths(layout)`. This key is distinct from
`dev.mcpview/declared-view` (`DECLARED_VIEW_META_KEY`), which selects the single resource that
renders one result.

### Errors

Every function above throws a `WidgetLayoutError` (a `TypeError`) when its input is invalid. Match
on `error.code`, read the facts in `error.context`, and apply `error.recovery`.

| Code                                | Raised when                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `WIDGET_LAYOUT_INVALID_SHAPE`       | the layout or its `sizes` has the wrong type, or a field is unknown                |
| `WIDGET_LAYOUT_UNSUPPORTED_VERSION` | the layout version is not 1                                                        |
| `WIDGET_LAYOUT_UNKNOWN_KIND`        | the kind is not in `WIDGET_KINDS` (`context.allowed`)                              |
| `WIDGET_LAYOUT_UNKNOWN_SIZE`        | a size is not in `WIDGET_SIZES` (`context.allowed`)                                |
| `WIDGET_LAYOUT_EMPTY_SIZES`         | `sizes` is empty                                                                   |
| `WIDGET_LAYOUT_DUPLICATE_SIZE`      | a size appears twice (`context.size`)                                              |
| `WIDGET_SIZE_CONTEXT_INVALID`       | the host size context is malformed or differs from the preset (`context.expected`) |
| `WIDGET_VIEWS_TOO_MANY`             | more than 16 views are declared (`context.limit`)                                  |
| `WIDGET_VIEW_INVALID`               | a declared view is malformed (`context.index`, and `context.field` when known)     |
| `WIDGET_VIEW_DUPLICATE_NAME`        | two declared views share a name (`context.name`)                                   |
| `WIDGET_VIEW_WIDTHS_MISMATCH`       | `supportedWidths` differs from the layout widths (`context.expected`)              |
