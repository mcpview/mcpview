import { assert, assertEquals, assertFalse } from "@std/assert";

/**
 * Modules reached from an entry through code imports only. Type-only edges
 * are erased by every bundler and by Deno at runtime, so they cost nothing.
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

Deno.test({
  name: "the package root costs no MCP Apps runtime: the App lifecycle is the /surface entry",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const root = await runtimeModules(new URL("./mod.ts", import.meta.url));
    for (
      const forbidden of ["@modelcontextprotocol/ext-apps", "/view/src/app.ts", "/surface-app.ts"]
    ) {
      assertFalse(
        root.some((specifier) => specifier.includes(forbidden)),
        `the root must not load ${forbidden} at runtime, got ${root.join("\n")}`,
      );
    }
    const surface = await runtimeModules(new URL("./surface.ts", import.meta.url));
    assert(
      surface.some((specifier) => specifier.includes("@modelcontextprotocol/ext-apps")),
      "the /surface entry is where the App runtime lives",
    );
  },
});

Deno.test({
  name: "the embedded fonts are reached only through the /fonts entry, which loads no App runtime",
  permissions: { read: true, run: true, env: true },
  async fn() {
    for (
      const entry of [
        "./mod.ts",
        "./surface.ts",
        "./preact.ts",
        "./preact-components.ts",
        "./preact-context.ts",
        "./preact-controls.ts",
        "./layout.ts",
      ]
    ) {
      const reached = await runtimeModules(new URL(entry, import.meta.url));
      assertFalse(
        reached.some((specifier) => specifier.endsWith("/src/fonts-data.ts")),
        `${entry} must not carry the ~137 KB font payload`,
      );
    }
    const fonts = await runtimeModules(new URL("./fonts.ts", import.meta.url));
    assert(fonts.some((specifier) => specifier.endsWith("/src/fonts-data.ts")));
    for (const forbidden of ["@modelcontextprotocol/ext-apps", "/view/src/app.ts", "preact"]) {
      assertFalse(
        fonts.some((specifier) => specifier.includes(forbidden)),
        `the /fonts entry must not load ${forbidden}`,
      );
    }
  },
});

Deno.test({
  name: "the /layout entry takes the host context as a value and loads no App runtime",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const layout = await runtimeModules(new URL("./layout.ts", import.meta.url));
    assert(layout.some((specifier) => specifier.includes("preact")), "the hooks are Preact");
    for (
      const forbidden of [
        "@modelcontextprotocol/ext-apps",
        "/view/src/app.ts",
        "/surface-app.ts",
        "/src/components.ts",
      ]
    ) {
      assertFalse(
        layout.some((specifier) => specifier.includes(forbidden)),
        `the /layout entry must not load ${forbidden}, got ${layout.join("\n")}`,
      );
    }
  },
});

Deno.test({
  name: "the /layout entry carries the widget size and the coded errors, still without App runtime",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const layout = await runtimeModules(new URL("./layout.ts", import.meta.url));
    for (const expected of ["/src/layout/widget-size.ts", "/src/errors.ts"]) {
      assert(
        layout.some((specifier) => specifier.endsWith(expected)),
        `the /layout entry must reach ${expected}, got ${layout.join("\n")}`,
      );
    }
    // Contracts resolves to the workspace member when its version matches the import range,
    // otherwise to the published version on JSR (for example while contracts is a minor ahead).
    assert(
      layout.some((specifier) =>
        /(\/view-contracts|jsr\.io\/@mcpview\/contracts\/[^/]+)\/mod\.ts$/.test(specifier)
      ),
      `the /layout entry must reach @mcpview/contracts, got ${layout.join("\n")}`,
    );
    for (const forbidden of ["/src/scale.ts", "/src/theme.ts", "/src/fonts-data.ts"]) {
      assertFalse(
        layout.some((specifier) => specifier.endsWith(forbidden)),
        `the /layout entry must not load ${forbidden}`,
      );
    }
    const entry = await import("./layout.ts") as Record<string, unknown>;
    for (
      const name of [
        "resolveWidgetSize",
        "bySize",
        "widgetBoundsStyle",
        "useWidgetSize",
        "useViewerLayout",
        "resolveViewerLayout",
        "ViewComponentError",
        "isViewComponentError",
      ]
    ) {
      assertEquals(typeof entry[name], "function", `/layout must export ${name}`);
    }
  },
});

Deno.test({
  name: "the scale and error modules load neither Preact nor the App runtime",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const errors = await runtimeModules(new URL("./src/errors.ts", import.meta.url));
    assertEquals(errors.length, 1, `errors.ts imports nothing, got ${errors.join("\n")}`);
    const scale = await runtimeModules(new URL("./src/scale.ts", import.meta.url));
    assertEquals(
      scale.map((specifier) => specifier.slice(specifier.lastIndexOf("/src/"))).toSorted(),
      ["/src/errors.ts", "/src/scale.ts"],
    );
    const root = await import("./mod.ts") as Record<string, unknown>;
    for (const name of ["niceScale", "tickFormatter", "thinLabels", "placeLabels", "logTicks"]) {
      assertEquals(typeof root[name], "function", `the root must export ${name}`);
    }
    assertEquals(typeof root.ViewComponentError, "function");
    const preact = await import("./preact.ts") as Record<string, unknown>;
    assertEquals(typeof preact.WidgetFrame, "function");
    assertEquals(typeof preact.useWidgetSize, "function");
  },
});

Deno.test("the root and the /surface entry split the registry from the App lifecycle", async () => {
  const root = await import("./mod.ts") as Record<string, unknown>;
  const surface = await import("./surface.ts") as Record<string, unknown>;
  assertEquals(typeof root.defineComponentRegistry, "function");
  assertFalse("startSurfaceApp" in root, "the root must not export the App lifecycle");
  assertEquals(typeof surface.startSurfaceApp, "function");
  assertEquals(typeof surface.SurfaceAppError, "function");
});

Deno.test({
  name: "the /preact/context entry shares the controller without loading the App lifecycle",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const reached = await runtimeModules(new URL("./preact-context.ts", import.meta.url));
    assert(reached.some((specifier) => specifier.includes("preact")));
    for (
      const forbidden of [
        "@modelcontextprotocol/ext-apps",
        "/view/src/app.ts",
        "/surface-app.ts",
        "/src/components.ts",
        "/src/fonts-data.ts",
      ]
    ) {
      assertFalse(
        reached.some((specifier) => specifier.includes(forbidden)),
        `the /preact/context entry must not load ${forbidden}, got ${reached.join("\n")}`,
      );
    }
  },
});

Deno.test({
  name: "a browser bundle of /preact/context contains no surface or App lifecycle runtime",
  permissions: { read: true, write: true, run: true, env: true },
  async fn() {
    // Use the same esbuild + Deno loader as the executable view examples.
    const esbuild = await import("npm:esbuild@^0.24.0");
    const { denoPlugins } = await import("jsr:@luca/esbuild-deno-loader@^0.11.0");
    try {
      const result = await esbuild.build({
        plugins: [...denoPlugins({ configPath: new URL("./deno.json", import.meta.url).pathname })],
        entryPoints: [new URL("./preact-context.ts", import.meta.url).pathname],
        bundle: true,
        jsx: "automatic",
        jsxImportSource: "preact",
        format: "esm",
        platform: "browser",
        target: "es2022",
        write: false,
        metafile: true,
        logLevel: "silent",
      });
      const inputs = Object.keys(result.metafile!.inputs);
      for (
        const forbidden of [
          "@modelcontextprotocol/ext-apps",
          "/view/src/app.ts",
          "/surface-app.ts",
          "/src/lifecycle.ts",
          "/src/compose-events.ts",
          "/src/fonts-data.ts",
        ]
      ) {
        assertFalse(
          inputs.some((input) => input.includes(forbidden)),
          `context bundle must not contain ${forbidden}, got ${inputs.join("\n")}`,
        );
      }
      assert(result.outputFiles[0].text.length > 0, "the checked bundle must contain emitted code");
    } finally {
      await esbuild.stop();
    }
  },
});

Deno.test({
  name: "the controls entry loads only Preact, standalone styles and the two controls",
  permissions: { read: true, run: true, env: true },
  async fn() {
    const modules = await runtimeModules(new URL("./preact-controls.ts", import.meta.url));
    for (
      const forbidden of [
        "/src/theme.ts",
        "@modelcontextprotocol/",
        "/view/src/",
        "/preact/components.tsx",
        "/src/fonts-data.ts",
      ]
    ) {
      assertFalse(modules.some((name) => name.includes(forbidden)), forbidden);
    }
  },
});
