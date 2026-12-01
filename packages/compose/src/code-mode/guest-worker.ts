/**
 * Compose's own worker entry for Code Mode programs, loaded by `worker-host.ts`
 * by URL. It serves the sandbox with the engine Compose ships.
 *
 * @module code-mode/guest-worker
 */

import { serveSandboxWorker } from "./sandbox-worker.ts";

serveSandboxWorker();
