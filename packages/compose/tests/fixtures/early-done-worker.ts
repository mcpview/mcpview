// A worker that asks the host for a call and says it is done before the host
// answered. It speaks the worker protocol by hand. Used by
// src/code-mode/sandbox-hardening_test.ts; `tests/` is not published.
const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

scope.onmessage = (event) => {
  if (event.data.type !== "run") return;
  scope.postMessage({ type: "call", id: 0, operation: "call", args: '["write"]' });
  setTimeout(() => scope.postMessage({ type: "done", json: '"early"' }), 10);
};
scope.postMessage({ type: "ready" });
