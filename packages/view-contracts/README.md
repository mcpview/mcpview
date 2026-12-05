# @mcpview/contracts

Dependency-free contracts for MCP App resources, composition, recorded viewer sessions, widget
sizes, tool errors, and quantity formatting.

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

## Tool errors

A planned failure of an MCP tool is a completed `tools/call` result with `isError: true`, not a
JSON-RPC error. Its `structuredContent.error` follows the contract `mcpview.tool-error/1`
(`TOOL_ERROR_SCHEMA`). A server declares its codes once in a catalog and builds each error from it.

```ts
import {
  defineToolErrorCatalog,
  readToolError,
  RESERVED_TOOL_ERRORS,
  toolErrorResult,
} from "@mcpview/contracts";

export const SLICER_ERRORS = defineToolErrorCatalog({
  INVALID_INPUT: RESERVED_TOOL_ERRORS.INVALID_INPUT,
  SLICER_TIMEOUT: {
    retryable: false,
    effects: "none",
    recovery: (context) =>
      `Call again with a larger timeout_ms (at most ${context.maxAllowed}) or a simpler STL.`,
  },
});

const error = SLICER_ERRORS.create(
  "SLICER_TIMEOUT",
  "PrusaSlicer did not finish within 120000 ms.",
  { field: "/timeout_ms", limit: 120000, maxAllowed: 1800000, unit: "ms" },
);
const result = toolErrorResult("prusaslicer_estimate_fff", error);
// result.content[0].text:
// "[prusaslicer_estimate_fff] SLICER_TIMEOUT: PrusaSlicer did not finish within 120000 ms.
//  Recovery: Call again with a larger timeout_ms (at most 1800000) or a simpler STL."
readToolError(result)?.code; // "SLICER_TIMEOUT"
```

`toolErrorResult` returns a frozen result; spread it to add `_meta`. `readToolError` returns the
payload of a conforming result and `undefined` for any other shape. `new ToolError(fields)` builds
an error without a catalog.

| Field           | Rule                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------- |
| `schemaVersion` | always `mcpview.tool-error/1`                                                                |
| `tool`          | the domain operation whose handler failed, 1 to 128 characters (MCP tool name rule, SEP-986) |
| `code`          | `TOOL_CODE_PATTERN`: UPPER_SNAKE, at most 64 characters, from a closed list per server       |
| `message`       | one English sentence stating the fact, at most 300 characters, no tool prefix                |
| `context`       | flat facts, normalized as described below                                                    |
| `recovery`      | one imperative sentence for the calling agent, at most 500 characters                        |
| `retryable`     | `true` only when the identical request can succeed later with no change                      |
| `effects`       | `possible` when something may persist after the failure, otherwise `none`                    |

`content[0].text` repeats the payload as `[tool] CODE: message. Recovery: recovery.`
(`toolErrorText`). This is the template of `formatCodeModeError` in `@mcpview/compose`, which writes
`[execute]` in place of the tool name.

### Field rules

- `code` has one recovery branch. A sub-case that does not change the action goes in
  `context.reason`, a closed snake_case value. Do not define one code per tool, one code per
  JavaScript class, or a catch-all code.
- `message` and `recovery` quote a caller value only through `clipValue(value)` (at most 64
  characters; a longer value keeps its end after a `…` prefix). They carry no private temporary
  path, random suffix, timestamp or stack.
- `recovery` comes from the catalog, as a function of `context` only. When the caller cannot act, it
  says who can ("Ask the operator to …").
- `context` keys are camelCase (`TOOL_CONTEXT_KEY_PATTERN`). Values are strings, finite numbers,
  booleans or string arrays. A missing key means unknown; `null` is not a value. Reserved keys have
  a fixed type, listed below.
- Pointers are relative to the arguments of the domain operation. Under `run_snippet` with
  `context.snippet`, they are relative to `args.input`.

| Type                      | Reserved keys                                                                                                                                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| string                    | `field` (JSON Pointer, omitted for the root), `keyword`, `path`, `unit`, `reason` (snake_case, at most 64 characters), `engineMessage`, `cdpMethod`, `osCode`, `signal`, `stderrTail`, `stdoutTail`, `phase`, `snippet`, `resourceUri` |
| number                    | `limit`, `maxAllowed`, `exitCode`, `retryAfterMs`                                                                                                                                                                                      |
| string, number or boolean | `observed`, `expected`, `requested`, `applied`                                                                                                                                                                                         |
| string array              | `fields`, `allowed`, `truncated` (keys of the context)                                                                                                                                                                                 |

