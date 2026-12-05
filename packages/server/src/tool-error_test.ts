/**
 * Tool errors on the wire: contract `mcpview.tool-error/1`.
 *
 * Every error path runs on HTTP and on stdio and must give the same JSON-RPC
 * shape on both. The stdio cases drive the serving entry that `start()` uses
 * (`serveStdio` over the protocol server factory) through an in-memory
 * transport, so each case configures its own McpApp and reads its log. One case
 * spawns the stdio fixture to cover `start()` itself.
 *
 * Covered:
 * - a thrown `ToolError` is an `isError` result with the payload, the text
 *   fallback and `resultType: "complete"`;
 * - the framework failures are tool errors too: `BUSY` (full `reject` queue),
 *   `RATE_LIMITED` (`limit_exceeded` and `wait_timeout`, without the limiter
 *   key) and `INVALID_INPUT` (schema validation, one case per keyword);
 * - an untyped exception is JSON-RPC -32603 `Internal error` with
 *   `data.problem: "internal_error"`; its text goes to the log only, as a
 *   `TOOL_CALL_DEFECT` line with the request id; a logger that throws does
 *   not change the reply;
 * - a task (HTTP) follows the same rules: a `ToolError` completes it with the
 *   `isError` result, a defect fails it with `Internal error`;
 * - an unknown tool is -32602; no JSON-RPC code is chosen by message prefix;
 * - `toolErrorMapper` may return text (former form), a `ToolError` or its
 *   fields (rebuilt and normalized); fields of the wrong type are logged and
 *   become a defect;
 * - declared codes (`MCPTool.errors`) are validated at registration and listed
 *   under `_meta["io.mcpview/tool-errors"]` in `tools/list` only;
 * - an emitted code that the tool did not declare is logged once;
 * - an `outputSchema` that rejects the error envelope is logged once at
 *   registration, under the draft its `$schema` names; one that does not
 *   compile is logged as not checked; the SDK 1.30 client accepts a wrapped
 *   one and an open draft-07 one;
 * - the HTTP transport rate limit (429) carries `error.data`.
 *
 * @module lib/server/tool-error_test
 */

import {
  assert,
  assertEquals,
  assertExists,
  assertFalse,
  assertInstanceOf,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  InMemoryTransport,
  type JSONRPCMessage,
  type Server,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client as Sdk130Client } from "@modelcontextprotocol/sdk/client";
import { McpError as Sdk130McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  defineToolErrorCatalog,
  readToolError,
  RESERVED_TOOL_ERRORS,
  TOOL_ERROR_LIMITS,
  TOOL_ERROR_SCHEMA,
  ToolError,
  ToolErrorContractError,
  type ToolErrorFields,
  type ToolErrorPayload,
  toolErrorPayload,
  toolErrorResult,
  toolErrorText,
  withToolErrorEnvelope,
} from "@mcpview/contracts";
import { TOOL_ERROR_LOG_CODES } from "../mod.ts";
import { McpApp } from "./mcp-app.ts";
import { createTask } from "./tasks/mod.ts";
import type { McpAppOptions, MCPTool, ToolHandler } from "./types.ts";

// ── Fixed values of the contract ────────────────────────────────────────────

const INTERNAL_ERROR_RECOVERY =
  "Ask the operator to check the server log for this tool call.";
const UNKNOWN_TOOL_RECOVERY = "Call tools/list and use a listed tool name.";
const RATE_LIMITED_RECOVERY = "Call again after retryAfterMs milliseconds.";
const BUSY_RECOVERY =
  "Call again later; the server is at its concurrency limit.";
const TOOL_ERRORS_META_KEY = "io.mcpview/tool-errors";

/** Rate limiter key returned by `keyExtractor`; it must never reach the wire. */
const LIMITER_KEY_SENTINEL = "SENTINEL-CLIENT-KEY-7f3a";

const PROTOCOL_VERSION = "2026-07-28";
const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientInfo": {
    name: "tool-error-test",
    version: "1.0.0",
  },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// ── Harness ─────────────────────────────────────────────────────────────────

type Transport = "http" | "stdio";
const TRANSPORTS: readonly Transport[] = ["http", "stdio"];

interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

interface Reply {
  readonly result?: Record<string, unknown>;
  readonly error?: JsonRpcError;
}

interface Wire {
  call(name: string, args?: Record<string, unknown>): Promise<Reply>;
  list(): Promise<Reply>;
}

