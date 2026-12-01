// A worker entry that serves the sandbox twice by mistake. Used by
// src/code-mode/sandbox-worker_test.ts; `tests/` is not published.
import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";

serveSandboxWorker();
serveSandboxWorker();
