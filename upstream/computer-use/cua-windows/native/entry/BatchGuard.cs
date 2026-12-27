// Pure, non-destructive in-batch guard state machine. Desktop effects are supplied via hooks.
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

// CUA_BATCH_GUARD_HARNESS is for the test project and the isolated verification archive only.
// The independent fast-form build also uses the state machine, never the test harness dispatch path.
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
namespace DeepSeek.Cua.Windows;

// Shared target parsing and unique-authorized-connection selection used by BOTH the real test branch
// (DesktopExecutor.BatchGuard.cs) and the offline wire probe (BatchGuardWireProbe.cs). No default window fallback.
internal static class BatchGuardTargets
{
    public static nint? OptionalWindowId(JsonElement parameters)
    {
        if (parameters.ValueKind != JsonValueKind.Object) throw new NativeFailure("INVALID_ARGUMENT", "params must be an object");
        if (!parameters.TryGetProperty("windowId", out var el)) return null;
        if (el.ValueKind != JsonValueKind.String || el.GetString() is not { Length: > 0 and <= 16 } ws
            || ws[0] == '0' || !ws.All(char.IsAsciiDigit)
            || !nint.TryParse(ws, NumberStyles.None, CultureInfo.InvariantCulture, out var hwnd) || hwnd <= 0)
            throw new NativeFailure("INVALID_ARGUMENT", "windowId must be a positive integer string");
        return hwnd;
    }

    public static nint RequireWindowId(JsonElement parameters) =>
        OptionalWindowId(parameters) ?? throw new NativeFailure("INVALID_ARGUMENT", "windowId is required and must be a positive integer string");

    public static T SelectUniqueAuthorized<T>(IEnumerable<T> candidates)
    {
        var list = candidates as IReadOnlyCollection<T> ?? candidates.ToArray();
        if (list.Count == 0)
            throw new NativeFailure("GUARD_TARGET_UNAUTHORIZED", "No live authorized connection has observed the selected window");
        if (list.Count != 1)
            throw new NativeFailure("GUARD_TARGET_AMBIGUOUS", "Selected appHandle and windowId match more than one live connection");
        return list.First();
    }
}

internal sealed record BatchGuardHooks(
    Func<long> NowMs,
    Func<bool?> SessionLocked,
    Func<nint> ForegroundRoot,
    Func<nint, nint> RootOwnerOf,
    Func<Guid, string, nint, object?> CurrentWindowToken,
    Func<nint, nint>? EnabledPopup = null,
    Action? Expired = null);

internal sealed record BatchGuardArmParams(string AppHandle, nint Window, string SnapshotId, int DurationMs, int EditCount);

internal sealed record BatchGuardSpec(
    Guid OwnerConnection,
    string AppHandle,
    nint Window,
    uint ProcessId,
    object InstanceToken,
    int DurationMs,
    nint BaselineForegroundRoot,
    Guid ControlConnection = default,
    int EditCount = 1);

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

internal sealed class BatchGuardPerformHandle
{
    internal readonly List<string> GuardIds = new();
    internal bool Released;
}

internal sealed class BatchGuard(BatchGuardHooks hooks)
{
    private enum FormStep { Ready, EditSent, Edited, ConfirmSent, Confirmed }

    private sealed class Lease
    {
        internal required string GuardId { get; init; }
        internal required Guid OwnerConnection { get; init; }
        internal required Guid ControlConnection { get; init; }
        internal bool FastForm => ControlConnection != default;
        internal FormStep Step;
        internal required int EditCount { get; init; }
        internal readonly List<string> EditSnapshots = new(3);
        internal string? NextMethod => Step switch
        {
            FormStep.Ready => "setValue",
            FormStep.Edited => EditSnapshots.Count < EditCount ? "setValue" : "invoke",
            _ => null,
        };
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
        internal int InFlightCount;
        internal IDisposable? Watch;
        internal System.Threading.Timer? Expiry;
        internal void StopWatching()
        {
            Expiry?.Dispose();
            Watch?.Dispose();
            Expiry = null;
            Watch = null;
        }
        internal readonly List<BatchGuardEvent> Events = [];
    }

