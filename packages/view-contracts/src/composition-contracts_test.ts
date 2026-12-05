import { assert, assertEquals, assertFalse, assertStrictEquals } from "@std/assert";

import * as contracts from "../mod.ts";
import {
  defineSemanticSelection,
  SEMANTIC_SELECTION_CHANGED_EVENT,
  SEMANTIC_SELECTION_SCHEMA,
} from "../mod.ts";
import * as format from "./format.ts";
import * as toolError from "./tool-error.ts";

Deno.test("contracts entry is reusable without the iframe runtime", async () => {
  for (
    const path of [
      `${import.meta.dirname}/../mod.ts`,
      `${import.meta.dirname}/app-manifest.ts`,
      `${import.meta.dirname}/composition-contracts.ts`,
      `${import.meta.dirname}/widget-layout.ts`,
      `${import.meta.dirname}/declared-widget-views.ts`,
      `${import.meta.dirname}/tool-error.ts`,
      `${import.meta.dirname}/format.ts`,
    ]
  ) {
    const source = await Deno.readTextFile(path);
    assertFalse(source.includes("@modelcontextprotocol/ext-apps"));
    assertFalse(source.includes("@modelcontextprotocol/sdk"));
    assertFalse(source.includes("window."));
    assertFalse(source.includes("document."));
    // No runtime dependency: every import specifier is a module of this package.
    for (const match of source.matchAll(/\bfrom\s+"([^"]+)"/g)) {
      assert(match[1].startsWith("./"), `${path} imports ${match[1]}`);
    }
  }

  assertEquals(SEMANTIC_SELECTION_CHANGED_EVENT, "semantic.selection.changed");
  assertEquals(
    defineSemanticSelection({
      mode: "replace",
      references: [{ domain: "cad", kind: "face", id: "face-12" }],
    }).schema,
    SEMANTIC_SELECTION_SCHEMA,
  );
});

Deno.test("the entry re-exports every value of the tool error and format modules", () => {
  const entry: Record<string, unknown> = contracts;
  for (const module of [toolError, format]) {
    for (const [name, value] of Object.entries(module)) {
      assertStrictEquals(entry[name], value, `mod.ts does not re-export ${name}`);
    }
  }
});

/**
 * The type re-exports of the tool error and format modules. `deno task test` type-checks this
 * file, so it fails when `mod.ts` drops one of them.
 */
type EntryTypes = [
  contracts.AnalysisStatus,
  contracts.ReservedToolErrorCode,
  contracts.SchemaIssue,
  contracts.ToolErrorCatalog,
  contracts.ToolErrorContext,
  contracts.ToolErrorContractErrorCode,
  contracts.ToolErrorContractErrorFields,
  contracts.ToolErrorEffects,
  contracts.ToolErrorFields,
  contracts.ToolErrorJSON,
  contracts.ToolErrorPayload,
  contracts.ToolErrorResult,
  contracts.ToolErrorSpec,
  contracts.ToolWarning,
  contracts.ToolWarningCatalog<readonly string[]>,
  contracts.FormatCurrencyCode,
  contracts.FormatDurationOptions,
  contracts.FormatErrorCode,
  contracts.FormatErrorFields,
  contracts.FormatExtentOptions,
  contracts.FormatFixedOptions,
  contracts.FormatQuantityOptions,
  contracts.FormatSig,
];
const _entryTypes: EntryTypes | undefined = undefined;
