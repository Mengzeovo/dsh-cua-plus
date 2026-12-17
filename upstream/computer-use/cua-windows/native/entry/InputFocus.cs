// Focus preservation and message-enqueue verification helpers for background window keyboard input.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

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
