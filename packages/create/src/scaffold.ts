import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { renderScaffoldFiles } from "./templates.ts";

/** One generated MCP App widget view specification. */
export interface ViewSpec {
  readonly key: string;
  readonly title: string;
}

/** Supported HTTP authentication presets. */
export type AuthMode = "none" | "bearer" | "oidc";

/** Project scaffolding preset controlling starter domain and compose ports. */
export type ScaffoldPreset = "generic" | "engineering";

/**
 * `@mcpview/compose` event port family name.
 *
 * Built-in presets use `"semantic"` (generic) or `"part" | "requirement" | "artifact"`
 * (engineering), and arbitrary custom kebab-case or camelCase port names are also supported.
 */
export type ComposePortKind = string;

/** Default widget theme mode prior to host `hostContext` handshake. */
export type ThemeMode = "light" | "dark" | "auto";

/** Options controlling `@mcpview/create` project generation. */
export interface ScaffoldOptions {
  /** Base project name (e.g. `my-app` or `mcp-my-solver`). */
  readonly name: string;
  /** Scaffolding preset controlling starter domain and default compose ports (default `"generic"`). */
  readonly preset?: ScaffoldPreset;
  /** JSR/npm scope without trailing slash (default `@casys`). */
  readonly scope?: string;
  /** Default loopback HTTP port (default `3041`). */
  readonly port?: number;
  /** Widget view keys (default `["overview", "metrics"]`). */
  readonly views?: readonly string[];
  /** Supported UI locales (default `["en"]`, e.g. `["en", "fr"]`). */
  readonly locales?: readonly string[];
  /** Expose Level-2 Code Mode `list_snippets` / `run_snippet` wiring (default `true`). */
  readonly snippets?: boolean;
  /**
   * `@mcpview/compose` event port families to wire.
   * Defaults to `["semantic"]` for `"generic"` preset and
   * `["part", "requirement", "artifact"]` for `"engineering"` preset.
   */
  readonly composePorts?: readonly ComposePortKind[];
  /**
   * Explicit browser origins allowed by `@mcpview/server` HTTP guard
   * (`https://app.example.com`, `http://localhost:5173`, `http://localhost:*`).
   * Loopback origins are accepted automatically on a loopback bind; wildcard `"*"` is rejected.
   */
  readonly allowedOrigins?: readonly string[];
  /**
   * Explicit `Host` header allowlist for unauthenticated non-loopback binds
   * (`mcp.lan`, `mcp.example.com:8443`, `[::1]`). Empty omits `allowedHosts` so
   * `@mcpview/server` keeps its loopback + bound-hostname defaults; wildcard `"*"` is rejected.
   */
  readonly allowedHosts?: readonly string[];
  /**
   * @deprecated Use {@linkcode allowedOrigins}. Merged into `allowedOrigins` when provided.
   */
  readonly corsOrigins?: readonly string[];
  /** Authentication preset for HTTP transport (default `"none"`). */
  readonly auth?: AuthMode;
  /** Default widget theme before host handshake (default `"light"`). */
  readonly theme?: ThemeMode;
  /** Max concurrent tool executions (default `10`). */
  readonly concurrency?: number;
  /** Enable default HTTP IP rate-limiting (default `false`). */
  readonly rateLimit?: boolean;
  /** Generate a hardened non-root `Dockerfile` (default `false`). */
  readonly docker?: boolean;
  /** Generate `scripts/build-npm.ts` (`@deno/dnt`) and `build:npm` task (default `false`). */
  readonly npm?: boolean;
  /** Human-readable package description. */
  readonly description?: string;
  /** Output directory path (default `./<normalized-name>`). */
  readonly targetDir?: string;
  /** Allow writing into an existing non-empty directory. */
  readonly force?: boolean;
}

/** Result returned by {@linkcode scaffoldMcpApp}. */
export interface ScaffoldResult {
  readonly projectName: string;
  readonly packageName: string;
  readonly prefix: string;
  readonly preset: ScaffoldPreset;
  readonly port: number;
  readonly targetDir: string;
  readonly views: readonly ViewSpec[];
  readonly locales: readonly string[];
  readonly auth: AuthMode;
  readonly snippets: boolean;
  readonly composePorts: readonly ComposePortKind[];
  readonly allowedOrigins: readonly string[];
  readonly allowedHosts: readonly string[];
  readonly files: readonly string[];
}

const SLUG_RE = /^[a-z][a-z0-9-]{1,62}$/;
const LOCALE_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const PORT_NAME_RE = /^[a-z][a-zA-Z0-9-]{0,62}$/;
const VALID_PRESETS = new Set<ScaffoldPreset>(["generic", "engineering"]);
const VALID_AUTH = new Set<AuthMode>(["none", "bearer", "oidc"]);
const VALID_THEME = new Set<ThemeMode>(["light", "dark", "auto"]);

