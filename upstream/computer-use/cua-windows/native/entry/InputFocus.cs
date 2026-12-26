// Focus preservation and message-enqueue verification helpers for background window keyboard input.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

// A window ID can be reused in the same process and even by the same UI thread.
internal sealed class RecipientLifetime(nint window, nint recipient, uint process, uint windowThread, uint recipientThread)
{
    internal const uint Destroy = 0x8001, ParentChanged = 0x800F;
    private volatile bool expired;
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
    internal const uint Show = 0x8002, Foreground = 0x0003;
    internal Action<uint, nint>? GuardEvent { get; set; }
#endif

    internal void Observe(uint kind, nint handle, int objectId, int childId)
    {
        if ((kind == Destroy || kind == ParentChanged) && objectId == 0 && childId == 0
            && (handle == window || handle == recipient)) expired = true;
#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
        if (objectId == 0 && childId == 0) GuardEvent?.Invoke(kind, handle);
#endif
    }

    internal bool Matches(uint owner, uint thread, uint childOwner, uint childThread, bool belongs) =>
        !expired && belongs && process != 0 && owner == process && childOwner == process
        && thread != 0 && childThread != 0 && thread == windowThread && childThread == recipientThread;

    internal bool Current()
    {
        var rootThread = Win32.GetWindowThreadProcessId(window, out var rootPid);
        var editThread = Win32.GetWindowThreadProcessId(recipient, out var editPid);
        return Matches(rootPid, rootThread, editPid, editThread, InputFocus.BelongsToWindow(window, recipient, Win32.IsChild));
    }
}

// Per operation, including the cancellation check made by the STA after its work returns.
internal sealed class WindowDispatch
{
    internal bool Posted { get; set; }
    internal bool PointerDown { get; set; }
    internal bool CleanupFailed { get; set; }

    internal async Task Run(Func<Task> perform)
    {
        try { await perform(); }
        catch (NativeFailure error) when (!Posted && error.Code == "INPUT_BLOCKED")
        {
            throw new NativeFailure(error.Code, "No window messages were queued. " + error.Message);
        }
        catch (NativeFailure error) when (Posted) { throw Partial(error.Code, error.Message); }
        catch (OperationCanceledException) when (Posted) { throw Partial("NATIVE_CANCELLED", "Native operation cancelled."); }
    }

    private NativeFailure Partial(string code, string reason) => new(code,
        "Input may have partially taken effect; observe before further input. " +
        (CleanupFailed ? "A required release failed. " : "") + reason);
}

internal static class InputFocus
{
    internal static bool BelongsToWindow(nint window, nint focused, Func<nint, nint, bool> isChild) =>
        focused != 0 && (focused == window || isChild(window, focused));

    // Preserves focus already held by the window or one of its child controls instead of clobbering it via SetFocus(window).
    internal static nint ResolveRecipient(nint window, Func<nint> getFocused, Func<nint, nint, bool> isChild, Action<nint> setFocus)
    {
        var focused = getFocused();
        if (BelongsToWindow(window, focused, isChild)) return focused;
        setFocus(window);
        focused = getFocused();
        return BelongsToWindow(window, focused, isChild) ? focused : window;
    }

    internal static void RequirePosted(bool posted, Func<bool> recipientValid, int win32Error)
    {
        if (posted) return;
        if (!recipientValid())
            throw new NativeFailure("WINDOW_CHANGED", "The keyboard input recipient is no longer available; read fresh application state");
        throw new NativeFailure("INPUT_BLOCKED", $"Windows could not enqueue character input (Win32 error {win32Error}); observe before retrying");
    }
}
