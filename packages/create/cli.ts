/**
 * CLI entry point for `@mcpview/create`.
 *
 * Works in both Deno (`deno run -A jsr:@mcpview/create/cli`) and Node.js
 * (`npm create @mcpview` / `npx @mcpview/create`).
 *
 * Usage:
 *   deno run -A jsr:@mcpview/create/cli my-solver \
 *     --scope=@casys \
 *     --port=3041 \
 *     --views=verdict,metrics \
 *     --locales=en,fr \
 *     --auth=bearer \
 *     --docker \
 *     --out=./mcp-my-solver
 */
import { realpathSync } from "node:fs";
import process from "node:process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  type AuthMode,
  type ComposePortKind,
  parseScaffoldArgs,
  scaffoldMcpApp,
  type ScaffoldOptions,
  type ScaffoldPreset,
  type ThemeMode,
} from "./src/scaffold.ts";

const HELP = `Usage:
  deno run -A jsr:@mcpview/create/cli [name] [options]
  npm create @mcpview -- [name] [options]

  Run without arguments in an interactive terminal to launch the guided prompt.

Options:
  --preset=<generic|engineering> Starter preset & default compose ports (default: generic)
  --scope=<@org>                 Package scope (default: @casys)
  --port=<number>                Default loopback HTTP port (default: 3041)
  --views=<a,b,c>                Comma-separated widget keys (default: overview,metrics)
  --locales=<en,fr,...>          Widget UI locales (default: en)
  --compose-ports=<list|none>    Compose ports (generic: semantic; engineering: part,requirement,artifact; or custom/none)
  --allowed-origins=<url1,url2>  Explicit browser Origin allowlist (e.g. https://app.example.com,http://localhost:*; loopback allowed on 127.0.0.1)
  --allowed-hosts=<h1,h2>        Explicit Host header allowlist for unauthenticated non-loopback binds (e.g. mcp.lan,192.168.1.20)
  --cors-origins=<url1,url2>     Deprecated alias for --allowed-origins (wildcard "*" is rejected)
  --snippets / --no-snippets     Expose Level-2 Code Mode snippets (default: true)
  --auth=<none|bearer|oidc>      HTTP authentication preset (default: none)
  --theme=<light|dark|auto>      Initial widget theme before host handshake (default: light)
  --concurrency=<n>              Max concurrent tool calls (default: 10)
  --rate-limit                   Enable default HTTP IP rate limiting (60 req/min)
  --docker                       Generate a hardened non-root Dockerfile
  --npm                          Generate scripts/build-npm.ts (@deno/dnt)
  --description=<text>           Short package description
  --out=<dir>                    Target directory (default: ./<project-name>)
  --force                        Allow writing into a non-empty directory
  --help, -h                     Show this help message
`;

function question(rl: ReadlineInterface, promptText: string): Promise<string> {
  return new Promise((resolveAnswer) => rl.question(promptText, resolveAnswer));
}

async function ask(rl: ReadlineInterface, promptLabel: string, fallback: string): Promise<string> {
  const answer = await question(rl, `${promptLabel} [${fallback}]: `);
  return answer.trim().length > 0 ? answer.trim() : fallback;
}

async function askBool(
  rl: ReadlineInterface,
  promptLabel: string,
  fallback: boolean,
): Promise<boolean> {
  const answer = await question(rl, `${promptLabel} [${fallback ? "Y/n" : "y/N"}]: `);
  if (!answer.trim()) return fallback;
  return /^y(es)?|o(ui)?|1|true$/i.test(answer.trim());
}

