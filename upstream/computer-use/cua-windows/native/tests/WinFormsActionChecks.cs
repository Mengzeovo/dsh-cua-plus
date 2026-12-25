// No native windows or input. Exercise the production routing and last irreversible step.
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class WinFormsActionChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        const string button = "WindowsForms10.BUTTON.app.0.ab_r8_ad1";
        const long child = 0x40000000;
        foreach (var style in Enumerable.Range(0, 16))
            check(WinFormsAction.Supports(button, child | (uint)style, true) == (style is 0 or 1 or 11), $"Button style {style}");
        foreach (var name in new[] { "Button", "HwndWrapper", "Chrome_WidgetWin_1", "WindowsForms10.BUTTONX.", "WindowsForms10.EDIT.app" })
            check(!WinFormsAction.Supports(name, child, true), "Do not substitute BM_CLICK for " + name);
        check(!WinFormsAction.Supports(button, 0, true), "A top-level window is not a child button");
        check(WinFormsAction.Supports("WindowsForms10.EDIT.app", child, false) && !WinFormsAction.Supports(button, child, false), "Edit route only");
        check(WinFormsAction.RequireChild("42/20", [42, 20]) == 20, "Use the live provider HWND");
        foreach (var runtime in new int[]?[] { null, [], [42], [42, 0], [42, 21], [99, 20], [42, 20, 1] })
            refuses(() => WinFormsAction.RequireChild("42/20", runtime), "STALE_SNAPSHOT");

        var front = new ForegroundSite(30, 300, 301, 30);
        var site = new WinFormsSite(10, 20, 100, 101, 11, 10, button, child, front);
        check(site.Matches(10, 100, 30), "Independent window with an owned child");
        foreach (var bad in new[] { site with { Process = 101 }, site with { Thread = 0 }, site with { Parent = 0 },
            site with { Window = 11 }, site with { Child = 10 }, site with { RootOwner = 30 }, site with { RootOwner = 0 },
            site with { Foreground = front with { Handle = 10 } }, site with { Foreground = front with { Process = 0 } },
            site with { Foreground = front with { RootOwner = 0 } } })
            check(!bad.Matches(10, 100, 30), "Reject an unknown or related foreground and mismatched recipients");

        var now = site; var active = front; (int X, int Y)? cursor = (9, 5);
        int writes = 0, clicks = 0, deadline = 850; uint timeout = 0; bool delivered = true;
        Action lastCheck = () => { }; Action effect = () => { };
        bool Send(nint hwnd, uint ms)
        {
            check(hwnd == 20, "Only the bound control receives the message");
            clicks++; timeout = ms; effect(); return delivered;
        }
        void RunOnce(WinFormsAction op, Action? write = null) =>
            op.Perform(() => now, lastCheck, () => cursor, () => active, write, Send, 5000, () => deadline);
        var action = new WinFormsAction(site);
        action.RequireSame(site);
        action.RequireRecipient(true, front);
        refuses(() => action.RequireRecipient(false, front), "WINDOW_CHANGED");
        refuses(() => action.RequireRecipient(true, front with { Thread = 500 }), "WINDOW_CHANGED");
        refuses(() => action.RequireSame(null), "WINDOW_CHANGED");
        foreach (var changed in new[] { site with { Child = 21 }, site with { Parent = 12 }, site with { Thread = 102 },
            site with { Style = child + 1 }, site with { ClassName = "Button" }, site with { Foreground = front with { Process = 302 } } })
        {
            now = changed;
            refuses(() => action.RequireSame(changed), "WINDOW_CHANGED");
            refuses(() => RunOnce(action), "WINDOW_CHANGED");
        }
        now = site; cursor = null;
        refuses(() => RunOnce(action), "WINDOW_CHANGED");
        cursor = (9, 5); active = front with { Handle = 33 };
        refuses(() => RunOnce(action), "WINDOW_CHANGED");
        active = front; deadline = 0;
        refuses(() => RunOnce(action), "AX_TIMEOUT");
        deadline = 850; lastCheck = () => throw new NativeFailure("SESSION_LOCKED", "locked");
        refuses(() => RunOnce(action, () => writes++), "SESSION_LOCKED");
        lastCheck = () => throw new OperationCanceledException();
        try { RunOnce(action); throw new Exception("Cancellation was ignored"); } catch (OperationCanceledException) { }
        check(!action.Attempted && clicks == 0 && writes == 0, "All pre-dispatch refusals send nothing");
        lastCheck = () => { };
        RunOnce(action);
        refuses(() => RunOnce(action), "WINDOW_CHANGED");
        check(action.Attempted && clicks == 1 && timeout == 850, "Single button dispatch within remaining budget");
        var edit = new WinFormsAction(site);
        RunOnce(edit, () => writes++);
        refuses(() => RunOnce(edit, () => writes++), "WINDOW_CHANGED");
        check(writes == 1 && clicks == 1, "Edit uses only the original value provider once");
        deadline = 5000; delivered = false;
        var unknown = new WinFormsAction(site);
        refuses(() => RunOnce(unknown), "AX_TIMEOUT");
        refuses(() => RunOnce(unknown), "WINDOW_CHANGED");
        check(unknown.Attempted && clicks == 2 && timeout == 1000, "Timeout never falls back or repeats");
        delivered = true; effect = () => cursor = (10, 5);
        refuses(() => RunOnce(new(site)), "WINDOW_CHANGED");
        effect = () => active = default;
        refuses(() => RunOnce(new(site)), "WINDOW_CHANGED");
        check(clicks == 4, "No repeat on post-send pointer movement or unknown foreground");
    }
}
