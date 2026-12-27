// Shared observation and occupancy. Fast-form builds additionally require a controller and a one-shot WinForms write.
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed partial class DesktopExecutor
{
    private readonly ConcurrentDictionary<Guid, ClientState> clients = new();
    private volatile BatchGuard? guardsField;
    private readonly object guardInitGate = new();

    private BatchGuard Guards
    {
        get
        {
            if (guardsField is { } existing) return existing;
            lock (guardInitGate) return guardsField ??= CreateGuard();
        }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern nint GetWindow(nint window, uint command);
    private const uint EnabledPopup = 6; // GW_ENABLEDPOPUP: the owner itself if no popup is enabled.

    private BatchGuard CreateGuard() => new(new BatchGuardHooks(
        DesktopActivity.GetTickCount64,
        () => DesktopSession.Locked(),
        () => Win32.GetAncestor(Win32.GetForegroundWindow(), 2),
        window => Win32.GetAncestor(window, 3),
        (connection, appHandle, hwnd) => clients.TryGetValue(connection, out var client)
            && client.Apps.TryGetValue(appHandle, out var app)
            && app.Windows.TryGetValue(hwnd, out var window) && window.IsCurrent ? window : null,
#if CUA_FAST_FORM_GUARD
        window =>
        {
            if (!WindowState.IsOnScreen(window) || !IsWindowEnabled(window)) return 0;
            var hint = GetWindow(window, EnabledPopup);
            var visible = new List<(nint Window, nint Root)>();
            bool complete = Win32.EnumWindows((hwnd, _) =>
            {
                if (Win32.IsWindowVisible(hwnd)) visible.Add((hwnd, Win32.GetAncestor(hwnd, 3)));
                return true;
            }, 0);
            return BatchGuard.VerifiedPopup(window, hint, IsWindowEnabled(window) && WindowState.IsOnScreen(window), complete, visible);
        }, SyncGuardInputSink));
#else
        window => GetWindow(window, EnabledPopup)));
#endif

    private object ArmBatchGuard(JsonElement parameters, Guid controller)
    {
        var arm = BatchGuard.ParseArmParams(parameters);
        var matches = new List<(ClientState State, WindowState Window)>();
        foreach (var client in clients.Values)
        {
            if (!client.Apps.TryGetValue(arm.AppHandle, out var app) || !app.Windows.TryGetValue(arm.Window, out var window)) continue;
            if (!window.IsCurrent) continue;
            matches.Add((client, window));
        }
        var selected = BatchGuardTargets.SelectUniqueAuthorized(matches);
        if (!selected.State.App(arm.AppHandle).Snapshots.TryGetValue(arm.Window, out var observed)
            || observed.Id != arm.SnapshotId || !observed.Baseline.Complete
#if CUA_FAST_FORM_GUARD
            || observed.Scope != arm.Window || !observed.FullRead || controller == selected.State.Connection
#endif
            || observed.Windows.Length != 1 || !ReferenceEquals(observed.Windows[0], selected.Window))
            throw new NativeFailure("STALE_SNAPSHOT", "Guard requires the current complete observation of the same window");
        selected.Window.RequireControl();
        _ = desktop.IdleTime(InputEvents.All); // Reject an unavailable Raw Input monitor even for UIA.
        var snapshot = Guards.Arm(new BatchGuardSpec(selected.State.Connection, arm.AppHandle, selected.Window.Id,
#if CUA_FAST_FORM_GUARD
            selected.Window.ProcessId, selected.Window, arm.DurationMs, 0, controller, arm.EditCount),
#else
            selected.Window.ProcessId, selected.Window, arm.DurationMs, 0),
#endif
            id => new RecipientWatch(inputThread, selected.Window, arm.Window, (kind, hwnd) =>
            {
                // Child controls can be shown without a popup. An unreadable root is not safe.
                if (kind == RecipientLifetime.Show)
                {
                    var root = Win32.GetAncestor(hwnd, 2);
                    if (root != 0 && root != hwnd) return;
                }
                try { Guards.OnWindowEvent(id, kind, hwnd); }
                finally { SyncGuardInputSink(); }
            }));
        SyncGuardInputSink();
#if CUA_FAST_FORM_GUARD
        // A connection can vanish while its watch is being installed, before the lease
        // exists to receive OnConnectionClosed. Do not return an orphaned active lease.
        if (!clients.ContainsKey(selected.State.Connection) || !clients.ContainsKey(controller))
        {
            Guards.Disarm(snapshot.GuardId);
            SyncGuardInputSink();
            throw new NativeFailure("GUARD_TARGET_UNAUTHORIZED", "A required connection was lost during arm");
        }
