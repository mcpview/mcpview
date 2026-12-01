# ADR 0007: The Code Mode Sandbox Accepts a Host-Declared Surface

Date: 2026-12-01\
Status: Proposed\
Amends: ADR 0006 (Code Mode program sandbox)

## Context

ADR 0006 made the sandbox safe and live for Compose's own Code Mode: QuickJS in a worker, limits,
lazy operations and coded errors. It also fixed what a program sees to `api` and four operations,
and it did not export the sandbox.

A second server of the family, `@casys/mcp-erpnext`, runs agent-written programs too. It cannot use
that sandbox, so it carries its own: the same engine and the same lazy-call rule, but on the
server's main thread, without cancellation and with fewer coded errors. The worker added to Compose
in 0.14.0 never reached it. One program contract is maintained twice, and each fix has to be made
twice or is silently missing on one side.

What that server needs and the sandbox cannot give today:

- **Its own vocabulary.** Programs call `erp.call(name, args)`, `erp.panel(result)` and
  `erp.sync(...)`, and read `erp.catalog` and `erp.params`. Saved programs persist those names, so
  they cannot change.
- **Results designated by identity.** `erp.panel(invoice)` and `return invoice` point at the native
  result the host kept, not at a copy of its data.
- **Its own error codes inside the program.** A `catch` reads `e.code === "DOCUMENT_CHANGED"`. In
  worker isolation, a code outside Compose's list becomes `OPERATION_FAILED`.
- **Calls that are never abandoned.** An approved write is awaited without a deadline, because
  giving up on it invites a duplicate. The sandbox has one wall limit for everything.
- **A single-file npm bundle.** The worker is found by a sibling-file URL, under a name Compose
  chose; a bundled consumer has no such file. QuickJS reads a `.wasm` file beside its module; a
  bundler does not carry it along.

Rules that already bind the answer:

- `@mcpview/server` stays a lean framework that only touches the protocol packages (the note above
  the middleware exports in `packages/server/mod.ts`). QuickJS cannot move there.
- Compose is primitive-only; product policy lives above it (ADR 0001). Approving writes, keeping a
  journal and deciding what counts as a write are the host's policy.
- QuickJS without host bindings is the security boundary, an isolation is never replaced silently,
  and error codes are added, never renamed (ADR 0006).
- Every public sub-path of `@mcpview/compose` exists in `@casys/mcp-compose` (alias parity test).

## Decision

1. **Ownership.** The sandbox stays a Compose primitive. It becomes public as
   `@mcpview/compose/code-mode/sandbox` (`runSandboxProgram`), mirrored in the alias. Compose's
   chain is its first consumer. Its existing tests keep their assertions except where decision 7
   replaces a rule: the tests of the former rule in `sandbox_test.ts` and `chain_test.ts` now state
   the new one. Apart from that, `sandbox_test.ts` follows the new name of one type and
   `worker-host_test.ts` passes the namespace to a helper that now needs it. What a program can
   observe differently is listed under Consequences.
2. **Host-declared surface.** A host passes a `SandboxSurface`: the name of the object the program
   receives, JSON constants set on it, and a closed table of operations with named budgets. The
   object is frozen. An operation the table does not declare does not exist in the program. Hosts
   declare data; they do not supply guest code. The guest glue (lazy thenables, the order in which
   the object is built and the program compiled) stays in Compose, so it is hardened once. The
   program is compiled apart from the code that builds its object, after it: it reaches that object
   and nothing else of the sandbox. A program that closes its wrapper early gains nothing by it:
   what follows runs at top level, where the sandbox left nothing. The engine cannot tell such a
   text from one function body, so it is refused only when it leaves something other than an async
   function; if it leaves another async function, that function runs in its place.
