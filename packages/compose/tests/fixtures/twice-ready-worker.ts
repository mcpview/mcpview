// A worker that reports twice, then answers with the number of `run` messages
// it received. It speaks the worker protocol by hand. Used by
// src/code-mode/sandbox-hardening_test.ts; `tests/` is not published.
const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

let runs = 0;
scope.onmessage = (event) => {
  if (event.data.type !== "run") return;
  if (++runs > 1) return;
  setTimeout(() => scope.postMessage({ type: "done", json: String(runs) }), 60);
};
scope.postMessage({ type: "ready" });
scope.postMessage({ type: "ready" });
