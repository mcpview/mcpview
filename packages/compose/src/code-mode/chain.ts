import type { CallToolResult } from "@modelcontextprotocol/client";
import type { SnippetCatalog, SnippetParameters } from "@mcpview/server/snippets";
import type { ViewComponentEventPorts } from "../core/types/components.ts";
import type { UiSyncRule } from "../core/types/sync-rules.ts";
import {
  parseSnippetSyncRule,
  SNIPPET_SYNC_META_KEY,
  snippetPorts,
  snippetSyncKey,
  supportsSnippetSync,
} from "./sync.ts";
import { SNIPPET_PANELS_META_KEY } from "./board.ts";
import {
  canonicalJson,
  deepFreeze,
  sha256Hex,
  type SnippetCallReceipt,
  type SnippetChainCompletion,
  type SnippetChainExecutionReceipt,
  type SnippetChainMode,
} from "./receipt.ts";
import { isSnippetName, type SnippetChainContext, type SnippetProvider } from "./providers.ts";
import { CodeModeError, POSSIBLE_EFFECTS_RECOVERY, withPossibleEffects } from "./errors.ts";
import {
  assertSandboxIsolation,
  encodeValue,
  resolveSandboxLimits,
  runProgram,
  type SandboxIsolation,
  type SandboxLimits,
} from "./sandbox.ts";
import { defaultSnippetView, readSnippetViews, type SnippetViewDeclaration } from "./views.ts";

type RecordValue = Record<string, unknown>;
/**
 * Selected native result, available only to the MCP App in result metadata.
 * `id` names the panel; it equals `receiptId` for the result's default view and is
 * `<receiptId>~<view name>` when the program selected another declared view.
 */
export interface SnippetPanelReceipt {
  id: string;
  receiptId: string;
  provider: string;
  name: string;
  title: string;
  result: CallToolResult;
  /** Declared widget view chosen with `api.panel(id, { view })`. */
  view?: SnippetViewDeclaration;
  events?: ViewComponentEventPorts;
}

/** Options of {@link createSnippetChain}. */
export interface SnippetChainOptions {
  /**
   * Where programs run. Defaults to `"worker"`, which keeps the host
   * responsive. Use `"inline"` explicitly in runtimes or bundles without
   * workers. An unavailable isolation fails here with `SANDBOX_UNAVAILABLE`.
   */
  readonly isolation?: SandboxIsolation;
  /** Override some limits of each program (see `CODE_MODE_LIMITS`). */
  readonly limits?: Partial<SandboxLimits>;
  /**
   * Wall-clock budget of each program in milliseconds: the name `limits.wallMs`
   * goes by in the host's own configuration. A positive safe integer, within the
   * range of `limits.wallMs`. Setting both is a `TypeError`: pass one.
   */
  readonly timeoutMs?: number;
  /**
   * Called once with the receipt of each completed execution (`code`, `saveAs`
   * and `replay`; not `listSaved`), after the program returned and, for `saveAs`,
   * after the store confirmed the write. It may return a {@link SnippetChainCompletion}
   * to add `receiptRef` and `_meta` to the result. When it throws, or returns
   * anything else, the execution fails with `RECEIPT_FAILED` and the result is
   * not returned: a host that records receipts never hands out an unrecorded one.
   */
  readonly onComplete?: (
    receipt: SnippetChainExecutionReceipt,
  ) => void | SnippetChainCompletion | Promise<void | SnippetChainCompletion>;
}