3. **Operation options.** Each is opt-in, a named value and not a flag, with the safe one as
   default:
   - `start`: `"on-await"` (default) sends the call when the program awaits it; `"on-call"` sends it
     as soon as the program calls it, in the order of the calls. A failed `"on-call"` operation ends
     the run with that failure before any later call is sent; the program cannot catch it, because
     it did not have to await the call. A refusal at the call site (budget, arguments) is still
     thrown there.
   - `resultArguments`: `"copy"` (default) passes an earlier result as a copy of its data;
     `"reference"` passes a `SandboxResultReference` to the call that produced it, wherever the
     result appears in the arguments. Only the object the program received is a reference; a copy of
     it is data.
   - `returnedResult`, on the surface: `"reference"` reports a program that returns a result itself
     the same way; `"copy"` (default) returns its data.

   The host receives an identifier with each call and finds it again in a reference. Native results
   stay on the host, as ADR 0006 already requires. The program cannot write a reference itself: the
   record that stands for one uses a key made for the run and never given to the program. On a
   surface that uses references, every result is frozen in depth before the program receives it, so
   what a reference designates is what the host kept. Other surfaces keep plain, mutable results.
4. **Host errors.** A host operation may reject with a `SandboxHostError` that carries the host's
   own code, message and recovery. The program reads them unchanged in a `catch`, on an error whose
   name is `CodeModeError` and whose context is empty. If it does not handle the error, the run
   rejects with the host's original object, in both isolations. Any other rejection still reaches
   the program as `OPERATION_FAILED`, without its text. A host error cannot take one of the few
   codes the sandbox itself throws into a program (`ARGUMENT_INVALID`, `OPERATION_LIMIT`,
   `OPERATION_FAILED`, `RECEIPT_TOO_LARGE`, `RESOURCE_LIMIT`, `INTERRUPTED`), so a `catch` can tell
   the host's refusal from the sandbox's; a host that means one of those rejects with a
   `CodeModeError`. Every other code is the host's to use. That includes codes of Compose's own
   chain, which mean nothing to another host, and codes such as `INVALID_INPUT` or `TIME_LIMIT`,
   which a program never catches from the sandbox. Errors still map back by an id the host assigned,
   never by fields the program set.
5. **Irreversible calls.** The `irreversible(operation, args)` option, evaluated on the host just
   before a call is sent, marks one whose effect cannot be undone, such as a write the user
   approved. It sees the arguments as the host receives them, references included. A predicate that
   throws fails the call, which is not sent. Two things follow for a call it marks:
   - The wall limit does not cut it. The wall clock stops while it runs, its duration is not charged
     to the program, and `stopped()` stays false in it past the limit. Everything else keeps the
     wall limit, and a caller abort still ends the run.
   - Once the host has completed it, a result that cannot be handed to the program (too large, not
     JSON, no memory left for it) ends the run with that failure. Any other call gets, in the same
     case, an error the program can catch; here the program must not be invited to repeat what was
     done. A call the host itself rejects stays an error the program can catch: nothing was done.
6. **Ending a run from the host.** Unchanged: the host aborts the caller signal with its own reason
   and the run rejects with that very object. This is the supported way to suspend a program, for
   example to wait for an approval.
7. **The end of a program.** This replaces the rule of ADR 0006 that a started call is committed.
   Once the program has finished, none of its code is run any more and no call it left waiting is
   sent. One thing still reads the program's own objects: taking what it returned or threw. Its
   `toJSON`, a getter or a proxy trap can run there, and a call made from them follows the same
   rule. Such a call is one the program made and did not wait for: never started, or started (a
   handler attached, the loser of a `Promise.race`, the rest of a `Promise.all` that failed) but
   still waiting for its turn, since host calls run one at a time. Only a call of an `"on-call"`
   operation is still delivered, in order: the program did not have to wait for it.

   If the program finished normally with such calls, the host is told which ones, in the order the
   program made them, through `onUnsentCalls(calls)`, and decides: return to let the program's value
   stand, throw to fail the run with its own error. Without that option the run fails with
   `UNAWAITED_OPERATION`. A program that threw reports its own error, and the host is not asked. One
   failure comes first: a call of an `"on-call"` operation the program had made, when it fails as it
   is delivered, ends the run as it would have at the call.

   The former rule sent a started call after the program had returned. The program could not learn
   what became of it: a failure of that call was silent, and a program that had given up on a
   `Promise.all` still had the rest of it applied. For calls that change something, that is the
   wrong default. The sandbox does not know which calls those are, so it does not decide for the
   host: it sends nothing and hands the host the list. The host's answer is bounded like any of its
   calls: the wall limit and the caller's abort end the wait.
