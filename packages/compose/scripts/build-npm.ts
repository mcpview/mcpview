/**
 * Build script for @mcpview/compose npm package.
 *
 * Uses dnt (Deno to Node Transform) to produce ESM + CJS + type declarations
 * from the Deno source.
 *
 * Usage:
 *   deno run -A scripts/build-npm.ts
 */

import { build, emptyDir } from "@deno/dnt";

// Read version from deno.json — single source of truth. Parsing JSON instead
// of importing with `with { type: "json" }` keeps the script portable and
// independent of import-attribute support across Deno versions.
const denoJsonText = await Deno.readTextFile(
  new URL("../deno.json", import.meta.url),
);
const denoJson = JSON.parse(denoJsonText) as { version?: string; imports: Record<string, string> };
const VERSION = denoJson.version;
if (!VERSION) {
  throw new Error(
    "[build-npm] failed to read version from packages/compose/deno.json",
  );
}
console.log(`[build-npm] Version: ${VERSION}`);

await emptyDir("./dist-node");

// dnt follows the graph of type-only imports as well. Keep the server package
// external so that its host runtime stays out of the browser and CommonJS bundles.
const serverEntry = new URL("../../server/mod.ts", import.meta.url).href;
const snippetsEntry = new URL("../../server/snippets.ts", import.meta.url).href;
const npmImportMap = "./dist-node/.npm-import-map.json";
await Deno.writeTextFile(
  npmImportMap,
  JSON.stringify({
    imports: {
      ...denoJson.imports,
      "@mcpview/server": serverEntry,
      "@mcpview/server/snippets": snippetsEntry,
    },
  }),
);
await build({
  entryPoints: [
    "./mod.ts",
    { name: "./core", path: "./src/core/mod.ts" },
    { name: "./code-mode", path: "./src/code-mode/mod.ts" },
    { name: "./code-mode/layout", path: "./src/code-mode/layout.ts" },
    { name: "./code-mode/layout-runs", path: "./src/code-mode/layout-runs.ts" },
    { name: "./code-mode/board", path: "./src/code-mode/board.ts" },
    // Not imported statically: worker-host.ts loads it as a worker by URL. It is built
    // as a file next to the other modules, but kept out of the public export map below.
    { name: "./code-mode/guest-worker", path: "./src/code-mode/guest-worker.ts" },
    { name: "./sdk", path: "./src/sdk/mod.ts" },
    { name: "./host", path: "./src/host/mod.ts" },
    { name: "./runtime", path: "./src/runtime/mod.ts" },
    { name: "./deploy", path: "./src/deploy/mod.ts" },
  ],
  outDir: "./dist-node",
  shims: {
    deno: false,
  },
  package: {
    name: "@mcpview/compose",
    version: VERSION,
    description: "Compose and synchronize multiple MCP Apps UIs into composite dashboards",
    license: "MIT",
    engines: { node: ">=20" },
    repository: {
      type: "git",
      url: "git+https://github.com/mcpview/mcpview.git",
      directory: "packages/compose",
    },
    homepage: "https://mcpview.dev",
    bugs: { url: "https://github.com/mcpview/mcpview/issues" },
    keywords: [
      "mcp",
      "model-context-protocol",
      "compose",
      "dashboard",
      "ui",
      "orchestration",
    ],
  },
  compilerOptions: {
    lib: ["ES2022", "DOM"],
    target: "ES2022",
  },
  typeCheck: false,
  test: false,
  importMap: npmImportMap,
  mappings: {
    [serverEntry]: { name: "@mcpview/server", version: "^0.30.2" },
    [snippetsEntry]: { name: "@mcpview/server", version: "^0.30.2", subPath: "snippets" },
  },
}).finally(() => Deno.remove(npmImportMap));

// dnt infers declarations from the JS re-exports and loses the DOM-independent
// signature supplied to Deno by @ts-self-types. Keep both npm module formats in sync.
const controlsTypes = "src/host/renderer/panel-controls.d.ts";
const declarations = (await Deno.readTextFile(controlsTypes)).replace(
  "../../code-mode/layout.ts",
  "../../code-mode/layout.js",
);
for (const format of ["esm", "script"]) {
  await Deno.writeTextFile(`dist-node/${format}/${controlsTypes}`, declarations);
}

// Patch package.json: add "types" field for broader TS compatibility
const pkgPath = "dist-node/package.json";
const pkg = JSON.parse(await Deno.readTextFile(pkgPath));
pkg.types = "./esm/mod.d.ts";
// The worker module is an internal file, found by relative URL. A public subpath would
// have no `@casys/mcp-compose` counterpart and break the alias export parity.
delete pkg.exports?.["./code-mode/guest-worker"];
await Deno.writeTextFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

for (const asset of ["README.md", "LICENSE", "CHANGELOG.md"] as const) {
  await Deno.copyFile(asset, `dist-node/${asset}`);
}

console.log("\n[build-npm] Done. Output in ./dist-node/");