const REPLY_TIMEOUT_MS = 10_000;

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no reply within ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function freePort(): number {
  const listener = Deno.listen({ port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

async function onHttp(
  app: McpApp,
  run: (wire: Wire) => Promise<void>,
): Promise<void> {
  const port = freePort();
  const http = await app.startHttp({ port, onListen: () => {} });
  let id = 0;
  const post = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<Reply> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
    };
    if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
    const response = await fetch(`http://localhost:${port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method,
        params: { ...params, _meta: MODERN_META },
      }),
    });
    return await response.json() as Reply;
  };
  try {
    await run({
      call: (name, args = {}) => post("tools/call", { name, arguments: args }),
      list: () => post("tools/list", {}),
    });
  } finally {
    await http.shutdown();
  }
}

interface ServedStdio {
  readonly clientTransport: InMemoryTransport;
  close(): Promise<void>;
}

/** Serve an app through the stdio serving entry over an in-memory transport. */
function serveInMemory(app: McpApp): ServedStdio {
  const internals = app as unknown as {
    buildPipeline(): void;
    createProtocolServer(): Server;
  };
  internals.buildPipeline();
  const [clientTransport, serverTransport] = InMemoryTransport
    .createLinkedPair();
  const handle = serveStdio(() => internals.createProtocolServer(), {
    transport: serverTransport,
  });
  return {
    clientTransport,
    close: async () => {
      await handle.close();
      await clientTransport.close();
    },
  };
}

async function onStdio(
  app: McpApp,
  run: (wire: Wire) => Promise<void>,
): Promise<void> {
  const served = serveInMemory(app);
  const pending = new Map<number, (reply: Reply) => void>();
  served.clientTransport.onmessage = (message: JSONRPCMessage) => {
    const reply = message as unknown as Reply & { id?: unknown };
    if (typeof reply.id === "number") pending.get(reply.id)?.(reply);
  };
  await served.clientTransport.start();
  let id = 0;
  const send = (method: string, params: Record<string, unknown>) => {
    const requestId = ++id;
    const reply = new Promise<Reply>((resolve) => {
      pending.set(requestId, resolve);
    });
    void served.clientTransport.send(
      {
        jsonrpc: "2.0",
        id: requestId,
        method,
        params: { ...params, _meta: MODERN_META },
      } as unknown as JSONRPCMessage,
    );
    return within(reply, REPLY_TIMEOUT_MS);
  };
  try {
    await run({
      call: (name, args = {}) => send("tools/call", { name, arguments: args }),
      list: () => send("tools/list", {}),
    });
  } finally {
    await served.close();
  }
}

function onWire(
  app: McpApp,
  transport: Transport,
  run: (wire: Wire) => Promise<void>,
): Promise<void> {
  return transport === "http" ? onHttp(app, run) : onStdio(app, run);
}

function newApp(
  options: Partial<McpAppOptions> = {},
): { app: McpApp; logs: string[] } {
  const logs: string[] = [];
  const app = new McpApp({
    name: "tool-error-test",
    version: "1.0.0",
    logger: (message) => logs.push(message),
    ...options,
  });
  return { app, logs };
}

/** Structured log lines (one JSON object per line) that carry `code`. */
function codedLogs(logs: readonly string[], code: string): unknown[] {
  return logs.flatMap((line) => {
    if (!line.startsWith("{")) return [];
    const parsed = JSON.parse(line) as { code?: unknown };
    return parsed.code === code ? [parsed] : [];
  });
}

function tool(name: string, extra: Partial<MCPTool> = {}): MCPTool {
  return {
    name,
    description: `${name} fixture`,
    inputSchema: { type: "object" },
    ...extra,
  };
}

function slicerTimeout(): ToolError {
  return new ToolError({
    code: "SLICER_TIMEOUT",
    message: "PrusaSlicer did not finish within 120000 ms.",
    context: {
      field: "/timeout_ms",
      limit: 120000,
      maxAllowed: 1800000,
      unit: "ms",
    },
    recovery:
      "Call again with a larger timeout_ms (at most 1800000) or a simpler STL.",
    retryable: false,
    effects: "none",
  });
}

const throwing = (error: unknown): ToolHandler => () => {
  throw error;
};

function internalError(toolName: string): JsonRpcError {
  return {
    code: -32603,
    message: "Internal error",
    data: {
      problem: "internal_error",
      tool: toolName,
      recovery: INTERNAL_ERROR_RECOVERY,
    },
  };
}

/**
 * Assert the whole tool error result of a reply: `isError`, the payload under
 * `structuredContent.error`, the text fallback and `resultType`. `readToolError`
 * must accept it.
 */
function assertWireToolError(reply: Reply, payload: ToolErrorPayload): void {
  assertEquals(reply.error, undefined);
  const result = reply.result;
  assertExists(result);
  assertEquals(result.isError, true);
  assertEquals(result.structuredContent, { error: payload });
  assertEquals(result.content, [{
    type: "text",
    text: toolErrorText(payload),
  }]);
  assertEquals(result.resultType, "complete");
  assertEquals(readToolError(result), payload);
}

/**
 * `context.retryAfterMs` of a RATE_LIMITED reply: an integer in
 * `[1, windowMs]`. It is the only field that depends on time.
 */
function readRetryAfterMs(reply: Reply, windowMs: number): number {
  const retryAfterMs = readToolError(reply.result)?.context.retryAfterMs;
  assert(
    typeof retryAfterMs === "number" && Number.isInteger(retryAfterMs) &&
      retryAfterMs >= 1 && retryAfterMs <= windowMs,
    `retryAfterMs ${retryAfterMs} must be an integer in [1, ${windowMs}]`,
  );
  return retryAfterMs;
}

function listedTool(
  reply: Reply,
  name: string,
): Record<string, unknown> {
  const tools = reply.result?.tools as Array<Record<string, unknown>>;
  const found = tools.find((entry) => entry.name === name);
  assertExists(found, `tools/list has no ${name}`);
  return found;
}

// ── ToolError on the wire ───────────────────────────────────────────────────

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - a thrown ToolError is an isError result with the payload`, async () => {
    const { app } = newApp();
    app.registerTool(
      tool("slice", { errors: ["SLICER_TIMEOUT"] }),
      throwing(slicerTimeout()),
    );

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("slice");
      assertEquals(reply.error, undefined);
      const result = reply.result;
      assertExists(result);
      const payload = toolErrorPayload("slice", slicerTimeout());

      assertEquals(result.isError, true);
      assertEquals(result.structuredContent, { error: payload });
      assertEquals(result.content, [{
        type: "text",
        text: toolErrorText(payload),
      }]);
      assertEquals(result.resultType, "complete");
      assertEquals(readToolError(result), payload);
    });
  });

  Deno.test(`${transport} - a ToolError thrown by a middleware goes through the same path`, async () => {
    // Framework failures (BUSY, RATE_LIMITED) are thrown inside the pipeline,
    // before the handler. They must reach the client as tool errors too.
    const busy = defineToolErrorCatalog({ BUSY: RESERVED_TOOL_ERRORS.BUSY })
      .create("BUSY", "The server is at its concurrency limit.", {
        reason: "at_capacity",
        limit: 1,
        unit: "requests",
      });
    const { app } = newApp({ backpressureStrategy: "reject" });
    app.use(() => Promise.reject(busy));
    app.registerTool(tool("work"), () => "never reached");

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("work");
      assertEquals(reply.error, undefined);
      assertEquals(
        reply.result?.structuredContent,
        { error: toolErrorPayload("work", busy) },
      );
      assertEquals(reply.result?.isError, true);
    });
  });

  Deno.test(`${transport} - a full reject queue gives BUSY as a tool error`, async () => {
    const { app } = newApp({
      maxConcurrent: 1,
      backpressureStrategy: "reject",
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => release = resolve);
    let entered!: () => void;
    const holding = new Promise<void>((resolve) => entered = resolve);
    let handlerCalls = 0;
    app.registerTool(tool("hold"), async () => {
      handlerCalls++;
      entered();
      await gate;
      return "done";
    });

    await onWire(app, transport, async (wire) => {
      const first = wire.call("hold");
      await within(holding, REPLY_TIMEOUT_MS);
      const refused = await wire.call("hold");
      release();
      const held = await first;

      assertEquals(held.result?.isError, undefined);
      assertEquals(refused.error, undefined);
      assertWireToolError(refused, {
        schemaVersion: TOOL_ERROR_SCHEMA,
        tool: "hold",
        code: "BUSY",
        message: "The server is at its concurrency limit of 1 request.",
        context: { reason: "at_capacity", limit: 1, unit: "requests" },
        recovery: BUSY_RECOVERY,
        retryable: true,
        effects: "none",
      });
    });
    // The refused call never reached the handler.
    assertEquals(handlerCalls, 1);
  });

  Deno.test(`${transport} - a refused rate-limited call gives RATE_LIMITED as a tool error`, async () => {
    // The second call comes well within the window, so retryAfterMs is in
    // [1, windowMs] and the bound checked below is tight.
    const windowMs = 1000;
    const { app } = newApp({
      rateLimit: {
        maxRequests: 1,
        windowMs,
        onLimitExceeded: "reject",
        keyExtractor: () => LIMITER_KEY_SENTINEL,
      },
    });
    let handlerCalls = 0;
    app.registerTool(tool("ping"), () => {
      handlerCalls++;
      return "pong";
    });

    await onWire(app, transport, async (wire) => {
      const allowed = await wire.call("ping");
      const refused = await wire.call("ping");

      assertEquals(allowed.result?.isError, undefined);
      assertEquals(refused.error, undefined);
      const retryAfterMs = readRetryAfterMs(refused, windowMs);
      assertWireToolError(refused, {
        schemaVersion: TOOL_ERROR_SCHEMA,
        tool: "ping",
        code: "RATE_LIMITED",
        message: "The rate limit of 1 request per 1000 ms is exceeded.",
        context: {
          reason: "limit_exceeded",
          retryAfterMs,
          limit: 1,
          unit: "requests",
        },
        recovery: RATE_LIMITED_RECOVERY,
        retryable: true,
        effects: "none",
      });
      // The limiter key identifies a client: it never reaches the wire.
      assertFalse(JSON.stringify(refused).includes(LIMITER_KEY_SENTINEL));
    });
    assertEquals(handlerCalls, 1);
  });

  Deno.test(`${transport} - a rate-limit wait that times out gives RATE_LIMITED as a tool error`, async () => {
    // One slot per 1000 ms window, three concurrent calls in wait mode. The
    // first takes the slot, which frees 1000 ms later. The two others check
    // again after 100, 300, 700 and 1500 ms of waiting (waitForSlot backoff).
    // At 1500 ms the first of them takes the freed slot; the last finds it
    // taken again after more than windowMs of waiting and gives up. The three
    // calls may arrive up to 300 ms apart.
    const windowMs = 1000;
    const { app } = newApp({
      rateLimit: {
        maxRequests: 1,
        windowMs,
        onLimitExceeded: "wait",
        keyExtractor: () => LIMITER_KEY_SENTINEL,
      },
    });
    let handlerCalls = 0;
    app.registerTool(tool("ping"), () => {
      handlerCalls++;
      return "pong";
    });

    await onWire(app, transport, async (wire) => {
      const replies = await Promise.all([
        wire.call("ping"),
        wire.call("ping"),
        wire.call("ping"),
      ]);
      const refused = replies.filter((reply) => reply.result?.isError === true);
      const served = replies.filter((reply) =>
        reply.error === undefined && reply.result?.isError === undefined
      );
      assertEquals(refused.length, 1, JSON.stringify(replies));
      assertEquals(served.length, 2, JSON.stringify(replies));

      const retryAfterMs = readRetryAfterMs(refused[0], windowMs);
      assertWireToolError(refused[0], {
        schemaVersion: TOOL_ERROR_SCHEMA,
        tool: "ping",
        code: "RATE_LIMITED",
        message:
          "No free slot opened within 1000 ms under the rate limit of 1 request per 1000 ms.",
        context: {
          reason: "wait_timeout",
          retryAfterMs,
          limit: 1,
          unit: "requests",
        },
        recovery: RATE_LIMITED_RECOVERY,
        retryable: true,
        effects: "none",
      });
      assertFalse(JSON.stringify(replies).includes(LIMITER_KEY_SENTINEL));
    });
    assertEquals(handlerCalls, 2);
  });

  Deno.test(`${transport} - a ToolError for a name no tool can have is an unknown tool`, async () => {
    // A tool name has 1 to 128 characters (TOOL_ERROR_LIMITS.tool), so no
    // payload can name this call. It cannot be a registered tool either.
    const { app } = newApp();
    app.use(() => Promise.reject(slicerTimeout()));
    const name = "t".repeat(TOOL_ERROR_LIMITS.tool + 1);

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call(name);
      assertEquals(reply.result, undefined);
      assertEquals(reply.error?.code, -32602);
      assertEquals(reply.error?.data?.problem, "unknown_tool");
      assertEquals(
        (reply.error?.data?.tool as string).length,
        TOOL_ERROR_LIMITS.tool,
      );
    });
  });
}