8. **Packaging.** The engine does not change: QuickJS still loads from the engine library's default
   build, whose WebAssembly is a file beside the library's module. A host bundled into one file
   ships two files next to its bundle. One is that file, `emscripten-module.wasm`, which the engine
   library exports as `@jitl/quickjs-wasmfile-release-sync/wasm`. The other is its worker: an entry
   that calls `serveSandboxWorker` from `@mcpview/compose/code-mode/sandbox-worker`, named by the
   `worker` option. Nothing falls back to `inline`, and naming a worker while asking for `inline` is
   refused. Three failures of such a deployment have their own answer:
   - the engine cannot be loaded (the `.wasm` file is missing or unreadable): `SANDBOX_UNAVAILABLE`,
     in both isolations, since running again would not help;
   - the worker module is missing: `SANDBOX_FAILED`, as before;
   - the worker module loads but never calls `serveSandboxWorker`: `SANDBOX_FAILED` once the wall
     time has passed, with `context.worker: "not-started"`, not the program's `TIME_LIMIT`.

   The build of the npm package tries these cases: it runs a program from the built package as ESM
   and as CommonJS, and from an esbuild bundle with its worker file and its `.wasm` file, inline and
   in a worker, and it builds a browser-targeted bundle.

## Out of scope

- Approvals, journals, replay against earlier results and the classification of writes: host policy.
- Guest code written by the host.
- Host calls in parallel: calls stay serial, in the order the program started them.
- Making `Date` or `Math.random` deterministic.

## Alternatives considered

- **Move the sandbox to `@mcpview/server`.** It would put QuickJS into the lean framework.
- **A new `@mcpview/sandbox` package.** The cleanest layering, at the price of a seventh package to
  release. Worth reconsidering before 1.0, not needed to remove the duplication now.
- **Let the host supply the guest prelude.** The most flexible, but every host would rewrite the
  guest glue and its hardening, which is the duplication this decision removes.
- **Make the ERP server a `SnippetProvider` of the chain.** Programs would have to call
  `api.runSnippet("erp", ...)`, provider errors collapse to `PROVIDER_UNAVAILABLE`, and there is no
  place for an approval.
- **Copy the worker into the ERP server.** Two sandboxes remain, and that server's own rule forbids
  `node:*` outside its runtime adapters.
- **Load QuickJS from a build that carries its WebAssembly inside its module**, so a bundle needs no
  `.wasm` file. Tried and withdrawn. The engine library ships such builds one per module format, and
  none covers what Compose publishes. With the CommonJS one, a browser-targeted bundle no longer
  builds (`Could not resolve "fs"`) and an ESM bundle for Node fails at run time unless the host
  adds a `require` shim. The browser one is ESM only, which the CommonJS build of the npm package
  cannot load before Node 22.12. The default build is the only one that serves every format; it
  costs a bundled host one file to copy.
- **Let the host supply the engine build.** It would work for every format, but each bundled host
  and each of its worker entries would have to carry that choice. Not needed while copying one file
  does it.

## Consequences

- Compose 0.15.0 (0.x minor). For the chain, `SandboxLimits` and `CODE_MODE_LIMITS` keep their
  shape. The public sandbox takes `SandboxResourceLimits`, the five resource limits (CPU time, wall
  time, memory, stack, value length): how many calls a program may make is a budget of its surface,
  and a call count passed as a limit is refused.
- The alias gains two sub-paths and a minor version.
- ADR 0006's "four operations" become "the operations the host declared"; for Compose's chain they
  are the same four. Its worker stays an internal file found by a relative URL, but the code it runs
  is now also a public sub-path (`code-mode/sandbox-worker`), mirrored in the alias so export parity
  holds. Its rule that a bundle must use `inline` now holds for the chain only: a host that calls
  `runSandboxProgram` can name its own worker file.
