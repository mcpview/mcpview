---
name: mcpview-server
description: >
  Reference skill for the mcpview MCP server framework (@mcpview/server) and its
  deprecated @casys/mcp-server and @casys/mcp-platform compatibility packages.
  Trigger when the user imports any of them, builds or extends an MCP server,
  registers tools or resources, configures auth (Google, Auth0, GitHub, OIDC), adds middleware, sets up HTTP or STDIO transport,
  embeds an MCP server in Hono/Fresh/Express, or works with MCP Apps (ui:// resources,
  SEP-1865). Also trigger for package migration, concurrency/backpressure tuning,
  rate limiting, schema validation, or observability on MCP servers.
---

# mcpview server framework (`@mcpview/server`)

Hono-style framework for MCP servers. Wraps `@modelcontextprotocol/server` (SDK
v2) with a middleware pipeline, auth, concurrency control, and HTTP transport.

- **Runtime**: Deno 2+ or Node 20+
- **Registries**: JSR and npm
- **License**: MIT
- **Depends on**: `@modelcontextprotocol/server@^2.3.1`,
  `@modelcontextprotocol/client@^2.3.1`, `@modelcontextprotocol/core@^2.3.1`,
  `@modelcontextprotocol/ext-apps@^2.0.3`, `zod@^4.2.0`, `hono@^4`, `jose@^6`
- **OAuth compatibility**: pair `OAuthClientProviderImpl` with SDK v2 client
  transports from `@modelcontextprotocol/client`; v1 instances cannot be mixed.

## Identity and compatibility

- `@mcpview/server` is the canonical framework package. Use it for new code and
  current product naming.
- `@casys/mcp-server` and `@casys/mcp-platform` are deprecated compatibility
  packages. They re-export the server API unchanged so existing imports keep
  working; see `docs/migration/casys-to-mcpview.md`.
- `ConcurrentMCPServer` is a deprecated class alias of `McpApp`; this is
  separate from the package-level compatibility aliases.
- The frontmatter name is `mcpview-server`, matching the canonical package name
  since the family moved to the `@mcpview` scope.

Do not rewrite a project's legacy imports unless the user asks for the package
migration. When migrating, change the package/import name without implying an
API rewrite.

## Installation

```sh
# Deno
deno add jsr:@mcpview/server

# Node / npm
npm install @mcpview/server
```

```typescript
import { McpApp } from "@mcpview/server";
```

---

## Core: McpApp

```typescript
const app = new McpApp(options: McpAppOptions);
```

### Key constructor options (`McpAppOptions`)

| Option                 | Type                             | Default   | Description                                                            |
| ---------------------- | -------------------------------- | --------- | ---------------------------------------------------------------------- |
| `name`                 | `string`                         | required  | Server name (shown in MCP protocol)                                    |
| `version`              | `string`                         | required  | Server version                                                         |
| `maxConcurrent`        | `number`                         | `10`      | Max parallel tool calls                                                |
| `backpressureStrategy` | `"sleep" \| "queue" \| "reject"` | `"sleep"` | What to do when at capacity                                            |
| `backpressureSleepMs`  | `number`                         | `10`      | Sleep duration for `"sleep"` strategy                                  |
| `rateLimit`            | `RateLimitOptions`               | —         | Per-client tool-call rate limiting                                     |
| `validateSchema`       | `boolean`                        | `false`   | Validate args against `inputSchema` before execution                   |
| `instructions`         | `string`                         | —         | LLM instructions sent in initialize response                           |
| `toolErrorMapper`      | `ToolErrorMapper`                | —         | Map other thrown errors to tool errors (payload, text or `null`)       |
| `auth`                 | `AuthOptions`                    | —         | OAuth2/Bearer auth (HTTP transport only)                               |
| `resourceCsp`          | `CspOptions`                     | —         | CSP injected into HTML resources                                       |
| `expectResources`      | `boolean`                        | `false`   | Pre-declare `resources` capability for dynamic post-start registration |

---

## Tool Registration

Tools must be registered **before** `start()` or `startHttp()`.

```typescript
// Single tool
app.registerTool(tool: MCPTool, handler: ToolHandler): void

// Multiple tools
app.registerTools(tools: MCPTool[], handlers: Map<string, ToolHandler>): void

// After server started (relay/proxy pattern)
app.registerToolLive(tool: MCPTool, handler: ToolHandler): void

// Only visible to MCP Apps UI, not to the model
app.registerAppOnlyTool(tool: MCPTool, handler: ToolHandler): void

// Remove a tool (can be called any time)
app.unregisterTool(toolName: string): boolean
```