// ── INVALID_INPUT from schema validation ────────────────────────────────────

/** Input schema of the render_still fixture (CONTRAT §5.2 and §7.1). */
function renderStillSchema(): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      width: { type: "integer", maximum: 3840 },
      scale: { type: "number", exclusiveMinimum: 0 },
      format: { type: "string", enum: ["png", "jpeg"] },
      label: { type: "string", maxLength: 8 },
      materials: {
        type: "object",
        properties: { x: { type: "string" } },
        required: ["x"],
      },
    },
    additionalProperties: false,
  };
}

/** A string far longer than `label` allows; it must never reach the wire. */
const LONG_LABEL = "L".repeat(5000);

/**
 * One invalid call per keyword, with the exact payload fields. The message and
 * recovery follow the templates of CONTRAT §7.1; the `maximum` case is the
 * example of CONTRAT §5.2 as written.
 */
const INVALID_INPUT_CASES: ReadonlyArray<{
  readonly keyword: string;
  readonly args: Record<string, unknown>;
  readonly fields: ToolErrorFields;
}> = [
  {
    keyword: "maximum",
    args: { width: 99999 },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /width must be <= 3840.",
      context: {
        field: "/width",
        keyword: "maximum",
        limit: 3840,
        observed: 99999,
        fields: ["/width"],
        violationCount: 1,
      },
      recovery: "Set /width to a value <= 3840 and call again.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "exclusiveMinimum",
    args: { scale: 0 },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /scale must be > 0.",
      context: {
        field: "/scale",
        keyword: "exclusiveMinimum",
        limit: 0,
        observed: 0,
        fields: ["/scale"],
        violationCount: 1,
      },
      recovery: "Set /scale to a value > 0 and call again.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "type",
    args: { width: "wide" },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /width must be integer.",
      context: {
        field: "/width",
        keyword: "type",
        expected: "integer",
        observed: "wide",
        fields: ["/width"],
        violationCount: 1,
      },
      recovery: "Pass a value of the expected form in /width.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "required",
    args: { materials: {} },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /materials/x is required.",
      context: {
        field: "/materials/x",
        keyword: "required",
        fields: ["/materials/x"],
        violationCount: 1,
      },
      recovery: "Add the required argument /materials/x.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "additionalProperties",
    args: { extra: 1 },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /extra is not accepted.",
      context: {
        field: "/extra",
        keyword: "additionalProperties",
        fields: ["/extra"],
        violationCount: 1,
      },
      recovery: "Remove the unknown argument /extra.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "enum",
    args: { format: "gif" },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /format must be one of the allowed values.",
      context: {
        field: "/format",
        keyword: "enum",
        allowed: ["png", "jpeg"],
        observed: "gif",
        fields: ["/format"],
        violationCount: 1,
      },
      recovery: "Pass a value of the expected form in /format.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "maxLength",
    args: { label: LONG_LABEL },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /label must have at most 8 chars.",
      context: {
        field: "/label",
        keyword: "maxLength",
        limit: 8,
        unit: "chars",
        observed: LONG_LABEL.length,
        fields: ["/label"],
        violationCount: 1,
      },
      recovery: "Shorten /label to at most 8 chars.",
      retryable: false,
      effects: "none",
    },
  },
];

function invalidInputCase(
  keyword: string,
): (typeof INVALID_INPUT_CASES)[number] {
  const found = INVALID_INPUT_CASES.find((entry) => entry.keyword === keyword);
  assertExists(found, `no INVALID_INPUT case for ${keyword}`);
  return found;
}

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - schema validation gives INVALID_INPUT for each keyword`, async () => {
    const { app } = newApp({ validateSchema: true });
    let handlerCalls = 0;
    app.registerTool(
      tool("render_still", { inputSchema: renderStillSchema() }),
      () => {
        handlerCalls++;
        return "rendered";
      },
    );

    await onWire(app, transport, async (wire) => {
      for (const { keyword, args, fields } of INVALID_INPUT_CASES) {
        const reply = await wire.call("render_still", args);
        assertWireToolError(reply, {
          schemaVersion: TOOL_ERROR_SCHEMA,
          tool: "render_still",
          ...fields,
        });
        assertFalse(
          JSON.stringify(reply).includes(LONG_LABEL),
          `${keyword}: the long value is on the wire`,
        );
      }
    });
    // Validation runs before the handler: no invalid call reached it.
    assertEquals(handlerCalls, 0);
  });

  Deno.test(`${transport} - an INVALID_INPUT result holds nothing from the call before it`, async () => {
    // ajv overwrites validate.errors on each call; the validator reads them
    // right after its own call.
    const { app } = newApp({ validateSchema: true });
    app.registerTool(
      tool("render_still", { inputSchema: renderStillSchema() }),
      () => "rendered",
    );
    const maximum = invalidInputCase("maximum");
    const maxLength = invalidInputCase("maxLength");

    await onWire(app, transport, async (wire) => {
      const first = await wire.call("render_still", maximum.args);
      const second = await wire.call("render_still", maxLength.args);
      const valid = await wire.call("render_still", { width: 1920 });
      const again = await wire.call("render_still", maximum.args);

      assertWireToolError(first, {
        schemaVersion: TOOL_ERROR_SCHEMA,
        tool: "render_still",
        ...maximum.fields,
      });
      assertWireToolError(second, {
        schemaVersion: TOOL_ERROR_SCHEMA,
        tool: "render_still",
        ...maxLength.fields,
      });
      assertEquals(valid.result?.isError, undefined);
      assertEquals(
        (valid.result?.content as Array<{ text: string }>)[0].text,
        "rendered",
      );
      // Same fault, same bytes.
      assertEquals(
        JSON.stringify(again.result?.structuredContent),
        JSON.stringify(first.result?.structuredContent),
      );
    });
  });
}

/**
 * The other keywords of CONTRAT §7.1, one tool per case so that each schema
 * holds the keyword alone. Same templates as the render_still cases.
 */
const OTHER_INVALID_INPUT_CASES: ReadonlyArray<{
  readonly keyword: string;
  readonly schema: Record<string, unknown>;
  readonly args: Record<string, unknown>;
  readonly fields: ToolErrorFields;
}> = [
  {
    keyword: "minimum",
    schema: { properties: { fps: { type: "integer", minimum: 1 } } },
    args: { fps: 0 },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /fps must be >= 1.",
      context: {
        field: "/fps",
        keyword: "minimum",
        limit: 1,
        observed: 0,
        fields: ["/fps"],
        violationCount: 1,
      },
      recovery: "Set /fps to a value >= 1 and call again.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "exclusiveMaximum",
    schema: { properties: { ratio: { type: "number", exclusiveMaximum: 1 } } },
    args: { ratio: 1 },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /ratio must be < 1.",
      context: {
        field: "/ratio",
        keyword: "exclusiveMaximum",
        limit: 1,
        observed: 1,
        fields: ["/ratio"],
        violationCount: 1,
      },
      recovery: "Set /ratio to a value < 1 and call again.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "const",
    schema: { properties: { mode: { const: "fast" } } },
    args: { mode: "slow" },
    fields: {
      code: "INVALID_INPUT",
      message: 'Argument /mode must be "fast".',
      context: {
        field: "/mode",
        keyword: "const",
        expected: "fast",
        observed: "slow",
        fields: ["/mode"],
        violationCount: 1,
      },
      recovery: "Pass a value of the expected form in /mode.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "pattern",
    schema: { properties: { code: { type: "string", pattern: "^[a-z]+$" } } },
    args: { code: "ABC" },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /code must match the pattern ^[a-z]+$.",
      context: {
        field: "/code",
        keyword: "pattern",
        expected: "^[a-z]+$",
        observed: "ABC",
        fields: ["/code"],
        violationCount: 1,
      },
      recovery: "Pass a value of the expected form in /code.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "minLength",
    schema: { properties: { name: { type: "string", minLength: 3 } } },
    args: { name: "ab" },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /name must have at least 3 chars.",
      context: {
        field: "/name",
        keyword: "minLength",
        limit: 3,
        unit: "chars",
        observed: 2,
        fields: ["/name"],
        violationCount: 1,
      },
      recovery: "Lengthen /name to at least 3 chars.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "minItems",
    schema: { properties: { tags: { type: "array", minItems: 2 } } },
    args: { tags: ["a"] },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /tags must have at least 2 items.",
      context: {
        field: "/tags",
        keyword: "minItems",
        limit: 2,
        unit: "items",
        observed: 1,
        fields: ["/tags"],
        violationCount: 1,
      },
      recovery: "Lengthen /tags to at least 2 items.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "maxItems",
    schema: { properties: { tags: { type: "array", maxItems: 2 } } },
    args: { tags: ["a", "b", "c"] },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /tags must have at most 2 items.",
      context: {
        field: "/tags",
        keyword: "maxItems",
        limit: 2,
        unit: "items",
        observed: 3,
        fields: ["/tags"],
        violationCount: 1,
      },
      recovery: "Shorten /tags to at most 2 items.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "maxProperties",
    schema: { properties: { opts: { type: "object", maxProperties: 1 } } },
    args: { opts: { a: 1, b: 2 } },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /opts must have at most 1 property.",
      context: {
        field: "/opts",
        keyword: "maxProperties",
        limit: 1,
        unit: "properties",
        observed: 2,
        fields: ["/opts"],
        violationCount: 1,
      },
      recovery: "Shorten /opts to at most 1 property.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "oneOf",
    schema: {
      properties: {
        glb_path: { type: "string" },
        glb_base64: { type: "string" },
      },
      oneOf: [{ required: ["glb_path"] }, { required: ["glb_base64"] }],
    },
    args: {},
    fields: {
      code: "INVALID_INPUT",
      message: "Exactly one of /glb_path, /glb_base64 is required.",
      context: {
        keyword: "oneOf",
        fields: ["/glb_path", "/glb_base64"],
        violationCount: 1,
      },
      recovery: "Pass exactly one of /glb_path, /glb_base64.",
      retryable: false,
      effects: "none",
    },
  },
  {
    keyword: "not",
    schema: {
      properties: {
        pair: { type: "object", not: { required: ["p", "q"] } },
      },
    },
    args: { pair: { p: 1, q: 2 } },
    fields: {
      code: "INVALID_INPUT",
      message: "Argument /pair combines arguments that exclude each other.",
      context: {
        field: "/pair",
        keyword: "not",
        fields: ["/pair"],
        violationCount: 1,
      },
      recovery: "Remove one of the conflicting arguments in /pair.",
      retryable: false,
      effects: "none",
    },
  },
];

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - schema validation gives INVALID_INPUT for the other keywords`, async () => {
    const { app } = newApp({ validateSchema: true });
    let handlerCalls = 0;
    for (const { keyword, schema } of OTHER_INVALID_INPUT_CASES) {
      app.registerTool(
        tool(`check_${keyword}`, {
          inputSchema: { type: "object", ...schema },
        }),
        () => {
          handlerCalls++;
          return "accepted";
        },
      );
    }

    await onWire(app, transport, async (wire) => {
      for (const { keyword, args, fields } of OTHER_INVALID_INPUT_CASES) {
        const name = `check_${keyword}`;
        assertWireToolError(await wire.call(name, args), {
          schemaVersion: TOOL_ERROR_SCHEMA,
          tool: name,
          ...fields,
        });
      }
    });
    assertEquals(handlerCalls, 0);
  });
}

