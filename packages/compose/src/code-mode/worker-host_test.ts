import { assertEquals } from "@std/assert";
import { encodeReply, nodeWorkerExecArgv } from "./worker-host.ts";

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
