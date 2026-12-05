/**
 * Host and Origin guard for the HTTP transport.
 *
 * A browser page can reach an MCP server it does not own in two ways:
 *
 * 1. **Cross-origin requests.** The page sends `fetch()` to the server. A
 *    "simple" `text/plain` POST needs no preflight, so it reaches the handler
 *    even when CORS forbids the page from reading the answer. Browsers always
 *    attach an `Origin` header to such requests, so rejecting unknown origins
 *    before any route stops them.
 * 2. **DNS rebinding.** The attacker's domain is re-pointed at `127.0.0.1`, so
 *    the request becomes same-origin from the browser's point of view. The
 *    `Host` header still carries the attacker's name, so checking it against an
 *    allowlist stops the attack.
 *
 * Both attacks only work through a browser, and a browser never attaches a
 * Bearer token on its own. That is why the `Host` check is on by default only
 * when no auth provider is configured: with auth, server-to-server callers can
 * reach the server under any name (Docker service, internal DNS) without
 * configuration. Requests without an `Origin` header are never refused for it —
 * Claude Desktop, CLIs and servers do not send one.
 *
 * Pure over its arguments; no `McpApp` state. Not re-exported from `mod.ts`
 * except {@link HttpGuardConfigError}.
 *
 * @module lib/server/http/host-origin-guard
 */

/** Machine-readable codes for invalid HTTP guard configuration. */
export type HttpGuardConfigErrorCode =
  | "INVALID_ALLOWED_HOST"
  | "INVALID_ALLOWED_ORIGIN"
  | "WILDCARD_CORS_WITHOUT_AUTH";

/**
 * Thrown by `startHttp()` / `getFetchHandler()` before anything is bound when
 * `allowedHosts`, `allowedOrigins` or `corsOrigins` is unusable.
 */
export class HttpGuardConfigError extends Error {
  constructor(
    public readonly code: HttpGuardConfigErrorCode,
    message: string,
    public readonly context: Record<string, unknown>,
    public readonly recovery: string,
  ) {
    super(message);
    this.name = "HttpGuardConfigError";
  }
}

/** Codes carried by the 403 body the guard returns. */
export type HttpGuardRejectionCode = "ORIGIN_NOT_ALLOWED" | "HOST_NOT_ALLOWED";

interface HostRule {
  /** Normalized hostname: lowercase, no trailing dot, IPv6 in brackets. */
  hostname: string;
  /** `null` matches any port. */
  port: number | null;
}

interface OriginRule {
  scheme: string;
  hostname: string;
  /** `null` = the scheme's default port only; `"*"` = any port. */
  port: number | "*" | null;
}

/** Resolved, immutable policy applied to every request. */
export interface HostOriginPolicy {
  /** `true` when the `Host` header is checked. */
  readonly hostCheck: boolean;
  /** Normalized host allowlist, for logs and error recovery hints. */
  readonly allowedHosts: readonly string[];
  /** `true` when `corsOrigins: "*"` was set explicitly (auth required). */
  readonly anyOrigin: boolean;
  /** Origin allowlist, for logs (`http://localhost:*` style). */
  readonly allowedOrigins: readonly string[];
  isHostAllowed(hostHeader: string | null): boolean;
  isOriginAllowed(origin: string): boolean;
}

/** Inputs of {@link resolveHostOriginPolicy}, taken from `HttpServerOptions`. */
export interface HostOriginPolicyInput {
  /** Bound hostname; `undefined` in embedded mode. */
  bindHostname: string | undefined;
  embedded: boolean;
  hasAuth: boolean;
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  corsOrigins?: "*" | readonly string[];
}

const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"] as const;
const WILDCARD_BINDS = new Set(["0.0.0.0", "[::]", "::"]);
const DEFAULT_PORTS: Record<string, number> = { http: 80, https: 443 };

// Hostname charset accepted in Host headers and config: DNS names, IPv4, or a
// bracketed IPv6 literal. Anything else (userinfo, paths, spaces) is refused
// rather than "normalized" by a URL parser into something unexpected.
const NAME_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const IPV6_RE = /^\[[0-9a-f:.]+\]$/;