    private readonly Dictionary<string, Lease> leases = new(StringComparer.Ordinal);
    private readonly object gate = new();

    public bool HasActiveLeases
    {
        get { lock (gate) { ExpireDueLeasesLocked(hooks.NowMs()); return leases.Values.Any(l => !l.Stopped); } }
    }

    public bool IsOwnerConnection(Guid connection)
    {
        lock (gate) return leases.Values.Any(l => l.OwnerConnection == connection);
    }

    public static BatchGuardArmParams ParseArmParams(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object) throw new NativeFailure("INVALID_ARGUMENT", "armBatchGuard params must be an object");
        var names = value.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).ToArray();
        int edits = 1;
#if CUA_FAST_FORM_GUARD
        if (names.SequenceEqual(new[] { "appHandle", "durationMs", "editCount", "snapshotId", "windowId" }))
        {
            var count = value.GetProperty("editCount");
            if (count.ValueKind != JsonValueKind.Number || !count.TryGetInt32(out edits) || edits != 3)
                throw new NativeFailure("INVALID_ARGUMENT", "Invalid fast form edit count");
        }
        else
#endif
        if (!names.SequenceEqual(new[] { "appHandle", "durationMs", "snapshotId", "windowId" }))
            throw new NativeFailure("INVALID_ARGUMENT", "Invalid armBatchGuard fields");
        var handle = value.GetProperty("appHandle");
        var window = value.GetProperty("windowId");
        var snapshot = value.GetProperty("snapshotId");
        var duration = value.GetProperty("durationMs");
        if (handle.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(handle.GetString()) || handle.GetString()!.Length > 256
            || window.ValueKind != JsonValueKind.String || window.GetString() is not { Length: > 0 and <= 16 } ws
            || !ws.All(char.IsAsciiDigit) || ws[0] == '0'
            || !nint.TryParse(ws, NumberStyles.None, CultureInfo.InvariantCulture, out var hwnd) || hwnd == 0
            || snapshot.ValueKind != JsonValueKind.String || snapshot.GetString() is not { Length: >= 1 and <= 128 } snapshotId
            || duration.ValueKind != JsonValueKind.Number || !duration.TryGetInt32(out var ms) || ms < 1000 || ms > 120_000)
            throw new NativeFailure("INVALID_ARGUMENT", "armBatchGuard fields are invalid");
        return new BatchGuardArmParams(handle.GetString()!, hwnd, snapshotId, ms, edits);
    }

    public static bool IsBusinessMethod(string method, string? direction)
    {
        if (method is "sendKeyEvent" or "toggleMouse" && direction == "up") return false;
        return method is "setValue" or "typeText" or "paste" or "click" or "invoke" or "pressKey"
            or "sendKeyEvent" or "scroll" or "drag" or "performAction" or "selectText" or "toggleMouse"
            or "mouseMove" or "activate" or "show" or "launchApp";
    }

    public BatchGuardSnapshot Arm(BatchGuardSpec spec, Func<string, IDisposable>? observe = null)
    {
        if (string.IsNullOrWhiteSpace(spec.AppHandle) || spec.Window == 0 || spec.ProcessId == 0 || spec.InstanceToken is null
            || spec.DurationMs < 1000 || spec.DurationMs > 120_000
            || spec.EditCount != 1 && (spec.EditCount != 3 || spec.ControlConnection == default))
            throw new NativeFailure("INVALID_ARGUMENT", "Batch guard specification is invalid");
        if (hooks.SessionLocked() != false)
            throw new NativeFailure("SESSION_LOCKED", "Interactive desktop is locked or its state is unknown");
        var baselineFg = spec.BaselineForegroundRoot != 0 ? spec.BaselineForegroundRoot : hooks.ForegroundRoot();
        if (baselineFg == 0)
            throw new NativeFailure("GUARD_FOREGROUND_UNKNOWN", "Baseline foreground window cannot be verified");
        if (spec.ControlConnection != default)
        {
            if (!Independent(spec.Window, baselineFg))
                throw new NativeFailure("GUARD_FOREGROUND_UNSAFE", "An independent background target is required");
            var popup = hooks.EnabledPopup?.Invoke(spec.Window) ?? 0;
            if (popup == 0) throw new NativeFailure("GUARD_POPUP_UNKNOWN", "Cannot verify the background target");
            if (popup != spec.Window) throw new NativeFailure("GUARD_POPUP_PRESENT", "Target has a popup");
        }
        lock (gate)
        {
            var now = hooks.NowMs();
            ExpireDueLeasesLocked(now);
            // Only an idle terminal lease can be superseded: stopped/expired/cancelled leases with InFlightCount>0 still
            // hold protected Perform work and keep the same Disarm protection against re-Arm and history sweeping.
            if (leases.Values.Any(l => l.Window == spec.Window && (!l.Stopped || l.InFlightCount > 0)))
                throw new NativeFailure("GUARD_TARGET_ALREADY_GUARDED", "Target window already has an active or in-flight batch guard lease");
            foreach (var stale in leases.Values.Where(l => l.Window == spec.Window && l.Stopped && l.InFlightCount == 0).ToArray())
                leases.Remove(stale.GuardId);
            // Bound retained terminal history across distinct windows as well (never sweep in-flight leases).
            var stoppedAll = leases.Values.Where(l => l.Stopped && l.InFlightCount == 0).OrderBy(l => l.ArmedAtMs).ToList();
            while (stoppedAll.Count > 32)
            {
                leases.Remove(stoppedAll[0].GuardId);
                stoppedAll.RemoveAt(0);
            }
            var lease = new Lease
            {
                GuardId = Guid.NewGuid().ToString("D"),
                OwnerConnection = spec.OwnerConnection,
                ControlConnection = spec.ControlConnection,
                EditCount = spec.EditCount,
                AppHandle = spec.AppHandle,
                Window = spec.Window,
                ProcessId = spec.ProcessId,
                InstanceToken = spec.InstanceToken,
                ArmedAtMs = now,
                DeadlineMs = now + spec.DurationMs,
                BaselineForegroundRoot = baselineFg,
            };
            lease.Watch = observe?.Invoke(lease.GuardId);
            // An abandoned control connection must not keep WinEvent subscriptions alive.
            if (lease.Watch != null)
                lease.Expiry = new System.Threading.Timer(_ =>
                {
                    Cancel(Guid.Parse(lease.GuardId), "monitor-expired", "monitor-expired", "clock");
                    hooks.Expired?.Invoke();
                }, null, spec.DurationMs, Timeout.Infinite);
            leases.Add(lease.GuardId, lease);
            Add(lease, now, "arm", lease.Window.ToString(CultureInfo.InvariantCulture), "guard-armed");
            return Snapshot(lease, now, active: true);
        }
    }

    public void RequireController(Guid connection, Guid id)
    {
        lock (gate)
        {
            if (!leases.TryGetValue(id.ToString("D"), out var lease) || lease.ControlConnection != connection)
                throw new NativeFailure("GUARD_NOT_FOUND", "Guard is not bound to this control connection");
        }
    }

    public BatchGuardSnapshot? Status(string guardId)
    {
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            if (!leases.TryGetValue(guardId, out var lease)) return null;
            if (lease.FastForm) CheckDesktopLocked(lease, hooks.NowMs());
            ExpireDueLeasesLocked(hooks.NowMs());
            return Snapshot(lease, hooks.NowMs(), active: !lease.Stopped);
        }
    }

    public BatchGuardSnapshot? Disarm(string guardId)
    {
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            if (!leases.TryGetValue(guardId, out var lease)) return null;
            if (lease.InFlightCount > 0)
                throw new NativeFailure("GUARD_IN_FLIGHT_BUSY", "Cannot disarm batch guard while a protected business action is still in flight");
            if (lease.FastForm) CheckDesktopLocked(lease, hooks.NowMs());
            leases.Remove(guardId);
            lease.StopWatching();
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
            ExpireDueLeasesLocked(hooks.NowMs());
            var lease = leases.Values.FirstOrDefault(l => l.GuardId == guardId.ToString("D"));
            if (lease is not null) Trip(lease, reason, category, actorKind, hooks.NowMs());
        }
    }

    public void OnExternalInput(nint rootWindow, uint processId, long atMs)
    {
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            foreach (var lease in leases.Values.Where(l => !l.Stopped).ToArray())
            {
                var owner = rootWindow == 0 ? 0 : hooks.RootOwnerOf(rootWindow);
                if (rootWindow != lease.Window && owner != 0 && owner != lease.Window) continue;
                if (owner == 0 || processId != lease.ProcessId)
                {
                    Trip(lease, "input-unknown", "unknown", "unknown", atMs);
                    continue;
                }
                Add(lease, atMs, "external-input", rootWindow.ToString(CultureInfo.InvariantCulture), "external-input");
                Trip(lease, "user-takeover", "takeover", "external-input", atMs);
            }
        }
    }

    // Delivered by the observation STA. A transient change must survive the next sample.
    public void OnWindowEvent(string id, uint kind, nint window)
    {
        lock (gate)
        {
            var now = hooks.NowMs();
            ExpireDueLeasesLocked(now);
            if (!leases.TryGetValue(id, out var lease) || lease.Stopped) return;
            if (kind == RecipientLifetime.Foreground)
            {
                if (window != lease.BaselineForegroundRoot)
                    Trip(lease, window == 0 ? "foreground-unknown" : "foreground-changed", "foreground-changed", "window-event", now);
            }
            else if (kind == RecipientLifetime.Show) CheckPopup(lease, window, now);
            else if (window == lease.Window) Trip(lease, "window-changed", "window-changed", "window-event", now);
        }
    }

    private void CheckPopup(Lease lease, nint popup, long atMs)
    {
        if (popup == lease.Window) return;
        var owner = hooks.RootOwnerOf(popup);
        if (owner == 0) Trip(lease, "window-unknown", "unknown", "unknown", atMs);
        else if (owner == lease.Window)
        {
            Add(lease, atMs, "dialog-shown", popup.ToString(CultureInfo.InvariantCulture), "dialog-shown", "window-event");
            Trip(lease, "dialog-shown", "dialog-shown", "window-event", atMs);
        }
    }

    public void OnDialogShown(nint dialogWindow, uint processId, long atMs)
    {
        if (dialogWindow == 0 || processId == 0) return;
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            foreach (var lease in leases.Values.Where(l => !l.Stopped).ToArray())
            {
                if (processId == lease.ProcessId) CheckPopup(lease, dialogWindow, atMs);
            }
        }
    }

    public void AfterPerform(Guid connection, nint window, uint processId, long atMs)
    {
        if (window == 0 || processId == 0) return;
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            foreach (var lease in leases.Values.ToArray())
            {
                if (!InScope(lease, window) || processId != lease.ProcessId) continue;
                if (connection == lease.OwnerConnection)
                {
                    if (lease.FastForm && lease.InFlightCount == 1)
                    {
                        if (lease.Step == FormStep.EditSent) lease.Step = FormStep.Edited;
                        else if (lease.Step == FormStep.ConfirmSent) lease.Step = FormStep.Confirmed;
                    }
                    Add(lease, atMs, "self-dispatch", window.ToString(CultureInfo.InvariantCulture), "self-dispatch");
                    continue;
                }
                Add(lease, atMs, "agent-dispatch", window.ToString(CultureInfo.InvariantCulture), "agent-dispatch");
                Trip(lease, "peer-agent", "other-agent", "agent", atMs);
            }
        }
    }

