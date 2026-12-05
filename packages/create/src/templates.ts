import type { AuthMode, ComposePortKind, ScaffoldPreset, ThemeMode, ViewSpec } from "./scaffold.ts";

export interface TemplateContext {
  readonly projectName: string;
  readonly packageName: string;
  readonly shortSlug: string;
  readonly displayName: string;
  readonly description: string;
  readonly preset: ScaffoldPreset;
  readonly port: number;
  readonly views: readonly ViewSpec[];
  readonly locales: readonly string[];
  readonly composePorts: readonly ComposePortKind[];
  readonly allowedOrigins: readonly string[];
  readonly allowedHosts: readonly string[];
  readonly snippets: boolean;
  readonly auth: AuthMode;
  readonly theme: ThemeMode;
  readonly concurrency: number;
  readonly rateLimit: boolean;
  readonly docker: boolean;
  readonly npm: boolean;
}

function renderDenoJson(ctx: TemplateContext): string {
  const imports: Record<string, string> = {
    "@mcpview/compose": "jsr:@mcpview/compose@^0.17.0",
    "@mcpview/server": "jsr:@mcpview/server@^0.31.0",
    "@std/assert": "jsr:@std/assert@^1.0.14",
    "@std/path": "jsr:@std/path@^1.1.2",
  };
  if (ctx.npm) {
    imports["@deno/dnt"] = "jsr:@deno/dnt@^0.41";
  }

  const tasks: Record<string, string> = {
    serve:
      `deno run --allow-read --allow-write --allow-env --allow-net=127.0.0.1:${ctx.port} server.ts --port=${ctx.port}`,
    "serve:stdio": "deno run --allow-read --allow-write --allow-env server.ts --stdio",
    "build:ui":
      "deno run --allow-read --allow-write --allow-run --allow-env src/ui/widgets/build.ts",
    "check:ui:bundle":
      "deno run --allow-read --allow-write --allow-run --allow-env src/ui/widgets/check-bundle.ts",
    check: "deno check mod.ts server.ts src/*.ts tests/*.ts",
    lint: "deno lint mod.ts server.ts src tests",
    fmt: "deno fmt --check deno.json mod.ts server.ts src tests README.md",
    test:
      `deno test --allow-read --allow-write --allow-env --allow-net=127.0.0.1:${ctx.port} tests/`,
    "ci:check":
      "deno task fmt && deno task check && deno task lint && deno task test && deno task check:ui:bundle",
  };
  if (ctx.npm) {
    tasks["build:npm"] = "deno run -A scripts/build-npm.ts";
  }

  const doc = {
    name: ctx.packageName,
    version: "0.1.0",
    description: ctx.description,
    license: "MIT",
    exports: {
      ".": "./mod.ts",
      "./server": "./server.ts",
    },
    publish: {
      include: [
        "mod.ts",
        "server.ts",
        "src/**/*.ts",
        "src/ui/dist/**/*.html",
        "README.md",
        "LICENSE",
      ],
      exclude: ["**/*_test.ts", "src/ui/widgets"],
    },
    imports,
    tasks,
    fmt: {
      lineWidth: 100,
      semiColons: true,
      singleQuote: false,
      exclude: ["src/ui/dist"],
    },
    lint: {
      rules: {
        tags: ["recommended"],
      },
    },
    compilerOptions: {
      strict: true,
    },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function renderModTs(ctx: TemplateContext): string {
  const snippetExport = ctx.snippets
    ? `\nexport { SNIPPET_CATALOG, type SnippetDescriptor } from "./src/snippets.ts";`
    : "";
  return `/**
 * ${ctx.packageName} — ${ctx.description}
 *
 * @module
 */
export { createServer, type CreateServerOptions } from "./src/server.ts";
export { registerWidgets, viewerModuleUrl } from "./src/viewer.ts";
export { widgetByKey, WIDGETS, type WidgetSpec } from "./src/widgets.ts";${snippetExport}
`;
}

function renderServerEntryTs(ctx: TemplateContext): string {
  const rateLimitLine = ctx.rateLimit
    ? `\n      ipRateLimit: { maxRequests: 60, windowMs: 60_000 },`
    : "";
  const authNote = ctx.auth === "bearer"
    ? `\n  const bearerToken = Deno.env.get("MCP_BEARER_TOKEN")?.trim();`
    : "";
  const authPass = ctx.auth === "bearer" ? `{ bearerToken }` : "";
  const requireAuthLine = ctx.auth === "bearer" ? `\n      requireAuth: true,` : "";
  const defaultOriginsLiteral = ctx.allowedOrigins.length === 0
    ? "[]"
    : `[\n${ctx.allowedOrigins.map((o) => `  ${JSON.stringify(o)},`).join("\n")}\n]`;
  const defaultHostsLiteral = ctx.allowedHosts.length === 0
    ? "[]"
    : `[\n${ctx.allowedHosts.map((h) => `  ${JSON.stringify(h)},`).join("\n")}\n]`;

  return `import { createServer } from "./src/server.ts";

const DEFAULT_ALLOWED_ORIGINS: readonly string[] = ${defaultOriginsLiteral};
const DEFAULT_ALLOWED_HOSTS: readonly string[] = ${defaultHostsLiteral};

function parseCsvEnv(raw: string | undefined, fallback: readonly string[]): string[] {
  if (raw === undefined) return [...fallback];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry !== "*");
}

function resolveAllowedOrigins(): string[] {
  const raw = Deno.env.get("MCP_ALLOWED_ORIGINS") ?? Deno.env.get("MCP_CORS_ORIGINS");
  return parseCsvEnv(raw, DEFAULT_ALLOWED_ORIGINS);
}

function resolveAllowedHosts(): string[] {
  return parseCsvEnv(Deno.env.get("MCP_ALLOWED_HOSTS"), DEFAULT_ALLOWED_HOSTS);
}

if (import.meta.main) {
  const args = Deno.args;
  const stdio = args.includes("--stdio");
  const portArg = args.find((a) => a.startsWith("--port="));
  const port = portArg ? Number(portArg.slice("--port=".length)) : ${ctx.port};
  const hostnameArg = args.find((a) => a.startsWith("--hostname="));
  const hostname = hostnameArg ? hostnameArg.slice("--hostname=".length) : "127.0.0.1";${authNote}
  const allowedOrigins = resolveAllowedOrigins();
  const allowedHosts = resolveAllowedHosts();

  const app = createServer(${authPass});
  if (stdio) {
    await app.start();
  } else {
    // Omitting empty allowlists preserves @mcpview/server 0.31+ safe loopback defaults:
    // - Origin: loopback origins allowed on loopback bind, unknown origins get 403 ORIGIN_NOT_ALLOWED.
    // - Host: localhost/127.0.0.1/[::1] + bound hostname allowed when unauthenticated, else 403 HOST_NOT_ALLOWED.
    await app.startHttp({
      port,
      hostname,
      ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      ...(allowedHosts.length > 0 ? { allowedHosts } : {}),${requireAuthLine}${rateLimitLine}
      onListen: ({ hostname: boundHost, port: boundPort }) => {
        console.error(\`[${ctx.projectName}] listening on http://\${boundHost}:\${boundPort}/mcp\`);
      },
    });
  }
}
`;
}

function portToEmitEvent(port: string): string {
  return port === "semantic" ? "semantic.selection.changed" : `${port}.selected`;
}

function portToAcceptAction(port: string): string {
  return port === "semantic" ? "semantic.selection.apply" : `${port}.focus`;
}

function renderSrcSnippetsTs(ctx: TemplateContext): string {
  const emits = ctx.composePorts.map((p) => `"${portToEmitEvent(p)}"`).join(", ");
  const accepts = ctx.composePorts.map((p) => `"${portToAcceptAction(p)}"`).join(", ");
  return `/** Metadata for one Level-2 \`@mcpview/compose\` Code Mode snippet. */
export interface SnippetDescriptor {
  readonly name: string;
  readonly description: string;
  readonly events: {
    readonly emits: readonly string[];
    readonly accepts: readonly string[];
  };
}

/** Approved Level-2 snippets exposed by \`${ctx.projectName}\`. */
export const SNIPPET_CATALOG: readonly SnippetDescriptor[] = Object.freeze([
  {
    name: "analyze_sample",
    description: "Run a starter ${ctx.displayName} evaluation with compose event ports.",
    events: {
      emits: [${emits}],
      accepts: [${accepts}],
    },
  },
]);
`;
}

function renderSrcServerTs(ctx: TemplateContext): string {
  const primaryView = ctx.views[0];
  const snippetImport = ctx.snippets ? `import { SNIPPET_CATALOG } from "./snippets.ts";\n` : "";
  const bearerField = ctx.auth === "bearer"
    ? `\n  /** Optional bearer token expected in \`Authorization: Bearer <token>\`. */\n  readonly bearerToken?: string;`
    : "";
  const snippetTools = ctx.snippets
    ? `
  app.registerTool(
    {
      name: "list_snippets",
      description: "List Level-2 @mcpview/compose snippets and declared event ports.",
      inputSchema: { type: "object", properties: {} },
    },
    () => ({
      content: [{ type: "text" as const, text: JSON.stringify({ snippets: SNIPPET_CATALOG }) }],
      structuredContent: { snippets: SNIPPET_CATALOG },
    }),
  );
`
    : "";

  const isEngineering = ctx.preset === "engineering";
  const subjectKey = isEngineering ? "partName" : "itemName";
  const subjectDescription = isEngineering
    ? "Target component or assembly identifier."
    : "Target record, entity, or item identifier.";
  const subjectDefault = isEngineering ? "PrimaryAssembly" : "PrimaryItem";
  const checkId = isEngineering ? "req-primary-margin" : "item-primary-check";
  const checkLabel = isEngineering ? "Primary acceptance bound" : "Primary threshold check";

  const serverImports = ctx.auth === "bearer"
    ? `import { createStaticTokenAuthProvider, McpApp } from "@mcpview/server";`
    : `import { McpApp } from "@mcpview/server";`;
  const authOptionBlock = ctx.auth === "bearer"
    ? `\n    ...(options.bearerToken\n      ? {\n        auth: {\n          provider: createStaticTokenAuthProvider([options.bearerToken], {\n            resource: "https://${ctx.projectName}.example.com/mcp",\n          }),\n        },\n      }\n      : {}),`
    : "";

  return `${serverImports}
${snippetImport}import { registerWidgets } from "./viewer.ts";

/** Options for {@linkcode createServer}. */
export interface CreateServerOptions {
  readonly name?: string;
  readonly version?: string;
  readonly maxConcurrent?: number;${bearerField}
}

/** Create the configured \`@mcpview/server\` instance with registered tools and widgets. */
export function createServer(options: CreateServerOptions = {}): McpApp {
  const app = new McpApp({
    name: options.name ?? "${ctx.projectName}",
    version: options.version ?? "0.1.0",
    maxConcurrent: options.maxConcurrent ?? ${ctx.concurrency},
    backpressureStrategy: "queue",${authOptionBlock}
  });

  registerWidgets(app);
${snippetTools}
  app.registerTool(
    {
      name: "analyze_sample",
      description: "Run a starter ${ctx.displayName} evaluation and render its @mcpview widget.",
      inputSchema: {
        type: "object",
        properties: {
          ${subjectKey}: {
            type: "string",
            description: "${subjectDescription}",
          },
          limit: {
            type: "number",
            description: "Upper acceptance threshold.",
          },
        },
      },
      _meta: {
        ui: {
          resourceUri: "ui://${ctx.projectName}/${primaryView.key}",
        },
      },
    },
    (args) => {
      const ${subjectKey} = typeof args.${subjectKey} === "string" && args.${subjectKey}.trim()
        ? args.${subjectKey}.trim()
        : "${subjectDefault}";
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
        ? args.limit
        : 100;
      const observed = Math.round(limit * 0.72 * 100) / 100;
      const status = observed <= limit ? "pass" : "fail";

      const payload = {
        kind: "${ctx.shortSlug}-result",
        ${subjectKey},
        status,
        summary: {
          observed,
          limit,
          marginPct: Math.round(((limit - observed) / limit) * 1000) / 10,
        },
        checks: [
          {
            id: "${checkId}",
            label: "${checkLabel}",
            ${subjectKey},
            observed,
            limit,
            status,
          },
        ],
      };

      return {
        content: [
          {
            type: "text" as const,
            text: \`${ctx.displayName}: \${${subjectKey}} observed=\${observed} vs limit=\${limit} (\${status})\`,
          },
        ],
        structuredContent: payload,
      };
    },
  );

  return app;
}
`;
}

function renderWidgetsTs(ctx: TemplateContext): string {
  const items = ctx.views
    .map((v) => `  { key: "${v.key}", title: "${v.title}" },`)
    .join("\n");
  return `/** Metadata for one bundled MCP App widget view. */
export interface WidgetSpec {
  readonly key: string;
  readonly title: string;
}

/** Canonical list of widget views shipped by \`${ctx.projectName}\`. */
export const WIDGETS: readonly WidgetSpec[] = Object.freeze([
${items}
]);

/** Look up a widget specification by its key. */
export function widgetByKey(key: string): WidgetSpec | undefined {
  return WIDGETS.find((w) => w.key === key);
}
`;
}

function renderViewerTs(ctx: TemplateContext): string {
  return `import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { McpApp, RegisterViewersSummary } from "@mcpview/server";
import { widgetByKey, WIDGETS } from "./widgets.ts";

const DENO_RELATIVE = \`./ui/dist/\${WIDGETS[0].key}/index.html\`;

function isRemote(path: string): boolean {
  return path.startsWith("https://") || path.startsWith("http://");
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Resolve the base URL from which \`registerViewers\` locates \`src/ui/dist/<view>/index.html\`. */
export function viewerModuleUrl(moduleUrl: string = import.meta.url): string {
  const denoLayout = isRemote(moduleUrl) ||
    isFile(fileURLToPath(new URL(DENO_RELATIVE, moduleUrl)));
  return denoLayout ? new URL("../server.ts", moduleUrl).href : moduleUrl;
}

/** Register all bundled \`ui://${ctx.projectName}/*\` widgets on an \`McpApp\`. */
export function registerWidgets(
  app: McpApp,
  moduleUrl: string = viewerModuleUrl(),
): RegisterViewersSummary {
  return app.registerViewers({
    prefix: "${ctx.projectName}",
    viewers: WIDGETS.map((w) => w.key),
    moduleUrl,
    exists: (path) => isRemote(path) || isFile(path),
    readFile: async (path) => {
      if (!isRemote(path)) return await readFile(path, "utf8");
      const res = await fetch(path);
      if (!res.ok) {
        throw new Error(\`Unable to fetch ${ctx.displayName} widget from \${path}: HTTP \${res.status}.\`);
      }
      return await res.text();
    },
    humanName: (name) => \`${ctx.displayName} \${widgetByKey(name)?.title.toLowerCase() ?? name}\`,
  });
}
`;
}

function renderWidgetIndexHtml(ctx: TemplateContext): string {
  const themeAttr = ctx.theme === "auto" ? "" : ` data-theme="${ctx.theme}"`;
  return `<!doctype html>
<html lang="${ctx.locales[0]}"${themeAttr}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>/* TITLE_PLACEHOLDER */</title>
    <style>
    /* STYLES_PLACEHOLDER */
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module">
    /* BUNDLE_PLACEHOLDER */
    </script>
  </body>
</html>
`;
}

function renderWidgetBuildTs(ctx: TemplateContext): string {
  return `import { dirname, fromFileUrl, join } from "@std/path";
import { WIDGETS, type WidgetSpec } from "../../widgets.ts";

const here = dirname(fromFileUrl(import.meta.url));
const DIST = join(here, "..", "dist");

export function versionedWidgetPath(w: WidgetSpec): string {
  return join(DIST, w.key, "index.html");
}

export async function buildWidget(w: WidgetSpec, output: string): Promise<void> {
  const tmp = await Deno.makeTempDir({ prefix: \`${ctx.projectName}-\${w.key}-\` });
  const bundlePath = join(tmp, "widget.js");
  try {
    const res = await new Deno.Command(Deno.execPath(), {
      args: [
        "bundle",
        "--platform=browser",
        "--minify",
        join(here, "src", "entries", \`\${w.key}.ts\`),
        "--output",
        bundlePath,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (!res.success) throw new Error(new TextDecoder().decode(res.stderr));
    const template = await Deno.readTextFile(join(here, "index.html"));
    const css = await Deno.readTextFile(join(here, "src", "styles.css"));
    const js = await Deno.readTextFile(bundlePath);
    const html = template
      .replace("/* TITLE_PLACEHOLDER */", () => \`${ctx.displayName} — \${w.title}\`)
      .replace("/* STYLES_PLACEHOLDER */", () => css)
      .replace("/* BUNDLE_PLACEHOLDER */", () => js.replaceAll("</script", "<\\\\/script"));
    await Deno.mkdir(dirname(output), { recursive: true });
    await Deno.writeTextFile(output, html);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
  console.log(\`[${ctx.projectName} widget] wrote \${output}\`);
}

export async function buildWidgets(outputRoot = DIST): Promise<void> {
  for (const w of WIDGETS) {
    await buildWidget(w, join(outputRoot, w.key, "index.html"));
  }
}

if (import.meta.main) {
  await buildWidgets();
}
`;
}

function renderCheckBundleTs(ctx: TemplateContext): string {
  return `import { join } from "@std/path";
import { WIDGETS } from "../../widgets.ts";
import { buildWidget, versionedWidgetPath } from "./build.ts";

if (import.meta.main) {
  const tmp = await Deno.makeTempDir({ prefix: "${ctx.projectName}-check-" });
  try {
    for (const w of WIDGETS) {
      const builtPath = join(tmp, \`\${w.key}.html\`);
      await buildWidget(w, builtPath);
      const expected = await Deno.readTextFile(builtPath);
      const current = await Deno.readTextFile(versionedWidgetPath(w));
      if (expected !== current) {
        console.error(
          \`[${ctx.projectName}] stale widget bundle for \${w.key}. Run "deno task build:ui".\`,
        );
        Deno.exit(1);
      }
    }
    console.log(\`[${ctx.projectName}] all \${WIDGETS.length} widget bundle(s) are up to date.\`);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
}
`;
}

function renderI18nTs(ctx: TemplateContext): string {
  const hasFr = ctx.locales.some((l) => l.toLowerCase().startsWith("fr"));
  return `/** Lightweight widget i18n helper driven by hostContext.locale. */
export const SUPPORTED_LOCALES = [${ctx.locales.map((l) => `"${l}"`).join(", ")}] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export interface WidgetStrings {
  readonly waiting: string;
  readonly observed: string;
  readonly limit: string;
  readonly focused: string;
  readonly clear: string;
}

const EN_STRINGS: WidgetStrings = {
  waiting: "Waiting for tool result from ${ctx.projectName}…",
  observed: "observed",
  limit: "limit",
  focused: "Focused",
  clear: "Clear",
};
${
    hasFr
      ? `
const FR_STRINGS: WidgetStrings = {
  waiting: "En attente du résultat de ${ctx.projectName}…",
  observed: "observé",
  limit: "limite",
  focused: "Focus actif",
  clear: "Effacer",
};
`
      : ""
  }
export function resolveLocale(raw?: string): SupportedLocale {
  const tag = (raw ?? "${ctx.locales[0]}").toLowerCase();
  for (const loc of SUPPORTED_LOCALES) {
    if (tag === loc.toLowerCase() || tag.startsWith(loc.toLowerCase().split("-")[0])) {
      return loc;
    }
  }
  return SUPPORTED_LOCALES[0];
}

export function getStrings(locale: string): WidgetStrings {
${
    hasFr
      ? `  if (locale.toLowerCase().startsWith("fr")) return FR_STRINGS;\n`
      : ""
  }  return EN_STRINGS;
}

export function formatNumber(value: number | undefined, locale: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(value);
  } catch {
    return String(value);
  }
}
`;
}

function renderMcpAppClientTs(ctx: TemplateContext): string {
  const hasI18n = ctx.locales.length > 1;
  const i18nImport = hasI18n ? `import { getStrings, resolveLocale } from "./i18n.ts";\n` : "";
  const allowedPortsList = ctx.composePorts.map((p) => `"${p}"`).join(", ");

  return `${i18nImport}/**
 * Minimal, generic MCP App + @mcpview/compose iframe client.
 *
 * Handles:
 * - JSON-RPC \`ui/initialize\` handshake and \`ui/notifications/tool-result\`
 * - Light/dark host theme + locale synchronization (\`hostContext\`)
 * - Outgoing \`ui/compose/event\` & incoming focus highlights (${
    ctx.composePorts.join(", ") || "disabled"
  })
 */

export const SEMANTIC_SELECTION_SCHEMA = "io.casys.semantic-selection/1.0" as const;
export const SEMANTIC_SELECTION_CHANGED_EVENT = "semantic.selection.changed" as const;
export const SEMANTIC_SELECTION_APPLY_ACTION = "semantic.selection.apply" as const;

export type FocusKind = string;

export interface ComposedSemanticRef {
  readonly domain: string;
  readonly kind: string;
  readonly id: string;
  readonly basisFingerprint?: string;
}

export type SemanticSelectionMode = "replace" | "add" | "remove" | "clear";

const ENABLED_PORTS = new Set<string>([${allowedPortsList}]);

export interface ComposeFocusState {
  readonly kind: FocusKind;
  readonly id: string;
  readonly domain?: string;
}

export interface WidgetContext<TData = Record<string, unknown>> {
  readonly data: TData | null;
  readonly locale: string;
  readonly focus: ComposeFocusState | null;
  emitComposeEvent(event: string, data: Record<string, unknown>): void;
  emitSemanticSelection(
    references: readonly ComposedSemanticRef[],
    mode?: SemanticSelectionMode,
  ): void;
  clearFocus(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type FocusUpdate =
  | { readonly clear: true }
  | { readonly focus: ComposeFocusState }
  | null;

function extractFocusUpdate(action: string, data: Record<string, unknown>): FocusUpdate {
  if (action === SEMANTIC_SELECTION_APPLY_ACTION && ENABLED_PORTS.has("semantic")) {
    const mode = typeof data.mode === "string" ? data.mode : "replace";
    const refs = Array.isArray(data.references) ? data.references : [];
    if (mode === "clear" || mode === "remove" || refs.length === 0) {
      return { clear: true };
    }
    for (const rawRef of refs) {
      if (!isRecord(rawRef)) continue;
      const id = String(rawRef.id ?? "").trim();
      if (!id) continue;
      const kind = typeof rawRef.kind === "string" && rawRef.kind.trim()
        ? rawRef.kind.trim()
        : "semantic";
      const domain = typeof rawRef.domain === "string" && rawRef.domain.trim()
        ? rawRef.domain.trim()
        : undefined;
      return { focus: { kind, id, domain } };
    }
    return null;
  }

  if (!action.endsWith(".focus")) return null;
  const port = action.slice(0, -".focus".length);
  if (!ENABLED_PORTS.has(port)) return null;

  if (port === "part") {
    const id = String(data.partName ?? data.id ?? data.name ?? "").trim();
    return id ? { focus: { kind: "part", id } } : null;
  }
  if (port === "requirement") {
    const id = String(data.requirementId ?? data.id ?? data.name ?? "").trim();
    return id ? { focus: { kind: "requirement", id } } : null;
  }
  if (port === "artifact") {
    const id = String(data.sha256 ?? data.artifactId ?? data.id ?? "").trim();
    return id ? { focus: { kind: "artifact", id } } : null;
  }

  const id = String(data[\`\${port}Id\`] ?? data.id ?? data.name ?? data.value ?? "").trim();
  return id ? { focus: { kind: port, id } } : null;
}

/** Case-insensitive substring match against the active compose focus target. */
export function matchesFocus(
  focus: ComposeFocusState | null,
  ...candidates: readonly (string | undefined)[]
): boolean {
  if (!focus) return false;
  const needle = focus.id.toLowerCase();
  return candidates.some((c) => typeof c === "string" && c.toLowerCase().includes(needle));
}

/** Render a compact dismissible focus bar when an incoming compose event is active. */
export function renderFocusBar(
  focus: ComposeFocusState | null,
  onClear: () => void,
  locale = "${ctx.locales[0]}",
): HTMLElement | null {
  if (!focus) return null;
  ${
    hasI18n
      ? "const s = getStrings(locale);"
      : 'const s = { focused: "Focused", clear: "Clear" };\n  void locale;'
  }
  const bar = document.createElement("div");
  bar.className = "mv-focus-bar";
  bar.setAttribute("role", "status");

  const label = document.createElement("span");
  const scope = focus.domain ? \`\${focus.domain}/\${focus.kind}\` : focus.kind;
  label.textContent = \`\${s.focused} (\${scope}): \${focus.id}\`;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mv-focus-clear";
  btn.textContent = s.clear;
  btn.addEventListener("click", onClear);

  bar.append(label, btn);
  return bar;
}

/** Mount a widget renderer connected to the host MCP App + Compose event bus. */
export function mountWidget<TData = Record<string, unknown>>(
  render: (root: HTMLElement, ctx: WidgetContext<TData>) => void,
): void {
  const root = document.getElementById("app") ?? document.body;
  let currentData: TData | null = null;
  let currentFocus: ComposeFocusState | null = null;
  let currentLocale = "${ctx.locales[0]}";

  const post = (message: Record<string, unknown>) => {
    if (globalThis.parent && globalThis.parent !== globalThis) {
      globalThis.parent.postMessage(message, "*");
    }
  };

  const emitComposeEvent = (event: string, data: Record<string, unknown>) => {
    const kind = event.split(".")[0];
    if (!ENABLED_PORTS.has(kind)) return;
    post({
      jsonrpc: "2.0",
      method: "ui/compose/event",
      params: { event, data },
    });
  };

  const emitSemanticSelection = (
    references: readonly ComposedSemanticRef[],
    mode: SemanticSelectionMode = "replace",
  ) => {
    emitComposeEvent(SEMANTIC_SELECTION_CHANGED_EVENT, {
      schema: SEMANTIC_SELECTION_SCHEMA,
      mode,
      references,
    });
  };

  const redraw = () => {
    render(root, {
      data: currentData,
      locale: currentLocale,
      focus: currentFocus,
      emitComposeEvent,
      emitSemanticSelection,
      clearFocus: () => {
        currentFocus = null;
        redraw();
      },
    });
  };

  globalThis.addEventListener("message", (ev: MessageEvent) => {
    const msg = ev.data;
    if (!isRecord(msg)) return;

    if (msg.method === "ui/notifications/host-context-changed" && isRecord(msg.params)) {
      const theme = msg.params.theme;
      if (theme === "light" || theme === "dark") {
        document.documentElement.dataset.theme = theme;
      }
      if (typeof msg.params.locale === "string" && msg.params.locale.trim()) {
        currentLocale = ${
    hasI18n ? "resolveLocale(msg.params.locale)" : "msg.params.locale.trim()"
  };
        document.documentElement.lang = currentLocale;
        redraw();
      }
      return;
    }

    if (msg.method === "ui/notifications/tool-result" && isRecord(msg.params)) {
      const sc = isRecord(msg.params.structuredContent) ? msg.params.structuredContent : msg.params;
      currentData = (isRecord(sc.value) ? sc.value : sc) as TData;
      redraw();
      return;
    }

    if (msg.method === "ui/compose/event" && isRecord(msg.params)) {
      const action = String(msg.params.action ?? "");
      const data = isRecord(msg.params.data) ? msg.params.data : {};
      const next = extractFocusUpdate(action, data);
      if (next) {
        currentFocus = "clear" in next ? null : next.focus;
        redraw();
      }
    }
  });

  post({
    jsonrpc: "2.0",
    id: 1,
    method: "ui/initialize",
    params: {
      appInfo: { name: document.title || "mcpview-widget", version: "0.1.0" },
      protocolVersion: "2026-07-28",
    },
  });

  redraw();
}
`;
}

function renderStylesCss(): string {
  return `:root,
:root[data-theme="light"] {
  --mv-bg: #ffffff;
  --mv-surface: #f8f9fb;
  --mv-border: #e2e6ee;
  --mv-ink: #0f131a;
  --mv-muted: #556070;
  --mv-accent: #1d4ed8;
  --mv-accent-soft: #eff6ff;
  --mv-ok: #047857;
  --mv-ok-soft: #ecfdf5;
  --mv-fail: #b91c1c;
  --mv-fail-soft: #fef2f2;
  color-scheme: light;
}

:root[data-theme="dark"] {
  --mv-bg: #0f131a;
  --mv-surface: #161c26;
  --mv-border: #2a3342;
  --mv-ink: #f1f5f9;
  --mv-muted: #94a3b8;
  --mv-accent: #60a5fa;
  --mv-accent-soft: #172554;
  --mv-ok: #34d399;
  --mv-ok-soft: #064e3b;
  --mv-fail: #f87171;
  --mv-fail-soft: #450a0a;
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 14px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  background: var(--mv-bg);
  color: var(--mv-ink);
}

.mv-shell {
  display: grid;
  gap: 12px;
}

.mv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mv-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.mv-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--mv-border);
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  background: var(--mv-surface);
  color: var(--mv-ink);
}

.mv-pill--pass {
  border-color: var(--mv-ok);
  background: var(--mv-ok-soft);
  color: var(--mv-ok);
}

.mv-pill--fail {
  border-color: var(--mv-fail);
  background: var(--mv-fail-soft);
  color: var(--mv-fail);
}

.mv-focus-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 5px;
  border: 1px solid var(--mv-accent);
  background: var(--mv-accent-soft);
  color: var(--mv-ink);
  font-size: 12px;
}

.mv-focus-clear {
  border: 1px solid var(--mv-border);
  background: var(--mv-bg);
  color: var(--mv-ink);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}

.mv-list {
  display: grid;
  gap: 6px;
}

.mv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--mv-border);
  background: var(--mv-surface);
  color: var(--mv-ink);
  cursor: pointer;
}

.mv-row:hover {
  border-color: var(--mv-accent);
}

.mv-row--focused {
  border-color: var(--mv-accent);
  background: var(--mv-accent-soft);
}

.mv-muted {
  color: var(--mv-muted);
  font-size: 12px;
}
`;
}

function renderWidgetEntryTs(ctx: TemplateContext, view: ViewSpec): string {
  const hasI18n = ctx.locales.length > 1;
  const i18nImport = hasI18n ? `import { formatNumber, getStrings } from "../i18n.ts";\n` : "";
  const isEngineering = ctx.preset === "engineering";
  const subjectKey = isEngineering ? "partName" : "itemName";
  const subjectDefault = isEngineering ? "PrimaryAssembly" : "PrimaryItem";
  const usesSemantic = ctx.composePorts.includes("semantic");
  const primaryCustomPort = ctx.composePorts.find((p) => p !== "semantic");
  const secondaryCustomPort = ctx.composePorts.filter((p) => p !== "semantic")[1] ??
    primaryCustomPort;

  const primaryClickBody = isEngineering && ctx.composePorts.includes("part")
    ? `ctx.emitComposeEvent("part.selected", { partName: ${subjectKey} });`
    : usesSemantic
    ? `ctx.emitSemanticSelection([{ domain: "${ctx.shortSlug}", kind: "item", id: ${subjectKey} }], "replace");`
    : primaryCustomPort
    ? `ctx.emitComposeEvent("${primaryCustomPort}.selected", { id: ${subjectKey}, "${primaryCustomPort}Id": ${subjectKey} });`
    : `void ${subjectKey};`;

  const checkClickBody = isEngineering && ctx.composePorts.includes("requirement")
    ? `ctx.emitComposeEvent("requirement.selected", {
        requirementId: check.id,
        partName: check.partName ?? ${subjectKey},
      });`
    : usesSemantic
    ? `ctx.emitSemanticSelection([{ domain: "${ctx.shortSlug}", kind: "check", id: check.id }], "replace");`
    : secondaryCustomPort
    ? `ctx.emitComposeEvent("${secondaryCustomPort}.selected", {
        id: check.id,
        "${secondaryCustomPort}Id": check.id,
      });`
    : `void check;`;

  return `${i18nImport}import { matchesFocus, mountWidget, renderFocusBar } from "../mcp-app-client.ts";

interface CheckRow {
  readonly id: string;
  readonly label: string;
  readonly ${subjectKey}?: string;
  readonly observed?: number;
  readonly limit?: number;
  readonly status?: string;
}

interface SamplePayload {
  readonly ${subjectKey}?: string;
  readonly status?: string;
  readonly summary?: {
    readonly observed?: number;
    readonly limit?: number;
    readonly marginPct?: number;
  };
  readonly checks?: readonly CheckRow[];
}

mountWidget<SamplePayload>((root, ctx) => {
  root.replaceChildren();
  ${
    hasI18n
      ? "const s = getStrings(ctx.locale);"
      : `const s = {\n    waiting: "Waiting for tool result from ${ctx.projectName}…",\n    observed: "observed",\n    limit: "limit",\n  };`
  }
  const shell = document.createElement("div");
  shell.className = "mv-shell";

  const focusBar = renderFocusBar(ctx.focus, ctx.clearFocus, ctx.locale);
  if (focusBar) shell.append(focusBar);

  const header = document.createElement("div");
  header.className = "mv-header";

  const title = document.createElement("h1");
  title.className = "mv-title";
  title.textContent = "${ctx.displayName} — ${view.title}";

  const badge = document.createElement("span");
  const status = ctx.data?.status ?? "waiting";
  badge.className = \`mv-pill \${
    status === "pass" ? "mv-pill--pass" : status === "fail" ? "mv-pill--fail" : ""
  }\`;
  badge.textContent = status.toUpperCase();

  header.append(title, badge);
  shell.append(header);

  if (!ctx.data) {
    const empty = document.createElement("p");
    empty.className = "mv-muted";
    empty.textContent = s.waiting;
    shell.append(empty);
    root.append(shell);
    return;
  }

  const list = document.createElement("div");
  list.className = "mv-list";

  const primaryBtn = document.createElement("button");
  primaryBtn.type = "button";
  const ${subjectKey} = ctx.data.${subjectKey} ?? "${subjectDefault}";
  const obsText = ${
    hasI18n
      ? "formatNumber(ctx.data.summary?.observed, ctx.locale)"
      : 'String(ctx.data.summary?.observed ?? "—")'
  };
  const limText = ${
    hasI18n
      ? "formatNumber(ctx.data.summary?.limit, ctx.locale)"
      : 'String(ctx.data.summary?.limit ?? "—")'
  };
  primaryBtn.className = \`mv-row \${matchesFocus(ctx.focus, ${subjectKey}) ? "mv-row--focused" : ""}\`;
  const primaryNameWrap = document.createElement("span");
  const primaryNameStrong = document.createElement("strong");
  primaryNameStrong.textContent = ${subjectKey};
  primaryNameWrap.append(primaryNameStrong);
  const primaryMetrics = document.createElement("span");
  primaryMetrics.className = "mv-muted";
  primaryMetrics.textContent = \`\${s.observed} \${obsText} / \${s.limit} \${limText}\`;
  primaryBtn.append(primaryNameWrap, primaryMetrics);
  primaryBtn.addEventListener("click", () => {
    ${primaryClickBody}
  });
  list.append(primaryBtn);

  for (const check of ctx.data.checks ?? []) {
    const row = document.createElement("button");
    row.type = "button";
    const focused = matchesFocus(ctx.focus, check.id, check.label, check.${subjectKey});
    row.className = \`mv-row \${focused ? "mv-row--focused" : ""}\`;
    const checkLabel = document.createElement("span");
    checkLabel.textContent = check.label;
    const checkPill = document.createElement("span");
    checkPill.className = \`mv-pill \${check.status === "pass" ? "mv-pill--pass" : "mv-pill--fail"}\`;
    checkPill.textContent = check.status ?? "unknown";
    row.append(checkLabel, checkPill);
    row.addEventListener("click", () => {
      ${checkClickBody}
    });
    list.append(row);
  }

  shell.append(list);
  root.append(shell);
});
`;
}

function renderViewerTestTs(ctx: TemplateContext): string {
  return `import { assertEquals } from "@std/assert";
import { createServer, WIDGETS } from "../mod.ts";

Deno.test("${ctx.projectName} registers all declared widgets and starter tool", () => {
  const app = createServer();
  assertEquals(WIDGETS.length, ${ctx.views.length});
  assertEquals(typeof app.start, "function");
  assertEquals(typeof app.startHttp, "function");
});
`;
}

function renderOidcConfigYaml(ctx: TemplateContext): string {
  return `# @mcpview/server OIDC configuration for ${ctx.projectName}
auth:
  provider: oidc
  audience: "https://${ctx.projectName}.example.com/mcp"
  issuer: "https://YOUR_ISSUER_DOMAIN/"
  scopesSupported:
    - "read"
    - "execute"
`;
}

function renderDockerfile(ctx: TemplateContext): string {
  return `FROM denoland/deno:2.2.8

WORKDIR /app
COPY deno.json mod.ts server.ts ./
COPY src ./src

RUN deno cache server.ts

USER deno
EXPOSE ${ctx.port}

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \\
  CMD deno eval "const r = await fetch('http://127.0.0.1:${ctx.port}/health'); if (!r.ok) Deno.exit(1);"

ENTRYPOINT ["deno", "run", "--allow-read", "--allow-env", "--allow-net=0.0.0.0:${ctx.port}", "server.ts", "--hostname=0.0.0.0", "--port=${ctx.port}"]
`;
}

function renderBuildNpmTs(ctx: TemplateContext): string {
  return `import { build, emptyDir } from "@deno/dnt";

await emptyDir("./dist-node");

await build({
  entryPoints: ["./mod.ts", { kind: "bin", name: "${ctx.projectName}", path: "./server.ts" }],
  outDir: "./dist-node",
  shims: { deno: true },
  package: {
    name: "${ctx.packageName}",
    version: "0.1.0",
    description: "${ctx.description.replaceAll('"', '\\"')}",
    license: "MIT",
  },
});
`;
}

function wrapMarkdownLine(text: string, width = 100): string {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.join("\n");
}

function renderReadmeMd(ctx: TemplateContext): string {
  const rows = ctx.views
    .map(
      (v) =>
        `  <tr>
    <td align="center">
      <img src="docs/assets/${v.key}.png" alt="${ctx.displayName} ${v.title} viewer" width="100%"><br>
      <sub><b>${v.key}</b> — ${ctx.displayName} ${v.title}</sub>
    </td>
  </tr>`,
    )
    .join("\n");

  return `# ${ctx.packageName}

${wrapMarkdownLine(ctx.description)}

> Built on **[@mcpview/server](https://github.com/mcpview/mcpview)** and compatible with
> **[@mcpview/compose](https://github.com/mcpview/mcpview)** (\`ui/compose/event\` synchronization).

## Screenshots

Interactive widgets rendered inside any MCP host or \`@mcpview/compose\` board (capture daylight PNGs
into \`docs/assets/\`):

<table>
${rows}
</table>

## Quick Start

### STDIO (Claude Desktop, Claude Code, Codex, Antigravity)

\`\`\`sh
deno task serve:stdio
\`\`\`

### Local Streamable HTTP

\`\`\`sh
deno task serve
# Endpoint: http://127.0.0.1:${ctx.port}/mcp
\`\`\`

HTTP requests pass through \`@mcpview/server\`'s \`Host\` and \`Origin\` guard before every route:

- Set \`MCP_ALLOWED_ORIGINS\` (comma-separated, e.g. \`https://app.example.com,http://localhost:*\`) to
  authorize browser origins.
- Set \`MCP_ALLOWED_HOSTS\` (comma-separated, e.g. \`mcp.lan,192.168.1.20\`) when exposing an
  unauthenticated server on a non-loopback address (\`--hostname=0.0.0.0\`).

## Development

\`\`\`sh
deno task build:ui
deno task ci:check
\`\`\`

## License

MIT
`;
}

function renderGitignore(): string {
  return `dist-node/
node_modules/
.DS_Store
`;
}

/** Render all template files as a map of relative path → file contents. */
export function renderScaffoldFiles(ctx: TemplateContext): Record<string, string> {
  const files: Record<string, string> = {
    "deno.json": renderDenoJson(ctx),
    "mod.ts": renderModTs(ctx),
    "server.ts": renderServerEntryTs(ctx),
    "src/server.ts": renderSrcServerTs(ctx),
    "src/widgets.ts": renderWidgetsTs(ctx),
    "src/viewer.ts": renderViewerTs(ctx),
    "src/ui/widgets/index.html": renderWidgetIndexHtml(ctx),
    "src/ui/widgets/build.ts": renderWidgetBuildTs(ctx),
    "src/ui/widgets/check-bundle.ts": renderCheckBundleTs(ctx),
    "src/ui/widgets/src/mcp-app-client.ts": renderMcpAppClientTs(ctx),
    "src/ui/widgets/src/styles.css": renderStylesCss(),
    "tests/viewer_test.ts": renderViewerTestTs(ctx),
    "README.md": renderReadmeMd(ctx),
    ".gitignore": renderGitignore(),
  };

  if (ctx.locales.length > 1) {
    files["src/ui/widgets/src/i18n.ts"] = renderI18nTs(ctx);
  }
  if (ctx.snippets) {
    files["src/snippets.ts"] = renderSrcSnippetsTs(ctx);
  }
  if (ctx.auth === "oidc") {
    files["mcp-server.yaml"] = renderOidcConfigYaml(ctx);
  }
  if (ctx.docker) {
    files["Dockerfile"] = renderDockerfile(ctx);
  }
  if (ctx.npm) {
    files["scripts/build-npm.ts"] = renderBuildNpmTs(ctx);
  }

  for (const view of ctx.views) {
    files[`src/ui/widgets/src/entries/${view.key}.ts`] = renderWidgetEntryTs(ctx, view);
  }

  return files;
}
