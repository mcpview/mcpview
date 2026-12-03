/** Run selected snippets across host-configured MCP providers in one Code Mode call. */
export {
  createSnippetChain,
  type SnippetCallReceipt,
  type SnippetChainCompletionEnrichment,
  type SnippetChainExecutionReceipt,
  type SnippetChainExecutor,
  type SnippetChainOptions,
  type SnippetPanelReceipt,
} from "./chain.ts";
export {
  connectSnippetProviders,
  type SnippetMcpClient,
  type SnippetProviderBinding,
  type SnippetProviderConnections,
} from "./connections.ts";
export type { SnippetChainContext, SnippetProvider } from "./providers.ts";
export type { RunProgramOptions } from "./sandbox.ts";
export { createSnippetExecuteTool, type SnippetExecuteToolOptions } from "./tool.ts";
export {
  type ProviderSnippetDefinition,
  registerSnippetProvider,
  type SnippetProviderOptions,
} from "./provider-tools.ts";

export {
  defaultSnippetView,
  isSnippetViewDeclaration,
  readSnippetViews,
  SNIPPET_VIEWS_META_KEY,
  type SnippetViewDeclaration,
  validateSnippetViews,
} from "./views.ts";

export {
  parseSnippetSyncRule,
  SNIPPET_SYNC_META_KEY,
  snippetSyncKey,
  supportsSnippetSync,
} from "./sync.ts";