#if CUA_FAST_FORM_GUARD
    // The envelope deliberately is not a snapshot id on ordinary helpers. Never adopt a lease
    // implicitly: delayed requests must still fail after expiry, disarm, or replacement.
    public NativeRequest BindFastRequest(Guid connection, NativeRequest request, out string? guardId)
    {
        guardId = null;
        var parameters = request.Params;
        if (!parameters.TryGetProperty("snapshotId", out var field) || field.GetString() is not { } text
            || !text.StartsWith("fast:", StringComparison.Ordinal))
        {
            if (IsBusinessMethod(request.Method, parameters.TryGetProperty("direction", out var direction) ? direction.GetString() : null))
                RequireOrdinaryConnection(connection);
            return request;
        }
        var pieces = text.Split(':');
        if (pieces.Length != 3 || !Guid.TryParseExact(pieces[1], "D", out var generation)
            || !Guid.TryParseExact(pieces[2], "N", out _) || request.Method is not ("invoke" or "setValue")
            || request.Method == "setValue" && parameters.GetProperty("value").ValueKind != JsonValueKind.String)
            throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: invalid-fast-request");
        var window = BatchGuardTargets.RequireWindowId(parameters);
        guardId = generation.ToString("D");
        lock (gate)
        {
            var now = hooks.NowMs();
            ExpireDueLeasesLocked(now);
            if (!leases.TryGetValue(guardId, out var lease) || !lease.FastForm || lease.Stopped
                || lease.OwnerConnection != connection || lease.Window != window
                || lease.AppHandle != parameters.GetProperty("appHandle").GetString() || lease.NextMethod != request.Method)
                throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: guard-binding-mismatch");
            Add(lease, now, "request-bound", window.ToString(CultureInfo.InvariantCulture), "before-queue", "task-self");
        }
        var values = parameters.EnumerateObject().ToDictionary(p => p.Name, p => p.Value);
        values["snapshotId"] = JsonSerializer.SerializeToElement(pieces[2]);
        return request with { Params = JsonSerializer.SerializeToElement(values) };
    }

    // The desktop queue is held. A concurrent ordinary task may operate, but must stop any
    // protected sequence before it touches B (or if its destination cannot be bounded).
    public void BeforeOrdinaryPerform(Guid connection, nint? target)
    {
        lock (gate)
        {
            RequireOrdinaryConnection(connection);
            foreach (var lease in leases.Values.Where(l => !l.Stopped))
            {
                var root = target is { } hwnd ? hooks.RootOwnerOf(hwnd) : 0;
                if (root == 0 || root == lease.Window || target == lease.Window)
                    Trip(lease, "peer-agent", "other-agent", "agent", hooks.NowMs());
            }
        }
    }

    private void RequireOrdinaryConnection(Guid connection)
    {
        lock (gate)
        {
            ExpireDueLeasesLocked(hooks.NowMs());
            // A cancelled lease is still bound until disarm. Do not let an untagged queued
            // action slip through during cleanup. Abandoned leases stay bounded by their TTL.
            var now = hooks.NowMs();
            if (leases.Values.Any(l => l.OwnerConnection == connection && (now < l.DeadlineMs || l.InFlightCount > 0)))
                throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: missing-guard-token");
        }
    }