// ── Defects and protocol errors ─────────────────────────────────────────────

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - an untyped exception is -32603 without its text, which goes to the log`, async () => {
    const { app, logs } = newApp();
    app.registerTool(tool("explode"), throwing(new Error("SENTINEL /tmp/x")));

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("explode");
      assertEquals(reply.result, undefined);
      assertEquals(reply.error, internalError("explode"));
      const wireText = JSON.stringify(reply);
      assertFalse(wireText.includes("SENTINEL"));
      assertFalse(wireText.includes("/tmp/x"));
    });
    assert(
      logs.some((line) => line.includes("SENTINEL /tmp/x")),
      `the log must keep the defect text, got ${logs.join("\n")}`,
    );
  });

  Deno.test(`${transport} - a thrown value that is not an Error is a defect too`, async () => {
    // Error-like objects with a numeric `code` used to pick the JSON-RPC code
    // on stdio. No thrown value chooses the code any more.
    const { app } = newApp();
    app.registerTool(
      tool("odd"),
      throwing({ code: -32000, message: "SENTINEL", data: { secret: "x" } }),
    );

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("odd");
      assertEquals(reply.error, internalError("odd"));
    });
  });

  Deno.test(`${transport} - no JSON-RPC code is chosen from the message`, async () => {
    const { app } = newApp();
    app.registerTool(
      tool("pretends_unknown"),
      throwing(new Error("Unknown tool: pretends_unknown")),
    );
    app.registerTool(
      tool("pretends_limited"),
      throwing(new Error("Rate limit exceeded. Retry after 1s")),
    );

    await onWire(app, transport, async (wire) => {
      assertEquals(
        (await wire.call("pretends_unknown")).error,
        internalError("pretends_unknown"),
      );
      assertEquals(
        (await wire.call("pretends_limited")).error,
        internalError("pretends_limited"),
      );
    });
  });

  Deno.test(`${transport} - an unknown tool is -32602 with problem and recovery`, async () => {
    let mapperCalls = 0;
    const { app } = newApp({
      toolErrorMapper: () => {
        mapperCalls++;
        return "mapped";
      },
    });
    app.registerTool(tool("known"), () => "ok");

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("missing_tool");
      assertEquals(reply.result, undefined);
      assertEquals(reply.error, {
        code: -32602,
        message: "Unknown tool: missing_tool",
        data: {
          problem: "unknown_tool",
          tool: "missing_tool",
          recovery: UNKNOWN_TOOL_RECOVERY,
        },
      });
    });
    // A protocol error is not a tool failure: the mapper never sees it.
    assertEquals(mapperCalls, 0);
  });
}

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - a defect is logged as TOOL_CALL_DEFECT with the tool and the request id`, async () => {
    const { app, logs } = newApp();
    app.registerTool(tool("explode"), throwing(new Error("SENTINEL /tmp/x")));
    app.registerTool(
      tool("odd"),
      throwing({ code: -32000, message: "SENTINEL object" }),
    );

    await onWire(app, transport, async (wire) => {
      // Request ids 1 and 2: each wire numbers its requests from 1.
      await wire.call("explode");
      await wire.call("odd");
    });

    assertEquals(codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_CALL_DEFECT), [
      {
        code: "TOOL_CALL_DEFECT",
        tool: "explode",
        requestId: 1,
        thrown: "SENTINEL /tmp/x",
      },
      {
        code: "TOOL_CALL_DEFECT",
        tool: "odd",
        requestId: 2,
        thrown: '{"code":-32000,"message":"SENTINEL object"}',
      },
    ]);
  });

  Deno.test(`${transport} - a ToolError changed after construction is logged, then a defect`, async () => {
    const changed = slicerTimeout();
    (changed as { code: string }).code = "not a code";
    const { app, logs } = newApp();
    app.registerTool(tool("slice"), throwing(changed));

    await onWire(app, transport, async (wire) => {
      assertEquals((await wire.call("slice")).error, internalError("slice"));
    });

    const fault = assertThrows(
      () => toolErrorPayload("slice", changed),
      ToolErrorContractError,
    );
    assertEquals(
      codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_ERROR_NONCONFORMING),
      [{
        code: "TOOL_ERROR_NONCONFORMING",
        tool: "slice",
        fault: fault.code,
        field: fault.context.field,
      }],
    );
    assertEquals(
      codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_CALL_DEFECT).length,
      1,
    );
  });

  Deno.test(`${transport} - a failure while handling the error is a defect on both transports`, async () => {
    // A mapper result whose property reads throw escapes handleToolError as a
    // plain Error. HTTP and stdio both write a defect and log the text.
    const { app, logs } = newApp({
      // deno-lint-ignore no-explicit-any
      toolErrorMapper: (): any =>
        new Proxy({}, {
          get() {
            throw new Error("SENTINEL proxy");
          },
        }),
    });
    app.registerTool(tool("legacy"), throwing(new Error("boom")));

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("legacy");
      assertEquals(reply.error, internalError("legacy"));
      assertFalse(JSON.stringify(reply).includes("SENTINEL"));
    });
    assertEquals(
      codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_ERROR_HANDLING_FAILED),
      [{
        code: "TOOL_ERROR_HANDLING_FAILED",
        tool: "legacy",
        requestId: 1,
        thrown: "SENTINEL proxy",
      }],
    );
  });

  Deno.test(`${transport} - a logger that throws does not change the reply`, async () => {
    // The logger error message holds the logged line, so the defect text. It
    // must not become the JSON-RPC error.
    let armed = false;
    const app = new McpApp({
      name: "tool-error-test",
      version: "1.0.0",
      logger: (line) => {
        if (armed) throw new Error(`LOGGER: ${line}`);
      },
    });
    app.registerTool(tool("boom"), throwing(new Error("SECRET-DB-PASSWORD")));
    app.registerTool(
      tool("slice", { errors: ["SLICER_TIMEOUT"] }),
      throwing(slicerTimeout()),
    );

    await onWire(app, transport, async (wire) => {
      armed = true;
      let boom: Reply;
      let slice: Reply;
      try {
        boom = await wire.call("boom");
        slice = await wire.call("slice");
      } finally {
        // Shutdown logs too.
        armed = false;
      }
      assertEquals(boom.result, undefined);
      assertEquals(boom.error, internalError("boom"));
      assertFalse(JSON.stringify(boom).includes("SECRET"));
      assertFalse(JSON.stringify(boom).includes("LOGGER"));
      assertWireToolError(slice, toolErrorPayload("slice", slicerTimeout()));
    });
  });
}