### Normalization

`new ToolError(fields)`, a catalog's `create` and `toolErrorPayload` normalize sizes the same way
every time:

| Case                                                                                                                | Result                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| context string over 1024 characters                                                                                 | the last 1024 characters are kept; the key is added to `truncated`                                     |
| context array over 32 items                                                                                         | the first 32 items are kept, each item keeps its last 1024 characters; the key is added to `truncated` |
| `message` over 300 or `recovery` over 500 characters                                                                | the first 299 (or 499) characters followed by `…`                                                      |
| more than 15 fact keys, `null`, nested object, non-finite number, non-camelCase key, reserved key of the wrong type | `ToolErrorContractError` (a `TypeError`): a defect of the call site                                    |

`truncated` lists the shortened keys in key order and counts as the sixteenth key. Lengths are
JavaScript string lengths; a surrogate pair is never split. `readToolError` never returns
`undefined` for the output of `toolErrorResult`, whatever the size of the caller values. The same
holds for `readToolWarnings` on warnings built by `defineToolWarningCatalog(...).create`.

Process output and engine text go through `redactPrivatePaths(text, [[dir, "<token>"]])` first. It
replaces each path in its raw form and in its `/private` macOS form, longest path first. A path is
replaced only where its name ends: `/tmp/a` matches in `/tmp/a/x`, `/tmp/a.` and `"/tmp/a"`, not in
`/tmp/ab` or `/tmp/a.txt`. Name characters are letters, digits, marks and `_ - ~ + @ % = # $`; a `.`
belongs to the name when a name character follows it. A path that ends with `/` matches whatever
follows it, and the same rule applies to the start of a path. A path must contain a letter or a
digit and no `<` or `>`. `boundedTail(text)` then returns `{ tail, truncated }`: put `tail` in
`stderrTail` or `stdoutTail`, and list that key in `context.truncated` when `truncated` is `true`.

### INVALID_INPUT

`invalidInputError(validate.errors)` builds `INVALID_INPUT` the same way for `@mcpview/server` and
`@mcpview/compose`. Run ajv with `TOOL_INPUT_AJV_OPTIONS` (`allErrors`, `verbose`) and pass the
errors right after the `validate` call. Errors under a failing `oneOf`, `anyOf` or `not` are
dropped, and the first remaining error leads. This includes the errors that ajv reports at the
target of a local `$ref` written in a branch. Errors reached through a recursive `$ref`, which ajv
reports from the root of the referenced schema, are not recognized. The context carries `field`,
`keyword`, `limit`, `unit` (`chars`, `items`, `properties`), `expected`, `allowed`, `observed`,
`fields` and `violationCount`. `observed` is the failing scalar value, or a length or a count for
the length and count keywords; it is never an object or an array. For a combinator at the root,
`field` is omitted and `fields` lists the `required` properties of each branch; a `$ref` branch
contributes the properties named by its `required` errors. When a branch requires no property, or
two branches require the same one, `fields` is `[""]`.

| Keyword                                  | Message                                                           | Recovery                                              |
| ---------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| `maximum`                                | `Argument {field} must be <= {limit}.`                            | `Set {field} to a value <= {limit} and call again.`   |
| `exclusiveMaximum`                       | `Argument {field} must be < {limit}.`                             | `Set {field} to a value < {limit} and call again.`    |
| `minimum`                                | `Argument {field} must be >= {limit}.`                            | `Set {field} to a value >= {limit} and call again.`   |
| `exclusiveMinimum`                       | `Argument {field} must be > {limit}.`                             | `Set {field} to a value > {limit} and call again.`    |
| `required`                               | `Argument {field} is required.`                                   | `Add the required argument {field}.`                  |
| `additionalProperties`                   | `Argument {field} is not accepted.`                               | `Remove the unknown argument {field}.`                |
| `type`, `const`                          | `Argument {field} must be {expected}.`                            | `Pass a value of the expected form in {field}.`       |
| `pattern`                                | `Argument {field} must match the pattern {expected}.`             | `Pass a value of the expected form in {field}.`       |
| `enum`                                   | `Argument {field} must be one of the allowed values.`             | `Pass a value of the expected form in {field}.`       |
| `minLength`, `minItems`                  | `Argument {field} must have at least {limit} {unit}.`             | `Lengthen {field} to at least {limit} {unit}.`        |
| `maxLength`, `maxItems`, `maxProperties` | `Argument {field} must have at most {limit} {unit}.`              | `Shorten {field} to at most {limit} {unit}.`          |
| `oneOf` at the root                      | `Exactly one of {fields} is required.`                            | `Pass exactly one of {fields}.`                       |
| `anyOf` at the root                      | `At least one of {fields} is required.`                           | `Pass at least one of {fields}.`                      |
| `not`                                    | `Argument {field} combines arguments that exclude each other.`    | `Remove one of the conflicting arguments in {field}.` |
| `not` at the root                        | `Arguments {fields} exclude each other.`                          | `Remove one of {fields}.`                             |
| other keywords                           | `Argument {field} does not satisfy the schema keyword {keyword}.` | `Correct {field} and call again.`                     |

