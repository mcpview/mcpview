import type { BunPlugin } from "bun";

/**
 * Compose sources import `@mcpview/contracts` by name. This example builds them from the
 * repository, so the name resolves to the contracts sources next to them.
 */
export const CONTRACTS_ENTRY = new URL("../../../../view-contracts/mod.ts", import.meta.url)
  .pathname;

/** Bundler plugin for `Bun.build`. */
export const workspaceModules: BunPlugin = {
  name: "workspace-modules",
  setup(build) {
    build.onResolve({ filter: /^@mcpview\/contracts$/ }, () => ({ path: CONTRACTS_ENTRY }));
  },
};