Deno.test("TOOL_ERROR_LOG_CODES - each code names itself and the object is frozen", () => {
  assert(Object.isFrozen(TOOL_ERROR_LOG_CODES));
  for (const [key, value] of Object.entries(TOOL_ERROR_LOG_CODES)) {
    assertEquals(value, key);
  }
  assertEquals(Object.keys(TOOL_ERROR_LOG_CODES).sort(), [
    "OUTPUT_SCHEMA_NOT_CHECKED",
    "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR",
    "TOOL_CALL_DEFECT",
    "TOOL_ERROR_HANDLING_FAILED",
    "TOOL_ERROR_MAPPED_TEXT",
    "TOOL_ERROR_MAPPER_PAYLOAD_INVALID",
    "TOOL_ERROR_MAPPER_THREW",
    "TOOL_ERROR_NONCONFORMING",
    "TOOL_ERROR_RESULT",
    "UNDECLARED_TOOL_ERROR_CODE",
  ]);
});

// ── toolErrorMapper ─────────────────────────────────────────────────────────

const MAPPED_FIELDS: ToolErrorFields = Object.freeze({
  code: "LEGACY_REJECTED",
  message: "The legacy backend rejected the request.",
  context: Object.freeze({ reason: "locked" }),
  recovery: "Unlock the record and call again.",
  retryable: false,
  effects: "none",
});

function mappedPayload(tool: string): ToolErrorPayload {
  return { schemaVersion: TOOL_ERROR_SCHEMA, tool, ...MAPPED_FIELDS };
}

for (const transport of TRANSPORTS) {
  Deno.test(`${transport} - a mapper string keeps the former text-only form`, async () => {
    const { app } = newApp({
      toolErrorMapper: (error) =>
        error instanceof Error ? `Business error: ${error.message}` : null,
    });
    app.registerTool(tool("biz"), throwing(new Error("not allowed")));

    await onWire(app, transport, async (wire) => {
      const result = (await wire.call("biz")).result;
      assertExists(result);
      assertEquals(result.isError, true);
      assertEquals(result.content, [{
        type: "text",
        text: "Business error: not allowed",
      }]);
      assertEquals(result.structuredContent, undefined);
      assertEquals(result.resultType, "complete");
    });
  });

  Deno.test(`${transport} - a mapper payload is rebuilt and emitted under the real tool name`, async () => {
    const { app } = newApp({
      toolErrorMapper: () => mappedPayload("some_other_name"),
    });
    app.registerTool(
      tool("legacy", { errors: ["LEGACY_REJECTED"] }),
      throwing(new Error("ECONNRESET /var/private/socket")),
    );

    await onWire(app, transport, async (wire) => {
      const result = (await wire.call("legacy")).result;
      assertExists(result);
      const expected = toolErrorPayload("legacy", new ToolError(MAPPED_FIELDS));
      assertEquals(result.isError, true);
      assertEquals(result.structuredContent, { error: expected });
      assertEquals(result.content, [{
        type: "text",
        text: toolErrorText(expected),
      }]);
      assertFalse(JSON.stringify(result).includes("ECONNRESET"));
    });
  });

  Deno.test(`${transport} - a mapper may return a ToolError or its fields`, async () => {
    // schemaVersion and tool are written by the server, so the mapper does not
    // have to build a whole payload.
    const { app } = newApp({
      toolErrorMapper: (error) =>
        error instanceof RangeError
          ? new ToolError(MAPPED_FIELDS)
          : error instanceof Error
          ? MAPPED_FIELDS
          : null,
    });
    app.registerTool(tool("as_instance"), throwing(new RangeError("boom")));
    app.registerTool(tool("as_fields"), throwing(new Error("boom")));

    await onWire(app, transport, async (wire) => {
      for (const name of ["as_instance", "as_fields"]) {
        assertWireToolError(
          await wire.call(name),
          toolErrorPayload(name, new ToolError(MAPPED_FIELDS)),
        );
      }
    });
  });

  Deno.test(`${transport} - tool error results and mapper outcomes are logged with a code`, async () => {
    const { app, logs } = newApp({
      toolErrorMapper: (error) => {
        if (error instanceof TypeError) throw new Error("mapper bug");
        return error instanceof Error
          ? `Business error: ${error.message}`
          : null;
      },
    });
    app.registerTool(tool("slice"), throwing(slicerTimeout()));
    app.registerTool(tool("biz"), throwing(new Error("not allowed")));
    app.registerTool(tool("typed"), throwing(new TypeError("SENTINEL")));

    await onWire(app, transport, async (wire) => {
      await wire.call("slice");
      await wire.call("biz");
      await wire.call("typed");
    });

    assertEquals(codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_ERROR_RESULT), [
      { code: "TOOL_ERROR_RESULT", tool: "slice", errorCode: "SLICER_TIMEOUT" },
    ]);
    assertEquals(codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_ERROR_MAPPED_TEXT), [
      { code: "TOOL_ERROR_MAPPED_TEXT", tool: "biz" },
    ]);
    assertEquals(
      codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_ERROR_MAPPER_THREW),
      [
        {
          code: "TOOL_ERROR_MAPPER_THREW",
          tool: "typed",
          thrown: "mapper bug",
        },
      ],
    );
    // The original error then counts as a defect.
    assertEquals(codedLogs(logs, TOOL_ERROR_LOG_CODES.TOOL_CALL_DEFECT), [
      {
        code: "TOOL_CALL_DEFECT",
        tool: "typed",
        requestId: 3,
        thrown: "SENTINEL",
      },
    ]);
  });

  Deno.test(`${transport} - a mapper payload beyond the bounds is normalized`, async () => {
    const { app } = newApp({
      toolErrorMapper: () => ({
        ...mappedPayload("legacy"),
        message: "m".repeat(10_000),
        context: { path: "p".repeat(1_000_000), reason: "locked" },
      }),
    });
    app.registerTool(tool("legacy"), throwing(new Error("boom")));

    await onWire(app, transport, async (wire) => {
      const result = (await wire.call("legacy")).result;
      const payload = readToolError(result);
      assertExists(payload, "readToolError must accept the emitted result");
      assertEquals(payload.message.length, TOOL_ERROR_LIMITS.message);
      assertEquals(
        (payload.context.path as string).length,
        TOOL_ERROR_LIMITS.contextString,
      );
      assertEquals(payload.context.truncated, ["path"]);
    });
  });

  Deno.test(`${transport} - a mapper payload of the wrong type is logged, then a defect`, async () => {
    const invalid = {
      ...mappedPayload("legacy"),
      context: { nested: { deep: 1 } },
    };
    const { app, logs } = newApp({
      // deno-lint-ignore no-explicit-any
      toolErrorMapper: () => invalid as any,
    });
    app.registerTool(tool("legacy"), throwing(new Error("SENTINEL")));

    await onWire(app, transport, async (wire) => {
      const reply = await wire.call("legacy");
      assertEquals(reply.result, undefined);
      assertEquals(reply.error, internalError("legacy"));
    });

    const fault = assertThrows(
      () => new ToolError(invalid as unknown as ToolErrorFields),
      ToolErrorContractError,
    );
    assertEquals(codedLogs(logs, "TOOL_ERROR_MAPPER_PAYLOAD_INVALID"), [{
      code: "TOOL_ERROR_MAPPER_PAYLOAD_INVALID",
      tool: "legacy",
      fault: fault.code,
      field: fault.context.field,
    }]);
    assert(logs.some((line) => line.includes("SENTINEL")));
  });

  Deno.test(`${transport} - a mapper that returns nothing usable is a defect`, async () => {
    const { app, logs } = newApp({
      // deno-lint-ignore no-explicit-any
      toolErrorMapper: () => undefined as any,
    });
    app.registerTool(tool("legacy"), throwing(new Error("boom")));

    await onWire(app, transport, async (wire) => {
      assertEquals((await wire.call("legacy")).error, internalError("legacy"));
    });
    assertEquals(
      codedLogs(logs, "TOOL_ERROR_MAPPER_PAYLOAD_INVALID").length,
      1,
    );
  });

  Deno.test(`${transport} - a mapper that throws leaves the original error a defect`, async () => {
    const { app, logs } = newApp({
      toolErrorMapper: () => {
        throw new Error("mapper bug");
      },
    });
    app.registerTool(tool("legacy"), throwing(new Error("SENTINEL")));

    await onWire(app, transport, async (wire) => {
      assertEquals((await wire.call("legacy")).error, internalError("legacy"));
    });
    assert(logs.some((line) => line.includes("mapper bug")));
  });

  Deno.test(`${transport} - a mapper returning null keeps the defect`, async () => {
    const { app } = newApp({ toolErrorMapper: () => null });
    app.registerTool(tool("sys"), throwing(new Error("system failure")));

    await onWire(app, transport, async (wire) => {
      assertEquals((await wire.call("sys")).error, internalError("sys"));
    });
  });

  Deno.test(`${transport} - a ToolError is emitted before the mapper is asked`, async () => {
    let mapperCalls = 0;
    const { app } = newApp({
      toolErrorMapper: () => {
        mapperCalls++;
        return "text that must not replace the payload";
      },
    });
    app.registerTool(tool("slice"), throwing(slicerTimeout()));

    await onWire(app, transport, async (wire) => {
      const result = (await wire.call("slice")).result;
      assertEquals(
        readToolError(result),
        toolErrorPayload("slice", slicerTimeout()),
      );
    });
    assertEquals(mapperCalls, 0);
  });
}