Pointers in the text go through `clipValue`. With a limit of 1 the unit is singular: `1 char`,
`1 item`, `1 property`. A `oneOf` or `anyOf` away from the root, or one without `required` branches,
gives `Argument {field} must match exactly one of the allowed forms.` (or `at least one of`), with
the recovery `Pass a value of the expected form in {field}.` At the root, the message starts with
`The arguments` instead of `Argument {field}`, and another keyword gives
`The arguments do not satisfy the schema keyword {keyword}.` with the recovery
`Correct the arguments and call again.`

### Reserved codes

`RESERVED_TOOL_ERRORS` holds the specs of the codes shared by every server. A server that emits one
puts the spec object itself in its catalog; `defineToolErrorCatalog` throws
`TOOL_ERROR_RESERVED_REDEFINED` on a copy.

| Code            | Emitted by                                                   | `retryable` | `effects`                               | Recovery                                                    |
| --------------- | ------------------------------------------------------------ | ----------- | --------------------------------------- | ----------------------------------------------------------- |
| `INVALID_INPUT` | input validation of `@mcpview/server` and `@mcpview/compose` | `false`     | `none`                                  | the template of the failing keyword, see above              |
| `UNAVAILABLE`   | `run_snippet` of `@mcpview/compose`, for an unknown snippet  | `false`     | `none`                                  | `Call list_snippets and use a listed name.`                 |
| `CANCELLED`     | a server whose request signal was aborted                    | `true`      | `possible` if `phase` is `output_write` | `Call again if the result is still needed.`                 |
| `BUSY`          | `@mcpview/server`, at its concurrency limit                  | `true`      | `none`                                  | `Call again later; the server is at its concurrency limit.` |
| `RATE_LIMITED`  | `@mcpview/server`, over a rate limit                         | `true`      | `none`                                  | `Call again after retryAfterMs milliseconds.`               |

The `RATE_LIMITED` recovery names the context key `retryAfterMs` instead of its value, so the text
does not depend on time. `UNAVAILABLE` covers an unknown or unauthorized snippet only, since its
recovery names `list_snippets`. A server whose engine or backend cannot be reached defines its own
code, such as `SLICER_UNAVAILABLE`.

### Warnings and analysis status

A successful result reports what it adjusted with `warnings`: entries `{ code, message, context }`
built by `defineToolWarningCatalog(codes).create` and read with `readToolWarnings`, one entry per
code. Each optional analysis reports an `AnalysisStatus`: `complete` (no warning), `partial` (at
least one warning) or `skipped` (exactly one warning), read with `readAnalysisStatus`.

### Output schemas

MCP SDK 1.x clients validate `structuredContent` on errors too. A tool that declares an
`outputSchema` publishes `withToolErrorEnvelope(outputSchema)`, which returns a new object
`{ type: "object", anyOf: [outputSchema, envelope] }` and accepts either the success shape or the
error envelope. The output schema becomes a branch of the wrapper, so its `$defs` and `definitions`
move to the root of the wrapper, where `#/$defs/<name>` and `#/definitions/<name>` still resolve.
Any other reference to the root of the output schema, such as `#` or `#/properties/a`, throws
`TOOL_ERROR_ARGUMENT_INVALID` with `reason: "root_pointer_ref"`. An output schema with its own `$id`
resolves its references against itself and is used as is.

