import {
  createStaticTokenAuthProvider,
  McpApp,
  type MCPTool,
  type McpUiToolMeta,
  type ToolErrorMapper,
} from "@mcpview/server";

const ui: McpUiToolMeta = {
  resourceUri: "ui://node-consumer/smoke",
  visibility: ["model", "app"],
  emits: ["ready"],
};
const provider = createStaticTokenAuthProvider(
  [{ token: "consumer-token", subject: "consumer", scopes: ["read"] }],
  { resource: "https://node-consumer.example" },
);

// 0.32.0: a tool declares the tool error codes it may emit, and the mapper may
// return a ToolErrorPayload, a string (former text-only form) or null.
const tool: MCPTool = {
  name: "slice",
  description: "Type smoke for declared tool error codes",
  inputSchema: { type: "object" },
  errors: ["SLICER_TIMEOUT"],
};
const toolErrorMapper: ToolErrorMapper = (error, toolName) => {
  if (error instanceof RangeError) {
    return {
      schemaVersion: "mcpview.tool-error/1",
      tool: toolName,
      code: "SLICER_TIMEOUT",
      message: "The slicer did not finish within 120000 ms.",
      context: { limit: 120000, unit: "ms" },
      recovery: "Call again with a larger timeout_ms.",
      retryable: false,
      effects: "none",
    };
  }
  return error instanceof TypeError ? error.message : null;
};

const app = new McpApp({
  name: "node-consumer-type-smoke",
  version: "0.0.0",
  auth: { provider },
  toolErrorMapper,
});
app.registerTool(tool, () => "sliced");

void app;
void ui;
