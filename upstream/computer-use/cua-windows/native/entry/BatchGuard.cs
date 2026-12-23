// Pure, non-destructive in-batch guard state machine. Desktop effects are supplied via hooks.
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

// CUA_BATCH_GUARD_HARNESS is a build-time-only symbol defined solely by Protocol.Tests.csproj (offline test harness).
// Production CuaWindows.csproj never defines it, so BatchGuard types are absent from the shipped helper binary.
#if CUA_BATCH_GUARD_HARNESS
namespace DeepSeek.Cua.Windows;

internal sealed record BatchGuardHooks(
    Func<long> NowMs,
    Func<bool?> SessionLocked,
    Func<nint> ForegroundRoot,
    Func<nint, nint> RootOwnerOf,
    Func<Guid, string, nint, object?> CurrentWindowToken);

internal sealed record BatchGuardArmParams(string AppHandle, nint Window, int DurationMs);

internal sealed record BatchGuardSpec(
    Guid OwnerConnection,
    string AppHandle,
    nint Window,
    uint ProcessId,
    object InstanceToken,
    int DurationMs,
    nint BaselineForegroundRoot);

internal sealed record BatchGuardEvent(long Seq, long AtMs, string Kind, string WindowId, string Detail, string ActorKind);

internal sealed record BatchGuardSnapshot(
    string GuardId,
    string AppHandle,
    string WindowId,
    bool Active,
    bool Stopped,
    string? StopReason,
    string? StopCategory,
    string? ActorKind,
    long ArmedAtMs,
    long DeadlineMs,
    long BaselineForegroundRoot,
    IReadOnlyList<BatchGuardEvent> Events);

internal sealed class BatchGuard(BatchGuardHooks hooks)
{
    private sealed class Lease
    {
        internal required string GuardId { get; init; }
        internal required Guid OwnerConnection { get; init; }
        internal required string AppHandle { get; init; }
        internal required nint Window { get; init; }
        internal required uint ProcessId { get; init; }
        internal required object InstanceToken { get; init; }
        internal required long ArmedAtMs { get; init; }
        internal required long DeadlineMs { get; init; }
        internal required nint BaselineForegroundRoot { get; init; }
        internal bool Stopped;
        internal string? StopReason;
        internal string? StopCategory;
        internal string? ActorKind;
        internal long Sequence;
        internal readonly List<BatchGuardEvent> Events = [];
    }

    private readonly Dictionary<string, Lease> leases = new(StringComparer.Ordinal);
    private readonly object gate = new();

    public bool HasActiveLeases
    {
        get { lock (gate) return leases.Values.Any(l => !l.Stopped); }
    }