// ── Tasks (HTTP) ────────────────────────────────────────────────────────────

const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

interface TaskWire {
  /** `tools/call` for a tool that returns `createTask()`; the new task id. */
  spawn(name: string): Promise<string>;
  /** `tasks/get` until the task is terminal; the whole reply. */
  settle(taskId: string): Promise<Reply>;
}

async function onHttpTasks(
  app: McpApp,
  run: (wire: TaskWire) => Promise<void>,
): Promise<void> {
  const port = freePort();
  const http = await app.startHttp({ port, onListen: () => {} });
  const meta = {
    ...MODERN_META,
    "io.modelcontextprotocol/clientCapabilities": {
      extensions: { [TASKS_EXTENSION]: {} },
    },
  };
  let id = 0;
  const post = async (
    method: string,
    name: string,
    params: Record<string, unknown>,
  ): Promise<Reply> => {
    const response = await fetch(`http://localhost:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method,
        params: { ...params, _meta: meta },
      }),
    });
    return await response.json() as Reply;
  };
  try {
    await run({
      spawn: async (name) => {
        const reply = await post("tools/call", name, { name, arguments: {} });
        assertEquals(reply.error, undefined, JSON.stringify(reply));
        assertEquals(reply.result?.resultType, "task");
        return reply.result?.taskId as string;
      },
      settle: async (taskId) => {
        const deadline = Date.now() + REPLY_TIMEOUT_MS;
        while (true) {
          const reply = await post("tasks/get", taskId, { taskId });
          const status = reply.result?.status;
          if (status !== "working" && status !== "input_required") return reply;
          if (Date.now() > deadline) {
            throw new Error(`task ${taskId} still ${status}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      },
    });
  } finally {
    await http.shutdown();
  }
}

/** A tool whose task settles with `outcome`: a rejection or a raw result. */
function taskTool(
  outcome: { readonly reject: unknown } | { readonly resolve: unknown },
): ToolHandler {
  return () =>
    createTask(
      { pollIntervalMs: 10 },
      () =>
        "reject" in outcome
          ? Promise.reject(outcome.reject)
          : Promise.resolve(outcome.resolve),
    );
}

const TASK_DEFECTS: ReadonlyArray<{
  readonly name: string;
  readonly outcome: { readonly reject: unknown } | {
    readonly resolve: unknown;
  };
}> = [
  { name: "an Error", outcome: { reject: new Error("SENTINEL /tmp/x") } },
  {
    // The task store used to copy such an object into the failed task.
    name: "a JSON-RPC error object",
    outcome: {
      reject: {
        code: -32000,
        message: "SENTINEL /tmp/x",
        data: { secret: "SENTINEL /tmp/x" },
      },
    },
  },
  { name: "a string", outcome: { reject: "SENTINEL /tmp/x" } },
  {
    // The formatter fails on it, as in a synchronous call.
    name: "a result that cannot be serialized",
    outcome: {
      resolve: {
        toJSON() {
          throw new Error("SENTINEL /tmp/x");
        },
      },
    },
  },
];

for (const { name, outcome } of TASK_DEFECTS) {
  Deno.test(`http task - ${name} fails the task with Internal error, text in the log`, async () => {
    const { app, logs } = newApp({ extensions: { [TASKS_EXTENSION]: {} } });
    app.registerTool(tool("export_mesh"), taskTool(outcome));

    await onHttpTasks(app, async (wire) => {
      const reply = await wire.settle(await wire.spawn("export_mesh"));
      assertEquals(reply.result?.status, "failed");
      assertEquals(reply.result?.error, internalError("export_mesh"));
      assertEquals(reply.result?.result, undefined);
      const wireText = JSON.stringify(reply);
      assertFalse(wireText.includes("SENTINEL"), wireText);
      assertFalse(wireText.includes("/tmp/x"), wireText);
    });
    assert(
      logs.some((line) => line.includes("SENTINEL /tmp/x")),
      `the log must keep the defect text, got ${logs.join("\n")}`,
    );
  });
}

Deno.test("http task - a ToolError thrown by the task completes it with the isError result", async () => {
  // A tool result with isError: true reaches "completed", not "failed"
  // (Tasks extension). The result is the one a synchronous call returns.
  const { app } = newApp({ extensions: { [TASKS_EXTENSION]: {} } });
  app.registerTool(
    tool("slice", { errors: ["SLICER_TIMEOUT"] }),
    taskTool({ reject: slicerTimeout() }),
  );

  await onHttpTasks(app, async (wire) => {
    const reply = await wire.settle(await wire.spawn("slice"));
    assertEquals(reply.result?.status, "completed");
    assertEquals(reply.result?.error, undefined);
    const result = reply.result?.result as Record<string, unknown>;
    assertEquals(result, { ...toolErrorResult("slice", slicerTimeout()) });
    assertEquals(
      readToolError(result),
      toolErrorPayload("slice", slicerTimeout()),
    );
  });
});

Deno.test("http task - a mapper string completes the task with the text result", async () => {
  const { app } = newApp({
    extensions: { [TASKS_EXTENSION]: {} },
    toolErrorMapper: (error) =>
      error instanceof Error ? `Business error: ${error.message}` : null,
  });
  app.registerTool(tool("biz"), taskTool({ reject: new Error("not allowed") }));

  await onHttpTasks(app, async (wire) => {
    const reply = await wire.settle(await wire.spawn("biz"));
    assertEquals(reply.result?.status, "completed");
    assertEquals(reply.result?.result, {
      content: [{ type: "text", text: "Business error: not allowed" }],
      isError: true,
    });
  });
});

// ── Declared codes ──────────────────────────────────────────────────────────

const LISTING_CASES: ReadonlyArray<{
  readonly name: string;
  readonly options: Partial<McpAppOptions>;
  readonly reserved: readonly string[];
}> = [
  { name: "default configuration", options: {}, reserved: ["INVALID_INPUT"] },
  {
    name: "reject strategy and rate limit",
    options: {
      backpressureStrategy: "reject",
      rateLimit: { maxRequests: 100, windowMs: 1000 },
    },
    reserved: ["BUSY", "INVALID_INPUT", "RATE_LIMITED"],
  },
];

