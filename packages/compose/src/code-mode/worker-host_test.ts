import { assertEquals } from "@std/assert";
import {
  encodeReply,
  nodeWorkerExecArgv,
  nodeWorkerPermission,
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
  assertEquals(encodeReply(1, "runSnippet", { a: [1, undefined] }, 100), {
    type: "reply",
    id: 1,
    ok: true,
    json: '{"a":[1,null]}',
  });
  const big = encodeReply(2, "runSnippet", "x".repeat(500), 100);
  assertEquals(big.type === "reply" && !big.ok && big.error.code, "RECEIPT_TOO_LARGE");
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const bad = encodeReply(3, "listSnippets", cyclic, 100);
  assertEquals(bad.type === "reply" && !bad.ok && bad.error.code, "OPERATION_FAILED");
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
