// Pure in-batch takeover guard checks: deterministic clock/window hooks, no desktop calls.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class BatchGuardChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        var now = 10_000L;
        bool? locked = false;
        nint foreground = 201;
        var tokens = new Dictionary<nint, object?> { [101] = new object(), [202] = new object(), [301] = new object() };
        var owners = new Dictionary<nint, nint> { [101] = 101, [202] = 202, [203] = 202, [301] = 301 };
        var ownerConn = Guid.Parse("11111111-1111-1111-1111-111111111111");
        var peerConn = Guid.Parse("22222222-2222-2222-2222-222222222222");
        BatchGuard NewGuard(Func<nint, nint>? enabledPopup = null) => new(new BatchGuardHooks(() => now, () => locked, () => foreground,
            h => owners.GetValueOrDefault(h, h), (conn, app, h) => tokens.GetValueOrDefault(h), enabledPopup));
        BatchGuardSpec Spec() => new(ownerConn, "appB", 202, 50, tokens[202]!, 30_000, foreground);

        void RefuseCode(Action act, string expected, string label)
        {
            try { act(); check(false, label + " (expected " + expected + ")"); }
            catch (NativeFailure e) { check(e.Code == expected, label + " (got " + e.Code + ": " + e.Message + ")"); }
        }
        {
        }
        Action Before(BatchGuard g, Guid conn, string method, nint? window = 202, string? direction = null) =>
            () => g.ExitPerform(g.EnterProtectedPerform(conn, method, window, BatchGuard.IsBusinessMethod(method, direction), now, g.CaptureRequestGuard(conn, window)));

        // 1. Arm validation and defaults.
        {
            var g = NewGuard();
            RefuseCode(() => g.Arm(Spec() with { AppHandle = "" }), "INVALID_ARGUMENT", "Empty appHandle refused");
            RefuseCode(() => g.Arm(Spec() with { Window = 0 }), "INVALID_ARGUMENT", "Zero window refused");
            RefuseCode(() => g.Arm(Spec() with { ProcessId = 0 }), "INVALID_ARGUMENT", "Zero process refused");
            RefuseCode(() => g.Arm(Spec() with { DurationMs = 999 }), "INVALID_ARGUMENT", "Too short duration refused");
            RefuseCode(() => g.Arm(Spec() with { DurationMs = 120_001 }), "INVALID_ARGUMENT", "Too long duration refused");
            foreground = 0;
            RefuseCode(() => g.Arm(Spec()), "GUARD_FOREGROUND_UNKNOWN", "Zero baseline foreground refused");
            foreground = 201; locked = true;
            RefuseCode(() => g.Arm(Spec()), "SESSION_LOCKED", "Locked session cannot arm guard");
            locked = null;
            RefuseCode(() => g.Arm(Spec()), "SESSION_LOCKED", "Unknown session state cannot arm guard");
            locked = false;
            var s = g.Arm(Spec());
            check(s.WindowId == "202" && s.Active && !s.Stopped, "Arm returns active binding for exact window");
            check(s.BaselineForegroundRoot == 201, "Arm binds baseline foreground root");
            RefuseCode(() => g.Arm(Spec()), "GUARD_TARGET_ALREADY_GUARDED", "Concurrent lease on same target refused");
            var dis = g.Disarm(s.GuardId);
            check(dis is { Stopped: false } && g.Status(s.GuardId) is null, "Disarm returns final status and removes lease");
            check(g.Status("missing") is null && g.Disarm("missing") is null, "Unknown guard status/disarm return null");
        }

        // 2. Protected scope = B plus owned dialogs, excluding A and same-process unrelated windows.
        {
            var g = NewGuard();
            var s = g.Arm(Spec());
            g.OnExternalInput(101, 40, now + 10); // A window (different pid).
            g.OnExternalInput(301, 50, now + 20); // Same PID unrelated popup (rootOwner != B).
            check(g.Status(s.GuardId) is { Stopped: false }, "A and same-process unrelated popup input do not trip B guard");
            check(g.Status(s.GuardId)!.Events.Count(e => e.Kind == "external-input") == 0, "Non-target input does not fill guard event buffer");
            now += 100;
            Before(g, ownerConn, "setValue")();
            // Owned dialog (rootOwner 203 -> 202) touched by external user input.
            now += 50;
            g.OnExternalInput(203, 50, now);
            var afterDialog = g.Status(s.GuardId)!;
            check(afterDialog.Stopped && afterDialog.StopReason == "user-takeover" && afterDialog.StopCategory == "takeover" && afterDialog.ActorKind == "external-input",
                "Owned dialog external touch latches user takeover with native actor kind");
            Before(g, ownerConn, "getState")();
            Before(g, ownerConn, "sendKeyEvent", 202, "up")();
            Before(g, ownerConn, "toggleMouse", 202, "up")();
            try { Before(g, ownerConn, "setValue")(); check(false, "Step 2 after dialog touch must be vetoed"); }
            catch (NativeFailure e) { check(e.Code == "BATCH_GUARD_STOPPED" && e.Message.StartsWith("BATCH_GUARD_STOPPED: user-takeover"), "Veto carries machine code prefix and stable reason"); }
            try { Before(g, ownerConn, "pressKey")(); check(false, "pressKey after takeover must be vetoed"); }
            catch (NativeFailure e) { check(e.Code == "BATCH_GUARD_STOPPED", "pressKey also vetoed"); }
            // Non-owner business request on B is not this task's call.
            Before(g, peerConn, "setValue")();
            // Guarded connection dispatching outside lease scope fails closed; unguarded peer connection on A/unrelated is not blocked.
            RefuseCode(Before(g, ownerConn, "setValue", 101), "BATCH_GUARD_STOPPED", "Guarded owner connection cannot dispatch outside lease scope");
            Before(g, peerConn, "setValue", 101)();
            Before(g, peerConn, "setValue", 301)();
            check(afterDialog.Events.Single(e => e.Kind == "stop").Detail.Contains("user-takeover"), "Stop event records first reason once");
        }

        // 3. intent < touch < dispatch: intent formed before touch, touch lands before perform check, side effect never runs.
        {
            var g = NewGuard();
            var s = g.Arm(Spec());
            var intents = new List<(string id, long intentAt)> { ("step1", now), ("step2", now + 20) };
            var sideEffects = new List<string>();
            void ExecuteBusiness(string id, long dispatchAt)
            {
                now = dispatchAt;
                Before(g, ownerConn, "setValue")();
                sideEffects.Add(id); // Stands in for actual native Perform side effect.
                g.AfterPerform(ownerConn, 202, 50, now);
            }
            ExecuteBusiness("step1", now + 10);
            var touchAt = now + 40;
            now = touchAt;
            g.OnExternalInput(202, 50, now);
            now = touchAt + 50;
            check(intents[1].intentAt < touchAt && now > touchAt, "Counterexample has intent < touch < attempted dispatch");
            try { ExecuteBusiness("step2", now); check(false, "Step 2 must not reach side effect after intervening touch"); }
            catch (NativeFailure e) { check(e.Code == "BATCH_GUARD_STOPPED", "Step 2 vetoed at native perform boundary"); }
            check(sideEffects.SequenceEqual(new[] { "step1" }), "Independent side-effect ledger has only step 1, zero step 2 deliveries");
            // Later touches must not rewrite first stop reason.
            g.AfterPerform(peerConn, 202, 50, now + 5);
            check(g.Status(s.GuardId)!.StopReason == "user-takeover", "First stop reason is preserved over later events");
        }

        // 4. Other agent vs self vs A activity independent criteria.
        {
            var g = NewGuard();
            var s = g.Arm(Spec());
            g.AfterPerform(peerConn, 101, 40, now + 10);
            check(!g.Status(s.GuardId)!.Stopped, "Peer agent acting only on A does not stop B guard");
            g.AfterPerform(peerConn, 203, 50, now + 20); // Peer on B dialog.
            var st = g.Status(s.GuardId)!;
            check(st.Stopped && st.StopReason == "peer-agent" && st.StopCategory == "other-agent" && st.ActorKind == "agent",
                "Peer agent dispatch on B dialog latches peer-agent with agent actor kind");
            RefuseCode(Before(g, ownerConn, "invoke"), "BATCH_GUARD_STOPPED", "Step vetoed after peer agent on dialog");
        }

        // 5. Self dispatches never self-trip; global busy is not native takeover and does not clear protection.
        {
            var g = NewGuard();
            var s = g.Arm(Spec());
            for (var i = 0; i < 20; i++) g.AfterPerform(ownerConn, 202, 50, now + i);
            check(!g.Status(s.GuardId)!.Stopped, "Own Agent connection dispatches do not trip own guard");
            check(g.Status(s.GuardId)!.Events.Count(e => e.Kind == "self-dispatch") == 20, "Self dispatches recorded distinctly");
        }

        // 6. Session lock/unknown, window rebuild, foreground change/unknown, expiry, disconnect, cancel latch.
        {
            foreach (var isNull in new[] { false, true })
            {
                locked = false; foreground = 201; var g = NewGuard();
                var s = g.Arm(Spec());
                locked = isNull ? null : true;
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Session lock/unknown vetoes business");
                check(g.Status(s.GuardId)!.StopReason == (isNull ? "session-unknown" : "session-locked"), "Session stop reason distinguishes unknown vs locked");
                locked = false; g.Disarm(s.GuardId);
            }
            {
                locked = false; foreground = 201; var g = NewGuard();
                var s = g.Arm(Spec());
                tokens[202] = new object(); // Rebuilt window instance with same HWND.
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Window rebuild vetoes old instance binding");
                check(g.Status(s.GuardId)!.StopReason == "window-changed", "Window rebuild stop reason");
                tokens[202] = s; // restore below explicitly
                tokens[202] = new object();
                g.Disarm(s.GuardId);
            }
            {
                var original = tokens[202]!; var g = NewGuard(); var s = g.Arm(Spec());
                tokens[202] = null;
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Destroyed HWND vetoes");
                check(g.Status(s.GuardId)!.StopReason == "window-changed", "Destroyed window reason");
                tokens[202] = original; g.Disarm(s.GuardId);
            }
            foreach (var fgAfter in new nint[] { 0, 555 })
            {
                foreground = 201; var g = NewGuard(); var s = g.Arm(Spec());
                foreground = fgAfter;
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Foreground unknown/changed vetoes");
                check(g.Status(s.GuardId)!.StopReason == (fgAfter == 0 ? "foreground-unknown" : "foreground-changed"), "Foreground reason matches observation");
                foreground = 201; // Returning to original foreground does NOT auto-clear latch.
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Foreground recovery does not auto-resume");
                foreground = 201; g.Disarm(s.GuardId);
            }
            {
                foreground = 201; var g = NewGuard(); var s = g.Arm(Spec() with { DurationMs = 1000 });
                now += 1000;
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Expired monitor vetoes");
                check(g.Status(s.GuardId)!.StopReason == "monitor-expired", "Expiry stop reason");
            }
            {
                var g = NewGuard(); var s = g.Arm(Spec());
                g.OnConnectionClosed(ownerConn);
                check(g.Status(s.GuardId) is { Stopped: true, StopReason: "connection-closed", StopCategory: "disconnected" }, "Owner connection close latches disconnected stop");
                RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Disconnected guard vetoes");
            }
            {
                var g = NewGuard(); var s = g.Arm(Spec());
                var gid = Guid.Parse(s.GuardId);
                g.Cancel(gid, "grant-revoked", "revoked", "user");
                g.Cancel(gid, "task-cancelled", "cancelled", "user");
                check(g.Status(s.GuardId) is { Stopped: true, StopReason: "grant-revoked", StopCategory: "revoked" }, "Revoke latch keeps first reason over later cancel");
                RefuseCode(Before(g, ownerConn, "invoke"), "BATCH_GUARD_STOPPED", "Revoked guard vetoes");
                Before(g, ownerConn, "releaseHeldInputs")();
            }
        }

        // 7. Strict wire arm params parsing (no self-reported baseline or extra fields).
        {
            var ok = BatchGuard.ParseArmParams(JsonDocument.Parse("{\"appHandle\":\"appB\",\"windowId\":\"202\",\"snapshotId\":\"snap-1\",\"durationMs\":30000}").RootElement);
            check(ok.SnapshotId == "snap-1" && ok.AppHandle == "appB" && ok.Window == 202 && ok.DurationMs == 30000, "Valid arm params parsed");
            foreach (var bad in new[] {
                "{\"appHandle\":\"appB\",\"windowId\":\"202\",\"durationMs\":30000}",
                "{\"appHandle\":\"appB\",\"windowId\":\"202\",\"snapshotId\":\"snap-1\",\"durationMs\":30000,\"authorized\":true}",
                "{\"appHandle\":\"appB\",\"windowId\":\"202\",\"snapshotId\":\"snap-1\",\"durationMs\":30000,\"baselineForegroundRoot\":\"1\"}",
                "{\"appHandle\":\"appB\",\"windowId\":\"abc\",\"snapshotId\":\"snap-1\",\"durationMs\":30000}",
                "{\"appHandle\":\"appB\",\"windowId\":\"0\",\"snapshotId\":\"snap-1\",\"durationMs\":30000}",
                "{\"appHandle\":\"\",\"windowId\":\"202\",\"snapshotId\":\"snap-1\",\"durationMs\":30000}",
                "{\"appHandle\":\"appB\",\"windowId\":\"202\",\"snapshotId\":\"snap-1\",\"durationMs\":100}",
                "{\"appHandle\":\"appB\",\"windowId\":\"202\"}",
                "[]"
            }) RefuseCode(() => BatchGuard.ParseArmParams(JsonDocument.Parse(bad).RootElement), "INVALID_ARGUMENT", "Invalid arm wire params refused: " + bad);
        }

        // 7b. Target resolution and unique authorized connection selector fail closed (no default WindowB).
        {
            check(BatchGuardTargets.OptionalWindowId(JsonDocument.Parse("{}").RootElement) is null, "OptionalWindowId returns null only when windowId absent");
            foreach (var bad in new[] { "{\"windowId\":\"\"}", "{\"windowId\":\"0\"}", "{\"windowId\":\"abc\"}", "{\"windowId\":202}", "{\"windowId\":\"-5\"}" })
                RefuseCode(() => BatchGuardTargets.OptionalWindowId(JsonDocument.Parse(bad).RootElement), "INVALID_ARGUMENT", "Malformed or zero windowId refused without default: " + bad);
            check(BatchGuardTargets.OptionalWindowId(JsonDocument.Parse("{\"windowId\":\"202\"}").RootElement) == 202, "Valid windowId parsed to HWND");
            RefuseCode(() => BatchGuardTargets.RequireWindowId(JsonDocument.Parse("{}").RootElement), "INVALID_ARGUMENT", "RequireWindowId refuses missing target");
            RefuseCode(() => BatchGuardTargets.SelectUniqueAuthorized(Array.Empty<int>()), "GUARD_TARGET_UNAUTHORIZED", "Zero authorized target candidates refused");
            RefuseCode(() => BatchGuardTargets.SelectUniqueAuthorized(new[] { 1, 2 }), "GUARD_TARGET_AMBIGUOUS", "Multiple authorized target candidates refused");
            check(BatchGuardTargets.SelectUniqueAuthorized(new[] { 7 }) == 7, "Unique authorized candidate selected");
        }

        // 7c. Stop/cancel/expiry lease retirement, re-entry, input sink and in-flight disarm protection.
        {
            now = 50_000; locked = false; foreground = 201;
            var g = NewGuard();
            var s1 = g.Arm(Spec());
            g.OnExternalInput(202, 50, now + 5);
            check(g.Status(s1.GuardId) is { Stopped: true } && !g.HasActiveLeases, "Takeover stops lease and sole lease no longer holds input sink");
            var s2 = g.Arm(Spec()); // Re-arm on same window right after stop without explicit disarm.
            check(s2.GuardId != s1.GuardId && s2.Active && !s2.Stopped && g.HasActiveLeases, "Stopped lease does not block re-entry Arm on same window");
            check(g.Status(s1.GuardId) is null && g.Disarm(s1.GuardId) is null, "New arm supersedes terminal same-window lease lookup cleanly");
            check(g.Status(s2.GuardId) is { Stopped: false } && g.HasActiveLeases, "Old handle cannot disturb new lease");
            // Another active lease on a different connection/window keeps input sink attached after first lease cancels.
            // Another active lease on another window keeps input sink attached when first lease stops/cancels.
            var sOther = g.Arm(new BatchGuardSpec(peerConn, "appB", 301, 50, tokens[301]!, 30_000, foreground));
            g.Cancel(Guid.Parse(s2.GuardId), "task-cancelled", "cancelled", "user");
            check(g.HasActiveLeases && g.Status(s2.GuardId) is { Stopped: true }, "Cancel on one lease does not detach sink while another active lease needs protection");
            check(g.Disarm(s2.GuardId) is { Active: false } && g.HasActiveLeases, "Disarm of stopped lease does not remove other window active lease");
            g.Disarm(sOther.GuardId);
            check(!g.HasActiveLeases, "Sink released once last active lease is gone");
        }
        {
            // Multi-window input sink: guard hook RootOwnerOf(301) returns 301 (outside 202 scope) so external touch on 301 does not trip; lease on 202 must stay active.
            now = 60_000; foreground = 201; locked = false;
            var g = NewGuard();
            var sA = g.Arm(Spec());
            g.Cancel(Guid.Parse(sA.GuardId), "task-cancelled", "cancelled", "user");
            check(!g.HasActiveLeases, "Cancelled lease releases active lease count");
            var sB = g.Arm(Spec());
            check(sB.Active && g.HasActiveLeases, "Next Arm succeeds immediately after Cancel without disarm");
            g.Disarm(sB.GuardId);
        }
        {
            // Expiry without any BeforePerform call: Status/HasActiveLeases/Arm observe expiry and allow re-entry.
            now = 70_000; foreground = 201; locked = false;
            var g = NewGuard();
            var sE = g.Arm(Spec() with { DurationMs = 1000 });
            now += 1500; // time passes with no tool call
            check(g.Status(sE.GuardId) is { Stopped: true, StopReason: "monitor-expired", Active: false }, "Idle lease expires lazily to monitor-expired status");
            check(!g.HasActiveLeases, "Expired idle lease releases input sink active flag");
            var sRe = g.Arm(Spec() with { DurationMs = 1000 });
            check(sRe.Active && !sRe.Stopped, "Arm after expiry succeeds without manual disarm");
            g.Disarm(sRe.GuardId);
        }
        {
            // In-flight protection cannot be removed prematurely by Disarm.
            now = 80_000; foreground = 201; locked = false;
            var g = NewGuard();
            var sI = g.Arm(Spec());
            var hI = g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, g.CaptureRequestGuard(ownerConn, 202));
            RefuseCode(() => g.Disarm(sI.GuardId), "GUARD_IN_FLIGHT_BUSY", "Atomic EnterProtectedPerform occupies lease and refuses Disarm without separate EnterPerform");
            check(g.HasActiveLeases && g.Status(sI.GuardId) is { Active: true }, "Lease remains active during in-flight perform");
            g.ExitPerform(hI);
            check(g.Disarm(sI.GuardId) is { Active: false } && !g.HasActiveLeases, "Disarm succeeds once handle ExitPerform runs");
        }
        {
            // Dialog-only (non-activating owned dialog) appearance trips lease without external touch; unrelated popup does not.
            now = 90_000; foreground = 201; locked = false;
            var g = NewGuard();
            var sD = g.Arm(Spec());
            g.OnDialogShown(301, 50, now + 10); // unrelated popup, rootOwner 301 != 202
            check(g.Status(sD.GuardId) is { Stopped: false }, "Unrelated same-process dialog appearance does not trip guard");
            g.OnDialogShown(203, 50, now + 20);
            var stD = g.Status(sD.GuardId)!;
            check(stD.Stopped && stD.StopReason == "dialog-shown" && stD.StopCategory == "dialog-shown" && stD.ActorKind == "window-event", "Owned dialog appearance alone latches dialog-shown without touch");
            check(!stD.Events.Any(e => e.Kind == "external-input"), "Dialog-only appearance records no fake external-input touch event");
            RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Business after dialog-only appearance is vetoed");
            g.Disarm(sD.GuardId);
            now = 50_000;
        }
        // 7d. Stopped/cancelled/expired lease with InFlightCount>0 cannot be bypassed by re-Arm or 32-cap sweep.
        {
            now = 100_000; foreground = 201; locked = false;
            var g = NewGuard(); var s1 = g.Arm(Spec());
            var h1 = g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, g.CaptureRequestGuard(ownerConn, 202));
            g.Cancel(Guid.Parse(s1.GuardId), "task-cancelled", "cancelled", "user");
            check(g.Status(s1.GuardId) is { Stopped: true } && !g.HasActiveLeases, "In-flight cancelled lease is latched stopped");
            RefuseCode(() => g.Arm(Spec()), "GUARD_TARGET_ALREADY_GUARDED", "Re-Arm same window refused while stopped lease still in flight");
            RefuseCode(() => g.Disarm(s1.GuardId), "GUARD_IN_FLIGHT_BUSY", "In-flight disarm protection not bypassed by cancel");
            g.ExitPerform(h1);
            g.ExitPerform(h1); // Double handle release is idempotent.
            var sAfter = g.Arm(Spec());
            check(sAfter.Active && sAfter.GuardId != s1.GuardId, "Re-Arm succeeds only after in-flight Exit");
            g.ExitPerform(h1); // Old handle exit must not decrement the new lease generation.
            check(g.Disarm(sAfter.GuardId) is { Active: false }, "Old handle cannot release new lease occupancy");
            g.Disarm(s1.GuardId);

            // External touch stop with in-flight: re-entry also refused until Exit.
            var g2 = NewGuard(); var t1 = g2.Arm(Spec());
            var h2 = g2.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, t1.GuardId);
            g2.OnExternalInput(202, 50, now + 1);
            RefuseCode(() => g2.Arm(Spec()), "GUARD_TARGET_ALREADY_GUARDED", "Re-Arm refused after external-input stop while in flight");
            g2.ExitPerform(h2);
            g2.Disarm(t1.GuardId);
            var t2 = g2.Arm(Spec()); g2.Disarm(t2.GuardId);

            // Lazy expiry with in-flight: re-entry refused until Exit.
            var g3 = NewGuard(); var e1 = g3.Arm(Spec() with { DurationMs = 1000 });
            var h3 = g3.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, e1.GuardId);
            now += 1500;
            check(g3.Status(e1.GuardId) is { Stopped: true, StopReason: "monitor-expired" }, "In-flight lease still expires to stopped status");
            RefuseCode(() => g3.Arm(Spec()), "GUARD_TARGET_ALREADY_GUARDED", "Re-Arm refused after expiry stop while in flight");
            g3.ExitPerform(h3);
            now = 110_000;
            var e2 = g3.Arm(Spec()); g3.Disarm(e2.GuardId);

            // 32-cap history sweep must never delete an oldest stopped-but-in-flight lease.
            now = 200_000;
            var g4 = NewGuard(); var oldest = g4.Arm(Spec());
            var h4 = g4.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, oldest.GuardId);
            g4.Cancel(Guid.Parse(oldest.GuardId), "task-cancelled", "cancelled", "user");
            for (var i = 0; i < 36; i++)
            {
                now += 10;
                var h = (nint)(600 + i);
                var sw = g4.Arm(new BatchGuardSpec(peerConn, "appB", h, 50, new object(), 30_000, foreground));
                g4.Cancel(Guid.Parse(sw.GuardId), "task-cancelled", "cancelled", "user");
            }
            now += 10;
            var wLast = g4.Arm(new BatchGuardSpec(peerConn, "appB", 900, 50, new object(), 30_000, foreground));
            g4.Cancel(Guid.Parse(wLast.GuardId), "task-cancelled", "cancelled", "user");
            check(g4.Status(oldest.GuardId) is { Stopped: true }, "32-cap stopped-history sweep must not delete oldest in-flight stopped lease");
            RefuseCode(() => g4.Disarm(oldest.GuardId), "GUARD_IN_FLIGHT_BUSY", "Surviving in-flight lease still refuses Disarm");
            RefuseCode(() => g4.Arm(Spec()), "GUARD_TARGET_ALREADY_GUARDED", "Original window still blocked from re-Arm while in-flight old lease retained");
            g4.ExitPerform(h4);
            var okRe = g4.Arm(Spec());
            check(okRe.Active && okRe.GuardId != oldest.GuardId, "Re-Arm original window allowed once oldest in-flight lease exits");
            g4.Disarm(okRe.GuardId);
            now = 50_000;
        }

        // Protection of an owned popup never grants permission to act on it.
        {
            var g = NewGuard(); var s = g.Arm(Spec());
            tokens[203] = tokens[202]; // even if a resolver aliases the owner
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "setValue", 203, true, now, s.GuardId),
                "BATCH_GUARD_STOPPED", "Owned dialog is not an authorized business target");
            tokens.Remove(203);
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, null), "BATCH_GUARD_STOPPED", "Unbound queued write cannot borrow a later guard");
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "invoke", 202, true, now, s.GuardId),
                "BATCH_GUARD_STOPPED", "Guarded connection may not escalate beyond setValue");
        }

        // A valid Perform admission does not make a queued UIA write irrevocable.
        {
            var g = NewGuard(); var s = g.Arm(Spec());
            var h = g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, s.GuardId);
            g.OnExternalInput(101, 40, now);
            g.CheckDispatch(ownerConn, "appB", 202, s.GuardId);
            g.OnExternalInput(203, 50, now);
            RefuseCode(() => g.CheckDispatch(ownerConn, "appB", 202, s.GuardId),
                "BATCH_GUARD_STOPPED", "Touch while queued on UIA vetoes write even after Perform admission");
            g.ExitPerform(h);
            check(g.Disarm(s.GuardId)?.StopReason == "user-takeover", "Late veto still releases the original lease");
        }

        // An input with no trustworthy recipient is not evidence of user takeover or of safe A activity.
        foreach (var target in new (nint Window, uint Pid)[] { (0, 0), (202, 99), (203, 99) })
        {
            var g = NewGuard(); var s = g.Arm(Spec());
            g.OnExternalInput(target.Window, target.Pid, now);
            RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "Cannot prove external input stayed off B");
            check(g.Status(s.GuardId) is { StopReason: "input-unknown", ActorKind: "unknown" }, "Uncertain input is not labeled as takeover");
        }

        // WinEvents can arrive and disappear between samples. Only a window event, never a UIA child.
        foreach (var (kind, hwnd, reason) in new[] { (0x8002u, 203, "dialog-shown"), (3u, 301, "foreground-changed"),
            (RecipientLifetime.Destroy, 202, "window-changed"), (RecipientLifetime.ParentChanged, 202, "window-changed") })
        {
            var g = NewGuard(); var s = g.Arm(Spec());
            var recipient = new RecipientLifetime(202, 202, 50, 1, 1);
            recipient.GuardEvent = (eventId, handle) => g.OnWindowEvent(s.GuardId, eventId, handle);
            recipient.Observe(0x8002, 301, 0, 0);
            recipient.Observe(0x8002, 203, -4, 0);
            recipient.Observe(3, foreground, 0, 0);
            check(g.Status(s.GuardId)!.Active, "Unrelated popup, child or unchanged foreground does not stop B");
            recipient.Observe(kind, hwnd, 0, 0);
            RefuseCode(Before(g, ownerConn, "setValue"), "BATCH_GUARD_STOPPED", "WinEvent veto persists through foreground recovery");
            check(g.Disarm(s.GuardId)?.StopReason == reason, "Window event has its own stop reason: " + reason);
        }

        // An already open popup may never produce a new SHOW event.
        {
            nint enabled = 202;
            var g = NewGuard(_ => enabled); var s = g.Arm(Spec());
            var h = g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, s.GuardId);
            enabled = 203;
            RefuseCode(() => g.CheckDispatch(ownerConn, "appB", 202, s.GuardId), "BATCH_GUARD_STOPPED", "Popup present before callback blocks UIA write");
            enabled = 202;
            g.ExitPerform(h);
            check(g.Disarm(s.GuardId)?.StopReason == "dialog-shown", "Popup recovery cannot restore the lease");
        }

        // 7e. Pre-captured protected requests fail closed on lost/replaced generation after wait; unguarded peers unblocked.
        {
            now = 300_000; foreground = 201; locked = false;
            var g = NewGuard(); var s1 = g.Arm(Spec());
            var captured = g.CaptureRequestGuard(ownerConn, 202);
            check(captured == s1.GuardId, "CaptureRequestGuard binds request to specific lease generation");
            // Simulate lease removed during pre-perform wait (stopped -> disarmed while request had not yet entered).
            g.Cancel(Guid.Parse(s1.GuardId), "task-cancelled", "cancelled", "user");
            g.Disarm(s1.GuardId);
            check(g.Status(s1.GuardId) is null, "Captured lease is gone before delayed enter");
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, captured), "BATCH_GUARD_STOPPED", "Pre-captured request after lease loss must not run as ordinary unguarded call");
            // Even same connection window check shows lease-lost specifically (not outside-scope fallback).
            try { g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, captured); check(false, "must reject lost lease"); }
            catch (NativeFailure e) { check(e.Message.Contains("guard-lease-lost"), "Lost lease reason is guard-lease-lost: " + e.Message); }

            // Generation replaced by a new healthy lease on the same window: must not attach to new task's lease.
            var sOld = g.Arm(Spec());
            var capOld = g.CaptureRequestGuard(ownerConn, 202);
            g.Disarm(sOld.GuardId);
            var sNew = g.Arm(Spec());
            check(sNew.GuardId != capOld, "New lease has distinct generation guardId");
            try { g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, capOld); check(false, "must reject generation change"); }
            catch (NativeFailure e) { check(e.Code == "BATCH_GUARD_STOPPED" && e.Message.Contains("guard-generation-changed"), "Generation change rejected with specific reason: " + e.Message); }
            check(g.Disarm(sNew.GuardId) is { Active: false }, "Rejected old-generation enter did not occupy new lease InFlightCount");

            // Still-present but stopped captured lease rejects with its own latch reason.
            var sCur = g.Arm(Spec());
            var capCur = g.CaptureRequestGuard(ownerConn, 202);
            g.OnExternalInput(202, 50, now + 1);
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, capCur), "BATCH_GUARD_STOPPED", "Captured request rejects if lease stopped during wait");
            try { g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, capCur); }
            catch (NativeFailure e) { check(e.Message.Contains("user-takeover"), "Stopped captured lease preserves stop reason: " + e.Message); }

            // Other connection that never captured a lease is NOT blocked, before and after stopping owner lease.
            check(g.CaptureRequestGuard(peerConn, 202) is null, "Unguarded peer connection captures null lease");
            var peerH = g.EnterProtectedPerform(peerConn, "setValue", 202, true, now, null);
            check(peerH.GuardIds.Count == 0, "Unguarded peer handle occupies no owner lease");
            g.ExitPerform(peerH);
            g.Disarm(sCur.GuardId);
        }
        {
            // Failed last-moment verification inside EnterProtectedPerform leaves zero InFlightCount (no half-enter leak).
            now = 310_000; foreground = 201; locked = false;
            var g = NewGuard(); var s = g.Arm(Spec());
            locked = true;
            RefuseCode(() => g.EnterProtectedPerform(ownerConn, "setValue", 202, true, now, g.CaptureRequestGuard(ownerConn, 202)), "BATCH_GUARD_STOPPED", "Atomic enter rejects session lock inside lock");
            locked = false;
            check(g.Disarm(s.GuardId) is { Active: false }, "Rejected atomic enter left zero occupancy so Disarm immediately succeeds");
            // Non-business returns no occupancy.
            var s2 = g.Arm(Spec());
            var hRead = g.EnterProtectedPerform(ownerConn, "getState", 202, false, now, g.CaptureRequestGuard(ownerConn, 202));
            check(hRead.GuardIds.Count == 0 && g.Disarm(s2.GuardId) is { Active: false }, "Non-business handle occupies nothing");
            now = 50_000;
        }

        // 8. Business classifier excludes releases and reads, includes all input/foreground actions.
        {
            check(!BatchGuard.IsBusinessMethod("sendKeyEvent", "up") && !BatchGuard.IsBusinessMethod("toggleMouse", "up"), "Release events are not business input");
            check(BatchGuard.IsBusinessMethod("sendKeyEvent", "down") && BatchGuard.IsBusinessMethod("toggleMouse", "down"), "Down events are business input");
            foreach (var m in new[] { "getState", "listWindows", "listActions", "screenshot", "getHeldInputs", "releaseHeldInputs" })
                check(!BatchGuard.IsBusinessMethod(m, null), m + " is not business input");
            foreach (var m in new[] { "setValue", "invoke", "pressKey", "typeText", "click", "paste", "scroll", "drag", "activate", "show", "launchApp" })
                check(BatchGuard.IsBusinessMethod(m, null), m + " is business input");
        }
    }
}