#endif
        return snapshot;
    }

    // Only attach the raw-input guard sink while a live lease exists; ordinary users keep guardSink == null.
    // Always go through OnGuardRawInput wrapper: the final raw input that trips the last lease synchronously detaches the sink.
    private void SyncGuardInputSink()
    {
        lock (guardInitGate)
            desktop.GuardInputSink = guardsField is { HasActiveLeases: true } ? OnGuardRawInput : null;
    }

    private void OnGuardRawInput(nint rootWindow, uint processId, long atMs)
    {
        try { guardsField?.OnExternalInput(rootWindow, processId, atMs); }
        finally { SyncGuardInputSink(); }
    }

    private object GetBatchGuardStatusParam(JsonElement parameters, Guid controller)
    {
        var (id, _) = ParseGuardControl(parameters, cancel: false);
#if CUA_FAST_FORM_GUARD
        Guards.RequireController(controller, id);
#endif
        try { return Guards.Status(id.ToString("D")) ?? throw new NativeFailure("GUARD_NOT_FOUND", "Guard lease was not found"); }
        finally { SyncGuardInputSink(); }
    }

    private object DisarmBatchGuardParam(JsonElement parameters, Guid controller)
    {
        var (id, _) = ParseGuardControl(parameters, cancel: false);
#if CUA_FAST_FORM_GUARD
        Guards.RequireController(controller, id);
#endif
        try
        {
            var result = (object?)Guards.Disarm(id.ToString("D")) ?? new { guardId = id.ToString("D"), removed = false };
            return result;
        }
        finally { SyncGuardInputSink(); }
    }

    private object CancelBatchGuardParam(JsonElement parameters, Guid controller)
    {
        var (id, p) = ParseGuardControl(parameters, cancel: true);
#if CUA_FAST_FORM_GUARD
        Guards.RequireController(controller, id);
#endif
        try
        {
            Guards.Cancel(id, p.GetProperty("reason").GetString()!, p.GetProperty("category").GetString()!, "task-control");
            return Guards.Status(id.ToString("D"))!;
        }
        finally { SyncGuardInputSink(); }
    }

    private static (Guid Id, JsonElement Params) ParseGuardControl(JsonElement value, bool cancel)
    {
        if (value.ValueKind != JsonValueKind.Object) throw new NativeFailure("INVALID_ARGUMENT", "Guard control params must be an object");
        var expected = cancel ? new[] { "category", "guardId", "reason" } : new[] { "guardId" };
        if (!value.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).SequenceEqual(expected))
            throw new NativeFailure("INVALID_ARGUMENT", "Guard control params have unexpected fields");
        var rawId = value.GetProperty("guardId");
        if (rawId.ValueKind != JsonValueKind.String || !Guid.TryParseExact(rawId.GetString(), "D", out var id))
            throw new NativeFailure("INVALID_ARGUMENT", "guardId must be a GUID string");
        if (cancel)
        {
            foreach (var field in new[] { "reason", "category" })
            {
                var el = value.GetProperty(field);
                if (el.ValueKind != JsonValueKind.String || el.GetString() is not { Length: >= 1 and <= 64 } text
                    || !text.All(c => char.IsAsciiLetterOrDigit(c) || c == '-'))
                    throw new NativeFailure("INVALID_ARGUMENT", field + " must be a short identifier token");
            }
        }
        return (id, value);
    }

#if CUA_FAST_FORM_GUARD
    private void CheckFastWrite(ClientState state, NativeRequest request, RequestContext context, nint window, string id)
    {
        context.Check();
        var app = state.App(String(request.Params, "appHandle"));
        var snapshotId = String(request.Params, "snapshotId");
        if (!app.Windows.TryGetValue(window, out var target) || !app.Snapshots.TryGetValue(window, out var snapshot)
            || snapshot.Id != snapshotId || snapshot.Scope != window || !snapshot.FullRead || !snapshot.Baseline.Complete
            || snapshot.Windows.Length != 1 || !ReferenceEquals(snapshot.Windows[0], target))
            throw new NativeFailure("STALE_SNAPSHOT", "Fast form requires a complete current window observation");
        target.RequireControl();
        _ = desktop.IdleTime(InputEvents.All);
        var binding = context.BackgroundControl ?? throw WinFormsAction.Changed();
        binding.Action.RequireRecipient(binding.Watch.Current(), ForegroundSite.Read());
        context.Check();
        Guards.CheckDispatch(state.Connection, app.Handle, window, id, request.Method, snapshotId);
        context.Check();
    }
#endif

    private async Task<object> GuardPerformAsync(ClientState state, NativeRequest request, RequestContext context, ResolvedOperation operation)
    {
        if (guardsField is not { } guard) return await operation.Perform();
        var direction = OptionalString(request.Params, "direction");
        var business = BatchGuard.IsBusinessMethod(request.Method, direction);
#if CUA_FAST_FORM_GUARD
        if (context.GuardId is not { } id)
        {
            if (business)
            {
                try { guard.BeforeOrdinaryPerform(state.Connection, WindowId(request.Params)); }
                finally { SyncGuardInputSink(); }
            }
            return await operation.Perform();
        }
        if (!business || !operation.BackgroundWinForms || context.BackgroundControl is null)
            throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: safe-background-control-required");
        var target = BatchGuardTargets.RequireWindowId(request.Params);
        context.FastFormWrite = () => CheckFastWrite(state, request, context, target, id);
#endif
        var targetWindow = BatchGuardTargets.OptionalWindowId(request.Params);
        BatchGuardPerformHandle handle;
        try
        {
            handle = guard.EnterProtectedPerform(state.Connection, request.Method, targetWindow, business, InputClock(), context.GuardId);
        }
        catch
        {
            SyncGuardInputSink(); // EnterProtectedPerform may have tripped the last lease before throwing.
            throw;
        }
        SyncGuardInputSink();
        if (!business)
        {
            try { return await operation.Perform(); }
            finally { guard.ExitPerform(handle); SyncGuardInputSink(); }
        }
        try
        {
            var result = await operation.Perform();
            if (WasDispatched(result) && targetWindow is { } trackedWindow && Win32.GetWindowThreadProcessId(trackedWindow, out var pid) != 0)
            {
                guard.AfterPerform(state.Connection, trackedWindow, pid, InputClock());
            }
            return result;
        }
#if CUA_FAST_FORM_GUARD
        catch
        {
            guard.Cancel(Guid.Parse(id), "action-failed", "result-unknown", "system");
            throw;
        }
#endif
        finally
        {
            guard.ExitPerform(handle);
            SyncGuardInputSink();
        }
    }

    private static bool WasDispatched(object result) => result is ActionResult ar
        ? ar.Dispatched
        : result.GetType().GetProperty("dispatched")?.GetValue(result) is not false;
}
#endif // CUA_BATCH_GUARD_HARNESS