for (const transport of TRANSPORTS) {
  for (const listing of LISTING_CASES) {
    Deno.test(`${transport} - tools/list carries the declared codes (${listing.name})`, async () => {
      const { app } = newApp(listing.options);
      app.registerTool(
        tool("declared", {
          errors: ["SLICER_TIMEOUT", "ARTIFACT_NOT_FOUND", "INVALID_INPUT"],
          _meta: { ui: { resourceUri: "ui://tool-error-test/view" } },
        }),
        () => "ok",
      );
      app.registerTool(tool("declares_none", { errors: [] }), () => "ok");
      app.registerTool(tool("undeclared"), () => "ok");

      await onWire(app, transport, async (wire) => {
        const reply = await wire.list();
        const declared = listedTool(reply, "declared");
        const declaredCodes = [
          ...new Set([
            "ARTIFACT_NOT_FOUND",
            "INVALID_INPUT",
            "SLICER_TIMEOUT",
            ...listing.reserved,
          ]),
        ].sort();
        assertEquals(declared._meta, {
          ui: { resourceUri: "ui://tool-error-test/view" },
          [TOOL_ERRORS_META_KEY]: {
            schema: TOOL_ERROR_SCHEMA,
            codes: declaredCodes,
          },
        });

        assertEquals(listedTool(reply, "declares_none")._meta, {
          [TOOL_ERRORS_META_KEY]: {
            schema: TOOL_ERROR_SCHEMA,
            codes: [...listing.reserved],
          },
        });

        // No declaration, no listing: the conformance check reports the tool.
        assertEquals(listedTool(reply, "undeclared")._meta, undefined);
      });
    });
  }

  Deno.test(`${transport} - results never carry the declared codes`, async () => {
    // Tool _meta is copied into every result; the listing key would cost
    // tokens on each call.
    const { app } = newApp();
    const meta = { ui: { resourceUri: "ui://tool-error-test/view" } };
    app.registerTool(
      tool("fine", { errors: ["SLICER_TIMEOUT"], _meta: meta }),
      () => "ok",
    );
    app.registerTool(
      tool("slice", { errors: ["SLICER_TIMEOUT"], _meta: meta }),
      throwing(slicerTimeout()),
    );

    await onWire(app, transport, async (wire) => {
      for (const name of ["fine", "slice"]) {
        const result = (await wire.call(name)).result;
        assertExists(result);
        const resultMeta = (result._meta ?? {}) as Record<string, unknown>;
        assertFalse(TOOL_ERRORS_META_KEY in resultMeta, `${name} result _meta`);
      }
    });
  });

  Deno.test(`${transport} - an undeclared code is emitted and logged once`, async () => {
    const { app, logs } = newApp();
    const emit: ToolHandler = (args) => {
      throw new ToolError({
        code: args.code as string,
        message: "Emitted on request.",
        context: {},
        recovery: "Nothing to do.",
        retryable: false,
        effects: "none",
      });
    };
    app.registerTool(tool("declaring", { errors: ["DECLARED_CODE"] }), emit);
    app.registerTool(tool("silent"), emit);

    await onWire(app, transport, async (wire) => {
      for (
        const [name, code] of [
          ["declaring", "OTHER_CODE"],
          ["declaring", "OTHER_CODE"],
          ["declaring", "DECLARED_CODE"],
          ["declaring", "INVALID_INPUT"],
          ["silent", "SOME_CODE"],
          ["silent", "SOME_CODE"],
        ] as const
      ) {
        const payload = readToolError((await wire.call(name, { code })).result);
        assertEquals(payload?.code, code, `${name} ${code} is still emitted`);
      }
    });

    assertEquals(codedLogs(logs, "UNDECLARED_TOOL_ERROR_CODE"), [
      {
        code: "UNDECLARED_TOOL_ERROR_CODE",
        tool: "declaring",
        errorCode: "OTHER_CODE",
      },
      {
        code: "UNDECLARED_TOOL_ERROR_CODE",
        tool: "silent",
        errorCode: "SOME_CODE",
      },
    ]);
  });
}

Deno.test("registerTool - declared codes are validated on every registration path", () => {
  const { app } = newApp();
  const handler = () => "ok";
  const cases: ReadonlyArray<{
    readonly errors: unknown;
    readonly code: string;
    readonly field: string;
  }> = [
    {
      errors: ["bad code"],
      code: "TOOL_ERROR_CODE_INVALID",
      field: "/tool/errors/0",
    },
    {
      errors: ["FINE", "a.b"],
      code: "TOOL_ERROR_CODE_INVALID",
      field: "/tool/errors/1",
    },
    {
      errors: ["FINE", "FINE"],
      code: "TOOL_ERROR_CODE_DUPLICATE",
      field: "/tool/errors/1",
    },
    { errors: "FINE", code: "TOOL_ERROR_FIELD_INVALID", field: "/tool/errors" },
    { errors: [42], code: "TOOL_ERROR_CODE_INVALID", field: "/tool/errors/0" },
  ];
  const paths: ReadonlyArray<[string, (definition: MCPTool) => void]> = [
    ["registerTool", (definition) => app.registerTool(definition, handler)],
    [
      "registerTools",
      (definition) =>
        app.registerTools([definition], new Map([[definition.name, handler]])),
    ],
    [
      "registerToolLive",
      (definition) => app.registerToolLive(definition, handler),
    ],
    [
      "registerAppOnlyTool",
      (definition) => app.registerAppOnlyTool(definition, handler),
    ],
  ];

  for (const [path, register] of paths) {
    for (const { errors, code, field } of cases) {
      const definition = tool("bad_codes", {
        errors: errors as readonly string[],
      });
      const error = assertThrows(
        () => register(definition),
        ToolErrorContractError,
      );
      assertInstanceOf(error, TypeError);
      assertEquals(error.code, code, `${path} ${JSON.stringify(errors)}`);
      assertEquals(
        error.context.field,
        field,
        `${path} ${JSON.stringify(errors)}`,
      );
      assertFalse(app.getToolNames().includes("bad_codes"), path);
    }
  }
});

Deno.test("registerToolLive - a rejected declaration keeps the previous definition", async () => {
  const { app } = newApp();
  app.registerTool(tool("kept", { errors: ["FIRST_CODE"] }), () => "first");
  assertThrows(
    () =>
      app.registerToolLive(tool("kept", { errors: ["bad"] }), () => "second"),
    ToolErrorContractError,
  );

  await onHttp(app, async (wire) => {
    const listed = listedTool(await wire.list(), "kept");
    assertEquals(
      (listed._meta as Record<string, { codes: string[] }>)[
        TOOL_ERRORS_META_KEY
      ]
        .codes,
      ["FIRST_CODE", "INVALID_INPUT"],
    );
    const text = ((await wire.call("kept")).result?.content as Array<
      { text: string }
    >)[0].text;
    assertEquals(text, "first");
  });
});

Deno.test("registerTool - a tool name has 1 to 128 characters", () => {
  const { app } = newApp();
  const longest = "n".repeat(TOOL_ERROR_LIMITS.tool);
  app.registerTool(tool(longest), () => "ok");
  assert(app.getToolNames().includes(longest));

  for (
    const [name, limit] of [
      ["n".repeat(TOOL_ERROR_LIMITS.tool + 1), TOOL_ERROR_LIMITS.tool],
      ["", 1],
    ] as const
  ) {
    const error = assertThrows(
      () => app.registerTool(tool(name), () => "ok"),
      ToolErrorContractError,
    );
    assertEquals(error.code, "TOOL_ERROR_FIELD_INVALID");
    assertEquals(error.context.field, "/tool/name");
    assertEquals(error.context.observed, name.length);
    assertEquals(error.context.limit, limit);
    assertEquals(error.context.unit, "chars");
    assertFalse(app.getToolNames().includes(name));
  }
});

// ── outputSchema ────────────────────────────────────────────────────────────

const STRICT_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  properties: { total: { type: "number" } },
  required: ["total"],
  additionalProperties: false,
});

Deno.test("registerTool - an outputSchema that rejects the error envelope is logged once", () => {
  const { app, logs } = newApp();
  app.registerTool(
    tool("strict", { outputSchema: { ...STRICT_OUTPUT_SCHEMA } }),
    () => ({ total: 1 }),
  );
  app.registerToolLive(
    tool("strict", { outputSchema: { ...STRICT_OUTPUT_SCHEMA } }),
    () => ({ total: 2 }),
  );
  app.registerTool(
    tool("wrapped", {
      outputSchema: withToolErrorEnvelope(STRICT_OUTPUT_SCHEMA),
    }),
    () => ({ total: 1 }),
  );
  app.registerTool(
    tool("open", { outputSchema: { type: "object" } }),
    () => ({}),
  );
  app.registerTool(
    tool("not_a_schema", { outputSchema: { type: "not-a-type" } }),
    () => ({}),
  );

  assertEquals(codedLogs(logs, "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR"), [
    { code: "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR", tool: "strict" },
  ]);
  // A schema that does not compile was not checked: it is not a rejection.
  assertEquals(codedLogs(logs, "OUTPUT_SCHEMA_NOT_CHECKED"), [
    { code: "OUTPUT_SCHEMA_NOT_CHECKED", tool: "not_a_schema" },
  ]);
  // Logged, not refused: every tool is registered.
  assertEquals(
    app.getToolNames().sort(),
    ["not_a_schema", "open", "strict", "wrapped"],
  );
});

