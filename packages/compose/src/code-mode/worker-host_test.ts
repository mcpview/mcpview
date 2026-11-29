import { assertEquals } from "@std/assert";
import { nodeWorkerExecArgv } from "./worker-host.ts";

Deno.test("a Node worker drops entry-point-only options and keeps the others", () => {
  assertEquals(
    nodeWorkerExecArgv([
      "--input-type=module",
      "-e",
      "await import('x')",
      "--enable-source-maps",
      "--input-type",
      "commonjs",
      "--max-old-space-size=512",
      "--print=1",
      "--watch",
      "--conditions=deno",
    ]),
    ["--enable-source-maps", "--max-old-space-size=512", "--conditions=deno"],
  );
});
