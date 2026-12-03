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
import { isSnippetName, type SnippetChainContext, type SnippetProvider } from "./providers.ts";
import { encodeValue, runProgram, type RunProgramOptions } from "./sandbox.ts";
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

/** Recorded inputs, outputs, and cryptographic digests for one snippet invocation. */
export interface SnippetCallReceipt {
  readonly seq: number;
  readonly receiptId: string;
  readonly provider: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly inputSha256: string;
  readonly outputValue: unknown;
  readonly outputValueSha256: string;
  readonly nativeResultSha256: string;
  readonly nativeBytes: number;
  readonly durationMs: number;
}

/** Structured execution receipt passed to {@linkcode SnippetChainOptions.onComplete}. */
export interface SnippetChainExecutionReceipt {
  readonly executionId: string;
  readonly mode: "code" | "replay" | "saveAs";
  readonly savedAs?: string;
  readonly replayedName?: string;
  readonly scope?: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly code: string;
  readonly codeSha256: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly paramsSha256: string;
  readonly returnValue: unknown;
  readonly returnValueSha256: string;
  readonly calls: readonly SnippetCallReceipt[];
  readonly panels: readonly {
    readonly id: string;
    readonly receiptId: string;
    readonly provider: string;
    readonly name: string;
    readonly title: string;
    readonly view?: SnippetViewDeclaration;
    readonly events?: ViewComponentEventPorts;
  }[];
  readonly sync: readonly UiSyncRule[];
}

/** Optional metadata returned by `onComplete` to enrich the completed tool result. */
export interface SnippetChainCompletionEnrichment {
  readonly receiptRef?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** Execution limits and completion hook for a snippet chain executor. */
export interface SnippetChainOptions extends RunProgramOptions {
  readonly maxNativeSize?: number;
  readonly maxNativeBytes?: number;
  readonly onComplete?: (
    receipt: SnippetChainExecutionReceipt,
  ) =>
    | void
    | Promise<void>
    | SnippetChainCompletionEnrichment
    | Promise<SnippetChainCompletionEnrichment | void>;
}

const textEncoder = new TextEncoder();
const maxNativeSize = 4 * 1024 * 1024;
const maxNativeBytes = 6 * 1024 * 1024;
const maxSavedChains = 64;
const afterDispatch =
  "One or more upstream operations may have completed. Check their effects before replaying the chain.";
interface ExecutionStatus {
  dispatched: boolean;
  saving: boolean;
  diagnostic?: string;
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveSafeInteger(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive safe integer.`);
  }
  return value;
}

function optionalPositiveSafeInteger(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive safe integer.`);
  }
  return value;
}

async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const providerErrors = new Map([
  ["INVALID_INPUT", "Check the snippet input against its declared schema."],
  ["ARTIFACT_UNAVAILABLE", "The input artifact is unavailable. Regenerate it before retrying."],
  ["PROFILE_INVALID", "The configured provider profile is invalid or unavailable."],
  ["UPSTREAM_ERROR", "The upstream operation failed."],
  ["TIMEOUT", "The upstream operation timed out."],
]);

function providerError(result: CallToolResult): string {
  const data = result.structuredContent;
  const error = isRecord(data) ? data.error : undefined;
  const code = isRecord(error) ? error.code : undefined;
  return (typeof code === "string" ? providerErrors.get(code) : undefined) ??
    "The provider reported an execution error.";
}