#endif

    // Capture the specific lease generation governing this connection/window at request start (before pre-perform waits).
    // Returns null only when the connection holds no lease at all (an ordinary unguarded connection).
    public string? CaptureRequestGuard(Guid connection, nint? targetWindow)
    {
        lock (gate)
        {
            var candidates = leases.Values.Where(l => l.OwnerConnection == connection).ToArray();
            if (candidates.Length == 0) return null;
            if (targetWindow is { } tw && tw != 0)
            {
                var exact = candidates.FirstOrDefault(l => !l.Stopped && InScope(l, tw))
                    ?? candidates.FirstOrDefault(l => InScope(l, tw));
                if (exact is not null)
                {
                    // Binding precedes the queue wait. It is not evidence of a write.
                    Add(exact, hooks.NowMs(), "request-bound", tw.ToString(CultureInfo.InvariantCulture), "before-queue", "task-self");
                    return exact.GuardId;
                }
            }
            return candidates[0].GuardId;
        }
    }

    // Single lock(gate) last-moment verification + occupancy. Binds the returned handle to exact lease GuardIds so
    // finally-Exit can never decrement a newer lease generation, and a pre-captured request whose lease was lost or
    // replaced during a wait fails closed (never degrades to an unguarded call or attaches to a new task's lease).
    public BatchGuardPerformHandle EnterProtectedPerform(Guid connection, string method, nint? targetWindow, bool isBusiness, long atMs, string? expectedGuardId = null)
    {
        var handle = new BatchGuardPerformHandle();
        if (!isBusiness) return handle;
        lock (gate)
        {
            var now = hooks.NowMs();
            ExpireDueLeasesLocked(now);
            if (targetWindow is not { } window || window == 0)
                throw new NativeFailure("INVALID_ARGUMENT", "Business action requires a valid target windowId");

            if (expectedGuardId is null)
            {
                if (leases.Values.Any(l => l.OwnerConnection == connection))
                    throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: guard-generation-changed");
                return handle; // Ordinary peer connection.
            }
            var expected = RequireLease(connection, window, expectedGuardId, now);
            if (expected.FastForm ? expected.InFlightCount != 0 || method != expected.NextMethod : method != "setValue")
                throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: method-not-allowed");
            expected.InFlightCount++;
            handle.GuardIds.Add(expected.GuardId);
            return handle;
        }
    }

    public void ExitPerform(BatchGuardPerformHandle handle)
    {
        if (handle is null) return;
        lock (gate)
        {
            if (handle.Released) return;
            handle.Released = true;
            foreach (var guardId in handle.GuardIds)
            {
                if (leases.TryGetValue(guardId, out var lease) && lease.InFlightCount > 0)
                    lease.InFlightCount--;
            }
            handle.GuardIds.Clear();
        }
    }

    // Runs on the action thread, after live pattern lookup and immediately before the irreversible call.
    public void CheckDispatch(Guid connection, string appHandle, nint window, string guardId,
        string? method = null, string? snapshotId = null)
    {
        lock (gate)
        {
            var now = hooks.NowMs();
            ExpireDueLeasesLocked(now);
            var lease = RequireLease(connection, window, guardId, now);
            if (lease.InFlightCount == 0 || lease.AppHandle != appHandle)
                throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: guard-binding-mismatch");
            if (lease.FastForm)
            {
                if (method is null || method != lease.NextMethod || snapshotId is not { Length: > 0 }
                    || lease.EditSnapshots.Contains(snapshotId))
                    throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: write-out-of-sequence");
                // Spend the intent BEFORE the call. Even if its receipt is lost it cannot be replayed.
                if (method == "setValue")
                {
                    lease.EditSnapshots.Add(snapshotId);
                    lease.Step = FormStep.EditSent;
                }
                else lease.Step = FormStep.ConfirmSent;
            }
            Add(lease, hooks.NowMs(), "write-check", window.ToString(CultureInfo.InvariantCulture),
                method == "invoke" ? "before-invoke" : "before-setValue", "task-self");
        }
    }

    // A popup belongs to the stop scope, never to the write scope. Called under gate.
    private Lease RequireLease(Guid connection, nint window, string guardId, long now)
    {
        if (!leases.TryGetValue(guardId, out var lease) || lease.OwnerConnection != connection)
        {
            var reason = leases.Values.Any(l => l.OwnerConnection == connection) ? "guard-generation-changed" : "guard-lease-lost";
            throw new NativeFailure("BATCH_GUARD_STOPPED", $"BATCH_GUARD_STOPPED: {reason} (guard-generation)");
        }
        if (lease.Stopped) throw Stopped(lease);
        if (window != lease.Window)
            throw new NativeFailure("BATCH_GUARD_STOPPED", "BATCH_GUARD_STOPPED: target-outside-guard-scope (target-outside-guard-scope)");
        CheckDesktopLocked(lease, now);
        if (!lease.Stopped && !ReferenceEquals(hooks.CurrentWindowToken(connection, lease.AppHandle, window), lease.InstanceToken))
            Trip(lease, "window-changed", "window-changed", "system", now);
        var checkedAt = hooks.NowMs();
        if (checkedAt >= lease.DeadlineMs) Trip(lease, "monitor-expired", "monitor-expired", "clock", checkedAt);
        if (lease.Stopped) throw Stopped(lease);
        return lease;
    }