const maxNativeSize = 4 * 1024 * 1024;
const maxNativeBytes = 6 * 1024 * 1024;
const maxSavedChains = 64;
const maxPanelTitle = 120;
interface ExecutionStatus {
  dispatched: boolean;
  /** The catalog write was attempted: its outcome is unknown unless `saved`. */
  saving: boolean;
  /** The store confirmed the write. */
  saved: boolean;
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const providerErrors = new Map<string, readonly [detail: string, recovery: string]>([
  ["INVALID_INPUT", [
    "the provider rejected the input",
    "Check the input against the snippet's inputSchema from api.listSnippets",
  ]],
  ["ARTIFACT_UNAVAILABLE", [
    "the input artifact is unavailable",
    "Regenerate the artifact before retrying",
  ]],
  ["PROFILE_INVALID", [
    "the configured provider profile is invalid or unavailable",
    "Ask the operator to fix the provider profile; retrying will fail again",
  ]],
  ["UPSTREAM_ERROR", ["the upstream operation failed", "Retry once, then report the failure"]],
  ["TIMEOUT", ["the upstream operation timed out", "Retry once with a smaller input"]],
  ["UNAVAILABLE", ["the provider is unavailable", "Retry later"]],
]);

function providerError(provider: string, snippet: string, result: CallToolResult): CodeModeError {
  const data = result.structuredContent;
  const error = isRecord(data) ? data.error : undefined;
  const code = isRecord(error) && typeof error.code === "string" ? error.code : undefined;
  const known = code ? providerErrors.get(code) : undefined;
  const [detail, recovery] = known ??
    ["the provider reported an execution error", "Retry once, then report the failure"];
  return new CodeModeError("PROVIDER_ERROR", `Snippet ${snippet}: ${detail}`, recovery, {
    context: { provider, snippet, providerCode: known ? code! : "UNKNOWN" },
  });
}

function validateParams(input: unknown, shape?: SnippetParameters): RecordValue {
  if (!isRecord(input)) {
    throw new CodeModeError("PARAMS_INVALID", "Supply params as a JSON object", "Pass an object");
  }
  try {
    encodeValue(input, 8192);
  } catch {
    throw new CodeModeError(
      "PARAMS_INVALID",
      "params must be JSON of at most 8192 characters",
      "Pass fewer or smaller parameters",
      { context: { limit: 8192 } },
    );
  }
  if (shape) {
    const keys = Object.keys(input);
    if (
      keys.length !== Object.keys(shape).length ||
      keys.some((key) => {
        const value = input[key];
        const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        return !Object.hasOwn(shape, key) || shape[key] !== kind;
      })
    ) {
      throw new CodeModeError(
        "PARAMS_INVALID",
        "Replay parameters must match the saved key names and JSON types",
        "Pass the parameters listed by listSaved, with the same types",
      );
    }
  }
  return input;
}

/** Map a catalog failure to a coded error. Catalog messages are constant strings. */
function catalogError(error: unknown): unknown {
  if (error instanceof CodeModeError) return error;
  if (error instanceof TypeError || error instanceof RangeError || isCatalogError(error)) {
    const catalogCode = isCatalogError(error) ? error.code : error.name;
    return new CodeModeError(
      "CATALOG_ERROR",
      (error as Error).message,
      "Call listSaved, then replay an existing name",
      { context: { catalogCode } },
    );
  }
  return new CodeModeError(
    "CATALOG_ERROR",
    "The saved chain catalog failed",
    "Retry once, then report the failure",
  );
}

function isCatalogError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && error.name === "SnippetCatalogError" &&
    typeof (error as { code?: unknown }).code === "string";
}

/**
 * Await a catalog operation. A failure while the caller's signal is aborted is the
 * caller's cancellation and keeps its reason; any other failure, a store's own
 * `AbortError` included, is a catalog failure.
 */
async function fromCatalog<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw catalogError(error);
  }
}

/** The store may have written the chain even though the write was not confirmed. */
function saveFailed(): CodeModeError {
  return new CodeModeError(
    "SAVE_FAILED",
    "Failed to confirm that the chain was saved",
    "Call listSaved before saving again",
  );
}

const SAVED_RECOVERY = "The chain was saved. Call listSaved before saving it again";

