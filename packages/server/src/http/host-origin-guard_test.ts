/**
 * Host/Origin guard: edge cases first, then the happy paths.
 *
 * Policy-level tests exercise `resolveHostOriginPolicy` directly; integration
 * tests go through `getFetchHandler()` (arbitrary `Host` headers) and
 * `startHttp()` (real sockets, loopback vs wildcard bind).
 *
 * @module lib/server/http/host-origin-guard_test
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { McpApp } from "../mcp-app.ts";
import { StaticTokenAuthProvider } from "../auth/static-token-provider.ts";
import {
  HttpGuardConfigError,
  isLoopbackHostname,
  parseHost,
  resolveHostOriginPolicy,
} from "./host-origin-guard.ts";

const PROTO_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPS_KEY = "io.modelcontextprotocol/clientCapabilities";

function staticAuth(): StaticTokenAuthProvider {
  return new StaticTokenAuthProvider(["test-token"], {
    resource: "https://mcp.example.com",
  });
}

/** Server with one tool that counts how often its handler ran. */
function countingServer(withAuth = false) {
  const calls = { count: 0 };
  const server = new McpApp({
    name: "guard-test",
    version: "1.0.0",
    logger: () => {},
    ...(withAuth ? { auth: { provider: staticAuth() } } : {}),
  });
  server.registerTool(
    {
      name: "touch",
      description: "Counts calls",
      inputSchema: { type: "object", properties: {} },
    },
    () => {
      calls.count++;
      return "touched";
    },
  );
  return { server, calls };
}

function toolCallBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "touch",
      arguments: {},
      _meta: { [PROTO_KEY]: "2026-07-28", [CAPS_KEY]: {} },
    },
  });
}

function mcpRequest(
  headers: Record<string, string>,
  contentType = "application/json",
): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "touch",
      ...headers,
    },
    body: toolCallBody(),
  });
}