    public static BatchGuardArmParams ParseArmParams(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object) throw new NativeFailure("INVALID_ARGUMENT", "armBatchGuard params must be an object");
        var names = value.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).ToArray();
        if (!names.SequenceEqual(new[] { "appHandle", "durationMs", "windowId" }))
            throw new NativeFailure("INVALID_ARGUMENT", "armBatchGuard requires exactly appHandle, windowId and durationMs");
        var handle = value.GetProperty("appHandle");
        var window = value.GetProperty("windowId");
        var duration = value.GetProperty("durationMs");
        if (handle.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(handle.GetString()) || handle.GetString()!.Length > 256
            || window.ValueKind != JsonValueKind.String || window.GetString() is not { Length: > 0 and <= 16 } ws
            || !ws.All(char.IsAsciiDigit) || ws[0] == '0'
            || !nint.TryParse(ws, NumberStyles.None, CultureInfo.InvariantCulture, out var hwnd) || hwnd == 0
            || duration.ValueKind != JsonValueKind.Number || !duration.TryGetInt32(out var ms) || ms < 1000 || ms > 120_000)
            throw new NativeFailure("INVALID_ARGUMENT", "armBatchGuard fields are invalid");
        return new BatchGuardArmParams(handle.GetString()!, hwnd, ms);
    }

    public static bool IsBusinessMethod(string method, string? direction)
    {
        if (method is "sendKeyEvent" or "toggleMouse" && direction == "up") return false;
        return method is "setValue" or "typeText" or "paste" or "click" or "invoke" or "pressKey"
            or "sendKeyEvent" or "scroll" or "drag" or "performAction" or "selectText" or "toggleMouse"
            or "mouseMove" or "activate" or "show" or "launchApp";
    }

    public BatchGuardSnapshot Arm(BatchGuardSpec spec)
    {
        if (string.IsNullOrWhiteSpace(spec.AppHandle) || spec.Window == 0 || spec.ProcessId == 0 || spec.InstanceToken is null
            || spec.DurationMs < 1000 || spec.DurationMs > 120_000)
            throw new NativeFailure("INVALID_ARGUMENT", "Batch guard specification is invalid");
        if (hooks.SessionLocked() != false)
            throw new NativeFailure("SESSION_LOCKED", "Interactive desktop is locked or its state is unknown");
        var baselineFg = spec.BaselineForegroundRoot != 0 ? spec.BaselineForegroundRoot : hooks.ForegroundRoot();
        if (baselineFg == 0)
            throw new NativeFailure("GUARD_FOREGROUND_UNKNOWN", "Baseline foreground window cannot be verified");
        lock (gate)
        {
            if (leases.Values.Any(l => l.Window == spec.Window))
                throw new NativeFailure("GUARD_TARGET_ALREADY_GUARDED", "Target window already has a batch guard lease");
            var now = hooks.NowMs();
            var lease = new Lease
            {
                GuardId = Guid.NewGuid().ToString("D"),
                OwnerConnection = spec.OwnerConnection,
                AppHandle = spec.AppHandle,
                Window = spec.Window,
                ProcessId = spec.ProcessId,
                InstanceToken = spec.InstanceToken,
                ArmedAtMs = now,
                DeadlineMs = now + spec.DurationMs,
                BaselineForegroundRoot = baselineFg,
            };
            leases.Add(lease.GuardId, lease);
            Add(lease, now, "arm", lease.Window.ToString(CultureInfo.InvariantCulture), "guard-armed");
            return Snapshot(lease, now, active: true);
        }
    }

    public BatchGuardSnapshot? Status(string guardId)
    {
        lock (gate)
        {
            if (!leases.TryGetValue(guardId, out var lease)) return null;
            return Snapshot(lease, hooks.NowMs(), active: !lease.Stopped);
        }
    }

    public BatchGuardSnapshot? Disarm(string guardId)
    {
        lock (gate)
        {
            if (!leases.TryGetValue(guardId, out var lease)) return null;
            leases.Remove(guardId);
            var now = hooks.NowMs();
            Add(lease, now, "disarm", lease.Window.ToString(CultureInfo.InvariantCulture), "disarmed");
            return Snapshot(lease, now, active: false);
        }
    }

    public void Cancel(Guid guardId, string reason, string category, string actorKind = "user")
    {
        if (string.IsNullOrWhiteSpace(reason) || string.IsNullOrWhiteSpace(category))
            throw new NativeFailure("INVALID_ARGUMENT", "Cancel reason and category are required");
        lock (gate)
        {
            var lease = leases.Values.FirstOrDefault(l => l.GuardId == guardId.ToString("D"));
            if (lease is not null) Trip(lease, reason, category, actorKind, hooks.NowMs());
        }
    }

    public void OnExternalInput(nint rootWindow, uint processId, long atMs)
    {
        if (rootWindow == 0 || processId == 0) return;
        lock (gate)
        {
            foreach (var lease in leases.Values.ToArray())
            {
                if (!InScope(lease, rootWindow) || lease.ProcessId != processId) continue;
                Add(lease, atMs, "external-input", rootWindow.ToString(CultureInfo.InvariantCulture), "external-input");
                Trip(lease, "user-takeover", "takeover", "external-input", atMs);
            }
        }
    }

    public void AfterPerform(Guid connection, nint window, uint processId, long atMs)
    {
        if (window == 0 || processId == 0) return;
        lock (gate)
        {
            foreach (var lease in leases.Values.ToArray())
            {
                if (!InScope(lease, window) || processId != lease.ProcessId) continue;
                if (connection == lease.OwnerConnection)
                {
                    Add(lease, atMs, "self-dispatch", window.ToString(CultureInfo.InvariantCulture), "self-dispatch");
                    continue;
                }
                Add(lease, atMs, "agent-dispatch", window.ToString(CultureInfo.InvariantCulture), "agent-dispatch");
                Trip(lease, "peer-agent", "other-agent", "agent", atMs);
            }
        }
    }

    public void BeforePerform(Guid connection, string method, nint? targetWindow, bool isBusiness, long atMs)
    {
        if (!isBusiness || targetWindow is not { } window) return;
        lock (gate)
        {
            foreach (var lease in leases.Values.Where(l => l.OwnerConnection == connection && l.Window == window).ToArray())
            {
                if (lease.Stopped) throw Stopped(lease);
                if (atMs >= lease.DeadlineMs) Trip(lease, "monitor-expired", "monitor-expired", "clock", atMs);
                else if (hooks.SessionLocked() is var sessionState && sessionState is not false) Trip(lease, sessionState is null ? "session-unknown" : "session-locked", "session-locked", "system", atMs);
                else if (hooks.CurrentWindowToken(connection, lease.AppHandle, window) is not { } token || !ReferenceEquals(token, lease.InstanceToken)) Trip(lease, "window-changed", "window-changed", "system", atMs);
                else
                {
                    var fg = hooks.ForegroundRoot();
                    if (fg == 0) Trip(lease, "foreground-unknown", "foreground-unknown", "system", atMs);
                    else if (fg != lease.BaselineForegroundRoot) Trip(lease, "foreground-changed", "foreground-changed", "unknown", atMs);
                }
                if (lease.Stopped) throw Stopped(lease);
            }
        }
    }

    public void OnConnectionClosed(Guid connection)
    {
        lock (gate)
        {
            foreach (var lease in leases.Values.ToArray())
            {
                if (lease.OwnerConnection != connection) continue;
                Trip(lease, "connection-closed", "disconnected", "system", hooks.NowMs());
            }
        }
    }

    private bool InScope(Lease lease, nint window)
        => window == lease.Window || (window != 0 && hooks.RootOwnerOf(window) == lease.Window);

    private void Trip(Lease lease, string reason, string category, string actorKind, long atMs)
    {
        if (lease.Stopped) return;
        lease.Stopped = true;
        lease.StopReason = reason;
        lease.StopCategory = category;
        lease.ActorKind = actorKind;
        Add(lease, atMs, "stop", lease.Window.ToString(CultureInfo.InvariantCulture), reason + " " + category);
    }

    private static NativeFailure Stopped(Lease lease) =>
        new("BATCH_GUARD_STOPPED", $"{lease.StopReason} {lease.StopCategory}");

    private void Add(Lease lease, long atMs, string kind, string windowId, string detail, string? actorKind = null)
    {
        var actor = actorKind ?? (kind == "external-input" ? "external-input" : kind == "agent-dispatch" ? "agent" : kind == "self-dispatch" ? "task-self" : "control");
        while (lease.Events.Count >= 512)
        {
            var removable = lease.Events.FindIndex(e => e.Kind == "self-dispatch");
            if (removable < 0) removable = 0;
            lease.Events.RemoveAt(removable);
        }
        lease.Events.Add(new BatchGuardEvent(++lease.Sequence, atMs, kind, windowId, detail, actor));
    }

    private static BatchGuardSnapshot Snapshot(Lease lease, long nowMs, bool active) => new(
        lease.GuardId, lease.AppHandle, lease.Window.ToString(CultureInfo.InvariantCulture),
        active, lease.Stopped, lease.StopReason, lease.StopCategory, lease.ActorKind,
        lease.ArmedAtMs, lease.DeadlineMs, lease.BaselineForegroundRoot, lease.Events.ToArray());
}
#endif // CUA_BATCH_GUARD_HARNESS