/**
 * The cancellation exception: a DOMException named after the caller's reason, so
 * a host can tell a cancelled task from a failed one. Its message carries the
 * advice that structured fields cannot (a DOMException has no `effects`).
 */
function interrupted(reason: unknown, advice: readonly string[]): DOMException {
  const name = reason instanceof DOMException && reason.name === "TimeoutError"
    ? "TimeoutError"
    : "AbortError";
  return new DOMException(
    `[execute] INTERRUPTED: The chain was interrupted. Recovery: ${advice.join(". ")}.`,
    name,
  );
}

/**
 * Read `api.panel`'s second argument: a title string, or `{ title?, view? }` where
 * `view` names one of the views the receipt's result declares. Choosing the
 * result's default view keeps the receipt id as panel id.
 */
function parsePanelOptions(
  value: unknown,
  result: CallToolResult,
): { title?: string; view?: SnippetViewDeclaration } {
  if (value === undefined) return {};
  const options = typeof value === "string" ? { title: value } : value;
  if (
    !isRecord(options) ||
    !Object.keys(options).every((key) => key === "title" || key === "view")
  ) {
    throw new CodeModeError(
      "PANEL_INVALID",
      "Pass a panel title or { title, view }",
      "Pass a title string or an object with title and/or view",
    );
  }
  const { title, view } = options;
  if (title !== undefined && (typeof title !== "string" || title.length > maxPanelTitle)) {
    throw new CodeModeError(
      "PANEL_INVALID",
      `Panel titles may contain at most ${maxPanelTitle} characters`,
      "Shorten the title",
      { context: { maxTitleLength: maxPanelTitle } },
    );
  }
  if (view === undefined) return title === undefined ? {} : { title };
  const declared = readSnippetViews(result);
  const chosen = typeof view === "string" ? declared.find((item) => item.name === view) : undefined;
  if (!chosen) {
    const names = declared.map((item) => item.name);
    throw new CodeModeError(
      "PANEL_INVALID",
      `Unknown panel view. Declared views: ${JSON.stringify(names)}`,
      "Choose one of the views declared by receipt.views",
      { context: { declared: names } },
    );
  }
  const isDefault = defaultSnippetView(result)?.name === chosen.name;
  return {
    ...(title === undefined ? {} : { title }),
    ...(isDefault ? {} : { view: chosen }),
  };
}

function output(
  value: unknown,
  panels: SnippetPanelReceipt[] = [],
  saved?: string,
  sync: UiSyncRule[] = [],
  completion?: SnippetChainCompletion,
): CallToolResult {
  const visible = {
    value,
    panels: panels.map(({ result: _result, events: _events, view, ...panel }) => ({
      ...panel,
      ...(view ? { view: view.name } : {}),
    })),
    ...(saved === undefined ? {} : { saved }),
    ...(completion?.receiptRef === undefined ? {} : { receiptRef: completion.receiptRef }),
  };
  return {
    content: [{ type: "text", text: JSON.stringify(visible) }],
    structuredContent: visible,
    _meta: {
      ...completion?.meta,
      [SNIPPET_PANELS_META_KEY]: panels,
      ...(sync.length ? { [SNIPPET_SYNC_META_KEY]: sync } : {}),
    },
  };
}

/** Execute input from the MCP tool using trusted context supplied separately by the host. */
export type SnippetChainExecutor = (
  input: Record<string, unknown>,
  context?: SnippetChainContext,
) => Promise<CallToolResult>;

/**
 * Run JavaScript against host-configured snippet providers. Selected results stay
 * out of guest memory except for their declared JSON value. Supplying a catalog
 * enables named chains for calls with a trusted scope.
 *
 * Failures are {@link CodeModeError}s whose message reads
 * `[execute] CODE: detail. Recovery: hint.`; a caller abort rejects with a
 * DOMException. Once an upstream snippet call was dispatched, errors carry
 * `effects: "possible"` and never repeat guest, provider or transport text.
 *
 * @example
 * ```ts
 * const execute = createSnippetChain(providers, catalog, { isolation: "worker" });
 * const result = await execute({ code: "return 1;" }, { scope: "user-1" });
 * ```
 */