function getFreePort(): number {
  const listener = Deno.listen({ port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

async function errorBody(res: Response) {
  return (await res.json()) as {
    error: {
      code: string;
      message: string;
      context: Record<string, unknown>;
      recovery: string;
    };
  };
}

// ═══════════════════════════════════════════════════════════
// Host parsing and policy (pure)
// ═══════════════════════════════════════════════════════════

Deno.test("guard parse - host normalization: case, trailing dot, IPv6, port", () => {
  assertEquals(parseHost("LocalHost."), { hostname: "localhost", port: null });
  assertEquals(parseHost("localhost.:3000"), {
    hostname: "localhost",
    port: 3000,
  });
  assertEquals(parseHost("::1"), { hostname: "[::1]", port: null });
  assertEquals(parseHost("[::1]:8080"), { hostname: "[::1]", port: 8080 });
  assertEquals(parseHost("evil@localhost"), null);
  assertEquals(parseHost("localhost/path"), null);
  assertEquals(parseHost("localhost:0"), null);
  assertEquals(parseHost("localhost:99999"), null);
  assertEquals(parseHost("*"), null);
  assertEquals(parseHost(""), null);
});

Deno.test("guard parse - loopback bind detection", () => {
  assert(isLoopbackHostname("127.0.0.1"));
  assert(isLoopbackHostname("127.1.2.3"));
  assert(isLoopbackHostname("localhost"));
  assert(isLoopbackHostname("::1"));
  assert(!isLoopbackHostname("0.0.0.0"));
  assert(!isLoopbackHostname("::"));
  assert(!isLoopbackHostname("mcp.example.com"));
});

Deno.test("guard config - '*' in allowedHosts fails fast", () => {
  const err = assertThrows(
    () =>
      resolveHostOriginPolicy({
        bindHostname: "127.0.0.1",
        embedded: false,
        hasAuth: false,
        allowedHosts: ["*"],
      }),
    HttpGuardConfigError,
  );
  assertEquals(err.code, "INVALID_ALLOWED_HOST");
  assertEquals(err.context, { option: "allowedHosts", value: "*" });
  assert(err.recovery.length > 0);
});

Deno.test("guard config - unparsable allowedOrigins entry fails fast", () => {
  for (
    const value of ["app.example.com", "https://app.example.com/path", "*"]
  ) {
    const err = assertThrows(
      () =>
        resolveHostOriginPolicy({
          bindHostname: "127.0.0.1",
          embedded: false,
          hasAuth: true,
          allowedOrigins: [value],
        }),
      HttpGuardConfigError,
    );
    assertEquals(err.code, "INVALID_ALLOWED_ORIGIN");
  }
});

Deno.test("guard config - corsOrigins '*' without auth fails fast", () => {
  for (const corsOrigins of ["*" as const, ["https://a.example.com", "*"]]) {
    const err = assertThrows(
      () =>
        resolveHostOriginPolicy({
          bindHostname: "127.0.0.1",
          embedded: false,
          hasAuth: false,
          corsOrigins,
        }),
      HttpGuardConfigError,
    );
    assertEquals(err.code, "WILDCARD_CORS_WITHOUT_AUTH");
  }
});

Deno.test("guard policy - default origin port is normalized, other ports differ", () => {
  const policy = resolveHostOriginPolicy({
    bindHostname: "0.0.0.0",
    embedded: false,
    hasAuth: false,
    allowedOrigins: ["https://app.example.com:443", "http://dev.example.com:*"],
  });
  assert(policy.isOriginAllowed("https://app.example.com"));
  assert(policy.isOriginAllowed("https://APP.example.com"));
  assert(!policy.isOriginAllowed("https://app.example.com:8443"));
  assert(!policy.isOriginAllowed("http://app.example.com"));
  assert(policy.isOriginAllowed("http://dev.example.com:5173"));
  assert(!policy.isOriginAllowed("https://dev.example.com:5173"));
  assert(!policy.isOriginAllowed("https://app.example.com.evil.com"));
});

Deno.test("guard policy - 'null' origin only when listed explicitly", () => {
  const base = { bindHostname: "127.0.0.1", embedded: false, hasAuth: false };
  assert(!resolveHostOriginPolicy(base).isOriginAllowed("null"));
  assert(
    resolveHostOriginPolicy({ ...base, allowedOrigins: ["null"] })
      .isOriginAllowed("null"),
  );
});

Deno.test("guard policy - explicit allowedHosts with a port refuses other ports", () => {
  const policy = resolveHostOriginPolicy({
    bindHostname: "0.0.0.0",
    embedded: false,
    hasAuth: false,
    allowedHosts: ["mcp.example.com:8443"],
  });
  assert(policy.isHostAllowed("mcp.example.com:8443"));
  assert(policy.isHostAllowed("MCP.example.com.:8443"));
  assert(!policy.isHostAllowed("mcp.example.com:9999"));
  assert(!policy.isHostAllowed("mcp.example.com"));
  assert(!policy.isHostAllowed("localhost"));
});

Deno.test("guard policy - specific bind hostname is added to default hosts", () => {
  const policy = resolveHostOriginPolicy({
    bindHostname: "192.168.1.20",
    embedded: false,
    hasAuth: false,
  });
  assert(policy.isHostAllowed("192.168.1.20:3000"));
  assert(policy.isHostAllowed("localhost:3000"));
  assert(!policy.isHostAllowed("evil.example.com"));
  // Not loopback: no default origins.
  assertEquals(policy.allowedOrigins, []);
});

// ═══════════════════════════════════════════════════════════
// getFetchHandler: Host check
// ═══════════════════════════════════════════════════════════

Deno.test("guard host - no auth: evil Host is refused with HOST_NOT_ALLOWED", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(mcpRequest({ Host: "evil.example.com" }));
    assertEquals(res.status, 403);
    const body = await errorBody(res);
    assertEquals(body.error.code, "HOST_NOT_ALLOWED");
    assertEquals(body.error.context, { host: "evil.example.com" });
    assert(body.error.recovery.includes("allowedHosts"));
    assertEquals(res.headers.get("access-control-allow-origin"), null);
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

Deno.test("guard host - no auth: missing Host is refused", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(mcpRequest({}));
    assertEquals(res.status, 403);
    const body = await errorBody(res);
    assertEquals(body.error.code, "HOST_NOT_ALLOWED");
    assertEquals(body.error.context, { host: null });
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

Deno.test("guard host - no auth: loopback hosts pass, with trailing dot, IPv6 and port", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    for (
      const host of [
        "localhost",
        "LOCALHOST.:3000",
        "127.0.0.1:8080",
        "[::1]:9000",
      ]
    ) {
      const res = await handler(mcpRequest({ Host: host }));
      assertEquals(res.status, 200, `Host ${host}`);
      await res.text();
    }
    assertEquals(calls.count, 4);
  } finally {
    await server.stop();
  }
});

Deno.test("guard host - no auth: the guard covers /health too", async () => {
  const { server } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      new Request("http://localhost/health", {
        headers: { Host: "rebound.evil.example.com" },
      }),
    );
    assertEquals(res.status, 403);
    await res.text();
  } finally {
    await server.stop();
  }
});

Deno.test("guard host - with auth: arbitrary Host passes (server-to-server names)", async () => {
  const { server, calls } = countingServer(true);
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      mcpRequest({
        Host: "mcp-erpnext.internal:8080",
        Authorization: "Bearer test-token",
      }),
    );
    assertEquals(res.status, 200);
    await res.text();
    assertEquals(calls.count, 1);
  } finally {
    await server.stop();
  }
});

