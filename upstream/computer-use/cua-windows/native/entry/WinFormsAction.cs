// The existing window-level invoke/setValue operations can use this route. No HWND is supplied by a caller.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal readonly record struct ForegroundSite(nint Handle, uint Process, uint Thread, nint RootOwner)
{
    internal static ForegroundSite Read()
    {
        var handle = Win32.GetForegroundWindow();
        uint thread = Win32.GetWindowThreadProcessId(handle, out var pid);
        return new(handle, pid, thread, Win32.GetAncestor(handle, 3)); // GA_ROOTOWNER
    }

    internal bool IndependentOf(nint targetOwner) => Handle != 0 && Process != 0 && Thread != 0 &&
        RootOwner != 0 && targetOwner != 0 && RootOwner != targetOwner;
}

// Captured before the prepare callback releases the desktop queue. Comparing only the top HWND
// after reacquiring it is not enough: a control can be reparented or replaced in the meantime.
internal readonly record struct WinFormsSite(nint Window, nint Child, uint Process, uint Thread, nint Parent,
    nint RootOwner, string ClassName, long Style, ForegroundSite Foreground)
{
    internal bool Matches(nint window, uint process, nint foreground) =>
        Window == window && Window != 0 && Child != 0 && Child != Window && Parent != 0 && Thread != 0 &&
        Process != 0 && Process == process && Foreground.Handle == foreground && foreground != Window &&
        Foreground.IndependentOf(RootOwner);
}

internal sealed class WinFormsAction(WinFormsSite site)
{
    // Only ordinary push buttons (including WinForms owner-drawn buttons with a UIA Invoke pattern).
    // In particular, never convert a checkbox, radio button, split button or custom UIA action.
    internal static bool Supports(string name, long style, bool button)
    {
        const long Child = 0x40000000, TypeMask = 0xF;
        if ((style & Child) == 0) return false;
        return button
            ? name.StartsWith("WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase) && (style & TypeMask) is 0 or 1 or 11
            : name.StartsWith("WindowsForms10.EDIT.", StringComparison.OrdinalIgnoreCase);
    }

    internal static nint RequireChild(string elementId, int[]? runtime)
    {
        if (runtime is not [42, not 0] || AccessibilityTreeRead.RequireRuntimeId(runtime) != elementId)
            throw new NativeFailure("STALE_SNAPSHOT", "The control identity changed; read a new accessibility tree");
        return runtime[1];
    }

    internal static NativeFailure Changed() => new("WINDOW_CHANGED",
        "The background control, window or foreground changed; read fresh state before acting");

    // Prepare can release the desktop queue and resolve again. Never retarget or downgrade.
    internal void RequireSame(WinFormsSite? current)
    {
        if (current != site) throw Changed();
    }

    internal void RequireRecipient(bool current, ForegroundSite active)
    {
        if (!current || active != site.Foreground) throw Changed();
    }

    internal bool Attempted { get; private set; }

    // The final validation and the one irreversible call run contiguously on the MTA. A timeout
    // does not say whether the receiver ran its handler. Never call UIA as a second attempt.
    internal void Perform(Func<WinFormsSite> validate, Action check, Func<(int X, int Y)?> cursor,
        Func<ForegroundSite> foreground, Action? write, Func<nint, uint, bool> click, int axTimeout, Func<int> remaining)
    {
        if (Attempted || validate() != site || cursor() is not { } before || foreground() != site.Foreground)
            throw Changed();
        int budget = Math.Min(axTimeout, remaining());
        if (budget <= 0) throw new NativeFailure("AX_TIMEOUT", "No time left for the background operation; nothing was sent");
        check();
        Attempted = true;
        if (write != null) write();
        else if (!click(site.Child, (uint)Math.Min(1000, budget)))
            throw new NativeFailure("AX_TIMEOUT", "Button delivery is unknown; observe the result and do not retry");
        if (foreground() != site.Foreground || cursor() != before)
            throw new NativeFailure("WINDOW_CHANGED", "Foreground or pointer changed after dispatch; observe the result and do not retry");
    }

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint SendMessageTimeoutW(nint window, uint message, nuint wParam, nint lParam,
        uint flags, uint timeout, out nuint result);

    internal static bool Click(nint child, uint timeout)
    {
        const uint BmClick = 0x00F5, AbortIfHung = 2, ErrorOnExit = 0x20;
        // BM_CLICK's LRESULT is undefined. The API return value reports delivery only.
        return SendMessageTimeoutW(child, BmClick, 0, 0, AbortIfHung | ErrorOnExit, timeout, out _) != 0;
    }
}
