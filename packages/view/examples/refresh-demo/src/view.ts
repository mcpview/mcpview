/**
 * Demo view of `@mcpview/view/refresh`. The visible wording is French.
 *
 * It also shows what the host allows, so a test in a real chat answers two questions: may the view
 * call a tool again, and which events reach it.
 */

import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { bindRefreshTriggers, createViewerRefresh } from "@mcpview/view/refresh";

const ITEMS = new Set(["vis", "ecrous", "rondelles"]);
const el = (id: string): HTMLElement => document.getElementById(id)!;
const app = new App({ name: "refresh-demo-view", version: "0.1.0" }, {});

function note(line: string): void {
  const entry = document.createElement("li");
  entry.textContent = `${new Date().toLocaleTimeString("fr-FR")}  ${line}`;
  el("log").prepend(entry);
}

/** The view accepts only what it knows: anything else clears the read target. */
function readStock(result: CallToolResult): { item: string; quantity: number } | undefined {
  const content = result.structuredContent as { item?: unknown; quantity?: unknown } | undefined;
  if (typeof content?.item !== "string" || !ITEMS.has(content.item)) return;
  if (typeof content.quantity !== "number") return;
  return { item: content.item, quantity: content.quantity };
}

function show(result: CallToolResult, source: string): void {
  const stock = readStock(result);
  if (!stock) return;
  el("value").textContent = `${stock.item} : ${stock.quantity}`;
  note(`affiche ${stock.quantity} (${source})`);
}

const refresher = createViewerRefresh<CallToolResult>({
  isSupported: () => app.getHostCapabilities()?.serverTools !== undefined,
  onResult: (result) => show(result, "relecture"),
  onState: (state) => {
    el("status").textContent = state.state === "failed"
      ? `échec (${state.code})`
      : state.state === "refreshing"
      ? "relecture en cours"
      : "à jour";
    if (state.state === "failed") note(`échec : ${state.code}`);
  },
});

app.ontoolresult = (result: CallToolResult) => {
  show(result, "résultat du chat");
  const stock = readStock(result);
  refresher.setRead(
    stock === undefined
      ? undefined
      : (signal) =>
        app.callServerTool({ name: "demo_stock", arguments: { item: stock.item } }, { signal }),
  );
};

el("refresh").addEventListener("click", async () => {
  const outcome = await refresher.refresh("manual");
  note(
    `bouton : ${outcome.status}${outcome.status === "skipped" ? ` (${outcome.reason})` : ""}`,
  );
});

// Logged before the triggers are bound, so each event shows ahead of the read it causes.
globalThis.addEventListener("focus", () => note("évènement : retour sur le panneau"));
document.addEventListener(
  "visibilitychange",
  () => note(`évènement : panneau ${document.visibilityState === "visible" ? "visible" : "caché"}`),
);
const unbind = bindRefreshTriggers(refresher);

app.onteardown = () => {
  unbind();
  refresher.dispose();
  return Promise.resolve({});
};

await app.connect();
el("host").textContent = app.getHostCapabilities()?.serverTools !== undefined ? "oui" : "non";
