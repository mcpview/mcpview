/**
 * The QuickJS engine of the Code Mode sandbox.
 *
 * It is the engine library's default build. Its WebAssembly lives in a file
 * beside the library's own module: Node and Deno read it from there, a browser
 * fetches it. A host that bundles its code ships that file next to its bundle.
 *
 * Every program runs in its own fresh WebAssembly instance, in both `worker`
 * and `inline` isolations, with a bounded `WebAssembly.Memory` and a guarded
 * `_malloc`: QuickJS's Emscripten build has no `malloc_usable_size`, so
 * `setMemoryLimit` alone does not cap large strings, arrays or ArrayBuffers,
 * and `quickjs-emscripten`'s host helpers do not check `_malloc` for `0`.
 *
 * @module code-mode/engine
 */

import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSWASMModule,
  RELEASE_SYNC,
} from "quickjs-emscripten";
import { CodeModeError } from "./errors.ts";

const WASM_PAGE_BYTES = 65_536;
/** Minimum pages declared by `emscripten-module.wasm` (16 MiB). */
const MIN_WASM_PAGES = 256;
/** Maximum WASM32 linear memory Emscripten accepts (2 GiB). */
const MAX_WASM_PAGES = 32_768;
/** Static data, stack, runtime and glue overhead inside the WASM linear memory. */
const WASM_OVERHEAD_BYTES = 5_450_000;
/** Free C heap available inside the mandatory 16 MiB initial WASM memory. */
const INITIAL_ARENA_USABLE_BYTES = 10_500_000;

/**
 * Thrown by our `_malloc` wrapper when Emscripten's allocator returns `0`.
 * Catching it before `quickjs-emscripten` copies bytes stops host helpers from
 * writing over address `0` of linear memory, leaving the VM state uncorrupted.
 */
export class WasmOomError extends RangeError {
  constructor(bytes: number) {
    super(`WebAssembly allocation of ${bytes} bytes failed`);
    this.name = "WasmOomError";
  }
}

/** True when our `_malloc` guard refused a host-side allocation cleanly. */
export function isWasmOom(error: unknown): boolean {
  return error instanceof WasmOomError;
}

/**
 * True when QuickJS trapped inside WebAssembly on an unguarded allocation
 * failure. The instance's state is then unknown and must be abandoned.
 */
export function isWasmMemoryTrap(error: unknown): boolean {
  return error instanceof WebAssembly.RuntimeError &&
    /memory access out of bounds|Aborted/i.test(error.message);
}

interface EmscriptenRawModule {
  _malloc(bytes: number): number;
  _free(ptr: number): void;
}

interface EngineArena {
  readonly rawMalloc: (bytes: number) => number;
  readonly rawFree: (ptr: number) => void;
  readonly maxPages: number;
  probing: boolean;
  oomObserved: boolean;
}

const arenas = new WeakMap<QuickJSWASMModule, EngineArena>();

/**
 * True when Emscripten's linear-memory allocator failed to grow or `_malloc`
 * returned `0` after arena setup. Used to tell QuickJS's out-of-memory `null`
 * exception apart from an intentional `throw null` even after unwinding frees
 * the program's local variables.
 */
export function didHitMemoryLimit(quickjs: QuickJSWASMModule): boolean {
  return arenas.get(quickjs)?.oomObserved ?? false;
}

function wasmMaxPages(memoryBytes?: number): number {
  if (memoryBytes === undefined) return MAX_WASM_PAGES;
  if (memoryBytes <= INITIAL_ARENA_USABLE_BYTES) return MIN_WASM_PAGES;
  // Emscripten grows linear memory in minimum +5% steps; headroom lets a
  // program use its full limit without failing one step short.
  const needed = Math.ceil(((WASM_OVERHEAD_BYTES + memoryBytes) * 1.05) / WASM_PAGE_BYTES);
  return Math.min(MAX_WASM_PAGES, Math.max(MIN_WASM_PAGES, needed));
}