### MCPTool shape

```typescript
interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema
  outputSchema?: Record<string, unknown>; // for structured results
  annotations?: ToolAnnotations; // readOnlyHint, destructiveHint, etc.
  _meta?: MCPToolMeta; // UI config for MCP Apps
  requiredScopes?: string[]; // OAuth scopes enforced by scope middleware
  errors?: readonly string[]; // tool error codes, listed in tools/list _meta
}
```

### ToolHandler

```typescript
type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<unknown> | unknown;
```

Return a plain value, or a `StructuredToolResult` to separate LLM text from
structured data:

```typescript
interface StructuredToolResult {
  content: string; // human-readable summary → content[0].text
  structuredContent: Record<string, unknown>; // machine-readable → structuredContent
}
```

### Error handling

Throw a `ToolError` from `@mcpview/contracts` for an expected failure. The
server sends it as an `isError: true` result with `structuredContent.error`
(contract `mcpview.tool-error/1`), on HTTP and stdio. The server itself emits
`INVALID_INPUT` (schema validation), `BUSY` (`reject` strategy) and
`RATE_LIMITED` (`rateLimit`).

```typescript
import { ToolError } from "@mcpview/contracts";

throw new ToolError({
  code: "ITEM_NOT_FOUND",
  message: "No item has the id 42.",
  context: { field: "/id" },
  recovery: "Call list_items and use a listed id.",
  retryable: false,
  effects: "none",
});
```

Any other thrown value is a defect: JSON-RPC -32603 `Internal error` with
`data.problem: "internal_error"`. Its text goes to the server log only (a
`TOOL_CALL_DEFECT` line). A task (`createTask`) follows the same rules. Use
`toolErrorMapper` to turn other errors into tool errors: return a `ToolError` or
its fields, a string (text-only `isError` result) or `null` (defect).
`ToolError` comes from `@mcpview/contracts` `^0.4.0`, a direct dependency.

```typescript
const app = new McpApp({
  name: "my-server",
  version: "1.0.0",
  toolErrorMapper: (error, toolName) => {
    if (error instanceof MyAppError) return error.message;
    return null; // defect: -32603 Internal error
  },
});
```

---

## Transport

### STDIO (local tools, Claude Desktop, etc.)

```typescript
await app.start();
```

### HTTP (remote / multi-client)

```typescript
const http = await app.startHttp({
  port: 3000,
  corsOrigins: ["https://app.example.com"], // use allowlist in production
  requireAuth: true,
  ipRateLimit: { maxRequests: 60, windowMs: 60_000 },
});

// Shut down later
await http.shutdown();
```

Built-in endpoints:

- `POST /mcp` — MCP JSON-RPC
- `GET /mcp`, `DELETE /mcp` — `405 Method Not Allowed`; both were legacy verbs
  (SSE stream / session termination) removed in 0.24.0. Use
  `subscriptions/listen` for server-initiated notifications.
- `GET /health` — `{ status: "ok", server, version }`
- `GET /metrics` — Prometheus text format
- `GET /.well-known/oauth-protected-resource` — RFC 9728 metadata (when auth
  configured)

### Embed in Hono / Fresh / Express

```typescript
const handler = await app.getFetchHandler({
  requireAuth: true,
  corsOrigins: ["https://app.example.com"],
});
// handler is a Web Standard (req: Request) => Promise<Response>
```

---

## Middleware Pipeline

Add custom middlewares with `app.use()` before `start()`/`startHttp()`.

Pipeline order (built-in first, then yours):

```
rate-limit → auth → [custom middlewares] → scope-check → validation → backpressure → handler
```

```typescript
app.use(async (ctx: MiddlewareContext, next) => {
  console.log(`→ ${ctx.toolName}`, ctx.args);
  const result = await next();
  console.log(`← ${ctx.toolName}`);
  return result;
});
```

`MiddlewareContext` fields:

- `toolName: string`
- `args: Record<string, unknown>`
- `request?: Request` — only set for HTTP transport
- `sessionId?: string` — **always `undefined` since 0.24.0**; protocol-level
  sessions were removed with the stateful transport. Retained for source
  compatibility only.
- `[key: string]: unknown` — extensible (e.g., auth middleware adds `authInfo`)

