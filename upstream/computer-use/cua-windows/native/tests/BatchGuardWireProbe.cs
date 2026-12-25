// Offline stdio probe for real BatchGuard state machine with injected hooks and an independent delivery ledger.
// Only runs under Protocol.Tests --batch-guard-probe. Never opens windows, Raw Input hooks or helper pipes.
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class BatchGuardWireProbe
{
    private const string AppHandleB = "appB";
    private const string AppHandleA = "appA";
    private const string AppIdHexB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private const string AppIdHexA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string ClockDomain = "stopwatch-monotonic-ms";
    private const nint WindowB = 202, WindowDialogB = 203, WindowUnrelated = 301, WindowA = 101;
    private static readonly Guid PeerConnection = Guid.Parse("99999999-9999-9999-9999-999999999999");
    private static readonly JsonElement EmptyObject = JsonDocument.Parse("{}").RootElement.Clone();

    private sealed class SimClient(string key)
    {
        internal readonly string Key = key;
        internal readonly Guid ConnectionGuid = Guid.NewGuid();
        internal string? AppHandle;
        internal readonly HashSet<nint> ObservedWindows = [];
        internal readonly Dictionary<nint, string> Snapshots = [];
        internal readonly List<object> PendingNotices = [];
        internal double? LastTreeReadAt;
    }

    public static async Task RunAsync()
    {
        // Real monotonic timestamps in fractional milliseconds from Stopwatch.GetTimestamp; no +1 clock fabrication.
        double StampNow() => Stopwatch.GetTimestamp() * (1000.0 / Stopwatch.Frequency);
        long NowMs() => (long)StampNow();

        var world = new object();
        var writeGate = new object();
        var clients = new ConcurrentDictionary<string, SimClient>(StringComparer.Ordinal);
        var connCts = new ConcurrentDictionary<string, ConcurrentDictionary<string, CancellationTokenSource>>(StringComparer.Ordinal);
        var tokens = new ConcurrentDictionary<nint, object>();
        nint OwnerOf(nint h) => h == WindowDialogB ? WindowB : h;
        uint pidOf(nint h) => h == WindowA ? 40u : 50u;
        static bool IsKnownWindow(nint h) => h is WindowB or WindowDialogB or WindowUnrelated or WindowA;
        static nint[] WindowsForApp(string? app) => app == AppHandleA ? new[] { WindowA } : app == AppHandleB ? new[] { WindowB, WindowDialogB, WindowUnrelated } : Array.Empty<nint>();
        static string AppNameFor(string app) => app == AppHandleA ? "FixtureA" : "FixtureB";
        static string AppHexFor(string app) => app == AppHandleA ? AppIdHexA : AppIdHexB;
        static string AppExeFor(string app) => app == AppHandleA ? "C:\\fixture\\FixtureA.exe" : "C:\\fixture\\FixtureB.exe";

        int lockState = 0; // 0=unlocked(false), 1=locked(true), -1=unknown(null)
        nint fgRoot = WindowA;
        bool appRevoked = false;
        bool omitElement = false;
        long snapSeq = 0, deliverySeq = 0, eventSeq = 0;
        long closedConnectionCount = 0;

        var nodeVals = new Dictionary<nint, Dictionary<string, string>>();
        void ResetNodes()
        {
            nodeVals.Clear();
            nodeVals[WindowB] = new Dictionary<string, string> { ["1/2/101"] = "", ["1/2/102"] = "", ["1/2/103"] = "" };
            nodeVals[WindowDialogB] = new Dictionary<string, string> { ["1/3/201"] = "dialog" };
            nodeVals[WindowUnrelated] = new Dictionary<string, string> { ["1/3/301"] = "other" };
            nodeVals[WindowA] = new Dictionary<string, string> { ["1/1/101"] = "userA" };
        }
        void ResetTokens()
        {
            foreach (var h in new[] { WindowB, WindowDialogB, WindowUnrelated, WindowA }) tokens[h] = new object();
        }
        ResetNodes();
        ResetTokens();

        int touchBeforeCallNumber = 0, touchWindow = (int)WindowB, touchDelayMs = 20;
        int? touchAfterStep1Window = null, actionDelayMs = null;
        bool uncancellableActionDelay = false;
        int busyCallsRemaining = 0, touchCallCounterOnB = 0, takeCalls = 0;
        bool stealForegroundOnStep2 = false;

        var deliveries = new List<object>();
        var interventions = new List<object>(); // 仅真实 external-input 送达触碰日志
        var dialogEvents = new List<object>();
        var controlEvents = new List<object>();
        var schedules = new List<object>();
        var businessArrivals = new List<object>();
        var vetoes = new List<object>();
        var treeReads = new List<object>();

        BatchGuard NewGuard() => new(new BatchGuardHooks(
            NowMs,
            () => { var s = Volatile.Read(ref lockState); return s == 0 ? false : s == 1 ? true : null; },
            () => fgRoot,
            OwnerOf,
            (conn, app, hwnd) => tokens.TryGetValue(hwnd, out var tok) ? tok : null));
        var guards = NewGuard();

        bool IsGuardedClientLocked(SimClient? c) => c is not null && guards.IsOwnerConnection(c.ConnectionGuid);

        double DeliverTouchLocked(nint hwnd)
        {
            var t = StampNow();
            guards.OnExternalInput(hwnd, pidOf(hwnd), (long)t);
            foreach (var c in clients.Values) if (c.ObservedWindows.Contains(hwnd)) c.PendingNotices.Add(new { appHandle = c.AppHandle ?? AppHandleB, windowId = ((long)hwnd).ToString(CultureInfo.InvariantCulture), source = "external-input" });
            interventions.Add(new { seq = ++eventSeq, kind = "external-touch-delivered", via = "MouseDown", eventAt = t, observedAt = StampNow(), windowHwnd = (long)hwnd, actorKind = "external-input", delivered = true, clockDomain = ClockDomain });
            return t;
        }

        double ExternalTouch(nint hwnd)
        {
            lock (world) return DeliverTouchLocked(hwnd);
        }

        string BuildTreeLocked(nint win)
        {
            var lines = new List<string> { "window " + win.ToString(CultureInfo.InvariantCulture) };
            foreach (var kv in nodeVals[win].OrderBy(k => k.Key, StringComparer.Ordinal))
            {
                if (omitElement && win == WindowB && kv.Key == "1/2/101") continue;
                lines.Add("- [" + kv.Key + "] Edit valueWritable=true = " + JsonSerializer.Serialize(kv.Value));
            }
            return string.Join("\n", lines);
        }

        object[] WindowRows(string app)
        {
            return WindowsForApp(app).Select(h => (object)new
            {
                windowId = ((long)h).ToString(CultureInfo.InvariantCulture),
                appName = AppNameFor(app),
                title = h == WindowB ? "B" : h == WindowDialogB ? "DialogB" : h == WindowA ? "A" : "Popup",
                bounds = new { x = 10, y = 10, width = 400, height = 300 }, isOnScreen = true, onCurrentSpace = (bool?)null,
            }).ToArray();
        }

        // Dictionary keys bypass PropertyNamingPolicy so single-letter roles serialize exactly as "B" and "A".
        Dictionary<string, object?> TopologySnapshot() => new(StringComparer.Ordinal)
        {
            ["B"] = new { hwnd = (long)WindowB, windowId = ((long)WindowB).ToString(CultureInfo.InvariantCulture) },
            ["dialogB"] = new { hwnd = (long)WindowDialogB, windowId = ((long)WindowDialogB).ToString(CultureInfo.InvariantCulture), ownerHwnd = (long)WindowB },
            ["A"] = new { hwnd = (long)WindowA, windowId = ((long)WindowA).ToString(CultureInfo.InvariantCulture) },
            ["unrelatedPopup"] = new { hwnd = (long)WindowUnrelated, windowId = ((long)WindowUnrelated).ToString(CultureInfo.InvariantCulture), ownerHwnd = (long)WindowUnrelated },
        };

        void CloseClient(string connKey)
        {
            if (!clients.TryRemove(connKey, out var removed)) return;
            Interlocked.Increment(ref closedConnectionCount);
            if (connCts.TryRemove(connKey, out var map))
            {
                foreach (var kv in map) { try { kv.Value.Cancel(); } catch {} }
            }
            lock (world)
            {
                bool isGuarded = IsGuardedClientLocked(removed);
                guards.OnConnectionClosed(removed.ConnectionGuid);
                controlEvents.Add(new { seq = ++eventSeq, kind = "disconnect", observedAt = StampNow(), clockDomain = ClockDomain, evidence = "wire-connection-closed", conn = connKey, isGuardedConnection = isGuarded });
            }
        }

        void Send(object obj)
        {
            var line = JsonSerializer.Serialize(obj, WireJson.Options);
            lock (writeGate) { Console.Out.WriteLine(line); Console.Out.Flush(); }
        }

        async Task Handle(string connKey, JsonElement payload)
        {
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("type", out var typeEl))
            {
                var type = typeEl.GetString();
                if (type == "cancel")
                {
                    var cid = payload.TryGetProperty("id", out var cidEl) ? cidEl.GetString() : null;
                    bool cancelledActive = false;
                    if (cid is not null && connCts.TryGetValue(connKey, out var map) && map.TryGetValue(cid, out var ctsToCancel))
                    {
                        try { ctsToCancel.Cancel(); cancelledActive = true; } catch {}
                    }
                    if (cancelledActive)
                    {
                        lock (world)
                        {
                            bool isGuarded = IsGuardedClientLocked(clients.TryGetValue(connKey, out var gc) ? gc : null);
                            controlEvents.Add(new { seq = ++eventSeq, kind = "cancel", observedAt = StampNow(), clockDomain = ClockDomain, evidence = "wire-cancel-frame", conn = connKey, isGuardedConnection = isGuarded });
                        }
                    }
                }
                else if (type == "close") { CloseClient(connKey); }
                return;
            }

            if (!payload.TryGetProperty("id", out var idEl) || !payload.TryGetProperty("method", out var mEl))
            {
                Send(new { conn = connKey, payload = new { id = idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : "unknown", error = new { code = "INVALID_ARGUMENT", message = "id and method are required" } } });
                return;
            }
            var id = idEl.GetString()!;
            var method = mEl.GetString()!;
            var p = payload.TryGetProperty("params", out var pe) && pe.ValueKind == JsonValueKind.Object ? pe : EmptyObject;
            var conn = clients.GetOrAdd(connKey, k => new SimClient(k));
            using var cts = new CancellationTokenSource();
            var cmap = connCts.GetOrAdd(connKey, _ => new ConcurrentDictionary<string, CancellationTokenSource>(StringComparer.Ordinal));
            cmap[id] = cts;
            void Reply(object result) => Send(new { conn = connKey, payload = new { id, result } });
            void Fail(string code, string message) => Send(new { conn = connKey, payload = new { id, error = new { code, message } } });

            try
            {
                if (method == "probe:configure")
                {
                    lock (world)
                    {
                        if (p.TryGetProperty("touchBeforeCallNumber", out var a) && a.ValueKind == JsonValueKind.Number) touchBeforeCallNumber = a.GetInt32();
                        if (p.TryGetProperty("touchWindow", out var b) && b.ValueKind == JsonValueKind.Number) touchWindow = b.GetInt32();
                        if (p.TryGetProperty("touchDelayMs", out var d) && d.ValueKind == JsonValueKind.Number) touchDelayMs = d.GetInt32();
                        if (p.TryGetProperty("touchAfterStep1Window", out var e)) touchAfterStep1Window = e.ValueKind == JsonValueKind.Number ? e.GetInt32() : null;
                        if (p.TryGetProperty("actionDelayMs", out var f)) actionDelayMs = f.ValueKind == JsonValueKind.Number ? f.GetInt32() : null;
                        if (p.TryGetProperty("uncancellableActionDelay", out var u) && u.ValueKind is JsonValueKind.True or JsonValueKind.False) uncancellableActionDelay = u.GetBoolean();
                        if (p.TryGetProperty("busyCallsRemaining", out var g) && g.ValueKind == JsonValueKind.Number) busyCallsRemaining = g.GetInt32();
                        if (p.TryGetProperty("stealForegroundOnStep2", out var h) && h.ValueKind is JsonValueKind.True or JsonValueKind.False) stealForegroundOnStep2 = h.GetBoolean();
                        touchCallCounterOnB = 0;
                    }
                    Reply(new { ok = true });
                    return;
                }
                if (method == "probe:clearLedger")
                {
                    lock (world)
                    {
                        deliveries.Clear(); interventions.Clear(); dialogEvents.Clear(); controlEvents.Clear(); schedules.Clear(); businessArrivals.Clear(); vetoes.Clear(); treeReads.Clear();
                        takeCalls = 0; omitElement = false; appRevoked = false; Volatile.Write(ref lockState, 0); fgRoot = WindowA;
                        touchBeforeCallNumber = 0; touchWindow = (int)WindowB; touchDelayMs = 20;
                        touchAfterStep1Window = null; actionDelayMs = null; uncancellableActionDelay = false; busyCallsRemaining = 0; stealForegroundOnStep2 = false;
                        touchCallCounterOnB = 0;
                        ResetNodes(); ResetTokens();
                    }
                    Reply(new { ok = true });
                    return;
                }
                if (method == "probe:revokeAccess")
                {
                    lock (world)
                    {
                        appRevoked = true;
                        controlEvents.Add(new { seq = ++eventSeq, kind = "revoke", observedAt = StampNow(), clockDomain = ClockDomain, evidence = "probe-access-revoked", isGuardedConnection = true });
                    }
                    Reply(new { ok = true });
                    return;
                }
                if (method == "probe:snapshot")
                {
                    lock (world)
                    {
                        Reply(new
                        {
                            deliveries = deliveries.ToArray(), interventions = interventions.ToArray(), dialogEvents = dialogEvents.ToArray(), controlEvents = controlEvents.ToArray(),
                            schedules = schedules.ToArray(), businessArrivals = businessArrivals.ToArray(), vetoes = vetoes.ToArray(), treeReads = treeReads.ToArray(),
                            foregroundRoot = (long)fgRoot, initialForegroundRoot = (long)WindowA, locked = Volatile.Read(ref lockState) == 0 ? (bool?)false : Volatile.Read(ref lockState) == 1 ? true : null,
                            guardHasActiveLeases = guards.HasActiveLeases, takeCalls,
                            clock = new { domain = ClockDomain, source = "Stopwatch.GetTimestamp", aligned = true },
                            windows = TopologySnapshot(), liveConnectionCount = clients.Count, closedConnectionCount,
                        });
                    }
                    return;
                }
                if (method == "probe:externalTouch")
                {
                    if (!p.TryGetProperty("window", out var w) || w.ValueKind != JsonValueKind.Number || !IsKnownWindow((nint)w.GetInt64())) { Fail("INVALID_ARGUMENT", "explicit valid window is required"); return; }
                    var t = ExternalTouch((nint)w.GetInt64());
                    Reply(new { delivered = true, eventAt = t });
                    return;
                }
                if (method == "probe:peerDispatch")
                {
                    if (!p.TryGetProperty("window", out var w) || w.ValueKind != JsonValueKind.Number || !IsKnownWindow((nint)w.GetInt64())) { Fail("INVALID_ARGUMENT", "explicit valid window is required"); return; }
                    var hwnd = (nint)w.GetInt64();
                    double t, replyAt;
                    lock (world)
                    {
                        t = StampNow();
                        guards.AfterPerform(PeerConnection, hwnd, pidOf(hwnd), (long)t);
                        deliveries.Add(new { seq = ++deliverySeq, dispatchAt = t, performedAt = StampNow(), replyAt = replyAt = StampNow(), treeReadAt = (double?)null, windowId = (long)hwnd, elementId = (string?)null, text = (string?)null, method = "peer", conn = "peer", isPeer = true, actorKind = "agent", foregroundChanged = false, clockDomain = ClockDomain });
                    }
                    Reply(new { delivered = true, eventAt = t });
                    return;
                }
                if (method == "probe:scheduleOnly")
                {
                    var t = StampNow();
                    lock (world) schedules.Add(new { kind = "scheduled-touch-only", scheduledAt = t, delivered = false });
                    Reply(new { scheduled = true, delivered = false, atMs = t });
                    return;
                }
                if (method == "probe:showDialog")
                {
                    if (!p.TryGetProperty("window", out var w) || w.ValueKind != JsonValueKind.Number || !IsKnownWindow((nint)w.GetInt64())) { Fail("INVALID_ARGUMENT", "explicit valid window is required"); return; }
                    var hwnd = (nint)w.GetInt64();
                    double t; long fg;
                    lock (world)
                    {
                        t = StampNow();
                        dialogEvents.Add(new { seq = ++eventSeq, kind = "DialogShown", via = "DialogShown", windowHwnd = (long)hwnd, ownerHwnd = (long)OwnerOf(hwnd), eventAt = t, observedAt = StampNow(), delivered = true, clockDomain = ClockDomain });
                        guards.OnDialogShown(hwnd, pidOf(hwnd), (long)t);
                        fg = (long)fgRoot; // Non-activating: foreground is intentionally untouched.
                    }
                    Reply(new { shown = true, eventAt = t, foregroundRoot = fg });
                    return;
                }
                if (method == "probe:setForeground" || method == "probe:setLocked" || method == "probe:rebuildWindow" || method == "probe:rebuildControls" || method == "probe:delayedReady" || method == "probe:resetText")
                {
                    if (method == "probe:setForeground") { lock (world) fgRoot = (nint)p.GetProperty("root").GetInt64(); }
                    if (method == "probe:setLocked")
                    {
                        var v = p.GetProperty("value");
                        Volatile.Write(ref lockState, v.ValueKind == JsonValueKind.Null ? -1 : v.GetBoolean() ? 1 : 0);
                    }
                    if (method == "probe:rebuildWindow") { tokens[WindowB] = new object(); }
                    if (method == "probe:rebuildControls") { lock (world) omitElement = true; }
                    if (method == "probe:resetText") { lock (world) { ResetNodes(); omitElement = false; appRevoked = false; touchBeforeCallNumber = 0; touchAfterStep1Window = null; actionDelayMs = null; uncancellableActionDelay = false; busyCallsRemaining = 0; stealForegroundOnStep2 = false; } }
                    if (method == "probe:delayedReady")
                    {
                        var delayMs = p.GetProperty("delayMs").GetInt32();
                        var content = p.GetProperty("text").GetString()!;
                        _ = Task.Run(async () => { await Task.Delay(delayMs); lock (world) nodeVals[WindowB]["1/2/103"] += content; });
                    }
                    Reply(new { ok = true });
                    return;
                }

                // Native CUA methods used by the host cua tool and guard bridge.
                // Probe-only controls above have no public wire format. Real lease requests must pass
                // the same admission as the candidate server before they reach the state machine.
                if (method is "armBatchGuard" or "getBatchGuardStatus" or "disarmBatchGuard" or "cancelBatchGuard")
                    p = NativeRequest.Parse(payload).Params;
                if (method == "armBatchGuard")
                {
                    try
                    {
                        var arm = BatchGuard.ParseArmParams(p);
                        if (!WindowsForApp(arm.AppHandle).Contains(arm.Window)) throw new NativeFailure("GUARD_TARGET_UNAUTHORIZED", "arm target window is not part of selected app");
                        var matches = clients.Values.Where(c => c.AppHandle == arm.AppHandle && c.ObservedWindows.Contains(arm.Window)).ToArray();
                        var ownerClient = BatchGuardTargets.SelectUniqueAuthorized(matches);
                        BatchGuardSnapshot snap;
                        lock (world)
                        {
                            if (ownerClient.Snapshots.GetValueOrDefault(arm.Window) != arm.SnapshotId)
                                throw new NativeFailure("STALE_SNAPSHOT", "Guard requires the current window observation");
                            snap = guards.Arm(new BatchGuardSpec(ownerClient.ConnectionGuid, arm.AppHandle, arm.Window, pidOf(arm.Window), tokens[arm.Window], arm.DurationMs, 0));
                        }
                        Reply(snap);
                    }
                    catch (NativeFailure nf) { Fail(nf.Code, nf.Message); }
                    return;
                }
                if (method == "getBatchGuardStatus" || method == "disarmBatchGuard" || method == "cancelBatchGuard")
                {
                    if (!p.TryGetProperty("guardId", out var gidEl) || gidEl.ValueKind != JsonValueKind.String || !Guid.TryParse(gidEl.GetString(), out var gid)) { Fail("INVALID_ARGUMENT", "bad guardId"); return; }
                    BatchGuardSnapshot? snap;
                    if (method == "getBatchGuardStatus")
                    {
                        snap = guards.Status(gid.ToString("D"));
                        if (snap is null) { Fail("GUARD_NOT_FOUND", "not found"); return; }
                    }
                    else if (method == "disarmBatchGuard")
                    {
                        try { snap = guards.Disarm(gid.ToString("D")); }
                        catch (NativeFailure nf) { Fail(nf.Code, nf.Message); return; }
                        if (snap is null) { Reply(new { guardId = gid.ToString("D"), removed = false }); return; }
                    }
                    else
                    {
                        guards.Cancel(gid, p.GetProperty("reason").GetString()!, p.GetProperty("category").GetString()!, "task-control");
                        snap = guards.Status(gid.ToString("D"));
                    }
                    Reply(snap!);
                    return;
                }

                if (method == "takeWindowActivity")
                {
                    lock (world)
                    {
                        takeCalls++;
                        var rows = conn.PendingNotices.ToArray();
                        conn.PendingNotices.Clear();
                        Reply(rows);
                    }
                    return;
                }

                if (method == "getApp")
                {
                    var selector = p.TryGetProperty("selector", out var selEl) && selEl.ValueKind == JsonValueKind.String ? selEl.GetString() ?? "" : "";
                    var selectedApp = selector.IndexOf("AppA", StringComparison.OrdinalIgnoreCase) >= 0 ? AppHandleA : AppHandleB;
                    lock (world)
                    {
                        conn.AppHandle = selectedApp;
                        conn.ObservedWindows.Clear();
                        conn.Snapshots.Clear();
                    }
                    Reply(new { appHandle = selectedApp, name = AppNameFor(selectedApp), running = true, authorization = new { id = AppHexFor(selectedApp), name = AppNameFor(selectedApp), executablePath = AppExeFor(selectedApp), persistable = true } });
                    return;
                }

                string? reqHandle = p.TryGetProperty("appHandle", out var ah) && ah.ValueKind == JsonValueKind.String ? ah.GetString() : null;
                if (method == "listWindows")
                {
                    if (conn.AppHandle == null || reqHandle != conn.AppHandle) { Fail("STALE_APP", "select app first"); return; }
                    foreach (var h in WindowsForApp(conn.AppHandle)) conn.ObservedWindows.Add(h);
                    Reply(WindowRows(conn.AppHandle));
                    return;
                }

                if (conn.AppHandle == null || reqHandle != conn.AppHandle) { Fail("STALE_APP", "appHandle not selected on this connection"); return; }
                if (appRevoked) { Fail("APP_ACCESS_REVOKED", "APP_ACCESS_REVOKED: permission revoked"); return; }

                nint? optWin;
                try { optWin = BatchGuardTargets.OptionalWindowId(p); }
                catch (NativeFailure nf) { Fail(nf.Code, nf.Message); return; }
                if (optWin is not { } win) { Fail("INVALID_ARGUMENT", "INVALID_ARGUMENT: windowId is required and must be a positive integer string"); return; }
                if (!WindowsForApp(conn.AppHandle).Contains(win) || (method != "getState" && !conn.ObservedWindows.Contains(win)))
                { Fail("WINDOW_CHANGED", "WINDOW_CHANGED: target window is unknown or not observed on selected app"); return; }

                if (method == "getState")
                {
                    if (Volatile.Read(ref lockState) != 0) { Fail("SESSION_LOCKED", "SESSION_LOCKED: desktop locked or unknown"); return; }
                    string snapId, tree;
                    lock (world)
                    {
                        conn.ObservedWindows.Add(win);
                        var tr = StampNow();
                        conn.LastTreeReadAt = tr;
                        treeReads.Add(new { treeReadAt = tr, windowId = (long)win, conn = connKey });
                        snapId = "snap-" + (++snapSeq).ToString(CultureInfo.InvariantCulture);
                        conn.Snapshots[win] = snapId;
                        tree = BuildTreeLocked(win);
                    }
                    Reply(new { appHandle = conn.AppHandle, windowId = win.ToString(CultureInfo.InvariantCulture), focusedWindowId = (string?)null, snapshotId = snapId, tree, windows = WindowRows(conn.AppHandle), truncated = false, hasUnreadableElements = false });
                    return;
                }

                var isBusiness = BatchGuard.IsBusinessMethod(method, p.TryGetProperty("direction", out var dirEl) && dirEl.ValueKind == JsonValueKind.String ? dirEl.GetString() : null);
                if (!isBusiness)
                {
                    if (method is "getHeldInputs" or "releaseHeldInputs") Reply(new { items = Array.Empty<object>() });
                    else Fail("UNSUPPORTED", "unsupported method in offline probe: " + method);
                    return;
                }

                string? elementId = p.TryGetProperty("elementId", out var elIdEl) && elIdEl.ValueKind == JsonValueKind.String ? elIdEl.GetString() : null;
                string? valueText = p.TryGetProperty("value", out var valEl) && valEl.ValueKind == JsonValueKind.String ? valEl.GetString() : null;
                if (method == "setValue")
                {
                    if (elementId is null || valueText is null || !nodeVals[win].ContainsKey(elementId)) { Fail("ELEMENT_NOT_FOUND", "ELEMENT_NOT_FOUND: target elementId is not a known node of window"); return; }
                }

                double dispatchAt;
                double? treeReadAt;
                int myBIndex = 0;
                lock (world)
                {
                    dispatchAt = StampNow();
                    treeReadAt = conn.LastTreeReadAt;
                    if (win == WindowB) myBIndex = ++touchCallCounterOnB;
                    businessArrivals.Add(new { atMs = dispatchAt, dispatchAt, windowId = (long)win, method, conn = connKey,
                        bSequenceOnThisConn = myBIndex, clockDomain = ClockDomain, isPeer = !IsGuardedClientLocked(conn) });
                }
                var capturedGuardId = guards.CaptureRequestGuard(conn.ConnectionGuid, win);
                if (Volatile.Read(ref lockState) != 0) { Fail("SESSION_LOCKED", "SESSION_LOCKED: desktop locked or unknown"); return; }

                if (touchBeforeCallNumber > 0 && myBIndex == touchBeforeCallNumber && win == WindowB)
                {
                    await Task.Delay(touchDelayMs, CancellationToken.None);
                    ExternalTouch((nint)touchWindow);
                }

                if (busyCallsRemaining > 0)
                {
                    lock (world)
                    {
                        busyCallsRemaining--;
                        vetoes.Add(new { atMs = StampNow(), clockDomain = ClockDomain, windowId = (long)win, method, code = "USER_ACTIVE", busy = true });
                    }
                    Fail("USER_ACTIVE", "USER_ACTIVE: Recent user input on this PC. Action was not performed.");
                    return;
                }

                // Pre-perform action delay happens AFTER CaptureRequestGuard and BEFORE atomic EnterProtectedPerform,
                // so a lease lost/stopped/replaced during the delay must be caught by the single-lock generation check.
                if (actionDelayMs is > 0)
                {
                    try { await Task.Delay(actionDelayMs.Value, uncancellableActionDelay ? CancellationToken.None : cts.Token); }
                    catch (OperationCanceledException)
                    {
                        lock (world) vetoes.Add(new { atMs = StampNow(), clockDomain = ClockDomain, windowId = (long)win, method, code = "NATIVE_CANCELLED", reason = "NATIVE_CANCELLED: cancelled before native perform", busy = false });
                        Fail("NATIVE_CANCELLED", "NATIVE_CANCELLED: cancelled before native perform");
                        return;
                    }
                }

                BatchGuardPerformHandle? handle;
                try { handle = guards.EnterProtectedPerform(conn.ConnectionGuid, method, win, true, NowMs(), capturedGuardId); }
                catch (NativeFailure nf)
                {
                    lock (world) vetoes.Add(new { atMs = StampNow(), clockDomain = ClockDomain, windowId = (long)win, method, code = nf.Code, reason = nf.Message, busy = false });
                    Fail(nf.Code, nf.Message);
                    return;
                }

                try
                {

                    bool fgChanged, isPeer;
                    lock (world)
                    {
                        // Exercise the same last check as the isolated UIA callback, not just Perform admission.
                        if (capturedGuardId is not null)
                            guards.CheckDispatch(conn.ConnectionGuid, reqHandle!, win, capturedGuardId);
                        var performedAt = StampNow();
                        var fgBefore = fgRoot;
                        if (method == "setValue" && elementId is not null && valueText is not null) nodeVals[win][elementId] = valueText;
                        isPeer = !guards.IsOwnerConnection(conn.ConnectionGuid);
                        if (stealForegroundOnStep2 && win == WindowB) fgRoot = WindowB;
                        fgChanged = fgBefore != fgRoot;
                        deliveries.Add(new { seq = ++deliverySeq, dispatchAt, performedAt, replyAt = performedAt, treeReadAt, windowId = (long)win, elementId, text = valueText, method, conn = connKey, isPeer, actorKind = isPeer ? "agent" : "agent-self-task", foregroundChanged = fgChanged, clockDomain = ClockDomain });
                        guards.AfterPerform(conn.ConnectionGuid, win, pidOf(win), (long)performedAt);
                        if (touchAfterStep1Window is int tw && touchCallCounterOnB == 1 && win == WindowB)
                        {
                            touchAfterStep1Window = null;
                            DeliverTouchLocked((nint)tw);
                        }
                    }
                    Reply(new { dispatched = true, foregroundChanged = fgChanged, windowId = win.ToString(CultureInfo.InvariantCulture) });
                }
                finally { guards.ExitPerform(handle); }
            }
            catch (NativeFailure nf) { Fail(nf.Code, nf.Message); }
            catch (Exception ex)
            {
                Fail("PROBE_INTERNAL", ex.GetType().Name + ": " + ex.Message);
            }
            finally
            {
                cmap.TryRemove(id, out _);
                if (cmap.IsEmpty) connCts.TryRemove(new KeyValuePair<string, ConcurrentDictionary<string, CancellationTokenSource>>(connKey, cmap));
            }
        }

        var running = new List<Task>();
        string? inputLine;
        while ((inputLine = await Console.In.ReadLineAsync()) is not null)
        {
            if (string.IsNullOrWhiteSpace(inputLine)) continue;
            JsonElement rootEl;
            using var doc = JsonDocument.Parse(inputLine);
            rootEl = doc.RootElement.Clone();
            var conn = rootEl.GetProperty("conn").GetString()!;
            var payload = rootEl.GetProperty("payload").Clone();
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("type", out _))
            {
                // Control frames (cancel/close) run inline so channel close effects precede subsequent requests deterministically.
                await Handle(conn, payload);
                continue;
            }
            var task = Task.Run(() => Handle(conn, payload));
            lock (running) { running.RemoveAll(t => t.IsCompleted); running.Add(task); }
        }
        foreach (var key in clients.Keys.ToArray()) CloseClient(key);
        Task[] pending; lock (running) pending = running.ToArray();
        await Task.WhenAll(pending);
    }
}