const PRESET_DEFAULT_PORTS: Record<ScaffoldPreset, readonly ComposePortKind[]> = {
  generic: ["semantic"],
  engineering: ["part", "requirement", "artifact"],
};

/** Normalize a raw project name to a kebab-case `mcp-*` repository name. */
export function normalizeProjectName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^@[^/]+\//, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  if (!cleaned) {
    throw new Error("Project name must contain at least one letter or digit.");
  }
  const normalized = cleaned.startsWith("mcp-") ? cleaned : `mcp-${cleaned}`;
  if (!SLUG_RE.test(normalized)) {
    throw new Error(`Invalid project name "${raw}" (normalized: "${normalized}").`);
  }
  return normalized;
}

function toTitleCase(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function normalizeViews(rawViews?: readonly string[]): readonly ViewSpec[] {
  const list = (rawViews && rawViews.length > 0 ? rawViews : ["overview", "metrics"])
    .map((v) => v.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  const unique = [...new Set(list)];
  if (unique.length === 0) {
    throw new Error("At least one valid view key is required.");
  }
  for (const key of unique) {
    if (!SLUG_RE.test(key)) {
      throw new Error(`Invalid view key "${key}". Use lowercase kebab-case (e.g. "verdict").`);
    }
  }
  return unique.map((key) => ({ key, title: toTitleCase(key) }));
}

function normalizeLocales(rawLocales?: readonly string[]): readonly string[] {
  const list = (rawLocales && rawLocales.length > 0 ? rawLocales : ["en"])
    .map((l) => l.trim())
    .filter(Boolean);
  const unique = [...new Set(list)];
  if (unique.length === 0) return ["en"];
  for (const loc of unique) {
    if (!LOCALE_RE.test(loc)) {
      throw new Error(`Invalid locale "${loc}". Expected BCP-47 like "en", "fr", or "zh-TW".`);
    }
  }
  return unique;
}

function normalizePreset(raw?: string): ScaffoldPreset {
  const preset = (raw ?? "generic").trim().toLowerCase() as ScaffoldPreset;
  if (!VALID_PRESETS.has(preset)) {
    throw new Error(`Invalid --preset "${raw}". Expected generic or engineering.`);
  }
  return preset;
}

function normalizeComposePorts(
  rawPorts: readonly string[] | undefined,
  preset: ScaffoldPreset,
): readonly ComposePortKind[] {
  if (rawPorts === undefined) return [...PRESET_DEFAULT_PORTS[preset]];
  const cleaned = rawPorts.map((p) => p.trim()).filter(Boolean);
  if (cleaned.length === 0) return [];
  if (cleaned.length === 1 && cleaned[0].toLowerCase() === "none") return [];
  const unique = [...new Set(cleaned)];
  for (const p of unique) {
    if (p.toLowerCase() === "none") {
      throw new Error(`"none" cannot be combined with other compose ports.`);
    }
    if (!PORT_NAME_RE.test(p)) {
      throw new Error(
        `Invalid compose port "${p}". Expected a kebab-case or camelCase identifier (e.g. "semantic", "part", "dateRange", "line-item") or "none".`,
      );
    }
  }
  return unique;
}

const HOST_NAME_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const IPV6_HOST_RE = /^\[[0-9a-f:.]+\]$/;
const ORIGIN_RE = /^(https?):\/\/([^/?#@\\]+)$/;

function parseHostEntry(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value || value === "*") return null;
  if (!value.startsWith("[") && (value.match(/:/g)?.length ?? 0) > 1) {
    value = `[${value}]`;
  }
  let hostname: string;
  let portText: string | undefined;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) return null;
    hostname = value.slice(0, end + 1);
    const rest = value.slice(end + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) return null;
      portText = rest.slice(1);
    }
    if (!IPV6_HOST_RE.test(hostname)) return null;
  } else {
    const colon = value.indexOf(":");
    hostname = colon === -1 ? value : value.slice(0, colon);
    portText = colon === -1 ? undefined : value.slice(colon + 1);
    if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
    if (!HOST_NAME_RE.test(hostname)) return null;
  }
  if (portText === undefined) return hostname;
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  if (port < 1 || port > 65535) return null;
  return `${hostname}:${port}`;
}

