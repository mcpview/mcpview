/// <reference lib="deno.ns" />
/**
 * Demo server for `@mcpview/view/refresh`: one read-only tool and a view that reads it again.
 *
 * The data is fake and there is no authentication. Run it for a test, then stop it.
 *
 * It uses the official SDK handler rather than `@mcpview/server`, whose HTTP transport speaks the
 * 2026-07-28 revision only: this demo also has to answer hosts that still send `initialize`. Each
 * request is logged with its revision, so a test shows what the host speaks.
 *
 * Run (after `build.ts`):
 *   deno run --allow-net --allow-read --allow-env packages/view/examples/refresh-demo/server.ts
 *
 * `PORT` changes the port.
 */

import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@^2.3.1";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

export const VIEW_URI = "ui://refresh-demo/stock";
const ITEMS = ["vis", "ecrous", "rondelles"] as const;
const BASE_STOCK = { vis: 120, ecrous: 75, rondelles: 300 };

/** Short description of one request: method, protocol revision and status. */
async function describe(request: Request, response: Response): Promise<string> {
  let method = request.method;
  let revision = request.headers.get("mcp-protocol-version");
  try {
    const body = await request.json();
    method = `${method} ${body.method}`;
    revision ??= body.params?.protocolVersion ?? null;
  } catch {
    // No JSON body.
  }
  return `[demo] ${method} revision=${revision ?? "-"} -> ${response.status}`;
}

export function createDemoHandler(
  html: string,
  log: (line: string) => void,
): (request: Request) => Promise<Response> {
  let reads = 0;
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "refresh-demo", version: "0.1.0" });
    registerAppTool(
      server,
      "demo_stock",
      {
        title: "Stock de démonstration",
        description: "Show the stock of one item of a demo warehouse (vis, ecrous or rondelles). " +
          "Fake data: one more unit arrives each time it is read, so a refresh is visible.",
        inputSchema: z.object({ item: z.enum(ITEMS) }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: {
          ui: { resourceUri: VIEW_URI, visibility: ["model", "app"] },
          // ChatGPT compatibility keys.
          "openai/outputTemplate": VIEW_URI,
          "openai/widgetAccessible": true,
        },
      },
      ({ item }: { item: (typeof ITEMS)[number] }) => {
        reads += 1;
        const quantity = BASE_STOCK[item] + reads;
        log(`[demo] demo_stock item=${item} read=${reads}`);
        return {
          content: [{ type: "text" as const, text: `${item}: ${quantity} (read ${reads})` }],
          structuredContent: { item, quantity, reads },
          // Compose builds a panel from the view named in the result, not in the tool definition.
          _meta: { ui: { resourceUri: VIEW_URI } },
        };
      },
    );
    registerAppResource(
      server,
      "Demo stock view",
      VIEW_URI,
      {},
      () => ({ contents: [{ uri: VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: html }] }),
    );
    return server;
  });

  return async (request) => {
    if (new URL(request.url).pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }
    const copy = request.clone();
    const response = await handler.fetch(request);
    log(await describe(copy, response));
    return response;
  };
}

if (import.meta.main) {
  const html = await Deno.readTextFile(new URL("./dist/index.html", import.meta.url));
  // Loopback only: a tunnel, if any, is started separately and on purpose.
  Deno.serve(
    { port: Number(Deno.env.get("PORT") ?? 8787), hostname: "127.0.0.1" },
    createDemoHandler(html, (line) => console.log(line)),
  );
}