export function createSnippetChain(
  providers: ReadonlyMap<string, SnippetProvider>,
  catalog?: SnippetCatalog,
  options: SnippetChainOptions = {},
): SnippetChainExecutor {
  const isolation = options.isolation ?? "worker";
  assertSandboxIsolation(isolation);
  const { timeoutMs, onComplete } = options;
  if (timeoutMs !== undefined) {
    if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("timeoutMs must be a positive safe integer.");
    }
    if (options.limits?.wallMs !== undefined) {
      throw new TypeError("Set the wall-clock budget with timeoutMs or limits.wallMs, not both.");
    }
  }
  if (onComplete !== undefined && typeof onComplete !== "function") {
    throw new TypeError("onComplete must be a function.");
  }
  const limits = resolveSandboxLimits({
    ...options.limits,
    ...(timeoutMs === undefined ? {} : { wallMs: timeoutMs }),
  });
  const aliases = [...providers.keys()];
  // Keep admission state only while saves overlap. Persistent catalogs are read again
  // on the next save so a completed tenant leaves no resident quota state here.
  const activeSaves = new Map<string, {
    users: number;
    stored: Promise<Set<string>>;
    saving: Set<string>;
  }>();

  async function execute(
    code: string,
    params: RecordValue,
    context: SnippetChainContext,
    status: ExecutionStatus,
  ) {
    const receipts = new Map<string, SnippetPanelReceipt>();
    const selected = new Map<string, SnippetPanelReceipt>();
    const exposedPorts = new Map<string, ViewComponentEventPorts | undefined>();
    const sync = new Map<string, UiSyncRule>();
    const calls: SnippetCallReceipt[] = [];
    const startedAt = new Date().toISOString();
    let totalBytes = 0;
    const value = await runProgram(
      code,
      params,
      async (operation, args, signal, stopped) => {
        signal.throwIfAborted();
        const [first, second, input] = args;
        if (operation === "panel") {
          const receipt = typeof first === "string" ? receipts.get(first) : undefined;
          if (!receipt || args.length > 2) {
            throw new CodeModeError(
              "PANEL_INVALID",
              "Select a receipt returned by api.runSnippet in this execution",
              "Pass receipt.id from this run",
            );
          }
          const { title, view } = parsePanelOptions(second, receipt.result);
          const id = view ? `${receipt.id}~${view.name}` : receipt.id;
          selected.set(id, {
            ...receipt,
            id,
            title: title ?? view?.title ?? receipt.title,
            ...(view ? { view } : {}),
          });
          exposedPorts.set(id, receipt.events);
          return id;
        }
        if (operation === "sync") {
          const rule = args.length === 1 ? parseSnippetSyncRule(first) : undefined;
          if (!rule || !supportsSnippetSync(rule, exposedPorts)) {
            throw new CodeModeError(
              "SYNC_INVALID",
              "Sync requires distinct selected panel receipts and their declared event and action",
              "Select both panels first, then use the source's declared event and the target's declared action",
            );
          }
          sync.set(snippetSyncKey(rule), rule);
          return null;
        }
        const provider = typeof first === "string" ? providers.get(first) : undefined;
        if (!provider) {
          throw new CodeModeError(
            "PROVIDER_UNKNOWN",
            "No snippet provider is configured under this alias",
            "Use one of the configured provider aliases",
            { context: { available: aliases } },
          );
        }
        const alias = first as string;
        const callProvider = async (
          tool: "list_snippets" | "run_snippet",
          args: RecordValue,
        ): Promise<CallToolResult> => {
          // Any provider call may have effects, and its text may echo into guest
          // errors: redact from here on, not only after runSnippet.
          // Reading `provider.names` may have held the event loop past the wall
          // deadline: check the clock right before the provider can act.
          if (stopped()) throw signal.reason;
          status.dispatched = true;
          try {
            return await provider.call(tool, args, signal, context);
          } catch {
            signal.throwIfAborted();
            // Provider and transport errors, typed or not, may carry credentials or
            // paths: keep only the fact.
            throw new CodeModeError(
              "PROVIDER_UNAVAILABLE",
              `The ${alias} provider could not complete the request`,
              // The request was sent: the provider may have acted before the failure.
              "Check whether the operation took effect before retrying; the failure may be transient",
              { context: { provider: alias } },
            );
          }
        };
        if (operation === "listSnippets" && args.length === 1) {
          const catalog = await callProvider("list_snippets", {});
          signal.throwIfAborted();
          const snippets = isRecord(catalog.structuredContent)
            ? catalog.structuredContent.snippets
            : undefined;
          if (catalog.isError || !Array.isArray(snippets)) {
            throw new CodeModeError(
              "PROVIDER_UNAVAILABLE",
              `The ${alias} provider could not list its snippets`,
              "Retry once; the failure may be transient",
              { context: { provider: alias } },
            );
          }
          return snippets.filter((item) =>
            isRecord(item) && typeof item.name === "string" && provider.names.includes(item.name)
          ).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
        }
        if (operation !== "runSnippet" || args.length !== 3 || !isRecord(input)) {
          throw new CodeModeError(
            "ARGUMENT_INVALID",
            "Call api.runSnippet(provider, name, input) with an input object, or api.listSnippets(provider)",
            "Pass exactly the documented arguments",
          );
        }
        if (typeof second !== "string" || !provider.names.includes(second)) {
          throw new CodeModeError(
            "SNIPPET_NOT_APPROVED",
            "The requested snippet is not approved for this provider",
            "Call api.listSnippets(provider) and use one of its names",
            { context: { provider: alias, allowed: [...provider.names] } },
          );
        }
        const callStarted = performance.now();
        const result = await callProvider("run_snippet", { name: second, input });
        const durationMs = Math.max(0, Math.round(performance.now() - callStarted));
        signal.throwIfAborted();
        if (result.isError) throw providerError(alias, second, result);
        if (
          !isRecord(result.structuredContent) || !Object.hasOwn(result.structuredContent, "value")
        ) {
          throw new CodeModeError(
            "PROVIDER_RESULT_INVALID",
            `Snippet ${second} returned an invalid result`,
            "Report the provider bug; retrying will fail again",
            { context: { provider: alias, snippet: second } },
          );
        }
        const value = result.structuredContent.value;
        const tooLarge = (limit: number) =>
          new CodeModeError(
            "RECEIPT_TOO_LARGE",
            `Snippet ${second} returned more than the board accepts`,
            "Select smaller results or fewer panels",
            { context: { provider: alias, snippet: second, limit } },
          );
        try {
          encodeValue(value, limits.valueLength);
        } catch {
          throw tooLarge(limits.valueLength);
        }
        let receiptSize: number;
        try {
          receiptSize = new TextEncoder().encode(encodeValue(result, maxNativeSize)).byteLength;
        } catch {
          throw tooLarge(maxNativeSize);
        }
        totalBytes += receiptSize;
        if (totalBytes > maxNativeBytes) throw tooLarge(maxNativeBytes);
        const id = crypto.randomUUID();
        if (onComplete) {
          const [inputSha256, outputValueSha256, nativeResultSha256] = await Promise.all([
            sha256Hex(canonicalJson(input)),
            sha256Hex(canonicalJson(value)),
            sha256Hex(canonicalJson(result)),
          ]);
          signal.throwIfAborted();
          calls.push({
            seq: calls.length + 1,
            receiptId: id,
            provider: alias,
            name: second,
            inputSha256,
            outputValueSha256,
            nativeResultSha256,
            nativeBytes: receiptSize,
            durationMs,
          });
        }
        const events = snippetPorts(provider.events, second);
        receipts.set(id, {
          id,
          receiptId: id,
          provider: alias,
          name: second,
          title: second,
          result,
          ...(events ? { events } : {}),
        });
        const views = readSnippetViews(result).map(({ name, title }) => ({
          name,
          ...(title === undefined ? {} : { title }),
        }));
        return views.length ? { id, value, views } : { id, value };
      },
      context.signal,
      { isolation, limits },
    );
    return {
      value,
      panels: [...selected.values()],
      sync: [...sync.values()],
      code,
      params,
      startedAt,
      completedAt: new Date().toISOString(),
      calls,
    };
  }

  /**
   * Build the receipt of a completed execution and give it to `onComplete`. The hook's
   * failure is a coded error that never repeats its text, which may hold paths or secrets.
   */
  async function complete(
    result: Awaited<ReturnType<typeof execute>>,
    mode: SnippetChainMode,
    names: { savedAs?: string; replayedName?: string },
    signal?: AbortSignal,
  ): Promise<SnippetChainCompletion | undefined> {
    if (!onComplete) return undefined;
    const failed = (reason: string, detail: string, recovery: string) =>
      new CodeModeError("RECEIPT_FAILED", detail, recovery, { context: { reason, mode } });
    let completion: void | SnippetChainCompletion;
    try {
      const paramsJson = canonicalJson(result.params);
      const returnJson = canonicalJson(result.value ?? null);
      const [codeSha256, paramsSha256, returnValueSha256] = await Promise.all([
        sha256Hex(result.code),
        sha256Hex(paramsJson),
        sha256Hex(returnJson),
      ]);
      const receipt: SnippetChainExecutionReceipt = deepFreeze({
        executionId: crypto.randomUUID(),
        mode,
        ...(names.savedAs === undefined ? {} : { savedAs: names.savedAs }),
        ...(names.replayedName === undefined ? {} : { replayedName: names.replayedName }),
        startedAt: result.startedAt,
        completedAt: result.completedAt,
        code: result.code,
        codeSha256,
        params: JSON.parse(paramsJson),
        paramsSha256,
        returnValue: JSON.parse(returnJson),
        returnValueSha256,
        calls: result.calls.map((call) => ({ ...call })),
        panels: result.panels.map(({ result: _result, events: _events, ...panel }) =>
          structuredClone(panel)
        ),
        sync: structuredClone(result.sync),
      });
      completion = await onComplete(receipt);
    } catch {
      if (signal?.aborted) throw signal.reason;
      throw failed(
        "hook_failed",
        "The execution receipt could not be recorded",
        "Check the receipt store, then rerun the chain",
      );
    }
    signal?.throwIfAborted();
    if (completion === undefined) return undefined;
    const meta = isRecord(completion) ? completion.meta : undefined;
    const receiptRef = isRecord(completion) ? completion.receiptRef : undefined;
    if (
      !isRecord(completion) ||
      Object.keys(completion).some((key) => key !== "receiptRef" && key !== "meta") ||
      (receiptRef !== undefined && (typeof receiptRef !== "string" || receiptRef === "")) ||
      (meta !== undefined && !isRecord(meta))
    ) {
      throw failed(
        "completion_invalid",
        "onComplete must return nothing or { receiptRef?, meta? }",
        "Fix the host's onComplete; retrying will fail again",
      );
    }
    if (
      meta &&
      (Object.hasOwn(meta, SNIPPET_PANELS_META_KEY) || Object.hasOwn(meta, SNIPPET_SYNC_META_KEY))
    ) {
      throw failed(
        "meta_reserved",
        "onComplete meta may not set a key that Code Mode owns",
        "Fix the host's onComplete; retrying will fail again",
      );
    }
    return completion;
  }

  async function call(input: RecordValue, context: SnippetChainContext, status: ExecutionStatus) {
    const { signal, scope } = context;
    signal?.throwIfAborted();
    if (!isRecord(input)) {
      throw new CodeModeError(
        "INVALID_INPUT",
        "Supply execute inputs as a JSON object",
        "Pass an object with code, replay or listSaved",
      );
    }
    const has = (key: string) => Object.hasOwn(input, key);
    const keysAllowed = (...keys: string[]) =>
      Object.keys(input).every((key) => keys.includes(key));
    if (has("code") && !has("saveAs") && keysAllowed("code", "params")) {
      if (typeof input.code !== "string") {
        throw new CodeModeError(
          "INVALID_INPUT",
          "Supply code as a JavaScript function body",
          "Pass code as a string",
        );
      }
      const result = await execute(
        input.code,
        validateParams(input.params === undefined ? {} : input.params),
        context,
        status,
      );
      signal?.throwIfAborted();
      const completion = await complete(result, "code", {}, signal);
      return output(result.value, result.panels, undefined, result.sync, completion);
    }
    if (!catalog || typeof scope !== "string" || !scope.trim()) {
      throw new CodeModeError(
        "SAVED_CHAINS_UNAVAILABLE",
        "Saved chains require a configured catalog and a trusted scope",
        "Run the code directly, without saveAs, replay or listSaved",
      );
    }
    if (input.listSaved === true && keysAllowed("listSaved")) {
      const snippets = await fromCatalog(catalog.list(scope), signal);
      signal?.throwIfAborted();
      return output({ snippets });
    }
    if (isSnippetName(input.replay) && keysAllowed("replay", "params")) {
      const result = await fromCatalog(
        catalog.run(
          scope,
          input.replay,
          input.params === undefined ? {} : input.params,
          {
            validate: validateParams,
            execute: (code, params) => execute(code, params, context, status),
          },
        ),
        signal,
      );
      signal?.throwIfAborted();
      const completion = await complete(result, "replay", { replayedName: input.replay }, signal);
      return output(result.value, result.panels, undefined, result.sync, completion);
    }
    if (
      typeof input.code !== "string" || !has("saveAs") || !keysAllowed("code", "saveAs", "params")
    ) {
      throw new CodeModeError(
        "INVALID_INPUT",
        "Supply code, replay, or listSaved",
        "Pass exactly one of code (optionally with saveAs and params), replay (with params) or listSaved",
      );
    }
    const name = input.saveAs;
    if (!isSnippetName(name)) {
      throw new CodeModeError(
        "SAVE_NAME_INVALID",
        "Supply a nonempty saved chain name of up to 256 UTF-8 bytes without surrounding whitespace",
        "Use a shorter, trimmed name",
        { context: { maxBytes: 256 } },
      );
    }
    const params = validateParams(input.params === undefined ? {} : input.params);
    const keys = Object.keys(params);
    if (keys.length > 32 || keys.some((key) => new TextEncoder().encode(key).byteLength > 128)) {
      throw new CodeModeError(
        "PARAMS_INVALID",
        "Saved chain parameter contract exceeds its size limit",
        "Use at most 32 parameters with names of up to 128 bytes",
        { context: { maxKeys: 32, maxKeyBytes: 128 } },
      );
    }
    let usage = activeSaves.get(scope);
    if (!usage) {
      usage = {
        users: 0,
        stored: fromCatalog(catalog.list(scope)).then((entries) =>
          new Set(entries.map((entry) => entry.name))
        ),
        saving: new Set(),
      };
      activeSaves.set(scope, usage);
    }
    usage.users++;
    let reserved = false;
    try {
      const savedNames = await fromCatalog(usage.stored, signal);
      signal?.throwIfAborted();
      if (usage.saving.has(name)) {
        throw new CodeModeError(
          "SAVE_NAME_CONFLICT",
          "A save for this chain is already in progress",
          "Wait for it to finish, then call listSaved",
        );
      }
      if (!savedNames.has(name)) {
        if (savedNames.size >= maxSavedChains) {
          throw new CodeModeError(
            "SAVE_CATALOG_FULL",
            "The saved chain catalog is full",
            "Reuse an existing name, or run the code without saveAs",
            { context: { max: maxSavedChains } },
          );
        }
        savedNames.add(name);
        reserved = true;
      }
      // Serialize writes to this name within an executor, without blocking other names.
      usage.saving.add(name);
      try {
        if (!reserved) {
          const previous = await fromCatalog(catalog.inspect(scope, name), signal);
          if (previous.code !== input.code) {
            throw new CodeModeError(
              "SAVE_NAME_CONFLICT",
              "Snippet name already in use",
              "Pick another name, or replay the saved chain",
            );
          }
          validateParams(params, previous.parameters);
        }
        signal?.throwIfAborted();
        const result = await execute(input.code, params, context, status);
        signal?.throwIfAborted();
        const ref = catalog.recordSuccess(scope, input.code, params);
        status.saving = true;
        const saved = await catalog.save(scope, ref, name);
        status.saved = true;
        // The name stays counted: the chain exists even if the caller gave up meanwhile.
        reserved = false;
        // A confirmed write after the caller aborted is not a success the caller waited for.
        if (signal?.aborted) throw signal.reason;
        const completion = await complete(result, "saveAs", { savedAs: saved.name }, signal);
        return output(result.value, result.panels, saved.name, result.sync, completion);
      } finally {
        usage.saving.delete(name);
        if (reserved) savedNames.delete(name);
      }
    } finally {
      if (--usage.users === 0) activeSaves.delete(scope);
    }
  }

  return async (input, context = {}) => {
    const status: ExecutionStatus = { dispatched: false, saving: false, saved: false };
    try {
      return await call(input, context, status);
    } catch (error) {
      const signal = context.signal;
      if (error instanceof CodeModeError && error.code === "RECEIPT_FAILED") {
        // The program ran (and a saveAs was confirmed) before the hook failed.
        const reported = status.saved
          ? new CodeModeError(error.code, error.detail, SAVED_RECOVERY, {
            context: { ...error.context, saved: true },
          })
          : error;
        throw status.dispatched ? withPossibleEffects(reported) : reported;
      }
      if (status.saving) {
        // A catalog write was attempted: classify it before the exception type, since a
        // store may fail with a DOMException (a lost acknowledgement). Say to look before
        // retrying. Only a write the store confirmed is reported as saved.
        if (status.saved && signal?.aborted) {
          throw interrupted(signal.reason, [
            SAVED_RECOVERY,
            ...(status.dispatched ? [POSSIBLE_EFFECTS_RECOVERY] : []),
          ]);
        }
        throw status.dispatched ? withPossibleEffects(saveFailed()) : saveFailed();
      }
      if (!status.dispatched) {
        if (error instanceof CodeModeError || error instanceof DOMException) throw error;
        // The caller's own reason, whatever its type.
        if (signal?.aborted) throw signal.reason;
        throw new CodeModeError(
          "EXECUTION_FAILED",
          "The chain failed before calling any provider",
          "Retry once, then report the failure",
        );
      }
      if (signal?.aborted) throw interrupted(signal.reason, [POSSIBLE_EFFECTS_RECOVERY]);
      if (error instanceof CodeModeError) {
        // After a dispatch, guest text might echo upstream values: keep only the kind.
        throw withPossibleEffects(
          error.code === "GUEST_ERROR"
            ? new CodeModeError(
              "GUEST_ERROR",
              `The program threw ${error.context.name ?? "an exception"}`,
              error.recovery,
              { context: error.context },
            )
            : error,
        );
      }
      throw withPossibleEffects(
        new CodeModeError(
          "EXECUTION_FAILED",
          "The chain failed after calling a provider",
          "Report the failure",
        ),
      );
    }
  };
}