- The recovery texts of `OPERATION_LIMIT` and `TIME_LIMIT` no longer name the `execute` tool or the
  saved chain, which another host does not have. They say "several runs". Codes and contexts are
  unchanged.
- A program no longer reaches the sandbox's own variables by name. Up to 0.14 it could read `params`
  without `api.` and call the internal `declare` and `start` functions; that gave it no operation it
  did not already have, but it was an undeclared surface. A saved chain that reads `params` directly
  must read `api.params`.
- The text of `OPERATION_LIMIT` for the board budget says "board calls" where it said "board
  operations". Its code and context are unchanged.
- In a program's own stack traces its first line is now line 2 of `mcpview-code-mode.js`, whatever
  the surface. It was line 25, after the sandbox's own setup code.
- Found while testing deep arguments, and fixed with this change: the engine's native JSON functions
  recurse on the host's stack, which QuickJS's own stack limit does not measure. Past a few thousand
  levels of nesting the host threw through the engine, the run ended as `SANDBOX_FAILED`, and
  freeing the VM aborted. Such a run now ends as `RESOURCE_LIMIT` (stack), the VM is abandoned
  instead of freed, and an inline host stops reusing that engine module.
- Host calls follow the order in which they start. `await` starts a call one job later, so an
  `"on-call"` operation written after an async function was launched can reach the host first. In
  sequential code the order is the order written.
- A refusal thrown at the call site of an `"on-call"` operation can be swallowed by the program like
  any exception; the operation was then never sent and the run does not fail for it.
- An operation started when called fails asynchronously: a synchronous `try` around it no longer
  catches the failure, which ends the program instead.
- `runSandboxProgram` resolves with `undefined` when the program returned nothing, so a host can
  tell a forgotten `return` from a returned `null`. Compose's chain keeps reporting `null`.
- Compose's own chain follows decision 7 with the default answer, so a program of the chain that
  leaves a started call behind now fails with `UNAWAITED_OPERATION`, where the call used to run
  after the program. `try { await Promise.all([...]) } catch { return ... }` is such a program when
  the first call fails; `Promise.allSettled` waits for all of them. The text of the error now says
  "did not wait for" and "were not sent", for started and never-started calls alike.
- A call refused where it is written (arguments that are not JSON) no longer counts against its
  budget: it was not made. The place is still held while the arguments are read, so a call their
  `toJSON` makes cannot take it.
- An error of the sandbox raised while a value is serialized (a call over the budget made by a
  `toJSON`, a host error rethrown from it) is reported as itself, where it was replaced by
  `ARGUMENT_INVALID` or `RESULT_INVALID`. What the program threw on its own is still not quoted
  there, so a host that keeps a program's text out of its errors has `GUEST_ERROR` alone to watch.
- A run whose engine cannot be released keeps its outcome. QuickJS 0.32 leaks what an async function
  allocates after an await and then refuses, with an abort, to free the runtime. Such a run ended as
  `SANDBOX_FAILED` with the advice to run again, although the program had finished and its value was
  read. The value or the program's own failure now stands; the engine module is not reused (a worker
  is terminated anyway), and the abort still prints one line on stderr.
- A consumer that adopts the worker pays what ADR 0006 measured: 17 to 30 ms and about 14 MB per
  running program, once per replay.
- A Deno host still grants read access to the QuickJS `.wasm` file, as ADR 0006 says. Without it the
  first run now fails with `SANDBOX_UNAVAILABLE` and a recovery that names the file, where it failed
  with `SANDBOX_FAILED`.
- A worker module that never serves the sandbox costs its host the whole wall time of the first
  program (30 s by default) before the failure is reported. No shorter handshake limit was added: a
  slow first start of a worker would trip it.

## Open questions

- Node 20 and Deno 2.3, the oldest runtimes the ERP server supports, are not tried yet. The cases of
  decision 8 ran with Node 26.5 and Deno 2.9.2 on one machine, and run in CI with Node 22.
- The browser-targeted bundle is built, not run: no browser loads it in a test.
