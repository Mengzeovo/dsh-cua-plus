// Read-only, out-of-context window lifecycle events, on the independent observation STA.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class RecipientWatch : IDisposable
{
    private delegate void Notify(nint hook, uint kind, nint handle, int objectId, int childId, uint thread, uint time);
    [DllImport("user32.dll")] private static extern nint SetWinEventHook(uint first, uint last, nint module,
        Notify callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(nint hook);

    // Out-of-context callbacks and unhook both run on the registering thread. Never enter the desktop queue
    // from a callback; a keyboard post may be waiting for the observation thread to validate its target.
    [ThreadStatic] private static Dictionary<nint, RecipientLifetime>? active;
    private static readonly Notify Callback = (hook, kind, hwnd, obj, child, _, _) =>
    {
        if (active != null && active.TryGetValue(hook, out var target)) target.Observe(kind, hwnd, obj, child);
    };

    private readonly StaDispatcher events;
    private readonly RecipientLifetime lifetime;
    private readonly List<nint> hooks = [];

#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
    internal RecipientWatch(StaDispatcher events, WindowState window, nint recipient, Action<uint, nint>? guardEvent = null)
#else
    internal RecipientWatch(StaDispatcher events, WindowState window, nint recipient)
#endif
    {
        this.events = events;
        var topThread = Win32.GetWindowThreadProcessId(window.Handle, out _);
        var editThread = Win32.GetWindowThreadProcessId(recipient, out _);
        lifetime = new(window.Handle, recipient, window.ProcessId, topThread, editThread);
        if (!lifetime.Current()) throw Changed();
        try
        {
            Subscribe(RecipientLifetime.Destroy);
            Subscribe(RecipientLifetime.ParentChanged);
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
            if (guardEvent != null)
            {
                lifetime.GuardEvent = guardEvent;
                Subscribe(RecipientLifetime.Show);
                Subscribe(RecipientLifetime.Foreground);
            }
#endif
            if (!lifetime.Current()) throw Changed();
        }
        catch { Remove(); throw; }

        void Subscribe(uint kind)
        {
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
            // An owned modal can belong to another process. Only the guard subscribes to these.
#if CUA_FAST_FORM_GUARD
            var pid = kind is RecipientLifetime.Foreground or RecipientLifetime.Show ? 0u : window.ProcessId;
#else
            var pid = kind == RecipientLifetime.Foreground ? 0u : window.ProcessId;
#endif
            var hook = SetWinEventHook(kind, kind, 0, Callback, pid, 0, 0);
#else
            // A zero PID would mean all processes. Current() rejects unknown ownership above.
            var hook = SetWinEventHook(kind, kind, 0, Callback, window.ProcessId, 0, 0);
#endif
            if (hook == 0) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not monitor the input recipient");
            hooks.Add(hook);
            (active ??= []).Add(hook, lifetime);
        }
    }

    // Never wait for the event pump under the held-input lock. The live ownership check also observes
    // the callback flag. Win32 cannot make cross-process verification and PostMessage atomic.
    internal bool Current() => lifetime.Current();
    internal static NativeFailure Changed() => new("WINDOW_CHANGED", "The original input recipient changed; read fresh application state");

    private void Remove()
    {
        foreach (var hook in hooks)
        {
            active!.Remove(hook);
            if (!UnhookWinEvent(hook)) NativeServer.Report("NATIVE_CLEANUP", new InvalidOperationException("Window event hook removal failed"));
        }
        hooks.Clear();
    }

    // Disconnect expiry may run off the desktop STA; never extend its deadline waiting for unsubscription.
    public void Dispose() => _ = NotificationCleanup.ObserveRemovalAsync(events.Invoke(Remove, CancellationToken.None),
        error => NativeServer.Report("NATIVE_CLEANUP", error));
}