/**
 * A new engine module, shared with nobody, whose WebAssembly linear memory is
 * capped for `memoryBytes`. Rejects with `SANDBOX_UNAVAILABLE` when the engine
 * cannot be loaded here: running the program again would not help, the
 * deployment has to change.
 *
 * @example
 * ```ts
 * const quickjs = await newEngine();
 * const vm = quickjs.newContext();
 * vm.dispose();
 * ```
 */
export async function newEngine(memoryBytes?: number): Promise<QuickJSWASMModule> {
  const maxPages = wasmMaxPages(memoryBytes);
  const memory = new WebAssembly.Memory({ initial: MIN_WASM_PAGES, maximum: maxPages });
  const state = { probing: false, oomObserved: false };
  const rawGrow = memory.grow.bind(memory);
  memory.grow = (delta: number): number => {
    try {
      return rawGrow(delta);
    } catch (error) {
      if (!state.probing) state.oomObserved = true;
      throw error;
    }
  };
  const variant = newVariant(RELEASE_SYNC, { wasmMemory: memory });
  let quickjs: QuickJSWASMModule;
  try {
    quickjs = await newQuickJSWASMModuleFromVariant(variant);
  } catch {
    throw new CodeModeError(
      "SANDBOX_UNAVAILABLE",
      "The QuickJS engine could not be loaded",
      "Make the engine's WebAssembly file readable: under Deno, grant read access to it; in a bundle, ship emscripten-module.wasm next to the bundle",
      { context: { unavailable: "engine" } },
    );
  }
  const mod = (quickjs as unknown as { module?: EmscriptenRawModule }).module;
  if (mod && typeof mod._malloc === "function" && typeof mod._free === "function") {
    const rawMalloc = mod._malloc.bind(mod);
    const rawFree = mod._free.bind(mod);
    const arena: EngineArena = {
      rawMalloc,
      rawFree,
      maxPages,
      get probing() {
        return state.probing;
      },
      set probing(value: boolean) {
        state.probing = value;
      },
      get oomObserved() {
        return state.oomObserved;
      },
      set oomObserved(value: boolean) {
        state.oomObserved = value;
      },
    };
    arenas.set(quickjs, arena);
    mod._malloc = (bytes: number): number => {
      const ptr = rawMalloc(bytes);
      if (ptr === 0 && bytes > 0) {
        if (!state.probing) state.oomObserved = true;
        throw new WasmOomError(bytes);
      }
      return ptr;
    };
  }
  return quickjs;
}

/**
 * When `memoryBytes` is smaller than the mandatory 16 MiB initial WASM memory,
 * reserve the surplus C heap so the program sees its configured limit instead
 * of ~10.9 MiB. Returns an idempotent release function to call before disposal.
 */
export function capInitialArena(quickjs: QuickJSWASMModule, memoryBytes: number): () => void {
  const arena = arenas.get(quickjs);
  if (!arena || arena.maxPages !== MIN_WASM_PAGES) return () => {};
  const probe: number[] = [];
  let available = 0;
  arena.probing = true;
  try {
    for (const size of [1_048_576, 65_536, 4_096]) {
      for (;;) {
        const ptr = arena.rawMalloc(size);
        if (ptr === 0) break;
        probe.push(ptr);
        available += size;
      }
    }
    for (const ptr of probe) arena.rawFree(ptr);
    if (available <= memoryBytes) return () => {};

    const padding: number[] = [];
    let remaining = available - memoryBytes;
    for (const size of [1_048_576, 65_536, 4_096, 256]) {
      while (remaining >= size) {
        const ptr = arena.rawMalloc(size);
        if (ptr === 0) break;
        padding.push(ptr);
        remaining -= size;
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const ptr of padding) arena.rawFree(ptr);
    };
  } finally {
    arena.probing = false;
  }
}
