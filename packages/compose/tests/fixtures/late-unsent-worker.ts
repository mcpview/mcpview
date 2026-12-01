// A worker that reports unsent calls late: 60 ms after it was told to run,
// whatever happened to the run meanwhile, then says it is done. It speaks the
// worker protocol by hand. Used by src/code-mode/sandbox-hardening_test.ts;
// `tests/` is not published.
const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

scope.onmessage = (event) => {
  if (event.data.type !== "run") return;
  setTimeout(() => {
    scope.postMessage({ type: "unsent", calls: [{ operation: "call", args: '["late"]' }] });
  }, 60);
  setTimeout(() => scope.postMessage({ type: "done", json: "1" }), 120);
};
scope.postMessage({ type: "ready" });
