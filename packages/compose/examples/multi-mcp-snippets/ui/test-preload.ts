import { mock } from "bun:test";
import * as contracts from "../../../../view-contracts/mod.ts";

// `bun test` does not run bundler plugins, so the module is registered here instead.
mock.module("@mcpview/contracts", () => contracts);
