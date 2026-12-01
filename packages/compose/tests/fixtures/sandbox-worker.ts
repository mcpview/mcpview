// A worker entry as a host bundled into one file writes it: outside Compose's
// own directory, importing the package by name. Used by
// src/code-mode/sandbox-worker_test.ts; `tests/` is not published.
import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";

serveSandboxWorker();