function normalizeAllowedOrigins(rawOrigins?: readonly string[]): readonly string[] {
  if (!rawOrigins || rawOrigins.length === 0) return [];
  const unique = [...new Set(rawOrigins.map((o) => o.trim()).filter(Boolean))];
  const normalized: string[] = [];
  for (const origin of unique) {
    if (origin === "*") {
      throw new Error(
        `Wildcard "*" is not allowed in --allowed-origins. Pass explicit origins (e.g. https://app.example.com or http://localhost:*) or omit to keep loopback-only defaults.`,
      );
    }
    const match = ORIGIN_RE.exec(origin.toLowerCase());
    if (!match) {
      throw new Error(
        `Invalid allowed origin "${origin}". Expected http(s)://host[:port] or http(s)://host:* (no path or credentials).`,
      );
    }
    const [, scheme, authority] = match;
    const wildcardPort = authority.endsWith(":*");
    const hostPart = wildcardPort ? authority.slice(0, -2) : authority;
    const normalizedHost = parseHostEntry(hostPart);
    if (!normalizedHost || (wildcardPort && normalizedHost.includes(":"))) {
      throw new Error(
        `Invalid allowed origin "${origin}". Expected http(s)://host[:port] or http(s)://host:*.`,
      );
    }
    const formatted = wildcardPort
      ? `${scheme}://${normalizedHost}:*`
      : `${scheme}://${normalizedHost}`;
    if (!normalized.includes(formatted)) {
      normalized.push(formatted);
    }
  }
  return normalized;
}

function normalizeAllowedHosts(rawHosts?: readonly string[]): readonly string[] {
  if (!rawHosts || rawHosts.length === 0) return [];
  const unique = [...new Set(rawHosts.map((h) => h.trim()).filter(Boolean))];
  const normalized: string[] = [];
  for (const host of unique) {
    if (host === "*") {
      throw new Error(
        `Wildcard "*" is not allowed in --allowed-hosts. List each host name clients use (e.g. mcp.lan,192.168.1.20) or omit to keep loopback + bind defaults.`,
      );
    }
    const parsed = parseHostEntry(host);
    if (!parsed) {
      throw new Error(
        `Invalid allowed host "${host}". Expected host[:port] or [::1] (no scheme, no path).`,
      );
    }
    if (!normalized.includes(parsed)) {
      normalized.push(parsed);
    }
  }
  return normalized;
}

function normalizeScope(raw?: string): string {
  const scope = (raw ?? "@casys").trim();
  if (!scope) return "@casys";
  const prefixed = scope.startsWith("@") ? scope : `@${scope}`;
  if (!/^@[a-z][a-z0-9-]{1,40}$/.test(prefixed)) {
    throw new Error(`Invalid scope "${scope}". Expected format like "@casys" or "@mcpview".`);
  }
  return prefixed;
}

const STRING_FLAGS = new Set([
  "preset",
  "scope",
  "port",
  "views",
  "locales",
  "compose-ports",
  "allowed-origins",
  "allowed-hosts",
  "cors-origins",
  "auth",
  "theme",
  "concurrency",
  "description",
  "out",
]);

const BOOLEAN_FLAGS = new Set(["snippets", "rate-limit", "docker", "npm", "force"]);
const NEGATABLE_FLAGS = new Set(["snippets", "rate-limit", "docker", "npm"]);