---

## Auth

Configure auth via `McpAppOptions.auth` or auto-loaded from YAML + env vars.

### Auth presets

```typescript
import {
  createAuth0AuthProvider,
  createGitHubAuthProvider,
  createGoogleAuthProvider,
  createOIDCAuthProvider,
} from "@mcpview/server";

// Google
const provider = createGoogleAuthProvider({
  audience: "https://my-mcp.example.com",
  resource: "https://my-mcp.example.com",
});

// Auth0
const provider = createAuth0AuthProvider({
  domain: "my-tenant.auth0.com",
  audience: "https://my-mcp.example.com",
  resource: "https://my-mcp.example.com",
});

// GitHub Actions OIDC
const provider = createGitHubAuthProvider({
  audience: "https://my-mcp.example.com",
  resource: "https://my-mcp.example.com",
});

// Generic OIDC
const provider = createOIDCAuthProvider({
  issuer: "https://my-idp.example.com",
  audience: "https://my-mcp.example.com",
  resource: "https://my-mcp.example.com",
  authorizationServers: ["https://my-idp.example.com"],
});
```

Wire the provider into McpApp:

```typescript
const app = new McpApp({
  name: "my-server",
  version: "1.0.0",
  auth: { provider },
});
```

Auth is only enforced on HTTP transport. STDIO is always unprotected (local
process).

### Per-tool scope enforcement

```typescript
app.registerTool(
  {
    name: "admin_action",
    description: "...",
    inputSchema: {},
    requiredScopes: ["admin"],
  },
  handler,
);
```

---

## Resource Registration (MCP Apps)

```typescript
app.registerResource(resource: MCPResource, handler: ResourceHandler): void
app.registerResources(resources: MCPResource[], handlers: Map<string, ResourceHandler>): void
```

```typescript
import { MCP_APP_MIME_TYPE } from "@mcpview/server";

app.registerResource(
  { uri: "ui://my-server/viewer", name: "Viewer", mimeType: MCP_APP_MIME_TYPE },
  async (uri: URL) => ({
    uri: uri.toString(),
    mimeType: MCP_APP_MIME_TYPE,
    text: "<html>...</html>",
  }),
);
```

Resource URIs must use the `ui://` scheme. The framework logs a warning for
other schemes.

### registerViewers (batch viewer registration)

```typescript
const summary = app.registerViewers({
  prefix: "my-server",
  moduleUrl: import.meta.url,
  viewers: ["table-viewer", "chart-viewer"],
  // or use discover: { uiDir: "./ui" } for auto-discovery
  readFile: (path) => Deno.readTextFile(path),
});
// summary: { registered: string[], skipped: string[] }
```

### MCP Apps capability detection

```typescript
const cap = app.getClientMcpAppsCapability();
if (cap?.mimeTypes?.includes(MCP_APP_MIME_TYPE)) {
  // return UI result with _meta.ui.resourceUri
}
```

---

## Observability

```typescript
app.getMetrics(): QueueMetrics           // { inFlight, queued }
app.getServerMetrics(): ServerMetricsSnapshot
app.getPrometheusMetrics(): string
app.getRateLimitMetrics(): { keys, totalRequests } | null
```

OTel tracing is auto-enabled if `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

---

## Quick patterns

### Minimal STDIO server

```typescript
import { McpApp } from "@mcpview/server";

const app = new McpApp({ name: "my-server", version: "1.0.0" });

app.registerTool(
  {
    name: "greet",
    description: "Greet someone",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
  },
  (args) => `Hello, ${args.name}!`,
);

await app.start();
```

### HTTP server with Google auth

```typescript
import { createGoogleAuthProvider, McpApp } from "@mcpview/server";

const app = new McpApp({
  name: "my-server",
  version: "1.0.0",
  auth: {
    provider: createGoogleAuthProvider({
      audience: "https://my-mcp.example.com",
      resource: "https://my-mcp.example.com",
    }),
  },
});

app.registerTool(
  { name: "hello", description: "Hello", inputSchema: {} },
  () => "hi",
);

await app.startHttp({
  port: 3000,
  requireAuth: true,
  corsOrigins: ["https://app.example.com"],
  ipRateLimit: { maxRequests: 100, windowMs: 60_000 },
});
```

---

For the full API reference, see [references/api.md](./references/api.md). For
common patterns and recipes, see
[references/patterns.md](./references/patterns.md).
