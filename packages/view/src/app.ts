/**
 * View-side SDK bootstrap: wraps ext-apps `App`, performs the
 * `ui/initialize` handshake via `PostMessageTransport`, then mounts the
 * initial view.
 *
 * Public entry points: {@link createMcpApp}, {@link defineView}, and
 * {@link mountDeclaredSessionApp}.
 *
 * @module
 */

import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps";
import type { McpUiHostCapabilities, McpUiHostContext } from "@modelcontextprotocol/ext-apps";

import type { AppConfig, AppContext, AppHandle, ToolResult, ViewDefinition } from "./types.ts";
import { Router } from "./router.ts";
import { createComposeEventClient } from "./compose-events.ts";
import { callServerToolGated } from "./capabilities.ts";
import { MCPViewError } from "./errors.ts";
import { TeardownDispatcher, wireLifecycleCallbacks, wireTeardownLifecycle } from "./lifecycle.ts";
import { sampleGated } from "./sample.ts";
import { ToolRegistry, viewsDeclareTools } from "./tools.ts";
import { onViewerSession } from "./viewer-session.ts";
import { browserSizeReporterEnvironment, installSizeReporter } from "./size-reporter.ts";

/**
 * Identity function: lets TS infer `S`, `A`, `D` at the call site from the
 * shape of the hooks. No runtime behaviour.
 */
export function defineView<S, A = void, D = void>(
  view: ViewDefinition<S, A, D>,
): ViewDefinition<S, A, D> {
  return view;
}

/**
 * Bootstrap the view-side runtime.
 *
 * Steps (see `spec.md` §Lifecycle):
 * 1. Instantiate `App` with app info + capabilities.
 * 2. Register configured one-shot tool notification handlers.
 * 3. `connect()` with `PostMessageTransport(window.parent, window.parent)`.
 * 4. Snapshot `hostCapabilities` returned by the handshake.
 * 5. Build the `AppContext` and hand it to the router.
 * 6. `router.goto(initialView, initialArgs)`, create the handle, then replay
 *    any notification buffered during bootstrap.
 *
 * Throws if `window.parent` is unavailable (must run inside an iframe),
 * if `initialView` is not a registered view, or if the handshake fails.
 */
export function createMcpApp<S = Record<string, never>, TSession = never>(
  config: AppConfig<S, TSession>,
): Promise<AppHandle<S>> {
  return bootstrap(config);
}

/**
 * Start a publisher surface on the shell's existing host. Disposing the mount
 * releases its host subscriptions and registered tools before asynchronous cleanup.
 */
export async function mountDeclaredSessionApp(
  host: App,
  session: unknown,
  signal: AbortSignal,
  start: (runtime: { createApp: typeof createMcpApp }) => Promise<{ dispose(): Promise<void> }>,
): Promise<{ applySession(next: unknown): Promise<void>; dispose(): void }> {
  signal.throwIfAborted();
  const lifetime = new AbortController();
  let apply: ((value: unknown) => Promise<void>) | undefined;
  let surface: { dispose(): Promise<void> } | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    signal.removeEventListener("abort", dispose);
    lifetime.abort(signal.reason);
    const mounted = surface;
    return mounted
      ? closing ??= Promise.resolve().then(() => mounted.dispose())
      : Promise.resolve();
  };
  const dispose = () => {
    void close().catch(console.error);
  };
  signal.addEventListener("abort", dispose, { once: true });
  const applySession = async (value: unknown) => {
    if (lifetime.signal.aborted) return;
    if (!apply) throw new TypeError("Mounted App must subscribe to viewer.session.apply");
    await apply(value);
  };
  try {
    surface = await start({
      createApp: (config) =>
        bootstrap(config, {
          host,
          signal: lifetime.signal,
          ready: (receiver) => {
            apply = receiver;
          },
        }),
    });
    if (lifetime.signal.aborted) await close();
    await applySession(session);
  } catch (error) {
    await close().catch(console.error);
    throw error;
  }
  return { applySession, dispose };
}

