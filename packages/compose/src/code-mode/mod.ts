/** Run selected snippets across host-configured MCP providers in one Code Mode call. */
export {
  createSnippetChain,
  type SnippetChainExecutor,
  type SnippetChainOptions,
  type SnippetPanelReceipt,
} from "./chain.ts";
export {
  canonicalJson,
  type SnippetCallReceipt,
  type SnippetChainCompletion,
  type SnippetChainExecutionReceipt,
  type SnippetChainMode,
  type SnippetExecutionPanel,
} from "./receipt.ts";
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
  CODE_MODE_LIMITS,
  type SandboxIsolation,
  type SandboxLimits,
} from "./sandbox.ts";
export {
  connectSnippetProviders,
  type SnippetMcpClient,
  type SnippetProviderBinding,
  type SnippetProviderConnections,
} from "./connections.ts";
export type { SnippetChainContext, SnippetProvider } from "./providers.ts";
export { createSnippetExecuteTool, type SnippetExecuteToolOptions } from "./tool.ts";
export {
  type ProviderSnippetDefinition,
  registerSnippetProvider,
  type SnippetProviderOptions,
} from "./provider-tools.ts";

export {
  defaultSnippetView,
  inspectSnippetViews,
  isSnippetViewDeclaration,
  readSnippetViews,
  SNIPPET_VIEWS_META_KEY,
  type SnippetViewDeclaration,
  type SnippetViewIssue,
  type SnippetViewsInspection,
  validateSnippetViews,
} from "./views.ts";

export {
  parseSnippetSyncRule,
  SNIPPET_SYNC_META_KEY,
  snippetSyncKey,
  supportsSnippetSync,
} from "./sync.ts";
