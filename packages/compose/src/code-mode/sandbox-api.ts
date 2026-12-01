/**
 * The Code Mode sandbox as another package uses it: run a program written by a
 * model in an isolated QuickJS engine, against a surface the host declares.
 *
 * A host states the object the program receives (its name, its JSON constants
 * and a closed table of operations), implements those operations in one
 * callback, and gets back the program's value or a coded error. Only JSON
 * crosses into the program. See ADR 0006 and ADR 0007.
 *
 * @example
 * ```ts
 * import { runSandboxProgram, SandboxHostError } from "@mcpview/compose/code-mode/sandbox";
 *
 * const total = await runSandboxProgram(
 *   "const order = await shop.getOrder(shop.params.id); return order.total;",
 *   {
 *     namespace: "shop",
 *     constants: { params: { id: 1042 } },
 *     operations: { getOrder: { budget: "reads" } },
 *     budgets: { reads: 12 },
 *   },
 *   (operation, args) => {
 *     if (args[0] !== 1042) {
 *       throw new SandboxHostError("ORDER_UNKNOWN", "No such order", "List the orders first");
 *     }
 *     return Promise.resolve({ id: 1042, total: 199.5 });
 *   },
 * );
 * ```
 *
 * @module code-mode/sandbox
 */

export {
  CODE_MODE_ERROR_CODES,
  CodeModeError,
  type CodeModeErrorCode,
  type CodeModeErrorContext,
  type CodeModeErrorEffects,
  type CodeModeErrorFields,
  formatCodeModeError,
  isCodeModeError,
} from "./errors.ts";
export {
  assertSandboxIsolation,
  resolveSandboxResourceLimits,
  runSandboxProgram,
  SANDBOX_RESOURCE_LIMITS,
  type SandboxInvoke,
  type SandboxIsolation,
  type SandboxOptions,
  type SandboxResourceLimits,
  type SandboxUnsentCall,
} from "./sandbox.ts";
export {
  resolveSandboxSurface,
  SandboxHostError,
  type SandboxOperation,
  SandboxResultReference,
  type SandboxSurface,
} from "./surface.ts";