async function bootstrap<S, TSession>(
  config: AppConfig<S, TSession>,
  mounted?: {
    host: App;
    signal: AbortSignal;
    ready(apply: (session: unknown) => Promise<void>): void;
  },
): Promise<AppHandle<S>> {
  mounted?.signal.throwIfAborted();
  validateConfig(config);
  if (mounted && !config.viewerSession) {
    throw new TypeError("Expected a viewer.session.apply subscription");
  }

  // Auto-advertise the `tools.listChanged` capability if any view declares
  // tools — ext-apps refuses registerTool() otherwise. We merge with the
  // user-supplied capabilities rather than overwriting, so authors keep
  // full control of unrelated caps.
  const baseCaps = config.capabilities ?? {};
  const finalCaps = viewsDeclareTools(config.views)
    ? { ...baseCaps, tools: { listChanged: true, ...(baseCaps.tools ?? {}) } }
    : baseCaps;

  // Forward ext-apps AppOptions opt-ins. When the user opted into nothing,
  // we pass no third arg so ext-apps' default-parameter assignment runs in
  // full — passing `{}` would clobber `autoResize: true` because the
  // 1.7.1 constructor uses a default-parameter assignment, not a merge.
  const appOptions = buildAppOptions(config);
  const app = mounted?.host ??
    (appOptions ? new App(config.info, finalCaps, appOptions) : new App(config.info, finalCaps));

  // ext-apps treats these as one-shot notifications and warns (or throws in
  // strict mode) if their handlers are first installed after connect(). The
  // dispatcher buffers anything the host sends while the handshake and the
  // initial route are still creating the AppHandle.
  const lifecycle = mounted ? undefined : wireLifecycleCallbacks(app, config);
  const teardown = mounted
    ? new TeardownDispatcher(config.onTeardown)
    : wireTeardownLifecycle(app, config.onTeardown);

  const frame = mounted ? undefined : getFrameWindow();
  const parent = frame?.parent;
  const events = parent && createComposeEventClient(parent, frame);
  // Install the whole-resource session action synchronously before connect.
  // The dispatcher retains validated early actions until the handle exists.
  const viewerSession = config.viewerSession
    ? onViewerSession(events, config.viewerSession)
    : undefined;
  const transport = parent && new PostMessageTransport(parent, parent);
  try {
    if (transport) await app.connect(transport);
  } catch (error) {
    viewerSession?.dispose();
    events?.destroy();
    teardown.abort(error);
    throw error;
  }

  const hostCaps = app.getHostCapabilities();
  if (!hostCaps) {
    // Defensive: ext-apps guarantees this is set after connect() resolves,
    // but a malformed host could in theory skip the handshake response.
    const error = new MCPViewError(
      "HANDSHAKE_NO_CAPABILITIES",
      "ui/initialize handshake completed without host capabilities — the host response was malformed.",
    );
    viewerSession?.dispose();
    events?.destroy();
    teardown.abort(error);
    await transport?.close().catch(() => {});
    throw error;
  }
  const capabilities: McpUiHostCapabilities = Object.freeze({ ...hostCaps });

  // Host context: theme, styles, locale, displayMode, etc. Merged mutably
  // because `ui/notifications/host-context-changed` sends partial updates
  // the SDK applies on top of the snapshot.
  const autoTheme = config.autoTheme ?? true;
  let currentHostContext: McpUiHostContext = { ...(app.getHostContext() ?? {}) };

  if (autoTheme) applyHostContextSideEffects(currentHostContext);

  // Re-apply on host-context-changed. Using addEventListener (not
  // onhostcontextchanged) so we don't clobber user handlers they may wire
  // via `ctx.app.onhostcontextchanged = ...`. The listener is always wired
  // so `ctx.hostContext` stays current even when autoTheme=false.
  const onHostContextChanged = (params: McpUiHostContext) => {
    currentHostContext = { ...currentHostContext, ...params };
    if (autoTheme) applyHostContextSideEffects(currentHostContext);
  };
  app.addEventListener("hostcontextchanged", onHostContextChanged);

  // ext-apps' autoResize only measures in requestAnimationFrame, which
  // Chromium suspends in off-screen cross-origin frames; report size changes
  // from DOM mutations as well (see size-reporter.ts). A mounted session app
  // shares its shell's host and leaves sizing to the shell.
  const sizeEnv = !mounted && transport && config.autoResize !== false
    ? browserSizeReporterEnvironment()
    : undefined;
  const stopSizeReporter = sizeEnv
    ? installSizeReporter(config.root, (size) => app.sendSizeChanged(size), sizeEnv)
    : () => {};

  const router = new Router<S>(config.views, config.root, mounted?.signal);
  const toolRegistry = new ToolRegistry<S>(app);
  let handle: AppHandle<S> | undefined;
  let listening = true;
  const detachHost = () => {
    if (!listening) return;
    listening = false;
    app.removeEventListener("hostcontextchanged", onHostContextChanged);
    mounted?.signal.removeEventListener("abort", abortMount);
  };
  const abortMount = () => {
    detachHost();
    viewerSession?.dispose();
    // The next mount can use the same tool names while this view's hooks finish.
    try {
      toolRegistry.unregisterAll();
    } catch (error) {
      console.error(error);
    } finally {
      void (handle?.dispose() ?? router.dispose()).catch(console.error);
    }
  };

  try {
    mounted?.signal.addEventListener("abort", abortMount, { once: true });
    mounted?.signal.throwIfAborted();
    // Build the context. `navigate` and `callTool` close over `router` and
    // `app` respectively; the same object reference is reused for the whole
    // app lifetime, as documented in AppHandle.
    const state = (config.initialState ?? {}) as S;
    const ctx: AppContext<S> = {
      navigate: (name, args) => router.goto(name, args),
      callTool: (name, args): Promise<ToolResult> =>
        callServerToolGated(app, capabilities, name, args),
      sample: (args) => sampleGated(app, capabilities, args),
      capabilities,
      get hostContext() {
        return currentHostContext;
      },
      state,
      tools: toolRegistry,
      events,
      app,
    };
    toolRegistry.setContext(ctx);
    router.setContext(ctx);
    router.setToolRegistry(toolRegistry);

    await router.goto(config.initialView, config.initialArgs);
    mounted?.signal.throwIfAborted();

    let transportClosePromise: Promise<void> | undefined;
    const closeTransport = (): Promise<void> => {
      transportClosePromise ??= transport?.close() ?? Promise.resolve();
      return transportClosePromise;
    };
    const cleanup = async (): Promise<void> => {
      stopSizeReporter();
      viewerSession?.dispose();
      try {
        await router.dispose();
      } finally {
        detachHost();
        events?.destroy();
      }
    };
    handle = {
      ctx,
      events,
      get currentView() {
        return router.currentView;
      },
      navigate: (name, args) => router.goto(name, args),
      dispose: async () => {
        let cleanupError: unknown;
        try {
          await teardown.dispose();
        } catch (error) {
          cleanupError = error;
        }
        // Host teardown intentionally leaves the transport open long enough
        // for ext-apps to send its response. Manual disposal owns closure.
        await closeTransport();
        if (cleanupError !== undefined) throw cleanupError;
      },
    };
    teardown.activate(handle, cleanup);

    // The handle is now complete (including the initial route), so replay
    // early host notifications and serialise any arrivals during that replay.
    await lifecycle?.activate(handle);
    await viewerSession?.activate(handle);
    mounted?.signal.throwIfAborted();
    if (viewerSession) mounted?.ready(viewerSession.apply);
  } catch (err) {
    stopSizeReporter();
    detachHost();
    viewerSession?.dispose();
    events?.destroy();
    teardown.abort(err);
    if (mounted) await router.dispose().catch(console.error);
    await transport?.close().catch(() => {}); // best-effort, rethrowing
    throw err;
  }
  return handle;
}

