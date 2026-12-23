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
    private BatchGuard? guardsField;
    private readonly object guardInitGate = new();

    private BatchGuard Guards
    {
        get
        {
            if (guardsField is { } existing) return existing;
            lock (guardInitGate) return guardsField ??= CreateGuard();
        }
    }

    private BatchGuard CreateGuard() => new(new BatchGuardHooks(
        () => DesktopActivity.GetTickCount64(),
        () => DesktopSession.Locked(),
        () =>
        {
            var fg = Win32.GetForegroundWindow();
            if (fg == 0) return 0;
            var root = Win32.GetAncestor(fg, 2);
            return root != 0 ? root : fg;
        },
        window =>
        {
            var owner = Win32.GetAncestor(window, 3);
            return owner != 0 ? owner : window;
        },
        (connection, appHandle, hwnd) => clients.TryGetValue(connection, out var client)
            && client.Apps.TryGetValue(appHandle, out var app)
            && app.Windows.TryGetValue(hwnd, out var window) && window.IsCurrent ? window : null));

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
        selected.Window.RequireControl();
        var snapshot = Guards.Arm(new BatchGuardSpec(selected.State.Connection, arm.AppHandle, selected.Window.Id,
            selected.Window.ProcessId, selected.Window, arm.DurationMs, 0));
        SyncGuardInputSink();
        return snapshot;
    }

    // Only attach the raw-input guard sink while a live lease exists; ordinary users keep guardSink == null.
    private void SyncGuardInputSink() =>
        desktop.GuardInputSink = guardsField is { HasActiveLeases: true } active ? active.OnExternalInput : null;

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

    private async Task<object> GuardPerformAsync(ClientState state, NativeRequest request, ResolvedOperation operation)
    {
        if (guardsField is not { } guard) return await operation.Perform();
        var direction = OptionalString(request.Params, "direction");
        var business = BatchGuard.IsBusinessMethod(request.Method, direction);
        var targetWindow = BatchGuardTargets.OptionalWindowId(request.Params);
        guard.BeforePerform(state.Connection, request.Method, targetWindow, business, InputClock());
        SyncGuardInputSink();
        if (!business || targetWindow is not { } trackedWindow)
        {
            try { return await operation.Perform(); }
            finally { SyncGuardInputSink(); }
        }
        guard.EnterPerform(state.Connection, trackedWindow);
        try
        {
            var result = await operation.Perform();
            if (WasDispatched(result) && Win32.GetWindowThreadProcessId(trackedWindow, out var pid) != 0)
            {
                guard.AfterPerform(state.Connection, trackedWindow, pid, InputClock());
            }
            return result;
        }
        finally
        {
            guard.ExitPerform(state.Connection, trackedWindow);
            SyncGuardInputSink();
        }
    }

    private static bool WasDispatched(object result) => result is ActionResult ar
        ? ar.Dispatched
        : result.GetType().GetProperty("dispatched")?.GetValue(result) is not false;
}
#endif // CUA_BATCH_GUARD_HARNESS
