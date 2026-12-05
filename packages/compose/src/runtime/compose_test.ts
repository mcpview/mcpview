/**
 * Tests for `composeDashboard` checks that run before any server starts.
 *
 * @module runtime/compose_test
 */

import { assertEquals, assertStringIncludes } from "@std/assert";
import { composeDashboard } from "./compose.ts";
import { RuntimeErrorCode } from "./types.ts";
import type { DashboardTemplate, McpManifest, RuntimeError } from "./types.ts";

const template: DashboardTemplate = {
  name: "layout-check",
  sources: [{ manifest: "plots", calls: [{ tool: "plot" }] }],
  orchestration: { layout: "split" },
};

/** A manifest built in code, without parseManifest. Its command does not exist. */
function plots(tool: McpManifest["tools"][number]): Map<string, McpManifest> {
  return new Map([["plots", {
    name: "plots",
    transport: { type: "stdio", command: "/nonexistent/compose-layout-check" },
    tools: [tool],
  }]]);
}

async function rejection(promise: Promise<unknown>): Promise<RuntimeError> {
  try {
    await promise;
  } catch (error) {
    return error as RuntimeError;
  }
  throw new Error("composeDashboard resolved");
}

Deno.test("composeDashboard - refuses a widget layout issue before starting any server", async () => {
  const error = await rejection(composeDashboard({
    template,
    manifests: plots({
      name: "plot",
      layout: { version: 1, kind: "chart", sizes: ["small", "medium", "large"] },
      supportedWidths: [380, 580, 820],
    }),
  }));
  // A server start would fail with PROCESS_START_FAILED: the command does not exist.
  assertEquals(error.code, RuntimeErrorCode.TEMPLATE_PARSE_ERROR);
  assertStringIncludes(
    error.message,
    'sources[0].calls[0].tool "plot": supportedWidths: WIDGET_LAYOUT_WIDTHS_MISMATCH: ',
  );
});

Deno.test("composeDashboard - widths alone are still checked after the servers start", async () => {
  const error = await rejection(composeDashboard({
    template,
    manifests: plots({ name: "plot", supportedWidths: [0] }),
  }));
  assertEquals(error.code, RuntimeErrorCode.PROCESS_START_FAILED);
});
