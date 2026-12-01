// Runs one inline program and prints how it ended, as JSON. Started by
// src/code-mode/sandbox-engine_test.ts with and without read permission;
// `tests/` is not published.
import { runSandboxProgram } from "@mcpview/compose/code-mode/sandbox";

const ended = await runSandboxProgram(
  "return 1 + 1;",
  { namespace: "x", operations: {}, budgets: {} },
  () => Promise.resolve(null),
  undefined,
  { isolation: "inline" },
).then(
  (value) => ({ value }),
  (error) => ({ code: error?.code, context: error?.context, recovery: error?.recovery }),
);
console.log(JSON.stringify(ended));
