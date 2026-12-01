# ADR 0006: Code Mode Programs Run in an Isolated QuickJS Worker

Date: 2026-11-29\
Status: Accepted\
Amends: ADR 0005 (A2UI boundary)\
Amended by: ADR 0007 (the surface is declared by the host; the code of the worker is also a public
sub-path; a host that calls the sandbox itself may name its own worker module; a started call is no
longer committed: once the program has finished, nothing more is sent)

## Context

ADR 0005 states that Compose will not execute agent-generated JavaScript. That sentence concerns the
board's user interface: Compose mounts declared MCP App views and never renders agent-written UI
code. Since 0.12, Code Mode adds a different kind of agent code: a single `execute` tool runs a
short program written by the model, which calls approved provider snippets and selects results for a
board.

That program runs on the server next to credentials, other requests and the event loop. It must not
reach host capabilities, freeze the server, leave half-done work unnoticed, or fail with prose the
agent cannot act on.

## Decision

1. **Scope.** Compose executes agent-written JavaScript only as a server-side Code Mode program. The
   board's UI still never runs agent code. ADR 0005's boundary holds for the UI.
2. **Isolation.** The program runs in QuickJS compiled to WebAssembly, with no host bindings. Only
   JSON values and four operations cross into the host: `listSnippets`, `runSnippet`, `panel` and
   `sync`. Native provider results stay on the host as receipts; the program sees their declared
   `value` and an opaque receipt id.
3. **Liveness.** By default each program runs in a fresh worker (`isolation: "worker"`), so a
   CPU-bound program cannot block the event loop. The host stops a guest by setting a
   SharedArrayBuffer flag that the QuickJS interrupt handler reads; this takes effect within
   milliseconds. `terminate()` is only a backstop: in Deno 2.9 it does not stop a thread that keeps
   spinning. `isolation: "inline"` runs the program on the calling thread and must be chosen
   explicitly. An isolation the runtime cannot provide fails at configuration with
   `SANDBOX_UNAVAILABLE`; Compose never falls back silently.
4. **Limits.** `CODE_MODE_LIMITS`: 2 s of guest CPU (time spent waiting for the host excluded), 30 s
   of wall time, 12 MiB of memory, 192 KiB of stack, 16 provider calls and 48 board operations per
   program, and 128 KiB of JSON per value crossing the boundary, counted in UTF-16 code units of the
   JSON text (JavaScript string length), not UTF-8 bytes. Hosts may override them; memory and stack
   have floors (64 KiB, 16 KiB) below which the VM cannot start.
5. **Explicit operations.** Each api call is a lazy thenable: it reaches the host when the program
   starts it (awaits it or attaches a handler), in the order calls were started. A started call is
   committed, like an in-flight promise: it runs before the program completes, even if
   `Promise.race` or a failed `Promise.all` moved on. (Replaced by ADR 0007, decision 7: once the
   program has finished, a call it did not wait for is not sent.) A call that was never started
   never runs, and the program fails with `UNAWAITED_OPERATION`. Budgets are counted when the call
   is made.
6. **Errors.** Every failure is a `CodeModeError` with a stable code, a recovery hint and context,
   rendered as `[execute] CODE: detail. Recovery: hint.` Inside the program, failed calls throw an
   `Error` carrying the same fields. Errors the program throws itself map back to host records by an
   id the host assigned, never by trusting fields the program set. Once a provider call was
   dispatched, errors carry `effects: "possible"` and omit guest, provider and transport text. A
   caller abort is the exception: it rejects with a `DOMException` (`AbortError` or `TimeoutError`),
   which a host uses to recognise a cancelled task. It has no structured `effects` field; its
   message carries the `INTERRUPTED` code and the advice (check effects, or call `listSaved` when
   the chain was saved).

## Consequences

- Starting a worker adds about 17 ms (Deno) to 30 ms (Node) per program, and each running program
  holds about 14 MB. Host request concurrency limits bound that memory.
- The npm package ships the worker as an internal file next to the other modules, resolved by
  relative URL, and not as a public export (a public subpath would break `@casys/mcp-compose` export
  parity). Bundles that do not carry that file must use `isolation: "inline"`.
- A Node worker repeats only `--conditions` and `--enable-source-maps` from the host's options:
  process-wide flags such as `--max-old-space-size` are invalid in a worker, and `--input-type`
  breaks it.
- A Deno worker inherits the host's permissions. It needs read access to the `code-mode` directory
  and to the QuickJS WASM file. Configuration checks only the worker module, so it does not verify
  the whole setup; a missing grant surfaces as `SANDBOX_FAILED` on the first run.
- The Node worker adapter loads `node:worker_threads` at run time through a non-literal specifier,
  so browser-targeted bundles that choose `inline` isolation resolve without it. Node's permission
  model needs `--allow-worker`; without it the worker isolation is `SANDBOX_UNAVAILABLE`.
- The worker protects liveness; the security boundary remains QuickJS without host bindings.
- Error codes are API: they may be added, never renamed.