/**
 * Apply the theme + CSS variables + font rules from a host context to the
 * document. Each call is narrow: only the fields present in `ctx` trigger
 * an application, so partial updates from `host-context-changed` can be
 * piped through directly.
 *
 * Exception à la policy "propagate errors" (spec §Error contract) :
 * ces helpers touchent le DOM ; un crash ici ne doit pas empêcher le
 * bootstrap/update d'aboutir, on préfère un warn visible.
 */
function applyHostContextSideEffects(ctx: McpUiHostContext): void {
  try {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
  } catch (err) {
    console.warn("[mcp-view] applyDocumentTheme failed:", err);
  }
  try {
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  } catch (err) {
    console.warn("[mcp-view] applyHostStyleVariables failed:", err);
  }
  try {
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  } catch (err) {
    console.warn("[mcp-view] applyHostFonts failed:", err);
  }
}

function validateConfig<S, TSession>(config: AppConfig<S, TSession>): void {
  if (!config.root) {
    throw new MCPViewError("INVALID_CONFIG_ROOT", "createMcpApp: `root` is required");
  }
  if (!config.views || Object.keys(config.views).length === 0) {
    throw new MCPViewError(
      "INVALID_CONFIG_VIEWS",
      "createMcpApp: `views` must contain at least one view",
    );
  }
  if (!config.initialView) {
    throw new MCPViewError(
      "INVALID_CONFIG_INITIAL_VIEW",
      "createMcpApp: `initialView` is required",
    );
  }
  if (!config.views[config.initialView]) {
    throw new MCPViewError(
      "ORPHAN_INITIAL_VIEW",
      `createMcpApp: initialView "${config.initialView}" is not a registered view. ` +
        `Registered: ${Object.keys(config.views).join(", ")}`,
      { initialView: config.initialView, registered: Object.keys(config.views) },
    );
  }
  for (const [name, view] of Object.entries(config.views)) {
    if (typeof view.render !== "function") {
      throw new MCPViewError(
        "MISSING_RENDER",
        `View "${name}" is missing a render function`,
        { view: name },
      );
    }
  }
}

