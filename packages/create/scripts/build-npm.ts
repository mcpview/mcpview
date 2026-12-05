/**
 * Build script for `@mcpview/create` npm package (`npm create @mcpview` / `npx @mcpview/create`).
 *
 * Uses dnt (Deno to Node Transform) to produce pure ESM + type declarations + executable bin
 * with zero Deno shims, then runs an end-to-end Node smoke test against the generated CLI.
 *
 * Usage:
 *   deno task build:npm
 */

import { build, emptyDir } from "@deno/dnt";
import { join } from "@std/path";

const denoJson = JSON.parse(
  await Deno.readTextFile(new URL("../deno.json", import.meta.url)),
) as { version?: string; imports: Record<string, string> };
const VERSION = denoJson.version;
if (!VERSION) {
  throw new Error("[build-npm] failed to read version from packages/create/deno.json");
}
console.log(`[build-npm] @mcpview/create Version: ${VERSION}`);

await emptyDir("./dist-node");

await build({
  entryPoints: [
    "./mod.ts",
    { name: "./cli", path: "./cli.ts" },
  ],
  outDir: "./dist-node",
  shims: {
    deno: false,
  },
  package: {
    name: "@mcpview/create",
    version: VERSION,
    description:
      "Canonical project scaffolder for @mcpview/server + @mcpview/compose MCP Apps and widgets",
    license: "MIT",
    engines: { node: ">=20.0.0" },
    repository: {
      type: "git",
      url: "git+https://github.com/mcpview/mcpview.git",
      directory: "packages/create",
    },
    homepage: "https://mcpview.dev",
    bugs: { url: "https://github.com/mcpview/mcpview/issues" },
    keywords: [
      "mcp",
      "model-context-protocol",
      "mcp-apps",
      "mcpview",
      "create",
      "scaffold",
      "cli",
    ],
  },
  compilerOptions: {
    lib: ["ES2022", "DOM"],
    target: "ES2022",
  },
  typeCheck: false,
  test: false,
  scriptModule: false,
});

const cliOutPath = "dist-node/esm/cli.js";
const cliJs = await Deno.readTextFile(cliOutPath);
await Deno.writeTextFile(
  cliOutPath,
  cliJs.startsWith("#!") ? cliJs : `#!/usr/bin/env node\n${cliJs}`,
);
await Deno.chmod(cliOutPath, 0o755);

const pkgPath = "dist-node/package.json";
const pkg = JSON.parse(await Deno.readTextFile(pkgPath)) as Record<string, unknown>;
pkg.type = "module";
pkg.main = "./esm/mod.js";
pkg.types = "./esm/mod.d.ts";
pkg.bin = { "mcpview-create": "esm/cli.js" };
pkg.exports = {
  ".": {
    types: "./esm/mod.d.ts",
    import: "./esm/mod.js",
  },
  "./cli": {
    types: "./esm/cli.d.ts",
    import: "./esm/cli.js",
  },
};
await Deno.writeTextFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

for (const asset of ["README.md", "LICENSE", "CHANGELOG.md"] as const) {
  await Deno.copyFile(asset, `dist-node/${asset}`);
}

await smokeTestNodeCli();
console.log("\n[build-npm] @mcpview/create ready in ./dist-node/");

async function smokeTestNodeCli(): Promise<void> {
  const tmp = await Deno.makeTempDir({ prefix: "mcpview-create-npm-smoke-" });
  const targetDir = join(tmp, "mcp-smoke");
  try {
    const cliEntry = new URL("../dist-node/esm/cli.js", import.meta.url).pathname;
    const res = await new Deno.Command("node", {
      args: [
        cliEntry,
        "smoke",
        "--preset=generic",
        "--allowed-origins=https://app.example.com",
        "--allowed-hosts=mcp.lan",
        `--out=${targetDir}`,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (!res.success) {
      throw new Error(
        `[build-npm] Node CLI smoke test failed:\n${new TextDecoder().decode(res.stderr)}`,
      );
    }
    const serverTs = await Deno.readTextFile(join(targetDir, "server.ts"));
    if (
      !serverTs.includes("https://app.example.com") ||
      !serverTs.includes("mcp.lan")
    ) {
      throw new Error(
        "[build-npm] Node CLI smoke output missing expected Host/Origin guard config",
      );
    }
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
}
