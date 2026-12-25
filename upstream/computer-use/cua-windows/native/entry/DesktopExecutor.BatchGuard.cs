// Narrow batch-guard request and last-moment dispatch hooks. Test-harness build only; excluded from production helper.
#if CUA_BATCH_GUARD_HARNESS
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
        window => GetWindow(window, EnabledPopup)));

    private object ArmBatchGuard(JsonElement parameters)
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
            || observed.Windows.Length != 1 || !ReferenceEquals(observed.Windows[0], selected.Window))
            throw new NativeFailure("STALE_SNAPSHOT", "Guard requires the current complete observation of the same window");
        selected.Window.RequireControl();
        _ = desktop.IdleTime(InputEvents.All); // Reject an unavailable Raw Input monitor even for UIA.
        var snapshot = Guards.Arm(new BatchGuardSpec(selected.State.Connection, arm.AppHandle, selected.Window.Id,
            selected.Window.ProcessId, selected.Window, arm.DurationMs, 0),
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

    private object GetBatchGuardStatusParam(JsonElement parameters)
    {
        var (id, _) = ParseGuardControl(parameters, cancel: false);
        try { return Guards.Status(id.ToString("D")) ?? throw new NativeFailure("GUARD_NOT_FOUND", "Guard lease was not found"); }
        finally { SyncGuardInputSink(); }
    }

    private object DisarmBatchGuardParam(JsonElement parameters)
    {
        var (id, _) = ParseGuardControl(parameters, cancel: false);
        try
        {
            var result = (object?)Guards.Disarm(id.ToString("D")) ?? new { guardId = id.ToString("D"), removed = false };
            return result;
        }
        finally { SyncGuardInputSink(); }
    }

    private object CancelBatchGuardParam(JsonElement parameters)
    {
        var (id, p) = ParseGuardControl(parameters, cancel: true);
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

    private async Task<object> GuardPerformAsync(ClientState state, NativeRequest request, RequestContext context, ResolvedOperation operation)
    {
        if (guardsField is not { } guard) return await operation.Perform();
        var direction = OptionalString(request.Params, "direction");
        var business = BatchGuard.IsBusinessMethod(request.Method, direction);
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