/**
 * Resolve the iframe window used by `PostMessageTransport` and the optional
 * Compose event client. Split out for
 * test injection: tests can override `globalThis.window` before calling
 * `createMcpApp`.
 */
function getFrameWindow(): Window {
  // deno-lint-ignore no-explicit-any
  const w = (globalThis as any).window as Window | undefined;
  if (!w || !w.parent) {
    throw new MCPViewError(
      "NO_PARENT_WINDOW",
      "createMcpApp: no `window.parent` available. This SDK must run " +
        "inside an iframe hosted by an MCP Apps-compatible client.",
    );
  }
  return w;
}

/**
 * Build the ext-apps `AppOptions` payload from `AppConfig`. Returns
 * `undefined` when the user opted into nothing, so the caller can skip the
 * third constructor arg entirely and let the ext-apps default-parameter
 * assignment apply (`{ autoResize: true }`). Returning `{}` would silently
 * disable `autoResize` because ext-apps' constructor uses a default
 * parameter, not a per-field merge.
 *
 * When at least one option is set, we mirror the ext-apps defaults for the
 * other fields so that, for example, `{ strict: true }` doesn't accidentally
 * disable `autoResize`. The mirrored defaults are documented inline; if
 * ext-apps changes them in a future version, this list must move with it.
 */
function buildAppOptions<S, TSession>(
  config: AppConfig<S, TSession>,
): { strict?: boolean; allowUnsafeEval?: boolean; autoResize?: boolean } | undefined {
  const anySet = config.strict !== undefined ||
    config.allowUnsafeEval !== undefined ||
    config.autoResize !== undefined;
  if (!anySet) return undefined;

  // ext-apps 2.0.3 defaults (mirror these here so partial opt-ins don't
  // accidentally drop the unset fields):
  //   autoResize: true
  //   strict: false              (ext-apps warns instead of throwing)
  //   allowUnsafeEval: false     (ext-apps applies z.config({ jitless: true }))
  return {
    autoResize: config.autoResize ?? true,
    ...(config.strict !== undefined && { strict: config.strict }),
    ...(config.allowUnsafeEval !== undefined && { allowUnsafeEval: config.allowUnsafeEval }),
  };
}
