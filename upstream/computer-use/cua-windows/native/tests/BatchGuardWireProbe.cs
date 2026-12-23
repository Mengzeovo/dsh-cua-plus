// Offline stdio probe for real BatchGuard state machine with injected hooks and an independent delivery ledger.
// Only runs under Protocol.Tests --batch-guard-probe. Never opens windows, Raw Input hooks or helper pipes.
using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class BatchGuardWireProbe
{
    private const string AppHandle = "appB";
    private const string AppIdHex = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private const nint WindowB = 202, WindowDialogB = 203, WindowUnrelated = 301, WindowA = 101;
    private static readonly Guid PeerConnection = Guid.Parse("99999999-9999-9999-9999-999999999999");

    private sealed class SimClient(string key)
    {
        internal readonly string Key = key;
        internal readonly Guid ConnectionGuid = Guid.NewGuid();
        internal string? AppHandle;
        internal readonly HashSet<nint> ObservedWindows = [];
        internal readonly List<object> PendingNotices = [];
    }

    public static async Task RunAsync()
    {
        long NowMs() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var world = new object();
        var writeGate = new object();
        var clients = new ConcurrentDictionary<string, SimClient>();
        var activeByKey = new ConcurrentDictionary<string, CancellationTokenSource>();
        var connActive = new ConcurrentDictionary<string, CancellationTokenSource>();
        nint OwnerOf(nint h) => h == WindowDialogB ? WindowB : h;
        long pidOf(nint h) => h == WindowA ? 40 : 50;
        uint processIdOf(nint h) => (uint)pidOf(h);

        long now = NowMs();
        bool? locked = false;
        nint fgRoot = WindowA;
        bool appRevoked = false;
        var windowTokenB = new object();
        var texts = new Dictionary<nint, string> { [WindowB] = "", [WindowDialogB] = "dialog", [WindowUnrelated] = "other", [WindowA] = "userA" };
        bool omitElement = false;
        long snapSeq = 0, deliverySeq = 0, lastStamp = 0;
        // Strictly monotonic event stamps: Unix ms clock has coarse ticks where a prior delivery and a later
        // touch share the same ms, making "at or after touch" unprovable without strict ordering.
        long NextStamp()
        {
            lock (world)
            {
                var t = NowMs();
                lastStamp = t > lastStamp ? t : lastStamp + 1;
                return lastStamp;
            }
        }

        int touchBeforeCallNumber = 0, touchWindow = (int)WindowB, touchDelayMs = 20;
        int? touchAfterStep1Window = null, actionDelayMs = null;
        int busyCallsRemaining = 0, touchCallCounterOnB = 0, takeCalls = 0;
        bool stealForegroundOnStep2 = false;

        var deliveries = new List<object>();
        var interventions = new List<object>();
        var schedules = new List<object>();
        var businessArrivals = new List<object>();
        var vetoes = new List<object>();
        var treeReads = new List<object>();

        BatchGuard Hooks() => new(new BatchGuardHooks(NowMs, () => locked, () => fgRoot, OwnerOf, (conn, app, hwnd) =>
        {
            lock (world)
            {
                if (hwnd == WindowB) return windowTokenB;
                return texts.ContainsKey(hwnd) ? texts[hwnd] : null;
            }
        }));
        var guards = Hooks();

        void DeliverTouch(nint hwnd, long atMs, string actorKind = "external-input")
        {
            lock (world)
            {
                if (actorKind == "external-input") {
                    guards.OnExternalInput(hwnd, processIdOf(hwnd), atMs);
                    foreach (var c in clients.Values) if (c.ObservedWindows.Contains(hwnd)) c.PendingNotices.Add(new { appHandle = c.AppHandle ?? AppHandle, windowId = ((long)hwnd).ToString(CultureInfo.InvariantCulture), source = "external-input" });
                }
                interventions.Add(new { kind = actorKind == "external-input" ? "external-touch-delivered" : "peer-touch", eventAt = atMs, windowHwnd = (long)hwnd, actorKind, delivered = true });
            }
        }

        object[] WindowRows()
        {
            lock (world)
            {
                return new nint[] { WindowB, WindowDialogB, WindowUnrelated }.Select(h => (object)new
                {
                    windowId = ((long)h).ToString(CultureInfo.InvariantCulture), appName = "FixtureB",
                    title = h == WindowB ? "B" : h == WindowDialogB ? "DialogB" : "Popup",
                    bounds = new { x = 10, y = 10, width = 400, height = 300 }, isOnScreen = true, onCurrentSpace = (bool?)null,
                }).ToArray();
            }
        }

        async Task Handle(string connKey, JsonElement payload)
        {
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("type", out var typeEl))
            {
                var type = typeEl.GetString();
                if (type == "cancel" && payload.TryGetProperty("id", out var cid) && connActive.TryGetValue(connKey, out var active))
                {
                    try { active.Cancel(); } catch {}
                }
                return;
            }
            var id = payload.GetProperty("id").GetString()!;
            var method = payload.GetProperty("method").GetString()!;
            var p = payload.TryGetProperty("params", out var pe) && pe.ValueKind == JsonValueKind.Object ? pe : default;
            var conn = clients.GetOrAdd(connKey, k => new SimClient(k));
            using var cts = new CancellationTokenSource();
            connActive[connKey] = cts;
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
                        deliveries.Clear(); interventions.Clear(); schedules.Clear(); businessArrivals.Clear(); vetoes.Clear(); treeReads.Clear();
                        takeCalls = 0; windowTokenB = new object(); omitElement = false; appRevoked = false;
                        touchBeforeCallNumber = 0; touchWindow = (int)WindowB; touchDelayMs = 20;
                        touchAfterStep1Window = null; actionDelayMs = null; busyCallsRemaining = 0; stealForegroundOnStep2 = false;
                        touchCallCounterOnB = 0; locked = false; fgRoot = WindowA;
                        texts[WindowB] = ""; texts[WindowDialogB] = "dialog"; texts[WindowUnrelated] = "other"; texts[WindowA] = "userA";
                    }
                    Reply(new { ok = true });
                    return;
                }
                if (method == "probe:revokeAccess")
                {
                    lock (world) appRevoked = true;
                    Reply(new { ok = true });
                    return;
                }
                if (method == "probe:snapshot")
                {
                    object[] dArr, iArr, sArr, baArr, vArr, trArr;
                    long curFg; bool? curLock;
                    lock (world)
                    {
                        dArr = deliveries.ToArray(); iArr = interventions.ToArray(); sArr = schedules.ToArray();
                        baArr = businessArrivals.ToArray(); vArr = vetoes.ToArray(); trArr = treeReads.ToArray();
                        curFg = (long)fgRoot; curLock = locked;
                    }
                    Reply(new { deliveries = dArr, interventions = iArr, schedules = sArr, businessArrivals = baArr, vetoes = vArr, treeReads = trArr, foregroundRoot = curFg, locked = curLock, guardHasActiveLeases = guards.HasActiveLeases, takeCalls });
                    return;
                }
                if (method == "probe:externalTouch")
                {
                    var hwnd = p.TryGetProperty("window", out var w) && w.ValueKind == JsonValueKind.Number ? (nint)w.GetInt64() : WindowB;
                    var t = NextStamp(); DeliverTouch(hwnd, t);
                    Reply(new { delivered = true, eventAt = t });
                    return;
                }
                if (method == "probe:peerDispatch")
                {
                    var hwnd = p.TryGetProperty("window", out var w) && w.ValueKind == JsonValueKind.Number ? (nint)w.GetInt64() : WindowB;
                    var t = NowMs();
                    DeliverTouch(hwnd, t, "agent");
                    lock (world)
                    {
                        interventions.Add(new { kind = "peer-agent-dispatch", eventAt = t, windowHwnd = (long)hwnd, actorKind = "agent", delivered = true });
                        guards.AfterPerform(PeerConnection, hwnd, processIdOf(hwnd), t);
                        deliveries.Add(new { seq = ++deliverySeq, performedAt = t, windowId = (long)hwnd, method = "peer", conn = "peer", isPeer = true, actorKind = "agent" });
                    }
                    Reply(new { delivered = true, eventAt = t });
                    return;
                }
                if (method == "probe:scheduleOnly")
                {
                    var t = NowMs();
                    lock (world) schedules.Add(new { kind = "scheduled-touch-only", scheduledAt = t, delivered = false });
                    Reply(new { scheduled = true, delivered = false, atMs = t });
                    return;
                }
                if (method == "probe:setForeground" || method == "probe:setLocked" || method == "probe:rebuildWindow" || method == "probe:rebuildControls" || method == "probe:delayedReady" || method == "probe:resetText")
                {
                    if (method == "probe:setForeground") { lock (world) fgRoot = (nint)p.GetProperty("root").GetInt64(); }
                    if (method == "probe:setLocked") { lock (world) locked = p.GetProperty("value").ValueKind == JsonValueKind.Null ? null : p.GetProperty("value").GetBoolean(); }
                    if (method == "probe:rebuildWindow") { lock (world) windowTokenB = new object(); }
                    if (method == "probe:rebuildControls") { lock (world) omitElement = true; }
                    if (method == "probe:resetText") { lock (world) { texts[WindowB] = ""; omitElement = false; appRevoked = false; touchBeforeCallNumber = 0; touchAfterStep1Window = null; actionDelayMs = null; busyCallsRemaining = 0; stealForegroundOnStep2 = false; } }
                    if (method == "probe:delayedReady")
                    {
                        var delayMs = p.GetProperty("delayMs").GetInt32();
                        var content = p.GetProperty("text").GetString()!;
                        _ = Task.Run(async () => { await Task.Delay(delayMs); lock (world) texts[WindowB] += content; });
                    }
                    Reply(new { ok = true });
                    return;
                }

                // Native CUA methods used by the host cua tool and guard bridge.
                if (method == "armBatchGuard")
                {
                    BatchGuardSnapshot snap;
                    try
                    {
                        var arm = BatchGuard.ParseArmParams(p);
                        var matches = clients.Values.Where(c => c.AppHandle == arm.AppHandle && c.ObservedWindows.Contains(arm.Window)).ToArray();
                        if (matches.Length == 0) throw new NativeFailure("GUARD_TARGET_UNAUTHORIZED", "window not observed on selected authorized connection");
                        if (matches.Length != 1) throw new NativeFailure("GUARD_TARGET_AMBIGUOUS", "ambiguous connection for window");
                        lock (world) snap = guards.Arm(new BatchGuardSpec(matches[0].ConnectionGuid, arm.AppHandle, arm.Window, processIdOf(arm.Window), windowTokenB, arm.DurationMs, 0));
                    }
                    catch (NativeFailure nf) { Fail(nf.Code, nf.Message); return; }
                    Reply(snap);
                    return;
                }
                if (method == "getBatchGuardStatus" || method == "disarmBatchGuard" || method == "cancelBatchGuard")
                {
                    if (!Guid.TryParse(p.GetProperty("guardId").GetString(), out var gid)) { Fail("INVALID_ARGUMENT", "bad guardId"); return; }
                    BatchGuardSnapshot? snap;
                    if (method == "getBatchGuardStatus")
                    {
                        snap = guards.Status(gid.ToString("D"));
                        if (snap is null) { Fail("GUARD_NOT_FOUND", "not found"); return; }
                    }
                    else if (method == "disarmBatchGuard")
                    {
                        snap = guards.Disarm(gid.ToString("D"));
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
                    conn.AppHandle = AppHandle;
                    Reply(new { appHandle = AppHandle, name = "FixtureB", running = true, authorization = new { id = AppIdHex, name = "FixtureB", executablePath = "C:\\fixture\\FixtureB.exe", persistable = true } });
                    return;
                }
                if (method == "listWindows")
                {
                    if (conn.AppHandle == null || paramsHandle(p) != AppHandle) { Fail("STALE_APP", "select app first"); return; }
                    foreach (var h in new[] { WindowB, WindowDialogB, WindowUnrelated }) conn.ObservedWindows.Add(h);
                    Reply(WindowRows());
                    return;
                }

                var reqHandle = p.TryGetProperty("appHandle", out var ah) ? ah.GetString() : null;
                if (conn.AppHandle == null || reqHandle != AppHandle) { Fail("STALE_APP", "appHandle not selected on this connection"); return; }
                if (appRevoked) { Fail("APP_ACCESS_REVOKED", "APP_ACCESS_REVOKED: permission revoked"); return; }
                var win = p.TryGetProperty("windowId", out var widEl) && widEl.ValueKind == JsonValueKind.String && long.TryParse(widEl.GetString(), out var widLong) ? (nint)widLong : WindowB;
                if (win != WindowB && win != WindowDialogB && win != WindowUnrelated) { Fail("WINDOW_CHANGED", "WINDOW_CHANGED: unknown window"); return; }

                if (method == "getState")
                {
                    if (locked != false) { Fail("SESSION_LOCKED", "SESSION_LOCKED: desktop locked or unknown"); return; }
                    conn.ObservedWindows.Add(win);
                    string snapId, tree;
                    lock (world)
                    {
                        treeReads.Add(new { treeReadAt = NowMs(), windowId = (long)win, conn = connKey });
                        snapId = "snap-" + (++snapSeq);
                        var body = method == "getState" && omitElement ? "label without pinned element" : "- [1/2/101] Edit value=\"" + texts[win] + "\"";
                        tree = "window " + win + " " + body + (win == WindowB && !omitElement ? " labelB" : "");
                    }
                    Reply(new { appHandle = AppHandle, windowId = win.ToString(CultureInfo.InvariantCulture), focusedWindowId = (string?)null, snapshotId = snapId, tree, windows = WindowRows(), truncated = false });
                    return;
                }

                var isBusiness = BatchGuard.IsBusinessMethod(method, p.TryGetProperty("direction", out var dirEl) ? dirEl.GetString() : null);
                if (!isBusiness)
                {
                    if (method is "getHeldInputs" or "releaseHeldInputs") Reply(new { items = Array.Empty<object>() });
                    else Fail("UNSUPPORTED", "unsupported method in offline probe: " + method);
                    return;
                }

                var arrival = NowMs();
                int myBIndex = 0;
                lock (world)
                {
                    if (win == WindowB) myBIndex = ++touchCallCounterOnB;
                    businessArrivals.Add(new { atMs = arrival, windowId = (long)win, method, conn = connKey, bSequenceOnThisConn = myBIndex });
                    if (locked != false) { }
                }
                if (locked != false) { Fail("SESSION_LOCKED", "SESSION_LOCKED: desktop locked or unknown"); return; }

                if (touchBeforeCallNumber > 0 && myBIndex == touchBeforeCallNumber && win == WindowB)
                {
                    // Step 2 intent and native arrival happen BEFORE this real touch delivery; BeforePerform runs after it.
                    await Task.Delay(touchDelayMs, CancellationToken.None);
                    DeliverTouch((nint)touchWindow, NextStamp());
                }

                if (busyCallsRemaining > 0)
                {
                    lock (world) busyCallsRemaining--;
                    lock (world) vetoes.Add(new { atMs = NowMs(), windowId = (long)win, method, code = "USER_ACTIVE", busy = true });
                    Fail("USER_ACTIVE", "USER_ACTIVE: Recent user input on this PC. Action was not performed.");
                    return;
                }

                try { guards.BeforePerform(conn.ConnectionGuid, method, win, true, NowMs()); }
                catch (NativeFailure nf)
                {
                    lock (world) vetoes.Add(new { atMs = NowMs(), windowId = (long)win, method, code = nf.Code, reason = nf.Message });
                    Fail(nf.Code, nf.Message);
                    return;
                }

                if (actionDelayMs is > 0)
                {
                    try { await Task.Delay(actionDelayMs.Value, cts.Token); }
                    catch (OperationCanceledException)
                    {
                        lock (world) vetoes.Add(new { atMs = NowMs(), windowId = (long)win, method, code = "NATIVE_CANCELLED", busy = false });
                        Fail("NATIVE_CANCELLED", "NATIVE_CANCELLED: cancelled before native perform");
                        return;
                    }
                }

                var performedAt = NextStamp();
                bool fgChanged = false;
                lock (world)
                {
                    var fgBefore = fgRoot;
                    if (method == "setValue" && p.TryGetProperty("value", out var vv)) texts[win] = vv.ValueKind == JsonValueKind.String ? vv.GetString()! : vv.GetRawText();
                    else if (method == "typeText" && p.TryGetProperty("text", out var tt)) texts[win] += tt.GetString();
                    deliveries.Add(new { seq = ++deliverySeq, performedAt, windowId = (long)win, method, conn = connKey, isPeer = false, actorKind = "agent-self-task" });
                    guards.AfterPerform(conn.ConnectionGuid, win, processIdOf(win), performedAt);
                    if (stealForegroundOnStep2 && win == WindowB) fgRoot = WindowB;
                    fgChanged = fgBefore != fgRoot;
                    if (touchAfterStep1Window is int tw && touchCallCounterOnB == 1 && win == WindowB)
                    {
                        touchAfterStep1Window = null; // only once
                        // Deliver inside lock directly on guards and independent ledger.
                        var touchAt = NextStamp();
                        guards.OnExternalInput((nint)tw, processIdOf((nint)tw), touchAt);
                        interventions.Add(new { kind = "external-touch-delivered", eventAt = touchAt, windowHwnd = tw, actorKind = "external-input", delivered = true });
                    }
                }
                Reply(new { dispatched = true, foregroundChanged = fgChanged, windowId = win.ToString(CultureInfo.InvariantCulture) });
            }
            catch (Exception ex)
            {
                Fail("PROBE_INTERNAL", ex.GetType().Name + ": " + ex.Message + " @ " + (ex.StackTrace ?? "").Replace("\r", " ").Replace("\n", " | "));
            }
            finally { connActive.TryRemove(new KeyValuePair<string, CancellationTokenSource>(connKey, cts)); }
        }

        string? paramsHandle(JsonElement el) => el.ValueKind == JsonValueKind.Object && el.TryGetProperty("appHandle", out var h) ? h.GetString() : null;
        void Send(object obj)
        {
            var line = JsonSerializer.Serialize(obj, WireJson.Options);
            lock (writeGate) { Console.Out.WriteLine(line); Console.Out.Flush(); }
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
            var task = Task.Run(() => Handle(conn, payload));
            lock (running) { running.RemoveAll(t => t.IsCompleted); running.Add(task); }
        }
        Task[] pending; lock (running) pending = running.ToArray();
        await Task.WhenAll(pending);
    }
}