`TOOL_ERROR_ENVELOPE_JSON_SCHEMA`, `TOOL_WARNING_JSON_SCHEMA` and `ANALYSIS_STATUS_JSON_SCHEMA` are
the JSON Schema 2020-12 fragments; they compile in ajv strict mode. The envelope schema checks the
shape, the bounds, the number of facts (15, plus `truncated`), the types of the reserved context
keys, the form of `reason` and `truncated`, and that `message` and `recovery` are not blank. Only
`readToolError` checks that `truncated` names keys of the context.
`CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT` is a conforming error `structuredContent` to validate an
output schema against.

### Contract errors

A fault of the calling code throws a `ToolErrorContractError`, a `TypeError` with the same fields as
`WidgetLayoutError`: `code`, a frozen `context`, `recovery` and `toJSON()`. `context.field` is a
JSON Pointer that starts with the parameter name, and `context.reason` is snake_case when present.

| Code                               | Raised when                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `TOOL_ERROR_FIELD_INVALID`         | a field of the error or the tool name has the wrong type or is out of bounds (`context.expected`)     |
| `TOOL_ERROR_CODE_INVALID`          | a code does not match `TOOL_CODE_PATTERN`                                                             |
| `TOOL_ERROR_CONTEXT_INVALID`       | a context key or value is not allowed (`context.reason`)                                              |
| `TOOL_ERROR_CONTEXT_TOO_MANY_KEYS` | the context has more than 15 fact keys (`context.limit`)                                              |
| `TOOL_ERROR_CODE_UNKNOWN`          | an error or warning catalog receives a code it does not declare (`context.allowed`)                   |
| `TOOL_ERROR_CODE_DUPLICATE`        | a warning catalog lists a code twice                                                                  |
| `TOOL_ERROR_RESERVED_REDEFINED`    | a catalog gives a reserved code a spec other than the one in `RESERVED_TOOL_ERRORS`                   |
| `TOOL_ERROR_SPEC_INVALID`          | a spec is malformed, or its `recovery` or `effects` function returns an invalid value                 |
| `TOOL_ERROR_ARGUMENT_INVALID`      | another argument is invalid, such as a value that is not a `ToolError` or an empty list of ajv errors |

## Quantity formatting

Pure functions that turn numbers into display text, for view components and for the text of tool
results. They read no locale, clock or random source, and return the same string for the same
arguments. In the examples below, every space inside a formatted value is U+202F.

```ts
import {
  formatCurrency,
  formatDuration,
  formatExtent,
  formatFixed,
  formatQuantity,
  formatScientific,
  humanizeLabel,
} from "@mcpview/contracts";

formatQuantity(-0.001238, { unit: "A", si: true }); // "−1.24 mA"
formatQuantity(493914.2758, { unit: "J", si: true }); // "494 kJ"
formatQuantity(493914.2758, { unit: "J" }); // "494 000 J"
formatQuantity(999.95, { unit: "V", si: true }); // "1.00 kV"
formatQuantity(1e-30, {}); // "1.00 × 10⁻³⁰"
formatQuantity(0, { clampedAt: "min" }); // "≤ 0"
formatFixed(2.675, 2); // "2.68"
formatScientific(1.47413e-5, 3); // "1.47 × 10⁻⁵"
formatDuration(3725, { precision: "s" }); // "1 h 02 min 05 s"
formatDuration(0.25, { precision: "ms" }); // "250 ms"
formatCurrency(-12.5, "CHF"); // "−CHF 12.50"
formatExtent(0.00095, 0.0012, { unit: "V", si: true }); // "950 µV – 1.20 mV"
humanizeLabel("maxFEAStress"); // "Max FEA stress"
```

Rules of `formatQuantity`:

- `sig` is the number of significant digits, from 1 to 6. It is 3 when omitted
  (`FORMAT_DEFAULT_SIG`). Trailing zeros are kept: `5.00`, `0.500`.
- Rounding is half up on the shortest decimal form of the number (the digits of `String(value)`),
  not on its binary value.
- An exact integer of 10 or more is written in full when it is below 1000 with `si: true`, or below
  10^6 without: `20`, `1 232`.
