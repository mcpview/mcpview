/** Build the dependency-free @mcpview/contracts npm package. */

import { build, emptyDir } from "@deno/dnt";

const denoJson = JSON.parse(
  await Deno.readTextFile(new URL("../deno.json", import.meta.url)),
) as { version?: string };
if (!denoJson.version) {
  throw new Error("[build-npm] missing packages/view-contracts version");
}

await emptyDir("./dist-node");
await build({
  entryPoints: ["./mod.ts"],
  outDir: "./dist-node",
  shims: { deno: false },
  package: {
    name: "@mcpview/contracts",
    version: denoJson.version,
    description: "Dependency-free MCP App resource, composition, and session contracts",
    license: "MIT",
    repository: {
      type: "git",
      url: "git+https://github.com/mcpview/mcpview.git",
      directory: "packages/view-contracts",
    },
    homepage: "https://mcpview.dev",
    bugs: { url: "https://github.com/mcpview/mcpview/issues" },
    keywords: ["mcp", "model-context-protocol", "mcp-apps", "contracts", "manifest"],
  },
  compilerOptions: { lib: ["ES2022"], target: "ES2022" },
  typeCheck: false,
  test: false,
  importMap: "./deno.json",
});

const packageJsonPath = "dist-node/package.json";
const packageJson = JSON.parse(await Deno.readTextFile(packageJsonPath));
packageJson.types = "./esm/mod.d.ts";
packageJson.exports = {
  ".": {
    types: "./esm/mod.d.ts",
    import: "./esm/mod.js",
    require: "./script/mod.js",
  },
};
if (Object.keys(packageJson.dependencies ?? {}).length !== 0) {
  throw new Error("[build-npm] contracts package acquired runtime dependencies");
}
delete packageJson.dependencies;
await Deno.writeTextFile(packageJsonPath, JSON.stringify(packageJson, null, 2) + "\n");

for (const asset of ["README.md", "LICENSE"] as const) {
  await Deno.copyFile(asset, `dist-node/${asset}`);
}

// dnt adds _dnt.polyfills.js when the source uses a global newer than the ES2022 target, such as
// Object.hasOwn. That file patches globals in every bundle that imports the package.
for (const dir of ["dist-node/esm", "dist-node/script"]) {
  for await (const entry of Deno.readDir(dir)) {
    if (entry.name.startsWith("_dnt.")) {
      throw new Error(
        `[build-npm] dnt emitted ${dir}/${entry.name}; replace the global that needs it`,
      );
    }
  }
}

const consumer = await Deno.makeTempDir({ prefix: "mcp-view-contracts-smoke-" });
try {
  const scope = `${consumer}/node_modules/@mcpview`;
  await Deno.mkdir(scope, { recursive: true });
  await Deno.symlink(
    new URL("../dist-node", import.meta.url).pathname,
    `${scope}/contracts`,
    {
      type: "dir",
    },
  );
  const result = await new Deno.Command("node", {
    cwd: consumer,
    args: [
      "--input-type=module",
      "--eval",
      [
        "const contracts = await import('@mcpview/contracts');",
        "if (contracts.VIEWER_SESSION_APPLY_ACTION !== 'viewer.session.apply') throw new Error('session action missing');",
        "if (typeof contracts.defineViewAppManifest !== 'function') throw new Error('manifest validator missing');",
        "if (typeof contracts.readDeclaredViewUri !== 'function') throw new Error('declared view contract missing');",
        "if (contracts.widgetLayoutWidths(contracts.defineWidgetLayout({ kind: 'stat', sizes: ['small', 'medium', 'large'] })).join() !== '380,640') throw new Error('widget layout contract missing');",
        "if (contracts.DECLARED_WIDGET_VIEWS_META_KEY !== 'io.mcpview/views') throw new Error('declared widget views contract missing');",
        "const toolError = contracts.invalidInputError([{ instancePath: '/width', schemaPath: '#/properties/width/maximum', keyword: 'maximum', params: { comparison: '<=', limit: 3840 }, data: 99999 }]);",
        "const toolResult = contracts.toolErrorResult('example_tool', toolError);",
        "if (JSON.stringify(contracts.readToolError(toolResult)) !== JSON.stringify(contracts.CANONICAL_TOOL_ERROR_STRUCTURED_CONTENT.error)) throw new Error('tool error contract missing');",
        "if (toolResult.content[0].text !== '[example_tool] INVALID_INPUT: Argument /width must be <= 3840. Recovery: Set /width to a value <= 3840 and call again.') throw new Error('tool error text missing');",
        "if (contracts.formatQuantity(-0.001238, { unit: 'A', si: true }) !== '\\u22121.24\\u202FmA') throw new Error('quantity formatting missing');",
      ].join("\n"),
    ],
  }).output();
  if (!result.success) {
    throw new Error(new TextDecoder().decode(result.stderr).trim());
  }
} finally {
  await Deno.remove(consumer, { recursive: true });
}

console.log("[build-npm] @mcpview/contracts ready in ./dist-node/");