const DRAFT_07 = "http://json-schema.org/draft-07/schema#";

Deno.test("registerTool - an outputSchema is checked under the draft its $schema names", () => {
  // zod-to-json-schema writes the draft-07 $schema by default, and SDK 1.x
  // clients validate with a draft-07 ajv.
  const { app, logs } = newApp();
  const register = (name: string, outputSchema: Record<string, unknown>) =>
    app.registerTool(tool(name, { outputSchema }), () => ({}));
  register("d07_open", { $schema: DRAFT_07, type: "object" });
  register("d07_no_fragment", {
    $schema: "http://json-schema.org/draft-07/schema",
    type: "object",
  });
  register("d07_strict", { $schema: DRAFT_07, ...STRICT_OUTPUT_SCHEMA });
  register(
    "d07_wrapped",
    withToolErrorEnvelope({ $schema: DRAFT_07, ...STRICT_OUTPUT_SCHEMA }),
  );
  register("d2020_strict", {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...STRICT_OUTPUT_SCHEMA,
  });
  register("d04_open", {
    $schema: "http://json-schema.org/draft-04/schema#",
    type: "object",
  });

  assertEquals(codedLogs(logs, "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR"), [
    { code: "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR", tool: "d07_strict" },
    { code: "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR", tool: "d2020_strict" },
  ]);
  // Neither ajv build knows draft-04.
  assertEquals(codedLogs(logs, "OUTPUT_SCHEMA_NOT_CHECKED"), [
    { code: "OUTPUT_SCHEMA_NOT_CHECKED", tool: "d04_open" },
  ]);
});

Deno.test("SDK 1.30 client - a wrapped outputSchema receives the tool error", async () => {
  // SDK 1.x validates structuredContent against the outputSchema even when
  // isError is true. The unwrapped tool shows what the registration log warns
  // about.
  const { app, logs } = newApp();
  app.registerTool(
    tool("wrapped", {
      outputSchema: withToolErrorEnvelope(STRICT_OUTPUT_SCHEMA),
    }),
    throwing(slicerTimeout()),
  );
  app.registerTool(
    tool("unwrapped", { outputSchema: { ...STRICT_OUTPUT_SCHEMA } }),
    throwing(slicerTimeout()),
  );
  // Not logged: the client accepts its tool error, as checked below.
  app.registerTool(
    tool("d07_open", { outputSchema: { $schema: DRAFT_07, type: "object" } }),
    throwing(slicerTimeout()),
  );
  assertEquals(codedLogs(logs, "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR"), [
    { code: "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR", tool: "unwrapped" },
  ]);

  const served = serveInMemory(app);
  const client = new Sdk130Client({ name: "sdk-1.30", version: "1.0.0" });
  try {
    await client.connect(
      served.clientTransport as unknown as Parameters<
        Sdk130Client["connect"]
      >[0],
    );
    await client.listTools();

    const wrapped = await client.callTool({ name: "wrapped", arguments: {} });
    assertEquals(wrapped.isError, true);
    assertEquals(
      readToolError(wrapped),
      toolErrorPayload("wrapped", slicerTimeout()),
    );

    const d07 = await client.callTool({ name: "d07_open", arguments: {} });
    assertEquals(
      readToolError(d07),
      toolErrorPayload("d07_open", slicerTimeout()),
    );

    const rejected = await assertRejects(
      () => client.callTool({ name: "unwrapped", arguments: {} }),
      Sdk130McpError,
    ) as { readonly code: number; readonly message: string };
    assertEquals(rejected.code, -32602);
    assertStringIncludes(
      rejected.message,
      "Structured content does not match the tool's output schema",
    );
  } finally {
    await client.close();
    await served.close();
  }
});

// ── HTTP transport rate limit ───────────────────────────────────────────────

Deno.test("http - the transport rate limit (429) carries problem, retryAfterMs and recovery", async () => {
  const { app } = newApp();
  app.registerTool(tool("ping"), () => "pong");
  const port = freePort();
  const windowMs = 1000;
  const http = await app.startHttp({
    port,
    onListen: () => {},
    ipRateLimit: { maxRequests: 1, windowMs },
  });
  const post = () =>
    fetch(`http://localhost:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: MODERN_META },
      }),
    });
  try {
    await (await post()).body?.cancel();
    const limited = await post();
    const body = await limited.json();

    assertEquals(limited.status, 429);
    assertEquals(body.error.code, -32000);
    assertStringIncludes(body.error.message, "Rate limit exceeded");
    assertEquals(body.error.data.problem, "rate_limited");
    assertEquals(body.error.data.recovery, RATE_LIMITED_RECOVERY);
    const retryAfterMs = body.error.data.retryAfterMs;
    assert(Number.isInteger(retryAfterMs), "retryAfterMs is an integer");
    assert(retryAfterMs > 0 && retryAfterMs <= windowMs, `${retryAfterMs}`);
    assertEquals(
      limited.headers.get("Retry-After"),
      String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
    );
  } finally {
    await http.shutdown();
  }
});

// ── stdio through start() ───────────────────────────────────────────────────

const FIXTURE =
  new URL("./testdata/tool-error-stdio-server.ts", import.meta.url)
    .pathname;

/** Run the fixture, send modern requests, and collect replies and stderr. */
async function exchangeWithFixture(
  requests: ReadonlyArray<{ id: number; method: string; params: unknown }>,
): Promise<{ replies: Map<number, Reply>; stdout: string; stderr: string }> {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "--allow-all", "--no-check", FIXTURE],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const stderrText = new Response(child.stderr).text();
  const writer = child.stdin.getWriter();
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  const replies = new Map<number, Reply>();
  let stdout = "";
  let buffered = "";
  try {
    const encoder = new TextEncoder();
    for (const request of requests) {
      await writer.write(
        encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...request })}\n`),
      );
    }
    while (replies.size < requests.length) {
      // Startup of a fresh deno process can be slow under CPU contention.
      const { done, value } = await within(reader.read(), 30_000);
      if (done) break;
      stdout += value;
      buffered += value;
      let newline = buffered.indexOf("\n");
      while (newline !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (line.length > 0) {
          const message = JSON.parse(line) as Reply & { id?: unknown };
          if (typeof message.id === "number") replies.set(message.id, message);
        }
        newline = buffered.indexOf("\n");
      }
    }
  } finally {
    await writer.close().catch(() => {});
    try {
      await within(child.status, 5_000);
    } catch {
      child.kill();
      await child.status;
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      stdout += value;
    }
  }
  return { replies, stdout, stderr: await stderrText };
}

Deno.test("stdio process - start() emits the tool error and hides the defect text", async () => {
  const { replies, stdout, stderr } = await exchangeWithFixture([
    {
      id: 1,
      method: "tools/call",
      params: { name: "explode", arguments: {}, _meta: MODERN_META },
    },
    {
      id: 2,
      method: "tools/call",
      params: { name: "slice", arguments: {}, _meta: MODERN_META },
    },
    {
      id: 3,
      method: "tools/call",
      params: {
        name: "render_still",
        arguments: { width: 99999 },
        _meta: MODERN_META,
      },
    },
  ]);

  assertEquals(replies.get(1)?.error, internalError("explode"));
  assertFalse(stdout.includes("SENTINEL"));
  assertFalse(stdout.includes("/tmp/x"));
  assertStringIncludes(stderr, "SENTINEL /tmp/x");

  const sliced = replies.get(2)?.result;
  assertEquals(sliced?.isError, true);
  assertEquals(readToolError(sliced)?.code, "SLICER_TIMEOUT");
  assertEquals(readToolError(sliced)?.tool, "slice");
  assertEquals(sliced?.resultType, "complete");

  // The example of CONTRAT §5.2, from a real stdio process.
  assertWireToolError(replies.get(3) ?? {}, {
    schemaVersion: TOOL_ERROR_SCHEMA,
    tool: "render_still",
    ...invalidInputCase("maximum").fields,
  });
});