/** Parse CLI arguments into validated {@linkcode ScaffoldOptions}. */
export function parseScaffoldArgs(argv: readonly string[]): ScaffoldOptions {
  const strings: Record<string, string | undefined> = {
    preset: "generic",
    scope: "@casys",
    port: "3041",
    views: "overview,metrics",
    locales: "en",
    auth: "none",
    theme: "light",
    concurrency: "10",
  };
  const booleans: Record<string, boolean> = {
    snippets: true,
    "rate-limit": false,
    docker: false,
    npm: false,
    force: false,
  };
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const rawKey = eq === -1 ? token.slice(2) : token.slice(2, eq);
    const inlineVal = eq === -1 ? undefined : token.slice(eq + 1);

    if (rawKey.startsWith("no-") && NEGATABLE_FLAGS.has(rawKey.slice(3))) {
      booleans[rawKey.slice(3)] = false;
      continue;
    }
    if (BOOLEAN_FLAGS.has(rawKey)) {
      booleans[rawKey] = inlineVal === undefined ? true : !/^(false|0|no)$/i.test(inlineVal.trim());
      continue;
    }
    if (STRING_FLAGS.has(rawKey)) {
      if (inlineVal !== undefined) {
        strings[rawKey] = inlineVal;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        strings[rawKey] = argv[++i];
      } else {
        strings[rawKey] = "";
      }
      continue;
    }
    throw new Error(`Unknown option "--${rawKey}". Run with --help to see supported options.`);
  }

  const positional = positionals[0];
  if (typeof positional !== "string" || !positional.trim()) {
    throw new Error("Missing required <name> positional argument.");
  }

  const preset = normalizePreset(strings.preset);

  const port = Number(strings.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid --port "${strings.port}". Expected integer between 1024 and 65535.`);
  }

  const concurrency = Number(strings.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1000) {
    throw new Error(
      `Invalid --concurrency "${strings.concurrency}". Expected integer between 1 and 1000.`,
    );
  }

  const auth = String(strings.auth ?? "none").toLowerCase() as AuthMode;
  if (!VALID_AUTH.has(auth)) {
    throw new Error(`Invalid --auth "${strings.auth}". Expected none, bearer, or oidc.`);
  }

  const theme = String(strings.theme ?? "light").toLowerCase() as ThemeMode;
  if (!VALID_THEME.has(theme)) {
    throw new Error(`Invalid --theme "${strings.theme}". Expected light, dark, or auto.`);
  }

  const splitCsv = (val: string | undefined) =>
    String(val ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  const composePorts = normalizeComposePorts(
    strings["compose-ports"] !== undefined ? splitCsv(strings["compose-ports"]) : undefined,
    preset,
  );
  const rawAllowedOrigins = [
    ...(strings["allowed-origins"] !== undefined ? splitCsv(strings["allowed-origins"]) : []),
    ...(strings["cors-origins"] !== undefined ? splitCsv(strings["cors-origins"]) : []),
  ];
  const allowedOrigins = normalizeAllowedOrigins(
    rawAllowedOrigins.length > 0 ? rawAllowedOrigins : undefined,
  );
  const allowedHosts = normalizeAllowedHosts(
    strings["allowed-hosts"] !== undefined ? splitCsv(strings["allowed-hosts"]) : undefined,
  );

  return {
    name: positional,
    preset,
    scope: strings.scope,
    port,
    views: splitCsv(strings.views),
    locales: splitCsv(strings.locales),
    composePorts,
    allowedOrigins,
    allowedHosts,
    snippets: booleans.snippets,
    auth,
    theme,
    concurrency,
    rateLimit: booleans["rate-limit"],
    docker: booleans.docker,
    npm: booleans.npm,
    description: strings.description,
    targetDir: strings.out,
    force: booleans.force,
  };
}

async function isNonEmptyDir(path: string): Promise<boolean> {
  try {
    const entries = await readdir(path);
    return entries.length > 0;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Scaffold a canonical `@mcpview/server` + `@mcpview/compose` MCP App project
 * on disk.
 */
export async function scaffoldMcpApp(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const projectName = normalizeProjectName(options.name);
  const preset = normalizePreset(options.preset);
  const scope = normalizeScope(options.scope);
  const packageName = `${scope}/${projectName}`;
  const port = options.port ?? 3041;
  const views = normalizeViews(options.views);
  const locales = normalizeLocales(options.locales);
  const composePorts = normalizeComposePorts(options.composePorts, preset);
  const combinedOrigins = [
    ...(options.allowedOrigins ?? []),
    ...(options.corsOrigins ?? []),
  ];
  const allowedOrigins = normalizeAllowedOrigins(
    combinedOrigins.length > 0 ? combinedOrigins : undefined,
  );
  const allowedHosts = normalizeAllowedHosts(options.allowedHosts);
  const auth: AuthMode = options.auth ?? "none";
  const theme: ThemeMode = options.theme ?? "light";
  const concurrency = options.concurrency ?? 10;
  const snippets = options.snippets ?? true;
  const rateLimit = options.rateLimit ?? false;
  const docker = options.docker ?? false;
  const npm = options.npm ?? false;
  const targetDir = resolve(options.targetDir ?? projectName);

  if (!VALID_AUTH.has(auth)) {
    throw new Error(`Invalid auth mode "${auth}".`);
  }
  if (!VALID_THEME.has(theme)) {
    throw new Error(`Invalid theme mode "${theme}".`);
  }
  if (!options.force && (await isNonEmptyDir(targetDir))) {
    throw new Error(
      `Target directory "${targetDir}" already exists and is not empty. Pass --force to overwrite.`,
    );
  }

  const shortSlug = projectName.replace(/^mcp-/, "");
  const displayName = toTitleCase(shortSlug);
  const description = options.description?.trim() ||
    `${displayName} MCP server with @mcpview/compose widgets, ${
      locales.length > 1 ? `i18n (${locales.join("/")}), ` : ""
    }daylight/dark theming, and ui/compose/event sync.`;

  const rendered = renderScaffoldFiles({
    projectName,
    packageName,
    shortSlug,
    displayName,
    description,
    preset,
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
  });

  const written: string[] = [];
  for (const [relPath, content] of Object.entries(rendered)) {
    const absPath = join(targetDir, relPath);
    await mkdir(dirname(absPath), { recursive: true });
    await writeFile(absPath, content, "utf8");
    written.push(relPath);
  }

  return {
    projectName,
    packageName,
    prefix: projectName,
    preset,
    port,
    targetDir,
    views,
    locales,
    auth,
    snippets,
    composePorts,
    allowedOrigins,
    allowedHosts,
    files: written.sort(),
  };
}