Deno.test("guard host - with auth and explicit allowedHosts: Host is enforced", async () => {
  const { server, calls } = countingServer(true);
  const handler = await server.getFetchHandler({
    allowedHosts: ["mcp.example.com"],
  });
  try {
    const res = await handler(
      mcpRequest({
        Host: "other.example.com",
        Authorization: "Bearer test-token",
      }),
    );
    assertEquals(res.status, 403);
    assertEquals((await errorBody(res)).error.code, "HOST_NOT_ALLOWED");
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

// ═══════════════════════════════════════════════════════════
// getFetchHandler: Origin check
// ═══════════════════════════════════════════════════════════

Deno.test("guard origin - text/plain POST from a hostile origin never reaches the handler", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    // A "simple" request: no preflight in the browser, so CORS never stopped it.
    const res = await handler(
      mcpRequest(
        { Host: "localhost:3000", Origin: "https://evil.example.com" },
        "text/plain",
      ),
    );
    assertEquals(res.status, 403);
    const body = await errorBody(res);
    assertEquals(body.error.code, "ORIGIN_NOT_ALLOWED");
    assertEquals(body.error.context, { origin: "https://evil.example.com" });
    assert(body.error.recovery.includes("allowedOrigins"));
    assertEquals(res.headers.get("access-control-allow-origin"), null);
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - 'null' origin (sandboxed frame, file://) is refused", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      mcpRequest({ Host: "localhost", Origin: "null" }),
    );
    assertEquals(res.status, 403);
    assertEquals((await errorBody(res)).error.code, "ORIGIN_NOT_ALLOWED");
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - hostile origin is refused even with auth", async () => {
  const { server, calls } = countingServer(true);
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      mcpRequest({
        Host: "mcp.internal",
        Origin: "https://evil.example.com",
        Authorization: "Bearer test-token",
      }),
    );
    assertEquals(res.status, 403);
    assertEquals((await errorBody(res)).error.code, "ORIGIN_NOT_ALLOWED");
    assertEquals(calls.count, 0);
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - OPTIONS preflight from a hostile origin is refused", async () => {
  const { server } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      new Request("http://localhost/mcp", {
        method: "OPTIONS",
        headers: {
          Host: "localhost",
          Origin: "https://evil.example.com",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      }),
    );
    assertEquals(res.status, 403);
    assertEquals(res.headers.get("access-control-allow-origin"), null);
    await res.text();
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - absent Origin is accepted without any configuration", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(mcpRequest({ Host: "localhost" }));
    assertEquals(res.status, 200);
    await res.text();
    assertEquals(calls.count, 1);
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - embedded: loopback origin accepted, CORS echoes only it", async () => {
  const { server, calls } = countingServer();
  const handler = await server.getFetchHandler();
  try {
    const res = await handler(
      mcpRequest({ Host: "localhost:3000", Origin: "http://localhost:5173" }),
    );
    assertEquals(res.status, 200);
    assertEquals(
      res.headers.get("access-control-allow-origin"),
      "http://localhost:5173",
    );
    await res.text();
    assertEquals(calls.count, 1);
  } finally {
    await server.stop();
  }
});

Deno.test("guard origin - allowedOrigins entry passes and receives CORS headers", async () => {
  const { server } = countingServer();
  const handler = await server.getFetchHandler({
    allowedOrigins: ["https://app.example.com"],
  });
  try {
    const res = await handler(
      new Request("http://localhost/mcp", {
        method: "OPTIONS",
        headers: {
          Host: "localhost",
          Origin: "https://app.example.com",
          "Access-Control-Request-Method": "POST",
        },
      }),
    );
    assert(res.status < 300, `status ${res.status}`);
    assertEquals(
      res.headers.get("access-control-allow-origin"),
      "https://app.example.com",
    );
    await res.text();
  } finally {
    await server.stop();
  }
});

Deno.test("guard config - startHttp rejects corsOrigins '*' without auth before binding", async () => {
  const { server } = countingServer();
  const port = getFreePort();
  let error: unknown;
  try {
    await server.startHttp({ port, onListen: () => {}, corsOrigins: "*" });
  } catch (e) {
    error = e;
  }
  assert(error instanceof HttpGuardConfigError);
  assertEquals(error.code, "WILDCARD_CORS_WITHOUT_AUTH");
  // Nothing was bound: the port is still free.
  const listener = Deno.listen({ port });
  listener.close();
});

// ═══════════════════════════════════════════════════════════
// startHttp: loopback vs wildcard bind
// ═══════════════════════════════════════════════════════════

Deno.test("guard origin - loopback origin accepted on a loopback bind", async () => {
  const { server, calls } = countingServer();
  const port = getFreePort();
  const http = await server.startHttp({
    port,
    hostname: "127.0.0.1",
    onListen: () => {},
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "touch",
        Origin: "http://localhost:5173",
      },
      body: toolCallBody(),
    });
    assertEquals(res.status, 200);
    await res.text();
    assertEquals(calls.count, 1);
  } finally {
    await http.shutdown();
  }
});