/** Parse `host[:port]` into a normalized rule, or `null` if malformed. */
export function parseHost(raw: string): HostRule | null {
  let value = raw.trim().toLowerCase();
  if (value === "") return null;
  // A bare IPv6 literal is only accepted in config (`::1`); bracket it.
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
    if (!IPV6_RE.test(hostname)) return null;
  } else {
    const colon = value.indexOf(":");
    hostname = colon === -1 ? value : value.slice(0, colon);
    portText = colon === -1 ? undefined : value.slice(colon + 1);
    if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
    if (!NAME_RE.test(hostname)) return null;
  }
  if (portText === undefined) return { hostname, port: null };
  const port = parsePort(portText);
  return port === null ? null : { hostname, port };
}

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

const ORIGIN_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#@\\]+)$/;

/**
 * Parse an origin (`scheme://host[:port]`) into a rule. `allowWildcardPort`
 * enables the `:*` config form; a request's `Origin` header never has it.
 */
function parseOrigin(
  raw: string,
  allowWildcardPort: boolean,
): OriginRule | null {
  const match = ORIGIN_RE.exec(raw.trim().toLowerCase());
  if (!match) return null;
  const [, scheme, authority] = match;
  let port: number | "*" | null = null;
  let hostPart = authority;
  if (allowWildcardPort && authority.endsWith(":*")) {
    port = "*";
    hostPart = authority.slice(0, -2);
  }
  const host = parseHost(hostPart);
  if (!host) return null;
  if (port !== "*") {
    port = host.port === DEFAULT_PORTS[scheme] ? null : host.port;
  }
  return { scheme, hostname: host.hostname, port };
}

function formatHost(rule: HostRule): string {
  return rule.port === null ? rule.hostname : `${rule.hostname}:${rule.port}`;
}

function formatOrigin(rule: OriginRule): string {
  const base = `${rule.scheme}://${rule.hostname}`;
  return rule.port === null ? base : `${base}:${rule.port}`;
}

/** Loopback bind addresses: localhost, 127.0.0.0/8 and ::1. */
export function isLoopbackHostname(hostname: string): boolean {
  const host = parseHost(hostname);
  if (!host) return false;
  return host.hostname === "localhost" || host.hostname === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host.hostname);
}

/**
 * Build the policy from the HTTP options. Throws {@link HttpGuardConfigError}
 * on any unusable entry, so a typo fails at startup instead of silently
 * locking clients out (or letting everyone in).
 */
export function resolveHostOriginPolicy(
  input: HostOriginPolicyInput,
): HostOriginPolicy {
  const hostRules = resolveHostRules(input);
  const hostCheck = input.allowedHosts !== undefined || !input.hasAuth;

  const corsList = input.corsOrigins === undefined
    ? []
    : input.corsOrigins === "*"
    ? ["*"]
    : [...input.corsOrigins];
  const anyOrigin = corsList.includes("*");
  if (anyOrigin && !input.hasAuth) {
    throw new HttpGuardConfigError(
      "WILDCARD_CORS_WITHOUT_AUTH",
      'corsOrigins: "*" lets any website call this server, and no auth provider is configured.',
      { corsOrigins: input.corsOrigins },
      'List the browser origins in allowedOrigins (or corsOrigins), or configure auth before using corsOrigins: "*".',
    );
  }

  const originRules: OriginRule[] = [];
  let allowNullOrigin = false;
  const bindIsLoopback = input.embedded
    ? input.bindHostname === undefined || isLoopbackHostname(input.bindHostname)
    : input.bindHostname !== undefined &&
      isLoopbackHostname(input.bindHostname);
  if (bindIsLoopback) {
    for (const scheme of ["http", "https"]) {
      for (const hostname of LOOPBACK_HOSTNAMES) {
        originRules.push({ scheme, hostname, port: "*" });
      }
    }
  }
  const explicit = [
    ...(input.allowedOrigins ?? []).map((v) => ["allowedOrigins", v] as const),
    ...corsList.filter((v) => v !== "*").map((v) =>
      ["corsOrigins", v] as const
    ),
  ];
  for (const [option, value] of explicit) {
    if (typeof value === "string" && value.trim().toLowerCase() === "null") {
      allowNullOrigin = true;
      continue;
    }
    const rule = typeof value === "string" ? parseOrigin(value, true) : null;
    if (!rule) {
      throw new HttpGuardConfigError(
        "INVALID_ALLOWED_ORIGIN",
        `${option} entry ${JSON.stringify(value)} is not an origin.`,
        { option, value },
        value === "*"
          ? 'Use corsOrigins: "*" (requires auth) to accept every origin.'
          : 'Use the form "https://app.example.com", "http://localhost:5173" or "http://localhost:*".',
      );
    }
    originRules.push(rule);
  }

  const allowedOrigins = dedupe([
    ...originRules.map(formatOrigin),
    ...(allowNullOrigin ? ["null"] : []),
  ]);
  const allowedHosts = dedupe(hostRules.map(formatHost));

  return Object.freeze({
    hostCheck,
    allowedHosts: Object.freeze(allowedHosts),
    anyOrigin,
    allowedOrigins: Object.freeze(allowedOrigins),
    isHostAllowed(hostHeader: string | null): boolean {
      if (!hostCheck) return true;
      if (hostHeader === null) return false;
      const host = parseHost(hostHeader);
      if (!host) return false;
      return hostRules.some((rule) =>
        rule.hostname === host.hostname &&
        (rule.port === null || rule.port === host.port)
      );
    },
    isOriginAllowed(origin: string): boolean {
      if (anyOrigin) return true;
      if (origin === "null") return allowNullOrigin;
      const parsed = parseOrigin(origin, false);
      if (!parsed) return false;
      return originRules.some((rule) =>
        rule.scheme === parsed.scheme && rule.hostname === parsed.hostname &&
        (rule.port === "*" || rule.port === parsed.port)
      );
    },
  });
}

