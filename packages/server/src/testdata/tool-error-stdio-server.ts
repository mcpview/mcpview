/**
 * A stdio server whose tools fail on purpose, started the way a consumer
 * starts one.
 *
 * Spawned as a subprocess by `tool-error_test.ts`. It keeps the default logger,
 * which writes to stderr, so the test can check that the text of a defect
 * reaches the log and never stdout.
 */

import { ToolError } from "@mcpview/contracts";
import { McpApp } from "../mcp-app.ts";

const app = new McpApp({
  name: "tool-error-stdio",
  version: "1.0.0",
  validateSchema: true,
});

app.registerTool(
  {
    name: "explode",
    description: "Throw an untyped error",
    inputSchema: { type: "object" },
  },
  () => {
    throw new Error("SENTINEL /tmp/x");
  },
);

app.registerTool(
  {
    name: "slice",
    description: "Throw a tool error",
    inputSchema: { type: "object" },
    errors: ["SLICER_TIMEOUT"],
  },
  () => {
    throw new ToolError({
      code: "SLICER_TIMEOUT",
      message: "PrusaSlicer did not finish within 120000 ms.",
      context: { field: "/timeout_ms", limit: 120000, unit: "ms" },
      recovery: "Call again with a larger timeout_ms or a simpler STL.",
      retryable: false,
      effects: "none",
    });
  },
);

app.registerTool(
  {
    name: "render_still",
    description: "Refuse a width above 3840 (CONTRAT §5.2)",
    inputSchema: {
      type: "object",
      properties: { width: { type: "integer", maximum: 3840 } },
      additionalProperties: false,
    },
  },
  () => "rendered",
);

await app.start();
