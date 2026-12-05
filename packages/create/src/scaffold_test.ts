import { assertEquals, assertRejects, assertStringIncludes, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { normalizeProjectName, parseScaffoldArgs, scaffoldMcpApp } from "../mod.ts";

Deno.test("normalizeProjectName enforces mcp- kebab-case prefix", () => {
  assertEquals(normalizeProjectName("acoustics"), "mcp-acoustics");
  assertEquals(normalizeProjectName("mcp-acoustics"), "mcp-acoustics");
  assertEquals(normalizeProjectName("@casys/My Solver"), "mcp-my-solver");
});

Deno.test("parseScaffoldArgs defaults to generic preset, semantic port, and empty guard allowlists", () => {
  const opts = parseScaffoldArgs(["erpnext"]);
  assertEquals(opts.name, "erpnext");
  assertEquals(opts.preset, "generic");
  assertEquals(opts.composePorts, ["semantic"]);
  assertEquals(opts.allowedOrigins, []);
  assertEquals(opts.allowedHosts, []);
  assertEquals(opts.snippets, true);
});

Deno.test("parseScaffoldArgs parses engineering preset, custom ports, allowed-origins, and allowed-hosts cleanly", () => {
  const opts = parseScaffoldArgs([
    "acoustics",
    "--preset=engineering",
    "--scope=@mcpview",
    "--port=3045",
    "--views=verdict,spectrum",
    "--locales=en,fr",
    "--compose-ports=part,artifact,dateRange,line-item",
    "--allowed-origins=https://app.example.com,http://localhost:*",
    "--allowed-hosts=mcp.lan,192.168.1.20:8443,[::1]",
    "--auth=oidc",
    "--theme=dark",
    "--concurrency=16",
    "--rate-limit",
    "--docker",
    "--npm",
    "--no-snippets",
    "--force",
  ]);
  assertEquals(opts.name, "acoustics");
  assertEquals(opts.preset, "engineering");
  assertEquals(opts.scope, "@mcpview");
  assertEquals(opts.port, 3045);
  assertEquals(opts.views, ["verdict", "spectrum"]);
  assertEquals(opts.locales, ["en", "fr"]);
  assertEquals(opts.composePorts, ["part", "artifact", "dateRange", "line-item"]);
  assertEquals(opts.allowedOrigins, ["https://app.example.com", "http://localhost:*"]);
  assertEquals(opts.allowedHosts, ["mcp.lan", "192.168.1.20:8443", "[::1]"]);
  assertEquals(opts.auth, "oidc");
  assertEquals(opts.theme, "dark");
  assertEquals(opts.concurrency, 16);
  assertEquals(opts.rateLimit, true);
  assertEquals(opts.docker, true);
  assertEquals(opts.npm, true);
  assertEquals(opts.snippets, false);
  assertEquals(opts.force, true);

  // Backwards-compatible alias --cors-origins merges into allowedOrigins.
  const aliasOpts = parseScaffoldArgs([
    "billing",
    "--cors-origins=https://legacy.example.com",
  ]);
  assertEquals(aliasOpts.allowedOrigins, ["https://legacy.example.com"]);

  const engDefaultPorts = parseScaffoldArgs(["thermal", "--preset=engineering"]);
  assertEquals(engDefaultPorts.composePorts, ["part", "requirement", "artifact"]);

  const noPorts = parseScaffoldArgs(["billing", "--compose-ports=none"]);
  assertEquals(noPorts.composePorts, []);

  assertThrows(
    () => parseScaffoldArgs(["billing", "--allowed-origins=*"]),
    Error,
    'Wildcard "*" is not allowed',
  );
  assertThrows(
    () => parseScaffoldArgs(["billing", "--cors-origins=*"]),
    Error,
    'Wildcard "*" is not allowed',
  );
  assertThrows(
    () => parseScaffoldArgs(["billing", "--allowed-hosts=*"]),
    Error,
    'Wildcard "*" is not allowed',
  );
  assertThrows(
    () => parseScaffoldArgs(["billing", "--allowed-hosts=https://mcp.lan"]),
    Error,
    "Invalid allowed host",
  );
  assertThrows(
    () => parseScaffoldArgs(["billing", "--preset=unknown"]),
    Error,
    "Invalid --preset",
  );
});

Deno.test("scaffoldMcpApp generic preset wires semantic selection and safe Host/Origin guard defaults and builds end-to-end", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "mcpview-create-generic-" });
  const targetDir = join(tmp, "mcp-erpnext");
  try {
    const res = await scaffoldMcpApp({
      name: "erpnext",
      preset: "generic",
      scope: "@casys",
      port: 3048,
      views: ["overview", "ledger"],
      locales: ["en"],
      snippets: true,
      targetDir,
    });

    assertEquals(res.projectName, "mcp-erpnext");
    assertEquals(res.preset, "generic");
    assertEquals(res.composePorts, ["semantic"]);
    assertEquals(res.allowedOrigins, []);
    assertEquals(res.allowedHosts, []);

    const denoJson = await Deno.readTextFile(join(targetDir, "deno.json"));
    assertStringIncludes(denoJson, '"@mcpview/server": "jsr:@mcpview/server@^0.31.0"');

    const snippetsTs = await Deno.readTextFile(join(targetDir, "src/snippets.ts"));
    assertStringIncludes(snippetsTs, '"semantic.selection.changed"');
    assertStringIncludes(snippetsTs, '"semantic.selection.apply"');

    const serverEntryTs = await Deno.readTextFile(join(targetDir, "server.ts"));
    assertStringIncludes(serverEntryTs, "const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [];");
    assertStringIncludes(serverEntryTs, "const DEFAULT_ALLOWED_HOSTS: readonly string[] = [];");
    assertStringIncludes(serverEntryTs, 'Deno.env.get("MCP_ALLOWED_ORIGINS")');
    assertStringIncludes(serverEntryTs, 'Deno.env.get("MCP_ALLOWED_HOSTS")');
    assertStringIncludes(
      serverEntryTs,
      "...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),",
    );
    assertStringIncludes(
      serverEntryTs,
      "...(allowedHosts.length > 0 ? { allowedHosts } : {}),",
    );

    const buildOut = await new Deno.Command(Deno.execPath(), {
      args: ["task", "build:ui"],
      cwd: targetDir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      buildOut.success,
      true,
      `build:ui failed:\n${new TextDecoder().decode(buildOut.stderr)}`,
    );

    const html = await Deno.readTextFile(join(targetDir, "src/ui/dist/overview/index.html"));
    assertStringIncludes(html, "ui/compose/event");
    assertStringIncludes(html, "semantic.selection.changed");
    assertStringIncludes(html, "semantic.selection.apply");
    assertStringIncludes(html, "io.casys.semantic-selection/1.0");

    const checkBundle = await new Deno.Command(Deno.execPath(), {
      args: ["task", "check:ui:bundle"],
      cwd: targetDir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      checkBundle.success,
      true,
      `check:ui:bundle failed:\n${new TextDecoder().decode(checkBundle.stderr)}`,
    );
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("scaffoldMcpApp engineering preset writes full-featured project with allowedOrigins/allowedHosts and builds end-to-end", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "mcpview-create-eng-" });
  const targetDir = join(tmp, "mcp-demo-solver");
  try {
    const res = await scaffoldMcpApp({
      name: "demo-solver",
      preset: "engineering",
      scope: "@casys",
      port: 3049,
      views: ["verdict", "metrics"],
      locales: ["en", "fr"],
      allowedOrigins: ["https://board.example.com", "http://localhost:*"],
      allowedHosts: ["mcp.lan", "192.168.1.20"],
      snippets: true,
      auth: "bearer",
      theme: "light",
      concurrency: 12,
      rateLimit: true,
      docker: true,
      npm: true,
      targetDir,
    });

    assertEquals(res.projectName, "mcp-demo-solver");
    assertEquals(res.packageName, "@casys/mcp-demo-solver");
    assertEquals(res.preset, "engineering");
    assertEquals(res.composePorts, ["part", "requirement", "artifact"]);
    assertEquals(res.allowedOrigins, ["https://board.example.com", "http://localhost:*"]);
    assertEquals(res.allowedHosts, ["mcp.lan", "192.168.1.20"]);
    assertEquals(res.views.length, 2);
    assertEquals(res.locales, ["en", "fr"]);
    assertEquals(res.files.includes("src/ui/widgets/src/i18n.ts"), true);
    assertEquals(res.files.includes("src/snippets.ts"), true);
    assertEquals(res.files.includes("Dockerfile"), true);
    assertEquals(res.files.includes("scripts/build-npm.ts"), true);

    const snippetsTs = await Deno.readTextFile(join(targetDir, "src/snippets.ts"));
    assertStringIncludes(snippetsTs, '"part.selected"');
    assertStringIncludes(snippetsTs, '"requirement.selected"');
    assertStringIncludes(snippetsTs, '"artifact.selected"');
    assertStringIncludes(snippetsTs, '"part.focus"');
    assertStringIncludes(snippetsTs, '"requirement.focus"');
    assertStringIncludes(snippetsTs, '"artifact.focus"');

    const serverEntryTs = await Deno.readTextFile(join(targetDir, "server.ts"));
    assertStringIncludes(serverEntryTs, '"https://board.example.com",');
    assertStringIncludes(serverEntryTs, '"http://localhost:*",');
    assertStringIncludes(serverEntryTs, '"mcp.lan",');
    assertStringIncludes(serverEntryTs, '"192.168.1.20",');
    assertStringIncludes(serverEntryTs, 'Deno.env.get("MCP_ALLOWED_ORIGINS")');
    assertStringIncludes(serverEntryTs, 'Deno.env.get("MCP_ALLOWED_HOSTS")');
    assertStringIncludes(serverEntryTs, "requireAuth: true,");

    const srcServerTs = await Deno.readTextFile(join(targetDir, "src/server.ts"));
    assertStringIncludes(srcServerTs, "createStaticTokenAuthProvider");

    const dockerfile = await Deno.readTextFile(join(targetDir, "Dockerfile"));
    assertStringIncludes(dockerfile, '"--hostname=0.0.0.0"');

    const fmtCheck = await new Deno.Command(Deno.execPath(), {
      args: ["task", "fmt"],
      cwd: targetDir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      fmtCheck.success,
      true,
      `generated fmt failed:\n${new TextDecoder().decode(fmtCheck.stderr)}`,
    );

    await assertRejects(
      () => scaffoldMcpApp({ name: "demo-solver", targetDir }),
      Error,
      "already exists and is not empty",
    );

    const buildOut = await new Deno.Command(Deno.execPath(), {
      args: ["task", "build:ui"],
      cwd: targetDir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      buildOut.success,
      true,
      `build:ui failed:\n${new TextDecoder().decode(buildOut.stderr)}`,
    );

    const html = await Deno.readTextFile(join(targetDir, "src/ui/dist/verdict/index.html"));
    assertStringIncludes(html, "ui/compose/event");
    assertStringIncludes(html, "part.selected");
    assertStringIncludes(html, "requirement.selected");
    assertStringIncludes(html, 'data-theme="light"');
    assertStringIncludes(html, "Focus actif");

    const checkBundle = await new Deno.Command(Deno.execPath(), {
      args: ["task", "check:ui:bundle"],
      cwd: targetDir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      checkBundle.success,
      true,
      `check:ui:bundle failed:\n${new TextDecoder().decode(checkBundle.stderr)}`,
    );
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
