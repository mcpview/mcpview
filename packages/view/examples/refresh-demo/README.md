# Data refresh demo

One read-only tool, `demo_stock`, and a view that reads it again with `@mcpview/view/refresh`. Use
it to check in a real chat host whether a view may call a tool again, and which events reach it.

The data is fake. The server has **no authentication**: run it for a test, then stop it.

## Run

From the repository root:

```bash
deno run --allow-read --allow-write --allow-run packages/view/examples/refresh-demo/build.ts
```

```bash
deno run --allow-net --allow-read --allow-env packages/view/examples/refresh-demo/server.ts
```

The server listens on `http://127.0.0.1:8787/mcp`. It uses the official SDK handler, so it answers
both the 2026-07-28 revision and older hosts that send `initialize`, and it logs the revision of
each request.

## Add it to a chat that runs online

An online chat cannot reach `127.0.0.1`. Put the server behind an HTTPS tunnel or deploy it, then
add the public `/mcp` URL as a custom MCP connector without authentication. Anyone who knows that
URL can call the demo tool while it is up.

## What to try

Ask the chat to show the stock of `vis`, then:

1. Read the line "le chat permet de rappeler l'outil".
2. Press **Relire**: the quantity must go up.
3. Type in the chat, then click back into the panel: a new read must appear, preceded by the event
   that caused it.
4. Switch to another tab and come back.
