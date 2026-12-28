# Card031 isolated host adapter (offline-verified)

Scope: bench/fast-control/card031/host/. Runs inside `DeepSeek Harness.exe --expose-internals ... --profile cua-mcp [--patch ...]`.
No real model, no custom answerer, no `DSH_CUA_CONSENT=allow`, no version spoofing. Uses the dsh-cua-mcp connection Agent and its original `user-questions` consent answerer.

## Files
- `host.mjs`: config validation (strict `signalTimeoutMs=45000`, root basename `card031-<taskId>`, `pins` passed by identity so `pins.batchId` is preserved), atomic JSON writes, connection Agent selection (`session.id` starting with `cua-mcp-`, count must be 1), launch file validation/polling, patch/consent env checks.
- `run-host.mjs`: `startHostRuntime` (boots `runProfile` -> awaits `ctx.get("cuaPrograms").awaitReady()` -> `checkRegistration` -> `prepareGuest` BEFORE target launch; idempotent `dispose` releasing `cuaPrograms` then `shutdown.shutdown(0)`), `runHostTask` (function-level API with `onReady` callback returning `launch`).
- `entry.mjs`: `runEntry` (testable) and top-level `main` (`CARD031_LAB_CONFIG` env pointing to JSON file path or inline JSON; calls `process.exit(exitCode)`).
- `host.test.mjs`, `electron-offline.test.mjs`: unit and real-Electron offline tests.

## Wire contract with lab (`lab/guest-entry.mjs` / controller)
1. Lab spawns `<root>\DeepSeek Harness.exe` directly from node.exe (not via cmd), env `ELECTRON_RUN_AS_NODE=1`, `DSH_HOME`=`DSH_CUA_HOME`=`root\home`, `DSH_CUA_ENV=vm`, `DSH_INSTALL_ROOT=root`, `DSH_INSTALL_DIR=root\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`; P sets `DSH_CUA_PATCH=<root>\plus\dev\cua-mcp.patch.yml` (S must NOT set it). Do NOT set `DSH_CUA_CONSENT=allow`. Keep `stdin` piped and open until child exits (`dsh-cua-mcp` unloads Agent on stdin end).
2. argv ends with `--profile`, `cua-mcp`, and for P `--patch`, `<root>\plus\dev\cua-mcp.patch.yml`. Pass the host entry path (`<root>/bench/fast-control/card031/host/entry.mjs`) via `--expose-internals`.
3. `CARD031_LAB_CONFIG` JSON: `{ taskId, side, scenario, root, pins: { root, side, revision, batchId, files }, doctor, resultPath?, launchPath?, readyPath?, signalTimeoutMs: 45000 }`. Default paths: `<root>/host-result.json`, `<root>/host-launch.json`, `<root>/host-ready.json`.
4. Host boots profile, selects connection Agent, runs `checkRegistration` and `prepareGuest({pins, doctor})` (with original `pins` object containing `batchId`), then atomically writes `readyPath` and emits stderr line `CARD031_HOST {"type":"ready","pid":...,"side":...,"taskId":...,"batchId":...}`. **stdout is 100% MCP JSON-RPC only.**
5. Lab sees ready -> starts `Card031.exe` independently -> atomically writes `launchPath` (`{ type: "launch", launch: { taskId, scenario, pid, start, windowId } }` or bare launch object). `start` is non-empty string ticks, `windowId` decimal string, `pid` positive integer.
6. Host calls `runOnce({ ctx, agent, signal: AbortSignal.timeout(45000), launch })` once (business 6000ms/80 unchanged), disposes (`programs.release(agent)` + `shutdown`), atomically writes `resultPath`:
   `{ ok: boolean, report: runOnceReport|null, error: string|null, batchId, hostClock: { runStartAt, runEndAt, releaseStartAt, releaseEndAt, shutdownStartAt, shutdownEndAt, note } }`
   Exit codes: `0` = `ok` (`report.verified === true` and no thrown error); `1` = ran or launch phase failed (`!ok` or launch timeout); `2` = pre-ready failure (`stage` in `entry-config|boot|agent|registration|prepare`). `hostClock` uses host-process `performance.now()` and is NOT external process exit/completion time.
7. **MCP client (lab controlled client on stdin/stdout)** must:
   - Send `initialize` with `capabilities: { elicitation: { form: {} } }` (the `form` key is mandatory; `{ elicitation: {} }` is rejected with `ELICITATION_UNSUPPORTED`), then `notifications/initialized`. Handle server `elicitation/create` requests.
   - On `elicitation/create` with `params.mode === "form"`: match whitelist ONLY on first line of `params.message` against app-access template, e.g. `/^Allow computer use to launch if needed, read, capture, and control .*\bCard031\b.*\?$/`. Accept with `{ action: "accept", content: { decision: labels.find(l => /session/i.test(l)) } }` from `params.requestedSchema.properties.decision.enum`. DECLINE everything else (including system input permission `display.question` and `Always allow`), so `systemInput` stays `false` per `guard.mjs`.

## Unverified / environmental boundaries (offline only)
- **rc.4 requirement**: Local dev install and cache are `0.4.0-rc.1` (VM guest preflight `0.3.0-rc.2`). Real-machine run MUST use the user-provided read-only side-by-side rc.4 runtime (expected app.asar SHA-256 `715c9f5238f0a22f374506f3c529efb6f5085119703e8a7acc47e1982f58f80e`). Lab copies side-by-side rc.4 into `<root>` (not modifying side-by-side source) and supplies matching `pins.files` hashes; `prepareGuest` checks `electronExe`/`asar` hashes. Offline tests ran on 0.4.0-rc.1 carrier only and never touched VM/desktop/model.
- **P on 0.4.0-rc.1 offline carrier**: `engines.dsh` rejects the link. Do not grant any exemption. Positive profile loading requires the actual pinned rc.4 build.
- `report.timeline` comes from session/runOnce as implemented by lead; `report` is returned verbatim by host (never edited to fake timing or version).