async function promptInteractiveOptions(): Promise<ScaffoldOptions> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("@mcpview/create — Interactive MCP App Scaffolder\n");
    const presetRaw = (await ask(rl, "Preset (generic | engineering)", "generic")).toLowerCase();
    const preset: ScaffoldPreset = presetRaw === "engineering" ? "engineering" : "generic";
    const isEngineering = preset === "engineering";

    const name = await ask(
      rl,
      isEngineering ? "Project name (e.g. acoustics)" : "Project name (e.g. erpnext, billing)",
      isEngineering ? "my-solver" : "my-app",
    );
    const scope = await ask(rl, "Package scope", "@casys");
    const port = Number(await ask(rl, "Default HTTP loopback port", "3041"));
    const views = (await ask(rl, "Widget views (comma-separated)", "overview,metrics"))
      .split(",").map((s) => s.trim()).filter(Boolean);
    const locales = (await ask(rl, "UI locales (e.g. en or en,fr)", "en,fr"))
      .split(",").map((s) => s.trim()).filter(Boolean);
    const defaultPorts = isEngineering ? "part,requirement,artifact" : "semantic";
    const composePortsRaw = await ask(
      rl,
      isEngineering
        ? "Compose event ports (part,requirement,artifact, custom, or none)"
        : "Compose event ports (semantic, custom kebab/camel names, or none)",
      defaultPorts,
    );
    const composePorts = composePortsRaw.toLowerCase() === "none"
      ? []
      : (composePortsRaw.split(",").map((s) => s.trim()).filter(Boolean) as ComposePortKind[]);
    const originsRaw = await ask(
      rl,
      "Allowed browser origins (comma-separated, e.g. https://app.example.com; empty = loopback defaults)",
      "",
    );
    const allowedOrigins = originsRaw
      ? originsRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const hostsRaw = await ask(
      rl,
      "Allowed Host headers (comma-separated, e.g. mcp.lan; empty = loopback + bind defaults)",
      "",
    );
    const allowedHosts = hostsRaw ? hostsRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const snippets = await askBool(rl, "Include Level-2 Code Mode snippets?", true);
    const auth = (await ask(rl, "HTTP auth preset (none | bearer | oidc)", "none")) as AuthMode;
    const theme =
      (await ask(rl, "Default widget theme (light | dark | auto)", "light")) as ThemeMode;
    const concurrency = Number(await ask(rl, "Max concurrent tool calls", "10"));
    const rateLimit = await askBool(rl, "Enable HTTP IP rate limiting?", false);
    const docker = await askBool(rl, "Generate hardened Dockerfile?", false);
    const npm = await askBool(rl, "Generate npm build script (@deno/dnt)?", false);
    const out = await ask(
      rl,
      "Output directory",
      `./${name.startsWith("mcp-") ? name : `mcp-${name}`}`,
    );

    return {
      name,
      preset,
      scope,
      port,
      views,
      locales,
      composePorts,
      allowedOrigins,
      allowedHosts,
      snippets,
      auth,
      theme,
      concurrency,
      rateLimit,
      docker,
      npm,
      targetDir: out,
    };
  } finally {
    rl.close();
  }
}

/** Run the `@mcpview/create` CLI for the given argument vector. */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return;
  }

  let options: ScaffoldOptions;
  if (argv.length === 0) {
    if (!process.stdin.isTTY) {
      console.log(HELP);
      return;
    }
    options = await promptInteractiveOptions();
  } else {
    options = parseScaffoldArgs(argv);
  }

  const result = await scaffoldMcpApp(options);
  console.log(
    `\nScaffolded ${result.packageName} (${result.files.length} files) at ${result.targetDir}`,
  );
  console.log(
    `  preset=${result.preset} · views=${result.views.map((v) => v.key).join(",")} · locales=${
      result.locales.join(",")
    } · auth=${result.auth} · snippets=${result.snippets}`,
  );
  console.log("\nNext steps:");
  console.log(`  cd ${result.targetDir}`);
  console.log("  deno task build:ui");
  console.log("  deno task ci:check");
  console.log(`  deno task serve   # http://127.0.0.1:${result.port}/mcp`);
}

function isDirectEntry(): boolean {
  if ("main" in import.meta && Boolean((import.meta as { main?: boolean }).main)) {
    return true;
  }
  const arg1 = process.argv[1];
  if (!arg1) return false;
  try {
    return realpathSync(arg1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  await runCli();
}
