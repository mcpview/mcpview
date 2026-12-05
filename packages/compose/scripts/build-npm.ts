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
// Contracts stays a separate npm package, with the range declared in deno.json. The build installs
// it from the npm registry. test.yml runs this build on every pull request and as the `tests` job
// of publish.yml, before any publication. So publish a contracts version in an earlier merge, then
// raise this range: in a single merge the build fails because the version is not on npm yet.
const contractsEntry = new URL("../../view-contracts/mod.ts", import.meta.url).href;
const contractsRange = denoJson.imports["@mcpview/contracts"]?.replace(
  "jsr:@mcpview/contracts@",
  "",
);
if (!contractsRange) {
  throw new Error("[build-npm] packages/compose/deno.json must import @mcpview/contracts");
}
const npmImportMap = "./dist-node/.npm-import-map.json";
await Deno.writeTextFile(
  npmImportMap,
  JSON.stringify({
    imports: {
      ...denoJson.imports,
      "@mcpview/contracts": contractsEntry,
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
    { name: "./code-mode/sandbox", path: "./src/code-mode/sandbox-api.ts" },
    { name: "./code-mode/sandbox-worker", path: "./src/code-mode/sandbox-worker.ts" },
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
    [contractsEntry]: { name: "@mcpview/contracts", version: contractsRange },
    [serverEntry]: { name: "@mcpview/server", version: "^0.30.2 || ^0.31.0" },
    [snippetsEntry]: {
      name: "@mcpview/server",
      version: "^0.30.2 || ^0.31.0",
      subPath: "snippets",
    },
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

await smokeTestSandbox();

console.log("\n[build-npm] Done. Output in ./dist-node/");

/**
 * The built package runs a program in each way the README says it does:
 * installed as it is, as ESM and as CommonJS, and from a host bundled into one
 * file that ships its worker entry and the engine's WebAssembly file beside it.
 * A browser-targeted bundle must still build; it is not run here. The root
 * entry also loads in both formats with its @mcpview/contracts dependency.
 */
async function smokeTestSandbox(): Promise<void> {
  const distNode = new URL("../dist-node", import.meta.url).pathname;
  const consumer = await Deno.makeTempDir({ prefix: "mcpview-compose-npm-smoke-" });
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
  const node = async (cwd: string, ...args: string[]): Promise<string> => {
    const result = await new Deno.Command("node", { cwd, args }).output();
    if (!result.success) {
      throw new Error(
        [
          `[build-npm] sandbox smoke test failed: node ${args.join(" ")}`,
          decode(result.stdout),
          decode(result.stderr),
        ].filter(Boolean).join("\n"),
      );
    }
    return decode(result.stdout);
  };
  // One program with one host call, so a value crosses the boundary both ways.
  const host = (load: string, worker: string) =>
    [
      load,
      "const isolation = process.argv[2];",
      "runSandboxProgram(",
      '  "const order = await shop.getOrder(20); return order.id + 1;",',
      '  { namespace: "shop", operations: { getOrder: { budget: "reads" } }, budgets: { reads: 2 } },',
      "  (_operation, args) => Promise.resolve({ id: args[0] }),",
      "  undefined,",
      `  { isolation${worker} },`,
      ").then((value) => {",
      '  if (value !== 21) throw new Error("unexpected value: " + JSON.stringify(value));',
      "}).catch((error) => {",
      "  console.error(error);",
      "  process.exit(1);",
      "});",
    ].join("\n");
  const esm = 'import { runSandboxProgram } from "@mcpview/compose/code-mode/sandbox";';
  const bundledWorker =
    ', ...(isolation === "worker" && { worker: new URL("./sandbox-worker.mjs", import.meta.url) })';
  try {
    const scope = `${consumer}/node_modules/@mcpview`;
    await Deno.mkdir(scope, { recursive: true });
    await Deno.symlink(distNode, `${scope}/compose`, { type: "dir" });
    await Deno.writeTextFile(`${consumer}/package.json`, '{ "type": "module" }\n');
    await Deno.writeTextFile(`${consumer}/host.mjs`, host(esm, ""));
    await Deno.writeTextFile(
      `${consumer}/host.cjs`,
      host('const { runSandboxProgram } = require("@mcpview/compose/code-mode/sandbox");', ""),
    );
    await Deno.writeTextFile(`${consumer}/bundled-host.mjs`, host(esm, bundledWorker));
    await Deno.writeTextFile(
      `${consumer}/sandbox-worker.mjs`,
      'import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";\nserveSandboxWorker();\n',
    );
    for (const file of ["host.mjs", "host.cjs"]) {
      for (const isolation of ["inline", "worker"]) await node(consumer, file, isolation);
    }
    // A worker file that never serves the sandbox: Node ends such a thread by
    // itself, and the run must say what happened instead of a generic failure.
    await Deno.writeTextFile(`${consumer}/idle-worker.mjs`, "export {};\n");
    await Deno.writeTextFile(
      `${consumer}/not-started.mjs`,
      [
        esm,
        "runSandboxProgram(",
        '  "return 1;",',
        '  { namespace: "shop", operations: {}, budgets: {} },',
        "  () => Promise.resolve(null),",
        "  undefined,",
        '  { isolation: "worker", worker: new URL("./idle-worker.mjs", import.meta.url) },',
        ").then(() => {",
        '  throw new Error("a program ran in a worker that serves nothing");',
        "}, (error) => {",
        '  if (error.code !== "SANDBOX_FAILED" || error.context?.worker !== "not-started") throw error;',
        "}).catch((error) => {",
        "  console.error(error);",
        "  process.exit(1);",
        "});",
      ].join("\n"),
    );
    await node(consumer, "not-started.mjs");

    // The widget layout API comes from @mcpview/contracts, installed as a dependency.
    const layoutCheck = [
      'const layout = compose.defineWidgetLayout({ kind: "chart", sizes: ["large", "small"] });',
      'const widths = compose.resolveSupportedWidths({ layout }).join(" ");',
      'if (widths !== "380 960") throw new Error("unexpected widths: " + widths);',
      'if (compose.WIDGET_SIZE_CONTEXT_KEY !== "io.mcpview.widget-size/v1") {',
      '  throw new Error("missing WIDGET_SIZE_CONTEXT_KEY");',
      "}",
    ];
    await Deno.writeTextFile(
      `${consumer}/layout.mjs`,
      ['import * as compose from "@mcpview/compose";', ...layoutCheck].join("\n"),
    );
    await Deno.writeTextFile(
      `${consumer}/layout.cjs`,
      ['const compose = require("@mcpview/compose");', ...layoutCheck].join("\n"),
    );
    for (const file of ["layout.mjs", "layout.cjs"]) await node(consumer, file);

    // Same esbuild as the view examples and the components entry test.
    const esbuild = await import("npm:esbuild@^0.24.0");
    try {
      const bundle = (entry: string, outfile: string, platform: "node" | "browser") =>
        esbuild.build({
          absWorkingDir: consumer,
          entryPoints: [entry],
          outfile,
          bundle: true,
          format: "esm",
          platform,
          external: ["node:*"],
          logLevel: "silent",
        });
      await bundle("bundled-host.mjs", "out/host.mjs", "node");
      await bundle("sandbox-worker.mjs", "out/sandbox-worker.mjs", "node");
      await bundle("host.mjs", "out/browser.js", "browser");
    } finally {
      await esbuild.stop();
    }
    // The way the README gives: the WebAssembly file belongs to the engine
    // library, found from Compose one dependency at a time.
    await Deno.writeTextFile(
      `${consumer}/find-wasm.mjs`,
      [
        'import { createRequire } from "node:module";',
        'const fromCompose = createRequire(import.meta.resolve("@mcpview/compose/code-mode/sandbox"));',
        'const fromEngine = createRequire(fromCompose.resolve("quickjs-emscripten"));',
        'console.log(fromEngine.resolve("@jitl/quickjs-wasmfile-release-sync/wasm"));',
      ].join("\n"),
    );
    const wasm = await node(consumer, "find-wasm.mjs");
    await Deno.copyFile(wasm, `${consumer}/out/emscripten-module.wasm`);
    for (const isolation of ["inline", "worker"]) await node(consumer, "out/host.mjs", isolation);
  } finally {
    await Deno.remove(consumer, { recursive: true });
  }
}
