/**
 * The QuickJS engine of the Code Mode sandbox.
 *
 * It is the engine library's default build. Its WebAssembly lives in a file
 * beside the library's own module: Node and Deno read it from there, a browser
 * fetches it. A host that bundles its code ships that file next to its bundle.
 *
 * Inline programs share one module, each in its own runtime, until a program
 * leaves it in a state nobody can vouch for; the next program then gets a
 * fresh module. A worker makes its own.
 *
 * @module code-mode/engine
 */

import { newQuickJSWASMModule, type QuickJSWASMModule } from "quickjs-emscripten";
import { CodeModeError } from "./errors.ts";

/**
 * A new engine module, shared with nobody. Rejects with `SANDBOX_UNAVAILABLE`
 * when the engine cannot be loaded here: running the program again would not
 * help, the deployment has to change.
 *
 * @example
 * ```ts
 * const quickjs = await newEngine();
 * const vm = quickjs.newContext();
 * vm.dispose();
 * ```
 */
export function newEngine(): Promise<QuickJSWASMModule> {
  return newQuickJSWASMModule().catch(() => {
    throw new CodeModeError(
      "SANDBOX_UNAVAILABLE",
      "The QuickJS engine could not be loaded",
      "Make the engine's WebAssembly file readable: under Deno, grant read access to it; in a bundle, ship emscripten-module.wasm next to the bundle",
      { context: { unavailable: "engine" } },
    );
  });
}

/**
 * One instance shared by its users until one of them discards it: the next
 * user then gets a new one. A creation that fails is not kept either.
 *
 * @example
 * ```ts
 * const connection = discardable(() => connect());
 * const first = await connection.acquire();
 * connection.discard(first);
 * const second = await connection.acquire(); // a new one
 * ```
 */
export function discardable<T>(create: () => Promise<T>): {
  acquire(): Promise<T>;
  discard(instance: T): void;
} {
  let slot: { readonly creating: Promise<T>; instance?: T } | undefined;
  return {
    async acquire() {
      for (;;) {
        const current = slot ??= { creating: create() };
        let instance: T;
        try {
          instance = await current.creating;
        } catch (error) {
          // A failed creation is not kept: the next user tries again.
          if (slot === current) slot = undefined;
          throw error;
        }
        current.instance = instance;
        // Discarded while this user waited for it: take the next one.
        if (slot === current) return instance;
      }
    },
    discard(instance) {
      if (slot?.instance === instance) slot = undefined;
    },
  };
}

const shared = discardable(newEngine);

/**
 * The engine for the next inline program, never one that was discarded while
 * the program waited for it.
 *
 * @example
 * ```ts
 * const quickjs = await acquireEngine();
 * const vm = quickjs.newContext();
 * vm.dispose();
 * ```
 */
export function acquireEngine(): Promise<QuickJSWASMModule> {
  return shared.acquire();
}

/**
 * Stop handing out an engine whose state is unknown, for example after the
 * host's stack overflowed inside it. Programs still running on it keep it; it
 * is collected with the last of them.
 *
 * @example
 * ```ts
 * const quickjs = await acquireEngine();
 * discardEngine(quickjs);
 * ```
 */
export function discardEngine(engine: QuickJSWASMModule): void {
  shared.discard(engine);
}
