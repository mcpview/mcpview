/**
 * Tests of the `@mcpview/view/refresh` entry point: its public surface, and the guarantee that it
 * costs no MCP Apps runtime (the engine is usable without an `App`).
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import * as refresh from "../refresh.ts";

/**
 * Modules reached from an entry through code imports only. Type-only edges are erased by every
 * bundler and by Deno at runtime, so they cost nothing.
 */
async function runtimeModules(entry: URL): Promise<string[]> {
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["info", "--json", entry.href],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(result.success, new TextDecoder().decode(result.stderr));
  const graph = JSON.parse(new TextDecoder().decode(result.stdout)) as {
    roots?: string[];
    redirects?: Record<string, string>;
    modules?: Array<{
      specifier?: string;
      dependencies?: Array<{ code?: { specifier?: string } }>;
    }>;
  };
  const modules = new Map((graph.modules ?? []).map((module) => [module.specifier ?? "", module]));
  const redirects = graph.redirects ?? {};
  const reached = new Set<string>();
  const pending = [...(graph.roots ?? [])];
  while (pending.length > 0) {
    const raw = pending.pop()!;
    const current = redirects[raw] ?? raw;
    if (reached.has(current)) continue;
    reached.add(current);
    for (const dependency of modules.get(current)?.dependencies ?? []) {
      if (dependency.code?.specifier) pending.push(dependency.code.specifier);
    }
  }
  return [...reached];
}

Deno.test("refresh entry: exports exactly createViewerRefresh and bindRefreshTriggers", () => {
  const surface = refresh as Record<string, unknown>;
  assertEquals(typeof surface.createViewerRefresh, "function");
  assertEquals(typeof surface.bindRefreshTriggers, "function");
  assertEquals(Object.keys(surface).sort(), ["bindRefreshTriggers", "createViewerRefresh"]);
});

Deno.test("refresh entry: the App lifecycle is not part of it", () => {
  const surface = refresh as Record<string, unknown>;
  assertFalse("createMcpApp" in surface, "createMcpApp belongs to the package root");
  assertFalse("App" in surface, "App belongs to ext-apps, not to the refresh engine");
});

Deno.test({
  name: "refresh entry: the runtime module graph loads no MCP Apps runtime and no App lifecycle",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const reached = await runtimeModules(new URL("../refresh.ts", import.meta.url));
    assert(
      reached.some((specifier) => specifier.endsWith("/refresh/engine.ts")),
      `the engine is part of the entry, got ${reached.join("\n")}`,
    );
    assert(
      reached.some((specifier) => specifier.endsWith("/refresh/triggers.ts")),
      `the triggers are part of the entry, got ${reached.join("\n")}`,
    );
    for (const forbidden of ["@modelcontextprotocol/ext-apps", "/view/src/app.ts"]) {
      assertFalse(
        reached.some((specifier) => specifier.includes(forbidden)),
        `the refresh entry must not load ${forbidden} at runtime, got ${reached.join("\n")}`,
      );
    }
  },
});