Deno.test("guard origin - loopback origin refused on a 0.0.0.0 bind", async () => {
  const { server, calls } = countingServer();
  const port = getFreePort();
  const http = await server.startHttp({
    port,
    hostname: "0.0.0.0",
    onListen: () => {},
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "touch",
        Origin: "http://localhost:5173",
      },
      body: toolCallBody(),
    });
    assertEquals(res.status, 403);
    assertEquals((await errorBody(res)).error.code, "ORIGIN_NOT_ALLOWED");
    assertEquals(calls.count, 0);
  } finally {
    await http.shutdown();
  }
});

Deno.test("guard log - startup lists accepted hosts and origins", async () => {
  const logs: string[] = [];
  const server = new McpApp({
    name: "guard-log",
    version: "1.0.0",
    logger: (msg: string) => logs.push(msg),
  });
  await server.getFetchHandler({ allowedOrigins: ["https://app.example.com"] });
  try {
    assert(
      logs.some((l) =>
        l.includes("Host check: on") && l.includes("localhost") &&
        l.includes("[::1]")
      ),
      JSON.stringify(logs),
    );
    assert(
      logs.some((l) =>
        l.includes("Origin check") && l.includes("https://app.example.com") &&
        l.includes("http://localhost:*")
      ),
      JSON.stringify(logs),
    );
  } finally {
    await server.stop();
  }
});