#if CUA_FAST_FORM_GUARD
    // A NULL GW_ENABLEDPOPUP alone proves nothing. Require an independent complete list,
    // including the target itself, and reject any visible member of its ownership chain.
    internal static nint VerifiedPopup(nint window, nint hint, bool enabled, bool complete,
        IEnumerable<(nint Window, nint Root)> visible)
    {
        if (!enabled || !complete) return 0;
        if (hint != 0 && hint != window) return hint;
        bool found = false;
        foreach (var item in visible)
        {
            if (item.Root == 0) return 0;
            if (item.Window == window) found = item.Root == window;
            else if (item.Root == window) return item.Window;
        }
        return found ? window : 0;
    }
#endif

    private bool Independent(nint window, nint foreground)
    {
        var root = hooks.RootOwnerOf(foreground);
        return root != 0 && root != window && hooks.RootOwnerOf(window) == window;
    }

    // Control requests bypass the desktop queue. Only probe independent OS hooks here,
    // never the business connection’s mutable snapshot/window dictionaries.
    private void CheckDesktopLocked(Lease lease, long now)
    {
        if (lease.Stopped) return;
        var popup = hooks.EnabledPopup?.Invoke(lease.Window) ?? lease.Window;
        if (popup != lease.Window)
        {
            if (popup == 0 || hooks.RootOwnerOf(popup) != lease.Window) Trip(lease, "window-unknown", "unknown", "unknown", now);
            else CheckPopup(lease, popup, now);
            return;
        }
        var session = hooks.SessionLocked();
        if (session is not false)
            Trip(lease, session is null ? "session-unknown" : "session-locked", "session-locked", "system", now);
        else
        {
            var fg = hooks.ForegroundRoot();
            if (fg == 0) Trip(lease, "foreground-unknown", "foreground-unknown", "system", now);
            else if (fg != lease.BaselineForegroundRoot || lease.FastForm && !Independent(lease.Window, fg))
                Trip(lease, "foreground-changed", "foreground-changed", "unknown", now);
        }
    }

    public void OnConnectionClosed(Guid connection)
    {
        lock (gate)
        {
            foreach (var lease in leases.Values.Where(l => (l.OwnerConnection == connection || l.ControlConnection == connection) && !l.Stopped).ToArray())
                Trip(lease, "connection-closed", "disconnected", "system", hooks.NowMs());
        }
    }

    private void ExpireDueLeasesLocked(long now)
    {
        foreach (var lease in leases.Values.Where(l => !l.Stopped && now >= l.DeadlineMs).ToArray())
            Trip(lease, "monitor-expired", "monitor-expired", "clock", now);
    }

    private bool InScope(Lease lease, nint window)
        => window == lease.Window || (window != 0 && hooks.RootOwnerOf(window) == lease.Window);

    private void Trip(Lease lease, string reason, string category, string actorKind, long atMs)
    {
        if (lease.Stopped) return;
        lease.Stopped = true;
        lease.StopWatching();
        lease.StopReason = reason;
        lease.StopCategory = category;
        lease.ActorKind = actorKind;
        Add(lease, atMs, "stop", lease.Window.ToString(CultureInfo.InvariantCulture), reason + " " + category);
    }

    private static NativeFailure Stopped(Lease lease) =>
        new("BATCH_GUARD_STOPPED", $"BATCH_GUARD_STOPPED: {lease.StopReason} ({lease.StopCategory})");

    private void Add(Lease lease, long atMs, string kind, string windowId, string detail, string? actorKind = null)
    {
        var actor = actorKind ?? (kind == "external-input" ? "external-input" : kind == "agent-dispatch" ? "agent" : kind == "self-dispatch" ? "task-self" : kind == "dialog-shown" ? "window-event" : "control");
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
