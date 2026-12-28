# Card031 isolated host adapter (offline-verified)

Scope: bench/fast-control/card031/host/. Runs inside `DeepSeek Harness.exe --expose-internals ... --profile cua-mcp [--patch ...]`.
No real model, no custom answerer, no `DSH_CUA_CONSENT=allow`, no version spoofing. Uses the dsh-cua-mcp connection Agent and its original `user-questions` consent answerer.

## Files
- `stock-input.patch.yml` / `plus-input.patch.yml`: applied last by the archived lab adapter only, never via a caller-supplied path. Each asserts the selected Windows provider name and replaces its full config (retain the ptc preset and screenshot limits). Both require `blockSystemInput: true`. If the registered access service cannot confirm that policy, boot stops at `input-policy` before `prepareGuest`; live capability checks still apply.
- `host.mjs`: config validation (strict `signalTimeoutMs=45000`, root basename `card031-<taskId>`, `pins` passed by identity so `pins.batchId` is preserved), atomic JSON writes, connection Agent selection (`session.id` starting with `cua-mcp-`, count must be 1), launch file validation/polling, patch/consent env checks.
- `run-host.mjs`: `startHostRuntime` (boots `runProfile` -> awaits `ctx.get("cuaPrograms").awaitReady()` -> `checkRegistration` -> `prepareGuest` BEFORE target launch; idempotent `dispose` releasing `cuaPrograms` then `shutdown.shutdown(0)`), `runHostTask` (function-level API with `onReady` callback returning `launch`).
- `entry.mjs`: `runEntry` (testable) and top-level `main` (`CARD031_LAB_CONFIG` env pointing to JSON file path or inline JSON; calls `process.exit(exitCode)`).
- `host.test.mjs`, `electron-offline.test.mjs`: unit and real-Electron offline tests.

## Controller scope (zero-model lab only)
`lab/run-stock-once.mjs` requires an explicit new `--batch-id`, full `--revision`, pinned `--runtime-dir`, and fresh `--work-dir` / `--evidence-dir`. It dispatches only clear S, once. The guest requires both `-StockOnce` and the matching one-task plan. No side, count, mode, or retry flags. The separate `lab/run-batch.mjs` remains a four-task entry, not a substitute.

`completedCount` counts recorded attempts, not passes. A failed task row in a singleton has `stoppedAtIndex: 0` and no unattempted rows. A local-cleanup-only failure leaves the successful row and its null stop index intact but fails the batch. Inspect `local-cleanup.json` for `stage` (path check, bundle removal, parent removal or absence check), bounded `reason` and optional allowlisted `syscall`. Never retry a denied removal.

On a business exception, `report.businessFailure` records the first observed `stage` and `reason` separately from the `after` check. `idle-below-minimum` is an observation in a failed post-check, not evidence of who caused input or of the earlier failure. `confirmation` is null before an admitted invoke; otherwise its dispatch and foreground flags are booleans, explicit null or `unknown` (absent or malformed). `readback` distinguishes `not-started`, `requested`, `observed` and `receipt-seen`. A guard request is not proof of delivery; even `receipt-seen` is not the independent oracle. Do not infer missing flags from the timeline or repeat confirmation on failure.

## Wire contract with lab (`lab/guest-task.mjs` / controller)
1. Lab spawns `<root>\DeepSeek Harness.exe` directly from node.exe (not via cmd), env `ELECTRON_RUN_AS_NODE=1`, `DSH_HOME`=`DSH_CUA_HOME`=`root\home`, `DSH_CUA_ENV=vm`, `DSH_INSTALL_ROOT=root`, `DSH_INSTALL_DIR=root\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`; P sets `DSH_CUA_PATCH=<root>\plus\dev\cua-mcp.patch.yml` (S must NOT set it). Do NOT set `DSH_CUA_CONSENT=allow`. Keep `stdin` piped and open until child exits (`dsh-cua-mcp` unloads Agent on stdin end).
2. argv ends with `--profile`, `cua-mcp`, and for P `--patch`, `<root>\plus\dev\cua-mcp.patch.yml`. Pass the host entry path (`<root>/bench/fast-control/card031/host/entry.mjs`) via `--expose-internals`.
3. `CARD031_LAB_CONFIG` JSON: `{ taskId, side, scenario, root, pins: { root, side, revision, batchId, files }, doctor, resultPath?, launchPath?, readyPath?, signalTimeoutMs: 45000 }`. Default paths: `<root>/host-result.json`, `<root>/host-launch.json`, `<root>/host-ready.json`.
4. Host boots profile, selects connection Agent, runs `checkRegistration` and `prepareGuest({pins, doctor})` (with original `pins` object containing `batchId`), then atomically writes `readyPath` and emits stderr line `CARD031_HOST {"type":"ready","pid":...,"side":...,"taskId":...,"batchId":...}`. **stdout is 100% MCP JSON-RPC only.**
5. Lab sees ready -> starts `Card031.exe` independently -> atomically writes `launchPath` (`{ type: "launch", launch: { taskId, scenario, pid, start, windowId } }` or bare launch object). `start` is non-empty string ticks, `windowId` decimal string, `pid` positive integer.
6. Host calls `runOnce({ ctx, agent, signal: AbortSignal.timeout(45000), launch })` once (business 6000ms/80 unchanged), disposes (`programs.release(agent)` + `shutdown`), atomically writes `resultPath`:
   `{ ok: boolean, report: runOnceReport|null, error: string|null, batchId, hostClock: { runStartAt, runEndAt, releaseStartAt, releaseEndAt, shutdownStartAt, shutdownEndAt, note } }`
   Exit codes: `0` = `ok` (`report.verified === true` and no thrown error); `1` = ran or launch phase failed (`!ok` or launch timeout); `2` = pre-ready failure (`stage` in `entry-config|boot|agent|registration|input-policy|prepare`). `hostClock` uses host-process `performance.now()` and is NOT external process exit/completion time.
   `report.bindingFailure` (only on binding failure) records the step and category, never raw error text. `before-first-call` means no inner callback was observed; `workspace-grant` requires the corresponding sandbox error signature. An error at `getApp` alone does not prove a user denial.
7. **MCP client (lab controlled client on stdin/stdout)** must:
   - Send `initialize` with `capabilities: { elicitation: { form: {} } }` (the `form` key is mandatory; `{ elicitation: {} }` is rejected with `ELICITATION_UNSUPPORTED`), then `notifications/initialized`. Handle server `elicitation/create` requests.
   - On `elicitation/create` the controller uses `lab/elicit.mjs`. Accept the first request only if `mode` is `form`, the **entire** two-paragraph Card031 message, decision schema and options match, and a fresh process sample matches the independently recorded target. Return only `Allow for this session`. Decline all other requests, including system input, permanent grants, wrong targets and replays. A first-line regex is not sufficient.

## Unverified / environmental boundaries (offline only)
- Use a read-only copy of the current Desktop 0.4.0-rc.1 installation, pinned by `lab/plan.mjs` and `lab/runtime.mjs`. Do not update or run the guest’s original installation. Verify all three package versions before the task.
- For the offline P profile test set `CARD031_BUILT_PLUS` to the absolute fresh archive build root, not the checkout. Only the runtime payload is copied. The profile junction stays within that temporary tree and is detached before cleanup. No compatibility exemptions. Passing registration on a non-lab host must still stop at `prepare`.
- `report.timeline` comes from session/runOnce as implemented by lead; `report` is returned verbatim by host (never edited to fake timing or version).