function resolveHostRules(input: HostOriginPolicyInput): HostRule[] {
  if (input.allowedHosts !== undefined) {
    return input.allowedHosts.map((value) => {
      const rule = typeof value === "string" ? parseHost(value) : null;
      if (!rule) {
        throw new HttpGuardConfigError(
          "INVALID_ALLOWED_HOST",
          `allowedHosts entry ${JSON.stringify(value)} is not a host name.`,
          { option: "allowedHosts", value },
          value === "*"
            ? "Wildcards are not supported: list each host name clients use, or configure auth to disable the Host check."
            : 'Use the form "mcp.example.com", "mcp.example.com:8443" or "[::1]" (no scheme, no path).',
        );
      }
      return rule;
    });
  }
  const rules: HostRule[] = LOOPBACK_HOSTNAMES.map((hostname) => ({
    hostname,
    port: null,
  }));
  if (input.bindHostname !== undefined) {
    const bind = parseHost(input.bindHostname);
    if (bind && !WILDCARD_BINDS.has(bind.hostname)) {
      rules.push({ hostname: bind.hostname, port: null });
    }
  }
  return rules;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * 403 body for a refused request. Never carries CORS headers, and never echoes
 * the allowlists: after DNS rebinding the attacker page can read this body.
 */
export function guardRejection(
  code: HttpGuardRejectionCode,
  value: string | null,
): Response {
  const body = code === "ORIGIN_NOT_ALLOWED"
    ? {
      error: {
        code,
        message: `Origin ${value} is not allowed to call this MCP server.`,
        context: { origin: value },
        recovery: `If this origin is trusted, add ${
          JSON.stringify(value)
        } to allowedOrigins in the HTTP server options.`,
      },
    }
    : {
      error: {
        code,
        message: value === null
          ? "The Host header is required."
          : `Host ${value} is not allowed for this MCP server.`,
        context: { host: value },
        recovery: value === null
          ? "Send a Host header naming one of allowedHosts."
          : `If clients reach the server under this name, add ${
            JSON.stringify(value)
          } to allowedHosts in the HTTP server options, or configure auth.`,
      },
    };
  return new Response(JSON.stringify(body), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Check one request. Returns the 403 response to send, or `null` to continue.
 * `Origin` absent is accepted: non-browser clients do not send it.
 */
export function checkHostOrigin(
  headers: Headers,
  policy: HostOriginPolicy,
): Response | null {
  const host = headers.get("host");
  if (!policy.isHostAllowed(host)) {
    return guardRejection("HOST_NOT_ALLOWED", host);
  }
  const origin = headers.get("origin");
  if (origin !== null && !policy.isOriginAllowed(origin)) {
    return guardRejection("ORIGIN_NOT_ALLOWED", origin);
  }
  return null;
}
