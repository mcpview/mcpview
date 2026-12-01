// A worker module that loads and stays alive but never serves the sandbox: what
// a host gets when its bundler dropped the call to `serveSandboxWorker`. Used
// by src/code-mode/sandbox-worker_test.ts; `tests/` is not published.
export {};
