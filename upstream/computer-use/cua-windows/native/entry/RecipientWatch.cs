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

    private RecipientWatch(StaDispatcher events, WindowState window, nint recipient)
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
            if (!lifetime.Current()) throw Changed();
        }
        catch { Remove(); throw; }

        void Subscribe(uint kind)
        {
            // A zero PID would mean all processes. Current() rejects unknown ownership above.
            var hook = SetWinEventHook(kind, kind, 0, Callback, window.ProcessId, 0, 0);
            if (hook == 0) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not monitor the keyboard recipient");
            hooks.Add(hook);
            (active ??= []).Add(hook, lifetime);
        }
    }

    internal static RecipientWatch Start(StaDispatcher events, WindowState window, nint recipient) =>
        events.InvokeSync(_ => new RecipientWatch(events, window, recipient), CancellationToken.None);

    // Let the independent pump handle preceding notifications, then check the live HWNDs once more
    // on the posting thread. Win32 cannot make cross-process verification and PostMessage atomic.
    internal bool Current() => events.InvokeSync(_ => lifetime.Current(), CancellationToken.None) && lifetime.Current();
    internal static NativeFailure Changed() => new("WINDOW_CHANGED", "The original keyboard recipient changed; read fresh application state");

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