- `si: true` adds an SI prefix from n to G when the rounded magnitude is outside [0.1, 1000). Set it
  only for units without a prefix (`V`, `A`, `W`, `J`, `s`, `N`, `Hz`). `si` is `false` when
  omitted. `si: true` needs a non-empty `unit`: a bare prefix such as `1.00 m` reads as a unit, so
  the call throws `FORMAT_INVALID_ARGUMENT` with `reason: "si_without_unit"`.
- A value outside the prefix range (with `si: true`), or outside [0.01, 10^6) (with `si: false`), is
  written as `m × 10ⁿ` with superscript digits.
- The notation is chosen on the rounded value, so 999.95 V gives 1.00 kV.
- Zero and negative zero are `0`. `signed: true` adds `+` before positive values. `clampedAt: "min"`
  adds `≤` and `clampedAt: "max"` adds `≥`.

In every function, a negative number starts with the minus sign U+2212, never an ASCII hyphen. The
narrow no-break space U+202F separates a number from its unit and groups integer digits by three
from 4 digits on. It is the only space in a formatted number. `humanizeLabel` joins words with
ordinary spaces.

- `formatFixed(value, decimals, { unit })` writes exactly `decimals` decimals, from 0 to 20
  (`FORMAT_MAX_DECIMALS`). Zero keeps its decimals (`0.00`), and a negative value that rounds to
  zero has no sign.
- `formatScientific(value, sig)` writes `m × 10ⁿ` with `sig` significant digits (`FormatSig`, 1 to
  6). Zero is `0`.
- `formatDuration(seconds, { precision })` takes `precision` `"s"` or `"ms"`, with no default. The
  parts are `d`, `h`, `min` and `s`, from the largest non-zero part down; smaller parts are padded
  to two digits. With `"ms"`, a duration below one second is written in `ms`.
- `formatCurrency(value, code)` accepts the codes of `FORMAT_CURRENCIES` (CHF, EUR, GBP, JPY, USD,
  typed `FormatCurrencyCode`), with their minor digits (0 for JPY). Other codes are refused; use
  `formatFixed(value, 2, { unit: "SEK" })` instead.
- `formatExtent(min, max, options)` takes the options of `formatQuantity` without `clampedAt`. The
  unit is written once when both ends share it, and a zero end takes the unit of the other end.
- `humanizeLabel(id, dictionary)` returns `dictionary[id]` when it is an own key. Otherwise
  snake_case, kebab-case and camelCase become sentence case. In an identifier that has lower-case
  letters, an all-caps word is kept as an acronym: `maxFEAStress` gives `Max FEA stress` and
  `user_ID` gives `User ID`. An identifier with no lower-case letter is read as plain words:
  `PAYMENT_SENT` gives `Payment sent` and `ID` gives `Id`. Map such an acronym in the dictionary:
  `humanizeLabel("ID", { ID: "ID" })` gives `ID`.

### Errors

Invalid arguments throw a `FormatError`, a `TypeError` with the same fields as `WidgetLayoutError`:
`code`, a frozen `context`, `recovery` and `toJSON()`. `context` is a `ToolErrorContext` that uses
the reserved keys above, so a tool can pass it on as the context of a `ToolError`:

- `field` is a JSON Pointer that starts with the parameter name: `/value`, `/sig`, `/options/unit`,
  `/dictionary/<id>`;
- `observed` holds the refused scalar. A string longer than 64 characters is cut as `clipValue`
  does, with `truncated: ["observed"]`. `observedType` replaces it for `null`, arrays, objects and
  `undefined`;
- `allowed` lists strings, for example `["1", "2", "3", "4", "5", "6"]` for `sig`.

`options` must be a plain object: a `Date`, a `Map` or an array is refused with `wrong_type`.

| Code                      | Raised when                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FORMAT_INVALID_NUMBER`   | a number argument is NaN, ±Infinity or not a number (for NaN and ±Infinity, `context.observed` is `"NaN"`, `"Infinity"` or `"-Infinity"`)                          |
| `FORMAT_INVALID_SIG`      | `sig` is not an integer from 1 to 6 (`context.allowed`)                                                                                                            |
| `FORMAT_INVALID_ARGUMENT` | another argument or option is invalid (`context.reason`: `wrong_type`, `not_allowed`, `out_of_range`, `unknown_option`, `si_without_unit`, `min_greater_than_max`) |
