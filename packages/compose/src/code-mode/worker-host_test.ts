import { assertEquals } from "@std/assert";
import {
  encodeReply,
  guestModulePermission,
  nodeWorkerEnv,
  nodeWorkerExecArgv,
  nodeWorkerNodeOptions,
  nodeWorkerPermission,
  parseNodeOptions,
  workerIsolationUnavailable,
  workerSpawnFailure,
} from "./worker-host.ts";

Deno.test("a Node worker only repeats options it can start with", () => {
  assertEquals(
    nodeWorkerExecArgv([
      "--input-type=module",
      "-e",
      "await import('x')",
      "--enable-source-maps",
      "--input-type",
      "commonjs",
      "--max-old-space-size=512",
      "--stack-size=2000",
      "--print=1",
      "--watch",
      "--conditions=deno",
      "-C",
      "dev",
      "--import",
      "./preload.mjs",
    ]),
    ["--enable-source-maps", "--conditions=deno", "-C", "dev"],
  );
  assertEquals(nodeWorkerExecArgv(["--max-old-space-size=512"]), []);
});

Deno.test("a reply is bounded and JSON text before it crosses the worker boundary", () => {
  assertEquals(encodeReply(1, "runSnippet", { a: [1, undefined] }, 100, "api"), {
    type: "reply",
    id: 1,
    ok: true,
    json: '{"a":[1,null]}',
  });
  const big = encodeReply(2, "runSnippet", "x".repeat(500), 100, "api");
  assertEquals(
    big.type === "reply" && !big.ok && "error" in big && big.error.code,
    "RECEIPT_TOO_LARGE",
  );
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const bad = encodeReply(3, "listSnippets", cyclic, 100, "api");
  assertEquals(
    bad.type === "reply" && !bad.ok && "error" in bad && [bad.error.code, bad.error.context],
    ["OPERATION_FAILED", { operation: "listSnippets" }],
  );
});

Deno.test("Node's enforced permission model without --allow-worker makes worker isolation unavailable", () => {
  const denied = { permission: { has: (scope: string) => scope !== "worker" } };
  assertEquals(nodeWorkerPermission(denied)?.includes("--allow-worker"), true);
  assertEquals(nodeWorkerPermission({ permission: { has: () => true } }), undefined);
  // No permission model, or one that cannot be queried.
  assertEquals(nodeWorkerPermission({}), undefined);
  assertEquals(nodeWorkerPermission(undefined), undefined);
  assertEquals(
    nodeWorkerPermission({
      permission: {
        has: () => {
          throw new Error("unknown scope");
        },
      },
    }),
    undefined,
  );
  // Audit mode reports the missing grant but still creates the worker.
  assertEquals(nodeWorkerPermission({ ...denied, execArgv: ["--permission-audit"] }), undefined);
  assertEquals(
    nodeWorkerPermission({ ...denied, env: { NODE_OPTIONS: "--permission-audit" } }),
    undefined,
  );
});

Deno.test("a worker the permission model refuses to create is SANDBOX_UNAVAILABLE, not SANDBOX_FAILED", () => {
  const denied = workerSpawnFailure(Object.assign(new Error("restricted"), {
    code: "ERR_ACCESS_DENIED",
  }));
  assertEquals(denied.code, "SANDBOX_UNAVAILABLE");
  assertEquals(denied.recovery.includes("--allow-worker"), true);
  assertEquals(workerSpawnFailure(new Error("other")).code, "SANDBOX_FAILED");
  assertEquals(workerSpawnFailure(undefined).code, "SANDBOX_FAILED");
});

Deno.test("a Node worker does not inherit NODE_OPTIONS it cannot start with", () => {
  assertEquals(
    nodeWorkerNodeOptions("--input-type=module --max-old-space-size=512 --conditions=deno"),
    "--conditions=deno",
  );
  assertEquals(nodeWorkerNodeOptions("--input-type=module"), "");
  assertEquals(nodeWorkerNodeOptions(undefined), "");
  assertEquals(nodeWorkerEnv({ A: "1", NODE_OPTIONS: "--input-type=module" }), { A: "1" });
  assertEquals(nodeWorkerEnv({ A: "1", NODE_OPTIONS: "--enable-source-maps -C dev" }), {
    A: "1",
    NODE_OPTIONS: "--enable-source-maps -C dev",
  });
});

Deno.test("a browser has no Code Mode worker: configuration points to inline isolation", () => {
  class FakeWorker {}
  assertEquals(
    workerIsolationUnavailable({ Worker: FakeWorker })?.includes("Browser workers"),
    true,
  );
  assertEquals(workerIsolationUnavailable({})?.includes("not available"), true);
});

Deno.test("quoted NODE_OPTIONS values keep their spaces and escapes for a worker", () => {
  const quoted = '--conditions="custom condition" --max-old-space-size=1';
  assertEquals(parseNodeOptions(quoted), [
    "--conditions=custom condition",
    "--max-old-space-size=1",
  ]);
  assertEquals(parseNodeOptions('-C "a \\"b\\" c"'), ["-C", 'a "b" c']);
  const kept = nodeWorkerNodeOptions(quoted);
  assertEquals(parseNodeOptions(kept), ["--conditions=custom condition"]);
  const tricky = nodeWorkerNodeOptions('--conditions="a \\"b\\" \\\\c"');
  assertEquals(parseNodeOptions(tricky), ['--conditions=a "b" \\c']);
  assertEquals(
    nodeWorkerNodeOptions("-C dev  --enable-source-maps"),
    "-C dev --enable-source-maps",
  );
});

Deno.test("the Deno import check names the port, as Deno grants jsr.io:443 by default", () => {
  const host = (url: string) => {
    const permission = guestModulePermission(new URL(url));
    return permission?.name === "import" ? permission.host : permission;
  };
  assertEquals(
    host("https://jsr.io/@mcpview/compose/0.14.0/src/code-mode/guest-worker.ts"),
    "jsr.io:443",
  );
  assertEquals(host("http://example.com/guest-worker.ts"), "example.com:80");
  assertEquals(host("http://localhost:8000/guest-worker.ts"), "localhost:8000");
  assertEquals(host("https://[::1]/guest-worker.ts"), "[::1]:443");
  const file = new URL("file:///pkg/src/code-mode/guest-worker.ts");
  assertEquals(guestModulePermission(file), { name: "read", path: file });
  assertEquals(guestModulePermission(new URL("data:text/javascript,0")), undefined);
});