function validateParams(input: unknown, shape?: SnippetParameters): RecordValue {
  if (!isRecord(input)) throw new Error("Supply params as a JSON object.");
  encodeValue(input, 8192);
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
      throw new Error("Replay parameters must match the saved key names and JSON types.");
    }
  }
  return input;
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
    throw new Error("Pass a panel title or { title, view }.");
  }
  const { title, view } = options;
  if (title !== undefined && (typeof title !== "string" || title.length > 120)) {
    throw new Error("Panel titles may contain at most 120 characters.");
  }
  if (view === undefined) return title === undefined ? {} : { title };
  const declared = readSnippetViews(result);
  const chosen = typeof view === "string" ? declared.find((item) => item.name === view) : undefined;
  if (!chosen) {
    throw new Error(
      `Unknown panel view. Declared views: ${JSON.stringify(declared.map((item) => item.name))}.`,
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
  enrichment?: SnippetChainCompletionEnrichment,
): CallToolResult {
  const receiptRef = typeof enrichment?.receiptRef === "string" && enrichment.receiptRef.length > 0
    ? enrichment.receiptRef
    : undefined;
  const extraMeta = isRecord(enrichment?.meta)
    ? Object.fromEntries(
      Object.entries(enrichment.meta).filter(
        ([key]) => key !== SNIPPET_PANELS_META_KEY && key !== SNIPPET_SYNC_META_KEY,
      ),
    )
    : undefined;
  const visible = {
    value,
    panels: panels.map(({ result: _result, events: _events, view, ...panel }) => ({
      ...panel,
      ...(view ? { view: view.name } : {}),
    })),
    ...(saved === undefined ? {} : { saved }),
    ...(receiptRef === undefined ? {} : { receiptRef }),
  };
  return {
    content: [{ type: "text", text: JSON.stringify(visible) }],
    structuredContent: visible,
    _meta: {
      ...extraMeta,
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
 */
export function createSnippetChain(
  providers: ReadonlyMap<string, SnippetProvider>,
  catalog?: SnippetCatalog,
  options: SnippetChainOptions = {},
): SnippetChainExecutor {
  const timeoutMs = optionalPositiveSafeInteger("timeoutMs", options.timeoutMs);
  const cpuTimeoutMs = optionalPositiveSafeInteger("cpuTimeoutMs", options.cpuTimeoutMs);
  const maxOperations = optionalPositiveSafeInteger("maxOperations", options.maxOperations);
  const maxValueLength = optionalPositiveSafeInteger("maxValueLength", options.maxValueLength);
  const maxCodeLength = optionalPositiveSafeInteger("maxCodeLength", options.maxCodeLength);
  const sandboxOptions: RunProgramOptions = {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(cpuTimeoutMs === undefined ? {} : { cpuTimeoutMs }),
    ...(maxOperations === undefined ? {} : { maxOperations }),
    ...(maxValueLength === undefined ? {} : { maxValueLength }),
    ...(maxCodeLength === undefined ? {} : { maxCodeLength }),
  };
  const nativeBytesLimit = positiveSafeInteger(
    "maxNativeBytes",
    options.maxNativeBytes,
    maxNativeBytes,
  );
  const nativeSizeLimit = positiveSafeInteger(
    "maxNativeSize",
    options.maxNativeSize,
    Math.min(maxNativeSize, nativeBytesLimit),
  );
  if (nativeSizeLimit > nativeBytesLimit) {
    throw new TypeError("maxNativeSize must not exceed maxNativeBytes.");
  }
  if (options.onComplete !== undefined && typeof options.onComplete !== "function") {
    throw new TypeError("onComplete must be a function.");
  }
  const onComplete = options.onComplete;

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
    const executionId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const paramsJson = encodeValue(params, 8192);
    const paramsSnapshot = JSON.parse(paramsJson) as RecordValue;
    const receipts = new Map<string, SnippetPanelReceipt>();
    const selected = new Map<string, SnippetPanelReceipt>();
    const exposedPorts = new Map<string, ViewComponentEventPorts | undefined>();
    const sync = new Map<string, UiSyncRule>();
    const calls: SnippetCallReceipt[] = [];
    let totalBytes = 0;
    const value = await runProgram(
      code,
      params,
      async (operation, args, signal) => {
        signal.throwIfAborted();
        const [first, second, input] = args;
        if (operation === "panel") {
          const receipt = typeof first === "string" ? receipts.get(first) : undefined;
          if (!receipt || args.length > 2) throw new Error("Select a receipt from this execution.");
          let options: ReturnType<typeof parsePanelOptions>;
          try {
            options = parsePanelOptions(second, receipt.result);
          } catch (error) {
            // Panel errors name only provider-declared views: safe to surface verbatim.
            status.diagnostic = error instanceof Error ? error.message : "Invalid panel options.";
            throw new Error(status.diagnostic);
          }
          const { title, view } = options;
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
            status.diagnostic =
              "Sync requires distinct selected panel receipts and their declared event and action.";
            throw new Error(status.diagnostic);
          }
          const key = snippetSyncKey(rule);
          sync.set(key, rule);
          return null;
        }
        const provider = typeof first === "string" ? providers.get(first) : undefined;
        if (!provider) throw new Error("Unknown snippet provider.");
        if (operation === "listSnippets" && args.length === 1) {
          const catalog = await provider.call("list_snippets", {}, signal, context);
          signal.throwIfAborted();
          const snippets = isRecord(catalog.structuredContent)
            ? catalog.structuredContent.snippets
            : undefined;
          if (catalog.isError || !Array.isArray(snippets)) {
            throw new Error("Provider snippet catalog is unavailable.");
          }
          return snippets.filter((item) =>
            isRecord(item) && typeof item.name === "string" && provider.names.includes(item.name)
          ).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
        }
        if (
          operation !== "runSnippet" || args.length !== 3 || typeof second !== "string" ||
          !provider.names.includes(second) || !isRecord(input)
        ) {
          throw new Error("Choose an approved named snippet and supply its input object.");
        }
        const inputJson = encodeValue(input, maxValueLength);
        const inputSnapshot = JSON.parse(inputJson) as RecordValue;
        const inputSha256 = await sha256Hex(inputJson);
        signal.throwIfAborted();
        const callStartedAt = performance.now();
        status.dispatched = true;
        status.diagnostic = undefined;
        const result = await provider.call(
          "run_snippet",
          { name: second, input },
          signal,
          context,
        );
        signal.throwIfAborted();
        if (result.isError) {
          status.diagnostic = `Snippet ${second}: ${providerError(result)}`;
          throw new Error(status.diagnostic);
        }
        if (
          !isRecord(result.structuredContent) || !Object.hasOwn(result.structuredContent, "value")
        ) {
          status.diagnostic = `Snippet ${second} returned an invalid result.`;
          throw new Error(status.diagnostic);
        }
        const durationMs = Math.max(0, Math.round(performance.now() - callStartedAt));
        const value = result.structuredContent.value;
        const outputValueJson = encodeValue(value, maxValueLength);
        const nativeEncodedBytes = textEncoder.encode(encodeValue(result, nativeSizeLimit));
        const nativeBytes = nativeEncodedBytes.byteLength;
        totalBytes += nativeBytes;
        if (totalBytes > nativeBytesLimit) {
          throw new Error("Native snippet receipts exceed the board size limit.");
        }
        const [outputValueSha256, nativeResultSha256] = await Promise.all([
          sha256Hex(outputValueJson),
          sha256Hex(nativeEncodedBytes),
        ]);
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        const events = snippetPorts(provider.events, second);
        receipts.set(id, {
          id,
          receiptId: id,
          provider: first as string,
          name: second,
          title: second,
          result,
          ...(events ? { events } : {}),
        });
        calls.push({
          seq: calls.length + 1,
          receiptId: id,
          provider: first as string,
          name: second,
          input: inputSnapshot,
          inputSha256,
          outputValue: JSON.parse(outputValueJson),
          outputValueSha256,
          nativeResultSha256,
          nativeBytes,
          durationMs,
        });
        const views = readSnippetViews(result).map(({ name, title }) => ({
          name,
          ...(title === undefined ? {} : { title }),
        }));
        return views.length ? { id, value, views } : { id, value };
      },
      context.signal,
      sandboxOptions,
    );
    const completedAt = new Date().toISOString();
    const returnValueJson = encodeValue(value, maxValueLength);
    const [codeSha256, paramsSha256, returnValueSha256] = await Promise.all([
      sha256Hex(code),
      sha256Hex(paramsJson),
      sha256Hex(returnValueJson),
    ]);
    return {
      executionId,
      startedAt,
      completedAt,
      code,
      codeSha256,
      params: paramsSnapshot,
      paramsSha256,
      value,
      returnValue: JSON.parse(returnValueJson) as unknown,
      returnValueSha256,
      calls,
      panels: [...selected.values()],
      sync: [...sync.values()],
    };
  }

  async function complete(
    result: Awaited<ReturnType<typeof execute>>,
    details: {
      mode: "code" | "replay" | "saveAs";
      savedAs?: string;
      replayedName?: string;
      scope?: string;
    },
    signal?: AbortSignal,
  ): Promise<SnippetChainCompletionEnrichment | undefined> {
    signal?.throwIfAborted();
    if (!onComplete) return undefined;
    const receipt: SnippetChainExecutionReceipt = {
      executionId: result.executionId,
      mode: details.mode,
      ...(details.savedAs === undefined ? {} : { savedAs: details.savedAs }),
      ...(details.replayedName === undefined ? {} : { replayedName: details.replayedName }),
      ...(details.scope === undefined ? {} : { scope: details.scope }),
      startedAt: result.startedAt,
      completedAt: result.completedAt,
      code: result.code,
      codeSha256: result.codeSha256,
      params: result.params,
      paramsSha256: result.paramsSha256,
      returnValue: result.returnValue,
      returnValueSha256: result.returnValueSha256,
      calls: result.calls,
      panels: result.panels.map(({ result: _result, ...panel }) => panel),
      sync: result.sync.map((rule) => ({ ...rule })),
    };
    const enrichment = await onComplete(receipt);
    signal?.throwIfAborted();
    return isRecord(enrichment) ? (enrichment as SnippetChainCompletionEnrichment) : undefined;
  }

  async function call(input: RecordValue, context: SnippetChainContext, status: ExecutionStatus) {
    const { signal, scope } = context;
    signal?.throwIfAborted();
    if (!isRecord(input)) throw new Error("Supply execute inputs as a JSON object.");
    const has = (key: string) => Object.hasOwn(input, key);
    const keysAllowed = (...keys: string[]) =>
      Object.keys(input).every((key) => keys.includes(key));
    if (has("code") && !has("saveAs") && keysAllowed("code", "params")) {
      if (typeof input.code !== "string") throw new Error("Supply a JavaScript function body.");
      const result = await execute(
        input.code,
        validateParams(input.params === undefined ? {} : input.params),
        context,
        status,
      );
      signal?.throwIfAborted();
      const enrichment = await complete(result, { mode: "code", scope }, signal);
      return output(result.value, result.panels, undefined, result.sync, enrichment);
    }
    if (!catalog || typeof scope !== "string" || !scope.trim()) {
      throw new Error("Saved chains require a configured catalog and a trusted scope.");
    }
    if (input.listSaved === true && keysAllowed("listSaved")) {
      const snippets = await catalog.list(scope);
      signal?.throwIfAborted();
      return output({ snippets });
    }
    if (isSnippetName(input.replay) && keysAllowed("replay", "params")) {
      const result = await catalog.run(
        scope,
        input.replay,
        input.params === undefined ? {} : input.params,
        {
          validate: validateParams,
          execute: (code, params) => execute(code, params, context, status),
        },
      );
      signal?.throwIfAborted();
      const enrichment = await complete(
        result,
        { mode: "replay", replayedName: input.replay, scope },
        signal,
      );
      return output(result.value, result.panels, undefined, result.sync, enrichment);
    }
    if (
      typeof input.code !== "string" || !has("saveAs") || !keysAllowed("code", "saveAs", "params")
    ) {
      throw new Error("Supply code, replay, or listSaved.");
    }
    const name = input.saveAs;
    if (!isSnippetName(name)) {
      throw new Error(
        "Supply a nonempty saved chain name of up to 256 UTF-8 bytes without surrounding whitespace.",
      );
    }
    const params = validateParams(input.params === undefined ? {} : input.params);
    const keys = Object.keys(params);
    if (keys.length > 32 || keys.some((key) => new TextEncoder().encode(key).byteLength > 128)) {
      throw new Error("Saved chain parameter contract exceeds its size limit.");
    }
    let usage = activeSaves.get(scope);
    if (!usage) {
      usage = {
        users: 0,
        stored: catalog.list(scope).then((entries) => new Set(entries.map((entry) => entry.name))),
        saving: new Set(),
      };
      activeSaves.set(scope, usage);
    }
    usage.users++;
    let reserved = false;
    try {
      const savedNames = await usage.stored;
      signal?.throwIfAborted();
      if (usage.saving.has(name)) throw new Error("A save for this chain is already in progress.");
      if (!savedNames.has(name)) {
        if (savedNames.size >= maxSavedChains) throw new Error("The saved chain catalog is full.");
        savedNames.add(name);
        reserved = true;
      }
      // Serialize writes to this name within an executor, without blocking other names.
      usage.saving.add(name);
      try {
        if (!reserved) {
          const previous = await catalog.inspect(scope, name);
          if (previous.code !== input.code) throw new Error("Snippet name already in use.");
          validateParams(params, previous.parameters);
        }
        signal?.throwIfAborted();
        const result = await execute(input.code, params, context, status);
        signal?.throwIfAborted();
        status.saving = true;
        const ref = catalog.recordSuccess(scope, input.code, params);
        const saved = await catalog.save(scope, ref, name);
        status.saving = false;
        reserved = false;
        signal?.throwIfAborted();
        const enrichment = await complete(
          result,
          { mode: "saveAs", savedAs: saved.name, scope },
          signal,
        );
        return output(result.value, result.panels, saved.name, result.sync, enrichment);
      } finally {
        usage.saving.delete(name);
        if (reserved) savedNames.delete(name);
      }
    } finally {
      if (--usage.users === 0) activeSaves.delete(scope);
    }
  }

  return async (input, context = {}) => {
    const status: ExecutionStatus = { dispatched: false, saving: false };
    try {
      return await call(input, context, status);
    } catch (error) {
      if (!status.dispatched) throw error;
      if (context.signal?.aborted) {
        const reason = context.signal.reason;
        const name = reason instanceof DOMException && reason.name === "TimeoutError"
          ? "TimeoutError"
          : "AbortError";
        throw new DOMException(`Chain interrupted. ${afterDispatch}`, name);
      }
      // Preserve only diagnostics derived from known provider codes. A transport,
      // guest or storage exception may contain credentials, paths or native data.
      const message = status.saving
        ? "Failed to confirm that the chain was saved."
        : status.diagnostic && error instanceof Error && error.message === status.diagnostic
        ? status.diagnostic
        : "Chain execution failed.";
      throw new Error(`${message} ${afterDispatch}`);
    }
  };
}
